"""Command service: validation, publish, ACK matching, timeout handling.

A command is never reported as successful before the device ACKs it. Until an
ACK arrives the state stays `pending`; the watchdog later marks it `timeout`.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Callable

from config import Settings
from mqtt_client import MqttBridge
from services.telemetry_service import coerce_bool, coerce_int, coerce_number, parse_json_object, valid_device_id
from state import AppState

log = logging.getLogger(__name__)

#: cmd -> (value required?, min, max, integer)
#: Ranges mirror the ESP32 firmware command handlers: threshold 1..180 °,
#: interval whole milliseconds 200..60000. Rejecting here keeps the dashboard
#: from sending a command the device would answer with `ok:false`.
COMMAND_SPECS: dict[str, tuple[bool, float | None, float | None, bool]] = {
    "zero": (False, None, None, False),
    "threshold": (True, 1.0, 180.0, False),
    "interval": (True, 200.0, 60_000.0, True),
    "status": (False, None, None, False),
}


class CommandError(ValueError):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def build_command_payload(cmd: str, value: float | int | None) -> dict[str, Any]:
    return {"cmd": cmd} if value is None else {"cmd": cmd, "value": value}


def validate_command_request(body: Any) -> tuple[str, float | int | None]:
    if not isinstance(body, dict):
        raise CommandError("Request body must be a JSON object")
    cmd = body.get("cmd")
    if not isinstance(cmd, str) or cmd.strip() not in COMMAND_SPECS:
        raise CommandError(f"Unknown command. Supported: {', '.join(sorted(COMMAND_SPECS))}")
    cmd = cmd.strip()
    needs_value, minimum, maximum, want_int = COMMAND_SPECS[cmd]
    raw_value = body.get("value")
    if not needs_value:
        if raw_value not in (None, ""):
            raise CommandError(f"Command '{cmd}' does not take a value")
        return cmd, None
    if raw_value is None:
        raise CommandError(f"Command '{cmd}' requires a numeric 'value'")
    number = coerce_number(raw_value, minimum=minimum, maximum=maximum)
    if number is None:
        raise CommandError(f"'value' for '{cmd}' must be a finite number between {minimum:g} and {maximum:g}")
    if want_int and number != int(number):
        raise CommandError(f"'value' for '{cmd}' must be a whole number of ms between {minimum:g} and {maximum:g}")
    return cmd, coerce_int(number) if want_int else number


class CommandService:
    def __init__(
        self,
        state: AppState,
        settings: Settings,
        *,
        bridge: MqttBridge,
        broadcast: Callable[[str, dict[str, Any]], None],
    ) -> None:
        self._state = state
        self._settings = settings
        self._bridge = bridge
        self._broadcast = broadcast

    def list_commands(self, *, device_id: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        commands = self._state.command_history_snapshot()
        if device_id:
            commands = [c for c in commands if c["device_id"] == device_id]
        return commands[-limit:][::-1]

    def issue(self, device_id: str, body: Any) -> tuple[dict[str, Any], int]:
        if not valid_device_id(device_id):
            raise CommandError("Invalid device id", status=400)
        cmd, value = validate_command_request(body)
        if self._state.get_device(device_id) is None:
            raise CommandError(f"Unknown device '{device_id}'", status=404)
        if not self._bridge.status["connected"]:
            raise CommandError("MQTT broker is not connected", status=503)

        payload = build_command_payload(cmd, value)
        command = self._state.create_command(device_id=device_id, cmd=cmd, value=value, payload=payload)
        topic = self._settings.command_topic(device_id)
        ok, error = self._bridge.publish_command(device_id, payload)
        if ok:
            command = self._state.mark_command_published(command["id"], topic=topic) or command
            self._broadcast("command_update", {"command": command})
            log.info("Published command %s to %s: %s", command["id"], topic, payload)
            return command, 202
        failed = self._state.fail_command(command["id"], error or "publish failed") or command
        self._broadcast("command_update", {"command": failed})
        self._broadcast(
            "event_new",
            self._state.add_event(
                event_type="command",
                severity="warning",
                device_id=device_id,
                message=f"Command '{cmd}' could not be published: {error}",
                data={"command_id": command["id"], "error": error},
            ),
        )
        return failed, 503

    def handle_ack(self, topic_device: str | None, raw: bytes) -> None:
        payload = parse_json_object(raw)
        if payload is None:
            log.warning("Ignoring malformed ACK from %s", topic_device)
            return
        device_id = valid_device_id(payload.get("device")) or topic_device
        if not device_id:
            log.warning("Ignoring ACK without a device id: %s", payload)
            return
        cmd = payload.get("cmd")
        if not isinstance(cmd, str) or not cmd.strip():
            log.warning("Ignoring ACK without a command name from %s", device_id)
            return

        ack = {
            "device": device_id,
            "cmd": cmd.strip(),
            "ok": coerce_bool(payload.get("ok")),
            "detail": payload.get("detail") if isinstance(payload.get("detail"), str) else None,
            "uptime_ms": coerce_int(payload.get("uptime_ms"), minimum=0),
            "received_at": time.time(),
        }
        command = self._state.ack_command(device_id, ack)
        self._broadcast("command_ack", {"device_id": device_id, "ack": ack, "command": command})

        if command is None:
            self._broadcast(
                "event_new",
                self._state.add_event(
                    event_type="command",
                    severity="warning",
                    device_id=device_id,
                    message=f"Unsolicited ACK for '{cmd}' (no pending command)",
                    data={"ack": ack},
                ),
            )
            return
        ok = ack["ok"] is not False
        self._broadcast(
            "event_new",
            self._state.add_event(
                event_type="command",
                severity="info" if ok else "warning",
                device_id=device_id,
                message=(
                    f"Command '{cmd}' acknowledged"
                    + (f": {ack['detail']}" if ack["detail"] else "")
                    if ok
                    else f"Command '{cmd}' rejected" + (f": {ack['detail']}" if ack["detail"] else "")
                ),
                data={"command_id": command["id"], "ack": ack},
            ),
        )
        log.info("ACK received for command %s (%s)", command["id"], command["state"])

    def expire_pending(self) -> None:
        for command in self._state.expire_commands(self._settings.command_ack_timeout):
            log.warning("Command %s timed out", command["id"])
            self._broadcast("command_update", {"command": command})
            self._broadcast(
                "event_new",
                self._state.add_event(
                    event_type="command",
                    severity="warning",
                    device_id=command["device_id"],
                    message=f"Command '{command['cmd']}' timed out after {self._settings.command_ack_timeout:g}s",
                    data={"command_id": command["id"]},
                ),
            )
