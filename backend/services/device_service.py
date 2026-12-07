"""Device service: registry views and offline detection."""

from __future__ import annotations

import logging
from typing import Any, Callable

from config import Settings
from state import AppState

log = logging.getLogger(__name__)


class DeviceService:
    def __init__(
        self,
        state: AppState,
        settings: Settings,
        *,
        broadcast: Callable[[str, dict[str, Any]], None],
    ) -> None:
        self._state = state
        self._settings = settings
        self._broadcast = broadcast

    def list_devices(self) -> list[dict[str, Any]]:
        devices = self._state.list_devices()
        devices.sort(key=lambda d: (not d["online"], d["device_id"]))
        return devices

    def get_device(self, device_id: str) -> dict[str, Any] | None:
        return self._state.get_device(device_id)

    def overview(self) -> dict[str, Any]:
        return self._state.stats()

    def sweep_offline(self) -> None:
        """Flag devices whose telemetry stopped flowing (Last Will may be absent)."""
        for device_id in self._state.stale_online_devices(self._settings.device_offline_after):
            transition = self._state.set_online(device_id, False, status_text="no telemetry (timeout)")
            if transition is None:
                continue
            log.info("Device %s marked offline after %.0fs without telemetry", device_id, self._settings.device_offline_after)
            device = self._state.get_device(device_id)
            self._broadcast("device_status", {"device": device, "reason": "timeout", "status": "offline"})
            self._broadcast(
                "event_new",
                self._state.add_event(
                    event_type="device",
                    severity="warning",
                    device_id=device_id,
                    message=f"Device {device_id} offline (no telemetry for >{self._settings.device_offline_after:g}s)",
                    data={"timeout_s": self._settings.device_offline_after},
                ),
            )
