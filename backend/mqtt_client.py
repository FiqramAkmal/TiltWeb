"""Paho MQTT bridge: subscriptions, resilient reconnection and status.

The bridge owns the network client only. Message semantics live in the
services (telemetry/command/device); this module just decodes MQTT frames and
reports connection state so the UI can show broker health.
"""

from __future__ import annotations

import json
import logging
import ssl
import threading
import time
from typing import Any, Callable

import paho.mqtt.client as mqtt
from paho.mqtt.enums import CallbackAPIVersion

from config import Settings

log = logging.getLogger(__name__)

MessageHandler = Callable[[str, bytes], None]
StatusHandler = Callable[[dict[str, Any]], None]


class MqttBridge:
    def __init__(
        self,
        settings: Settings,
        *,
        on_message: MessageHandler,
        on_status: StatusHandler,
    ) -> None:
        self._settings = settings
        self._on_message = on_message
        self._on_status = on_status
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._status: dict[str, Any] = {
            "connected": False,
            "state": "starting",
            "broker": settings.mqtt_broker,
            "port": settings.mqtt_port,
            "client_id": settings.mqtt_client_id,
            "subscriptions": list(settings.subscriptions),
            "connected_at": None,
            "last_disconnect_at": None,
            "last_error": None,
            "reconnect_attempts": 0,
            "messages_received": 0,
            "last_message_at": None,
        }
        self._client = mqtt.Client(
            CallbackAPIVersion.VERSION2,
            client_id=settings.mqtt_client_id,
            clean_session=True,
        )
        self._client.on_connect = self._handle_connect
        self._client.on_disconnect = self._handle_disconnect
        self._client.on_connect_fail = self._handle_connect_fail
        self._client.on_message = self._handle_message
        self._client.reconnect_delay_set(min_delay=settings.mqtt_reconnect_min, max_delay=settings.mqtt_reconnect_max)
        if settings.mqtt_username:
            self._client.username_pw_set(settings.mqtt_username, settings.mqtt_password or None)
        if settings.mqtt_tls:
            self._client.tls_set(cert_reqs=ssl.CERT_REQUIRED)

    # ------------------------------------------------------------------ status
    @property
    def status(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._status)

    def _publish_status(self, **changes: Any) -> None:
        with self._lock:
            self._status.update(changes)
            snapshot = dict(self._status)
        try:
            self._on_status(snapshot)
        except Exception:  # pragma: no cover - status must never crash the client
            log.exception("MQTT status callback failed")

    # --------------------------------------------------------------- callbacks
    def _handle_connect(self, client, userdata, flags, reason_code, properties=None) -> None:
        code = int(getattr(reason_code, "value", reason_code) or 0)
        if code != 0:
            log.error("MQTT connection refused: %s", reason_code)
            self._publish_status(
                connected=False,
                state="refused",
                last_error=str(reason_code),
            )
            return
        log.info("MQTT connected to %s:%s", self._settings.mqtt_broker, self._settings.mqtt_port)
        for topic in self._settings.subscriptions:
            client.subscribe(topic, qos=1)
            log.info("MQTT subscribed to %s", topic)
        self._publish_status(
            connected=True,
            state="connected",
            connected_at=time.time(),
            last_error=None,
            reconnect_attempts=0,
            subscriptions=list(self._settings.subscriptions),
        )

    def _handle_disconnect(self, client, userdata, flags, reason_code, properties=None) -> None:
        if self._stop.is_set():
            self._publish_status(connected=False, state="stopped")
            return
        log.warning("MQTT disconnected (%s) — reconnecting", reason_code)
        self._publish_status(
            connected=False,
            state="reconnecting",
            last_disconnect_at=time.time(),
            last_error=str(reason_code),
        )

    def _handle_connect_fail(self, client, userdata) -> None:
        with self._lock:
            attempts = int(self._status.get("reconnect_attempts") or 0) + 1
        log.error("MQTT connect failed (attempt %s)", attempts)
        self._publish_status(
            connected=False,
            state="reconnecting",
            reconnect_attempts=attempts,
            last_error=f"cannot reach {self._settings.mqtt_broker}:{self._settings.mqtt_port}",
        )

    def _handle_message(self, client, userdata, message) -> None:
        topic = message.topic
        payload = message.payload or b""
        with self._lock:
            self._status["messages_received"] = int(self._status.get("messages_received") or 0) + 1
            self._status["last_message_at"] = time.time()
        try:
            self._on_message(topic, payload)
        except Exception:
            log.exception("Unhandled error while processing MQTT message on %s", topic)

    # ----------------------------------------------------------------- control
    def start(self) -> None:
        self._stop.clear()
        try:
            self._client.connect_async(self._settings.mqtt_broker, self._settings.mqtt_port, self._settings.mqtt_keepalive)
        except (ValueError, OSError) as exc:
            log.error("MQTT connect_async failed: %s", exc)
            self._publish_status(connected=False, state="error", last_error=str(exc))
        self._client.loop_start()
        log.info(
            "MQTT bridge starting: broker=%s port=%s client_id=%s",
            self._settings.mqtt_broker,
            self._settings.mqtt_port,
            self._settings.mqtt_client_id,
        )

    def stop(self) -> None:
        self._stop.set()
        try:
            self._client.disconnect()
        except Exception:  # pragma: no cover - best effort on shutdown
            pass
        self._client.loop_stop()
        self._publish_status(connected=False, state="stopped")
        log.info("MQTT bridge stopped")

    def publish_json(self, topic: str, payload: dict[str, Any], *, qos: int = 1) -> tuple[bool, str | None]:
        if not self.status["connected"]:
            return False, "MQTT broker not connected"
        try:
            info = self._client.publish(topic, json.dumps(payload), qos=qos)
        except (ValueError, TypeError, OSError) as exc:
            return False, str(exc)
        if info.rc != mqtt.MQTT_ERR_SUCCESS:
            return False, mqtt.error_string(info.rc)
        return True, None

    def publish_command(self, device_id: str, payload: dict[str, Any]) -> tuple[bool, str | None]:
        return self.publish_json(self._settings.command_topic(device_id), payload)
