/* Dropwire desktop app
 *
 * Talks to the shell only through the commands registered in
 * src-tauri/src/lib.rs and the Progress / OfferUpdate events the engine
 * streams back. Errors from the receive commands are {kind, message}; the
 * message is written to be shown as it is.
 *
 * Order of this file: window, dialogs, messages, what is moving now, one
 * transfer, sending, receiving, preview, activity, text, paste and drop,
 * nearby, setup, start.
 */

const PRODUCT_PAGE = 'https://akoum.me/products/dropwire';
const PAGE_SIZE = 100;

/* ========================= frameless window chrome ======================== */
const appWindow = (HAS_TAURI && TAURI.window?.getCurrentWindow) ? TAURI.window.getCurrentWindow() : null;
if (IS_MAC) $('.tb-controls').prepend($('#win-close'));
if (appWindow) {
  // These need the window permissions in capabilities/main-window.json. Log a
  // refusal instead of swallowing it, so a missing permission is visible.
  const chrome = (p) => p.catch((e) => console.warn('window control refused:', e));
  $('#win-min').addEventListener('click', () => chrome(appWindow.minimize()));
  $('#win-max').addEventListener('click', () => chrome(appWindow.toggleMaximize()));
  $('#win-close').addEventListener('click', () => chrome(appWindow.close()));
  // Dragging the bar and double-clicking it to maximize come from Tauri's own
  // data-tauri-drag-region handling. A dblclick listener here would toggle twice.
}

/* ============================== navigation =============================== */
let curPanel = 'send';
const setupOpen = () => !$('#onboarding').classList.contains('hidden');
/** The header sits on the blue field of Send and of setup, and on paper elsewhere. */
function syncHeader() {
  const setup = setupOpen();
  const onBlue = setup ? !$('#onboard-1').hidden
    : curPanel === 'send' && !$('#panel-send').classList.contains('panel-send-live');
  $('.titlebar').classList.toggle('on-blue', onBlue);
  $('.nav').hidden = $('.utilities').hidden = setup;
}
function showPanel(name) {
  if (name === curPanel) return;
  curPanel = name;
  syncHeader();
  $('#page-title').textContent = name[0].toUpperCase() + name.slice(1);
  $$('.seg-btn[data-panel]').forEach((b) => {
    const on = b.dataset.panel === name;
    b.tabIndex = on ? 0 : -1;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $$('.panel').forEach((p) => {
    const on = p.id === 'panel-' + name;
    p.classList.toggle('is-active', on);
    p.hidden = !on;
  });
  if (name === 'activity') { renderActivityLive(); loadHistory(); } else releaseHistory();
}
$$('.seg-btn[data-panel]').forEach((b) => b.addEventListener('click', () => showPanel(b.dataset.panel)));
$$('[data-goto]').forEach((b) => b.addEventListener('click', () => {
  showPanel(b.dataset.goto);
  if (b.dataset.goto === 'receive') $('#recv-code-input').focus();
}));

/** Arrow keys move within a row of tabs or choices; only the current one is a stop. */
function rove(row, selector) {
  row.addEventListener('keydown', (e) => {
    const items = [...row.querySelectorAll(selector)];
    const i = items.indexOf(e.target);
    const next = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
    if (i < 0 || next == null) return;
    e.preventDefault();
    const to = items[(next + items.length) % items.length];
    to.click();
    to.focus();
  });
}
rove($('.nav'), '[role=tab]');
rove($('#theme-toggle'), '[role=radio]');
rove($('#act-filter'), '[role=radio]');

/* ================================ theme ================================== */
let themeMode = 'auto';
lightScheme.addEventListener?.('change', () => { if (themeMode === 'auto') applyTheme('auto'); });
function applyTheme(mode) {
  themeMode = mode;
  document.documentElement.dataset.theme = resolveTheme(mode);
  emit('ui-theme', mode);
  $$('#theme-toggle .seg-btn').forEach((b) => {
    const on = b.dataset.themeSet === mode;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
}
applyTheme(localStorage.getItem('dropwire-theme') || 'auto');
$('#quick-theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  $(`[data-theme-set="${next}"]`).click();
});
$$('#theme-toggle .seg-btn').forEach((b) => b.addEventListener('click', async () => {
  const m = b.dataset.themeSet;
  if (HAS_TAURI && !await setPref('theme', m)) return;
  localStorage.setItem('dropwire-theme', m);
  applyTheme(m);
}));

/* ================================ dialogs =================================
   One stack for every overlay: it keeps the focus inside, gives it back on
   the way out, and leaves the window buttons and the drag bar usable.
   ------------------------------------------------------------------------ */
const sheets = [];
const anyModalOpen = () => sheets.length > 0 || setupOpen();
const topSheet = () => sheets[sheets.length - 1] || null;
function openSheet(el, { focus, dismiss }) {
  if (sheets.some((s) => s.el === el)) return;
  ident.end(true);
  sheets.push({ el, dismiss, back: document.activeElement });
  el.classList.remove('hidden');
  syncSheets();
  focus?.focus();
}
function closeSheet(el) {
  const i = sheets.findIndex((s) => s.el === el);
  if (i < 0) return;
  const [{ back }] = sheets.splice(i, 1);
  el.classList.add('hidden');
  syncSheets();
  const to = back?.isConnected && back !== document.body && back.getClientRects().length ? back : $(`#tab-${curPanel}`);
  to.focus();
  showNextOffer();
}
function syncSheets() {
  const open = sheets.length > 0;
  document.body.classList.toggle('modal', open);
  [$('.nav'), $('.utilities'), $('.stage'), $('.statusbar')].forEach((el) => { el.inert = open; });
}
$$('.scrim').forEach((scrim) => {
  // Above every dialog there is still a bar to move the window by.
  const bar = document.createElement('div');
  bar.className = 'scrim-bar';
  bar.setAttribute('data-tauri-drag-region', '');
  scrim.prepend(bar);
  scrim.addEventListener('mousedown', (e) => {
    if (e.target === scrim && topSheet()?.el === scrim) topSheet().dismiss();
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && topSheet()) { e.preventDefault(); topSheet().dismiss(); }
  if (e.key !== 'Tab') return;
  const dialog = topSheet()?.el || (setupOpen() ? $('#onboarding') : null);
  if (!dialog) return;
  const stops = [...dialog.querySelectorAll('button:enabled, input:enabled, textarea, a[href], [tabindex="0"]')]
    .filter((el) => el.tabIndex >= 0 && el.getClientRects().length);
  const first = stops[0], last = stops[stops.length - 1];
  if (!dialog.contains(e.target) || e.target === (e.shiftKey ? first : last)) {
    e.preventDefault();
    (e.shiftKey ? last : first)?.focus();
  }
});

/* =========================== messages and status ==========================
   Three things notify: a transfer finished, an offer came in while the window
   was away, and a failure that needs a decision. Progress never does.
   ------------------------------------------------------------------------ */
const notifApi = (HAS_TAURI && TAURI.notification) ? TAURI.notification : null;
let notifAllowed = false;
async function initNotifications() {
  if (!notifApi) return;
  try {
    notifAllowed = await notifApi.isPermissionGranted();
    if (!notifAllowed) notifAllowed = (await notifApi.requestPermission()) === 'granted';
  } catch (_) { notifAllowed = false; }
}
/** True when the user cannot see the window, so an OS notification is warranted. */
async function windowIsAway() {
  if (document.hidden) return true;
  if (!appWindow) return false;
  try {
    const [visible, focused] = await Promise.all([appWindow.isVisible(), appWindow.isFocused()]);
    return !visible || !focused;
  } catch (_) { return false; }
}
function toast({ title, sub, kind, action }) {
  ident.end(true);
  const el = fromTemplate('tpl-toast');
  if (kind) el.classList.add(kind);
  el.querySelector('.js-title').textContent = title;
  const subEl = el.querySelector('.js-sub');
  subEl.textContent = sub || '';
  subEl.title = sub || '';
  const act = el.querySelector('.js-action');
  if (action) {
    act.textContent = action.label;
    act.classList.remove('hidden');
    act.addEventListener('click', () => { action.onClick(); el.remove(); });
  }
  el.querySelector('.js-close').addEventListener('click', () => el.remove());
  const stack = $('#toasts');
  stack.append(el);
  while (stack.childElementCount > 3) stack.firstElementChild.remove();
  // Only time spent in front of someone counts, and pointing at it holds it.
  // One with an action waits longer: it is asking for something.
  let left = action ? 12 : 6;
  const timer = setInterval(() => {
    if (el.isConnected && (document.hidden || el.matches(':hover, :focus-within'))) return;
    left--;
    if (left <= 0 || !el.isConnected) { clearInterval(timer); el.remove(); }
  }, 1000);
}
/** Tell the user, wherever they are looking. `panel` is where the same news
    is already on screen: no need to say it twice there. */
async function notify({ title, sub, kind, action, panel }) {
  const away = await windowIsAway();
  if (kind !== 'offer' && (curPanel !== panel || anyModalOpen())) toast({ title, sub, kind, action });
  if (!notifApi || !notifAllowed || !away) return;
  try { notifApi.sendNotification({ title, body: sub || '' }); } catch (_) {}
}
/** For screen readers: said once, shown nowhere. */
function announce(text) {
  const el = $('#announce');
  el.textContent = '';
  requestAnimationFrame(() => { el.textContent = text; });
}
async function copyText(value, button, done = 'Copied') {
  const label = button.dataset.label ||= button.textContent;
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = done + ' ✓';
    announce(done);
    clearTimeout(button.copyTimer);
    button.copyTimer = setTimeout(() => { button.textContent = label; }, 1600);
  } catch (_) {
    toast({ title: 'Could not copy', sub: 'Select the text and copy it by hand.', kind: 'error' });
  }
}
/* Show a file or folder in the file manager. One that was moved or deleted
   falls back to the folder it was saved to, and then says so. */
async function reveal(path, fallback) {
  try { await invoke('reveal_path', { path: path || fallback }); }
  catch (e) {
    if (fallback && path !== fallback) return reveal(fallback);
    toast({ title: 'Could not open the folder', sub: errorText(e), kind: 'error' });
  }
}
const joinPath = (dir, name) => (dir ? dir.replace(/[\\/]+$/, '') + (dir.includes('\\') ? '\\' : '/') + name : null);
function showPath(el, path, max) { el.textContent = fmtPath(path, max); el.title = path || ''; }

/* The status line says what is true now, never what happened a while ago. */
let engineReady = null; // null while starting
function syncStatus() {
  const items = [...live.values()];
  const moving = items.filter((t) => t.state === 'transferring');
  const lost = items.filter((t) => t.state === 'reconnecting').length;
  const waiting = items.filter((t) => t.state === 'ready').length;
  let text = 'Ready', kind = 'up';
  if (engineReady === null) { text = 'Starting…'; kind = ''; }
  else if (!engineReady) { text = HAS_TAURI ? 'The transfer engine did not start. Restart Dropwire.' : 'Preview, not connected'; kind = 'warn'; }
  else if (moving.length) {
    const rate = moving.reduce((sum, t) => sum + (t.rate || 0), 0);
    const what = moving.length > 1 ? `${moving.length} transfers` : moving[0].dir === 'send' ? 'Sending' : 'Receiving';
    text = rate > 0 ? `${what} · ${fmtRate(rate)}` : what;
  } else if (lost) { text = 'Reconnecting…'; kind = 'warn'; }
  else if (navigator.onLine === false) { text = 'No network connection'; kind = 'warn'; }
  else if (items.some((t) => t.state === 'preparing')) text = 'Preparing files';
  else if (waiting) text = waiting === 1 ? 'A code is waiting to be used' : `${waiting} codes are waiting to be used`;
  const el = $('#status-text');
  if (el.textContent !== text) el.textContent = text;
  $('#status-dot').className = 'status-dot ' + kind;
}
window.addEventListener('offline', syncStatus);
window.addEventListener('online', () => {
  syncStatus();
  // The engine is waiting for its next try. This is the moment to take it.
  if ([...live.values()].some((t) => t.state === 'reconnecting')) invoke('reconnect_now').catch(() => {});
});

/* ========================= persisted settings ============================
   The shell owns these (settings.json next to the engine data), so they
   survive a restart and are the same for every window.
   ------------------------------------------------------------------------ */
let PREFS = {
  onboarded: false, deviceName: null, destDir: null, nearbyOn: true, theme: 'auto',
  trusted: [], skipCodeForTrusted: false, trayOnClose: true, startAtLogin: false, launchIdent: true,
};
async function loadPrefs() {
  try { PREFS = await invoke('get_settings'); } catch (_) {}
  return PREFS;
}
async function setPref(key, value) {
  try {
    PREFS = await invoke('set_pref', { key, value });
    return true;
  } catch (e) {
    toast({ title: 'That setting did not change', sub: errorText(e), kind: 'error' });
    return false;
  }
}
const isTrusted = (eid) => !!eid && (PREFS.trusted || []).some((t) => t.endpointId === eid);
/* A device is remembered after a transfer completes. That grants nothing on
   its own: the peer still confirms, and the verified preview still gates us. */
async function rememberDevice(dev) {
  if (!dev?.endpointId) return;
  try {
    PREFS = await invoke('trust_remember', { device: {
      endpointId: dev.endpointId, name: dev.name || 'Device',
      os: dev.os || null, fingerprint: dev.fingerprint || '',
    } });
    renderTrusted();
  } catch (e) { console.warn(e); }
}

function openSettings() {
  openSheet($('#sheet-settings'), { focus: $('#settings-close'), dismiss: closeSettings });
  invoke('my_fingerprint').then((fp) => { if (fp) $('#set-fp').textContent = fp; }).catch(() => {});
  loadPrefs().then(() => { renderTrusted(); syncSwitches(); });
}
function closeSettings() {
  endRename();
  closeSheet($('#sheet-settings'));
}
function renderTrusted() {
  const items = PREFS.trusted || [];
  $('#trusted-intro').textContent = items.length
    ? 'Remembered after a transfer with them finished. Being known never lets anything through by itself.'
    : 'None yet. A device is remembered once a transfer with it has finished.';
  $('#skip-code-row').hidden = !items.length && !PREFS.skipCodeForTrusted;
  $('#trusted-list').replaceChildren(...items.map((t) => {
    const row = fromTemplate('tpl-trusted');
    const name = row.querySelector('.js-name');
    name.textContent = name.title = t.name || 'Device';
    const os = knownOs(t.os);
    row.querySelector('.js-icon').innerHTML = OS_ICON[os] || icon(DESKTOP);
    row.querySelector('.js-meta').textContent = [
      os && OS_LABEL[os], plural(t.transfers || 0, 'transfer'),
      t.lastSeen && 'last ' + fmtDay(t.lastSeen).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase()),
      t.fingerprint && 'code ' + t.fingerprint,
    ].filter(Boolean).join(' · ');
    const forget = row.querySelector('.js-forget');
    forget.setAttribute('aria-label', 'Forget ' + name.textContent);
    forget.addEventListener('click', async () => {
      try { PREFS = await invoke('trust_forget', { endpointId: t.endpointId }); renderTrusted(); $('#settings-close').focus(); }
      catch (e) { toast({ title: 'Could not forget this device', sub: errorText(e), kind: 'error' }); }
    });
    return row;
  }));
}
const SWITCHES = [['#skip-code-toggle', 'skipCodeForTrusted'], ['#tray-close-toggle', 'trayOnClose'], ['#start-login-toggle', 'startAtLogin'],
  ['#ident-toggle', 'launchIdent']];
function syncSwitches() {
  SWITCHES.forEach(([sel, key]) => $(sel).setAttribute('aria-checked', String(!!PREFS[key])));
}
SWITCHES.forEach(([sel, key]) => $(sel).addEventListener('click', async () => {
  // "Start at login" can fail when the system refuses the startup entry; the
  // switch must show what is true, not what was asked.
  await setPref(key, !PREFS[key]);
  syncSwitches();
}));
/* Rename in place. Native prompt()/confirm()/alert() are not reliable in every
   system webview (macOS's answers them with nothing), so the app never uses them. */
let renameInput = null;
function endRename() {
  if (!renameInput) return;
  renameInput.closest('.code-field').remove();
  renameInput = null;
  $('#set-device-name').classList.remove('hidden');
  $('#rename-device').textContent = 'Rename';
}
function showDeviceName(name) {
  for (const el of [$('#device-name'), $('#set-device-name')]) { el.textContent = name; el.title = name; }
}
async function commitRename() {
  const next = renameInput ? renameInput.value.trim() : '';
  if (!next) { endRename(); return; }
  try {
    PREFS = await invoke('set_device_name', { name: next });
    showDeviceName(PREFS.deviceName || next);
    endRename();
    $('#rename-device').focus();
  } catch (e) {
    toast({ title: 'That name was not saved', sub: errorText(e), kind: 'error' });
    renameInput?.focus();
  }
}
$('#rename-device').addEventListener('click', () => {
  if (renameInput) { commitRename(); return; }
  const shown = $('#set-device-name');
  const field = document.createElement('span');
  field.className = 'code-field sm rename-field';
  renameInput = document.createElement('input');
  renameInput.type = 'text'; renameInput.maxLength = 40; renameInput.spellcheck = false;
  renameInput.autocomplete = 'off';
  renameInput.setAttribute('aria-label', 'What should nearby devices call this one?');
  renameInput.value = shown.textContent === '—' ? '' : shown.textContent;
  renameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endRename(); $('#rename-device').focus(); }
  });
  field.append(renameInput);
  shown.classList.add('hidden');
  shown.after(field);
  $('#rename-device').textContent = 'Save';
  renameInput.focus(); renameInput.select();
});
$('#open-settings').addEventListener('click', openSettings);
$('#settings-close').addEventListener('click', closeSettings);
$('#settings-about').addEventListener('click', () => { closeSettings(); showPanel('about'); $('#tab-about').focus(); });
$('#copy-id').addEventListener('click', () => copyText($('#endpoint-id').title, $('#copy-id')));
$('#change-folder').addEventListener('click', async () => {
  const dir = await pickFolder();
  if (!dir || !await setPref('destDir', dir)) return;
  localStorage.setItem('dropwire-default-dir', dir);
  showPath($('#default-folder-label'), dir, 36);
  setDest(dir);
});
async function pickFolder() {
  try { return await invoke('pick_dest_dir'); }
  catch (e) { toast({ title: 'Could not open the picker', sub: errorText(e), kind: 'error' }); return null; }
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('.js-ext');
  if (!a) return;
  e.preventDefault();
  invoke('open_external', { url: a.dataset.url }).catch(() => toast({ title: 'Could not open the link', sub: a.dataset.url, kind: 'error' }));
});

/* ========================= what is moving now ============================
   One place that the cards, Activity, the badge, the status line and the tray
   panel all read from, so they never disagree.
   ------------------------------------------------------------------------ */
const live = new Map(); // id -> {dir, name, state, pct, rate, left, meta, route, card}
function liveSet(id, patch) {
  if (!id) return;
  const prev = live.get(id);
  live.set(id, Object.assign({ dir: 'send', name: 'transfer', meta: '', pct: 0, state: 'connecting', route: '' }, prev || {}, patch));
  // A new transfer or a change of state shows at once; progress ticks (up to
  // ~12 a second per transfer) are folded into one render every 250 ms.
  if (!prev || (patch.state && patch.state !== prev.state)) renderActivityLive();
  else scheduleLiveRender();
}
function liveDrop(id) {
  if (!id || !live.delete(id)) return;
  renderActivityLive();
  if (curPanel === 'activity') loadHistory();
}
let liveRenderTimer = null;
function scheduleLiveRender() {
  if (liveRenderTimer) return;
  liveRenderTimer = setTimeout(() => { liveRenderTimer = null; renderActivityLive(); }, 250);
}
function broadcastLive() {
  // No tickets, paths or peer details are needed in the tray.
  emit('live-transfers', [...live.values()].map(({ dir, name, meta, pct, state }) => ({ dir, name, meta, pct, state })));
  if (!trayHeld) setTrayState(trayAtRest());
}
/* The tray icon only changes when the state does: no IPC per progress tick. */
let trayState = null, trayHeld = false, trayHoldTimer = null;
const trayAtRest = () => ([...live.values()].some((t) => t.state === 'transferring') ? 'active' : 'idle');
function setTrayState(stateName) {
  if (stateName === trayState) return;
  trayState = stateName;
  invoke('set_tray_state', { stateName }).catch(() => {});
}
function trayFlash(stateName) {
  // Hold a done/attention state for a moment so it is seen, then fall back.
  trayHeld = true;
  setTrayState(stateName);
  clearTimeout(trayHoldTimer);
  trayHoldTimer = setTimeout(() => { trayHeld = false; setTrayState(trayAtRest()); }, 4000);
}

/* ============================= one transfer ==============================
   A card, its wire and its event stream. Send and Receive below say what each
   event means; this part knows how to show it.
   ------------------------------------------------------------------------ */
const cards = new Set();
/** A button for an action. What cannot be undone asks once more, in place. */
function makeAction({ label, onClick, cls = 'btn-quiet', confirm, cancel }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `${cls} sm${cancel ? ' js-cancel' : ''}`;
  b.textContent = label;
  b.addEventListener('click', () => {
    const question = confirm?.();
    if (question && !b.classList.contains('sure')) {
      b.classList.add('sure');
      b.textContent = question;
      setTimeout(() => { b.classList.remove('sure'); b.textContent = label; }, 4000);
      return;
    }
    onClick(b);
  });
  return b;
}
/** What a phase is called in the registry, which the tray panel shows as is. */
const PHASE_STATE = { preparing: 'preparing', ready: 'ready', asking: 'ready', away: 'ready', connecting: 'connecting', live: 'transferring', reconnecting: 'reconnecting' };
const PHASE_WIRE = { preparing: 'fill', ready: 'idle', asking: 'seek', away: 'paused', connecting: 'seek', live: 'live', reconnecting: 'lost', paused: 'paused', done: 'done', failed: 'failed' };

class Transfer {
  constructor(dir, name, list) {
    Object.assign(this, { dir, name, id: null, phase: '', offset: 0, total: 0, files: 0, route: '', drops: 0, peer: null,
      ended: false, stats: null, retryAt: 0, streamNo: 0, cancelAsked: false });
    this.meter = new Meter();
    const el = this.el = fromTemplate('tpl-xfer');
    el.dataset.dir = dir;
    const find = (c) => el.querySelector('.js-' + c);
    this.ui = Object.fromEntries(['name', 'sub', 'actions', 'pass', 'pct', 'rate', 'left', 'amount', 'route', 'status'].map((k) => [k, find(k)]));
    find('dir').classList.add(dir);
    find('dir').innerHTML = DIR_GLYPH[dir];
    this.ui.name.textContent = this.ui.name.title = name;
    this.wire = new Wire(`${dir === 'send' ? 'Sending' : 'Receiving'} ${name}`);
    find('wire').replaceWith(this.wire.el);
    this.nameEnds();
    cards.add(this);
    $(list).prepend(el);
    if (canAnimate()) el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: EASE_OUT });
    syncCards();
  }
  get peerName() { return this.peer?.name || ''; }
  get fraction() { return this.total > 0 ? Math.min(1, this.offset / this.total) : 0; }
  get percent() { return Math.floor(this.fraction * 100 + 1e-6); }
  nameEnds() {
    const here = 'This computer';
    if (this.dir === 'send') this.wire.ends(here, this.peerName || this.device?.name || 'Receiver');
    else this.wire.ends(this.peerName || 'Sender', here);
  }
  describe(...parts) { this.ui.sub.textContent = parts.filter(Boolean).join(' · '); }

  /** Start (or start again) and follow the events. They can arrive before the
      command answers, and an old stream must never touch a newer one. */
  async stream(start) {
    const no = ++this.streamNo;
    this.ended = this.cancelAsked = false;
    // Until the new one has a name, Cancel must not reach for the old one.
    this.id = null;
    const channel = makeChannel();
    channel.onmessage = (m) => {
      if (no !== this.streamNo || this.removed) return;
      this.register(m.id);
      this.onEvent(m);
    };
    try {
      const id = await start(channel);
      if (no !== this.streamNo) return;
      this.register(id);
      if (this.cancelAsked) await this.cancel();
    } catch (e) {
      if (no !== this.streamNo) return;
      if (this.cancelAsked) { this.remove(); return; }
      this.fail(e?.kind, errorText(e) || 'Could not start the transfer. Try again.', true);
    }
  }
  register(id) {
    if (!id || this.ended) return;
    this.id = id;
    if (!live.has(id)) this.publish();
  }
  publish() {
    const state = PHASE_STATE[this.phase];
    if (!this.id || this.ended || !state) return;
    const rate = this.phase === 'live' ? this.meter.rate() : 0;
    const left = this.phase === 'live' ? this.meter.timeLeft(this.total) : null;
    liveSet(this.id, { dir: this.dir, name: this.name, state, pct: this.fraction, route: this.route, rate, left, card: this, meta: this.summary(rate, left) });
  }
  /** One line about it, for Activity and the tray panel. */
  summary(rate, left) {
    const of = this.total ? `${fmtBytes(this.offset)} of ${fmtBytes(this.total)}` : '';
    switch (this.phase) {
      case 'ready': return ['Waiting for someone to use the code', this.total && fmtBytes(this.total)].filter(Boolean).join(' · ');
      case 'asking': return this.peer ? `${this.peerName || 'They'} said yes` : `Waiting for ${this.device?.name || 'them'} to answer`;
      case 'away': return `The receiver left at ${this.percent}%`;
      case 'reconnecting': return `Connection lost at ${this.percent}%, trying again`;
      default: return [of, rate > 0 && fmtRate(rate), left != null && fmtLeft(left)].filter(Boolean).join(' · ');
    }
  }

  /** Move to a phase. The status line is spoken, so it only says what changed. */
  to(phase, status = '', urgent = false) {
    this.phase = phase;
    this.el.dataset.phase = phase;
    this.wire.state = PHASE_WIRE[phase];
    const line = this.ui.status;
    line.setAttribute('aria-live', urgent ? 'assertive' : 'polite');
    line.classList.toggle('urgent', urgent);
    if (line.textContent !== status) line.textContent = status;
    this.nameEnds();
    this.renderActions();
    this.readout();
    this.publish();
    syncCards();
    syncTicker();
  }
  /** The buttons that make sense now. The one in use keeps the focus. */
  renderActions() {
    const actions = this.actions();
    const key = actions.map((a) => a.label).join('|');
    if (key === this.actionKey) return;
    this.actionKey = key;
    const box = this.ui.actions;
    const at = [...box.children].indexOf(document.activeElement);
    box.replaceChildren(...actions.map(makeAction));
    if (at >= 0) (box.children[at] || box.lastElementChild)?.focus();
  }
  readout() {
    const { pct, rate, left, amount, route } = this.ui;
    const set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    const words = this.words();
    set(pct, words.big || '');
    set(rate, words.now || '');
    set(left, words.next || '');
    set(amount, words.amount || '');
    setRoute(route, this.phase === 'live' || this.phase === 'done' ? this.route : '');
    this.wire.describe([words.now, words.next].filter(Boolean).join(', '));
  }
  words() {
    const amount = this.total ? `${fmtBytes(this.offset)} of ${fmtBytes(this.total)}` : '';
    const big = `${this.percent}%`;
    switch (this.phase) {
      case 'preparing':
        if (this.total && this.offset >= this.total) return { big: 'Getting a code…' };
        return this.total ? { big, now: 'Preparing', amount } : { big: 'Preparing' };
      case 'connecting': return this.offset ? { big, now: 'Connecting', amount } : { big: 'Connecting' };
      case 'live': {
        const speed = this.meter.rate();
        const left = this.meter.timeLeft(this.total);
        const quiet = this.meter.samples.length && !speed && now() - this.meter.samples.at(-1)[0] > 2;
        return { big, amount, now: speed > 0 ? fmtRate(speed) : quiet ? 'Waiting for data' : 'Starting', next: left != null && speed > 0 ? fmtLeft(left) : '' };
      }
      case 'asking': return this.peer ? { big: 'Accepted', now: this.peerName } : { big: 'Asking…', now: this.device?.name };
      case 'away': return { big, now: 'The receiver left', amount };
      case 'reconnecting': {
        const wait = Math.ceil(this.retryAt - now());
        return { big, now: wait > 0 ? `Trying again in ${wait} s` : 'Reconnecting', amount };
      }
      case 'paused': return { big, now: 'Paused', amount };
      case 'done': {
        const { bytes = this.total, seconds = 0, already = 0 } = this.stats || {};
        // The time is that of what came now. The rest was here before.
        const came = bytes - already, resumed = already > bytes * .01;
        return {
          big: this.dir === 'send' ? 'Sent' : 'Received',
          now: !seconds || !came ? fmtBytes(bytes) : `${resumed ? `${fmtBytes(bytes)}, the last ${fmtBytes(came)}` : fmtBytes(bytes)} in ${fmtDuration(seconds)}`,
          next: resumed && !came ? (this.dir === 'send' ? 'They had it already' : 'It was already on this computer') : seconds >= 1 && came > 1e6 ? `${fmtRate(came / seconds)} on average` : '',
        };
      }
      case 'failed': return this.offset ? { big: `Stopped at ${this.percent}%`, amount } : { big: this.dir === 'send' ? 'Not sent' : 'Not received' };
      default: return {};
    }
  }
  /** Bytes arrived. */
  moved({ offset, total, route }) {
    this.offset = offset;
    if (total) this.total = total;
    if (route && route !== 'unknown') this.route = route;
    if (this.phase !== 'live') { this.meter.reset(); this.to('live', this.movingStatus()); }
    this.meter.push(offset);
    const speed = this.meter.rate(1);
    if (speed > 0) this.wire.push(this.fraction, speed); else this.wire.begin(this.fraction);
    const pct = `${this.percent}%`;
    if (this.ui.pct.textContent !== pct) this.ui.pct.textContent = pct;
    this.publish();
  }
  finish(stats) {
    this.ended = true;
    this.stats = stats || null;
    this.offset = this.total = this.total || stats?.bytes || 0;
    this.wire.finish();
    liveDrop(this.id);
    trayFlash('done');
    if (canAnimate()) {
      this.wire.el.querySelector('.w-node.to').animate(
        [{ boxShadow: '0 0 0 0 var(--success)' }, { boxShadow: '0 0 0 22px transparent' }], { duration: 700, easing: EASE_OUT });
    }
  }
  /** It ended before it was done. `early`: before it had even begun. */
  fail(kind, message, early = false) {
    this.ended = true;
    this.failure = { kind, early };
    liveDrop(this.id);
    this.to('failed', message, true);
    trayFlash('attention');
    if (this.removed) return;
    notify({ title: `${this.dir === 'send' ? 'Not sent' : 'Not received'}: ${this.name}`, sub: message, kind: 'error',
      panel: this.panel, action: { label: 'Show', onClick: () => this.show() } });
  }
  async cancel() {
    if (this.ended && !this.serving) { this.remove(); return; }
    this.ui.actions.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    if (!this.id) { this.cancelAsked = true; return; }
    this.cancelAsked = false;
    try {
      const wasServing = this.serving;
      await invoke('cancel_transfer', { id: this.id });
      // After a delivery the send only serves: no event says that it stopped.
      if (wasServing) { this.serving = false; this.remove(); }
    } catch (e) {
      this.ui.actions.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      toast({ title: 'Could not cancel', sub: errorText(e), kind: 'error' });
    }
  }
  /** Bring it into view, from wherever the user is. */
  show() {
    showPanel(this.panel);
    this.el.scrollIntoView({ block: 'nearest', behavior: canAnimate() ? 'smooth' : 'auto' });
    this.ui.actions.querySelector('button')?.focus({ preventScroll: true });
  }
  get panel() { return this.dir === 'send' ? 'send' : 'receive'; }
  remove() {
    if (this.removed) return;
    this.removed = this.ended = true;
    cards.delete(this);
    syncTicker();
    const focused = this.el.contains(document.activeElement);
    const gone = () => {
      this.el.remove();
      syncCards();
      if (focused) $(`#tab-${curPanel}`).focus();
    };
    if (canAnimate() && this.el.offsetParent) {
      const a = this.el.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 180, easing: EASE_OUT });
      a.onfinish = a.oncancel = gone;
    } else gone();
  }
}
/** The route is never hidden: a relay is slower, and people should know why. */
function setRoute(el, route) {
  const known = route === 'direct' || route === 'relayed';
  el.hidden = !known;
  if (!known || el.dataset.route === route) return;
  el.dataset.route = route;
  el.textContent = route;
  el.className = `pill js-route ${route}`;
  el.title = route === 'direct' ? 'Straight between the two computers'
    : 'The two networks do not allow a direct connection, so an encrypted relay passes the data on. It cannot read it, but it is slower.';
}
function syncCards() {
  $('#panel-send').classList.toggle('panel-send-live', $('#send-list').childElementCount > 0);
  $('#panel-receive').classList.toggle('panel-recv-live', $('#recv-list').childElementCount > 0);
  syncHeader();
  scheduleDevices();
}
/* Speed, time left and countdowns move even when no event comes. */
let ticker = null;
function syncTicker() {
  const needed = [...cards].some((c) => c.phase === 'live' || c.phase === 'reconnecting');
  if (needed && !ticker) ticker = setInterval(tickCards, 500);
  if (!needed && ticker) { clearInterval(ticker); ticker = null; }
  syncStatus();
}
function tickCards() {
  for (const c of cards) if (c.phase === 'live' || c.phase === 'reconnecting') { c.readout(); c.publish(); }
  syncStatus();
}

/* ================================= SEND ================================== */
const sendLabel = (paths) => (paths.length === 1 ? baseName(paths[0]) || 'transfer' : `${paths.length} items`);
const WAITING = 'Waiting for someone to use the code. Keep Dropwire open.';

class Send extends Transfer {
  constructor(paths, device) {
    super('send', sendLabel(paths), '#send-list');
    this.paths = paths;
    this.device = device || null; // asked as soon as the code is ready
    const q = (s) => this.el.querySelector(s);
    this.codeText = q('.js-code');
    q('.js-invite').addEventListener('click', (e) => copyText(this.invite(), e.currentTarget));
    q('.js-copy').addEventListener('click', (e) => copyText(this.ticket, e.currentTarget));
    q('.js-more').addEventListener('click', (e) => this.toggleCode(e.currentTarget));
  }
  begin() {
    this.to('preparing', this.device ? `${this.device.name} is asked as soon as this is ready.` : '');
    if (this.device) asks.set(this.device.endpointId, { send: this, device: this.device, offerId: null });
    scheduleDevices();
    return this.stream((onEvent) => invoke('start_send', { paths: this.paths, onEvent }));
  }
  movingStatus() { return 'Keep Dropwire open until it is done.'; }
  actions() {
    const cancel = { label: 'Cancel', cancel: true, onClick: () => this.cancel() };
    switch (this.phase) {
      case 'asking': return this.peer ? [cancel] : [{ label: 'Take back', onClick: () => takeBack(this) }, cancel];
      case 'live': return [{ ...cancel, confirm: () => 'Stop sending?' }];
      case 'away': return [{ label: this.codeOpen ? 'Hide code' : 'Code', here: true, onClick: () => { this.codeOpen = !this.codeOpen; this.to(this.phase, this.ui.status.textContent); } },
        { label: 'Stop sharing', cancel: true, onClick: () => this.cancel() }];
      case 'done': return [this.serving ? { label: 'Stop sharing', cancel: true, onClick: () => this.cancel() } : { label: 'Close', cancel: true, onClick: () => this.remove() }];
      case 'failed': return [{ label: 'Try again', cls: 'btn-ghost', onClick: () => { this.begin(); } }, { label: 'Close', cancel: true, onClick: () => this.remove() }];
      default: return [cancel];
    }
  }
  to(...args) {
    super.to(...args);
    this.ui.pass.hidden = !this.ticket || !(this.phase === 'ready' || (this.phase === 'away' && this.codeOpen));
  }
  /** What the other person gets: it has to make sense to someone who has never
      heard of Dropwire, and Receive finds the code in it. */
  invite() {
    const size = [this.files > 1 && plural(this.files, 'file'), this.total && fmtBytes(this.total)].filter(Boolean).join(', ');
    return `I’m sending you “${this.name}”${size ? ` (${size})` : ''} with Dropwire.\n\n`
      + `1. Get Dropwire if you don’t have it: ${PRODUCT_PAGE}\n`
      + '2. Copy this whole message and paste it into Dropwire.\n\n'
      + `${this.ticket}\n\n`
      + 'It comes straight from my computer, and the code works once, for you.';
  }
  toggleCode(button) {
    const box = this.el.querySelector('.js-more-box');
    const open = box.hidden;
    box.hidden = !open;
    this.el.classList.toggle('code-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Hide code' : 'Show code';
    this.codeText.textContent = open ? this.ticket : '';
    const qr = this.el.querySelector('.js-qr');
    if (!open || qr.childElementCount) return;
    invoke('qr_svg', { text: this.ticket }).then((svg) => {
      if (!svg) return;
      qr.innerHTML = svg;
      qr.hidden = false;
      this.el.querySelector('.js-qr-note').hidden = false;
    }).catch(() => {});
  }
  onEvent(m) {
    // Delivered: from here on it only matters whether it is still shared.
    if (this.phase === 'done') {
      if (this.serving && (m.kind === 'cancelled' || m.kind === 'error')) {
        this.serving = false;
        this.to('done', 'It is no longer shared.');
      }
      return;
    }
    switch (m.kind) {
      case 'importing':
        this.offset = m.done; this.total = m.total;
        this.wire.fill(this.fraction);
        this.readout();
        this.publish();
        break;
      case 'ready':
        this.ticket = m.ticket;
        this.offset = 0;
        this.total = m.bytes || this.total;
        this.files = m.files || 0;
        this.wire.fill(0);
        this.describe(this.files && plural(this.files, 'file'), this.total && fmtBytes(this.total),
          m.skipped && `${plural(m.skipped, 'link')} left out: ${m.skipped === 1 ? 'it points' : 'they point'} outside the folder`);
        this.to('ready', WAITING);
        if (this.device) offerTo(this, this.device);
        break;
      case 'previewing':
        this.ui.status.textContent = `${this.peerName || 'Someone'} is looking at the file list.`;
        break;
      case 'peerJoined':
        if (this.phase !== 'live') { this.meter.reset(); this.to('live', this.movingStatus()); }
        break;
      case 'transferring': this.moved(m); break;
      case 'peerLeft':
        // The send is still on, and the code still works for that device.
        this.wire.mark();
        this.to(this.offset ? 'away' : 'ready', 'Their code still works, so they can carry on where they stopped. Keep Dropwire open.');
        break;
      case 'declined':
        this.peer = null;
        this.to('ready', 'They declined. The code is free for someone else.', true);
        break;
      case 'done':
        this.serving = true;
        this.finish(m.stats);
        this.to('done', 'They can download it again until you stop sharing.');
        if (this.peer) rememberDevice(this.peer);
        notify({ title: `Sent ${this.name}`, sub: fmtBytes(m.stats?.bytes), panel: 'send', action: { label: 'Show', onClick: () => this.show() } });
        break;
      case 'error': this.fail(m.code, m.message || 'The transfer stopped.'); break;
      case 'cancelled': this.ended = true; liveDrop(this.id); this.remove(); break;
    }
  }
  fail(...args) { dropAsk(this); super.fail(...args); }
  remove() { dropAsk(this); super.remove(); }
}
/** Send files and folders under one code, or straight to a nearby device. */
function startSend(input, device) {
  const paths = (Array.isArray(input) ? input : [input]).filter((p) => typeof p === 'string' && p);
  if (!paths.length) return null;
  ident.end(true);
  showPanel('send');
  const send = new Send(paths, device);
  send.begin();
  return send;
}
/** Codes that nobody uses yet, newest first. */
const waitingSends = () => [...cards].filter((c) => c.dir === 'send' && c.phase === 'ready' && !c.peer).reverse();

async function pickPaths(directory) {
  // Files can be picked several at a time; they go under one code.
  try { return await invoke('pick_paths', { directory, multiple: !directory }) || []; }
  catch (e) { toast({ title: 'Could not open the picker', sub: errorText(e), kind: 'error' }); return []; }
}
async function pickAndSend(directory) { startSend(await pickPaths(directory)); }
['#pick-file', '#pick-file-2'].forEach((s) => $(s).addEventListener('click', () => pickAndSend(false)));
['#pick-folder', '#pick-folder-2'].forEach((s) => $(s).addEventListener('click', () => pickAndSend(true)));
$$('[data-send-text]').forEach((b) => b.addEventListener('click', () => openTextSheet()));

/* =============================== RECEIVE ================================= */
class Receive extends Transfer {
  constructor({ id = null, name, ticket, dest, selected = null, files = 0, total = 0, peer = null }) {
    super('recv', name, '#recv-list');
    Object.assign(this, { recordId: id, ticket, dest, selected, files, total, peer });
    this.nameEnds();
    this.sayWhere();
  }
  sayWhere() {
    this.describe(this.files && plural(this.files, 'file'), this.total && fmtBytes(this.total), this.dest && `Saving to ${fmtPath(this.dest)}`);
    this.ui.sub.title = this.dest || '';
  }
  /** The first time by its code, after that by its history entry: same folder,
      same choice of files, and only what is missing is downloaded. */
  begin() {
    this.to('connecting', '');
    const { recordId, ticket, dest, selected } = this;
    return this.stream((onEvent) => (recordId ? invoke('resume_transfer', { id: recordId, onEvent })
      : selected?.length ? invoke('start_receive_selected', { ticket, dest, selected, onEvent })
        : invoke('start_receive', { ticket, dest, onEvent })));
  }
  movingStatus() { return this.drops ? 'Connected again. Nothing was lost.' : ''; }
  actions() {
    const cancel = { label: 'Cancel', cancel: true, onClick: () => this.cancel(), confirm: () => (this.offset > 50e6 ? `Discard ${fmtBytes(this.offset)}?` : '') };
    const close = { label: 'Close', cancel: true, onClick: () => this.remove() };
    const pause = { label: 'Pause', onClick: (b) => this.pause(b) };
    switch (this.phase) {
      case 'live': return [pause, cancel];
      case 'reconnecting': return [{ label: 'Try now', cls: 'btn-ghost', onClick: () => this.tryNow() }, pause, cancel];
      case 'paused': return [{ label: 'Resume', cls: 'btn', onClick: () => this.begin() }, close];
      case 'done': return [{ label: this.savedAs ? 'Show in folder' : 'Open folder', cls: 'btn', onClick: () => this.reveal() }, close];
      case 'failed': return [
        ...(['destination', 'permissionDenied', 'diskFull'].includes(this.failure?.kind) && this.ticket ? [{ label: 'Change folder…', cls: 'btn-ghost', onClick: () => this.moveTo() }] : []),
        { label: this.offset ? 'Resume' : 'Try again', cls: 'btn-ghost', onClick: () => this.begin() }, close];
      default: return [cancel];
    }
  }
  async pause(button) {
    button.disabled = true;
    try { await invoke('pause_transfer', { id: this.id }); }
    catch (e) { button.disabled = false; toast({ title: 'Could not pause', sub: errorText(e), kind: 'error' }); }
  }
  tryNow() { this.retryAt = 0; this.readout(); invoke('reconnect_now').catch(() => {}); }
  /** The folder was the problem: the same files, somewhere else. */
  async moveTo() {
    const dir = await pickFolder();
    if (!dir) return;
    this.dest = dir;
    this.recordId = null;
    this.sayWhere();
    this.begin();
  }
  register(id) {
    super.register(id);
    if (this.id) this.recordId = this.id;
  }
  onEvent(m) {
    if (this.ended) return;
    switch (m.kind) {
      case 'transferring': this.moved(m); break;
      case 'reconnecting':
        if (this.phase !== 'reconnecting') { this.drops++; this.wire.mark(); this.meter.reset(); }
        this.retryAt = m.waitMs ? now() + m.waitMs / 1000 : 0;
        this.to('reconnecting', 'The connection was lost. What arrived is safe, and Dropwire keeps trying for half an hour.');
        break;
      case 'paused':
        this.ended = true;
        this.wire.mark();
        liveDrop(this.id);
        this.to('paused', 'What arrived is kept. You can also resume it later from Activity.');
        break;
      case 'done': {
        const renamed = m.stats?.renamed || [];
        this.savedAs = m.stats?.savedAs;
        this.finish(m.stats);
        this.to('done', this.drops ? `The connection was lost ${this.drops === 1 ? 'once' : `${this.drops} times`} on the way. Every byte was checked.` : '');
        this.describe(this.files && plural(this.files, 'file'), this.dest && `Saved to ${fmtPath(this.dest)}`);
        if (renamed.length) this.listRenamed(renamed);
        if (this.peer) rememberDevice(this.peer);
        notify({ title: `Received ${this.name}`, sub: `${fmtBytes(m.stats?.bytes)} · ${fmtPath(this.dest, 34)}`, panel: 'receive',
          action: { label: 'Show', onClick: () => this.reveal() } });
        break;
      }
      case 'error': this.fail(m.code, m.message); break;
      case 'cancelled': this.ended = true; liveDrop(this.id); this.remove(); break;
    }
  }
  reveal() { reveal(this.savedAs && joinPath(this.dest, this.savedAs), this.dest); }
  fail(kind, message, early) { super.fail(kind, receiveErrorText({ kind, message }), early); }
  /** Nothing on disk is ever replaced, so a taken name gets a new one. */
  listRenamed(renamed) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `${plural(renamed.length, 'name was', 'names were')} taken, so nothing was replaced`;
    details.append(summary, ...renamed.slice(0, PAGE_SIZE).map((r) => {
      const line = document.createElement('div');
      line.textContent = `${r.name} → ${r.savedAs}`;
      return line;
    }));
    this.el.querySelector('details')?.remove();
    this.el.append(details);
  }
}
/* A receive command's error: `{kind, message}` from the shell (the message is
   written to be shown as it is). Pick the words by kind. */
function receiveErrorText(e) {
  const msg = errorText(e);
  switch (e?.kind) {
    case 'invalidTicket': return 'That code is not valid. Copy the whole message and paste it again.';
    case 'unreachable': return msg && !/unreachable/i.test(msg) ? msg : 'The sender cannot be reached. Dropwire has to be open on their side, and the code still shared.';
    case 'alreadyClaimed': return msg || 'Someone else already used this code. Ask for a new one.';
    default: return msg || 'Something went wrong. Try again.';
  }
}
/** Resume from history. A card that is still here carries on in place. */
function resumeFromHistory(t) {
  showPanel('receive');
  const here = [...cards].find((c) => c.recordId === t.id && c.ended);
  const card = here || new Receive({ id: t.id, name: t.name || 'transfer', ticket: t.ticket, dest: t.dest, selected: t.selected, files: t.file_count, total: t.total_bytes });
  if (!here) { card.offset = Math.min(t.transferred || 0, t.total_bytes || 0); card.wire.begin(card.fraction); }
  card.begin();
}

/* ---- where to save ---- */
let recvDest = null, DEFAULT_DEST = null;
function setDest(dir) { recvDest = dir; showPath($('#recv-dest-label'), dir); }
$('#pick-dest').addEventListener('click', async () => {
  const dir = await pickFolder();
  if (dir) setDest(dir);
});

/* ---- the code, from whatever was pasted ---- */
const FIELDS = [['#recv-code-input', '#recv-start', '#recv-paste', '#recv-error'], ['#recv-code-input-2', '#recv-start-2', '#recv-paste-2', '#recv-error-2']]
  .map(([input, start, paste, error]) => ({ input: $(input), start: $(start), paste: $(paste), error: $(error) }));
/** The field on screen: the large one, or the one in the bar above the cards. */
const codeField = () => FIELDS[$('#panel-receive').classList.contains('panel-recv-live') ? 1 : 0];
function setCode(text) {
  FIELDS.forEach((f) => { f.input.value = text; f.start.disabled = !text.trim(); });
  codeError('');
}
function codeError(message) {
  FIELDS.forEach((f) => {
    const bad = !!message;
    f.error.textContent = message;
    const box = f.input.closest('.code-field');
    box.classList.toggle('bad', bad);
    f.input.setAttribute('aria-invalid', String(bad));
    if (bad && canAnimate() && box.getClientRects().length) {
      box.animate([0, -6, 5, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 320 });
    }
  });
}
/** Find the code in a text: `{code}`, `{cutOff}`, or neither. */
async function findCode(text) {
  try { const found = await invoke('find_code', { text }); if (found) return found; } catch (_) {}
  const code = /\bblob[a-z2-7]{40,}/i.exec(text)?.[0];
  return { code: code || null, cutOff: false };
}
/** Open the preview for the code in `text`. False when there is no code in it. */
async function openText(text) {
  const { code, cutOff } = await findCode(text);
  if (code && [...cards].some((c) => c.dir === 'send' && c.ticket === code && !c.removed)) {
    showPanel('receive');
    codeError('This is your own code. Paste it on the other computer.');
    return true;
  }
  if (code) { setCode(''); openPreview(code, recvDest || PREFS.destDir || DEFAULT_DEST); return true; }
  if (cutOff) {
    showPanel('receive');
    codeError('The end of this code is missing. Copy the whole message and paste it again.');
    return true;
  }
  return false;
}
async function submitCode() {
  const text = codeField().input.value.trim();
  if (!text) return;
  if (!await openText(text)) codeError('There is no code in this. Paste the message you got from the sender.');
}
FIELDS.forEach(({ input, start, paste }) => {
  input.addEventListener('input', () => {
    FIELDS.forEach((f) => { f.input.value = input.value; f.start.disabled = !input.value.trim(); });
    codeError('');
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitCode(); } });
  // The field holds one line and would run a message together, so the text is
  // read before it gets there.
  input.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') || '';
    if (!text.trim()) return;
    e.preventDefault();
    e.stopPropagation();
    setCode(text.replace(/\s+/g, ' ').trim());
    submitCode();
  });
  start.addEventListener('click', submitCode);
  paste.addEventListener('click', async () => {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch (_) {}
    if (!text.trim()) { input.focus(); return; }
    setCode(text.replace(/\s+/g, ' ').trim());
    submitCode();
  });
});

/* ==================== preview: nothing is saved before this ==============
   One byte per file, independent of the visible page. Selection changes are
   constant time and the all-files path never builds a 100,000-element list.
   ------------------------------------------------------------------------ */
let preview = null;
function openPreview(ticket, dest, peer = null) {
  preview = { ticket, dest, peer, page: 0, files: null, verdict: null };
  $('#preview-title').textContent = peer ? `From ${peer.name || 'a nearby device'}` : 'Opening the code';
  $('#preview-summary').textContent = 'Connecting to the sender…';
  $('#preview-files').replaceChildren();
  $('#preview-space').textContent = '';
  $('#preview-body').hidden = $('#preview-accept').hidden = $('#preview-route').hidden = $('#preview-note').hidden = true;
  $('#preview-wait').hidden = false;
  $('#preview-decline').textContent = 'Cancel';
  openSheet($('#recv-preview'), { focus: $('#preview-decline'), dismiss: declinePreview });
  inspectPreview(preview);
}
async function inspectPreview(request) {
  try {
    const p = await invoke('inspect_ticket', { ticket: request.ticket });
    if (preview !== request) return;
    const files = p.files, count = files.length;
    const roots = new Set();
    for (const f of files) { roots.add(f.name.split('/', 1)[0]); if (roots.size > 1) break; }
    Object.assign(request, { files, count, bytes: p.totalBytes, total: p.totalBytes, selected: new Uint8Array(count).fill(1),
      root: roots.size === 1 ? [...roots][0] : null });
    request.name = request.root || plural(count, 'file');
    $('#preview-title').textContent = request.name;
    $('#preview-title').title = request.name;
    $('#preview-summary').textContent = [plural(count, 'file'), fmtBytes(p.totalBytes),
      request.peer && `from ${request.peer.name || 'a nearby device'}`].filter(Boolean).join(' · ');
    $('#preview-wait').hidden = true;
    $('#preview-body').hidden = $('#preview-accept').hidden = false;
    setRoute($('#preview-route'), p.route);
    showPath($('#preview-dest'), request.dest || 'Downloads', 52);
    renderPreviewPage();
    updateSelection();
    $('#preview-decline').textContent = 'Decline';
    $('#preview-accept').focus();
  } catch (e) {
    if (preview !== request) return;
    const kind = e?.kind;
    $('#preview-wait').hidden = true;
    $('#preview-title').textContent = kind === 'alreadyClaimed' ? 'This code was already used'
      : kind === 'invalidTicket' ? 'This code is not valid' : 'The sender cannot be reached';
    $('#preview-summary').textContent = kind === 'unreachable' || !kind
      ? 'Dropwire has to be open on their side, and the code still shared. If they closed it, ask for a new code.' : receiveErrorText(e);
    $('#preview-decline').textContent = 'Close';
    $('#preview-accept').hidden = kind === 'invalidTicket' || kind === 'alreadyClaimed';
    $('#preview-accept').disabled = false;
    $('#preview-accept').textContent = 'Try again';
  }
}
function updateSelection() {
  const { files, count, bytes } = preview;
  const accept = $('#preview-accept');
  accept.disabled = !count;
  accept.textContent = preview.verdict === 'short' && count ? 'Receive anyway' : count ? `Receive ${plural(count, 'file')}` : 'Receive';
  $('#preview-selcount').textContent = count === files.length ? (count === 1 ? '1 file' : `All ${plural(count, 'file')}`) : `${count.toLocaleString()} of ${plural(files.length, 'file')}`;
  $('#preview-seltotal').textContent = fmtBytes(bytes);
  const all = $('#preview-all');
  all.checked = count === files.length && count > 0;
  all.indeterminate = count > 0 && count < files.length;
  clearTimeout(preview.spaceTimer);
  preview.spaceTimer = setTimeout(checkSpace, 120);
}
/** Whether it fits, before anything is downloaded. */
async function checkSpace() {
  const request = preview;
  if (!request?.files) return;
  const { dest, bytes } = request;
  const space = await invoke('space_for', { dest, bytes }).catch(() => null);
  if (preview !== request || request.dest !== dest || request.bytes !== bytes) return;
  request.verdict = space?.verdict || null;
  const el = $('#preview-space');
  el.className = 'dest-space ' + (request.verdict || '');
  el.textContent = !space ? ''
    : space.verdict === 'short' ? `Not enough room: this needs ${fmtBytes(space.needed)} and ${fmtBytes(space.free)} is free.`
      : space.verdict === 'tight' ? `${fmtBytes(space.free)} free. That may be tight: up to ${fmtBytes(space.needed)} is in use while it saves.`
        : `${fmtBytes(space.free)} free`;
  const accept = $('#preview-accept');
  if (request.count) accept.textContent = request.verdict === 'short' ? 'Receive anyway' : `Receive ${plural(request.count, 'file')}`;
}
function renderPreviewPage() {
  const { files, selected, page, root } = preview;
  const start = page * PAGE_SIZE, end = Math.min(files.length, start + PAGE_SIZE);
  const rows = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    const f = files[i];
    const li = document.createElement('li'); li.className = 'file-row';
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.className = 'file-check'; cb.checked = !!selected[i];
    cb.dataset.index = String(i);
    const name = fileName(root && files.length > 1 ? f.name.slice(root.length + 1) : f.name);
    const size = document.createElement('span'); size.className = 'file-size'; size.textContent = fmtBytes(f.size);
    label.append(cb, name, size); li.append(label); rows.append(li);
  }
  const ul = $('#preview-files');
  ul.replaceChildren(rows);
  ul.scrollTop = 0;
  // One file is one row, not a row and its total.
  $('#preview-selectall').hidden = files.length === 1;
  $('#preview-pages').hidden = files.length <= PAGE_SIZE;
  $('#preview-page').textContent = `${(start + 1).toLocaleString()}–${end.toLocaleString()} of ${files.length.toLocaleString()}`;
  $('#preview-prev').disabled = !page;
  $('#preview-next').disabled = end === files.length;
}
/** The folder may be cut short, the file name last. */
function fileName(path) {
  const el = document.createElement('span'); el.className = 'file-name'; el.title = path;
  const cut = path.lastIndexOf('/') + 1;
  if (cut) {
    const dir = document.createElement('span'); dir.className = 'file-dir'; dir.textContent = path.slice(0, cut);
    el.append(dir);
  }
  const base = document.createElement('span'); base.className = 'file-base'; base.textContent = path.slice(cut);
  el.append(base);
  return el;
}
$('#preview-prev').addEventListener('click', () => { preview.page--; renderPreviewPage(); });
$('#preview-next').addEventListener('click', () => { preview.page++; renderPreviewPage(); });
$('#preview-files').addEventListener('change', ({ target }) => {
  const i = Number(target.dataset.index);
  const delta = Number(target.checked) - preview.selected[i];
  preview.selected[i] = Number(target.checked);
  preview.count += delta;
  preview.bytes += delta * preview.files[i].size;
  updateSelection();
});
$('#preview-all').addEventListener('change', (e) => {
  const on = e.target.checked;
  preview.selected.fill(Number(on));
  preview.count = on ? preview.files.length : 0;
  preview.bytes = on ? preview.total : 0;
  $$('#preview-files .file-check').forEach((c) => { c.checked = on; });
  updateSelection();
});
$('#preview-change').addEventListener('click', async () => {
  const request = preview;
  const dir = await pickFolder();
  if (!dir || preview !== request) return;
  request.dest = dir;
  showPath($('#preview-dest'), dir, 52);
  checkSpace();
});
function closePreview() {
  clearTimeout(preview?.spaceTimer);
  preview = null;
  $('#preview-files').replaceChildren();
  closeSheet($('#recv-preview'));
}
// Leaving the preview any way at all is a decline: it frees the code on the
// sender's side, so the next device can use it.
function declinePreview() {
  if (preview?.files) invoke('send_control', { ticket: preview.ticket, kind: 'decline' }).catch(() => {});
  closePreview();
}
$('#preview-decline').addEventListener('click', declinePreview);
$('#preview-accept').addEventListener('click', () => {
  if (!preview) return;
  if (!preview.files) { const { ticket, dest, peer } = preview; closePreview(); openPreview(ticket, dest, peer); return; }
  const { files, selected, count, bytes, ticket, dest, peer } = preview;
  if (!count) return;
  let indices = null, name = preview.name;
  if (count < files.length) {
    indices = [];
    selected.forEach((on, i) => { if (on) indices.push(i); });
    if (count === 1) name = baseName(files[indices[0]].name);
  }
  closePreview();
  showPanel('receive');
  new Receive({ name, ticket, dest, selected: indices, files: count, total: bytes, peer }).begin();
});

/* ============================== ACTIVITY ================================= */
function actRow({ dir, name, onOpen, label }) {
  const row = fromTemplate('tpl-act-row');
  const d = row.querySelector('.js-dir');
  d.classList.add(dir);
  d.innerHTML = DIR_GLYPH[dir];
  const n = row.querySelector('.js-name'); n.textContent = name; n.title = name;
  if (label) row.querySelector('.act-id').setAttribute('aria-label', label);
  row.addEventListener('click', (e) => { if (!e.target.closest('.js-actions')) onOpen(); });
  return row;
}
function setPill(el, text, style) {
  el.hidden = !text;
  if (el.textContent !== (text || '')) el.textContent = text || '';
  el.className = `pill js-pill ${style || ''}`;
}
/** The same buttons a card has, so an action means the same everywhere. */
function actionButtons(box, actions) {
  const key = actions.map((a) => a.label).join('|');
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...actions.map(makeAction));
}
const LIVE_PILL = { ready: ['waiting', 'waiting'], preparing: ['preparing', 'waiting'], connecting: ['connecting', 'waiting'], reconnecting: ['reconnecting', 'relayed'] };
function renderActivityLive() {
  clearTimeout(liveRenderTimer);
  liveRenderTimer = null;
  const badge = $('#activity-badge');
  badge.textContent = String(live.size);
  badge.setAttribute('aria-label', `${live.size} running`);
  badge.classList.toggle('hidden', !live.size);
  broadcastLive();
  syncStatus();
  if (curPanel !== 'activity') return;

  const list = $('#act-live');
  $('#act-live-section').hidden = !live.size;
  const rate = [...live.values()].reduce((sum, t) => sum + (t.rate || 0), 0);
  $('#act-live-meta').textContent = rate ? fmtRate(rate) : '';
  const rows = new Map([...list.children].map((row) => [row.dataset.id, row]));
  for (const [id, row] of rows) if (!live.has(id)) row.remove();
  for (const [id, t] of live) {
    let row = rows.get(id);
    if (!row) {
      row = actRow({ dir: t.dir, name: t.name, onOpen: () => live.get(id)?.card?.show() });
      row.dataset.id = id;
      list.append(row);
    }
    const moving = t.state === 'transferring';
    const far = moving || t.state === 'reconnecting' || (t.state === 'preparing' && t.pct > 0);
    row.querySelector('.js-meta').textContent = t.meta;
    row.querySelector('.js-pct').textContent = far ? Math.floor(t.pct * 100 + 1e-6) + '%' : '';
    const bar = row.querySelector('.js-bar');
    bar.hidden = !far;
    bar.firstElementChild.style.transform = `scaleX(${t.pct.toFixed(4)})`;
    const known = t.route === 'direct' || t.route === 'relayed';
    setPill(row.querySelector('.js-pill'), ...(moving ? [known ? t.route : '', t.route] : LIVE_PILL[t.state] || [t.state, 'waiting']));
    actionButtons(row.querySelector('.js-actions'), (t.card?.actions() || []).filter((a) => !a.here));
  }
  updateActivityEmpty();
}
function updateActivityEmpty() {
  const any = historyItems.length > 0;
  $('#act-empty').hidden = any || live.size > 0;
  $('#act-tools').hidden = !any;
}
const STATUS = {
  done: { pill: '', send: 'Sent', receive: 'Received' },
  interrupted: { pill: 'Unfinished', style: 'info' },
  error: { pill: 'Failed', style: 'failed' },
  cancelled: { pill: 'Cancelled', style: '' },
};
let historyItems = [], historyRequest = 0, historyFilter = 'all';
/** Let go of the loaded history, including the paths its buttons hold on to. */
function releaseHistory() {
  historyRequest++;
  historyItems = [];
  $('#history-list').replaceChildren();
  $('#more-history').onclick = null;
  $('#act-earlier-section').hidden = true;
}
async function loadHistory() {
  const request = ++historyRequest;
  let items;
  try { items = await invoke('list_transfers') || []; }
  catch (_) {
    if (request === historyRequest) toast({ title: 'Could not load the history', kind: 'error', action: { label: 'Try again', onClick: loadHistory } });
    return;
  }
  if (request !== historyRequest || curPanel !== 'activity') return;
  historyItems = items.filter((t) => !live.has(t.id) && t.status !== 'active');
  renderHistory();
}
const isSend = (t) => String(t.direction || '').toLowerCase() === 'send';
const unfinished = (t) => t.status === 'interrupted' || t.status === 'error';
function historyActions(t) {
  const sources = t.sources?.length ? t.sources : t.source ? [t.source] : [];
  const actions = [];
  // The engine resumes under the same entry, with the files that were chosen;
  // only what is missing is downloaded.
  if (!isSend(t) && unfinished(t) && t.ticket && t.dest) actions.push({ label: 'Resume', cls: 'btn-ghost', onClick: () => resumeFromHistory(t) });
  if (isSend(t) && sources.length) actions.push({ label: t.status === 'done' ? 'Send again' : 'Try again', cls: 'btn-ghost', onClick: () => startSend(sources) });
  // The name it was sent with may be that of a file that was there before.
  if (!isSend(t) && t.status === 'done' && t.dest) {
    actions.push({ label: t.saved_as ? 'Show in folder' : 'Open folder', cls: 'btn-ghost', onClick: () => reveal(t.saved_as && joinPath(t.dest, t.saved_as), t.dest) });
  }
  return actions;
}
/** How much of it moved: all of it, or how far it got. */
function historyAmount(t) {
  if (t.status === 'done') return [fmtBytes(t.total_bytes), t.file_count > 1 && plural(t.file_count, 'file')].filter(Boolean).join(' · ');
  const got = Math.min(t.transferred || 0, t.total_bytes || 0);
  return got ? `${fmtBytes(got)} of ${fmtBytes(t.total_bytes)} arrived` : `${fmtBytes(t.total_bytes)}, nothing arrived`;
}
function historyRow(t) {
  const dir = isSend(t) ? 'send' : 'recv', name = t.name || 'transfer';
  const status = STATUS[t.status] || { pill: t.status || '', style: '' };
  const time = t.created_at ? fmtTime(t.created_at) : '';
  const amount = historyAmount(t);
  const row = actRow({ dir, name, onOpen: () => openDrawer(t),
    label: [name, isSend(t) ? 'sent' : 'received', status.pill, amount, time].filter(Boolean).join(', ') });
  row.querySelector('.js-meta').textContent = [time, amount].filter(Boolean).join(' · ');
  setPill(row.querySelector('.js-pill'), status.pill, status.style);
  actionButtons(row.querySelector('.js-actions'), historyActions(t));
  return row;
}
function renderHistory() {
  const query = $('#act-search').value.trim().toLowerCase();
  const items = historyItems.filter((t) => (historyFilter === 'all' || (historyFilter === 'open' ? unfinished(t) : isSend(t) === (historyFilter === 'send')))
    && (!query || String(t.name || '').toLowerCase().includes(query)));
  const list = $('#history-list'), more = $('#more-history');
  list.replaceChildren();
  $('#act-earlier-section').hidden = !historyItems.length;
  $('#act-none').hidden = !historyItems.length || items.length > 0;
  let cursor = 0, day = null, rows = null;
  const appendPage = () => {
    for (const t of items.slice(cursor, cursor + PAGE_SIZE)) {
      const label = t.created_at ? fmtDay(t.created_at) : 'Earlier';
      if (label !== day) {
        day = label;
        const head = document.createElement('h3'); head.className = 'label act-day'; head.textContent = label;
        rows = document.createElement('div'); rows.className = 'act-rows';
        list.append(head, rows);
      }
      rows.append(historyRow(t));
    }
    cursor += PAGE_SIZE;
    more.hidden = cursor >= items.length;
  };
  more.onclick = appendPage;
  appendPage();
  updateActivityEmpty();
}
$('#act-search').addEventListener('input', renderHistory);
$$('#act-filter [data-filter]').forEach((b) => b.addEventListener('click', () => {
  historyFilter = b.dataset.filter;
  $$('#act-filter [data-filter]').forEach((o) => {
    const on = o === b;
    o.classList.toggle('is-active', on);
    o.setAttribute('aria-checked', String(on));
    o.tabIndex = on ? 0 : -1;
  });
  renderHistory();
}));
$('#clear-history').addEventListener('click', async () => {
  const question = 'Clear the transfer history on this device? Files you received are not deleted, but unfinished ones can no longer be resumed.';
  const dialog = HAS_TAURI && TAURI.dialog;
  const yes = dialog?.ask
    ? await dialog.ask(question, { title: 'Clear history', kind: 'warning', okLabel: 'Clear', cancelLabel: 'Keep' }).catch(() => false)
    : window.confirm(question);
  if (!yes) return;
  try { await invoke('clear_transfers'); }
  catch (e) { toast({ title: 'Could not clear the history', sub: errorText(e), kind: 'error' }); return; }
  loadHistory();
});

/* ---- one entry, in full ---- */
function openDrawer(t) {
  const send = isSend(t), status = STATUS[t.status] || { pill: t.status, style: '' };
  const sources = t.sources?.length ? t.sources : t.source ? [t.source] : [];
  const when = (secs) => (secs ? `${fmtDay(secs)}, ${fmtTime(secs)}` : '');
  $('#drawer-kind').textContent = send ? 'Sent' : 'Received';
  $('#drawer-title').textContent = t.name || 'transfer';
  $('#drawer-sub').textContent = [t.file_count && plural(t.file_count, 'file'), fmtBytes(t.total_bytes)].filter(Boolean).join(' · ');
  setPill($('#drawer-pill'), status.pill || 'Done', status.pill ? status.style : 'done');
  $('#drawer-why').textContent = t.status === 'done' ? 'Every byte was checked on arrival.' : historyAmount(t);
  $('#drawer-facts').replaceChildren(...[
    ['Started', when(t.created_at)],
    ['Ended', t.updated_at > t.created_at ? when(t.updated_at) : ''],
    ['Saved to', t.dest], ['From', sources.length === 1 ? sources[0] : ''],
  ].flatMap(([k, v]) => {
    if (!v) return [];
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); showPath(dd, v, 60);
    return [dt, dd];
  }));
  $('#drawer-files-section').hidden = sources.length < 2;
  $('#drawer-files').replaceChildren(...sources.slice(0, sources.length < 2 ? 0 : PAGE_SIZE).map((p) => {
    const li = document.createElement('li'); li.className = 'file-row'; li.append(fileName(p.replace(/\\/g, '/')));
    li.firstElementChild.title = p;
    return li;
  }));
  const actions = historyActions(t).map((a, i) => ({ ...a, cls: i ? 'btn-ghost' : 'btn', onClick: () => { closeDrawer(); a.onClick(); } }));
  $('#drawer-actions').replaceChildren(...actions.map(makeAction));
  openSheet($('#drawer'), { focus: $('#drawer-close'), dismiss: closeDrawer });
}
function closeDrawer() { closeSheet($('#drawer')); }
$('#drawer-close').addEventListener('click', closeDrawer);

/* ============================== SEND TEXT ================================ */
function textStats() {
  const v = $('#text-body').value;
  const lines = v ? v.split(/\r?\n/).length : 0;
  $('#text-count').textContent = v ? `${plural(lines, 'line')} · ${fmtBytes(new TextEncoder().encode(v).length)}` : '';
  $('#text-send').disabled = v.trim().length === 0;
}
function openTextSheet(text = '') {
  $('#text-body').value = text;
  textStats();
  openSheet($('#sheet-text'), { focus: $('#text-body'), dismiss: closeTextSheet });
}
function closeTextSheet() { $('#text-body').value = ''; closeSheet($('#sheet-text')); }
async function sendText() {
  const text = $('#text-body').value;
  if (!text.trim()) return;
  const btn = $('#text-send'); btn.disabled = true;
  try {
    // Text is not a second protocol: it becomes a small file and takes the
    // ordinary send path, code and all.
    const path = await invoke('write_text_file', { text });
    closeTextSheet();
    startSend(path);
  } catch (e) {
    btn.disabled = false;
    toast({ title: 'Could not send the text', sub: errorText(e), kind: 'error' });
  }
}
$('#text-body').addEventListener('input', textStats);
$('#text-body').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendText(); } });
$('#text-close').addEventListener('click', closeTextSheet);
$('#text-cancel').addEventListener('click', closeTextSheet);
$('#text-clipboard').addEventListener('click', async () => {
  const box = $('#text-body');
  try { box.setRangeText(await navigator.clipboard.readText(), box.selectionStart, box.selectionEnd, 'end'); textStats(); } catch (_) {}
  box.focus();
});
$('#text-send').addEventListener('click', sendText);

/* ============================ PASTE ANYWHERE =============================
   A code opens its preview, files and pictures are sent, other text opens
   Send text. The clipboard is only read when someone pastes.
   ------------------------------------------------------------------------ */
document.addEventListener('paste', async (e) => {
  if (anyModalOpen() || e.target.closest?.('input, textarea')) return;
  e.preventDefault();
  const text = e.clipboardData?.getData('text') || '';
  try {
    const files = await pastedFiles(e);
    if (files.length) { startSend(files); return; }
  } catch (err) { toast({ title: 'Could not paste this', sub: errorText(err), kind: 'error' }); return; }
  if (!text.trim() || anyModalOpen()) return;
  if (!await openText(text) && !anyModalOpen()) openTextSheet(text);
});

/* ============================= DROP ANYWHERE ============================= */
let dropTarget = null;
function openDropOverlay() {
  ident.end(true);
  const devices = [...nearby.devices.values()].filter((d) => !asks.has(d.endpointId)).slice(0, 6);
  $('#drop-devices').hidden = !devices.length;
  $('#drop-device-list').replaceChildren(...devices.map((d) => {
    const li = document.createElement('li');
    li.className = 'drop-device';
    li.dataset.eid = d.endpointId;
    li.innerHTML = OS_ICON[knownOs(d.os)] || icon(DESKTOP);
    const name = document.createElement('span'); name.textContent = d.name || 'Dropwire device';
    li.append(name);
    return li;
  }));
  $('#drop-overlay').hidden = false;
}
function aimDrop(position) {
  // Positions come in physical pixels.
  const k = window.devicePixelRatio || 1;
  const el = position && document.elementFromPoint(position.x / k, position.y / k)?.closest('.drop-device, .drop-zone');
  dropTarget = el?.dataset.eid || null;
  $$('.drop-device, .drop-zone').forEach((x) => x.classList.toggle('aim', x === (el || $('#drop-here'))));
}
function closeDropOverlay() { $('#drop-overlay').hidden = true; dropTarget = null; }
function onDrag({ type, position, paths }) {
  if (anyModalOpen()) { closeDropOverlay(); return; }
  if (type === 'enter' || type === 'over') {
    if ($('#drop-overlay').hidden) openDropOverlay();
    aimDrop(position);
  } else if (type === 'drop') {
    if (position && !$('#drop-overlay').hidden) aimDrop(position);
    const device = nearby.devices.get(dropTarget);
    closeDropOverlay();
    if (paths?.length) startSend(paths, device);
  } else closeDropOverlay();
}
if (HAS_TAURI && TAURI.webview?.getCurrentWebview) {
  TAURI.webview.getCurrentWebview().onDragDropEvent((ev) => onDrag(ev.payload)).catch(() => {});
}

/* =============================== SHORTCUTS =============================== */
const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const keyText = (keys) => keys.replace(/mod\+/g, MOD).replace(/Shift\+/g, IS_MAC ? '⇧' : 'Shift+');
$$('[data-keys]').forEach((el) => {
  const keys = el.dataset.keys;
  el.title = keys.includes('(') ? keyText(keys) : `${el.textContent.trim().replace(/\d+$/, '')} (${keyText(keys)})`;
});
$('#shortcuts').replaceChildren(...[
  ['mod+V', 'Paste a message, text, files or a picture'],
  ['mod+O', 'Choose files'], ['mod+Shift+O', 'Choose a folder'],
  ['mod+1 … 4', 'Switch between the tabs'], ['mod+F', 'Search in Activity'],
  ['mod+,', 'Settings'], ['Esc', 'Close what is open'],
].flatMap(([keys, what]) => {
  const dt = document.createElement('dt'); const kbd = document.createElement('kbd'); kbd.textContent = keyText(keys); dt.append(kbd);
  const dd = document.createElement('dd'); dd.textContent = what;
  return [dt, dd];
}));
document.addEventListener('keydown', (e) => {
  if (!(IS_MAC ? e.metaKey : e.ctrlKey) || e.altKey || anyModalOpen()) return;
  const key = e.key.toLowerCase();
  const tab = ['send', 'receive', 'activity', 'about'][Number(key) - 1];
  if (key === ',') openSettings();
  else if (key === 'o') pickAndSend(e.shiftKey);
  else if (key === 'f') { showPanel('activity'); requestAnimationFrame(() => $('#act-search').focus()); }
  else if (tab && !e.shiftKey) { showPanel(tab); $(`#tab-${tab}`).focus(); }
  else return;
  e.preventDefault();
});

/* ===================== NEARBY: discovery + two-sided consent =============
   Being discoverable never means being reachable: every transfer needs BOTH
   sides to confirm. With the switch off, this device is invisible.
   ------------------------------------------------------------------------ */
const nearby = { on: true, started: false, devices: new Map(), poll: null, session: 0 };
const asks = new Map(); // endpointId -> {send, device, offerId}: who is being asked what
const askOf = (send) => [...asks.values()].find((a) => a.send === send);
let myCode = '';

function syncNearbySwitch(on) {
  ['#nearby-toggle', '#nearby-toggle-2'].forEach((s) => $(s).setAttribute('aria-checked', String(on)));
}
function nearbyStatus(text) { const el = $('#nearby-status'); if (el.textContent !== text) el.textContent = text; }
function deviceTile(eid) {
  const li = fromTemplate('tpl-device');
  li.dataset.eid = eid;
  li.firstElementChild.addEventListener('click', () => { const d = nearby.devices.get(eid) || asks.get(eid)?.device; if (d) tapDevice(d); });
  return li;
}
let devicesDue = false;
function scheduleDevices() {
  if (devicesDue) return;
  devicesDue = true;
  queueMicrotask(() => { devicesDue = false; renderDevices(); });
}
/** Every tile says what a tap does right now. */
function renderDevices() {
  const list = $('#nearby-devices');
  const shown = new Map(nearby.devices);
  // Someone who is being asked stays, even if their network blinks.
  for (const [eid, a] of asks) if (!shown.has(eid)) shown.set(eid, a.device);
  const tiles = new Map([...list.children].map((li) => [li.dataset.eid, li]));
  for (const [eid, li] of tiles) if (!shown.has(eid)) li.remove();
  const waiting = waitingSends();
  const what = !waiting.length ? 'Send files' : waiting.length === 1 ? 'Send it' : 'Send…';
  const says = waiting.length === 1 ? `Send “${waiting[0].name}”` : what;
  for (const [eid, d] of shown) {
    let li = tiles.get(eid);
    if (!li) { li = deviceTile(eid); list.append(li); }
    const asked = asks.has(eid);
    const name = d.name || 'Dropwire device', os = knownOs(d.os), act = asked ? 'Take back' : says;
    const version = JSON.stringify([name, os, d.fingerprint, act]);
    if (li.dataset.version === version) continue;
    li.dataset.version = version;
    li.querySelector('.js-icon').innerHTML = OS_ICON[os] || icon(DESKTOP);
    const n = li.querySelector('.js-name'); n.textContent = name; n.title = name;
    li.querySelector('.js-os').textContent = asked ? 'Waiting for an answer' : OS_LABEL[os] || '';
    li.querySelector('.js-fp').textContent = asked ? '' : d.fingerprint || '';
    li.querySelector('.js-fp').title = 'Pairing code. It is the same on their screen.';
    li.querySelector('.js-act').textContent = asked ? act : what;
    const tile = li.firstElementChild;
    tile.title = act;
    tile.classList.toggle('asked', asked);
    tile.setAttribute('aria-label', `${name}${OS_LABEL[os] ? `, ${OS_LABEL[os]}` : ''}, pairing code ${d.fingerprint || 'unknown'}. ${asked ? 'Waiting for an answer. Take back' : act}`);
  }
  const empty = $('#nearby-empty');
  if (list.hidden === shown.size > 0) { list.hidden = !shown.size; empty.hidden = shown.size > 0; }
  const hint = nearby.on ? 'Open Dropwire on another computer in this network and it shows up here.'
    : 'Turn this on to find other computers in this network.';
  if (empty.textContent !== hint) empty.textContent = hint;
}
// Scheduled from completion, never on an interval. An answer from an earlier
// session must not fill the list again after sharing is off.
async function nearbyPoll(session) {
  try {
    const found = await invoke('nearby_list') || [];
    if (session !== nearby.session) return;
    nearby.devices = new Map(found.map((d) => [d.endpointId, d]));
    nearbyStatus(nearby.devices.size ? `${nearby.devices.size} on this network` : 'Looking on this network…');
  } catch (_) {
    if (session !== nearby.session) return;
    nearby.devices.clear();
    nearbyStatus('Could not look for devices. Trying again…');
  }
  renderDevices();
  nearby.poll = setTimeout(() => nearbyPoll(session), 2500);
}
async function changeNearby(on, persist = false) {
  const toggles = [$('#nearby-toggle'), $('#nearby-toggle-2')];
  toggles.forEach((b) => { b.disabled = true; });
  try {
    if (on) await invoke('nearby_start');
    else if (nearby.started) await invoke('nearby_stop');
    nearby.started = nearby.on = on;
    clearTimeout(nearby.poll);
    const session = ++nearby.session;
    nearby.devices.clear();
    if (on) nearbyPoll(session); else nearbyStatus('Sharing is off');
    if (persist && await setPref('nearbyOn', on)) localStorage.setItem('dropwire-nearby', on ? 'on' : 'off');
  } catch (e) {
    nearby.on = nearby.started;
    nearbyStatus(on ? 'Not available' : 'Sharing may still be on');
    toast({ title: on ? 'Could not start nearby sharing' : 'Could not stop nearby sharing', sub: errorText(e), kind: 'error' });
  } finally {
    syncNearbySwitch(nearby.on);
    renderDevices();
    toggles.forEach((b) => { b.disabled = false; });
  }
}
['#nearby-toggle', '#nearby-toggle-2'].forEach((s) => $(s).addEventListener('click', () => changeNearby(!nearby.started, true)));

/* ---- asking a device ---- */
async function tapDevice(device) {
  const ask = asks.get(device.endpointId);
  if (ask) { takeBack(ask.send); return; }
  const waiting = waitingSends();
  if (waiting.length > 1) { chooseFor(device, waiting); return; }
  if (waiting.length) { offerTo(waiting[0], device); return; }
  startSend(await pickPaths(false), device);
}
/** Several codes are waiting: which one is it? */
function chooseFor(device, waiting) {
  const close = () => closeSheet($('#sheet-choose'));
  $('#choose-title').textContent = `Send to ${device.name || 'this device'}`;
  $('#choose-list').replaceChildren(...[
    ...waiting.map((send) => ({ name: send.name, sub: send.ui.sub.textContent, go: () => { if (send.phase === 'ready') offerTo(send, device); } })),
    { name: 'Something else…', sub: 'Choose files', go: async () => startSend(await pickPaths(false), device) },
  ].map(({ name, sub, go }) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'choice';
    const n = document.createElement('span'); n.className = 'choice-name'; n.textContent = name;
    const s = document.createElement('span'); s.className = 'choice-sub'; s.textContent = sub;
    b.append(n, s);
    b.addEventListener('click', () => { close(); go(); });
    return b;
  }));
  openSheet($('#sheet-choose'), { focus: $('#choose-list button'), dismiss: close });
}
$('#choose-close').addEventListener('click', () => topSheet()?.dismiss());

function dropAsk(send) {
  for (const [eid, a] of asks) if (a.send === send) asks.delete(eid);
  scheduleDevices();
}
function takeBack(send) {
  const ask = askOf(send);
  if (!ask) return;
  ask.takenBack = true;
  send.device = null;
  // Asked already: the engine tells them, and says when it is done.
  if (ask.offerId) invoke('nearby_cancel_offer', { offerId: ask.offerId }).catch(() => {});
  else if (send.phase !== 'asking') { dropAsk(send); send.to(send.phase, ''); }
}
function offerTo(send, device) {
  const eid = device.endpointId, who = device.name || 'the device';
  const ask = { send, device, offerId: null, takenBack: false };
  asks.set(eid, ask);
  send.device = device;
  send.to('asking', `Asking ${who}. Their pairing code is ${device.fingerprint || 'not known'}${myCode ? `, yours is ${myCode}` : ''}.`);
  const settle = (status, urgent) => {
    if (asks.get(eid) === ask) asks.delete(eid);
    scheduleDevices();
    send.device = null;
    if (!send.ended && send.phase === 'asking') send.to('ready', status, urgent);
  };
  const channel = makeChannel();
  channel.onmessage = (u) => {
    switch (u.kind) {
      case 'accepted':
        if (asks.get(eid) === ask) asks.delete(eid);
        scheduleDevices();
        if (send.ended) return;
        // Remembered only once the transfer is complete.
        send.peer = { ...device, name: u.name || device.name };
        if (send.phase === 'asking') send.to('asking', `${send.peerName || 'They'} said yes and can see the file list now.`);
        else send.nameEnds();
        break;
      case 'declined': settle(u.unseen ? `${who} is not taking requests right now. The code still works.` : `${who} declined. The code still works for someone else.`, true); break;
      case 'failed': settle(`${u.reason || `${who} could not be reached.`} The code still works.`, true); break;
      case 'withdrawn': settle('Taken back. The code still works.'); break;
    }
  };
  invoke('nearby_offer', { endpointId: eid, transferId: send.id, onUpdate: channel }).then((offerId) => {
    ask.offerId = offerId;
    if (ask.takenBack || send.ended) invoke('nearby_cancel_offer', { offerId }).catch(() => {});
  }).catch((e) => settle(errorText(e) || 'Could not ask this device.', true));
}

/* ---- being asked ---- */
const OFFER_TTL_MS = 112000; // just inside the sender's 115s self-decline
const offers = { queue: [], known: new Set(), now: null, held: false, expiry: null, countdown: null };
function enqueueOffer(offer) {
  if (!offer?.offerId || offers.known.has(offer.offerId)) return;
  offers.known.add(offer.offerId);
  offers.queue.push(offer);
  showNextOffer();
}
function showNextOffer() {
  if (offers.now || offers.held || anyModalOpen()) return;
  const next = offers.queue.shift();
  if (!next) return;
  showOffer(next);
  // Known devices still wait their turn and never bypass the file preview.
  if (PREFS.skipCodeForTrusted && isTrusted(next.fromEndpointId)) $('#offer-accept').click();
}
function showOffer(offer) {
  offers.now = offer;
  // It needs a decision: say so on the tray icon too.
  trayHeld = true; clearTimeout(trayHoldTimer); setTrayState('attention');
  const who = offer.deviceName || 'A nearby device';
  notify({ title: `${who} wants to send you files`, sub: `${plural(offer.fileCount || 0, 'file')} · ${fmtBytes(offer.totalBytes)}`, kind: 'offer' });
  $('#offer-device').textContent = who;
  $('#offer-count').textContent = plural(offer.fileCount || 0, 'file');
  $('#offer-size').textContent = fmtBytes(offer.totalBytes);
  $('#offer-fp').textContent = offer.fingerprint || '···';
  $('#offer-my-fp').textContent = myCode || '···';
  $('#offer-note').textContent = 'Next you see the list of files. Nothing is saved before you say so.';
  const accept = $('#offer-accept'); accept.disabled = false; accept.textContent = 'See the files';
  offers.expiry = setTimeout(() => endOffer(offer, 'This request ran out. Ask them to send it again.'), OFFER_TTL_MS);
  const until = now() + OFFER_TTL_MS / 1000;
  const tick = () => {
    const left = Math.max(0, Math.round(until - now()));
    $('#offer-countdown').textContent = `Declines by itself in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  };
  tick();
  offers.countdown = setInterval(tick, 1000);
  openSheet($('#nearby-offer-modal'), { focus: $('#offer-decline'), dismiss: () => $('#offer-decline').click() });
}
/** It is over without an answer from here: say why, then leave. */
function endOffer(offer, why) {
  if (offers.now !== offer) return;
  clearInterval(offers.countdown);
  $('#offer-note').textContent = why;
  $('#offer-countdown').textContent = '';
  $('#offer-accept').disabled = true;
  setTimeout(() => { if (offers.now === offer) closeOffer(); }, 2200);
}
function closeOffer() {
  clearTimeout(offers.expiry);
  clearInterval(offers.countdown);
  offers.known.delete(offers.now?.offerId);
  offers.now = null;
  trayHeld = false;
  setTrayState(trayAtRest());
  closeSheet($('#nearby-offer-modal'));
}
$('#offer-accept').addEventListener('click', async () => {
  const offer = offers.now;
  if (!offer) return;
  const accept = $('#offer-accept');
  accept.disabled = true; accept.textContent = 'Connecting…';
  try { await invoke('nearby_respond', { offerId: offer.offerId, accept: true }); }
  catch (_) { accept.textContent = 'See the files'; endOffer(offer, 'This request is no longer open. Ask them to send it again.'); return; }
  if (offers.now !== offer) return;
  offers.held = true;
  closeOffer();
  // The same verified preview as with a code: names and sizes come from the
  // manifest the code commits to, not from the sender's claim in the offer.
  openPreview(offer.ticket, recvDest || PREFS.destDir || DEFAULT_DEST,
    { endpointId: offer.fromEndpointId, name: offer.deviceName, fingerprint: offer.fingerprint, os: nearby.devices.get(offer.fromEndpointId)?.os });
  offers.held = false;
});
$('#offer-decline').addEventListener('click', () => {
  const offer = offers.now;
  if (!offer) return;
  closeOffer();
  // Tell them at once instead of letting them wait out the timer.
  invoke('nearby_respond', { offerId: offer.offerId, accept: false }).catch(() => {});
});
/** The sender took it back, or it ran out, before it was answered here. */
function withdrawOffer(offerId) {
  if (!offerId) return;
  offers.queue = offers.queue.filter((o) => o.offerId !== offerId);
  if (offers.now?.offerId === offerId) endOffer(offers.now, 'They took this request back.');
  else offers.known.delete(offerId);
}
listen('nearby-offer', enqueueOffer);
listen('nearby-offer-withdrawn', (p) => withdrawOffer(p?.offerId));

/* ============================= FIRST RUN =================================
   Owns the window until it is done. Nothing touches the network from these
   screens: the name and preferences are written first, then the app starts.
   ------------------------------------------------------------------------ */
function showOnboarding(step) {
  $('#onboarding').classList.remove('hidden');
  $$('.onboard-step').forEach((el) => {
    const on = el.id === 'onboard-' + step;
    el.classList.toggle('is-active', on);
    el.hidden = !on;
  });
  $('.stage').inert = $('.statusbar').inert = true;
  syncHeader();
  $(step === 2 ? '#onboard-name' : '#onboard-start').focus();
}
function hideOnboarding() {
  $('#onboarding').classList.add('hidden');
  syncSheets();
  syncHeader();
  $('.nav .is-active').focus();
  showNextOffer();
  sendOpenedFiles();
}
$('#onboard-start').addEventListener('click', () => showOnboarding(2));
$('#onboard-name').addEventListener('input', () => $('#onboard-name').closest('.code-field').classList.remove('bad'));
$('#onboard-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#onboard-finish').click(); } });
$('#onboard-back').addEventListener('click', () => showOnboarding(1));
$('#onboard-nearby').addEventListener('click', (e) => {
  const b = e.currentTarget;
  b.setAttribute('aria-checked', String(b.getAttribute('aria-checked') !== 'true'));
});
$('#onboard-dest-change').addEventListener('click', async () => {
  const dir = await pickFolder();
  if (dir) showPath($('#onboard-dest'), dir, 34);
});
$('#onboard-finish').addEventListener('click', async () => {
  const btn = $('#onboard-finish'); btn.disabled = true;
  const name = $('#onboard-name').value.trim();
  const on = $('#onboard-nearby').getAttribute('aria-checked') === 'true';
  const dest = $('#onboard-dest').title;
  // Each choice is saved on its own, so one refusal cannot skip the others,
  // and a name the engine refuses keeps setup open to fix it.
  if (!await setPref('nearbyOn', on) || (dest && !await setPref('destDir', dest))) { btn.disabled = false; return; }
  if (name) {
    try { PREFS = await invoke('set_device_name', { name }) || PREFS; }
    catch (e) {
      $('#onboard-name').closest('.code-field').classList.add('bad');
      toast({ title: 'That name cannot be used', sub: errorText(e), kind: 'error' });
      $('#onboard-name').focus();
      btn.disabled = false;
      return;
    }
  }
  if (!await setPref('onboarded', true)) { btn.disabled = false; return; }
  hideOnboarding();
  applyPrefsToUi();
  changeNearby(PREFS.nearbyOn);
  btn.disabled = false;
});

/* ================================= start ================================= */
function applyPrefsToUi() {
  const dest = PREFS.destDir || DEFAULT_DEST;
  if (dest) { showPath($('#default-folder-label'), dest, 36); setDest(dest); }
  if (PREFS.deviceName) showDeviceName(PREFS.deviceName);
  applyTheme(PREFS.theme || 'auto');
  syncSwitches();
  renderTrusted();
}
/** Files the app was opened with, or that "Send to" handed over. */
async function sendOpenedFiles() {
  if (setupOpen()) return; // collected again when setup is done
  try { startSend(await invoke('take_opened_with') || []); } catch (_) {}
}

(async function init() {
  await loadPrefs();
  initNotifications();
  const [dest, version, endpoint, name, code] = await Promise.all(
    ['default_dest_dir', 'app_version', 'my_endpoint_id', 'device_name', 'my_fingerprint']
      .map((cmd) => invoke(cmd).catch(() => null)));
  DEFAULT_DEST = dest;
  myCode = code || '';
  applyPrefsToUi();
  if (version) ['#app-version', '#app-version-2'].forEach((s) => { $(s).textContent = 'v' + version; });
  engineReady = !!endpoint;
  $('#endpoint-id').textContent = endpoint ? `${endpoint.slice(0, 8)}…${endpoint.slice(-8)}` : 'Not available';
  $('#endpoint-id').title = endpoint || '';
  $('#copy-id').disabled = !endpoint;
  if (name) showDeviceName(name);
  if (code) $('#set-fp').textContent = code;

  if (!HAS_TAURI) {
    // The static page is useful for looking at the layout without the shell.
    nearby.on = false;
    syncNearbySwitch(false);
    nearbyStatus('Desktop app required');
  } else if (!PREFS.onboarded) {
    $$('.onboard-ver').forEach((el) => { el.textContent = version ? 'v' + version : ''; });
    $('#onboard-name').value = name || '';
    $('#onboard-fp').textContent = code || '—';
    $('#onboard-nearby').setAttribute('aria-checked', String(PREFS.nearbyOn));
    showPath($('#onboard-dest'), PREFS.destDir || DEFAULT_DEST || '', 34);
    showOnboarding(1);
  } else changeNearby(PREFS.nearbyOn);
  renderDevices();
  renderActivityLive();

  // The tray panel hands work to the window that owns the transfers.
  listen('tray-send', (paths) => startSend(paths));
  listen('tray-code', async (text) => {
    if (anyModalOpen()) { toast({ title: 'Close the open dialog first', sub: 'Then paste the code again.', kind: 'warn' }); return; }
    if (!await openText(String(text || ''))) { showPanel('receive'); codeError('There is no code in this. Paste the message you got from the sender.'); }
  });
  listen('opened-with', sendOpenedFiles);
  sendOpenedFiles();
})();
