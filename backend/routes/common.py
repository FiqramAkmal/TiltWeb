"""Shared helpers for the REST layer (never touches persistent storage)."""

from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from typing import Any, Iterable, Sequence

from flask import Response, jsonify, request

DEFAULT_LIMIT = 200
MAX_LIMIT = 1000


def error(message: str, status: int) -> tuple[Response, int]:
    return jsonify({"error": message, "status": status}), status


def int_arg(name: str, default: int, *, minimum: int = 1, maximum: int = MAX_LIMIT) -> int:
    raw = request.args.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(minimum, min(maximum, value))


def iso(ts: float | int | None) -> str:
    if not ts:
        return ""
    return datetime.fromtimestamp(float(ts), tz=timezone.utc).isoformat(timespec="milliseconds")


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        return f"{value:.3f}".rstrip("0").rstrip(".")
    return str(value)


def csv_response(filename: str, rows: Iterable[dict[str, Any]], columns: Sequence[tuple[str, str]]) -> Response:
    """Build a CSV download in memory — nothing is written to disk."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow([label for _, label in columns])
    for row in rows:
        writer.writerow([_cell(row.get(key)) for key, _ in columns])
    response = Response(buffer.getvalue(), mimetype="text/csv; charset=utf-8")
    response.headers["Content-Disposition"] = f'attachment; filename="{filename}"'
    response.headers["Cache-Control"] = "no-store"
    return response
