/** Chart panels: hand-rolled SVG trend charts fed by the in-memory window. */

import { buildSeries } from '../utils/series.js'
import { num, celsius, hectopascal, escapeHtml } from '../utils/format.js'
import { paintTiltChart, paintClimateChart, CHART_COLORS } from '../utils/charts.js'
import { icon } from '../utils/icons.js'

export function renderTiltChartPanel(root, records, deviceId, compact = false) {
  const data = buildSeries(records)
  const threshold = records.at(-1)?.threshold_deg ?? null
  let svg = root.querySelector('#tilt-chart svg')
  if (!svg) {
    root.innerHTML = `<section class="panel">
      <header class="panel-head"><div><h2 class="panel-title">Attitude channels</h2><p class="panel-subtitle">Tilt · roll · pitch · exactly as reported</p></div>
        <div class="toolbar-group"><a id="tilt-export" class="icon-button" aria-label="Download telemetry CSV" download>${icon('download', 14)}</a></div>
      </header>
      <div style="padding-top:11px"><div class="chart-legend">
        <span class="legend"><i class="legend-line" style="border-color:${CHART_COLORS.tilt}"></i>Tilt magnitude</span>
        <span class="legend"><i class="legend-line dashed" style="border-color:${CHART_COLORS.roll}"></i>Roll · X</span>
        <span class="legend"><i class="legend-line dashed" style="border-color:${CHART_COLORS.pitch}"></i>Pitch · Y</span>
        <span id="tilt-limit-legend"></span>
      </div><div class="chart-wrap" id="tilt-chart"></div></div>
      <div class="event-note between"><span>Signed roll and pitch share one degree scale with tilt magnitude; negative half included.</span><span id="tilt-domain"></span></div>
    </section>`
  }
  const download = root.querySelector('#tilt-export')
  download.href = deviceId ? `/api/devices/${encodeURIComponent(deviceId)}/telemetry.csv` : '#'
  download.style.visibility = deviceId ? 'visible' : 'hidden'
  root.querySelector('#tilt-limit-legend').innerHTML = threshold === null ? '' : `<span class="legend"><i class="legend-line dashed" style="border-color:${CHART_COLORS.threshold}"></i>Limit ${num(threshold, 1)}°</span>`
  root.querySelector('#tilt-domain').textContent = data.length ? `${data.length} samples in window` : 'no samples'
  paintTiltChart(root.querySelector('#tilt-chart'), data, threshold, compact)
}

export function renderClimatePanel(root, records, compact = false) {
  const data = buildSeries(records)
  const latest = records.at(-1)
  let chart = root.querySelector('#climate-chart')
  if (!chart) {
    root.innerHTML = `<section class="panel">
      <header class="panel-head"><div><h2 class="panel-title">Environment</h2><p class="panel-subtitle">BMP280 · temperature °C, pressure hPa</p></div></header>
      <div class="chart-legend"><span class="legend"><i class="legend-line" style="border-color:${CHART_COLORS.temperature}"></i>Temperature · °C</span><span class="legend"><i class="legend-line dashed" style="border-color:${CHART_COLORS.pressure}"></i>Pressure · hPa · own scale</span></div>
      <div class="chart-wrap" id="climate-chart"></div>
      <div class="event-note between"><span id="climate-latest"></span><span id="climate-state"></span></div>
    </section>`
    chart = root.querySelector('#climate-chart')
  }
  root.querySelector('#climate-latest').textContent = `Latest ${celsius(latest?.temperature_c, 2)} · ${hectopascal(latest?.pressure_pa, 2)}`
  root.querySelector('#climate-state').textContent = `bmp_ok = ${latest?.bmp_ok === undefined ? '—' : String(latest.bmp_ok)}`
  paintClimateChart(chart, data, compact)
}
