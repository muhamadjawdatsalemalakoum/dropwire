/* Shared by the main window and the tray panel: the bridge to the shell,
 * formatting, and the small drawings both of them use. */

const TAURI = window.__TAURI__;
const HAS_TAURI = !!(TAURI && TAURI.core);
const invoke = HAS_TAURI ? TAURI.core.invoke : async () => { throw new Error('Run inside the Dropwire app.'); };
const makeChannel = () => (HAS_TAURI ? new TAURI.core.Channel() : { onmessage: null });
const listen = (name, handler) => {
  if (HAS_TAURI && TAURI.event?.listen) TAURI.event.listen(name, (ev) => handler(ev.payload)).catch(() => {});
};
const emit = (name, payload) => (HAS_TAURI && TAURI.event?.emit ? TAURI.event.emit(name, payload).catch(() => {}) : Promise.resolve());

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const fromTemplate = (id) => document.getElementById(id).content.firstElementChild.cloneNode(true);

const IS_MAC = /mac/i.test(navigator.platform || '');
if (IS_MAC) document.documentElement.dataset.os = 'mac';

/* ============================== formatting =============================== */
function fmtBytes(n) {
  if (n == null || !Number.isFinite(Number(n))) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, v = Number(n);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}
const fmtRate = (n) => `${fmtBytes(Math.round(n))}/s`;
const plural = (n, one, many = one + 's') => `${Number(n).toLocaleString()} ${n === 1 ? one : many}`;

/** How long something took: "0.4 s", "12 s", "1 min 34 s", "2 h 5 min". */
function fmtDuration(s) {
  if (s < 10) return `${Math.max(s, .1).toFixed(1)} s`;
  const t = Math.round(s);
  if (t < 60) return `${t} s`;
  if (t < 3600) return `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60} s` : ''}`;
  const m = Math.round(t / 60);
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
/** Time left, rounded the way a person would say it, so it does not flicker. */
function fmtLeft(s) {
  if (!Number.isFinite(s)) return '';
  if (s < 2) return 'almost done';
  if (s < 10) return `${Math.ceil(s)} s left`;
  if (s < 55) return `${Math.ceil(s / 5) * 5} s left`;
  if (s < 90) return '1 min left';
  if (s < 3570) return `${Math.round(s / 60)} min left`;
  const m = Math.round(s / 300) * 5;
  if (m < 60 * 24) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''} left`;
  return `${Math.round(m / 60 / 24 * 10) / 10} days left`;
}
const fmtTime = (secs) => new Date(secs * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** "Today", "Yesterday", "Friday, December 18", with the year when it is another one. */
function fmtDay(secs, now = new Date()) {
  const d = new Date(secs * 1000);
  const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(d)) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
/** Shorten a long path in the middle: both the drive and the last folder stay. */
function fmtPath(path, max = 46) {
  const p = String(path || '');
  if (p.length <= max) return p;
  const sep = p.includes('\\') ? '\\' : '/';
  const parts = p.split(sep);
  const last = parts.pop() || parts.pop() || '';
  let head = '';
  for (const part of parts) {
    if ((head + part + sep).length + last.length + 2 > max) break;
    head += part + sep;
  }
  const room = max - head.length - 2;
  const tail = last.length > room && room > 8 ? '…' + last.slice(-(room - 1)) : last;
  return `${head}…${sep}${tail}`;
}
const baseName = (path) => String(path).split(/[\\/]/).filter(Boolean).pop() || '';
/** What an error from the shell says: a string, or `{kind, message}`. */
const errorText = (e) => (e && e.message) || (typeof e === 'string' ? e : '');

/* ================================ drawings =============================== */
const icon = (d, size = 17) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const DIR_GLYPH = { send: icon('M12 19V5M5 12l7-7 7 7'), recv: icon('M12 5v14M5 12l7 7 7-7') };
const OS_LABEL = { macos: 'macOS', windows: 'Windows', linux: 'Linux', android: 'Android', ios: 'iOS' };
const LAPTOP = 'M5 5h14q1 0 1 1v10H4V6q0-1 1-1zM2 19h20';
const DESKTOP = 'M4 4h16q1 0 1 1v11q0 1-1 1H4q-1 0-1-1V5q0-1 1-1zM9 21h6M12 17v4';
const PHONE = 'M8 3h8q1 0 1 1v16q0 1-1 1H8q-1 0-1-1V4q0-1 1-1zM11 18h2';
const OS_ICON = { macos: icon(LAPTOP), windows: icon(DESKTOP), linux: icon(DESKTOP), android: icon(PHONE), ios: icon(PHONE) };
/** Only platforms we know get a label: the name comes from another device. */
const knownOs = (os) => {
  const key = String(os || '').toLowerCase();
  return Object.prototype.hasOwnProperty.call(OS_LABEL, key) ? key : null;
};

/* ============================ theme and motion =========================== */
const EASE_OUT = 'cubic-bezier(.22,1,.36,1)';
const lightScheme = matchMedia('(prefers-color-scheme: light)');
const resolveTheme = (mode) => (mode === 'light' || mode === 'dark' ? mode : lightScheme.matches ? 'light' : 'dark');
// Asked each time, so turning motion off in the system takes effect at once.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const canAnimate = () => !reducedMotion.matches && typeof Element.prototype.animate === 'function';

/** The files or the picture in a paste. The shell reads those: a page only
    gets their names. Text copied from a page or a document says so, and is
    meant as text even when the same copy also carries a picture of it. */
async function pastedFiles(e) {
  const data = e.clipboardData;
  if (data?.getData('text') && [...data.types].includes('text/html')) return [];
  return await invoke('paste_files') || [];
}

// WebKit only offers Paste outside a text field to pages that ask for it.
document.addEventListener('beforepaste', (e) => e.preventDefault());
