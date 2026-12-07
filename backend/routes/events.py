"""Event/alarm history endpoints plus alarm CSV export."""

from __future__ import annotations

from flask import Blueprint, jsonify, request

from routes.common import DEFAULT_LIMIT, csv_response, error, int_arg, iso
from state import EVENT_TYPES, SEVERITIES, AppState

EVENT_COLUMNS = (
    ("ts", "timestamp_utc"),
    ("type", "type"),
    ("severity", "severity"),
    ("device_id", "device"),
    ("message", "message"),
    ("data", "data_json"),
)

ALARM_COLUMNS = (
    ("ts", "timestamp_utc"),
    ("severity", "severity"),
    ("device_id", "device"),
    ("message", "message"),
    ("tilt_deg", "tilt_deg"),
    ("threshold_deg", "threshold_deg"),
    ("roll_deg", "roll_deg"),
    ("pitch_deg", "pitch_deg"),
)


def _flatten(rows: list[dict]) -> list[dict]:
    """Lift the alarm payload out of `data` so the CSV is readable in Excel."""
    flat: list[dict] = []
    for row in rows:
        data = row.get("data") or {}
        flat.append(
            {
                **row,
                **{key: data.get(key) for key in ("tilt_deg", "threshold_deg", "roll_deg", "pitch_deg")},
                "ts": iso(row.get("ts")),
                "data": None if not data else str(data),
            }
        )
    return flat


def create_blueprint(state: AppState) -> Blueprint:
    bp = Blueprint("events", __name__, url_prefix="/api")

    @bp.get("/events")
    def list_events():
        event_type = request.args.get("type")
        severity = request.args.get("severity")
        if event_type and event_type not in EVENT_TYPES:
            return error(f"Unknown event type. Supported: {', '.join(EVENT_TYPES)}", 400)
        if severity and severity not in SEVERITIES:
            return error(f"Unknown severity. Supported: {', '.join(SEVERITIES)}", 400)
        limit = int_arg("limit", DEFAULT_LIMIT)
        events = state.list_events(
            limit=limit,
            device_id=request.args.get("device_id") or None,
            event_type=event_type,
            severity=severity,
        )
        return jsonify({"events": events, "count": len(events), "capacity": state.event_maxlen})

    @bp.get("/events.csv")
    def events_csv():
        event_type = request.args.get("type", "alarm")
        if event_type not in EVENT_TYPES:
            return error(f"Unknown event type. Supported: {', '.join(EVENT_TYPES)}", 400)
        rows = _flatten(
            state.list_events(
                limit=state.event_maxlen,
                device_id=request.args.get("device_id") or None,
                event_type=event_type,
            )
        )
        columns = ALARM_COLUMNS if event_type == "alarm" else EVENT_COLUMNS
        return csv_response(f"sister6_{event_type}_history.csv", rows, columns)

    return bp
