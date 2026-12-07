import { api } from '../services/api.js'
import { applyCommand, deviceList, pushToast, selectedDevice, selectDevice, store } from '../state/store.js'
import { clockTime, degrees, escapeHtml, ms, num, relativeTime, uptime } from '../utils/format.js'
import { icon } from '../utils/icons.js'

const sensorValue = (value) => value === undefined ? '—' : value ? 'OK' : 'FAULT'
const sensorTone = (value) => value === undefined ? 'dim' : value ? 'green' : 'red'

export function renderDevicePicker() {
  const devices = deviceList()
  const selected = selectedDevice()
  return `<div class="toolbar-group"><span class="label">Target node</span><select class="field" style="width:auto;min-width:230px" id="device-picker" aria-label="Select active device">${devices.length ? devices.map((device) => `<option value="${escapeHtml(device.device_id)}" ${device.device_id === selected?.device_id ? 'selected' : ''}>${device.online ? '●' : '○'} ${escapeHtml(device.device_id)} — ${device.online ? 'online' : 'offline'}</option>`).join('') : '<option value="">No devices discovered</option>'}</select>${selected ? `<span class="dot ${selected.online ? 'ok pulse' : ''}"></span><span class="small muted">${relativeTime(selected.last_seen)}</span>${selected.alarm_active ? '<span class="chip bad">ALARM</span>' : ''}` : '<span class="small muted">Start MQTT simulator to discover nodes</span>'}</div>`
}

/**
 * The registry keeps its table node; only the cells that actually change are
 * rewritten. Rebuilding the table on every frame made the row (and the page
 * column that holds it) jump under the pointer.
 */
export function renderDeviceTable(root, { full = false } = {}) {
  const devices = deviceList()
  const filtered = devices.slice().sort((a, b) => a.device_id.localeCompare(b.device_id)).slice(0, full ? 200 : 6)
  const signature = JSON.stringify([full, filtered.map((device) => device.device_id), store.selectedDeviceId])
  if (root.dataset.paintKey !== signature) {
    root.dataset.paintKey = signature
    root.innerHTML = `<section class="panel"><header class="panel-head"><div><h2 class="panel-title">${full ? 'Discovered devices' : 'Device registry'}</h2><p class="panel-subtitle">${devices.length} nodes · temporary in-memory registry</p></div><span class="chip" data-online-count></span></header>${filtered.length ? `<div class="table-wrap"><table><thead><tr>${['Device / firmware', 'Presence', 'Tilt / limit', 'Sensors', 'Last telemetry', 'Configuration', ''].map((name) => `<th>${name}</th>`).join('')}</tr></thead><tbody>${filtered.map((device) => `<tr data-device-row="${escapeHtml(device.device_id)}" class="${device.device_id === store.selectedDeviceId ? 'selected' : ''}"><td><div class="mono" style="font-size:10px;font-weight:500">${escapeHtml(device.device_id)}</div><div class="small muted" data-fw>${escapeHtml(device.firmware ?? 'firmware not reported')}</div></td><td data-cell="presence"></td><td><span class="mono" data-tilt></span><div class="small muted" data-limit></div></td><td data-cell="health"></td><td><span class="mono dim" data-seen></span><div class="small muted" data-age></div></td><td data-cell="config"></td><td class="muted">›</td></tr>`).join('')}</tbody></table></div>` : `<div class="empty">${icon('devices', 22)}<strong>No devices discovered</strong><p>Start the local MQTT simulator or power the ESP32-S3 to see a node.</p></div>`}</section>`
  }
  const onlineChip = root.querySelector('[data-online-count]')
  if (onlineChip) onlineChip.textContent = `${devices.filter((device) => device.online).length} online`
  for (const device of filtered) {
    const row = root.querySelector(`tr[data-device-row="${CSS.escape(device.device_id)}"]`)
    if (!row) continue
    row.classList.toggle('selected', device.device_id === store.selectedDeviceId)
    row.querySelector('[data-cell="presence"]').innerHTML = `<span class="status-value ${device.alarm_active ? 'red' : device.online ? 'green' : 'muted'}"><span class="dot ${device.alarm_active ? 'bad' : device.online ? 'ok' : ''}"></span>${device.online ? 'online' : 'offline'}</span>${device.status_text ? `<div class="small muted">${escapeHtml(device.status_text)}</div>` : ''}`
    const tiltCell = row.querySelector('[data-tilt]')
    tiltCell.className = device.alarm_active ? 'mono red' : 'mono'
    tiltCell.textContent = degrees(device.latest?.tilt_deg, 2)
    row.querySelector('[data-limit]').textContent = `limit ${degrees(device.config.threshold_deg, 1)}`
    row.querySelector('[data-cell="health"]').innerHTML = `<div class="toolbar-group" style="gap:8px"><span class="${sensorTone(device.health.imu_ok)}">${sensorValue(device.health.imu_ok)} IMU</span><span class="${sensorTone(device.health.bmp_ok)}">${sensorValue(device.health.bmp_ok)} BMP</span><span class="${sensorTone(device.health.sd_ok)}">${sensorValue(device.health.sd_ok)} SD</span></div>${(device.health.log_dropped ?? 0) > 0 ? `<div class="small amber">${num(device.health.log_dropped, 0)} dropped rows</div>` : ''}`
    row.querySelector('[data-seen]').textContent = clockTime(device.last_seen)
    row.querySelector('[data-age]').textContent = relativeTime(device.last_seen)
    row.querySelector('[data-cell="config"]').innerHTML = `<span class="mono dim">${device.config.interval_ms ? ms(device.config.interval_ms) : '—'}</span><div class="small muted">${num(device.telemetry_count, 0)} samples</div>`
  }
}

export function renderDeviceDetails(root) {
  const device = selectedDevice()
  if (!device) {
    root.innerHTML = '<div class="empty"><strong>No selected device</strong></div>'
    return
  }
  const details = [
    ['Device identifier', device.device_id],
    ['Presence', device.online ? 'ONLINE' : 'OFFLINE'],
    ['Last telemetry', device.last_seen ? clockTime(device.last_seen) : 'never'],
    ['Online since', device.online_since ? clockTime(device.online_since) : '—'],
    ['Tilt threshold', degrees(device.config.threshold_deg, 1)],
    ['Report interval', device.config.interval_ms ? ms(device.config.interval_ms) : '—'],
    ['Firmware', device.firmware ?? 'not reported'],
    ['Alarm state', device.alarm_active ? 'LATCHED / ACTIVE' : 'CLEAR'],
    ['Device uptime', uptime(device.latest?.uptime_ms)],
    ['Last ACK', device.last_ack ? `${device.last_ack.cmd} · ${device.last_ack.detail ?? device.last_ack.ok}` : 'none'],
  ]
  root.innerHTML = details.map(([label, value], index) => `<div class="health-cell"><div class="label">${escapeHtml(label)}</div><div class="health-value ${index === 1 ? (device.online ? 'green' : 'muted') : index === 7 ? (device.alarm_active ? 'red' : 'green') : ''}">${escapeHtml(value)}</div></div>`).join('')
}

export function renderSensorStatus(root) {
  const device = selectedDevice()
  if (!device) {
    root.innerHTML = '<div class="empty"><strong>Select a device</strong></div>'
    return
  }
  const rows = [['MPU6050 IMU', device.health.imu_ok, 'imu_ok'], ['Tilt vector', device.health.tilt_valid, 'tilt_valid'], ['BMP280 barometer', device.health.bmp_ok, 'bmp_ok'], ['SD logger', device.health.sd_ok, 'sd_ok']]
  root.innerHTML = `<div class="status-list">${rows.map(([label, value, code]) => `<div class="status-row"><span class="dot ${value === true ? 'ok' : value === false ? 'bad' : ''}"></span><span class="status-name">${label}<small class="mono muted" style="display:block;margin-top:3px">${code}</small></span><span class="status-value ${sensorTone(value)}">${sensorValue(value)}</span></div>`).join('')}<div class="status-row"><span class="status-name">Dropped log rows</span><span class="status-value ${(device.health.log_dropped ?? 0) > 0 ? 'amber' : 'dim'}">${num(device.health.log_dropped, 0)}</span></div><div class="status-row"><span class="status-name">Reporting interval</span><span class="status-value dim">${device.config.interval_ms ? ms(device.config.interval_ms) : '—'}</span></div><div class="status-row"><span class="status-name">Sequence / uptime</span><span class="status-value dim">${device.latest?.sequence ?? '—'} · ${uptime(device.latest?.uptime_ms)}</span></div>${device.status_text ? `<div class="event-note"><span class="label">Last status</span><br>${escapeHtml(device.status_text)}</div>` : ''}</div>`
}

/** The frame grid changes only with a new sample; repeated state notifications skip it. */
export function renderTelemetryFrame(root) {
  const device = selectedDevice()
  const record = device?.latest
  const key = `${device?.device_id ?? '-'}|${record?.sequence ?? '-'}`
  if (root.dataset.paintKey === key) return
  root.dataset.paintKey = key
  if (!record) {
    root.innerHTML = '<div class="empty"><strong>No telemetry yet</strong><p>Waiting for the first sample from this node.</p></div>'
    return
  }
  const fields = [
    ['device', record.device, 'identity'], ['sequence', record.sequence == null ? '—' : `#${record.sequence}`, 'counter'], ['uptime_ms', record.uptime_ms ?? '—', 'device clock'],
    ['tilt_deg', degrees(record.tilt_deg, 2), 'inclinometer'], ['roll_deg', degrees(record.roll_deg, 2), 'sensor X'], ['pitch_deg', degrees(record.pitch_deg, 2), 'sensor Y'],
    ['threshold_deg', degrees(record.threshold_deg, 1), 'configuration'], ['interval_ms', record.interval_ms == null ? '—' : ms(record.interval_ms), 'configuration'],
    ['temperature_c', record.temperature_c == null ? '—' : `${num(record.temperature_c, 2)} °C`, 'BMP280'], ['pressure_pa', record.pressure_pa == null ? '—' : `${num(record.pressure_pa, 1)} Pa`, 'BMP280'],
    ['alarm', record.alarm === undefined ? '—' : String(record.alarm), 'latching condition'], ['imu_ok', record.imu_ok === undefined ? '—' : String(record.imu_ok), 'MPU6050'],
    ['tilt_valid', record.tilt_valid === undefined ? '—' : String(record.tilt_valid), 'firmware flag'], ['bmp_ok', record.bmp_ok === undefined ? '—' : String(record.bmp_ok), 'BMP280'],
    ['sd_ok', record.sd_ok === undefined ? '—' : String(record.sd_ok), 'logger'], ['log_dropped', record.log_dropped ?? '—', 'SD logger'],
  ]
  root.innerHTML = `<div class="health-grid">${fields.map(([key, value, group]) => `<div class="health-cell"><div class="label mono">${key}</div><div class="health-value mono">${escapeHtml(value)}</div><div class="small muted">${group}</div></div>`).join('')}</div>`
}

export async function sendDeviceCommand(deviceId, cmd, value = undefined) {
  if (!deviceId) throw new Error('Select a device first')
  const response = await api.sendCommand(deviceId, cmd, value)
  applyCommand(response.command)
  pushToast({ kind: 'info', title: `Sent ${cmd.toUpperCase()}`, detail: `${response.command.id} · waiting for device ACK` })
  return response.command
}

/**
 * Mount once per (device, send-ability) pair: rebuilding this console on every
 * telemetry frame would detach the buttons mid-click.
 */
export function mountCommandConsole(root) {
  let builtKey = ''

  function build(device, canSend) {
    const threshold = device?.config.threshold_deg ?? 30
    const interval = device?.config.interval_ms ?? 1000
    root.innerHTML = `<section class="panel"><header class="panel-head"><div><h2 class="panel-title">Command center</h2><p class="panel-subtitle">Publish to sister6/${escapeHtml(device?.device_id ?? '{device}')}/cmd · success only after device ACK</p></div><span class="chip ${canSend ? 'ok' : 'warn'}">${canSend ? 'ready' : device?.online ? 'broker down' : 'device offline'}</span></header><div class="panel-body"><div class="grid grid-2">${quickCommand('ruler', 'Zero calibration', 'Re-zero the device tilt reference', { cmd: 'zero' }, canSend)}${quickCommand('refresh', 'Request status', 'Get fresh status and a sample', { cmd: 'status' }, canSend)}</div><div class="grid grid-2" style="margin-top:12px">${valueCommand('Alarm threshold', '°', threshold, 1, 180, 0.5, { cmd: 'threshold', value: threshold }, canSend)}${valueCommand('Report interval', 'ms', interval, 200, 60000, 100, { cmd: 'interval', value: interval }, canSend)}</div><div class="event-note" style="margin:12px -14px 0"><strong>ACK contract:</strong> <span class="mono">{ "cmd":"threshold", "ok":true, "detail":"Saved", "uptime_ms":120000 }</span><br>Pending commands remain pending until a matching ACK arrives. A timeout or rejected ACK is never displayed as success.</div><div id="console-pending"></div><div id="console-lastack"></div><div style="margin:0 -14px -14px"></div></div></section>`

    for (const input of root.querySelectorAll('[data-command-input]')) {
      input.addEventListener('change', () => {
        const cmd = input.dataset.commandInput
        const value = Number(input.value)
        const json = input.closest('.command-card')?.querySelector('.command-json')
        if (json) json.textContent = JSON.stringify({ cmd, value })
      })
    }
    for (const button of root.querySelectorAll('[data-send-command]')) {
      button.addEventListener('click', async () => {
        const cmd = button.dataset.sendCommand
        const input = button.closest('.command-card')?.querySelector('[data-command-input]')
        const value = input ? Number(input.value) : undefined
        if ((cmd === 'threshold' && (!Number.isFinite(value) || value < 1 || value > 180)) || (cmd === 'interval' && (!Number.isInteger(value) || value < 200 || value > 60000))) {
          pushToast({ kind: 'warn', title: 'Value outside firmware range', detail: cmd === 'threshold' ? 'Threshold: 1° to 180°.' : 'Interval: whole 200 to 60000 ms.' })
          return
        }
        button.disabled = true
        try {
          await sendDeviceCommand(device.device_id, cmd, value)
        } catch (error) {
          pushToast({ kind: 'error', title: `${cmd} failed`, detail: error.message })
        } finally {
          button.disabled = false
        }
      })
    }
  }

  function update() {
    const device = selectedDevice()
    const canSend = Boolean(device?.online && store.mqtt?.connected)
    const key = `${device?.device_id ?? '-'}|${canSend}`
    if (key !== builtKey) {
      builtKey = key
      build(device, canSend)
    }
    const commands = store.commands.filter((command) => command.device_id === device?.device_id)
    const pending = commands.filter((command) => command.state === 'pending')
    const lastAck = commands.find((command) => command.state !== 'pending')
    root.querySelector('#console-pending').innerHTML = pending.length
      ? `<div class="event-note amber">${pending.length} command(s) waiting for ACK · ${pending.map((item) => escapeHtml(item.cmd)).join(', ')}</div>`
      : ''
    root.querySelector('#console-lastack').innerHTML = lastAck
      ? `<div class="event-note">Latest ACK: <span class="mono">${escapeHtml(lastAck.cmd)} · ok=${String(lastAck.acked_ok)} · ${escapeHtml(lastAck.detail ?? lastAck.error ?? '—')}</span></div>`
      : ''
  }

  update()
  return { update }
}

function quickCommand(glyph, title, detail, payload, enabled) {
  return `<div class="command-card"><div class="toolbar-group"><span class="cyan">${icon(glyph, 16)}</span><div><div style="font-size:11px;font-weight:500">${title}</div><div class="small muted">${detail}</div></div></div><code class="command-json">${JSON.stringify(payload)}</code><button type="button" class="button" data-send-command="${payload.cmd}" ${enabled ? '' : 'disabled'}>${icon('send', 13)}Send command</button></div>`
}

function valueCommand(label, unit, value, min, max, step, payload, enabled) {
  return `<div class="command-card"><div class="between"><span style="font-size:11px;font-weight:500">${label}</span><span class="small muted">${min}–${max} ${unit}</span></div><div class="toolbar-group"><input class="field" data-command-input="${payload.cmd}" type="number" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}" ${enabled ? '' : 'disabled'}><button class="button primary" type="button" data-send-command="${payload.cmd}" ${enabled ? '' : 'disabled'}>${icon('send', 13)}Send</button></div><code class="command-json">${JSON.stringify(payload)}</code></div>`
}

export function renderCommandHistory(root, commands, deviceId = null) {
  const rows = (deviceId ? commands.filter((command) => command.device_id === deviceId) : commands).slice(0, 60)
  if (!rows.length) {
    root.innerHTML = '<div class="empty"><strong>No commands issued yet</strong><p>Commands appear here with ACK result and latency.</p></div>'
    return
  }
  root.innerHTML = `<div class="table-wrap"><table><thead><tr>${['Issued', 'Command', 'Target', 'State', 'ACK / detail', 'Latency'].map((heading) => `<th>${heading}</th>`).join('')}</tr></thead><tbody>${rows.map((command) => {
    const latency = command.acked_at ? `${Math.round((command.acked_at - command.issued_at) * 1000)} ms` : '—'
    const tone = command.state === 'acked' ? 'green' : command.state === 'pending' ? 'cyan' : command.state === 'timeout' ? 'amber' : 'red'
    return `<tr><td class="mono muted">${clockTime(command.issued_at)}</td><td class="mono">${escapeHtml(command.cmd)}${command.value === null ? '' : ` = ${num(command.value, command.cmd === 'interval' ? 0 : 1)}`}<div class="small muted">${escapeHtml(command.id)}</div></td><td class="mono dim">${escapeHtml(command.device_id)}</td><td><span class="chip ${tone}">${command.state === 'pending' ? '<span class="dot cyan pulse"></span>' : ''}${escapeHtml(command.state)}</span></td><td class="${command.acked_ok === false ? 'red' : 'dim'}">${escapeHtml(command.ack?.detail ?? command.error ?? 'awaiting ACK…')}</td><td class="mono muted">${latency}</td></tr>`
  }).join('')}</tbody></table></div>`
}

export function renderAlarmStats(root, events) {
  const alarmEvents = events.filter((event) => event.type === 'alarm')
  const raised = alarmEvents.filter((event) => event.message.toLowerCase().includes('raised')).length
  const cleared = alarmEvents.filter((event) => event.message.toLowerCase().includes('cleared')).length
  const device = selectedDevice()
  root.innerHTML = [['Alarm events', alarmEvents.length, 'bell', 'dim'], ['Raised', raised, 'alert', 'red'], ['Cleared', cleared, 'shield', 'green'], ['Active since', device?.alarm_since ? clockTime(device.alarm_since) : '—', 'clock', 'dim']].map(([label, value, glyph, tone]) => `<div class="health-cell"><div class="label">${icon(glyph, 12)} ${label}</div><div class="kpi-value ${tone}" style="font-size:16px;margin-top:8px">${escapeHtml(value)}</div></div>`).join('')
}
