"""Device command endpoint and command history."""

from __future__ import annotations

from flask import Blueprint, jsonify, request

from routes.common import DEFAULT_LIMIT, error, int_arg
from services.command_service import CommandError, CommandService
from state import AppState


def create_blueprint(state: AppState, service: CommandService) -> Blueprint:
    bp = Blueprint("commands", __name__, url_prefix="/api")

    @bp.get("/commands")
    def list_commands():
        device_id = request.args.get("device_id") or None
        limit = int_arg("limit", DEFAULT_LIMIT)
        items = service.list_commands(device_id=device_id, limit=limit)
        return jsonify({"commands": items, "count": len(items)})

    @bp.post("/devices/<device_id>/commands")
    def send_command(device_id: str):
        if not request.is_json:
            return error("Content-Type must be application/json", 415)
        try:
            command, status = service.issue(device_id, request.get_json(silent=True))
        except CommandError as exc:
            return error(str(exc), exc.status)
        return jsonify({"command": command, "message": "Command queued; waiting for device acknowledgement"}), status

    return bp
