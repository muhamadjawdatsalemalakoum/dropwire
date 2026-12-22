/* Dropwire tray panel
 *
 * Deliberately small: it shows what is running, takes a drop or a pasted code,
 * and gets out of the way. Anything that needs a decision opens the main
 * window, which owns every transfer. The page lives for the whole run of the
 * app and is only shown and hidden.
 */

/** Rows are reused: they change about four times a second while files move. */
function renderRows(list, items) {
  while (list.childElementCount > items.length) list.lastElementChild.remove();
  items.forEach((item, i) => {
    const el = list.children[i] || list.appendChild(fromTemplate('tpl-tray-row'));
    const dir = item.dir === 'recv' ? 'recv' : 'send';
    if (el.dataset.dir !== dir) { el.dataset.dir = dir; el.querySelector('.js-dir').innerHTML = DIR_GLYPH[dir]; }
    const name = el.querySelector('.js-name');
    if (name.title !== item.name) name.textContent = name.title = item.name;
    el.querySelector('.js-meta').textContent = item.meta || '';
    const state = el.querySelector('.js-state'), far = item.pct != null;
    state.textContent = far ? `${Math.floor(item.pct * 100 + 1e-6)}%` : item.state;
    state.classList.toggle('pct', far);
    const bar = el.querySelector('.js-bar');
    bar.hidden = !far;
    if (far) bar.firstElementChild.style.transform = `scaleX(${Number(item.pct).toFixed(4)})`;
  });
  list.closest('.tray-section').hidden = !items.length;
  $('.tray-win').classList.toggle('compact', !$('#tray-recent-section').hidden || !$('#tray-live-section').hidden);
}

/* ---- running now: broadcast by the main window, so both always agree ---- */
let running = 0;
listen('live-transfers', (items) => {
  const shown = (items || []).map((t) => ({ ...t, state: t.state === 'ready' ? 'Waiting' : '',
    pct: ['transferring', 'reconnecting', 'preparing'].includes(t.state) ? t.pct || 0 : null }));
  renderRows($('#tray-live'), shown);
  if (shown.length < running) refreshSoon(); // one ended and is history now
  running = shown.length;
});

/* ---- finished: read again each time the panel is opened ---- */
const ENDED = { done: 'Done', interrupted: 'Unfinished', error: 'Failed', cancelled: 'Cancelled' };
let latestRefresh = 0;
async function refresh() {
  const request = ++latestRefresh;
  let recent;
  try { recent = await invoke('list_transfers'); } catch (_) { return; }
  if (request !== latestRefresh) return;
  renderRows($('#tray-recent'), (recent || []).filter((t) => t.status !== 'active').slice(0, 4).map((t) => ({
    dir: String(t.direction).toLowerCase() === 'send' ? 'send' : 'recv',
    name: t.name || 'transfer',
    meta: fmtBytes(t.total_bytes),
    state: ENDED[t.status] || t.status || '',
  })));
}
let refreshQueued = false;
function refreshSoon() {
  if (refreshQueued) return;
  refreshQueued = true;
  setTimeout(() => { refreshQueued = false; refresh(); }, 50);
}
window.addEventListener('focus', refreshSoon);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSoon(); });

/* ---- theme ---- */
let theme = localStorage.getItem('dropwire-theme') || 'auto';
function syncTheme() { document.documentElement.dataset.theme = resolveTheme(theme); }
syncTheme();
lightScheme.addEventListener?.('change', syncTheme);
listen('ui-theme', (mode) => { theme = mode; syncTheme(); });

/* ---- handing work to the main window ---- */
async function handOver(event, payload) {
  try { await invoke('show_main'); await emit(event, payload); } catch (_) {}
}
$('#tray-open').addEventListener('click', () => invoke('show_main').catch(() => {}));
document.addEventListener('paste', async (e) => {
  const text = e.clipboardData?.getData('text') || '';
  e.preventDefault();
  const files = await pastedFiles(e).catch(() => []);
  if (files.length) handOver('tray-send', files);
  else if (text.trim()) handOver('tray-code', text);
});
if (HAS_TAURI && TAURI.webview?.getCurrentWebview) {
  TAURI.webview.getCurrentWebview().onDragDropEvent(({ payload: { type, paths } }) => {
    $('#tray-drop').classList.toggle('dragover', type === 'enter' || type === 'over');
    // Everything dropped goes under one code, which the main window shows.
    if (type === 'drop' && paths?.length) handOver('tray-send', paths);
  }).catch(() => {});
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') invoke('hide_tray_window').catch(() => {});
});

(async function init() {
  if (IS_MAC) $('#tray-paste-key').textContent = '⌘V';
  const id = await invoke('my_endpoint_id').catch(() => null);
  $('#tray-net').textContent = id ? 'Ready' : 'Not available';
  $('#tray-net').className = `pill ${id ? 'direct' : 'relayed'}`;
  refresh();
})();
