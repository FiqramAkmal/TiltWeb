"""Telemetry endpoints: latest sample, bounded history and CSV export."""

from __future__ import annotations

from flask import Blueprint, jsonify

from routes.common import DEFAULT_LIMIT, csv_response, error, int_arg, iso
from state import AppState

TELEMETRY_COLUMNS = (
    ("received_at", "received_at_utc"),
    ("unix_s", "device_unix_s"),
    ("sequence", "sequence"),
    ("tilt_deg", "tilt_deg"),
    ("roll_deg", "roll_deg"),
    ("pitch_deg", "pitch_deg"),
    ("alarm", "alarm"),
    ("threshold_deg", "threshold_deg"),
    ("temperature_c", "temperature_c"),
    ("pressure_pa", "pressure_pa"),
    ("imu_ok", "imu_ok"),
    ("tilt_valid", "tilt_valid"),
    ("bmp_ok", "bmp_ok"),
    ("sd_ok", "sd_ok"),
    ("log_dropped", "log_dropped"),
    ("interval_ms", "interval_ms"),
    ("uptime_ms", "uptime_ms"),
)


def create_blueprint(state: AppState) -> Blueprint:
    bp = Blueprint("telemetry", __name__, url_prefix="/api/devices/<device_id>")

    @bp.get("/telemetry")
    def latest(device_id: str):
        device = state.get_device(device_id)
        if device is None:
            return error(f"Unknown device '{device_id}'", 404)
        latest_record = device["latest"]
        if latest_record is None:
            return error(f"No telemetry received from '{device_id}' yet", 404)
        return jsonify(
            {
                "device_id": device_id,
                "latest": latest_record,
                "config": device["config"],
                "health": device["health"],
                "alarm_active": device["alarm_active"],
                "telemetry_count": device["telemetry_count"],
                "online": device["online"],
            }
        )

    @bp.get("/history")
    def history(device_id: str):
        device = state.get_device(device_id)
        if device is None:
            return error(f"Unknown device '{device_id}'", 404)
        limit = int_arg("limit", DEFAULT_LIMIT)
        records = state.telemetry_history(device_id, limit=limit)
        return jsonify(
            {
                "device_id": device_id,
                "count": len(records),
                "capacity": state.telemetry_maxlen,
                "records": records,
            }
        )

    @bp.get("/telemetry.csv")
    def telemetry_csv(device_id: str):
        if state.get_device(device_id) is None:
            return error(f"Unknown device '{device_id}'", 404)
        limit = int_arg("limit", state.telemetry_maxlen)
        records = state.telemetry_history(device_id, limit=limit)
        rows = [{**record, "received_at": iso(record.get("received_at"))} for record in records]
        filename = f"sister6_{device_id}_telemetry.csv"
        return csv_response(filename, rows, TELEMETRY_COLUMNS)

    return bp
