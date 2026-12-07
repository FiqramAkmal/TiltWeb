"""Device registry endpoints."""

from __future__ import annotations

from flask import Blueprint, jsonify

from routes.common import error
from state import AppState


def create_blueprint(state: AppState) -> Blueprint:
    bp = Blueprint("devices", __name__, url_prefix="/api/devices")

    @bp.get("")
    def list_devices():
        devices = state.list_devices()
        devices.sort(key=lambda d: (not d["online"], d["device_id"]))
        return jsonify(
            {
                "devices": devices,
                "count": len(devices),
                "online": sum(1 for d in devices if d["online"]),
            }
        )

    @bp.get("/<device_id>")
    def device_detail(device_id: str):
        device = state.get_device(device_id)
        if device is None:
            return error(f"Unknown device '{device_id}'", 404)
        history = state.telemetry_history(device_id)
        events = state.list_events(device_id=device_id, limit=20)
        device["history_count"] = len(history)
        device["recent_events"] = events
        device["recent_telemetry"] = history[-60:]
        return jsonify({"device": device})

    return bp
