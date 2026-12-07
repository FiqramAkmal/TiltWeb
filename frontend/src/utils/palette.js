/**
 * JS-side palette. Values are read from the CSS custom properties in
 * `styles.css` so the stylesheet stays the single source of truth; the literals
 * are only fallbacks for the case where the stylesheet has not applied yet.
 */

const root = typeof document === 'undefined' ? null : getComputedStyle(document.documentElement)
const read = (name, fallback) => (root?.getPropertyValue(name).trim() || fallback)

export const P = {
  bg: read('--bg', '#f2efe9'),
  surface: read('--surface', '#fffdfa'),
  panel: read('--panel', '#ffffff'),
  panelHi: read('--panel-hi', '#f7f2ea'),
  line: read('--line', '#e7e0d4'),
  lineStrong: read('--line-strong', '#d6cbba'),
  ink: read('--ink', '#241f19'),
  inkDim: read('--ink-dim', '#5d564a'),
  inkFaint: read('--ink-faint', '#8b8375'),
  accent: read('--accent', '#e2571a'),
  accentSoft: read('--accent-soft', '#f0a01a'),
  yellow: read('--yellow', '#d9a30a'),
  ok: read('--ok', '#15803d'),
  warn: read('--warn', '#b45309'),
  bad: read('--bad', '#b91c1c'),
  info: read('--info', '#0e7490'),
}

/** Series colours: warm orange/amber lead, teal keeps the second channel legible. */
export const SERIES = {
  tilt: P.accent,
  roll: '#c2760a',
  pitch: P.info,
  temperature: '#b4470c',
  pressure: P.info,
  threshold: P.bad,
}
