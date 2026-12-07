"""Optional local MQTT broker for development (pure Python, no Docker).

Only needed when no Mosquitto/broker is available:

    pip install -r requirements-dev.txt
    python dev_broker.py --port 1883

Not part of the dashboard runtime — the Flask app always talks to an external
broker configured through MQTT_BROKER / MQTT_PORT.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import signal

from amqtt.broker import Broker

log = logging.getLogger("sister6.broker")

CONFIG = {
    "listeners": {
        "default": {"type": "tcp", "bind": "127.0.0.1:1883", "max_connections": 128},
    },
    "sys_interval": 0,
    "auth": {"allow-anonymous": True, "plugins": ["auth_anonymous"]},
    "topic-check": {"enabled": False},
}


async def serve(host: str, port: int) -> None:
    config = {
        **CONFIG,
        "listeners": {"default": {**CONFIG["listeners"]["default"], "bind": f"{host}:{port}"}},
    }
    broker = Broker(config)
    await broker.start()
    log.info("development MQTT broker listening on %s:%s (anonymous)", host, port)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:  # pragma: no cover - platform dependent
            pass
    await stop.wait()
    await broker.shutdown()
    log.info("broker stopped")


def main() -> None:
    parser = argparse.ArgumentParser(description="Local development MQTT broker")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=1883)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    try:
        asyncio.run(serve(args.host, args.port))
    except KeyboardInterrupt:  # pragma: no cover
        pass


if __name__ == "__main__":
    main()
