"""Telemetry ingest: safe JSON parsing, strict normalisation, state updates.

Normalisation rules:
* unknown firmware keys are dropped — the published schema is the contract;
* NaN / Infinity / booleans-as-numbers / out-of-range values become ``None``
  (the UI renders them as "—"), never silently as 0;
* the topic device is authoritative; a mismatching payload device is rejected
  because it usually means a mis-flashed or spoofing node.
"""

from __future__ import annotations

import json
import logging
import math
import re
import time
from typing import Any, Callable

from config import Settings
from state import AppState

log = logging.getLogger(__name__)

DEVICE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
BOOL_FIELDS = ("imu_ok", "tilt_valid", "alarm", "bmp_ok", "sd_ok")
NUMBER_LIMITS: dict[str, tuple[float, float]] = {
    "tilt_deg": (0.0, 180.0),
    "roll_deg": (-180.0, 180.0),
    "pitch_deg": (-180.0, 180.0),
    "threshold_deg": (0.1, 180.0),
    "temperature_c": (-40.0, 125.0),
    "pressure_pa": (30_000.0, 110_000.0),
}
INT_FIELDS = ("sequence", "uptime_ms", "unix_s", "log_dropped")


def is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def coerce_bool(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"1", "true", "yes", "on"}:
            return True
        if lowered in {"0", "false", "no", "off"}:
            return False
    return None


def coerce_number(value: Any, *, minimum: float | None = None, maximum: float | None = None) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, str):
        try:
            value = float(value)
        except (TypeError, ValueError):
            return None
    if not is_finite_number(value):
        return None
    number = float(value)
    if minimum is not None and number < minimum:
        return None
    if maximum is not None and number > maximum:
        return None
    return round(number, 3)


def coerce_int(value: Any, *, minimum: float | None = None) -> int | None:
    number = coerce_number(value, minimum=minimum)
    return None if number is None else int(number)


def valid_device_id(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    candidate = value.strip()
    return candidate if DEVICE_RE.match(candidate) else None


def parse_json_object(raw: bytes | str) -> dict[str, Any] | None:
    try:
        text = raw.decode("utf-8") if isinstance(raw, (bytes, bytearray)) else str(raw)
        parsed = json.loads(text)
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        return None
    return parsed if isinstance(parsed, dict) else None


def normalize_telemetry(payload: dict[str, Any], device_id: str) -> dict[str, Any]:
    record: dict[str, Any] = {
        "device": device_id,
        "received_at": time.time(),
    }
    for field in BOOL_FIELDS:
        value = coerce_bool(payload.get(field))
        if value is not None:
            record[field] = value
    for field, (minimum, maximum) in NUMBER_LIMITS.items():
        value = coerce_number(payload.get(field), minimum=minimum, maximum=maximum)
        if value is not None:
            record[field] = value
    if "interval_ms" in payload:
        value = coerce_int(payload.get("interval_ms"), minimum=100)
        if value is not None and value <= 600_000:
            record["interval_ms"] = value
    for field in INT_FIELDS:
        value = coerce_int(payload.get(field), minimum=0)
        if value is not None:
            record[field] = value
    if isinstance(payload.get("firmware"), str):
        record["firmware"] = payload["firmware"][:48]
    if isinstance(payload.get("device"), str):
        record["reported_device"] = payload["device"][:64]
    return record


class TelemetryService:
    def __init__(
        self,
        state: AppState,
        settings: Settings,
        *,
        broadcast: Callable[[str, dict[str, Any]], None],
    ) -> None:
        self._state = state
        self._settings = settings
        self._broadcast = broadcast
        self._last_sequence: dict[str, int] = {}
        self._last_reject: dict[str, float] = {}

    # ------------------------------------------------------------------ ingest
    def ingest(self, topic_device: str | None, raw: bytes) -> dict[str, Any] | None:
        payload = parse_json_object(raw)
        if payload is None:
            return self._reject(topic_device, "invalid JSON payload", raw)
        if topic_device is None and not valid_device_id(payload.get("device")):
            return self._reject(None, "topic does not carry a device id", raw)

        payload_device = payload.get("device")
        if payload_device is not None and not valid_device_id(payload_device):
            return self._reject(topic_device, "payload device id is invalid", raw)

        device_id = topic_device or valid_device_id(payload_device)
        if device_id is None:
            return self._reject(None, "no usable device id", raw)
        if topic_device and payload_device and payload_device != topic_device:
            return self._reject(
                topic_device,
                f"payload device {payload_device!r} does not match topic device {topic_device!r}",
                raw,
            )
        if not DEVICE_RE.match(device_id):
            return self._reject(device_id, "device id outside the allowed character set", raw)

        record = normalize_telemetry(payload, device_id)
        if not any(key in record for key in ("tilt_deg", "roll_deg", "pitch_deg", "alarm", "imu_ok")):
            return self._reject(device_id, "payload carries no recognisable telemetry fields", raw)

        transitions = self._state.record_telemetry(device_id, record)
        self._handle_sequence(device_id, record, transitions)
        self._publish_transitions(transitions)
        return record

    def _handle_sequence(self, device_id: str, record: dict[str, Any], transitions: dict[str, Any]) -> None:
        sequence = record.get("sequence")
        if sequence is None:
            return
        previous = self._last_sequence.get(device_id)
        if previous is not None and 0 < sequence - previous <= 1000:
            if sequence - previous > 1:
                event = self._state.add_event(
                    event_type="system",
                    severity="warning",
                    device_id=device_id,
                    message=f"Telemetry gap: {sequence - previous - 1} missing sample(s) before #{sequence}",
                    data={"previous_sequence": previous, "sequence": sequence},
                )
                self._broadcast("event_new", event)
        self._last_sequence[device_id] = sequence

    def _publish_transitions(self, transitions: dict[str, Any]) -> None:
        device_id = transitions["device_id"]
        record = transitions["record"]
        device = self._state.get_device(device_id)
        self._broadcast(
            "telemetry_update",
            {
                "device_id": device_id,
                "telemetry": record,
                "device": device,
                "alarm_active": transitions["alarm_active"],
            },
        )
        if device:
            self._broadcast("device_status", {"device": device, "reason": "telemetry"})

        if transitions["first_sighting"] or transitions["came_online"]:
            event = self._state.add_event(
                event_type="device",
                severity="info",
                device_id=device_id,
                message=(
                    f"Device {device_id} discovered"
                    if transitions["first_sighting"]
                    else f"Device {device_id} came online"
                ),
                data={"sequence": record.get("sequence")},
            )
            self._broadcast("event_new", event)

        alarm_transition = transitions["alarm_transition"]
        if alarm_transition == "raised":
            event = self._state.add_event(
                event_type="alarm",
                severity="critical",
                device_id=device_id,
                message=(
                    f"Tilt alarm raised at {record.get('tilt_deg')}° "
                    f"(threshold {record.get('threshold_deg')}°)"
                ),
                data={
                    "tilt_deg": record.get("tilt_deg"),
                    "threshold_deg": record.get("threshold_deg"),
                    "roll_deg": record.get("roll_deg"),
                    "pitch_deg": record.get("pitch_deg"),
                },
            )
            self._broadcast("event_new", event)
        elif alarm_transition == "cleared":
            event = self._state.add_event(
                event_type="alarm",
                severity="info",
                device_id=device_id,
                message=f"Tilt alarm cleared at {record.get('tilt_deg')}°",
                data={"tilt_deg": record.get("tilt_deg"), "threshold_deg": record.get("threshold_deg")},
            )
            self._broadcast("event_new", event)

        if alarm_transition:
            self._broadcast(
                "alarm_update",
                {
                    "device_id": device_id,
                    "active": transitions["alarm_active"],
                    "transition": alarm_transition,
                    "alarm_since": (device or {}).get("alarm_since"),
                    "telemetry": record,
                },
            )

        for key in transitions["faults"]:
            event = self._state.add_event(
                event_type="sensor",
                severity="critical" if key in {"imu_ok", "tilt_valid"} else "warning",
                device_id=device_id,
                message=f"Sensor fault: {key} reported not OK",
                data={"sensor": key, "tilt_deg": record.get("tilt_deg")},
            )
            self._broadcast("event_new", event)
        for key in transitions["recovered"]:
            event = self._state.add_event(
                event_type="sensor",
                severity="info",
                device_id=device_id,
                message=f"Sensor recovered: {key}",
                data={"sensor": key},
            )
            self._broadcast("event_new", event)

    # ------------------------------------------------------------------ status
    def handle_status(self, topic_device: str | None, raw: bytes) -> None:
        payload = parse_json_object(raw)
        if payload is None:
            text = (raw.decode("utf-8", "ignore") if isinstance(raw, (bytes, bytearray)) else str(raw)).strip().lower()
            status = text if text in {"online", "offline"} else None
            detail = None
            device_id = topic_device
        else:
            status = None
            for key in ("status", "state", "online", "presence"):
                value = payload.get(key)
                if isinstance(value, bool):
                    status = "online" if value else "offline"
                    break
                if isinstance(value, str) and value.strip().lower() in {"online", "offline"}:
                    status = value.strip().lower()
                    break
            detail = payload.get("detail") or payload.get("reason")
            device_id = valid_device_id(payload.get("device")) or topic_device

        if not device_id or status is None:
            log.warning("Ignoring unparseable status message on device %r", topic_device)
            return

        online = status == "online"
        if online:
            # A retained `online` status is re-delivered on every (re)subscribe, so a
            # dead device would be resurrected for a full sweep window. Trust it only
            # while its own timestamp is fresh.
            age = _status_age(payload)
            if age is not None and age > self._settings.device_offline_after:
                online = False
                status = "offline"
                detail = f"stale retained status ({age:.0f}s old)"
        transition = self._state.set_online(device_id, online, status_text=detail)
        if transition is None:
            return
        event = self._state.add_event(
            event_type="device",
            severity="info" if online else "warning",
            device_id=device_id,
            message=f"Device {device_id} reported {status}" + (f" ({detail})" if detail else ""),
            data={"status": status, "detail": detail},
        )
        device = self._state.get_device(device_id)
        self._broadcast("device_status", {"device": device, "reason": "status", "status": status})
        self._broadcast("event_new", event)

    # ------------------------------------------------------------------ errors
    def _reject(self, device_id: str | None, reason: str, raw: bytes) -> None:
        self._state.increment("telemetry_rejected")
        log.warning("Rejected telemetry from %s: %s", device_id or "unknown", reason)
        now = time.time()
        last = self._last_reject.get(device_id or "?", 0.0)
        if now - last > 5.0:  # throttle: one event per device per 5s
            self._last_reject[device_id or "?"] = now
            event = self._state.add_event(
                event_type="system",
                severity="warning",
                device_id=device_id,
                message=f"Rejected telemetry message: {reason}",
                data={"reason": reason, "bytes": len(raw)},
            )
            self._broadcast("event_new", event)
        return None


def _status_age(payload: dict[str, Any] | None) -> float | None:
    """Age in seconds of a status message, when the device stamped it."""
    if not payload:
        return None
    for key in ("unix_s", "ts", "timestamp"):
        value = payload.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            age = time.time() - float(value)
            if age >= 0:
                return age
    return None
