"""REST blueprints. Each factory is handed the in-memory state it serves."""

from __future__ import annotations

from flask import Flask

from routes import commands, devices, events, telemetry
from services.command_service import CommandService
from state import AppState


def register_blueprints(app: Flask, *, state: AppState, command_service: CommandService) -> None:
    app.register_blueprint(devices.create_blueprint(state))
    app.register_blueprint(telemetry.create_blueprint(state))
    app.register_blueprint(commands.create_blueprint(state, command_service))
    app.register_blueprint(events.create_blueprint(state))
