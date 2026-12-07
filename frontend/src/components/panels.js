/** Operational panels: KPI strip, alarm banner, event table, system health. */

import { icon } from '../utils/icons.js'
import { celsius, degrees, escapeHtml, hectopascal, num, relativeTime, uptime } from '../utils/format.js'
import { deviceList, selectedDevice, store } from '../state/store.js'

const healthState = (value) => (value === undefined ? 'unknown' : value ? 'ok' : 'fault')

export function renderKpis(root) {
  const devices = deviceList()
  const online = devices.filter((device) => device.online)
  const alarms = devices.filter((device) => device.alarm_active)
  const valid = online.filter((device) => typeof device.latest?.tilt_deg === 'number')
  const averageTilt = valid.length ? valid.reduce((sum, device) => sum + device.latest.tilt_deg, 0) / valid.length : null
  const newest = devices.filter((device) => device.latest).sort((a, b) => b.latest.received_at - a.latest.received_at)[0] ?? null
  const latest = newest?.latest ?? null
  const counters = store.stats?.counters ?? {}
  const total = (counters.telemetry_received ?? 0) + (counters.telemetry_rejected ?? 0)
  const rejectRate = total ? (counters.telemetry_rejected / total) * 100 : 0

  const cards = [
    { label: 'Devices online', value: `${online.length}`, unit: `/ ${devices.length}`, hint: devices.length ? `${num((online.length / devices.length) * 100, 0)}% of registry` : 'awaiting discovery', tone: 'green', glyph: 'wifi' },
    { label: 'Active alarms', value: `${alarms.length}`, unit: '', hint: alarms.length ? 'measured tilt over limit' : 'all nodes within limits', tone: alarms.length ? 'red' : 'green', glyph: 'alert' },
    { label: 'Average tilt', value: num(averageTilt, 1), unit: '°', hint: 'online nodes only', tone: 'cyan', glyph: 'gauge' },
    { label: 'Temperature', value: num(latest?.temperature_c, 1), unit: '°C', hint: newest ? `latest · ${escapeHtml(newest.device_id)}` : 'no BMP280 data', tone: 'amber', glyph: 'thermometer' },
    { label: 'Pressure', value: latest?.pressure_pa == null ? '—' : num(latest.pressure_pa / 100, 2), unit: 'hPa', hint: 'absolute · latest sample', tone: 'green', glyph: 'pressure' },
    { label: 'Telemetry frames', value: num(counters.telemetry_received ?? 0, 0), unit: '', hint: `${num(counters.telemetry_rejected ?? 0, 0)} rejected · ${num(rejectRate, 1)}%`, tone: 'dim', glyph: 'database' },
  ]

  // The strip is rebuilt only once: re-creating these nodes on every telemetry
  // frame replays the entry animation and makes the whole card blink.
  if (!root.firstElementChild) {
    root.innerHTML = cards
      .map(
        (card, index) => `<article class="panel kpi" data-kpi="${index}" style="animation:page-in .22s ease ${index * 35}ms both">
          <div class="kpi-label"><span></span><span class="${card.tone}" data-kpi-icon>${icon(card.glyph, 14)}</span></div>
          <p class="kpi-value ${card.tone}"><span data-kpi-value></span><span style="margin-left:5px;color:var(--ink-faint);font-size:11px;font-weight:400" data-kpi-unit></span></p>
          <p class="kpi-foot" data-kpi-hint></p>
        </article>`,
      )
      .join('')
  }
  cards.forEach((card, index) => {
    const node = root.children[index]
    if (!node) return
    node.querySelector('.kpi-label > span:first-child').textContent = card.label
    node.querySelector('[data-kpi-icon]').className = card.tone
    const value = node.querySelector('[data-kpi-value]')
    value.textContent = card.value
    value.className = card.tone
    node.querySelector('[data-kpi-unit]').textContent = card.unit
    node.querySelector('[data-kpi-hint]').textContent = card.hint
  })
}

export function alarmBannerMarkup(device) {
  const active = device?.alarm_active === true
  const latest = device?.latest
  const detail = device
    ? `${escapeHtml(device.device_id)} · tilt ${degrees(latest?.tilt_deg, 2)} / limit ${degrees(latest?.threshold_deg ?? device.config.threshold_deg, 1)}${device.alarm_since ? ` · since ${relativeTime(device.alarm_since)}` : ''}`
    : 'No device selected'
  return `<div class="alarm-banner ${active ? 'active' : ''}">
    <div class="alarm-icon">${icon(active ? 'shieldAlert' : 'shield', 17)}</div>
    <div style="min-width:0;flex:1">
      <div style="font-size:12px;font-weight:600;color:${active ? 'var(--red)' : 'var(--ink)'}">${active ? 'Tilt alarm active' : 'Measured tilt within limits'}</div>
      <div class="small dim" style="margin-top:4px">${detail}</div>
    </div>
    <span class="chip ${active ? 'bad' : 'ok'}">alarm = ${active ? 'true' : 'false'}</span>
    <span class="small muted" style="max-width:190px">Measured / latching condition reported by firmware — buzzer state is independent.</span>
  </div>`
}

/**
 * Page-entry motion (Framer Motion DOM API). Falls back to the CSS animation
 * declared on `.page` when Motion is missing or motion is reduced.
 */
export function animatePage(node) {
  const motion = window.Motion
  if (!node || typeof motion?.animate !== 'function') return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  motion.animate(node, { opacity: [0, 1], y: [10, 0] }, { duration: 0.3, ease: [0.16, 1, 0.3, 1] })
  const cards = node.querySelectorAll('.kpi, .panel')
  if (cards.length) {
    motion.animate(cards, { opacity: [0, 1], y: [14, 0] }, { duration: 0.34, delay: motion.stagger(0.035), ease: [0.16, 1, 0.3, 1] })
  }
}

export function animateToast(node, direction = 'in') {
  const motion = window.Motion
  if (!node || typeof motion?.animate !== 'function') return Promise.resolve()
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve()
  return direction === 'in'
    ? motion.animate(node, { opacity: [0, 1], x: [18, 0], scale: [0.98, 1] }, { duration: 0.2, ease: 'easeOut' }).finished
    : motion.animate(node, { opacity: 0, x: 18 }, { duration: 0.16, ease: 'easeIn' }).finished
}
/**
 * Rows are diffed by event id: new events are inserted at the top, dropped ones
 * removed, unchanged nodes stay put. Replacing the whole table on each frame
 * killed scrolling, text selection and drag inside the stream.
 */
export function renderEventTable(root, events, { deviceId = null, limit = 30 } = {}) {
  const rows = (deviceId ? events.filter((event) => event.device_id === deviceId) : events).slice(0, limit)
  if (!rows.length) {
    if (root.dataset.paintKey !== 'empty') {
      root.dataset.paintKey = 'empty'
      root.innerHTML = `<div class="empty">${icon('bell', 22)}<strong>No events in the ring buffer</strong><p>Alarm transitions, sensor faults, presence changes and command results appear here.</p></div>`
    }
    return
  }
  let tbody = root.querySelector('tbody')
  if (!tbody) {
    root.dataset.paintKey = 'table'
    root.innerHTML = `<div class="table-wrap scroll-y"><table><thead><tr>${['Time', 'Type', 'Severity', 'Device', 'Event']
      .map((name) => `<th>${name}</th>`)
      .join('')}</tr></thead><tbody></tbody></table></div>`
    tbody = root.querySelector('tbody')
  }
  // Anchor the row the reader is looking at: a new event inserted above would
  // otherwise push the visible log down under the pointer.
  const scroller = root.querySelector('.table-wrap')
  const scrollerRect = scroller?.getBoundingClientRect()
  const anchor = scroller && scroller.scrollTop > 2
    ? [...tbody.children].find((row) => {
        const rect = row.getBoundingClientRect()
        return rect.bottom > scrollerRect.top + 1 && rect.top < scrollerRect.bottom - 1
      })
    : null
  const anchorTop = anchor ? anchor.getBoundingClientRect().top : null
  const wanted = new Set(rows.map((event) => event.id))
  for (const row of [...tbody.children]) if (!wanted.has(row.dataset.eventId)) row.remove()
  let cursor = tbody.firstElementChild
  for (const event of rows) {
    let row = tbody.querySelector(`tr[data-event-id="${event.id}"]`)
    if (!row) {
      row = document.createElement('tr')
      row.dataset.eventId = event.id
      row.className = 'row-enter'
      const severityClass = event.severity === 'critical' ? 'red' : event.severity === 'warning' ? 'amber' : 'dim'
      const typeClass = { alarm: 'bad', sensor: 'warn', device: 'cyan' }[event.type] ?? ''
      row.innerHTML = `<td class="mono muted">${new Date(event.ts * 1000).toLocaleTimeString('en-GB', { hour12: false })}</td>
        <td><span class="chip ${typeClass}">${escapeHtml(event.type)}</span></td>
        <td class="${severityClass}">${escapeHtml(event.severity)}</td>
        <td class="mono dim">${escapeHtml(event.device_id ?? 'fleet')}</td>
        <td>${escapeHtml(event.message)}</td>`
    }
    if (row === cursor) cursor = row.nextElementSibling
    else tbody.insertBefore(row, cursor)
  }
  while (tbody.children.length > rows.length) tbody.lastElementChild.remove()
  if (anchor?.isConnected && anchorTop !== null && scroller) {
    scroller.scrollTop += anchor.getBoundingClientRect().top - anchorTop
  }
}

export function renderHealthPanel(root) {
  const devices = deviceList()
  const selected = selectedDevice()
  const mqtt = store.mqtt
  const events = store.events
  const counters = store.stats?.counters ?? {}
  const newest = devices.filter((device) => device.latest).sort((a, b) => b.latest.received_at - a.latest.received_at)[0] ?? null
  const cells = [
    { label: 'MQTT broker', value: mqtt?.connected ? 'CONNECTED' : (mqtt?.state ?? 'UNKNOWN').toUpperCase(), sub: mqtt ? `${mqtt.broker}:${mqtt.port}` : '—', tone: mqtt?.connected ? 'green' : 'red' },
    { label: 'Realtime', value: store.socketConnected ? 'STREAMING' : 'RECONNECTING', sub: 'Flask Socket.IO', tone: store.socketConnected ? 'green' : 'amber' },
    { label: 'Backend uptime', value: uptime((store.stats?.uptime_s ?? 0) * 1000), sub: 'Flask process', tone: 'dim' },
    { label: 'Storage', value: 'RAM ONLY', sub: `${store.stats?.telemetry_maxlen ?? 1000} samples / node`, tone: 'green' },
    { label: 'Event buffer', value: `${events.length} / ${store.stats?.event_maxlen ?? 500}`, sub: 'bounded deque', tone: 'dim' },
    { label: 'Last frame', value: newest ? relativeTime(newest.latest.received_at) : '—', sub: 'fleet-wide', tone: 'dim' },
  ]
  const sensors = selected
    ? [
        { text: 'MPU6050 · IMU', value: selected.health.imu_ok },
        { text: 'BMP280 · barometer', value: selected.health.bmp_ok },
        { text: 'SD logger', value: selected.health.sd_ok },
      ]
    : []
  const signature = JSON.stringify([
    mqtt?.connected ? 1 : 0,
    mqtt?.state ?? '',
    store.socketConnected ? 1 : 0,
    Math.round((store.stats?.uptime_s ?? 0) / 10),
    events.length,
    selected?.device_id ?? '',
    selected?.health.imu_ok ?? null,
    selected?.health.bmp_ok ?? null,
    selected?.health.sd_ok ?? null,
    selected?.health.log_dropped ?? 0,
    Math.round((selected?.latest?.temperature_c ?? -999) * 10),
    Math.round((selected?.latest?.pressure_pa ?? -1) / 10),
    Math.round((mqtt?.messages_received ?? 0) / 10),
    counters.acks_received ?? 0,
    counters.commands_issued ?? 0,
  ])
  if (root.dataset.paintKey === signature) return
  root.dataset.paintKey = signature
  root.innerHTML = `<section class="panel">
    <header class="panel-head"><div><h2 class="panel-title">System health</h2><p class="panel-subtitle">Flask · MQTT · in-memory state</p></div></header>
    <div class="health-grid">${cells
      .map((cell) => `<div class="health-cell"><div class="label">${escapeHtml(cell.label)}</div><div class="health-value ${cell.tone}">${escapeHtml(cell.value)}</div><div class="small muted">${escapeHtml(cell.sub)}</div></div>`)
      .join('')}</div>
    <div class="status-list">${sensors
      .map(
        (sensor) => `<div class="status-row"><span class="dot ${healthState(sensor.value) === 'ok' ? 'ok' : healthState(sensor.value) === 'fault' ? 'bad' : ''}"></span><span class="status-name">${escapeHtml(sensor.text)}</span><span class="status-value ${sensor.value === false ? 'red' : sensor.value === true ? 'green' : 'muted'}">${healthState(sensor.value).toUpperCase()}</span></div>`,
      )
      .join('')}
      <div class="status-row"><span class="status-name">Dropped log rows</span><span class="status-value ${(selected?.health.log_dropped ?? 0) > 0 ? 'amber' : 'dim'}">${num(selected?.health.log_dropped, 0)}</span></div>
      <div class="status-row"><span class="status-name">Temperature / pressure</span><span class="status-value dim">${celsius(selected?.latest?.temperature_c, 1)} · ${hectopascal(selected?.latest?.pressure_pa, 1)}</span></div>
    </div>
    <div class="event-note between"><span>${icon('signal', 12)} ${num(mqtt?.messages_received ?? 0, 0)} MQTT messages</span><span>${num(counters.acks_received ?? 0, 0)} ACK · ${num(counters.commands_issued ?? 0, 0)} CMD</span></div>
  </section>`
}
