"""Environment driven configuration for the SISTER6 dashboard backend.

Everything is optional; sensible defaults point at a local broker so the
dashboard boots without any setup. Values can come from the process
environment or from `backend/.env` (see `.env.example`).
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from pathlib import Path

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent


def load_env_file(path: Path) -> None:
    """Minimal .env reader (no dependency): KEY=VALUE lines, # comments.

    Existing environment variables always win, so `MQTT_BROKER=... python app.py`
    still works when a .env file is present.
    """
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        if key.startswith("export "):
            key = key[len("export ") :].strip()
        value = value.strip().strip('"').strip("'")
        if key:
            os.environ.setdefault(key, value)


def _str(name: str, default: str) -> str:
    value = os.environ.get(name)
    return default if value is None or value.strip() == "" else value.strip()


def _opt_str(name: str) -> str | None:
    value = _str(name, "")
    return value or None


def _cast(name: str, default, cast):
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return cast(raw.strip())
    except (TypeError, ValueError):
        logger.warning("Invalid %s=%r, falling back to %r", name, raw, default)
        return default


def _bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _origins(name: str, default: str) -> list[str]:
    return [origin.strip() for origin in _str(name, default).split(",") if origin.strip()]


@dataclass(frozen=True)
class Settings:
    # --- HTTP / realtime -------------------------------------------------
    host: str = "0.0.0.0"
    port: int = 8000
    secret_key: str = "sister6-dev-secret"
    cors_origins: list[str] = field(default_factory=lambda: ["*"])
    log_level: str = "INFO"

    # --- MQTT ------------------------------------------------------------
    mqtt_broker: str = "localhost"
    mqtt_port: int = 1883
    mqtt_username: str | None = None
    mqtt_password: str | None = None
    mqtt_client_id: str = "sister6-dashboard"
    mqtt_keepalive: int = 30
    mqtt_tls: bool = False
    mqtt_topic_prefix: str = "sister6"
    mqtt_reconnect_min: int = 2
    mqtt_reconnect_max: int = 30

    # --- behaviour -------------------------------------------------------
    device_offline_after: float = 15.0
    command_ack_timeout: float = 12.0
    telemetry_maxlen: int = 1_000
    event_maxlen: int = 500
    command_maxlen: int = 200
    device_maxlen: int = 256

    @property
    def telemetry_topic(self) -> str:
        return f"{self.mqtt_topic_prefix}/+/telemetry"

    @property
    def status_topic(self) -> str:
        return f"{self.mqtt_topic_prefix}/+/status"

    @property
    def ack_topic(self) -> str:
        return f"{self.mqtt_topic_prefix}/+/ack"

    @property
    def subscriptions(self) -> list[str]:
        return [self.telemetry_topic, self.status_topic, self.ack_topic]

    def command_topic(self, device_id: str) -> str:
        return f"{self.mqtt_topic_prefix}/{device_id}/cmd"


def load_settings(env_file: str | os.PathLike[str] | None = None) -> Settings:
    """Build settings from the environment, loading `backend/.env` first."""
    load_env_file(Path(env_file) if env_file else BASE_DIR / ".env")
    return Settings(
        host=_str("HOST", "0.0.0.0"),
        port=_cast("PORT", 8000, int),
        secret_key=_str("SECRET_KEY", "sister6-dev-secret"),
        cors_origins=_origins("CORS_ORIGINS", "*"),
        log_level=_str("LOG_LEVEL", "INFO").upper(),
        mqtt_broker=_str("MQTT_BROKER", "localhost"),
        mqtt_port=_cast("MQTT_PORT", 1883, int),
        mqtt_username=_opt_str("MQTT_USERNAME"),
        mqtt_password=_opt_str("MQTT_PASSWORD"),
        mqtt_client_id=_str("MQTT_CLIENT_ID", "sister6-dashboard"),
        mqtt_keepalive=_cast("MQTT_KEEPALIVE", 30, int),
        mqtt_tls=_bool("MQTT_TLS", False),
        mqtt_topic_prefix=_str("MQTT_TOPIC_PREFIX", "sister6").strip("/"),
        mqtt_reconnect_min=_cast("MQTT_RECONNECT_MIN", 2, int),
        mqtt_reconnect_max=_cast("MQTT_RECONNECT_MAX", 30, int),
        device_offline_after=_cast("DEVICE_OFFLINE_AFTER", 15.0, float),
        command_ack_timeout=_cast("COMMAND_ACK_TIMEOUT", 12.0, float),
        telemetry_maxlen=_cast("TELEMETRY_MAXLEN", 1_000, int),
        event_maxlen=_cast("EVENT_MAXLEN", 500, int),
        command_maxlen=_cast("COMMAND_MAXLEN", 200, int),
        device_maxlen=_cast("DEVICE_MAXLEN", 256, int),
    )
