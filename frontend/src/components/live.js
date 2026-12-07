/**
 * Live instrument views: SCADA-style gauge, bipolar channel bars and health rows.
 *
 * Every panel here mounts once and only updates value nodes afterwards. Rebuilding
 * the markup on each telemetry frame restarts CSS transitions and makes the
 * instrument flicker, which is exactly what a control room must not do.
 */

import { celsius, degrees, escapeHtml, hectopascal, ms, num, signed, uptime } from '../utils/format.js'
import { icon } from '../utils/icons.js'
import { P, SERIES } from '../utils/palette.js'

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const TONE = { ok: P.ok, warn: P.accentSoft, bad: P.bad, cyan: P.accent, dim: P.inkDim }

/* ------------------------------------------------------------------ gauge */

const G = { cx: 120, cy: 126, track: 88, needle: 74, tickOuter: 99, tickInner: 92, labelRadius: 111, start: -120, sweep: 240 }

function polar(angleDeg, radius) {
  const angle = (angleDeg * Math.PI) / 180
  return { x: G.cx + radius * Math.sin(angle), y: G.cy - radius * Math.cos(angle) }
}

function arcPath(radius, fromDeg, toDeg) {
  const from = polar(fromDeg, radius)
  const to = polar(toDeg, radius)
  const large = Math.abs(toDeg - fromDeg) > 180 ? 1 : 0
  const sweep = toDeg >= fromDeg ? 1 : 0
  return `M${from.x.toFixed(2)} ${from.y.toFixed(2)}A${radius} ${radius} 0 ${large} ${sweep} ${to.x.toFixed(2)} ${to.y.toFixed(2)}`
}

const angleAt = (value, scale) => G.start + clamp(value / scale, 0, 1) * G.sweep

function niceScale(limit) {
  const candidates = [15, 30, 45, 60, 90, 120, 180]
  return candidates.find((candidate) => candidate >= limit) ?? 180
}

function gaugeSkeleton() {
  return `<svg class="gauge" viewBox="0 0 240 190" role="img" aria-labelledby="gauge-title">
      <title id="gauge-title">Tilt magnitude gauge</title>
      <circle cx="${G.cx}" cy="${G.cy}" r="104" fill="#fffefc" stroke="${P.line}"/>
      <circle cx="${G.cx}" cy="${G.cy}" r="96" fill="none" stroke="${P.line}" stroke-dasharray="1 3"/>
      <path d="${arcPath(G.track, G.start, G.start + G.sweep)}" fill="none" stroke="#efe7da" stroke-width="10"/>
      <path data-zone="normal" fill="none" stroke="${SERIES.tilt}" stroke-opacity=".14" stroke-width="10"/>
      <path data-zone="warn" fill="none" stroke="${P.accentSoft}" stroke-opacity=".55" stroke-width="10"/>
      <path data-zone="alarm" fill="none" stroke="${P.bad}" stroke-opacity=".55" stroke-width="10"/>
      <g data-ticks></g>
      <g data-labels font-family="ui-monospace, monospace" font-size="8" fill="${P.inkFaint}"></g>
      <path data-value-arc fill="none" stroke="${SERIES.tilt}" stroke-width="10" stroke-linecap="round"/>
      <g data-limit>
        <line data-limit-line stroke="${P.bad}" stroke-width="2" stroke-linecap="round"/>
        <circle data-limit-dot r="2.8" fill="${P.bad}"/>
      </g>
      <g data-needle>
        <line x1="${G.cx}" y1="${G.cy}" x2="${G.cx}" y2="${G.cy - G.needle}" stroke="#3b332a" stroke-width="2.4" stroke-linecap="round"/>
        <circle cx="${G.cx}" cy="${G.cy - G.needle}" r="3.2" fill="#3b332a"/>
      </g>
      <circle cx="${G.cx}" cy="${G.cy}" r="7.5" fill="#fffefc" stroke="${P.lineStrong}" stroke-width="2"/>
      <circle cx="${G.cx}" cy="${G.cy}" r="2.4" fill="${P.inkFaint}"/>
      <text data-value x="${G.cx}" y="164" text-anchor="middle" font-family="ui-monospace, monospace" font-size="27" font-weight="600" fill="${SERIES.tilt}">—</text>
      <text data-state x="${G.cx}" y="180" text-anchor="middle" font-size="8.5" letter-spacing=".18em" fill="${P.inkFaint}">NO DATA</text>
    </svg>`
}

function paintGauge(container, { tilt, threshold, alarm, scale }) {
  const svg = container.querySelector('svg')
  if (!svg || svg.dataset.scale !== String(scale) || svg.dataset.limit !== String(threshold)) {
    container.innerHTML = gaugeSkeleton()
    const root = container.querySelector('svg')
    root.dataset.scale = String(scale)
    root.dataset.limit = String(threshold)
    const warnFrom = threshold === null ? null : angleAt(threshold * 0.7, scale)
    const limitAngle = threshold === null ? null : angleAt(threshold, scale)
    const normalEnd = limitAngle === null ? G.start + G.sweep : warnFrom
    if (threshold !== null && threshold <= scale) {
      root.querySelector('[data-zone="normal"]').setAttribute('d', arcPath(G.track, G.start, normalEnd))
      root.querySelector('[data-zone="warn"]').setAttribute('d', arcPath(G.track, warnFrom, limitAngle))
      root.querySelector('[data-zone="alarm"]').setAttribute('d', arcPath(G.track, limitAngle, G.start + G.sweep))
      const from = polar(limitAngle, G.track - 12)
      const to = polar(limitAngle, G.track + 13)
      const line = root.querySelector('[data-limit-line]')
      line.setAttribute('x1', from.x.toFixed(1)); line.setAttribute('y1', from.y.toFixed(1))
      line.setAttribute('x2', to.x.toFixed(1)); line.setAttribute('y2', to.y.toFixed(1))
      const dot = root.querySelector('[data-limit-dot]')
      dot.setAttribute('cx', to.x.toFixed(1)); dot.setAttribute('cy', to.y.toFixed(1))
    } else {
      root.querySelector('[data-zone="normal"]').setAttribute('d', arcPath(G.track, G.start, G.start + G.sweep))
      root.querySelector('[data-limit]').setAttribute('opacity', '0')
    }
    let ticks = ''
    for (let index = 0; index <= 24; index += 1) {
      const angle = G.start + (index / 24) * G.sweep
      const major = index % 6 === 0
      const outer = polar(angle, G.tickOuter)
      const inner = polar(angle, major ? G.tickInner - 5 : G.tickInner)
      ticks += `<line x1="${inner.x.toFixed(1)}" y1="${inner.y.toFixed(1)}" x2="${outer.x.toFixed(1)}" y2="${outer.y.toFixed(1)}" stroke="${major ? P.inkFaint : P.lineStrong}" stroke-width="${major ? 1.5 : 1}"/>`
    }
    root.querySelector('[data-ticks]').innerHTML = ticks
    root.querySelector('[data-labels]').innerHTML = [0, 0.25, 0.5, 0.75, 1]
      .map((fraction) => {
        const point = polar(G.start + fraction * G.sweep, G.labelRadius)
        return `<text x="${point.x.toFixed(1)}" y="${(point.y + 3).toFixed(1)}" text-anchor="middle">${num(scale * fraction, 0)}°</text>`
      })
      .join('')
  }

  const value = tilt === null ? 0 : clamp(tilt, 0, scale)
  const angle = angleAt(value, scale)
  const tone = alarm ? TONE.bad : tilt !== null && threshold !== null && tilt >= threshold ? TONE.bad : tilt !== null && threshold !== null && tilt >= threshold * 0.85 ? TONE.warn : TONE.cyan
  const arc = container.querySelector('[data-value-arc]')
  if (tilt === null) {
    arc.setAttribute('d', '')
  } else {
    arc.setAttribute('d', arcPath(G.track, G.start, Math.max(G.start + 0.5, angle)))
    arc.setAttribute('stroke', tone)
  }
  container.querySelector('[data-needle]').setAttribute('transform', `rotate(${angle.toFixed(2)} ${G.cx} ${G.cy})`)
  const valueText = container.querySelector('[data-value]')
  valueText.textContent = tilt === null ? '—' : `${num(tilt, 2)}°`
  valueText.setAttribute('fill', tilt === null ? TONE.dim : tone)
  const state = container.querySelector('[data-state]')
  const label = tilt === null ? 'NO DATA' : alarm ? 'ALARM LATCHED' : threshold !== null && tilt >= threshold ? 'OVER LIMIT' : threshold !== null && tilt >= threshold * 0.85 ? 'NEAR LIMIT' : 'NOMINAL'
  state.textContent = label
  state.setAttribute('fill', label === 'NOMINAL' ? TONE.ok : label === 'NO DATA' ? TONE.dim : label === 'NEAR LIMIT' ? TONE.warn : TONE.bad)
}

/* ------------------------------------------------------------------ panel */

function channelSkeleton(key, label, tone) {
  return `<div class="channel" data-channel="${key}">
      <div class="channel-head"><span class="label">${label}</span><span class="mono channel-value" data-value>—</span></div>
      <div class="channel-track"><span class="channel-zero"></span><span class="channel-fill" data-fill></span></div>
      <div class="channel-scale mono"><span data-min></span><span>0</span><span data-max></span></div>
    </div>`
}

function readingSkeleton(key, glyph, label, hint) {
  return `<div class="reading" data-reading="${key}"><span class="muted">${icon(glyph, 14)}</span><div style="min-width:0"><div class="label">${label}</div><div class="mono reading-value" data-value>—</div><div class="small muted">${hint}</div></div></div>`
}

export function mountAttitudePanel(root) {
  let deviceId = null
  let peak = null

  function build(scale, threshold) {
    root.innerHTML = `<section class="panel instrument">
      <header class="panel-head">
        <div><h2 class="panel-title">Attitude readout</h2><p class="panel-subtitle" data-subtitle>tilt magnitude · MPU6050</p></div>
        <div class="toolbar-group"><span class="chip" data-seq>SEQ —</span><span class="chip" data-state><span class="dot"></span><span data-state-text>NO DATA</span></span></div>
      </header>
      <div class="panel-body">
        <div class="instrument-grid">
          <div class="gauge-wrap"><div data-gauge></div>
            <div class="gauge-foot mono"><span data-limit-label>LIMIT —</span><span data-scale-label>SCALE 0–${num(scale, 0)}°</span><span data-peak>PEAK —</span></div>
          </div>
          <div class="instrument-channels">
            ${channelSkeleton('roll', 'Roll · X', TONE.warn)}
            ${channelSkeleton('pitch', 'Pitch · Y', TONE.cyan)}
            <div class="instrument-readings">
              ${readingSkeleton('temperature', 'thermometer', 'Temperature', 'BMP280')}
              ${readingSkeleton('pressure', 'pressure', 'Pressure', 'absolute · hPa')}
              ${readingSkeleton('imu', 'cpu', 'IMU state', 'MPU6050')}
              ${readingSkeleton('age', 'activity', 'Sample age', 'since last frame')}
            </div>
          </div>
        </div>
      </div>
    </section>`
  }

  return {
    update(telemetry, device) {
      if (!device) {
        root.innerHTML = `<section class="panel"><header class="panel-head"><div><h2 class="panel-title">Attitude readout</h2><p class="panel-subtitle">no device selected</p></div></header><div class="empty">${icon('gauge', 22)}<strong>Waiting for a device</strong></div></section>`
        return
      }
      const threshold = telemetry?.threshold_deg ?? device.config.threshold_deg ?? null
      const scale = niceScale(Math.max(15, (threshold ?? 30) * 1.25))
      const monitorKey = `${device.device_id}|${scale}|${threshold}`
      if (root.dataset.monitor !== monitorKey) {
        if (root.dataset.device !== device.device_id) peak = null
        root.dataset.monitor = monitorKey
        root.dataset.device = device.device_id
        build(scale, threshold)
        root.querySelector('[data-subtitle]').textContent = `${device.device_id} · MPU6050 · roll/pitch from firmware`
        root.querySelector('[data-limit-label]').textContent = `LIMIT ${degrees(threshold, 1)}`
        root.querySelector('[data-scale-label]').textContent = `SCALE 0–${num(scale, 0)}°`
      }
      const tilt = typeof telemetry?.tilt_deg === 'number' ? telemetry.tilt_deg : null
      if (tilt !== null && (peak === null || tilt > peak)) peak = tilt
      const alarm = telemetry?.alarm === true
      paintGauge(root.querySelector('[data-gauge]'), { tilt, threshold, alarm, scale })
      root.querySelector('[data-peak]').textContent = `PEAK ${peak === null ? '—' : `${num(peak, 2)}°`}`
      root.querySelector('[data-seq]').textContent = `SEQ ${telemetry?.sequence ?? '—'}`
      const chip = root.querySelector('[data-state]')
      const stateText = root.querySelector('[data-state-text]')
      const state = alarm ? 'ALARM' : device.online ? 'ONLINE' : 'OFFLINE'
      chip.className = `chip ${alarm ? 'bad' : device.online ? 'ok' : 'warn'}`
      chip.querySelector('.dot').className = `dot ${alarm ? 'bad pulse' : device.online ? 'ok pulse' : ''}`
      stateText.textContent = state

      const range = scale / 2
      for (const [key, value, tone] of [['roll', telemetry?.roll_deg ?? null, TONE.warn], ['pitch', telemetry?.pitch_deg ?? null, TONE.cyan]]) {
        const node = root.querySelector(`[data-channel="${key}"]`)
        const ratio = value === null ? 0 : clamp(Math.abs(value) / range, 0, 1)
        const fill = node.querySelector('[data-fill]')
        fill.style.width = `${(ratio * 50).toFixed(2)}%`
        fill.style.left = value !== null && value < 0 ? `${(50 - ratio * 50).toFixed(2)}%` : '50%'
        fill.style.background = tone
        node.querySelector('[data-value]').textContent = value === null ? '—' : `${signed(value, 2)}°`
        node.querySelector('[data-value]').style.color = tone
        node.querySelector('[data-min]').textContent = `−${num(range, 0)}°`
        node.querySelector('[data-max]').textContent = `+${num(range, 0)}°`
      }

      const setReading = (key, value, tone = '') => {
        const node = root.querySelector(`[data-reading="${key}"] [data-value]`)
        node.textContent = value
        node.className = `mono reading-value ${tone}`
      }
      setReading('temperature', celsius(telemetry?.temperature_c, 2), telemetry?.bmp_ok === false ? 'red' : '')
      setReading('pressure', hectopascal(telemetry?.pressure_pa, 2))
      setReading('imu', telemetry?.imu_ok === undefined ? '—' : telemetry.imu_ok ? 'READY' : 'FAULT', telemetry?.imu_ok === false ? 'red' : telemetry?.imu_ok ? 'green' : '')
      setReading('age', telemetry ? `${num(Math.max(0, Date.now() / 1000 - telemetry.received_at), 1)} s` : '—')
    },
  }
}

/* -------------------------------------------------------------- health rows */

const HEALTH_ROWS = [
  { key: 'imu_ok', label: 'MPU6050 IMU', glyph: 'cpu' },
  { key: 'tilt_valid', label: 'Tilt vector', glyph: 'ruler' },
  { key: 'bmp_ok', label: 'BMP280 barometer', glyph: 'pressure' },
  { key: 'sd_ok', label: 'SD logger', glyph: 'drive' },
]

export function mountSensorPanel(root) {
  root.innerHTML = `<section class="panel">
    <header class="panel-head"><div><h2 class="panel-title">Sensor & firmware health</h2><p class="panel-subtitle">Flags exactly as reported by the node</p></div></header>
    <div class="status-list">
      ${HEALTH_ROWS.map((row) => `<div class="status-row"><span class="muted">${icon(row.glyph, 13)}</span><span class="status-name">${row.label}<small class="mono muted" style="display:block;margin-top:3px">${row.key}</small></span><span class="status-value" data-health="${row.key}"><span class="dot"></span><span data-health-text>UNKNOWN</span></span></div>`).join('')}
      <div class="status-row"><span class="muted">${icon('database', 13)}</span><span class="status-name">Dropped log rows<small class="mono muted" style="display:block;margin-top:3px">log_dropped</small></span><span class="status-value" data-health="log_dropped"></span></div>
      <div class="status-row"><span class="muted">${icon('signal', 13)}</span><span class="status-name">Report interval<small class="mono muted" style="display:block;margin-top:3px">interval_ms</small></span><span class="status-value dim" data-health="interval_ms"></span></div>
      <div class="status-row"><span class="muted">${icon('clock', 13)}</span><span class="status-name">Device uptime<small class="mono muted" style="display:block;margin-top:3px">uptime_ms</small></span><span class="status-value dim" data-health="uptime_ms"></span></div>
    </div>
    <div class="event-note" data-status-note hidden></div>
  </section>`

  return {
    update(telemetry, device) {
      for (const row of HEALTH_ROWS) {
        const value = telemetry?.[row.key]
        const cell = root.querySelector(`[data-health="${row.key}"]`)
        cell.className = `status-value ${value === undefined ? 'muted' : value ? 'green' : 'red'}`
        cell.querySelector('.dot').className = `dot ${value === true ? 'ok' : value === false ? 'bad' : ''}`
        cell.querySelector('[data-health-text]').textContent = value === undefined ? 'UNKNOWN' : value ? 'OK' : 'FAULT'
      }
      const dropped = telemetry?.log_dropped ?? 0
      const droppedCell = root.querySelector('[data-health="log_dropped"]')
      droppedCell.className = `status-value ${dropped > 0 ? 'amber' : 'dim'}`
      droppedCell.textContent = num(dropped, 0)
      root.querySelector('[data-health="interval_ms"]').textContent = telemetry?.interval_ms ? ms(telemetry.interval_ms) : '—'
      root.querySelector('[data-health="uptime_ms"]').textContent = uptime(telemetry?.uptime_ms)
      const note = root.querySelector('[data-status-note]')
      if (device?.status_text) {
        note.hidden = false
        note.innerHTML = `<span class="label">Last status</span><br>${escapeHtml(device.status_text)}`
      } else {
        note.hidden = true
      }
    },
  }
}

/* ---------------------------------------------------------------- transport */

const TRANSPORT_ROWS = [
  { key: 'link', label: 'Broker link', detail: 'MQTT client' },
  { key: 'channel', label: 'Realtime channel', detail: 'Socket.IO' },
  { key: 'messages', label: 'Messages in', detail: 'since backend start' },
  { key: 'frames', label: 'Frames stored', detail: 'per-device deque' },
]

export function mountTransportPanel(root) {
  root.innerHTML = `<section class="panel"><header class="panel-head"><div><h2 class="panel-title">Transport</h2><p class="panel-subtitle">MQTT broker ↔ Flask ↔ browser</p></div></header>
    <div class="status-list">${TRANSPORT_ROWS.map((row) => `<div class="status-row"><div class="status-name">${row.label}<small class="mono muted" data-detail style="display:block;margin-top:3px">${row.detail}</small></div><span class="status-value" data-transport="${row.key}">—</span></div>`).join('')}</div>
    <div class="event-note amber" data-transport-error hidden></div>
  </section>`
  return {
    update(device, mqtt, latency, socketConnected) {
      const link = root.querySelector('[data-transport="link"]')
      link.textContent = mqtt?.connected ? 'CONNECTED' : (mqtt?.state ?? 'UNKNOWN').toUpperCase()
      link.className = `status-value ${mqtt?.connected ? 'green' : 'red'}`
      link.closest('.status-row').querySelector('[data-detail]').textContent = `${mqtt?.broker ?? '—'}:${mqtt?.port ?? '—'}`
      const channel = root.querySelector('[data-transport="channel"]')
      channel.textContent = socketConnected ? 'LIVE' : 'RECONNECTING'
      channel.className = `status-value ${socketConnected ? 'green' : 'amber'}`
      channel.closest('.status-row').querySelector('[data-detail]').textContent = latency === null ? 'Socket.IO' : `RTT ${latency} ms`
      root.querySelector('[data-transport="messages"]').textContent = num(mqtt?.messages_received ?? 0, 0)
      root.querySelector('[data-transport="frames"]').textContent = num(device?.telemetry_count ?? 0, 0)
      const error = root.querySelector('[data-transport-error]')
      if (mqtt?.last_error) {
        error.hidden = false
        error.innerHTML = `${icon('alert', 12)} ${escapeHtml(mqtt.last_error)}`
      } else {
        error.hidden = true
      }
    },
  }
}

/* ------------------------------------------------------------- level bubble */

export function renderBubbleLevel(root, telemetry) {
  const key = 'bubble'
  if (root.dataset.mounted !== key) {
    root.dataset.mounted = key
    root.innerHTML = `<div class="model-box"><div class="label">Level reference · ±30°</div>
      <div class="bubble-row">
        <svg viewBox="-44 -44 88 88" aria-label="Tilt bubble level">
          <circle r="40" fill="none" stroke="#2d3d4f"/>
          <circle r="20" fill="none" stroke="#2d3d4f" stroke-dasharray="3 3"/>
          <circle r="30" fill="none" stroke="#1e2a38"/>
          <path d="M-40 0H40M0-40V40" stroke="#243242"/>
          <circle data-bubble r="8" fill="#22d3ee" fill-opacity=".85" class="bubble-mark"/>
        </svg>
        <div class="mono muted" style="font-size:9px" data-bubble-text></div>
      </div></div>`
  }
  const roll = telemetry?.roll_deg ?? 0
  const pitch = telemetry?.pitch_deg ?? 0
  const x = clamp(roll / 30, -1, 1) * 33
  const y = clamp(-pitch / 30, -1, 1) * 33
  const magnitude = Math.min(1, Math.hypot(roll, pitch) / 30)
  const bubble = root.querySelector('[data-bubble]')
  bubble.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)})`)
  bubble.setAttribute('fill', magnitude > 0.8 ? TONE.bad : magnitude > 0.5 ? TONE.warn : TONE.cyan)
  root.querySelector('[data-bubble-text]').innerHTML = `R ${signed(roll, 1)}°<br>P ${signed(pitch, 1)}°`
}
