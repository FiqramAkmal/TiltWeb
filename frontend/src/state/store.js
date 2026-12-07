/**
 * Central UI state: mirrors the backend's bounded in-memory model.
 * Plain ES module with a synchronous listener list — every mutation notifies
 * subscribers once, and the renderer coalesces frames with requestAnimationFrame.
 */

export const HISTORY_CAP = 1000
export const EVENT_CAP = 500
export const COMMAND_CAP = 200

const listeners = new Set()
const toastListeners = new Set()

export const store = {
  page: 'overview',
  selectedDeviceId: null,
  devices: {},
  history: {},
  events: [],
  commands: [],
  mqtt: null,
  stats: null,
  socketConnected: false,
  lastTelemetryAt: null,
  latencyMs: null,
}

let toastSequence = 0

export function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function subscribeToasts(listener) {
  toastListeners.add(listener)
  return () => toastListeners.delete(listener)
}

function notify() {
  for (const listener of listeners) listener(store)
}

function capTail(items, cap) {
  return items.length > cap ? items.slice(-cap) : items
}

const byIssuedAt = (a, b) => b.issued_at - a.issued_at

/* ------------------------------------------------------------------- actions */

export function setPage(page) {
  if (store.page === page) return
  store.page = page
  document.getElementById('sidebar')?.classList.remove('open')
  document.getElementById('sidebar-overlay')?.classList.remove('open')
  notify()
}

/** Mobile toggles the drawer; desktop toggles sidebar visibility. */
export function toggleSidebar(force) {
  const sidebar = document.getElementById('sidebar')
  const overlay = document.getElementById('sidebar-overlay')
  const narrow = window.innerWidth <= 920
  if (narrow) {
    const open = force ?? !sidebar?.classList.contains('open')
    sidebar?.classList.toggle('open', open)
    overlay?.classList.toggle('open', open)
    document.body.classList.remove('sidebar-collapsed')
    return
  }
  sidebar?.classList.remove('open')
  overlay?.classList.remove('open')
  const collapsed = force === undefined ? !document.body.classList.contains('sidebar-collapsed') : !force
  document.body.classList.toggle('sidebar-collapsed', collapsed)
}

export function selectDevice(deviceId) {
  if (store.selectedDeviceId === deviceId) return
  store.selectedDeviceId = deviceId || null
  notify()
}

export function pushToast({ kind = 'info', title, detail = '' }) {
  const toast = { id: `t${++toastSequence}`, kind, title, detail }
  for (const listener of toastListeners) listener(toast)
}

export function applySnapshot(snapshot) {
  const devices = {}
  for (const device of snapshot.devices ?? []) devices[device.device_id] = device
  const history = {}
  for (const [id, records] of Object.entries(snapshot.history ?? {})) history[id] = capTail(records, HISTORY_CAP)
  store.devices = devices
  store.history = history
  store.events = (snapshot.events ?? []).slice(0, EVENT_CAP)
  store.commands = [...(snapshot.commands ?? [])].sort(byIssuedAt).slice(0, COMMAND_CAP)
  store.stats = snapshot.stats ?? null
  store.mqtt = snapshot.stats?.mqtt ?? store.mqtt
  const ids = Object.keys(devices)
  if (!store.selectedDeviceId || !ids.includes(store.selectedDeviceId)) {
    const firstOnline = Object.values(devices).find((device) => device.online)
    store.selectedDeviceId = firstOnline?.device_id ?? ids[0] ?? null
  }
  if (!store.lastTelemetryAt && snapshot.stats?.server_time) store.lastTelemetryAt = snapshot.stats.server_time * 1000
  notify()
}

export function applyTelemetry({ device_id: deviceId, telemetry, device }) {
  // Append in place (no array copy): at 100 Hz+ the spread would dominate GC.
  const history = (store.history[deviceId] ??= [])
  history.push(telemetry)
  if (history.length > HISTORY_CAP) history.splice(0, history.length - HISTORY_CAP)
  if (device) store.devices[deviceId] = device
  if (!store.selectedDeviceId) store.selectedDeviceId = deviceId
  store.lastTelemetryAt = telemetry.received_at ? telemetry.received_at * 1000 : Date.now()
  notify()
}

export function applyDeviceStatus({ device }) {
  if (!device) return
  store.devices[device.device_id] = device
  notify()
}

export function applyAlarm({ device_id: deviceId, active, transition }) {
  const device = store.devices[deviceId]
  pushToast({
    kind: active ? 'error' : 'ok',
    title: `${transition === 'raised' ? 'Alarm RAISED' : 'Alarm cleared'} · ${deviceId}`,
    detail: device?.latest?.tilt_deg == null ? '' : `tilt ${device.latest.tilt_deg.toFixed(2)}°`,
  })
}

export function applyEvent(event) {
  if (store.events.some((existing) => existing.id === event.id)) return
  store.events = [event, ...store.events].slice(0, EVENT_CAP)
  notify()
}

export function applyCommand(command) {
  if (!command) return
  store.commands = [command, ...store.commands.filter((existing) => existing.id !== command.id)].sort(byIssuedAt).slice(0, COMMAND_CAP)
  notify()
}

export function applyAck({ device_id: deviceId, ack, command }) {
  const device = store.devices[deviceId]
  if (device) store.devices[deviceId] = { ...device, last_ack: ack }
  if (command) {
    store.commands = [command, ...store.commands.filter((existing) => existing.id !== command.id)].sort(byIssuedAt).slice(0, COMMAND_CAP)
  }
  pushToast({
    kind: ack.ok === false ? 'error' : 'ok',
    title: `ACK · ${deviceId} · ${ack.cmd}`,
    detail: ack.detail || (ack.ok === false ? 'Rejected by device' : 'Acknowledged'),
  })
  notify()
}

export function setMqtt(status) {
  store.mqtt = status
  notify()
}

export function setSocketConnected(connected) {
  if (store.socketConnected === connected) return
  store.socketConnected = connected
  notify()
}

export function setLatency(ms) {
  store.latencyMs = ms
  notify()
}

/* ------------------------------------------------------------------ selectors */

export const deviceList = (state = store) =>
  Object.values(state.devices).sort(
    (a, b) => Number(b.online) - Number(a.online) || Number(b.alarm_active) - Number(a.alarm_active) || a.device_id.localeCompare(b.device_id),
  )

export const selectedDevice = (state = store) => (state.selectedDeviceId ? state.devices[state.selectedDeviceId] ?? null : null)

export const selectedHistory = (state = store) => (state.selectedDeviceId ? state.history[state.selectedDeviceId] ?? [] : [])

export const latestTelemetry = (state = store) => {
  const device = selectedDevice(state)
  const history = selectedHistory(state)
  return device?.latest ?? history[history.length - 1] ?? null
}
