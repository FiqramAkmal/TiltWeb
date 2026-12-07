"""Centralized in-memory state for the dashboard.

There is deliberately no database: every collection is bounded (`deque` with
`maxlen`) and everything is lost when the process exits. All reads and writes
go through :class:`AppState`, which guards its containers with a re-entrant
lock so the MQTT thread, the SocketIO watchdog and HTTP requests can share it.

Returned structures are plain copies (dicts/lists), never live references, so
callers can serialize them without holding the lock.
"""

from __future__ import annotations

import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Iterable

COMMAND_STATES = ("pending", "acked", "failed", "rejected", "timeout")
EVENT_TYPES = ("alarm", "sensor", "device", "command", "system")
SEVERITIES = ("info", "warning", "critical")

HEALTH_KEYS = ("imu_ok", "tilt_valid", "bmp_ok", "sd_ok")


def _now() -> float:
    return time.time()


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


@dataclass
class Device:
    """Everything known about one ESP32-S3 tilt logger."""

    device_id: str
    online: bool = False
    first_seen: float = field(default_factory=_now)
    last_seen: float | None = None
    online_since: float | None = None
    telemetry_count: int = 0
    telemetry: deque = field(default_factory=lambda: deque(maxlen=1000))
    latest: dict[str, Any] | None = None
    health: dict[str, Any] = field(default_factory=dict)
    config: dict[str, Any] = field(default_factory=dict)
    last_ack: dict[str, Any] | None = None
    status_text: str | None = None
    alarm_active: bool = False
    alarm_since: float | None = None
    alarm_count: int = 0
    firmware: str | None = None

    def view(self) -> dict[str, Any]:
        return {
            "device_id": self.device_id,
            "online": self.online,
            "first_seen": self.first_seen,
            "last_seen": self.last_seen,
            "online_since": self.online_since,
            "telemetry_count": self.telemetry_count,
            "latest": self.latest,
            "health": dict(self.health),
            "config": dict(self.config),
            "last_ack": self.last_ack,
            "status_text": self.status_text,
            "alarm_active": self.alarm_active,
            "alarm_since": self.alarm_since,
            "alarm_count": self.alarm_count,
            "firmware": self.firmware,
        }


class AppState:
    """Bounded, thread-safe in-memory store for telemetry, events, commands."""

    def __init__(
        self,
        *,
        telemetry_maxlen: int = 1000,
        event_maxlen: int = 500,
        command_maxlen: int = 200,
        device_maxlen: int = 256,
    ) -> None:
        self._lock = threading.RLock()
        self.telemetry_maxlen = telemetry_maxlen
        self.event_maxlen = event_maxlen
        self.command_maxlen = command_maxlen
        self.device_maxlen = device_maxlen
        self._devices: dict[str, Device] = {}
        self._events: deque[dict[str, Any]] = deque(maxlen=event_maxlen)
        self._commands: deque[dict[str, Any]] = deque(maxlen=command_maxlen)
        self._started_at = _now()
        self.counters: dict[str, int] = {
            "telemetry_received": 0,
            "telemetry_rejected": 0,
            "commands_issued": 0,
            "commands_acked": 0,
            "commands_failed": 0,
            "acks_received": 0,
            "alarms_raised": 0,
        }
        self.mqtt: dict[str, Any] = {
            "connected": False,
            "broker": None,
            "port": None,
            "client_id": None,
            "subscriptions": [],
            "connected_at": None,
            "last_disconnect_at": None,
            "last_error": None,
            "reconnect_attempts": 0,
            "messages_received": 0,
            "last_message_at": None,
            "state": "starting",
        }

    # ------------------------------------------------------------------ utils
    @property
    def started_at(self) -> float:
        return self._started_at

    def _touch(self, device_id: str) -> Device:
        device = self._devices.get(device_id)
        if device is None:
            device = Device(device_id=device_id, telemetry=deque(maxlen=self.telemetry_maxlen))
            self._devices[device_id] = device
            self._evict_devices_if_needed()
        return device

    def _evict_devices_if_needed(self) -> None:
        """Keep the temporary registry bounded: drop the oldest offline device."""
        while len(self._devices) > self.device_maxlen:
            victims = [d for d in self._devices.values() if not d.online]
            if not victims:
                return
            victims.sort(key=lambda d: d.last_seen or d.first_seen)
            self._devices.pop(victims[0].device_id, None)

    # --------------------------------------------------------------- devices
    def ensure_device(self, device_id: str) -> dict[str, Any]:
        with self._lock:
            device = self._touch(device_id)
            return device.view()

    def get_device(self, device_id: str) -> dict[str, Any] | None:
        with self._lock:
            device = self._devices.get(device_id)
            return device.view() if device else None

    def list_devices(self) -> list[dict[str, Any]]:
        with self._lock:
            return [d.view() for d in sorted(self._devices.values(), key=lambda d: d.device_id)]

    def device_ids(self) -> list[str]:
        with self._lock:
            return sorted(self._devices)

    def set_online(self, device_id: str, online: bool, *, status_text: str | None = None) -> dict[str, Any] | None:
        """Update presence. Returns the transition, or None when nothing changed."""
        with self._lock:
            device = self._touch(device_id)
            if status_text is not None:
                device.status_text = status_text
            if device.online == online:
                if online:
                    device.last_seen = _now()
                return None
            device.online = online
            now = _now()
            if online:
                device.online_since = now
                device.last_seen = now
            else:
                device.online_since = None
            return {
                "device_id": device_id,
                "online": online,
                "at": now,
                "status_text": device.status_text,
                "last_seen": device.last_seen,
            }

    def stale_online_devices(self, max_age: float, *, interval_factor: float = 3.0) -> list[str]:
        """Devices still flagged online whose last telemetry is older than max_age.

        A device is allowed to report as slowly as its own `interval_ms` (the
        firmware permits 200..60000 ms), so the grace period is at least
        `interval_factor` report periods — otherwise a healthy slow reporter
        would flap offline between samples.
        """
        now = _now()
        with self._lock:
            stale: list[str] = []
            for device in self._devices.values():
                if not device.online or device.last_seen is None:
                    continue
                interval = device.config.get("interval_ms")
                grace = max_age
                if isinstance(interval, (int, float)) and not isinstance(interval, bool) and interval > 0:
                    grace = max(max_age, interval_factor * float(interval) / 1000.0)
                if device.last_seen < now - grace:
                    stale.append(device.device_id)
            return stale

    # ------------------------------------------------------------- telemetry
    def record_telemetry(self, device_id: str, record: dict[str, Any]) -> dict[str, Any]:
        """Store one validated telemetry sample and report state transitions."""
        with self._lock:
            device = self._touch(device_id)
            now = _now()
            first_sighting = device.telemetry_count == 0
            came_online = not device.online

            if record.get("threshold_deg") is not None:
                device.config["threshold_deg"] = record["threshold_deg"]
            if record.get("interval_ms") is not None:
                device.config["interval_ms"] = record["interval_ms"]
            if record.get("firmware") is not None:
                device.firmware = record["firmware"]

            faults: list[str] = []
            recovered: list[str] = []
            for key in HEALTH_KEYS:
                value = record.get(key)
                if value is None:
                    continue
                previous = device.health.get(key)
                if value is False and previous is not False:
                    faults.append(key)
                elif value is True and previous is False:
                    recovered.append(key)
                device.health[key] = value
            for key in ("log_dropped", "tilt_deg", "roll_deg", "pitch_deg", "unix_s", "uptime_ms", "sequence"):
                if record.get(key) is not None:
                    device.health[key] = record[key]

            alarm = record.get("alarm")
            alarm_transition: str | None = None
            if alarm is True and not device.alarm_active:
                device.alarm_active = True
                device.alarm_since = record.get("unix_s") or now
                device.alarm_count += 1
                self.counters["alarms_raised"] += 1
                alarm_transition = "raised"
            elif alarm is False and device.alarm_active:
                device.alarm_active = False
                device.alarm_since = None
                alarm_transition = "cleared"

            device.latest = record
            device.telemetry.append(record)
            device.telemetry_count += 1
            device.last_seen = now
            device.online = True
            if came_online:
                device.online_since = now
            self.counters["telemetry_received"] += 1

            return {
                "device_id": device_id,
                "first_sighting": first_sighting,
                "came_online": came_online,
                "alarm_transition": alarm_transition,
                "faults": faults,
                "recovered": recovered,
                "record": record,
                "alarm_active": device.alarm_active,
                "config": dict(device.config),
            }

    def latest_telemetry(self, device_id: str) -> dict[str, Any] | None:
        with self._lock:
            device = self._devices.get(device_id)
            return dict(device.latest) if device and device.latest else None

    def telemetry_history(self, device_id: str, limit: int | None = None) -> list[dict[str, Any]]:
        with self._lock:
            device = self._devices.get(device_id)
            if device is None:
                return []
            items = list(device.telemetry)
            if limit is not None:
                items = items[-limit:]
            return items

    def command_history_snapshot(self, limit: int | None = None) -> list[dict[str, Any]]:
        with self._lock:
            items = list(self._commands)
            return items[-limit:] if limit is not None else items

    # ---------------------------------------------------------------- events
    def add_event(
        self,
        *,
        event_type: str,
        severity: str,
        message: str,
        device_id: str | None = None,
        data: dict[str, Any] | None = None,
        event_id: str | None = None,
    ) -> dict[str, Any]:
        event = {
            "id": event_id or _new_id("evt"),
            "ts": _now(),
            "type": event_type if event_type in EVENT_TYPES else "system",
            "severity": severity if severity in SEVERITIES else "info",
            "message": message,
            "device_id": device_id,
            "data": data or {},
        }
        with self._lock:
            self._events.append(event)
        return event

    def list_events(
        self,
        *,
        limit: int = 100,
        device_id: str | None = None,
        event_type: str | None = None,
        severity: str | None = None,
    ) -> list[dict[str, Any]]:
        with self._lock:
            items: Iterable[dict[str, Any]] = list(self._events)
        if device_id:
            items = [e for e in items if e["device_id"] == device_id]
        if event_type:
            items = [e for e in items if e["type"] == event_type]
        if severity:
            items = [e for e in items if e["severity"] == severity]
        items = list(items)
        return items[-limit:][::-1] if limit else items[::-1]

    # -------------------------------------------------------------- commands
    def create_command(
        self,
        *,
        device_id: str,
        cmd: str,
        value: float | int | None,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        command = {
            "id": _new_id("cmd"),
            "device_id": device_id,
            "cmd": cmd,
            "value": value,
            "payload": payload,
            "state": "pending",
            "detail": None,
            "error": None,
            "issued_at": _now(),
            "published_at": None,
            "acked_at": None,
            "ack": None,
            "acked_ok": None,
        }
        with self._lock:
            self._touch(device_id)
            self._commands.append(command)
            self.counters["commands_issued"] += 1
            return dict(command)

    def _find_command(self, command_id: str) -> dict[str, Any] | None:
        for command in reversed(self._commands):
            if command["id"] == command_id:
                return command
        return None

    def mark_command_published(self, command_id: str, *, topic: str) -> dict[str, Any] | None:
        with self._lock:
            command = self._find_command(command_id)
            if command is None:
                return None
            command["published_at"] = _now()
            command["topic"] = topic
            return dict(command)

    def fail_command(self, command_id: str, error: str) -> dict[str, Any] | None:
        with self._lock:
            command = self._find_command(command_id)
            if command is None:
                return None
            command["state"] = "failed"
            command["error"] = error
            command["acked_at"] = _now()
            self.counters["commands_failed"] += 1
            return dict(command)

    def ack_command(self, device_id: str, ack: dict[str, Any]) -> dict[str, Any] | None:
        """Attach an ACK to the newest pending command of the same kind."""
        cmd_name = ack.get("cmd")
        with self._lock:
            device = self._touch(device_id)
            device.last_ack = ack
            self.counters["acks_received"] += 1
            matched: dict[str, Any] | None = None
            for command in reversed(self._commands):
                if command["device_id"] != device_id or command["state"] != "pending":
                    continue
                if cmd_name is not None and command["cmd"] != cmd_name:
                    continue
                matched = command
                break
            if matched is None:
                return None
            ok = ack.get("ok")
            matched["ack"] = ack
            matched["acked_ok"] = ok
            matched["acked_at"] = _now()
            matched["detail"] = ack.get("detail")
            if ok is False:
                matched["state"] = "rejected"
                self.counters["commands_failed"] += 1
            else:
                matched["state"] = "acked"
                self.counters["commands_acked"] += 1
            return dict(matched)

    def expire_commands(self, timeout: float) -> list[dict[str, Any]]:
        """Mark pending commands whose ACK never arrived as timed out."""
        cutoff = _now() - timeout
        expired: list[dict[str, Any]] = []
        with self._lock:
            for command in self._commands:
                if command["state"] == "pending" and (command["published_at"] or command["issued_at"]) < cutoff:
                    command["state"] = "timeout"
                    command["error"] = f"no ACK within {timeout:g}s"
                    command["acked_at"] = _now()
                    self.counters["commands_failed"] += 1
                    expired.append(dict(command))
        return expired

    # --------------------------------------------------------------- mqtt/agg
    def set_mqtt_status(self, **fields: Any) -> dict[str, Any]:
        with self._lock:
            self.mqtt.update(fields)
            return dict(self.mqtt)

    def mqtt_status(self) -> dict[str, Any]:
        with self._lock:
            return dict(self.mqtt)

    def increment(self, key: str, amount: int = 1) -> None:
        with self._lock:
            self.counters[key] = self.counters.get(key, 0) + amount

    def stats(self) -> dict[str, Any]:
        with self._lock:
            devices = list(self._devices.values())
            online = [d for d in devices if d.online]
            tilts = [
                d.latest["tilt_deg"]
                for d in devices
                if d.latest and isinstance(d.latest.get("tilt_deg"), (int, float))
            ]
            temps = [
                d.latest["temperature_c"]
                for d in devices
                if d.latest and isinstance(d.latest.get("temperature_c"), (int, float))
            ]
            pressures = [
                d.latest["pressure_pa"]
                for d in devices
                if d.latest and isinstance(d.latest.get("pressure_pa"), (int, float))
            ]
            return {
                "server_time": _now(),
                "uptime_s": _now() - self._started_at,
                "devices_total": len(devices),
                "devices_online": len(online),
                "devices_offline": len(devices) - len(online),
                "active_alarms": sum(1 for d in devices if d.alarm_active),
                "avg_tilt_deg": round(sum(tilts) / len(tilts), 2) if tilts else None,
                "latest_temperature_c": temps[-1] if temps else None,
                "latest_pressure_pa": pressures[-1] if pressures else None,
                "telemetry_maxlen": self.telemetry_maxlen,
                "event_maxlen": self.event_maxlen,
                "command_maxlen": self.command_maxlen,
                "counters": dict(self.counters),
                "mqtt": dict(self.mqtt),
            }

    def snapshot(self, *, event_limit: int = 80, command_limit: int = 40) -> dict[str, Any]:
        """Bootstrap payload sent to every newly connected dashboard client."""
        with self._lock:
            devices = [d.view() for d in sorted(self._devices.values(), key=lambda d: d.device_id)]
            history = {d.device_id: list(d.telemetry)[-300:] for d in self._devices.values()}
            events = list(self._events)[-event_limit:][::-1]
            commands = list(self._commands)[-command_limit:][::-1]
        return {
            "devices": devices,
            "history": history,
            "events": events,
            "commands": commands,
            "stats": self.stats(),
        }
