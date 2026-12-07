# SISTER6 · Real-time tilt monitoring

Industrial-style, real-time dashboard for the **SISTER6 ESP32-S3 Tilt Monitoring System**. Flask owns the REST API, MQTT client, and Socket.IO event stream; the UI is plain HTML/CSS/ES modules served directly by Flask. **There is no database**: device registry, telemetry, events, and command records live in bounded Python memory and disappear on backend restart.

## Features

- Overview KPIs, per-device live telemetry, signed roll/pitch and tilt trends, separate temperature/pressure plot scales, alarm/event history, device registry, and MQTT command console.
- Interactive Three.js platform attitude model; drag to orbit, zoom, choose camera presets, toggle axes/level reference. Orientation uses a documented right-handed sensor frame (`+X` nose, `+Y` left, `+Z` up) and reported roll/pitch. The frame is a declared convention, **not verified from payload**; raw `ax/ay/az/gx/gy/gz` are not published.
- IBM Plex Sans / Mono typography, warm light industrial palette, responsive dashboards, Flask-SocketIO updates, and a dedicated low-latency live instrument panel. Three.js, Framer Motion's DOM build, and Socket.IO client are vendored in `frontend/vendor/`; **no React, TypeScript, Vite, Tailwind, or npm runtime/build step**.
- In-memory bounded storage: 1,000 telemetry records per device, 500 event records, 200 commands; temporary registry capped at 256 devices.
- `zero`, `threshold`, `interval`, and `status` commands remain pending until a matching device ACK. Alarm state represents measured/latching tilt condition, not a buzzer output.
- CSV downloads for current telemetry and alarm records; optional local pure-Python broker and multi-device simulator.

## Requirements

- Python 3.11+.
- MQTT broker (external broker, or the optional `amqtt` development broker).
- No Node.js or npm required to run the frontend.

## Install

From project root:

```bash
python3 -m venv .venv
source .venv/bin/activate              # Windows PowerShell: .venv\\Scripts\\Activate.ps1
python -m pip install -r backend/requirements.txt
# Optional, for the local broker and tests:
python -m pip install -r backend/requirements-dev.txt
cp backend/.env.example backend/.env   # optional; defaults target localhost:1883
```

## Run

**One file configures everything:** `backend/.env` is read by the Flask backend *and* the simulator (`app.py`, `simulator.py`, `config.load_settings`). Point it at your broker once — no process needs broker flags.

```bash
cp backend/.env.example backend/.env   # then edit MQTT_* to your broker
```

Do you only need local hardware-free testing? Start the bundled broker first:

```bash
cd backend
../.venv/bin/python dev_broker.py --host 127.0.0.1 --port 1883
```

In another terminal, start Flask (it also serves the frontend):

```bash
cd backend
../.venv/bin/python app.py
```

Open **http://127.0.0.1:8000/**. To discover devices without hardware, run in a third terminal:

```bash
cd backend
../.venv/bin/python simulator.py          # devices, ids and interval come from .env
```

The simulator publishes retained online status, telemetry and LWT-compatible offline status, and responds to all four supported commands. The development broker accepts anonymous local connections; do not expose it to a network.

### Reporting interval

`SIM_INTERVAL_MS` in `backend/.env` sets the per-device sampling period; `--interval` overrides it for one run.

| `SIM_INTERVAL_MS` | Rate per device | Notes |
| --- | --- | --- |
| `100` (default) | 10 Hz | Works on cloud and local; the client jitter buffer replays it evenly |
| `20` | 50 Hz | Local broker; a shared cloud broker clumps this badly |
| `1` | ~1 kHz | Local `dev_broker.py` only — measured 968 msg/s end-to-end on loopback |

**Cloud brokers batch.** Measured against HiveMQ Cloud Serverless: the simulator sends a clean 100 ms cadence (`uptime_ms` p50 = 100 ms), but delivery to any subscriber arrives in clumps — p50 10 ms, p90 490 ms between frames, ~5 samples back-to-back then ~500 ms of silence. The same code against `dev_broker.py` on loopback is even (p50 99.9 ms, max 106 ms); at 2 Hz the cloud broker is even too, so this is a broker-side delivery limit, not the app.

Because of that, `frontend/src/services/realtime.js` buffers telemetry per device and replays it on a steady clock derived from the device's `interval_ms` (measured display spacing with the buffer: p50 98 ms, p90 131 ms). Cost: at most one clump of extra latency, which the data had already accumulated in transit. Streams at ≥80 Hz bypass the buffer. Below 20 ms the simulator logs a warning, since a managed broker plus Socket.IO plus the browser throttle long before 1 kHz — and 1 kHz × 2 devices is roughly 1.3 TB/month against HiveMQ Cloud's 10 GB quota.

## MQTT configuration

`backend/.env` is the single source of truth for both processes. A stdlib loader reads it first; real environment variables still win, so containers/CI can override. Every key is documented in `backend/.env.example`.

```dotenv
# HiveMQ Cloud example (TLS required on 8883)
MQTT_BROKER=50377e16722143e2b1635f900b328405.s1.eu.hivemq.cloud
MQTT_PORT=8883
MQTT_USERNAME=sister6
MQTT_PASSWORD=change-me
MQTT_CLIENT_ID=sister6-dashboard
MQTT_TLS=true
MQTT_TOPIC_PREFIX=sister6
```

```dotenv
# Local Mosquitto / dev_broker example
MQTT_BROKER=127.0.0.1
MQTT_PORT=1883
MQTT_TLS=false
```

`MQTT_TLS` must match the port: managed brokers (HiveMQ Cloud, AWS IoT, EMQX Cloud) require `true` on 8883/8884; the bundled `dev_broker.py` is plain TCP on 1883. `simulator.py --help` shows which values came from `.env`; any CLI flag overrides them for a one-off run.

Flask subscribes to `sister6/+/telemetry`, `sister6/+/status`, and `sister6/+/ack`; it publishes non-retained QoS 1 commands to `sister6/{device}/cmd`. Reconnect, health, and Last Will/status presence are reflected in the dashboard.

## REST and realtime API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Backend, MQTT, memory limits and counters. |
| `GET` | `/api/devices` | Temporary device registry. |
| `GET` | `/api/devices/{device_id}` | Device presence, latest telemetry and configuration. |
| `GET` | `/api/devices/{device_id}/telemetry` | Latest frame. |
| `GET` | `/api/devices/{device_id}/history` | Bounded telemetry window; accepts a bounded `limit`. |
| `GET` | `/api/devices/{device_id}/telemetry.csv` | In-memory telemetry CSV. |
| `GET` | `/api/events` | Bounded event history; optional type/device filters. |
| `GET` | `/api/events.csv?type=alarm` | In-memory alarm/event CSV. |
| `GET` | `/api/commands` | Bounded command/ACK history. |
| `POST` | `/api/devices/{device_id}/commands` | Validate and publish a device command. Returns pending, never premature success. |

Socket.IO broadcasts `telemetry_update`, `device_status`, `alarm_update`, `command_ack`, and `mqtt_status` (plus event/snapshot updates) without page refresh. See `backend/routes/` and `backend/app.py` for exact response schemas.

Command contract — the backend validates against the ESP32 firmware before publishing, so a bad value never becomes a failed ACK on the device:

| Command | Value | Notes |
| --- | --- | --- |
| `zero` | — | Firmware requires ~2 s stationary before it re-zeroes. |
| `threshold` | number, 1–180 ° | Alarm hysteresis clears 1° below the limit. |
| `interval` | whole ms, 200–60000 | Telemetry/report cadence. Sampling inside the firmware stays at 20 ms. |
| `status` | — | Forces one immediate frame. |

The dashboard and the simulator still *receive* faster streams (100 ms and below) — only the `interval` command is capped at 200 ms, because that is what the firmware accepts. Example body:

```json
{"cmd":"interval","value":1000}
```

## Tests

```bash
cd backend
../.venv/bin/python test_backend.py
```

`backend/test_backend.py` is a standalone assert-based test. The optional local broker and simulator support live REST/Socket.IO/ACK testing without ESP32 hardware.

## Project map

- `backend/app.py` — Flask app, Socket.IO lifecycle, static frontend serving.
- `backend/state.py` — central bounded in-memory state.
- `backend/mqtt_client.py`, `backend/services/` — MQTT transport, telemetry, commands, device liveness.
- `backend/routes/` — REST endpoints and CSV exports.
- `backend/dev_broker.py`, `backend/simulator.py` — local development broker and simulated devices.
- `frontend/index.html`, `frontend/styles.css`, `frontend/src/` — no-build UI.
- `frontend/vendor/README.md` — vendor versions and provenance.

No telemetry or command history survives a Flask restart. Export CSV while the data is still in memory if it must be retained.
