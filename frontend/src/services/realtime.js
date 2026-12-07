/**
 * Socket.IO wiring. The server is authoritative: on every (re)connect it sends
 * a full snapshot, so a dropped connection never leaves the UI with holes.
 *
 * Shared/cloud brokers (HiveMQ Cloud Serverless) deliver telemetry in clumps —
 * several samples back-to-back, then a few hundred ms of silence — so painting
 * straight off the wire looks like stuttering. Samples are therefore buffered
 * per device and replayed on a steady clock derived from `interval_ms`, which
 * costs at most one clump of latency (the data already arrived that late) and
 * makes the gauges, charts and 3D scene advance evenly.
 */

import {
  applyAck,
  applyAlarm,
  applyCommand,
  applyDeviceStatus,
  applyEvent,
  applySnapshot,
  applyTelemetry,
  setLatency,
  setMqtt,
  setSocketConnected,
  pushToast,
} from '../state/store.js'

const FALLBACK_INTERVAL_MS = 100
const MAX_BUFFER = 12          // bound on added latency (~1.2 s at 100 ms)
const DIRECT_BELOW_MS = 12     // ≥ ~80 Hz: buffering only adds lag, no benefit

const inbox = new Map()        // device_id -> queued telemetry_update payloads
const pumps = new Map()        // device_id -> timeout id

function intervalOf(payload) {
  const interval = Number(payload?.device?.config?.interval_ms)
  return Number.isFinite(interval) && interval >= 1 ? Math.min(interval, 2000) : FALLBACK_INTERVAL_MS
}

function pump(deviceId) {
  pumps.delete(deviceId)
  const queue = inbox.get(deviceId)
  if (!queue || queue.length === 0) return
  const payload = queue.shift()
  applyTelemetry(payload)
  // A clump that overflowed means we are behind: drain the rest without delay.
  const gap = queue.length >= MAX_BUFFER ? 0 : intervalOf(payload)
  pumps.set(deviceId, window.setTimeout(() => pump(deviceId), gap))
}

function enqueueTelemetry(payload) {
  const deviceId = payload?.device_id
  if (!deviceId) return
  if (intervalOf(payload) < DIRECT_BELOW_MS) {
    applyTelemetry(payload)   // fast local stream: keep it direct
    return
  }
  let queue = inbox.get(deviceId)
  if (!queue) inbox.set(deviceId, (queue = []))
  if (queue.length >= MAX_BUFFER) queue.shift()
  queue.push(payload)
  if (!pumps.has(deviceId)) pump(deviceId)
}

function resetBuffer() {
  for (const timer of pumps.values()) window.clearTimeout(timer)
  pumps.clear()
  inbox.clear()
}

const HANDLERS = {
  snapshot: (payload) => {
    resetBuffer()             // server snapshot is authoritative after (re)connect
    applySnapshot(payload)
  },
  telemetry_update: enqueueTelemetry,
  device_status: applyDeviceStatus,
  alarm_update: applyAlarm,
  event_new: applyEvent,
  command_update: (payload) => applyCommand(payload.command),
  command_ack: applyAck,
  mqtt_status: setMqtt,
}

export function connectRealtime() {
  if (typeof window.io !== 'function') {
    setSocketConnected(false)
    pushToast({ kind: 'error', title: 'Socket.IO client missing', detail: 'vendor/socket.io.min.js did not load.' })
    return null
  }

  const socket = window.io(window.SISTER6_API_BASE || undefined, {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    reconnectionDelay: 600,
    reconnectionDelayMax: 5000,
    timeout: 10000,
  })

  let pingTimer = null
  const pingStarts = new Map()

  for (const [name, handler] of Object.entries(HANDLERS)) socket.on(name, handler)

  socket.on('connect', () => {
    setSocketConnected(true)
    clearInterval(pingTimer)
    socket.emit('get_snapshot')
    pingTimer = window.setInterval(() => {
      const sentAt = Date.now()
      pingStarts.set(sentAt, performance.now())
      socket.emit('ping_check', { ts: sentAt })
      if (pingStarts.size > 8) pingStarts.delete(pingStarts.keys().next().value)
    }, 5000)
  })

  socket.on('disconnect', () => setSocketConnected(false))
  socket.on('connect_error', () => setSocketConnected(false))
  socket.on('pong', (payload) => {
    const start = pingStarts.get(payload?.ts)
    if (start === undefined) return
    setLatency(Math.round(performance.now() - start))
    pingStarts.delete(payload.ts)
  })

  return socket
}
