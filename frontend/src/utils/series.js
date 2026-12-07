/**
 * Chart data derivation. Only the bounded in-memory window is charted; samples
 * are strided so long sessions keep a constant DOM/SVG cost.
 */

const labelCache = new Map()

/** HH:MM:SS label; Intl formatting is the hot path at 10 Hz+, so cache by second. */
function labelFor(seconds) {
  let label = labelCache.get(seconds)
  if (label === undefined) {
    label = new Date(seconds * 1000).toLocaleTimeString('en-GB', { hour12: false })
    if (labelCache.size > 1024) labelCache.clear()
    labelCache.set(seconds, label)
  }
  return label
}

export function buildSeries(records, maxPoints = 240) {
  if (!Array.isArray(records) || records.length === 0) return []
  const stride = Math.max(1, Math.ceil(records.length / maxPoints))
  const window = stride === 1 ? records : records.filter((_, index) => index % stride === 0 || index === records.length - 1)
  const first = window[0]?.received_at ?? 0
  return window.map((record) => {
    const tilt = finite(record.tilt_deg)
    const roll = finite(record.roll_deg)
    const pitch = finite(record.pitch_deg)
    return {
      t: Number((record.received_at - first).toFixed(3)),
      label: labelFor(Math.floor(record.received_at)),
      tilt,
      roll,
      pitch,
      temperature: finite(record.temperature_c),
      pressure: finite(record.pressure_pa) === null ? null : Number((record.pressure_pa / 100).toFixed(2)),
      alarm: record.alarm === true,
      threshold: finite(record.threshold_deg),
    }
  })
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function extent(values, pad = 0.08) {
  const numbers = values.filter((value) => typeof value === 'number' && Number.isFinite(value))
  if (numbers.length === 0) return [0, 1]
  const min = Math.min(...numbers)
  const max = Math.max(...numbers)
  if (min === max) return [min - 1, max + 1]
  const span = max - min
  return [min - span * pad, max + span * pad]
}
