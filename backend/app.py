"""SISTER6 tilt monitoring dashboard — Flask + Flask-SocketIO entry point.

    ESP32-S3 ──MQTT──▶ broker ──▶ MqttBridge ──▶ services ──▶ AppState (RAM)
                                                              └─▶ SocketIO ──▶ React

No database, no migrations: telemetry/events/commands live in bounded deques
inside :class:`state.AppState` and vanish on restart.
"""

from __future__ import annotations

import atexit
import logging
import platform
import time
from pathlib import Path
from typing import Any, Callable

try:  # eventlet must patch sockets before flask/paho create any
    import eventlet

    eventlet.monkey_patch()
except ImportError:  # pragma: no cover - threading fallback for minimal installs
    eventlet = None  # type: ignore[assignment]

from flask import Flask, abort, jsonify, send_from_directory
from flask_cors import CORS
from flask_socketio import SocketIO

from config import BASE_DIR, Settings, load_settings
from mqtt_client import MqttBridge
from routes import register_blueprints
from services.command_service import CommandService
from services.device_service import DeviceService
from services.telemetry_service import TelemetryService
from state import AppState

log = logging.getLogger("sister6")

VERSION = "1.0.0"


def create_app(settings: Settings | None = None) -> tuple[Flask, SocketIO]:
    settings = settings or load_settings()
    logging.basicConfig(
        level=getattr(logging, settings.log_level, logging.INFO),
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )

    app = Flask(__name__, static_folder=None)
    app.config["SECRET_KEY"] = settings.secret_key
    app.config["JSON_SORT_KEYS"] = False
    CORS(app, resources={r"/api/*": {"origins": settings.cors_origins}})

    socketio = SocketIO(
        app,
        cors_allowed_origins=settings.cors_origins,
        async_mode="eventlet" if eventlet else "threading",
        ping_interval=20,
        ping_timeout=35,
        logger=False,
        engineio_logger=False,
    )

    state = AppState(
        telemetry_maxlen=settings.telemetry_maxlen,
        event_maxlen=settings.event_maxlen,
        command_maxlen=settings.command_maxlen,
        device_maxlen=settings.device_maxlen,
    )

    def broadcast(event: str, payload: dict[str, Any]) -> None:
        socketio.emit(event, payload)

    # MQTT -> services. Handlers are registered after the services exist so the
    # bridge can be constructed first without an import cycle.
    topic_handlers: dict[str, Callable[[str | None, bytes], None]] = {}

    def on_mqtt_message(topic: str, payload: bytes) -> None:
        parts = topic.split("/")
        if len(parts) < 3:
            log.debug("Ignoring short topic %r", topic)
            return
        handler = topic_handlers.get(parts[-1])
        if handler is None:
            log.debug("No handler for topic %r", topic)
            return
        handler(parts[-2], payload)

    def on_mqtt_status(status: dict[str, Any]) -> None:
        snapshot = state.set_mqtt_status(**status)
        socketio.emit("mqtt_status", snapshot)

    bridge = MqttBridge(settings, on_message=on_mqtt_message, on_status=on_mqtt_status)
    telemetry_service = TelemetryService(state, settings, broadcast=broadcast)
    command_service = CommandService(state, settings, bridge=bridge, broadcast=broadcast)
    device_service = DeviceService(state, settings, broadcast=broadcast)
    topic_handlers.update(
        telemetry=telemetry_service.ingest,
        status=telemetry_service.handle_status,
        ack=command_service.handle_ack,
    )

    register_blueprints(app, state=state, command_service=command_service)

    # ------------------------------------------------------------------ HTTP
    @app.get("/api/health")
    def api_health():
        stats = state.stats()
        mqtt = stats["mqtt"]
        return jsonify(
            {
                "status": "ok" if mqtt.get("connected") else "degraded",
                "service": "sister6-dashboard",
                "version": VERSION,
                "python": platform.python_version(),
                "server_time": time.time(),
                "uptime_s": round(stats["uptime_s"], 1),
                "mqtt": {
                    "connected": bool(mqtt.get("connected")),
                    "state": mqtt.get("state"),
                    "broker": mqtt.get("broker"),
                    "port": mqtt.get("port"),
                    "client_id": mqtt.get("client_id"),
                    "reconnect_attempts": mqtt.get("reconnect_attempts"),
                    "last_error": mqtt.get("last_error"),
                    "messages_received": mqtt.get("messages_received"),
                },
                "devices_total": stats["devices_total"],
                "devices_online": stats["devices_online"],
                "active_alarms": stats["active_alarms"],
                "storage": {
                    "mode": "in-memory",
                    "telemetry_per_device": stats["telemetry_maxlen"],
                    "events": stats["event_maxlen"],
                    "commands": stats["command_maxlen"],
                },
                "counters": stats["counters"],
            }
        )

    # --------------------------------------------------------------- SocketIO
    @socketio.on("connect")
    def on_connect():
        socketio.emit("snapshot", state.snapshot())
        socketio.emit("mqtt_status", state.mqtt_status())

    @socketio.on("get_snapshot")
    def on_get_snapshot(_payload: Any = None):
        socketio.emit("snapshot", state.snapshot())

    @socketio.on("ping_check")
    def on_ping(payload: Any = None):
        sent_at = payload.get("ts") if isinstance(payload, dict) else None
        socketio.emit("pong", {"ts": sent_at, "server_time": time.time()})

    # ---------------------------------------------------------------- runtime
    def watchdog() -> None:
        """Presence sweep, ACK timeouts and MQTT heartbeat — one green thread."""
        tick = 0
        while True:
            socketio.sleep(1.0)
            tick += 1
            try:
                device_service.sweep_offline()
                command_service.expire_pending()
                if tick % 5 == 0:
                    socketio.emit("mqtt_status", state.mqtt_status())
            except Exception:  # pragma: no cover - keep the watchdog alive
                log.exception("watchdog iteration failed")

    bridge.start()
    socketio.start_background_task(watchdog)
    atexit.register(bridge.stop)

    app.extensions["sister6"] = {
        "state": state,
        "mqtt": bridge,
        "settings": settings,
        "services": {
            "telemetry": telemetry_service,
            "command": command_service,
            "device": device_service,
        },
    }

    # Serve the static frontend (plain HTML/CSS/ES modules — no build step).
    web_root = (BASE_DIR.parent / "frontend").resolve()
    if (web_root / "index.html").is_file():

        @app.get("/")
        @app.get("/<path:asset_path>")
        def spa(asset_path: str = ""):
            if asset_path.startswith(("api/", "socket.io/")):
                abort(404)
            if asset_path:
                candidate = (web_root / asset_path).resolve()
                if candidate.is_file() and web_root in candidate.parents:
                    return send_from_directory(web_root, asset_path)
            return send_from_directory(web_root, "index.html")

        log.info("Serving frontend from %s", web_root)

    return app, socketio


def main() -> None:
    settings = load_settings()
    app, socketio = create_app(settings)
    log.info("SISTER6 dashboard v%s listening on http://%s:%s", VERSION, settings.host, settings.port)
    log.info(
        "MQTT broker %s:%s (client_id=%s, topics=%s)",
        settings.mqtt_broker,
        settings.mqtt_port,
        settings.mqtt_client_id,
        ", ".join(settings.subscriptions),
    )
    try:
        socketio.run(app, host=settings.host, port=settings.port, use_reloader=False)
    finally:
        app.extensions["sister6"]["mqtt"].stop()


if __name__ == "__main__":
    main()
