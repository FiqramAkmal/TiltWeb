import { connectRealtime } from './services/realtime.js'
import { api, csvLinks } from './services/api.js'
import {
  deviceList,
  latestTelemetry,
  pushToast,
  selectDevice,
  selectedDevice,
  selectedHistory,
  setPage,
  store,
  subscribe,
  subscribeToasts,
  toggleSidebar,
} from './state/store.js'
import { icon } from './utils/icons.js'
import { degrees, escapeHtml, num, relativeTime } from './utils/format.js'
import { renderClimatePanel, renderTiltChartPanel } from './components/charts.js'
import {
  mountCommandConsole,
  renderAlarmStats,
  renderCommandHistory,
  renderDeviceDetails,
  renderDeviceTable,
  renderSensorStatus,
  renderTelemetryFrame,
} from './components/devices.js'
import { alarmBannerMarkup, animatePage, animateToast, renderEventTable, renderHealthPanel, renderKpis } from './components/panels.js'
import { mountAttitudePanel, mountSensorPanel, mountTransportPanel, renderBubbleLevel } from './components/live.js'
import { TiltModel } from './components/tilt-model.js'

const PAGES = {
  overview: { title: 'Operations overview', subtitle: 'Live fleet condition and telemetry health' },
  live: { title: 'Live telemetry', subtitle: 'Synchronized sensor channels · bounded in-memory window' },
  tilt: { title: 'Attitude model', subtitle: 'MPU6050 axis convention · orientation from reported roll & pitch' },
  alarms: { title: 'Alarm & event log', subtitle: 'Measured / latching tilt condition reported by firmware' },
  devices: { title: 'Device registry', subtitle: 'Discovered ESP32-S3 nodes · presence from status + telemetry' },
  commands: { title: 'Command center', subtitle: 'MQTT device commands · pending until device ACK' },
}

const NAV = [
  { id: 'overview', label: 'Overview', glyph: 'overview', group: 'Workspace' },
  { id: 'live', label: 'Live telemetry', glyph: 'activity', group: 'Workspace' },
  { id: 'tilt', label: 'Attitude model', glyph: 'compass', group: 'Workspace' },
  { id: 'alarms', label: 'Alarm log', glyph: 'alert', group: 'Operations' },
  { id: 'devices', label: 'Devices', glyph: 'devices', group: 'Operations' },
  { id: 'commands', label: 'Commands', glyph: 'terminal', group: 'Operations' },
]

let scheduled = false
let mounted = null
let resizeTimer = null
let signature = ''
let sidebarBuildKey = ''

function scheduleRender() {
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    render()
  })
}

function render() {
  renderSidebar()
  renderTopbar()
  renderBanners()
  renderPage()
}

function renderSidebar() {
  const sidebar = document.getElementById('sidebar')
  const devices = deviceList()
  const key = String(devices.length)
  if (key !== sidebarBuildKey) {
    const nav = sidebar.querySelector('nav')
    const activeBefore = document.activeElement?.dataset?.page
    const scrollTop = nav?.scrollTop ?? 0
    sidebar.innerHTML = `<div class="brand"><img class="brand-logo" src="/logo.png" alt="SISTER6" width="42" height="42"><div style="min-width:0"><div class="brand-name">SISTER<span>6</span></div><div class="brand-caption">Tilt monitoring</div></div><button class="icon-button" id="sidebar-close" aria-label="Close navigation" title="Hide navigation">${icon('close', 14)}</button></div>
      <div class="fleet-box"><div class="fleet-head"><span>Fleet status</span><span class="mono" id="fleet-total">${String(devices.length).padStart(2, '0')} nodes</span></div><div class="fleet-total"><span class="dot" id="fleet-dot"></span><span class="fleet-count" id="fleet-online"></span><span class="small muted">online</span><span class="small muted" style="margin-left:auto">/ <span id="fleet-discovered"></span> discovered</span></div><div id="fleet-alarm" class="fleet-alarm-slot"><span class="chip bad" id="fleet-alarm-chip" hidden></span></div></div>
      <nav class="nav" aria-label="Primary navigation">${['Workspace', 'Operations'].map(group => `<section style="margin-bottom:20px"><p class="nav-section">${group}</p>${NAV.filter(item => item.group === group).map(item => `<button class="nav-item" data-page="${item.id}" aria-current="false"><span class="nav-icon">${icon(item.glyph, 16)}</span><span>${item.label}</span>${item.id === 'alarms' ? '<span class="nav-count" id="nav-alarm-count" hidden></span>' : ''}</button>`).join('')}</section>`).join('')}</nav>
      <div class="sidebar-foot"><div class="sidebar-foot-row"><span>FIRMWARE</span><span>SISTER6 · ESP32-S3</span></div><div class="sidebar-foot-row"><span>BACKEND</span><span>FLASK · SOCKET.IO</span></div><div class="sidebar-foot-row" style="margin-top:12px"><span>v1.0.0 · RAM ONLY</span><span class="green">● ● ●</span></div></div>`
    sidebar.querySelector('#sidebar-close')?.addEventListener('click', () => toggleSidebar(false))
    sidebar.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => { setPage(button.dataset.page); if (innerWidth <= 920) toggleSidebar(false) }))
    const newNav = sidebar.querySelector('nav')
    if (newNav) newNav.scrollTop = scrollTop
    if (activeBefore) sidebar.querySelector(`[data-page="${activeBefore}"]`)?.focus()
    sidebarBuildKey = key
  }
  sidebar.querySelectorAll('[data-page]').forEach(button => {
    const active = button.dataset.page === store.page
    button.classList.toggle('active', active)
    button.setAttribute('aria-current', active ? 'page' : 'false')
  })
  const online = devices.filter(device => device.online).length
  const alarms = devices.filter(device => device.alarm_active).length
  sidebar.querySelector('#fleet-total').textContent = `${String(devices.length).padStart(2, '0')} nodes`
  sidebar.querySelector('#fleet-online').textContent = String(online).padStart(2, '0')
  sidebar.querySelector('#fleet-discovered').textContent = devices.length
  sidebar.querySelector('#fleet-dot').className = `dot ${online ? 'ok' : ''}`
  const alarmChip = sidebar.querySelector('#fleet-alarm-chip')
  alarmChip.hidden = alarms === 0
  alarmChip.style.cssText = alarms ? 'width:100%;justify-content:flex-start' : ''
  const alarmCount = sidebar.querySelector('#nav-alarm-count')
  alarmCount.hidden = alarms === 0
  alarmCount.textContent = alarms ? String(alarms) : ''
}

function renderTopbar() {
  const page = PAGES[store.page] ?? PAGES.overview
  const device = selectedDevice()
  const topbar = document.getElementById('topbar')
  const title = topbar.querySelector('.page-title')
  const subtitle = topbar.querySelector('.page-subtitle')
  if (!title) {
    topbar.innerHTML = `<div class="toolbar-group" style="min-width:0"><button class="icon-button menu-toggle" id="menu-open" aria-label="Toggle navigation" aria-expanded="true" title="Show or hide navigation">${icon('panelLeft', 15)}</button><img class="topbar-logo" src="/logo.png" alt="SISTER6" width="30" height="30"><div style="min-width:0"><div class="crumb">UNIVERSITAS PADJADJARAN　/　SISTER6</div><h1 class="page-title"></h1><p class="page-subtitle"></p></div></div><div class="top-status"><span class="status-pill" data-mqtt></span><span class="status-pill" data-live></span><span class="status-pill"><span class="status-text">Target</span><span class="mono" data-target style="max-width:140px;overflow:hidden;text-overflow:ellipsis"></span></span></div>`
    topbar.querySelector('#menu-open')?.addEventListener('click', (event) => { toggleSidebar(); syncMenuButton(event.currentTarget) })
  }
  topbar.querySelector('.page-title').textContent = page.title
  topbar.querySelector('.page-subtitle').textContent = page.subtitle
  topbar.querySelector('[data-target]').textContent = device?.device_id ?? '—'
  const mqtt = topbar.querySelector('[data-mqtt]')
  mqtt.title = store.mqtt?.last_error ?? store.mqtt?.state ?? 'MQTT status unknown'
  mqtt.innerHTML = `<span class="dot ${store.mqtt?.connected ? 'ok pulse' : ''}"></span><span class="status-text">MQTT</span>${store.mqtt?.connected ? 'online' : 'offline'}`
  const live = topbar.querySelector('[data-live]')
  live.title = store.socketConnected ? 'Flask Socket.IO live' : 'Realtime channel reconnecting'
  live.innerHTML = `<span class="dot ${store.socketConnected ? 'cyan pulse' : ''}"></span><span class="status-text">LIVE</span>${store.socketConnected ? 'stream' : 'retry'}`
  syncMenuButton()
}

function syncMenuButton(button = document.getElementById('menu-open')) {
  if (!button) return
  const narrow = window.innerWidth <= 920
  const visible = narrow
    ? document.getElementById('sidebar')?.classList.contains('open')
    : !document.body.classList.contains('sidebar-collapsed')
  button.setAttribute('aria-expanded', String(Boolean(visible)))
}

function renderBanners() {
  const devices = deviceList()
  const newest = devices.filter(device => device.latest).sort((a,b) => b.latest.received_at-a.latest.received_at)[0]
  const staleSeconds = newest ? Math.max(0, Date.now()/1000-newest.latest.received_at) : null
  let content = ''
  if (!store.socketConnected && devices.length) content = `<div class="event-note amber" style="padding:9px 28px;border-bottom:1px solid rgba(251,191,36,.2)">${icon('alert',12)} Realtime channel reconnecting — displayed values may be stale.</div>`
  else if (staleSeconds !== null && staleSeconds > 10 && devices.length) content = `<div class="event-note amber" style="padding:9px 28px;border-bottom:1px solid rgba(251,191,36,.2)">${icon('alert',12)} No new telemetry for ${relativeTime(newest.latest.received_at)} — check the broker and node power.</div>`
  if (!store.mqtt?.connected && store.socketConnected) content += `<div class="event-note" style="padding:9px 28px;border-bottom:1px solid var(--line)">${icon('wifiOff',12)} MQTT broker ${escapeHtml(store.mqtt?.broker??'unset')}:${escapeHtml(String(store.mqtt?.port??'—'))} ${escapeHtml(store.mqtt?.state??'unknown')}${store.mqtt?.last_error?` — ${escapeHtml(store.mqtt.last_error)}`:''} · REST endpoints remain available.</div>`
  document.getElementById('banners').innerHTML = content
}

function renderPage() {
  const newSignature = `${store.page}|${store.selectedDeviceId ?? '-'}`
  if (!mounted || signature !== newSignature) {
    mounted?.destroy?.()
    const root = document.getElementById('view')
    root.innerHTML = ''
    root.className = 'content page'
    mounted = PAGE_MOUNTERS[store.page](root)
    normalizeResponsiveSplits(root)
    signature = newSignature
    animatePage(root)
  }
  mounted.update()
}

function toolBar() {
  const devices = deviceList(), device = selectedDevice()
  return `<div class="toolbar"><div class="toolbar-group"><span class="label">Target node</span><select id="device-picker" class="field" style="width:auto;min-width:225px" aria-label="Select active device">${devices.length?devices.map(entry=>`<option value="${escapeHtml(entry.device_id)}" ${entry.device_id===store.selectedDeviceId?'selected':''}>${entry.online?'●':'○'} ${escapeHtml(entry.device_id)} · ${entry.online?'online':'offline'}</option>`).join(''):'<option value="">No devices discovered</option>'}</select>${device?`<span class="dot ${device.online?'ok pulse':''}"></span><span class="small muted">${relativeTime(device.last_seen)}</span>`:'<span class="small muted">Start the MQTT simulator to discover nodes</span>'}</div><div class="toolbar-group"><span class="small muted"><span class="dot ${store.mqtt?.connected?'ok pulse':''}" style="display:inline-block;vertical-align:middle"></span> MQTT ${store.mqtt?.connected?'connected':'reconnecting'}</span><span class="small muted"><span class="dot ${store.socketConnected?'cyan pulse':''}" style="display:inline-block;vertical-align:middle"></span> Socket ${store.latencyMs===null?'—':`${store.latencyMs} ms`}</span></div></div>`
}

function bindToolbar(root) { root.querySelector('#device-picker')?.addEventListener('change',event=>selectDevice(event.target.value)) }
function normalizeResponsiveSplits(root) {
  for (const grid of root.querySelectorAll('.grid[style*="grid-template-columns"]')) {
    grid.style.removeProperty('grid-template-columns')
    grid.classList.add('split')
    const first = grid.firstElementChild
    if (first?.querySelector('#threshold-control')) grid.classList.add('reverse')
    if (first?.querySelector('#readout') || first?.querySelector('#model-panel')) grid.classList.add('instrument')
  }
}
/** The banner depends on a few fields only; repainting it per frame made the column jump. */
function paintBanner(node, device) {
  const signature = [device?.device_id ?? '-', device?.alarm_active ? 1 : 0, device?.alarm_since ?? '-', Math.round((device?.latest?.tilt_deg ?? -1) * 10), Math.round((device?.latest?.threshold_deg ?? device?.config?.threshold_deg ?? -1) * 10)].join('|')
  if (node.dataset.paintKey === signature) return
  node.dataset.paintKey = signature
  node.innerHTML = alarmBannerMarkup(device)
}

function mountOverview(root) {
  root.innerHTML=`<div class="stack"><div id="alarm-banner"></div><div class="grid grid-6" id="kpis"></div><div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(300px,1fr)"><div class="stack"><div id="attitude-chart"></div><div id="device-table"></div></div><div class="stack"><div id="health-panel"></div><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Event stream</h2><p class="panel-subtitle">Newest 24 buffered events · newest first</p></div><span class="label" id="events-count"></span></header><div class="panel-body flush" id="event-table"></div></section></div></div></div>`
  const counts=root.querySelector('#events-count'),kpis=root.querySelector('#kpis'),chart=root.querySelector('#attitude-chart'),table=root.querySelector('#device-table'),health=root.querySelector('#health-panel'),events=root.querySelector('#event-table')
  const bannerNode=root.querySelector('#alarm-banner')
  return {update(){const device=selectedDevice();paintBanner(bannerNode,device);counts.textContent=`${store.events.length} buffered`;renderKpis(kpis);renderTiltChartPanel(chart,selectedHistory(),store.selectedDeviceId);renderDeviceTable(table);renderHealthPanel(health);renderEventTable(events,store.events,{limit:24})}}
}

function mountLive(root) {
  if(!selectedDevice()){root.innerHTML=`<section class="panel"><div class="empty">${icon('wifiOff',22)}<strong>No live target</strong><p>Power the ESP32-S3 or start <span class="mono">backend/simulator.py</span> to discover a node.</p></div></section>`;return {update(){}}}
  root.innerHTML=`<div class="stack">${toolBar()}<div class="grid grid-2"><div id="readout"></div><div id="sensor-status"></div></div><div class="grid grid-2"><div id="attitude-chart"></div><div id="climate-chart-panel"></div></div><div class="grid grid-2"><div id="transport"></div><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Telemetry frame</h2><p class="panel-subtitle">Normalised payload · missing or invalid fields omitted</p></div></header><div class="panel-body flush" id="telemetry-frame"></div></section></div></div>`
  bindToolbar(root)
  const readout=root.querySelector('#readout'),sensor=root.querySelector('#sensor-status'),tilt=root.querySelector('#attitude-chart'),climate=root.querySelector('#climate-chart-panel'),transport=root.querySelector('#transport'),frame=root.querySelector('#telemetry-frame')
  const attitudePanel=mountAttitudePanel(readout),sensorPanel=mountSensorPanel(sensor),transportPanel=mountTransportPanel(transport)
  return {update(){const device=selectedDevice();if(!device)return;const telemetry=device.latest??latestTelemetry(),history=selectedHistory();attitudePanel.update(telemetry,device);sensorPanel.update(telemetry,device);renderTiltChartPanel(tilt,history,device.device_id);renderClimatePanel(climate,history);transportPanel.update(device,store.mqtt,store.latencyMs,store.socketConnected);renderTelemetryFrame(frame)}}
}

function mountTilt(root) {
  root.innerHTML=`<div class="stack">${toolBar()}<div class="grid" style="grid-template-columns:minmax(0,1.8fr) minmax(285px,1fr)"><div id="model-panel"></div><div class="stack"><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Coordinate convention</h2><p class="panel-subtitle">Declared mount — not inferred from payload</p></div></header><div class="status-list"><div class="status-row"><span class="red mono">+X</span><span class="status-name">platform nose · forward</span></div><div class="status-row"><span class="green mono">+Y</span><span class="status-name">platform left · right-handed</span></div><div class="status-row"><span class="cyan mono">+Z</span><span class="status-name">up · sensor normal</span></div><div class="status-row"><span class="label">Rotation order</span><span class="mono small">roll ‖ X → pitch ‖ Y</span></div><div class="status-row"><span class="label">Tilt formula</span><span class="mono small">acos(cos r · cos p)</span></div><div class="status-row"><span class="label">Raw IMU axes</span><span class="small amber">not published</span></div></div><div class="event-note">Telemetry carries roll, pitch and tilt only. Verify physical board axes before treating this as calibrated. Mapping: <span class="mono">src/utils/orientation.js</span>.</div></section><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Live derivation</h2><p class="panel-subtitle">Reported values vs composed model</p></div></header><div class="health-grid" id="derivation"></div></section><section class="panel"><div class="event-note">The model composes sensor X roll and sensor Y pitch against one explicit sensor-to-world basis, then slerps toward each sample.</div></section></div></div></div>`
  bindToolbar(root);const panel=root.querySelector('#model-panel'),derivation=root.querySelector('#derivation'),state={model:null,hasScene:false}
  function updateScene(t){if(!panel.querySelector('#model-tilt')){state.hasScene=false;return}state.model?.setAttitude({roll:t.roll_deg,pitch:t.pitch_deg,alarm:t.alarm});panel.querySelector('#model-tilt').textContent=degrees(t.tilt_deg,2);panel.querySelector('#model-rp').textContent=`R ${num(t.roll_deg,2)}° · P ${num(t.pitch_deg,2)}°`;panel.querySelector('#model-tilt-box').classList.toggle('alarm-pulse',t.alarm===true);panel.querySelector('#model-tilt').classList.toggle('red',t.alarm===true);const chip=panel.querySelector('#model-state');if(chip){chip.className=`chip ${t.alarm?'bad':'ok'}`;chip.textContent=t.alarm?'over threshold':'within limits'}renderBubbleLevel(panel.querySelector('#bubble'),t)}
  function scene(t){panel.innerHTML=`<section class="panel"><header class="panel-head"><div><h2 class="panel-title">3D attitude model</h2><p class="panel-subtitle">Live platform orientation · drag to orbit, scroll to zoom</p></div></header><div id="tilt-canvas"><div class="model-overlay"><div class="model-box"><div class="label">Sensor frame</div><div class="mono small" style="line-height:1.65;margin-top:4px"><span class="red">+X</span> nose<br><span class="green">+Y</span> left<br><span class="cyan">+Z</span> normal</div></div><div class="model-box"><div class="label">Transform</div><div class="mono small" style="margin-top:4px">roll ‖ X → pitch ‖ Y</div></div></div><div class="model-overlay right"><div class="model-box" id="model-tilt-box"><div class="label">Resultant tilt</div><div class="model-value" id="model-tilt"></div><div class="small muted" id="model-rp"></div></div><div id="bubble"></div></div><div class="model-controls"><button data-camera="iso" class="active">iso</button><button data-camera="top">top</button><button data-camera="front">front</button><button id="toggle-axes" class="active">AXIS</button><button id="toggle-level" class="active">LEVEL</button><button id="toggle-orbit" class="active">ORBIT</button></div></div><div class="model-footer"><span>Local +X nose · +Y left · +Z sensor normal</span><span class="chip" id="model-state"></span></div></section>`;state.model=new TiltModel(panel.querySelector('#tilt-canvas'));state.hasScene=true;panel.querySelectorAll('[data-camera]').forEach(button=>button.addEventListener('click',()=>{panel.querySelectorAll('[data-camera]').forEach(item=>item.classList.toggle('active',item===button));state.model?.setPreset(button.dataset.camera)}));for(const [id,method] of [['toggle-axes','setShowAxes'],['toggle-level','setShowLevel'],['toggle-orbit','setAutoRotate']])panel.querySelector(`#${id}`).addEventListener('click',event=>{event.currentTarget.classList.toggle('active');state.model?.[method](event.currentTarget.classList.contains('active'))});updateScene(t)}
  return {update(){const device=selectedDevice(),t=device?.latest??latestTelemetry(),hasAngles=Boolean(t&&t.roll_deg!=null&&t.pitch_deg!=null);if(hasAngles&&!state.hasScene)scene(t);else if(!hasAngles&&state.hasScene){state.model?.destroy();state.model=null;placeholder()}else if(hasAngles)updateScene(t);derivation.innerHTML=[['roll_deg',degrees(t?.roll_deg,2),'amber'],['pitch_deg',degrees(t?.pitch_deg,2),'violet'],['tilt_deg',degrees(t?.tilt_deg,2),''],['threshold_deg',degrees(t?.threshold_deg??device?.config.threshold_deg,1),''],['alarm',t?.alarm===undefined?'—':String(t.alarm),t?.alarm?'red':'green'],['tilt_valid',t?.tilt_valid===undefined?'—':String(t.tilt_valid),t?.tilt_valid===false?'amber':'']].map(([key,value,tone])=>`<div class="health-cell"><div class="label mono">${key}</div><div class="health-value ${tone}">${escapeHtml(value)}</div></div>`).join('')},destroy(){state.model?.destroy();state.model=null}}
}

function mountAlarms(root) {
  root.innerHTML=`<div class="stack"><div class="toolbar">${toolBar()}<a class="button" id="alarm-csv" href="#" download>${icon('download',13)} Export alarms</a></div><div id="alarm-banner"></div><div class="grid" style="grid-template-columns:minmax(275px,.85fr) minmax(0,2fr)"><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Threshold & arming</h2><p class="panel-subtitle">Configuration pushed over MQTT</p></div></header><div class="panel-body" id="threshold-control"></div></section><div class="stack"><section class="panel"><div class="health-grid" id="alarm-stats"></div></section><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Active alarm matrix</h2></div></header><div class="status-list" id="alarm-matrix"></div></section></div></div><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Alarm & event history</h2><p class="panel-subtitle">Bounded ring buffer · newest first</p></div><a class="button" id="alarm-csv-inline" href="#" download>${icon('download',12)} CSV</a></header><div class="panel-body flush" id="event-table"></div></section><section class="panel"><div class="event-note"><strong>Alarm semantics.</strong> The firmware <span class="mono">alarm</span> field is measured/latching tilt, not physical buzzer state.</div></section></div>`
  bindToolbar(root);const banner=root.querySelector('#alarm-banner'),threshold=root.querySelector('#threshold-control'),stats=root.querySelector('#alarm-stats'),matrix=root.querySelector('#alarm-matrix'),events=root.querySelector('#event-table'),links=[root.querySelector('#alarm-csv'),root.querySelector('#alarm-csv-inline')]
  return {update(){const device=selectedDevice(),active=deviceList().filter(entry=>entry.alarm_active);for(const link of links)link.href=csvLinks.alarms(device?.device_id);banner.innerHTML=alarmBannerMarkup(device);renderThresholdControl(threshold,device);renderAlarmStats(stats,store.events);matrix.innerHTML=active.length?active.map(entry=>`<div class="status-row"><span class="dot bad pulse"></span><span class="status-name mono">${escapeHtml(entry.device_id)}</span><span class="status-value red">tilt ${degrees(entry.latest?.tilt_deg,2)}</span><span class="status-value muted">limit ${degrees(entry.latest?.threshold_deg??entry.config.threshold_deg,1)}</span></div>`).join(''):'<div class="status-row"><span class="dot ok"></span><span class="status-name">No active tilt alarms</span><span class="small muted">latest frames report alarm = false</span></div>';renderEventTable(events,store.events,{deviceId:device?.device_id??null,limit:60})}}
}

function renderThresholdControl(root,device){
  const enabled=Boolean(device?.online&&store.mqtt?.connected),key=`${device?.device_id??'-'}|${enabled}`
  if(root.dataset.key!==key){root.dataset.key=key;const current=device?.config.threshold_deg??null;root.innerHTML=`<div class="between"><div><div class="label">Reported limit</div><div class="mono" id="threshold-reported" style="font-size:20px;margin-top:4px"></div></div><div style="text-align:right"><div class="label">Latest ACK</div><div class="mono small dim" id="threshold-ack" style="margin-top:5px"></div></div></div><label style="display:block;margin-top:16px"><span class="label">New threshold · 1° to 180°</span><div class="toolbar-group" style="margin-top:6px"><input id="threshold-value" class="field" type="number" min="1" max="180" step="0.5" value="${current??30}" ${enabled?'':'disabled'} aria-label="New alarm threshold in degrees"><button id="threshold-send" class="button primary" ${enabled?'':'disabled'}>${icon('save',13)}Apply</button></div></label><p class="small muted" id="threshold-note" style="line-height:1.6;margin-top:10px"></p>${device&&!device.online?'<p class="small amber">Device offline — command disabled.</p>':''}${!store.mqtt?.connected?'<p class="small amber">MQTT disconnected — command disabled.</p>':''}`;root.querySelector('#threshold-send')?.addEventListener('click',sendThreshold)}
  async function sendThreshold(){const input=root.querySelector('#threshold-value'),value=Number(input.value);if(!Number.isFinite(value)||value<1||value>180){pushToast({kind:'warn',title:'Invalid threshold',detail:'Enter a value from 1° to 180°.'});return}const target=selectedDevice();if(!target)return;const button=root.querySelector('#threshold-send');button.disabled=true;try{const response=await api.sendCommand(target.device_id,'threshold',value);pushToast({kind:'info',title:'Threshold command sent',detail:`${response.command.id} · waiting for ACK`})}catch(error){pushToast({kind:'error',title:'Command rejected',detail:error.message})}finally{button.disabled=false}}
  const pending=store.commands.find(c=>c.device_id===device?.device_id&&c.cmd==='threshold'&&c.state==='pending'),lastAck=store.commands.find(c=>c.device_id===device?.device_id&&c.cmd==='threshold'&&c.state!=='pending')
  root.querySelector('#threshold-reported').textContent=degrees(device?.config.threshold_deg??null,1);root.querySelector('#threshold-ack').textContent=lastAck?.detail??lastAck?.state??'none';root.querySelector('#threshold-note').innerHTML=pending?`<span class="cyan">Pending ACK</span> · ${escapeHtml(pending.id)}`:'The dashboard only confirms after a matching device ACK.'
}

function mountDevices(root){root.innerHTML=`<div class="stack">${toolBar()}<div class="grid grid-4" id="device-kpis"></div><div id="device-table"></div><div class="grid grid-2"><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Selected node</h2><p class="panel-subtitle" id="device-title">no target</p></div></header><div class="health-grid" id="device-detail"></div></section><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Sensor health</h2></div></header><div id="sensor-status"></div></section></div></div>`;bindToolbar(root);const kpis=root.querySelector('#device-kpis'),table=root.querySelector('#device-table'),detail=root.querySelector('#device-detail'),sensors=root.querySelector('#sensor-status'),title=root.querySelector('#device-title');return{update(){const devices=deviceList(),online=devices.filter(entry=>entry.online).length,alarms=devices.filter(entry=>entry.alarm_active).length,device=selectedDevice();kpis.innerHTML=[['Registered',devices.length,'database','temporary registry'],['Online',online,'wifi','fresh status or telemetry'],['Alarming',alarms,'alert','latching measured condition'],['Offline',devices.length-online,'devices','Last Will or timeout']].map(([label,value,glyph,hint])=>`<div class="panel kpi"><div class="kpi-label"><span>${label}</span><span class="cyan">${icon(glyph,14)}</span></div><div class="kpi-value">${value}</div><div class="kpi-foot">${hint}</div></div>`).join('');title.textContent=device?.device_id??'no target';renderDeviceTable(table,{full:true});renderDeviceDetails(detail);renderSensorStatus(sensors)}}}

function mountCommands(root){
  root.innerHTML=`<div class="stack"><div class="toolbar">${toolBar()}<span class="chip" id="pending-chip"></span><span class="chip" id="failed-chip"></span></div><div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(285px,1fr)"><div id="command-console"></div><section class="panel"><header class="panel-head"><div><h2 class="panel-title">MQTT contract</h2><p class="panel-subtitle">Topics and payload templates</p></div></header><div class="status-list" id="topic-list"></div><div class="panel-body" id="template-list"></div></section></div><div class="grid grid-3" id="command-stats"></div><section class="panel"><header class="panel-head"><div><h2 class="panel-title">Command history</h2><p class="panel-subtitle">Bounded to newest 200 records</p></div></header><div class="panel-body flush" id="command-history"></div></section></div>`
  bindToolbar(root)
  const consolePanel=mountCommandConsole(root.querySelector('#command-console')),topics=root.querySelector('#topic-list'),templates=root.querySelector('#template-list'),stats=root.querySelector('#command-stats'),history=root.querySelector('#command-history'),pendingChip=root.querySelector('#pending-chip'),failedChip=root.querySelector('#failed-chip')
  templates.innerHTML=[['Zero calibration','{"cmd":"zero"}'],['Set threshold','{"cmd":"threshold","value":30}'],['Set interval','{"cmd":"interval","value":1000}'],['Request status','{"cmd":"status"}']].map(([label,json])=>`<button class="command-json" data-copy="${escapeHtml(json)}" style="width:100%;text-align:left;cursor:pointer;margin:4px 0"><span class="muted">${label}</span><br>${escapeHtml(json)}</button>`).join('')
  templates.querySelectorAll('[data-copy]').forEach(button=>button.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(button.dataset.copy);pushToast({kind:'ok',title:'Copied MQTT payload'})}catch{pushToast({kind:'warn',title:'Clipboard unavailable',detail:button.dataset.copy})}}))
  return{update(){const device=selectedDevice(),pending=store.commands.filter(c=>c.state==='pending'),failed=store.commands.filter(c=>['timeout','failed','rejected'].includes(c.state)),target=device?.device_id??'{device}';pendingChip.className=`chip ${pending.length?'cyan':''}`;pendingChip.textContent=`${pending.length} pending ACK`;failedChip.className=`chip ${failed.length?'warn':'ok'}`;failedChip.textContent=`${failed.length} failed`;topics.innerHTML=[['Command topic',`sister6/${target}/cmd`],['ACK topic',`sister6/${target}/ack`],['Telemetry',`sister6/${target}/telemetry`],['QoS','1 · at least once'],['Pending timeout','12 s without ACK']].map(([label,value])=>`<div class="status-row"><span class="label">${label}</span><span class="mono small dim" style="text-align:right;overflow-wrap:anywhere">${escapeHtml(value)}</span></div>`).join('');stats.innerHTML=[['Issued',store.commands.length],['Acknowledged',store.commands.filter(c=>c.state==='acked').length],['Last command',store.commands[0]?new Date(store.commands[0].issued_at*1000).toLocaleTimeString('en-GB',{hour12:false}):'—']].map(([label,value])=>`<div class="panel kpi"><div class="kpi-label"><span>${label}</span></div><div class="kpi-value" style="font-size:16px">${escapeHtml(String(value))}</div></div>`).join('');consolePanel.update();renderCommandHistory(history,store.commands,device?.device_id??null)}}
}

const PAGE_MOUNTERS={overview:mountOverview,live:mountLive,tilt:mountTilt,alarms:mountAlarms,devices:mountDevices,commands:mountCommands}

function renderToast(toast){const element=document.createElement('div'),tone={ok:'green',info:'cyan',warn:'amber',error:'red'}[toast.kind]??'dim',glyph=toast.kind==='error'?'alert':toast.kind==='ok'?'shield':'info';element.className='toast';element.innerHTML=`<span class="${tone}">${icon(glyph,14)}</span><div style="min-width:0;flex:1"><div class="toast-title">${escapeHtml(toast.title)}</div>${toast.detail?`<div class="toast-detail">${escapeHtml(toast.detail)}</div>`:''}</div><button type="button" class="icon-button" aria-label="Dismiss notification">${icon('close',12)}</button>`;document.getElementById('toasts').appendChild(element);animateToast(element,'in');const dismiss=()=>animateToast(element,'out').then(()=>element.remove());element.querySelector('button').addEventListener('click',dismiss);window.setTimeout(dismiss,5500)}

function bootstrap(){document.getElementById('sidebar-overlay').addEventListener('click',()=>toggleSidebar(false));document.addEventListener('keydown',event=>{if(event.key==='Escape')toggleSidebar(false);if(event.altKey&&event.key.toLowerCase()==='o')setPage('overview');if(event.altKey&&event.key.toLowerCase()==='l')setPage('live');if(event.altKey&&event.key.toLowerCase()==='t')setPage('tilt')});document.getElementById('view').addEventListener('click',event=>{const row=event.target.closest('[data-device-row]');if(row)selectDevice(row.dataset.deviceRow)});window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(scheduleRender,150)});window.addEventListener('beforeunload',()=>mounted?.destroy?.());subscribe(scheduleRender);subscribeToasts(renderToast);connectRealtime();render();api.health().then(health=>{if(health.mqtt)store.mqtt={...store.mqtt,...health.mqtt};if(!store.stats)store.stats={telemetry_maxlen:health.storage?.telemetry_per_device,event_maxlen:health.storage?.events,command_maxlen:health.storage?.commands,counters:health.counters,server_time:health.server_time,uptime_s:health.uptime_s};scheduleRender()}).catch(error=>pushToast({kind:'warn',title:'Flask API unavailable',detail:error.message}))}

bootstrap()
