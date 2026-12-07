#!/usr/bin/env python3
"""Simulated SISTER6 ESP32-S3 tilt logger.

Broker, port, TLS and credentials come from `backend/.env` (the same file Flask
reads), so both processes always point at the same broker:

    python simulator.py --devices 2

CLI flags override `.env` when a one-off target is needed.

Per device the simulator owns:
  * a smooth orientation model (roll/pitch), from which `tilt_deg` is derived
    as the true angle between gravity and the sensor normal,
    ``tilt = acos(cos(roll) * cos(pitch))``;
  * a retained `online` status plus an MQTT Last Will `offline` status;
  * zero calibration, threshold and reporting-interval state;
  * occasional injected faults (IMU dropout, BMP280 error, SD write failure)
    so the dashboard's health and alarm paths can be exercised.

It also answers the dashboard's commands on ``{prefix}/{device}/cmd``.
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import os
import random
import signal
import ssl
import sys
import time
from dataclasses import dataclass, field
from typing import Any

import paho.mqtt.client as mqtt
from paho.mqtt.enums import CallbackAPIVersion

from config import load_settings

log = logging.getLogger("sister6.sim")

FIRMWARE = "sister6-sim-1.0"


def _wave(period: float, phase: float, t: float) -> float:
    return math.sin(2.0 * math.pi * t / period + phase)


@dataclass
class SimDevice:
    device_id: str
    threshold_deg: float = 30.0
    interval_ms: int = 1000
    amplitude_deg: float = 20.0
    phase: float = 0.0
    fault_rate: float = 0.0

    # runtime state
    started: float = field(default_factory=time.monotonic)
    sequence: int = 0
    zero_offset_deg: float = 0.0
    log_dropped: int = 0
    latched: bool = False
    online: bool = True
    imu_ok: bool = True
    bmp_ok: bool = True
    sd_ok: bool = True
    _fault_until: dict[str, float] = field(default_factory=dict)

    # ---------------------------------------------------------------- physics
    def raw_orientation(self, t: float) -> tuple[float, float]:
        """Raw roll/pitch in degrees, before zero calibration."""
        roll = self.amplitude_deg * 0.85 * _wave(26.0, self.phase, t) + 4.0 * _wave(7.0, self.phase * 2, t)
        pitch = self.amplitude_deg * 0.7 * _wave(41.0, self.phase + 1.1, t) + 3.0 * _wave(9.0, self.phase, t)
        # slow sway that pushes the platform past the alarm threshold
        surge = 26.0 * max(0.0, math.sin(2.0 * math.pi * t / 300.0 + self.phase)) ** 6
        return roll + surge * 0.6, pitch + surge * 0.45

    def sample(self, now: float) -> dict[str, Any]:
        t = now - self.started
        self.sequence += 1
        self._update_faults(now)

        raw_roll, raw_pitch = self.raw_orientation(t)
        roll = raw_roll - self.zero_offset_deg
        pitch = raw_pitch - self.zero_offset_deg * 0.35
        noise = random.gauss(0.0, 0.15)
        roll += noise
        pitch += random.gauss(0.0, 0.15)
        tilt = math.degrees(math.acos(max(-1.0, min(1.0, math.cos(math.radians(roll)) * math.cos(math.radians(pitch))))))

        # latching compared condition with 2° hysteresis, as reported by firmware
        if tilt >= self.threshold_deg:
            self.latched = True
        elif tilt < self.threshold_deg - 2.0:
            self.latched = False

        if not self.sd_ok and random.random() < 0.3:
            self.log_dropped += 1

        temperature = 28.0 + 3.5 * _wave(600.0, self.phase, t) + random.gauss(0.0, 0.05)
        pressure = 100_800.0 - 9.5 * (temperature - 28.0) + 40.0 * _wave(900.0, 0.7, t)

        return {
            "device": self.device_id,
            "sequence": self.sequence,
            "uptime_ms": int((now - self.started) * 1000),
            "unix_s": int(time.time()),
            "imu_ok": self.imu_ok,
            "tilt_valid": self.imu_ok and not math.isnan(tilt),
            "tilt_deg": None if not self.imu_ok else round(tilt, 2),
            "roll_deg": None if not self.imu_ok else round(roll, 2),
            "pitch_deg": None if not self.imu_ok else round(pitch, 2),
            "alarm": self.latched,
            "threshold_deg": round(self.threshold_deg, 1),
            "interval_ms": self.interval_ms,
            "bmp_ok": self.bmp_ok,
            "temperature_c": None if not self.bmp_ok else round(temperature, 2),
            "pressure_pa": None if not self.bmp_ok else round(pressure, 1),
            "sd_ok": self.sd_ok,
            "log_dropped": self.log_dropped,
            "firmware": FIRMWARE,
        }

    def _update_faults(self, now: float) -> None:
        for key, until in list(self._fault_until.items()):
            if now >= until:
                self._fault_until.pop(key, None)
                setattr(self, key, True)
                log.info("[%s] %s recovered", self.device_id, key)
        if self.fault_rate <= 0:
            return
        for key in ("imu_ok", "bmp_ok", "sd_ok"):
            if getattr(self, key) and random.random() < self.fault_rate:
                setattr(self, key, False)
                self._fault_until[key] = now + random.uniform(3.0, 9.0)
                log.warning("[%s] injected fault: %s", self.device_id, key)


class Simulator:
    def __init__(self, devices: list[SimDevice], args: argparse.Namespace) -> None:
        self.devices = devices
        self.args = args
        self.prefix = args.prefix.strip("/")
        self.client = mqtt.Client(
            CallbackAPIVersion.VERSION2,
            client_id=f"{args.client_id}-{os.getpid() % 1000:03d}",
            clean_session=True,
        )
        if args.username:
            self.client.username_pw_set(args.username, args.password or None)
        if args.tls:
            self.client.tls_set(cert_reqs=ssl.CERT_REQUIRED)
        self.client.reconnect_delay_set(min_delay=1, max_delay=15)
        self.client.on_connect = self._on_connect
        self.client.on_disconnect = self._on_disconnect
        self.client.on_message = self._on_message
        self.connected = False
    # ---------------------------------------------------------------- helpers
    def topic(self, device: str, kind: str) -> str:
        return f"{self.prefix}/{device}/{kind}"

    def publish(self, topic: str, payload: dict[str, Any], *, retain: bool = False) -> None:
        self.client.publish(topic, json.dumps(payload), qos=1, retain=retain)

    def _on_disconnect(self, client, userdata, flags, reason_code, properties=None) -> None:
        self.connected = False
        log.warning("disconnected (%s) — retrying in the background", reason_code)

    def _on_connect(self, client, userdata, flags, reason_code, properties=None) -> None:
        if int(getattr(reason_code, "value", reason_code) or 0) != 0:
            log.error("broker refused connection: %s", reason_code)
            return
        self.connected = True
        log.info("connected to %s:%s (tls=%s)", self.args.broker, self.args.port, self.args.tls)
        for device in self.devices:
            client.subscribe(self.topic(device.device_id, "cmd"), qos=1)
            self.publish(
                self.topic(device.device_id, "status"),
                {"device": device.device_id, "status": "online", "detail": FIRMWARE, "unix_s": int(time.time())},
                retain=True,
            )

    def _on_message(self, client, userdata, message) -> None:
        parts = message.topic.split("/")
        if len(parts) < 3:
            return
        device_id = parts[-2]
        device = next((d for d in self.devices if d.device_id == device_id), None)
        if device is None:
            return
        try:
            payload = json.loads(message.payload.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            log.warning("ignoring malformed command on %s", message.topic)
            return
        self._handle_command(device, payload if isinstance(payload, dict) else {})

    def _handle_command(self, device: SimDevice, payload: dict[str, Any]) -> None:
        cmd = payload.get("cmd")
        detail = "OK"
        ok = True
        if cmd == "zero":
            raw_roll, _ = device.raw_orientation(time.monotonic() - device.started)
            device.zero_offset_deg = raw_roll
            detail = f"zeroed at {raw_roll:.2f}°"
        elif cmd == "threshold":
            value = payload.get("value")
            # Same contract as the ESP32 firmware: 1..180 °.
            if isinstance(value, (int, float)) and not isinstance(value, bool) and 1.0 <= float(value) <= 180.0:
                device.threshold_deg = float(value)
                detail = f"threshold={device.threshold_deg:g}°"
            else:
                ok, detail = False, "invalid threshold value"
        elif cmd == "interval":
            value = payload.get("value")
            # Firmware: whole milliseconds 200..60000 (the sim's own cadence can
            # still be faster via SIM_INTERVAL_MS; this is the command contract).
            if isinstance(value, (int, float)) and not isinstance(value, bool) and 200 <= float(value) <= 60_000 and float(value).is_integer():
                device.interval_ms = int(value)
                detail = f"interval={device.interval_ms}ms"
            else:
                ok, detail = False, "invalid interval value"
        elif cmd == "status":
            self.publish(
                self.topic(device.device_id, "status"),
                {"device": device.device_id, "status": "online", "detail": "status request", "unix_s": int(time.time())},
                retain=True,
            )
            self.publish(self.topic(device.device_id, "telemetry"), device.sample(time.monotonic()))
            detail = "status published"
        else:
            ok, detail = False, f"unsupported command {cmd!r}"

        ack = {
            "device": device.device_id,
            "cmd": cmd,
            "ok": ok,
            "detail": detail,
            "uptime_ms": int((time.monotonic() - device.started) * 1000),
            "unix_s": int(time.time()),
        }
        # small realistic latency before the firmware acknowledges
        time.sleep(random.uniform(0.05, 0.4))
        self.publish(self.topic(device.device_id, "ack"), ack)
        log.info("[%s] ack %s: %s", device.device_id, cmd, detail)

    # -------------------------------------------------------------- lifecycle
    def setup_lwt(self) -> None:
        """Register the offline Last Will before connecting."""
        for device in self.devices:
            payload = json.dumps(
                {"device": device.device_id, "status": "offline", "detail": "last will"}
            ).encode("utf-8")
            self.client.will_set(self.topic(device.device_id, "status"), payload, qos=1, retain=True)

    def run(self) -> None:
        self.setup_lwt()
        log.info(
            "connecting to %s:%s (tls=%s, user=%s)",
            self.args.broker,
            self.args.port,
            self.args.tls,
            self.args.username or "anonymous",
        )
        # connect_async + loop_start retries on its own, so a broker or DNS
        # hiccup no longer kills the simulator.
        self.client.connect_async(self.args.broker, self.args.port, keepalive=self.args.keepalive)
        self.client.loop_start()
        log.info("publishing %d simulated device(s): %s", len(self.devices), ", ".join(d.device_id for d in self.devices))
        if self.args.interval < 20:
            log.warning(
                "interval=%dms is %d Hz per device; the cloud broker, Socket.IO and the "
                "browser will throttle long before that — use dev_broker.py locally for "
                "sub-20ms rates",
                self.args.interval,
                1000 // self.args.interval,
            )
        deadline = {id(device): time.monotonic() for device in self.devices}
        try:
            while True:
                now = time.monotonic()
                for device in self.devices:
                    key = id(device)
                    if now < deadline[key]:
                        continue
                    record = device.sample(now)
                    self.publish(self.topic(device.device_id, "telemetry"), record)
                    if self.args.verbose and device.sequence % 10 == 1:
                        log.info(
                            "[%s] seq=%s tilt=%.2f° roll=%.2f° pitch=%.2f° alarm=%s",
                            device.device_id,
                            record["sequence"],
                            record["tilt_deg"] or 0.0,
                            record["roll_deg"] or 0.0,
                            record["pitch_deg"] or 0.0,
                            record["alarm"],
                        )
                    deadline[key] += device.interval_ms / 1000.0
                    if deadline[key] < now - 0.5:  # fell far behind: resync, never burst
                        deadline[key] = now
                # Sleep only until the next device is due; 0.5 ms floor keeps the
                # loop from spinning when intervals are 1 ms.
                time.sleep(max(0.0005, min(deadline.values()) - time.monotonic()))
        except KeyboardInterrupt:
            log.info("shutting down")
        finally:
            self.shutdown()

    def shutdown(self) -> None:
        for device in self.devices:
            device.online = False
            self.publish(
                self.topic(device.device_id, "status"),
                {"device": device.device_id, "status": "offline", "detail": "simulator stopped"},
                retain=True,
            )
        time.sleep(0.3)
        self.client.disconnect()
        self.client.loop_stop()


def build_devices(args: argparse.Namespace) -> list[SimDevice]:
    if args.device_ids:
        ids = [d.strip() for d in args.device_ids.split(",") if d.strip()]
    else:
        ids = [f"tilt-{random.randint(0, 0xFFFFFFFF):08X}" for _ in range(args.devices)]
    return [
        SimDevice(
            device_id=device_id,
            threshold_deg=args.threshold,
            interval_ms=args.interval,
            amplitude_deg=args.amplitude,
            phase=index * 1.7,
            fault_rate=args.fault_rate,
        )
        for index, device_id in enumerate(ids)
    ]


def _env_int(name: str, fallback: int) -> int:
    """Read an int from the environment (already seeded from `backend/.env`)."""
    try:
        return int(os.environ[name])
    except (KeyError, ValueError):
        return fallback


def _env_float(name: str, fallback: float) -> float:
    try:
        return float(os.environ[name])
    except (KeyError, ValueError):
        return fallback


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """CLI flags override `backend/.env`, so the same file configures Flask and the simulator."""
    settings = load_settings()
    parser = argparse.ArgumentParser(description="SISTER6 ESP32-S3 tilt logger simulator")
    parser.add_argument("--broker", default=settings.mqtt_broker, help=f"MQTT broker host (default from .env: {settings.mqtt_broker})")
    parser.add_argument("--port", type=int, default=settings.mqtt_port, help=f"MQTT broker port (default from .env: {settings.mqtt_port})")
    parser.add_argument("--username", default=settings.mqtt_username, help="MQTT username (default from .env)")
    parser.add_argument("--password", default=settings.mqtt_password, help="MQTT password (default from .env)")
    parser.add_argument("--prefix", default=settings.mqtt_topic_prefix, help=f"MQTT topic prefix (default from .env: {settings.mqtt_topic_prefix})")
    parser.add_argument("--client-id", default=f"{settings.mqtt_client_id}-sim", help="MQTT client id base for the simulator")
    parser.add_argument("--devices", type=int, default=_env_int("SIM_DEVICES", 2), help=f"number of simulated devices (default from .env: {_env_int('SIM_DEVICES', 2)})")
    parser.add_argument("--device-ids", default=os.getenv("SIM_DEVICE_IDS") or None, help="explicit comma separated device ids (default from .env)")
    parser.add_argument("--tls", action=argparse.BooleanOptionalAction, default=settings.mqtt_tls, help=f"use TLS (default from .env: {settings.mqtt_tls})")
    parser.add_argument("--keepalive", type=int, default=settings.mqtt_keepalive, help="MQTT keepalive seconds (default from .env)")
    parser.add_argument(
        "--interval",
        type=int,
        default=max(1, _env_int("SIM_INTERVAL_MS", 100)),
        help=f"reporting interval in ms, 1 = ~1 kHz (default from .env: {max(1, _env_int('SIM_INTERVAL_MS', 100))})",
    )
    parser.add_argument("--threshold", type=float, default=_env_float("SIM_THRESHOLD", 30.0), help="alarm threshold in degrees (default from .env)")
    parser.add_argument("--amplitude", type=float, default=_env_float("SIM_AMPLITUDE", 20.0), help="tilt amplitude in degrees (default from .env)")
    parser.add_argument(
        "--fault-rate",
        type=float,
        default=_env_float("SIM_FAULT_RATE", 0.0),
        help="per-sample probability of injecting a sensor fault (default from .env)",
    )
    parser.add_argument("--verbose", action="store_true", help="log every 10th sample")
    args = parser.parse_args(argv)
    args.interval = max(1, args.interval)  # 1 ms floor == ~1 kHz per device
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")

    simulator = Simulator(build_devices(args), args)

    def handle_signal(signum, frame):
        log.info("signal %s received", signum)
        simulator.shutdown()
        sys.exit(0)

    signal.signal(signal.SIGINT, handle_signal)
    signal.signal(signal.SIGTERM, handle_signal)
    simulator.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
