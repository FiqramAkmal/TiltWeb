/**
 * Trend plotter for the bounded in-memory telemetry window.
 *
 * Two rules keep these plots readable the way an instrument panel should be:
 *  - every band carries its own scale, so °C is never plotted against hPa;
 *  - the domain always contains the data (roll and pitch are signed) plus the
 *    zero reference, instead of clamping values to a 0-based window.
 *
 * The <svg> root is created once per container and only its children are
 * repainted, so pointer inspection survives live updates.
 */

import { num } from './format.js'
import { P, SERIES } from './palette.js'

const FONT = 'ui-monospace, SFMono-Regular, Menlo, monospace'
const MARGIN = { top: 14, right: 16, bottom: 26, left: 54 }
const BAND_GAP = 20

function tooltipNode() {
  let node = document.getElementById('chart-tooltip')
  if (!node) {
    node = document.createElement('div')
    node.id = 'chart-tooltip'
    node.className = 'chart-tooltip'
    document.body.appendChild(node)
  }
  return node
}

function path(points) {
  return points.map((point, index) => `${index ? 'L' : 'M'}${point[0].toFixed(1)} ${point[1].toFixed(1)}`).join(' ')
}

function seriesPath(data, key, xAt, yAt) {
  const segments = []
  let active = []
  for (let index = 0; index < data.length; index += 1) {
    const value = data[index][key]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      if (active.length) segments.push(active)
      active = []
      continue
    }
    active.push([xAt(index), yAt(value)])
  }
  if (active.length) segments.push(active)
  return segments.map(path).join(' ')
}

function niceDomain(rawMin, rawMax, includeZero = true) {
  let min = includeZero ? Math.min(0, rawMin) : rawMin
  let max = includeZero ? Math.max(0, rawMax) : rawMax
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  if (min === max) { min -= 1; max += 1 }
  const sweep = max - min
  min -= sweep * 0.1
  max += sweep * 0.1
  const step = Math.pow(10, Math.floor(Math.log10((max - min) / 4)) )
  const tick = step >= 1 ? Math.ceil(step) : step
  return [Math.floor(min / tick) * tick, Math.ceil(max / tick) * tick]
}

function ticksFor([min, max]) {
  const values = []
  const divisions = 4
  for (let index = 0; index <= divisions; index += 1) values.push(min + ((max - min) * index) / divisions)
  return values
}

function label(value) {
  const magnitude = Math.abs(value)
  if (magnitude >= 1000) return num(value, 0)
  if (magnitude >= 100) return num(value, 0)
  if (magnitude >= 10) return num(value, 1)
  return num(value, 1)
}

const charts = new WeakMap()

function ensureChart(container) {
  let state = charts.get(container)
  if (state && state.svg.isConnected) return state
  charts.delete(container)
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  container.replaceChildren(svg)
  state = { svg, data: [], series: [], geometry: null }
  svg.addEventListener('pointermove', (event) => {
    if (!state.data.length || !state.geometry) return
    const box = svg.getBoundingClientRect()
    if (!box.width) return
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
    const index = Math.round(ratio * (state.data.length - 1))
    const point = state.data[Math.min(state.data.length - 1, Math.max(0, index))]
    if (!point) return
    const tooltip = tooltipNode()
    tooltip.innerHTML = `<div class="chart-tooltip-head">${point.label}</div>${state.series
      .map((entry) => {
        const value = point[entry.key]
        const shown = typeof value === 'number' && Number.isFinite(value) ? `${num(value, 2)}${entry.unit}` : '—'
        return `<div class="chart-tooltip-row"><span><i style="background:${entry.color}"></i>${entry.name}</span><b>${shown}</b></div>`
      })
      .join('')}`
    tooltip.style.display = 'block'
    tooltip.style.left = `${Math.min(window.innerWidth - 210, event.clientX + 14)}px`
    tooltip.style.top = `${Math.min(window.innerHeight - 140, event.clientY + 12)}px`
  })
  svg.addEventListener('pointerleave', () => { tooltipNode().style.display = 'none' })
  charts.set(container, state)
  return state
}

function paint(container, { data, height, bands, threshold = null, ariaLabel }) {
  const state = ensureChart(container)
  state.data = data
  state.series = bands.flatMap((band) => band.series.map((entry) => ({ ...entry, unit: band.unit })))

  const width = Math.max(320, Math.round(container.clientWidth || 640))
  const usable = height - MARGIN.top - MARGIN.bottom - BAND_GAP * (bands.length - 1)
  const bandHeight = usable / bands.length
  const graphWidth = width - MARGIN.left - MARGIN.right
  const xAt = (index) => (data.length < 2 ? MARGIN.left : MARGIN.left + (index / (data.length - 1)) * graphWidth)

  let svg = ''
  bands.forEach((band, bandIndex) => {
    const top = MARGIN.top + bandIndex * (bandHeight + BAND_GAP)
    const [min, max] = band.domain
    const span = max - min || 1
    const yAt = (value) => top + bandHeight - ((value - min) / span) * bandHeight
    if (bandIndex === 0) state.geometry = { xAt, yAt }

    svg += `<rect class="plot-band" x="${MARGIN.left}" y="${top.toFixed(1)}" width="${graphWidth}" height="${bandHeight.toFixed(1)}" rx="3"/>`
    for (const value of ticksFor(band.domain)) {
      const y = yAt(value)
      svg += `<line class="plot-grid" x1="${MARGIN.left}" y1="${y.toFixed(1)}" x2="${(MARGIN.left + graphWidth).toFixed(1)}" y2="${y.toFixed(1)}"/>`
      svg += `<text class="plot-tick" x="${MARGIN.left - 9}" y="${(y + 3.2).toFixed(1)}" text-anchor="end">${label(value)}</text>`
    }
    if (band.unit) svg += `<text class="plot-unit" x="${MARGIN.left + 6}" y="${(top + 11).toFixed(1)}">${band.unit}</text>`
    if (min < 0 && max > 0) {
      const zero = yAt(0)
      svg += `<line class="plot-zero" x1="${MARGIN.left}" y1="${zero.toFixed(1)}" x2="${(MARGIN.left + graphWidth).toFixed(1)}" y2="${zero.toFixed(1)}"/>`
    }
    if (band.limit !== null && band.limit !== undefined && band.limit >= min && band.limit <= max) {
      const y = yAt(band.limit)
      svg += `<line class="plot-limit" x1="${MARGIN.left}" y1="${y.toFixed(1)}" x2="${(MARGIN.left + graphWidth).toFixed(1)}" y2="${y.toFixed(1)}"/>`
      svg += `<text class="plot-limit-label" x="${MARGIN.left + graphWidth - 4}" y="${(y - 4).toFixed(1)}" text-anchor="end">LIMIT ${num(band.limit, 1)}${band.unit}</text>`
    }
    for (const entry of band.series) {
      svg += `<path d="${seriesPath(data, entry.key, xAt, yAt)}" fill="none" stroke="${entry.color}" stroke-width="${entry.width ?? 1.8}" ${entry.dash ? `stroke-dasharray="${entry.dash}"` : ''} stroke-linejoin="round" stroke-linecap="round"/>`
    }
    const last = data.length - 1
    for (const entry of band.series) {
      const value = data[last]?.[entry.key]
      if (typeof value === 'number' && Number.isFinite(value)) {
        svg += `<circle cx="${xAt(last).toFixed(1)}" cy="${yAt(value).toFixed(1)}" r="2.8" fill="${entry.color}" stroke="${P.panel}" stroke-width="1.4"/>`
      }
    }
  })

  for (let index = 0; index < 4; index += 1) {
    const pointIndex = Math.round((data.length - 1) * (index / 3))
    const point = data[pointIndex]
    if (!point) continue
    svg += `<text class="plot-tick" x="${xAt(pointIndex).toFixed(1)}" y="${height - 8}" text-anchor="middle">${point.label}</text>`
  }

  state.svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  state.svg.setAttribute('width', width)
  state.svg.setAttribute('height', height)
  state.svg.setAttribute('role', 'img')
  state.svg.setAttribute('aria-label', ariaLabel)
  state.svg.innerHTML = svg
}

function emptyPlot(container, height, message) {
  container.replaceChildren()
  charts.delete(container)
  const node = document.createElement('div')
  node.className = 'empty'
  node.style.height = `${height}px`
  node.innerHTML = `<strong>${message}</strong><p>Plots read the bounded server-memory window only.</p>`
  container.appendChild(node)
}

const TILT_SERIES = [
  { key: 'tilt', name: 'Tilt magnitude', color: SERIES.tilt, width: 2.2, unit: '°' },
  { key: 'roll', name: 'Roll · X', color: SERIES.roll, width: 1.6, unit: '°' },
  { key: 'pitch', name: 'Pitch · Y', color: SERIES.pitch, width: 1.6, dash: '5 3', unit: '°' },
]

export function paintTiltChart(container, data, threshold, compact = false) {
  if (!container) return
  const height = compact ? 210 : 268
  const values = data.flatMap((point) => [point.tilt, point.roll, point.pitch])
  if (!values.some((value) => typeof value === 'number' && Number.isFinite(value))) {
    emptyPlot(container, height, 'Waiting for the first attitude frame')
    return
  }
  const domain = niceDomain(Math.min(...values.filter(Number.isFinite)), Math.max(...values.filter(Number.isFinite)), true)
  paint(container, {
    data,
    height,
    ariaLabel: 'Tilt, roll and pitch trend in degrees',
    bands: [{ series: TILT_SERIES, domain, unit: '°', limit: threshold }],
  })
}

const CLIMATE_SERIES = {
  temperature: [{ key: 'temperature', name: 'Temperature', color: SERIES.temperature, width: 2, unit: '°C' }],
  pressure: [{ key: 'pressure', name: 'Pressure', color: SERIES.pressure, width: 1.8, unit: 'hPa' }],
}

export function paintClimateChart(container, data, compact = false) {
  if (!container) return
  const height = compact ? 210 : 268
  const temperatures = data.map((point) => point.temperature).filter(Number.isFinite)
  const pressures = data.map((point) => point.pressure).filter(Number.isFinite)
  if (!temperatures.length && !pressures.length) {
    emptyPlot(container, height, 'Waiting for BMP280 samples')
    return
  }
  const bands = []
  if (temperatures.length) {
    const min = Math.min(...temperatures)
    const max = Math.max(...temperatures)
    const padding = Math.max(0.4, (max - min) * 0.25)
    bands.push({ series: CLIMATE_SERIES.temperature, domain: [min - padding, max + padding], unit: '°C' })
  }
  if (pressures.length) {
    const min = Math.min(...pressures)
    const max = Math.max(...pressures)
    const padding = Math.max(0.05, (max - min) * 0.25)
    bands.push({ series: CLIMATE_SERIES.pressure, domain: [min - padding, max + padding], unit: 'hPa' })
  }
  paint(container, { data, height, bands, ariaLabel: 'Temperature in degrees Celsius and pressure in hectopascal' })
}

export const CHART_COLORS = { ...SERIES, grid: P.line, text: P.inkFaint }
