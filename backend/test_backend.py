"""Runnable checks for the state machine, validation and REST contract.

    cd backend && python test_backend.py

No broker required: a stub bridge replaces paho, so the test exercises
in-memory behaviour only. Everything is assert-based; exit code 1 on failure.
"""

from __future__ import annotations

import csv
import io
import json
import math
import time

from config import Settings
from services.command_service import CommandService, validate_command_request
from services.telemetry_service import TelemetryService, normalize_telemetry, valid_device_id
from state import AppState


class StubBridge:
    """Records published commands; reports the broker as connected."""

    def __init__(self) -> None:
        self.published: list[tuple[str, dict]] = []
        self.status = {"connected": True}

    def publish_command(self, device_id: str, payload: dict) -> tuple[bool, None]:
        self.published.append((device_id, payload))
        return True, None


def make_services(*, connected: bool = True):
    settings = Settings(mqtt_client_id="test", command_ack_timeout=0.2)
    state = AppState(telemetry_maxlen=3, event_maxlen=5, command_maxlen=4, device_maxlen=2)
    emitted: list[tuple[str, dict]] = []

    def broadcast(event: str, payload: dict) -> None:
        emitted.append((event, payload))

    telemetry = TelemetryService(state, settings, broadcast=broadcast)
    bridge = StubBridge()
    bridge.status = {"connected": connected}
    commands = CommandService(state, settings, bridge=bridge, broadcast=broadcast)  # type: ignore[arg-type]
    return state, telemetry, commands, bridge, emitted


def sample(**overrides):
    payload = {
        "device": "tilt-A1B2C3D4",
        "sequence": 1,
        "uptime_ms": 1000,
        "unix_s": int(time.time()),
        "imu_ok": True,
        "tilt_valid": True,
        "tilt_deg": 12.5,
        "roll_deg": 5.2,
        "pitch_deg": 8.1,
        "alarm": False,
        "threshold_deg": 30,
        "interval_ms": 1000,
        "bmp_ok": True,
        "temperature_c": 28.5,
        "pressure_pa": 100800,
        "sd_ok": True,
        "log_dropped": 0,
    }
    payload.update(overrides)
    return payload


def test_normalisation():
    record = normalize_telemetry(sample(tilt_deg=float("nan"), roll_deg=float("inf"), temperature_c="abc"), "tilt-A1B2C3D4")
    assert "tilt_deg" not in record, "NaN must be dropped, not stored"
    assert "roll_deg" not in record, "inf must be dropped"
    assert "temperature_c" not in record, "unparsable string must be dropped"
    assert record["pitch_deg"] == 8.1
    assert record["interval_ms"] == 1000 and isinstance(record["interval_ms"], int)
    assert record["pressure_pa"] == 100800
    assert record["alarm"] is False

    # boolean coercion + implicit numeric strings, no invented zeros
    record = normalize_telemetry({"alarm": 1, "imu_ok": "true", "tilt_deg": "17.4", "firmware": "x" * 90}, "d")
    assert record["alarm"] is True and record["imu_ok"] is True
    assert record["tilt_deg"] == 17.4
    assert len(record["firmware"]) <= 48

    # out-of-range rejected, not clamped
    assert "tilt_deg" not in normalize_telemetry({"tilt_deg": 400}, "d")
    assert valid_device_id("tilt-ABCD1234") == "tilt-ABCD1234"
    assert valid_device_id("bad id") is None
    assert valid_device_id("x" * 80) is None


def test_state_transitions():
    state, telemetry, _, _, emitted = make_services()
    telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample()).encode())
    device = state.get_device("tilt-A1B2C3D4")
    assert device and device["online"] is True and device["telemetry_count"] == 1
    assert device["config"]["threshold_deg"] == 30
    assert device["alarm_active"] is False

    telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample(sequence=2, tilt_deg=42, alarm=True)).encode())
    device = state.get_device("tilt-A1B2C3D4")
    assert device["alarm_active"] is True and device["alarm_count"] == 1
    assert any(event == "alarm_update" and payload["transition"] == "raised" for event, payload in emitted)

    telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample(sequence=3, tilt_deg=3, alarm=False)).encode())
    assert state.get_device("tilt-A1B2C3D4")["alarm_active"] is False

    # bounded telemetry deque
    for sequence in range(4, 12):
        telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample(sequence=sequence)).encode())
    assert len(state.telemetry_history("tilt-A1B2C3D4")) == 3

    events = state.list_events(limit=100)
    assert len(events) <= 5 and all("id" in event for event in events)

    # malformed payloads never explode and never create devices
    assert telemetry.ingest("tilt-ZZZZ0000", b"{not json") is None
    assert telemetry.ingest("tilt-ZZZZ0001", json.dumps({"foo": "bar"}).encode()) is None
    assert telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample(device="tilt-OTHER")).encode()) is None
    assert state.get_device("tilt-OTHER") is None


def test_presence_and_lwt():
    state, telemetry, _, _, _ = make_services()
    status = json.dumps({"device": "tilt-A1B2C3D4", "status": "online"}).encode()
    telemetry.handle_status("tilt-A1B2C3D4", status)
    assert state.get_device("tilt-A1B2C3D4")["online"] is True

    telemetry.handle_status("tilt-A1B2C3D4", json.dumps({"status": "offline", "detail": "last will"}).encode())
    assert state.get_device("tilt-A1B2C3D4")["online"] is False

    # stale telemetry also marks a device offline
    telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample()).encode())
    device = state._devices["tilt-A1B2C3D4"]  # noqa: SLF001 - deliberate clock injection
    device.last_seen = time.time() - 120
    assert state.stale_online_devices(15) == ["tilt-A1B2C3D4"]

def test_stale_retained_status_is_not_trusted():
    state, telemetry, _, _, _ = make_services()
    # A retained `online` from a device that stopped an hour ago must not resurrect it.
    stale = json.dumps({"device": "tilt-A1B2C3D4", "status": "online", "unix_s": time.time() - 3600}).encode()
    telemetry.handle_status("tilt-A1B2C3D4", stale)
    device = state.get_device("tilt-A1B2C3D4")
    assert device["online"] is False
    assert "stale retained status" in (device["status_text"] or "")

    # A fresh status is still trusted.
    fresh = json.dumps({"device": "tilt-A1B2C3D4", "status": "online", "unix_s": time.time()}).encode()
    telemetry.handle_status("tilt-A1B2C3D4", fresh)
    assert state.get_device("tilt-A1B2C3D4")["online"] is True


def test_slow_reporter_keeps_presence():
    state, telemetry, _, _, _ = make_services()
    # Firmware allows report_ms up to 60000; the sweep must not flap such a node.
    telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample(interval_ms=60000)).encode())
    device = state._devices["tilt-A1B2C3D4"]  # noqa: SLF001 - deliberate clock injection
    device.last_seen = time.time() - 30
    assert state.stale_online_devices(15) == []

    device.last_seen = time.time() - 200  # past 3 report periods
    assert state.stale_online_devices(15) == ["tilt-A1B2C3D4"]


def test_command_validation():
    assert validate_command_request({"cmd": "zero"}) == ("zero", None)
    assert validate_command_request({"cmd": "status"}) == ("status", None)
    assert validate_command_request({"cmd": "threshold", "value": 31.5}) == ("threshold", 31.5)
    assert validate_command_request({"cmd": "threshold", "value": 1}) == ("threshold", 1)
    assert validate_command_request({"cmd": "threshold", "value": 180}) == ("threshold", 180)
    assert validate_command_request({"cmd": "interval", "value": "1500"}) == ("interval", 1500)
    # Firmware contract: whole ms 200..60000.
    assert validate_command_request({"cmd": "interval", "value": 200}) == ("interval", 200)
    assert validate_command_request({"cmd": "interval", "value": 60000}) == ("interval", 60000)
    rejected = (
        {"cmd": "reboot"},
        {"cmd": "threshold"},
        {"cmd": "threshold", "value": 0},
        {"cmd": "threshold", "value": 0.5},
        {"cmd": "threshold", "value": 181},
        {"cmd": "interval", "value": 50},
        {"cmd": "interval", "value": 199},
        {"cmd": "interval", "value": 60001},
        {"cmd": "interval", "value": 250.5},
        {"cmd": "zero", "value": 1},
        [],
    )
    for body in rejected:
        try:
            validate_command_request(body)
        except ValueError:
            continue
        raise AssertionError(f"expected rejection for {body}")


def test_command_ack_and_timeout():
    state, telemetry, commands, bridge, emitted = make_services()
    telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample()).encode())

    command, status = commands.issue("tilt-A1B2C3D4", {"cmd": "threshold", "value": 45})
    assert status == 202 and command["state"] == "pending"
    assert bridge.published[-1] == ("tilt-A1B2C3D4", {"cmd": "threshold", "value": 45})

    commands.handle_ack(
        "tilt-A1B2C3D4",
        json.dumps({"cmd": "threshold", "ok": True, "detail": "Saved", "uptime_ms": 120000}).encode(),
    )
    acked = [item for item in commands.list_commands(device_id="tilt-A1B2C3D4") if item["id"] == command["id"]][0]
    assert acked["state"] == "acked" and acked["detail"] == "Saved" and acked["acked_ok"] is True
    assert state.get_device("tilt-A1B2C3D4")["last_ack"]["cmd"] == "threshold"

    # rejected ACK is not success
    second, _ = commands.issue("tilt-A1B2C3D4", {"cmd": "interval", "value": 2000})
    commands.handle_ack("tilt-A1B2C3D4", json.dumps({"cmd": "interval", "ok": False, "detail": "nope"}).encode())
    rejected = [item for item in commands.list_commands(device_id="tilt-A1B2C3D4") if item["id"] == second["id"]][0]
    assert rejected["state"] == "rejected"

    # silence becomes a timeout, never a fake success
    third, _ = commands.issue("tilt-A1B2C3D4", {"cmd": "zero"})
    assert third["state"] == "pending"
    time.sleep(0.3)
    commands.expire_pending()
    timed_out = [item for item in commands.list_commands(device_id="tilt-A1B2C3D4") if item["id"] == third["id"]][0]
    assert timed_out["state"] == "timeout"
    assert all(payload.get("command", {}).get("state") != "acked" for event, payload in emitted if event == "command_update" and payload.get("command", {}).get("id") == third["id"])

    # bounded command deque (maxlen=4)
    for value in (10, 20, 30, 40):
        commands.issue("tilt-A1B2C3D4", {"cmd": "threshold", "value": value})
    assert len(state.command_history_snapshot()) == 4


def test_rest_contract():
    import app as app_module

    settings = Settings(mqtt_broker="127.0.0.1", mqtt_port=1, mqtt_client_id="test-http", command_ack_timeout=0.2)
    flask_app, _socketio = app_module.create_app(settings)
    state = flask_app.extensions["sister6"]["state"]
    telemetry = flask_app.extensions["sister6"]["services"]["telemetry"]
    telemetry.ingest("tilt-A1B2C3D4", json.dumps(sample()).encode())
    client = flask_app.test_client()

    assert client.get("/api/health").status_code == 200
    devices = client.get("/api/devices").get_json()
    assert devices["count"] == 1 and devices["devices"][0]["device_id"] == "tilt-A1B2C3D4"

    assert client.get("/api/devices/nope").status_code == 404
    assert client.get("/api/devices/nope/telemetry").status_code == 404
    assert client.get("/api/devices/tilt-A1B2C3D4/telemetry").status_code == 200
    history = client.get("/api/devices/tilt-A1B2C3D4/history?limit=10").get_json()
    assert history["count"] == 1 and history["records"][0]["tilt_deg"] == 12.5

    events = client.get("/api/events?limit=5").get_json()
    assert events["count"] >= 1
    assert client.get("/api/events?type=bogus").status_code == 400

    # MQTT is down in this app instance -> command must be refused, not queued
    response = client.post("/api/devices/tilt-A1B2C3D4/commands", json={"cmd": "zero"})
    assert response.status_code == 503, response.get_json()
    assert client.post("/api/devices/tilt-A1B2C3D4/commands", data="cmd=zero").status_code == 415
    assert client.post("/api/devices/nope/commands", json={"cmd": "zero"}).status_code == 404
    assert client.post("/api/devices/tilt-A1B2C3D4/commands", json={"cmd": "nope"}).status_code == 400

    csv_response = client.get("/api/devices/tilt-A1B2C3D4/telemetry.csv")
    assert csv_response.status_code == 200
    assert "attachment" in csv_response.headers["Content-Disposition"]
    rows = list(csv.DictReader(io.StringIO(csv_response.get_data(as_text=True))))
    assert len(rows) == 1 and rows[0]["tilt_deg"] == "12.5" and rows[0]["device_unix_s"]

    alarm_csv = client.get("/api/events.csv?type=alarm")
    assert alarm_csv.status_code == 200 and "tilt_deg" in alarm_csv.get_data(as_text=True).splitlines()[0]

    mqtt = flask_app.extensions["sister6"]["mqtt"]
    mqtt.stop()


def main() -> int:
    tests = [
        test_normalisation,
        test_state_transitions,
        test_presence_and_lwt,
        test_stale_retained_status_is_not_trusted,
        test_slow_reporter_keeps_presence,
        test_command_validation,
        test_command_ack_and_timeout,
        test_rest_contract,
    ]
    for test in tests:
        test()
        print(f"ok  {test.__name__}")
    assert not math.isnan(0.0)
    print(f"\n{len(tests)} checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
