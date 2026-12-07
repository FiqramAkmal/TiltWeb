/**
 * Inline icon set (24×24, stroke-based). Kept local so the dashboard needs no
 * icon package and renders instantly without a network round trip.
 * Every glyph is authored on the same grid, 1.6px stroke, round caps.
 */

const PATHS = {
  overview: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="4.5" rx="1.5"/><rect x="13.5" y="10.5" width="7.5" height="10.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/>',
  activity: '<path d="M3 13h4l2.5-7 4 13 2.5-6h5"/>',
  cube: '<path d="M12 2.8 20 7v10l-8 4.2L4 17V7z"/><path d="M4 7l8 4.2 8-4.2"/><path d="M12 11.2v10"/>',
  alert: '<path d="M12 3.6 21.2 20H2.8z"/><path d="M12 9.5v4.4"/><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none"/>',
  bell: '<path d="M6.5 9.5a5.5 5.5 0 0 1 11 0c0 4 1.5 5.5 1.5 5.5H5s1.5-1.5 1.5-5.5z"/><path d="M10 18.5a2 2 0 0 0 4 0"/>',
  server: '<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9.5l2.5 2.5L7 14.5M12.5 15h4"/>',
  devices: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M10.5 5.5h3M11 18.5h2"/>',
  wifi: '<path d="M4.5 9.5a11 11 0 0 1 15 0"/><path d="M7.5 13a7 7 0 0 1 9 0"/><path d="M10.3 16.3a3.2 3.2 0 0 1 3.4 0"/><circle cx="12" cy="19" r=".9" fill="currentColor" stroke="none"/>',
  wifiOff: '<path d="M4 4l16 16"/><path d="M4.5 9.5a11 11 0 0 1 6-2.9"/><path d="M14.5 7.2a11 11 0 0 1 5 2.3"/><path d="M7.5 13a7 7 0 0 1 3.2-1.8"/><path d="M13.6 12.1a7 7 0 0 1 2.9.9"/>',
  compass: '<circle cx="12" cy="12" r="8.6"/><path d="M15.2 8.8l-1.9 5.2-5.2 1.9 1.9-5.2z"/>',
  cpu: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10.5 3v2.5M13.5 3v2.5M10.5 18.5V21M13.5 18.5V21M3 10.5h2.5M3 13.5h2.5M18.5 10.5H21M18.5 13.5H21"/>',
  thermometer: '<path d="M14 13.6V5.4a2.2 2.2 0 1 0-4.4 0v8.2a4 4 0 1 0 4.4 0z"/><path d="M11.8 9.5v5.5"/>',
  pressure: '<path d="M3.5 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M3.5 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>',
  database: '<ellipse cx="12" cy="6.2" rx="7.5" ry="3"/><path d="M4.5 6.2v11.6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6.2"/><path d="M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/>',
  drive: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 15.5h.01M11 15.5h6"/><path d="M8 9h8"/>',
  signal: '<path d="M4.5 18.5v-4M9.5 18.5v-8M14.5 18.5v-11M19.5 18.5v-6"/>',
  crosshair: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v5M12 15.5v5M3.5 12h5M15.5 12h5"/>',
  download: '<path d="M12 4v10.5"/><path d="M8 11l4 4 4-4"/><path d="M4.5 19.5h15"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M15.8 15.8 20 20"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  chevron: '<path d="M6 9.5l6 6 6-6"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v4.5h-4.5"/>',
  send: '<path d="M20.5 3.5 3.8 10.2l6.4 2.6 2.6 6.4z"/><path d="M20.5 3.5 10.2 12.8"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 5.5H6.5a2 2 0 0 0-2 2v9"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  shield: '<path d="M12 3 5 5.5v6c0 4.4 3 8 7 9.5 4-1.5 7-5.1 7-9.5v-6z"/><path d="M9 12l2.2 2.2L15.5 10"/>',
  shieldAlert: '<path d="M12 3 5 5.5v6c0 4.4 3 8 7 9.5 4-1.5 7-5.1 7-9.5v-6z"/><path d="M12 8.5v4"/><circle cx="12" cy="15.4" r=".9" fill="currentColor" stroke="none"/>',
  clockWarning: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.8V12l2.6 1.8"/>',
  sliders: '<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2.2"/><circle cx="9" cy="16" r="2.2"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="8.2" r=".9" fill="currentColor" stroke="none"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 3-6.5"/><path d="M3.5 4.5V9h4.5"/><path d="M12 8v4.3l2.6 1.7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8.5 4v5h7V4"/><path d="M8.5 20v-5h7v5"/>',
  maximize: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
  rotate: '<path d="M12 4.5c-4.4 0-8 3.4-8 7.5h0"/><path d="M12 4.5 8.8 8 12 11.5"/><circle cx="16" cy="16" r="4.5"/>',
  ruler: '<path d="M4 14.5 14.5 4l5.5 5.5L9.5 20z"/><path d="M9 9.5l1.8 1.8M12 6.5l1.8 1.8"/>',
  gauge: '<path d="M4 17a8.5 8.5 0 1 1 16 0"/><path d="M12 17 15.5 11"/><circle cx="12" cy="17" r="1.2" fill="currentColor" stroke="none"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  panelLeft: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
}

/**
 * Build an inline SVG string.
 * @param {keyof typeof PATHS} name
 * @param {number} size
 */
export function icon(name, size = 16) {
  const body = PATHS[name]
  if (!body) throw new Error(`Unknown icon: ${name}`)
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
}

export const ICON_NAMES = Object.keys(PATHS)
