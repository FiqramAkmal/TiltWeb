/** Presentation helpers — every formatter renders "—" for missing/invalid data. */

const MISSING = '—'

const decimal = (digits) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })

export function num(value, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return MISSING
  return decimal(digits).format(Number(value))
}

export function signed(value, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return MISSING
  const number = Number(value)
  return `${number >= 0 ? '+' : '−'}${decimal(digits).format(Math.abs(number))}`
}

export const degrees = (value, digits = 1) =>
  value === null || value === undefined || !Number.isFinite(Number(value)) ? MISSING : `${num(value, digits)}°`

export const celsius = (value, digits = 1) =>
  value === null || value === undefined || !Number.isFinite(Number(value)) ? MISSING : `${num(value, digits)} °C`

/** Firmware publishes pressure in pascals; operators read hectopascals. */
export const hectopascal = (pa, digits = 2) =>
  pa === null || pa === undefined || !Number.isFinite(Number(pa)) ? MISSING : `${num(Number(pa) / 100, digits)} hPa`

export function uptime(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value)) || value < 0) return MISSING
  const total = Math.floor(Number(value) / 1000)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (days > 0) return `${days}d ${hours}h ${minutes}m`
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export const ms = (value) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return MISSING
  return Number(value) >= 1000 ? `${num(Number(value) / 1000, 2)} s` : `${num(value, 0)} ms`
}

export const clockTime = (ts) =>
  ts === null || ts === undefined || !Number.isFinite(Number(ts))
    ? MISSING
    : new Date(Number(ts) * 1000).toLocaleTimeString('en-GB', { hour12: false })

export function relativeTime(ts, nowMs = Date.now()) {
  if (ts === null || ts === undefined || !Number.isFinite(Number(ts)) || ts <= 0) return 'never'
  const seconds = Math.max(0, nowMs / 1000 - Number(ts))
  if (seconds < 1) return 'now'
  if (seconds < 60) return `${seconds.toFixed(0)}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

export const percent = (value, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(Number(value)) ? MISSING : `${num(value, digits)}%`

/** Escape user/device supplied text before it is placed in innerHTML. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      default: return '&#39;'
    }
  })
}

export const titleCase = (value) => String(value ?? '').replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
