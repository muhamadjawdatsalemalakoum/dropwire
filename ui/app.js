/* Dropwire desktop app
 *
 * Talks to the shell only through the commands registered in
 * src-tauri/src/lib.rs (start_send takes a list of paths; nearby_offer names
 * the transfer it offers; resume_transfer resumes a receive from history) and
 * the Progress / OfferUpdate events the engine streams back. Receive commands
 * fail with {kind, message}; the message is written to be shown as it is.
 */

const TAURI = window.__TAURI__;
const HAS_TAURI = !!(TAURI && TAURI.core);
const invoke = HAS_TAURI ? TAURI.core.invoke : async () => { throw new Error('Run inside the Dropwire app.'); };
const makeChannel = () => (HAS_TAURI ? new TAURI.core.Channel() : { onmessage: null });
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const canAnim = !RM && typeof Element.prototype.animate === 'function';
const EASE_OUT = 'cubic-bezier(.22,1,.36,1)';
const EASE_POP = 'cubic-bezier(.34,1.2,.5,1)';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function fmtBytes(n) {
  if (n == null) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

/* ========================= frameless window chrome ======================== */
const appWindow = (HAS_TAURI && TAURI.window && TAURI.window.getCurrentWindow) ? TAURI.window.getCurrentWindow() : null;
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

/* ============================== navigation ===============================
   Keep the header legible when the landscape gives way to live transfers.
   ------------------------------------------------------------------------ */
let curPanel = 'send';
function syncHeader() {
  const setup = !$('#onboarding').classList.contains('hidden');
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
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $$('.panel').forEach((p) => {
    const on = p.id === 'panel-' + name;
    p.classList.toggle('is-active', on);
    p.hidden = !on;
  });
  if (name === 'activity') { renderActivityLive(); loadHistory(); }
  else {
    // Release any paged history, including the source paths captured by row actions.
    historyRequest++;
    $('#history-list').replaceChildren();
    $('#more-history').onclick = null;
    $('#act-earlier-section').hidden = true;
  }
}
$$('.seg-btn[data-panel]').forEach((b) => b.addEventListener('click', () => showPanel(b.dataset.panel)));
$$('[data-goto]').forEach((b) => b.addEventListener('click', () => showPanel(b.dataset.goto)));

$('.nav').addEventListener('keydown', (e) => {
  const tabs = $$('.nav [role=tab]');
  const i = tabs.indexOf(e.target);
  const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length,
    ArrowDown: (i + 1) % tabs.length, ArrowUp: (i + tabs.length - 1) % tabs.length,
    Home: 0, End: tabs.length - 1 }[e.key];
  if (i < 0 || next == null) return;
  e.preventDefault();
  tabs[next].click();
  tabs[next].focus();
});

/* ================================ theme ================================== */
const lightScheme = matchMedia('(prefers-color-scheme: light)');
let themeMode;
lightScheme.addEventListener?.('change', () => { if (themeMode === 'auto') applyTheme('auto'); });
function applyTheme(mode) {
  themeMode = mode;
  const resolved = mode === 'auto' ? (lightScheme.matches ? 'light' : 'dark') : mode;
  document.documentElement.setAttribute('data-theme', resolved);
  if (TAURI?.event?.emit) TAURI.event.emit('ui-theme', mode).catch(() => {});
  $$('#theme-toggle .seg-btn').forEach((b) => {
    const on = b.dataset.themeSet === mode;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
}
(function initTheme() {
  applyTheme(localStorage.getItem('dropwire-theme') || 'auto');
  $('#quick-theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    $('[data-theme-set="' + next + '"]').click();
  });
  $$('#theme-toggle .seg-btn').forEach((b) => b.addEventListener('click', () => {
    const m = b.dataset.themeSet;
    if (!HAS_TAURI) { applyTheme(m); return; }
    setPref('theme', m).then((ok) => {
      if (ok) { localStorage.setItem('dropwire-theme', m); applyTheme(m); }
    });
  }));
})();

/* ========================= persisted settings ============================
   The shell owns these now (settings.json next to the engine data), so a
   rename, a destination or a trusted device survives a restart and is visible
   to every window, not just this webview's localStorage.
   ------------------------------------------------------------------------ */
let PREFS = {
  onboarded: false, deviceName: null, destDir: null, nearbyOn: true, theme: 'auto',
  trusted: [], skipCodeForTrusted: false, trayOnClose: true, startAtLogin: false,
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
    toast({ title: 'Could not save setting', sub: String(e), kind: 'error' });
    return false;
  }
}
const isTrusted = (eid) => !!eid && PREFS.trusted.some((t) => t.endpointId === eid);
/* A device is remembered after a transfer completes. Trust grants nothing on
   its own: the peer still confirms, and the verified preview still gates us. */
async function rememberDevice(dev) {
  if (!dev || !dev.endpointId) return;
  try {
    PREFS = await invoke('trust_remember', { device: {
      endpointId: dev.endpointId, name: dev.name || 'Device',
      os: dev.os || null, fingerprint: dev.fingerprint || '',
    } });
    renderTrusted();
  } catch (e) { console.warn(e); }
}

/* ============================ settings sheet ============================= */
let settingsLastFocus = null;
function openSettings() {
  settingsLastFocus = document.activeElement;
  $('#sheet-settings').classList.remove('hidden');
  invoke('my_fingerprint').then((fp) => { $('#set-fp').textContent = fp; }).catch(() => {});
  loadPrefs().then(() => { renderTrusted(); syncSettingSwitches(); });
  $('#settings-close').focus();
}
function closeSettings() {
  endRename();
  $('#sheet-settings').classList.add('hidden');
  if (settingsLastFocus && settingsLastFocus.focus) settingsLastFocus.focus();
  showNextOffer();
}
function renderTrusted() {
  const list = $('#trusted-list');
  if (!list) return;
  list.innerHTML = '';
  const items = PREFS.trusted || [];
  $('#trusted-intro').textContent = items.length
    ? `${items.length} remembered. Trust never grants access on its own: they still confirm on their side, and you still see the file list before anything is saved.`
    : 'No devices remembered yet. A device is remembered after a transfer with it completes.';
  items.forEach((t) => {
    const row = document.getElementById('tpl-trusted').content.firstElementChild.cloneNode(true);
    const n = row.querySelector('.js-name'); n.textContent = t.name || 'Device'; n.title = t.name || '';
    const os = (t.os || '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(OS_LABEL, os)) {
      const b = row.querySelector('.js-os'); b.textContent = OS_LABEL[os]; b.classList.remove('hidden');
      row.querySelector('.js-icon').innerHTML = OS_ICON[os];
    }
    const bits = [];
    if (t.fingerprint) bits.push(t.fingerprint);
    bits.push(`${t.transfers || 0} transfer${(t.transfers || 0) === 1 ? '' : 's'}`);
    if (t.lastSeen) bits.push('last ' + new Date(t.lastSeen * 1000).toLocaleString());
    row.querySelector('.js-meta').textContent = bits.join(' \u00b7 ');
    row.querySelector('.js-forget').addEventListener('click', async () => {
      try { PREFS = await invoke('trust_forget', { endpointId: t.endpointId }); renderTrusted(); }
      catch (e) { console.warn(e); }
    });
    list.appendChild(row);
  });
}
function syncSettingSwitches() {
  const set = (sel, on) => { const el = $(sel); if (el) el.setAttribute('aria-checked', on ? 'true' : 'false'); };
  set('#skip-code-toggle', PREFS.skipCodeForTrusted);
  set('#tray-close-toggle', PREFS.trayOnClose);
  set('#start-login-toggle', PREFS.startAtLogin);
}
[['#skip-code-toggle', 'skipCodeForTrusted'], ['#tray-close-toggle', 'trayOnClose'], ['#start-login-toggle', 'startAtLogin']]
  .forEach(([sel, key]) => {
    const el = $(sel);
    if (el) el.addEventListener('click', async () => {
      // A switch that did not change must say so; "Start at login" can fail
      // when the system refuses the startup entry.
      try { PREFS = await invoke('set_pref', { key, value: !PREFS[key] }); }
      catch (e) { toast({ title: 'That setting did not change', sub: String(e), kind: 'error' }); }
      syncSettingSwitches();
    });
  });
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
async function commitRename() {
  const next = renameInput ? renameInput.value.trim() : '';
  if (!next) { endRename(); return; }
  try {
    PREFS = await invoke('set_device_name', { name: next });
    const n = PREFS.deviceName || next;
    $('#set-device-name').textContent = n;
    $('#device-name').textContent = n;
    endRename();
  } catch (e) {
    toast({ title: 'That name was not saved', sub: String((e && e.message) || e), kind: 'error' });
    if (renameInput) renameInput.focus();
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
  field.appendChild(renameInput);
  shown.classList.add('hidden');
  shown.after(field);
  $('#rename-device').textContent = 'Save';
  renameInput.focus(); renameInput.select();
});
$('#open-settings').addEventListener('click', openSettings);
$('#settings-close').addEventListener('click', closeSettings);
$('#settings-about').addEventListener('click', () => {
  showPanel('about');
  settingsLastFocus = $('#tab-about');
  closeSettings();
});
$('#sheet-settings').addEventListener('click', (e) => { if (e.target.id === 'sheet-settings') closeSettings(); });
document.addEventListener('keydown', (e) => {
  if (!anyModalOpen() && e.key === ',' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); openSettings(); }
});

/* ====================== notifications and toasts ========================
   The design allows exactly three notifying events: a transfer completed, an
   offer that arrived while the window was hidden, and a failure that needs a
   decision. Progress never notifies. The OS notification is fire-and-forget,
   so anything actionable is mirrored as an in-app toast that keeps the button.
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
    const [vis, foc] = await Promise.all([appWindow.isVisible(), appWindow.isFocused()]);
    return !vis || !foc;
  } catch (_) { return false; }
}
function toast({ title, sub, kind, action }) {
  const el = document.getElementById('tpl-toast').content.firstElementChild.cloneNode(true);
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
  const close = () => { if (el.isConnected) el.remove(); };
  el.querySelector('.js-close').addEventListener('click', close);
  const stack = $('#toasts');
  stack.appendChild(el);
  while (stack.childElementCount > 3) stack.firstElementChild.remove();
  // A toast with an action waits longer: it is asking for something.
  setTimeout(close, action ? 12000 : 6000);
}
/* Show a folder in the file manager. One that was moved or deleted says so
   instead of silently doing nothing. */
function revealFolder(path) {
  if (!path) return;
  invoke('reveal_path', { path })
    .catch((e) => toast({ title: 'Could not open the folder', sub: String(e), kind: 'error' }));
}
/** One of the three allowed events. `action` stays reachable via the toast. */
async function notify({ title, sub, kind, action, always }) {
  // A visible offer already has its own dialog. A second prompt can cover
  // the accept button, especially at the minimum window height.
  if (kind !== 'warn') toast({ title, sub, kind, action });
  if (!notifApi || !notifAllowed) return;
  if (!always && !(await windowIsAway())) return;
  try { notifApi.sendNotification({ title, body: sub || '' }); } catch (_) {}
}

/* ============================== status bar =============================== */
function setStatus(text, kind) {
  const t = $('#status-text'), d = $('#status-dot');
  if (t) t.textContent = text;
  if (d) { d.classList.remove('up', 'warn'); if (kind) d.classList.add(kind); }
}

/* ============================== the wire ================================= */
function firePulse(svg) {
  if (!canAnim || !svg) return;
  const p = svg.querySelector('.w-pulse');
  if (p) p.animate([{ strokeDashoffset: 1, opacity: 1 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 460, easing: EASE_OUT });
}
function igniteNode(svg, sel) {
  if (!svg) return;
  const node = svg.querySelector(sel);
  if (node) {
    node.classList.add('live');
    if (canAnim) node.animate([{ opacity: .3 }, { opacity: 1 }], { duration: 380, easing: EASE_OUT });
  }
  svg.classList.add('live');
  firePulse(svg);
}
function doneSpark(svg) {
  if (!svg) return;
  svg.classList.add('done'); svg.classList.remove('live', 'connecting');
  svg.querySelectorAll('.w-node').forEach((n) => n.classList.add('done', 'live'));
  if (!canAnim) return;
  const spark = svg.querySelector('.w-spark');
  if (spark) {
    spark.style.stroke = 'var(--success)';
    spark.animate([{ r: '8px', opacity: .9 }, { r: '34px', opacity: 0 }], { duration: 640, easing: EASE_OUT });
  }
}
function setBar(fill, svg, pctEl, done, total) {
  const p = total > 0 ? Math.min(1, done / total) : 0;
  if (fill) fill.style.strokeDashoffset = String(1 - p);
  if (pctEl) pctEl.textContent = Math.round(p * 100) + '%';
  return p;
}
// The route pill never hides a relay: it states the trade-off in words.
function setRoute(el, route) {
  if (!el || !route) return;
  if (el.dataset.route === route) return;
  el.dataset.route = route;
  const label = route === 'direct' ? 'direct'
    : route === 'relayed' ? 'relayed · a bit slower'
    : route === 'resuming' ? 'resuming' : 'connected';
  el.textContent = label;
  el.className = 'pill js-route ' + (route === 'direct' ? 'direct'
    : route === 'relayed' ? 'relayed' : route === 'resuming' ? 'resuming' : '');
  el.setAttribute('aria-label', 'Connection: ' + label);
}
function removeCard(card) {
  if (!card || card.dataset.removing) return;
  card.dataset.removing = 'true';
  const done = () => { card.remove(); syncLiveState(); };
  if (canAnim) {
    const a = card.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 200, easing: EASE_OUT });
    a.onfinish = a.oncancel = done;
  } else done();
}
function makeCard(tplId, listId) {
  const card = document.getElementById(tplId).content.firstElementChild.cloneNode(true);
  document.getElementById(listId).prepend(card);
  syncLiveState();
  return card;
}
/* The bar/card demotion is explicit state, not a CSS :has() side-effect. */
function syncLiveState() {
  $('#panel-send').classList.toggle('panel-send-live', $('#send-list').children.length > 0);
  $('#panel-receive').classList.toggle('panel-recv-live', $('#recv-list').children.length > 0);
  syncHeader();
}

/* ========================= live transfer registry =======================
   One place both the panels and Activity read from, so "In flight" and the
   segment badge never drift from the cards.
   ------------------------------------------------------------------------ */
const live = new Map(); // id -> {dir,name,meta,pct,state,route}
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
  if (drawerCtx?.id === id) closeDrawer();
  renderActivityLive();
  if (curPanel === 'activity') loadHistory();
}
let liveRenderTimer = null;
function scheduleLiveRender() {
  if (liveRenderTimer) return;
  liveRenderTimer = setTimeout(() => { liveRenderTimer = null; renderActivityLive(); }, 250);
}
/* Both surfaces read one registry: the tray panel mirrors it, and the tray
   icon carries the state so the app says what it is doing while hidden. */
function broadcastLive() {
  const items = [...live.values()];
  if (HAS_TAURI && TAURI.event && TAURI.event.emit) {
    // No tickets, paths or peer details are needed in the tray.
    TAURI.event.emit('live-transfers', items.map(({ dir, name, meta, pct, state }) =>
      ({ dir, name, meta, pct, state }))).catch(() => {});
  }
  if (!trayHeld) setTrayState(items.some((t) => t.state === 'transferring') ? 'active' : 'idle');
}
/* The tray icon only changes when the state does: no IPC per progress tick. */
let trayState = null, trayHeld = false, trayHoldTimer = null;
function setTrayState(stateName) {
  if (stateName === trayState) return;
  trayState = stateName;
  invoke('set_tray_state', { stateName }).catch(() => {});
}
function trayFlash(stateName) {
  // Hold a done/attention state for a moment so it is seen, then fall back.
  trayHeld = true;
  setTrayState(stateName);
  if (trayHoldTimer) clearTimeout(trayHoldTimer);
  trayHoldTimer = setTimeout(() => {
    trayHeld = false; trayHoldTimer = null;
    setTrayState([...live.values()].some((t) => t.state === 'transferring') ? 'active' : 'idle');
  }, 4000);
}

async function copyText(value, button, label) {
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = 'Copied ✓';
    setTimeout(() => { button.textContent = label; }, 1400);
  } catch (_) {
    toast({ title: 'Could not copy', sub: 'Select the text and copy it manually.', kind: 'error' });
  }
}

// The progress channel can fire before the command promise resolves. Register
// once from whichever arrives first. A late reply must never resurrect a card.
async function trackTransfer(card, els, initial, start, onProgress) {
  let id = null, finished = false, cancelPending = false, serving = false;
  const register = (value) => {
    if (!value || id || finished) return;
    id = value;
    card.dataset.id = id;
    liveSet(id, { ...initial, startedAt: new Date().toLocaleString() });
  };
  const cancel = async () => {
    if (finished && !serving) { removeCard(card); return; }
    els.cancel.disabled = true;
    if (!id) { cancelPending = true; return; }
    cancelPending = false;
    try {
      const stopSharing = serving;
      await invoke('cancel_transfer', { id });
      // A delivered send keeps serving the same receiver until dismissed.
      if (stopSharing) { serving = false; removeCard(card); }
    } catch (e) {
      if (finished && !serving) return;
      els.cancel.disabled = false;
      toast({ title: 'Could not cancel transfer', sub: String(e), kind: 'error' });
    }
  };
  els.cancel.addEventListener('click', cancel);
  const channel = makeChannel();
  channel.onmessage = (m) => {
    if (finished) {
      if (serving && (m.kind === 'cancelled' || m.kind === 'error')) {
        serving = false;
        els.cancel.textContent = 'Dismiss';
        els.status.textContent = 'Delivered. Sharing has stopped.';
      }
      return;
    }
    register(m.id);
    serving = initial.dir === 'send' && m.kind === 'done';
    finished = ['done', 'cancelled', 'error'].includes(m.kind);
    if (finished) {
      els.cancel.disabled = false;
      els.cancel.textContent = 'Dismiss';
      card.classList.add('finished');
    }
    onProgress(m, id);
  };
  try {
    register(await start(channel));
    if (cancelPending && (!finished || serving)) await cancel();
  } catch (e) {
    finished = true;
    liveDrop(id);
    els.cancel.disabled = false;
    throw e;
  }
}

/* ================================= SEND ================================== */
// The most recent send that reached Ready — the transfer "Send here" offers.
let liveSend = null;
/** A display name for what is being sent: the one item's name, or "N items". */
function sendLabel(paths) {
  if (paths.length === 1) return paths[0].split(/[\\/]/).filter(Boolean).pop() || 'transfer';
  return `${paths.length} items`;
}
/** Send one or more files and folders under one code. Accepts a path or a list. */
async function startSend(input) {
  const paths = (Array.isArray(input) ? input : [input]).filter((p) => typeof p === 'string' && p);
  if (!paths.length) return;
  const card = makeCard('tpl-send', 'send-list');
  const els = {
    code: card.querySelector('.js-code'), len: card.querySelector('.js-len'), qr: card.querySelector('.js-qr'),
    status: card.querySelector('.js-status'), copy: card.querySelector('.js-copy'), full: card.querySelector('.js-full'),
    cancel: card.querySelector('.js-cancel'), fill: card.querySelector('.w-fill'), dot: card.querySelector('.js-dot'),
    pct: card.querySelector('.js-pct'), svg: card.querySelector('svg.wire'), route: card.querySelector('.js-route'),
    meta: card.querySelector('.js-meta'), ends: card.querySelector('.js-ends'),
  };
  els.code.textContent = '…'; els.status.textContent = 'Preparing…';
  els.meta.textContent = sendLabel(paths);
  els.meta.title = els.meta.textContent;
  els.copy.disabled = els.full.disabled = true;
  els.copy.addEventListener('click', () => copyText(els.code.textContent, els.copy, 'Copy code'));
  els.full.addEventListener('click', () => {
    const open = els.code.classList.toggle('full');
    els.full.textContent = open ? 'Collapse' : 'Show full code';
  });
  try {
    await trackTransfer(card, els, { dir: 'send', name: els.meta.textContent },
      (ch) => invoke('start_send', { paths, onEvent: ch }),
      (m, id) => onSendMsg(m, els, card, id));
  } catch (e) {
    card.classList.add('finished');
    card.querySelector('.js-heading').textContent = 'Could not start';
    els.svg.classList.remove('connecting');
    els.dot.hidden = true;
    els.status.setAttribute('aria-live', 'assertive');
    els.status.textContent = (e && e.message) || (typeof e === 'string' && e) || 'Could not start the transfer. Try again.';
    els.cancel.textContent = 'Dismiss';
    console.warn(e);
  }
}
function onSendMsg(m, els, card, id) {
  if (card.classList.contains('finished')) {
    card.querySelector('.js-heading').textContent = m.kind === 'done' ? 'Sent' : 'Send stopped';
    els.dot.hidden = true;
    if (m.kind === 'done') {
      els.cancel.textContent = 'Stop sharing';
      els.cancel.title = 'Stop serving this code and dismiss';
    }
    els.code.textContent = '';
    els.route.hidden = true;
    els.qr.replaceChildren();
  }
  switch (m.kind) {
    case 'importing':
      els.status.textContent = `Preparing… ${fmtBytes(m.done)} / ${fmtBytes(m.total)}`;
      break;
    case 'ready':
      card.querySelector('.js-heading').textContent = 'One-time code';
      els.copy.disabled = els.full.disabled = false;
      els.code.textContent = m.ticket;
      els.len.textContent = m.ticket.length + ' chars';
      els.status.textContent = m.skipped
        ? `Ready. ${m.skipped} link${m.skipped === 1 ? '' : 's'} pointing outside the folder ${m.skipped === 1 ? 'was' : 'were'} left out. Keep the app open.`
        : 'Ready, waiting for someone to enter it. Keep the app open.';
      // The transfer id travels with the live send: a nearby offer names it.
      liveSend = { card, els, ticket: m.ticket, id: m.id || id };
      liveSet(id, { state: 'ready', ticket: m.ticket });
      invoke('qr_svg', { text: m.ticket }).then((svg) => {
        if (!live.has(id)) return;
        els.qr.innerHTML = svg;
        els.qr.closest('.qr-block').hidden = false;
        els.qr.setAttribute('role', 'img');
        els.qr.setAttribute('aria-label', 'QR code — scan with the receiving device');
        if (canAnim) els.qr.animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: EASE_OUT, delay: 80 });
      }).catch(() => { els.qr.closest('.qr-block').hidden = true; });
      break;
    case 'peerJoined':
      els.status.setAttribute('aria-live', 'polite');
      if (els.svg) { els.svg.dataset.lit = '1'; els.svg.classList.remove('connecting'); igniteNode(els.svg, '.w-node.peer'); }
      els.status.textContent = 'Receiver connected. Sending…';
      if (els.dot) els.dot.style.display = 'none';
      liveSet(id, { state: 'transferring' });
      break;
    case 'transferring': {
      // Back from a receiver that left and came back to resume.
      if (els.svg && els.svg.classList.contains('connecting')) {
        els.svg.classList.remove('connecting'); els.svg.classList.add('live');
      }
      const p = setBar(els.fill, els.svg, els.pct, m.offset, m.total);
      setRoute(els.route, m.route);
      const meta = fmtBytes(m.offset) + ' of ' + fmtBytes(m.total);
      if (els.status.textContent !== 'Sending…') els.status.textContent = 'Sending…';
      els.ends.textContent = meta;
      liveSet(id, { pct: p, state: 'transferring', route: m.route, meta });
      break;
    }
    case 'done':
      setBar(els.fill, els.svg, els.pct, 1, 1);
      if (m.stats) els.ends.textContent = fmtBytes(m.stats.bytes) + ' sent';
      if (els.svg) doneSpark(els.svg);
      els.status.textContent = 'Delivered. The receiver can download again until you stop sharing.';
      if (els.dot) els.dot.style.display = 'none';
      if (liveSend?.card === card) liveSend = null;
      if (els.peer) rememberDevice(els.peer);
      const sentName = (live.get(id) || {}).name || 'transfer';
      liveDrop(id);
      trayFlash('done');
      notify({ title: 'Sent ' + sentName, sub: els.ends.textContent || 'Delivered' });
      setStatus('transfer complete', 'up');
      break;
    case 'error':
      if (els.svg) { els.svg.classList.add('failed'); els.svg.classList.remove('connecting', 'live'); }
      els.status.setAttribute('aria-live', 'assertive');
      els.status.textContent = m.message ? `Could not send — ${m.message}` : 'Could not send.';
      if (liveSend?.card === card) liveSend = null;
      liveDrop(id);
      // A failure needs a decision, so it is one of the three notifying events.
      trayFlash('attention');
      notify({ title: 'Send failed', sub: m.message || 'the transfer stopped', kind: 'error',
               action: { label: 'Activity', onClick: () => showPanel('activity') } });
      break;
    case 'previewing':
      els.status.textContent = 'Someone is looking at the file list…';
      break;
    case 'peerLeft':
      // The send is still live and the code still works for that device.
      if (els.svg) { els.svg.classList.remove('live'); els.svg.classList.add('connecting'); }
      els.status.textContent = 'The receiver left. The code still works for them to pick up where they stopped.';
      liveSet(id, { state: 'ready' });
      break;
    case 'declined':
      els.peer = null;
      els.status.setAttribute('aria-live', 'assertive');
      els.status.textContent = 'They declined. The code is free again for someone else.';
      liveSet(id, { state: 'ready' });
      break;
    case 'cancelled':
      liveDrop(id);
      removeCard(card);
      if (liveSend?.card === card) liveSend = null;
      break;
  }
}
async function pickAndSend(directory) {
  // Files can be picked several at a time; they go under one code.
  const p = await invoke('pick_paths', { directory, multiple: !directory }).catch((e) => {
    toast({ title: 'Could not open the picker', sub: String(e), kind: 'error' });
    return [];
  });
  if (p && p.length) startSend(p);
}
['#pick-file', '#pick-file-2'].forEach((s) => $(s).addEventListener('click', () => pickAndSend(false)));
['#pick-folder', '#pick-folder-2'].forEach((s) => $(s).addEventListener('click', () => pickAndSend(true)));
$$('[data-send-text]').forEach((b) => b.addEventListener('click', openTextSheet));

/* =============================== RECEIVE ================================= */
let recvDest = null;
let DEFAULT_DEST = null;
function setDestLabel(dir) {
  const l = $('#recv-dest-label');
  if (l) { l.textContent = dir; l.title = dir; }
}
function codeInputs() { return [$('#recv-code-input'), $('#recv-code-input-2')]; }
function currentCode() {
  return $('#recv-code-input').value.trim();
}
codeInputs().forEach((el) => {
  el.addEventListener('input', () => {
    for (const other of codeInputs()) if (other !== el) other.value = el.value;
    $('#recv-start').disabled = $('#recv-start-2').disabled = !currentCode();
    el.closest('.code-field').classList.remove('bad');
    $('#recv-error').textContent = '';
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitCode(); }
  });
});
async function pasteInto(el) {
  try {
    const t = await navigator.clipboard.readText();
    if (t) { el.value = t.trim(); el.dispatchEvent(new Event('input')); }
  } catch (_) { el.focus(); }
}
if ($('#recv-paste')) $('#recv-paste').addEventListener('click', () => pasteInto($('#recv-code-input')));
$('#pick-dest').addEventListener('click', async () => {
  const dir = await invoke('pick_dest_dir').catch(() => null);
  if (dir) { recvDest = dir; setDestLabel(dir); }
});
function submitCode() {
  const ticket = currentCode();
  if (!ticket) return;
  // Reject an obviously-wrong code locally: never dial for it.
  if (!/^blob/i.test(ticket)) {
    $('#recv-error').textContent = 'That code is not valid. Codes start with blob and are one line long.';
    codeInputs().forEach((el) => { if (el.value.trim()) { const f = el.closest('.code-field'); f.classList.add('bad', 'shake'); setTimeout(() => f.classList.remove('shake'), 400); } });
    return;
  }
  const dest = recvDest || localStorage.getItem('dropwire-default-dir') || null;
  openPreview(ticket, dest);
}
$('#recv-start').addEventListener('click', submitCode);
$('#recv-start-2').addEventListener('click', submitCode);

/* A receive command's error: `{kind, message}` from the shell (message is
   written to be shown as it is), or a plain string. Pick the words by kind. */
function receiveErrorText(e) {
  const kind = e && e.kind;
  const msg = (e && e.message) || (typeof e === 'string' ? e : '');
  switch (kind) {
    case 'invalidTicket': return 'That code is not valid. Check it and try again.';
    case 'unreachable': return 'Sender offline, or this code has expired. Ask for a fresh code.';
    case 'alreadyClaimed': return msg || 'Another device already used this code. Ask for a fresh one.';
    case 'destination': case 'permissionDenied': case 'diskFull': case 'notFound': case 'fileInUse':
      return msg || 'That folder cannot be saved to. Choose another in Settings.';
    default: return msg || 'Could not start the transfer. Try again.';
  }
}
async function beginReceive(ticket, dest, selected, label, peer) {
  return runReceive({ dest, label, peer, start: (ch, myDest) => ((selected && selected.length)
    ? invoke('start_receive_selected', { ticket, dest: myDest, selected, onEvent: ch })
    : invoke('start_receive', { ticket, dest: myDest, onEvent: ch })) });
}
/** Resume an interrupted or failed receive from history: same id, same code,
    folder and chosen files; only what is not stored yet is downloaded. */
async function resumeReceive(t) {
  return runReceive({ dest: t.dest, label: t.name, resumeId: t.id,
    start: (ch) => invoke('resume_transfer', { id: t.id, onEvent: ch }) });
}
async function runReceive({ dest, label, start, resumeId, peer }) {
  $('#recv-error').textContent = '';
  showPanel('receive');
  const myDest = dest || DEFAULT_DEST;
  const card = makeCard('tpl-recv', 'recv-list');
  const els = {
    name: card.querySelector('.js-name'), route: card.querySelector('.js-route'), sub: card.querySelector('.js-sub'),
    fill: card.querySelector('.w-fill'), pct: card.querySelector('.js-pct'), status: card.querySelector('.js-status'),
    svg: card.querySelector('svg.wire'), open: card.querySelector('.js-open'),
    another: card.querySelector('.js-another'), cancel: card.querySelector('.js-cancel'),
  };
  els.name.textContent = 'Connecting…';
  if (myDest) { els.sub.textContent = 'saving to ' + myDest; cardDest.set(card, myDest); }
  if (label) { cardLabel.set(card, label); els.name.textContent = label; }
  els.open.addEventListener('click', () => revealFolder(myDest));
  els.another.addEventListener('click', () => removeCard(card));
  if (resumeId) { els.name.textContent = 'Resuming…'; setRoute(els.route, 'resuming'); }
  try {
    await trackTransfer(card, els, { dir: 'recv', name: label || 'Incoming transfer' },
      (ch) => start(ch, myDest), (m, id) => onRecvMsg(m, els, card, id, peer));
  } catch (e) {
    removeCard(card);
    $('#recv-error').textContent = receiveErrorText(e);
    if (resumeId) toast({ title: 'Could not resume', sub: receiveErrorText(e), kind: 'error' });
    console.warn(e);
  }
}
/** Where a given receive card is writing (used by the completion toast). */
const cardDest = new WeakMap();
/** What the receive is called, learned from the verified preview at accept time. */
const cardLabel = new WeakMap();
const myDestOf = (card) => cardDest.get(card) || null;
function onRecvMsg(m, els, card, id, peer) {
  switch (m.kind) {
    case 'transferring': {
      if (els.svg && !els.svg.dataset.lit) {
        els.svg.dataset.lit = '1'; els.svg.classList.remove('connecting');
        igniteNode(els.svg, '.w-node.peer'); els.name.textContent = cardLabel.get(card) || 'Receiving…';
      }
      setRoute(els.route, m.route);
      const p = setBar(els.fill, els.svg, els.pct, m.offset, m.total);
      els.status.textContent = `${fmtBytes(m.offset)} of ${fmtBytes(m.total)}`;
      liveSet(id, { dir: 'recv', pct: p, state: 'transferring', route: m.route, meta: `${fmtBytes(m.offset)} of ${fmtBytes(m.total)}` });
      break;
    }
    case 'done':
      if (els.svg) doneSpark(els.svg);
      setBar(els.fill, els.svg, els.pct, 1, 1);
      els.route.hidden = true;
      els.name.textContent = 'Received · ' + (cardLabel.get(card) || 'files');
      if (m.stats?.renamed?.length) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Saved under a different name';
        details.append(summary);
        for (const file of m.stats.renamed) {
          const line = document.createElement('div');
          line.textContent = file.name + ' → ' + file.saved_as;
          details.append(line);
        }
        card.append(details);
      }
      els.status.textContent = `${fmtBytes(m.stats && m.stats.bytes)} in ${((m.stats && m.stats.seconds) || 0).toFixed(1)}s`;
      els.open.classList.remove('hidden'); els.another.classList.remove('hidden'); els.cancel.classList.add('hidden');
      liveDrop(id);
      trayFlash('done');
      if (peer) rememberDevice(peer);
      notify({
        title: 'Received ' + (cardLabel.get(card) || 'files'),
        sub: `${fmtBytes(m.stats && m.stats.bytes)} · saved to ${myDestOf(card) || 'your downloads'}`,
        action: myDestOf(card) ? { label: 'Open folder', onClick: () => revealFolder(myDestOf(card)) } : null,
      });
      setStatus('received', 'up');
      break;
    case 'error': {
      const offline = m.code === 'unreachable';
      els.route.hidden = true;
      if (els.svg) { els.svg.classList.add('failed'); els.svg.classList.remove('connecting', 'live'); }
      els.status.setAttribute('aria-live', 'assertive');
      els.name.textContent = offline ? 'Sender offline or code expired'
        : m.code === 'interrupted' ? 'Interrupted' : 'Failed';
      els.status.textContent = offline ? 'Ask for a fresh code and try again.'
        : m.code === 'interrupted' ? `${m.message || 'The connection dropped.'} Resume it from Activity.`
        : (m.message || '');
      els.cancel.textContent = 'Dismiss';
      liveDrop(id);
      trayFlash('attention');
      notify({ title: 'Receive failed', sub: els.status.textContent, kind: 'error',
               action: { label: 'Activity', onClick: () => showPanel('activity') } });
      break;
    }
    case 'cancelled':
      liveDrop(id);
      removeCard(card);
      break;
  }
}

/* ==================== preview / accept, the consent gate ================= */
// One byte per file, independent of the visible page. Selection changes are
// constant time and the all-files path never builds a 100,000-element index list.
const PAGE_SIZE = 100;
let preview = null, previewLastFocus = null;
function updateAcceptState() {
  const { files, count, bytes } = preview;
  const total = files.length;
  const accept = $('#preview-accept');
  accept.disabled = !count;
  accept.textContent = count ? `Accept ${count} file${count === 1 ? '' : 's'}` : 'Accept';
  $('#preview-selcount').textContent = `${count} of ${total} selected`;
  $('#preview-seltotal').textContent = fmtBytes(bytes);
  const all = $('#preview-all');
  all.checked = count === total && total > 0;
  all.indeterminate = count > 0 && count < total;
}
function renderPreviewPage() {
  const { files, selected, page } = preview;
  const ul = $('#preview-files');
  const start = page * PAGE_SIZE, end = Math.min(files.length, start + PAGE_SIZE);
  const rows = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    const f = files[i];
    const li = document.createElement('li'); li.className = 'file-row';
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.className = 'file-check'; cb.checked = !!selected[i];
    cb.dataset.index = String(i); cb.setAttribute('aria-label', `Include ${f.name}`);
    const name = document.createElement('span'); name.className = 'file-name'; name.textContent = f.name; name.title = f.name;
    const size = document.createElement('span'); size.className = 'file-size'; size.textContent = fmtBytes(f.size);
    label.append(cb, name, size); li.append(label); rows.append(li);
  }
  ul.replaceChildren(rows);
  ul.scrollTop = 0;
  $('#preview-pages').hidden = files.length <= PAGE_SIZE;
  $('#preview-page').textContent = `${start + 1}–${end} of ${files.length}`;
  $('#preview-prev').disabled = !page;
  $('#preview-next').disabled = end === files.length;
}
$('#preview-prev').onclick = () => { preview.page--; renderPreviewPage(); };
$('#preview-next').onclick = () => { preview.page++; renderPreviewPage(); };
$('#preview-files').addEventListener('change', ({ target }) => {
  const i = Number(target.dataset.index);
  const delta = Number(target.checked) - preview.selected[i];
  preview.selected[i] = Number(target.checked);
  preview.count += delta;
  preview.bytes += delta * preview.files[i].size;
  updateAcceptState();
});
$('#preview-all').addEventListener('change', (e) => {
  const on = e.target.checked;
  preview.selected.fill(Number(on));
  preview.count = on ? preview.files.length : 0;
  preview.bytes = on ? preview.total : 0;
  $$('#preview-files .file-check').forEach((c) => { c.checked = on; });
  updateAcceptState();
});
async function openPreview(ticket, dest, peer = null) {
  const request = { ticket, dest, peer, page: 0 };
  preview = request;
  $('#preview-pages').hidden = true;
  $('.preview-selectall').hidden = true;
  $('.preview-meta').hidden = true;
  previewLastFocus = document.activeElement;
  $('#recv-error').textContent = '';
  $('#preview-summary').textContent = 'Connecting to the sender…';
  $('#preview-files').innerHTML = '';
  $('#preview-selcount').textContent = ''; $('#preview-seltotal').textContent = '';
  const route = $('#preview-route'); delete route.dataset.route; route.textContent = 'connecting'; route.className = 'pill connecting';
  const accept = $('#preview-accept'); accept.disabled = true; accept.classList.remove('hidden'); accept.textContent = 'Accept';
  const decline = $('#preview-decline'); decline.textContent = 'Cancel';
  $('#preview-note').textContent = 'Nothing is saved until you accept.';
  $('#recv-preview').classList.remove('hidden');
  decline.focus();
  try {
    const p = await invoke('inspect_ticket', { ticket });
    if (preview !== request) return;
    const files = p.files;
    const count = files.length;
    Object.assign(request, { files, count, bytes: p.totalBytes, total: p.totalBytes,
      selected: new Uint8Array(count).fill(1) });
    setRoute($('#preview-route'), p.route);
    $('.preview-meta').hidden = false;
    $('.preview-selectall').hidden = false;
    $('#preview-summary').textContent = `${count} file${count === 1 ? '' : 's'} · ${fmtBytes(p.totalBytes)}`;
    renderPreviewPage();
    updateAcceptState();
    decline.textContent = 'Decline';
    $('#preview-note').textContent = count > PAGE_SIZE
      ? 'Only selected files will be saved. The top checkbox applies to all pages.'
      : 'Only the files you select will be saved.';
    accept.focus();
  } catch (e) {
    if (preview !== request) return;
    const kind = e && e.kind;
    if (kind === 'unreachable' || !kind) {
      $('#preview-summary').textContent = 'Sender offline, or this code has expired.';
      $('#preview-note').textContent = 'We could not reach the sender. They need to be online, and the code still valid, for the transfer to start.';
    } else {
      $('#preview-summary').textContent = kind === 'alreadyClaimed' ? 'This code is already in use.' : 'This code cannot be opened.';
      $('#preview-note').textContent = receiveErrorText(e);
    }
    accept.classList.add('hidden');
    decline.textContent = 'Close';
  }
}
function closePreview() {
  $('#recv-preview').classList.add('hidden');
  preview = null;
  $('#preview-files').replaceChildren();
  if (previewLastFocus) previewLastFocus.focus();
  showNextOffer();
}
$('#preview-accept').addEventListener('click', () => {
  if (!preview?.count) return;
  const { files, selected, count, ticket, dest, peer } = preview;
  const indices = count === files.length ? null : [];
  if (indices) selected.forEach((on, i) => { if (on) indices.push(i); });
  const label = count === 1 ? files[selected.indexOf(1)].name : `${count} files`;
  closePreview();
  codeInputs().forEach((el) => { el.value = ''; });
  $('#recv-start').disabled = $('#recv-start-2').disabled = true;
  beginReceive(ticket, dest, indices, label, peer);
});
$('#preview-decline').addEventListener('click', () => {
  if (preview?.files) invoke('send_control', { ticket: preview.ticket, kind: 'decline' }).catch(() => {});
  closePreview();
});
// Dismissing the preview any way at all is a decline: it releases the code on
// the sender's side so the next device can use it.
$('#recv-preview').addEventListener('click', (e) => { if (e.target.id === 'recv-preview') $('#preview-decline').click(); });

/* ============================== ACTIVITY ================================= */
const DIR_GLYPH = {
  send: '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  recv: '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 5v14M5 12l7 7 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
function actRow({ dir, name, meta, pct, pill, pillClass, actions, onOpen }) {
  const row = document.getElementById('tpl-act-row').content.firstElementChild.cloneNode(true);
  const d = row.querySelector('.js-dir');
  d.className = 'act-dir js-dir ' + (dir === 'recv' ? 'recv' : 'send');
  d.innerHTML = DIR_GLYPH[dir === 'recv' ? 'recv' : 'send'];
  const n = row.querySelector('.js-name'); n.textContent = name; n.title = name;
  row.querySelector('.js-meta').textContent = meta || '';
  row.querySelector('.js-pct').textContent = pct == null ? '' : Math.round(pct * 100) + '%';
  const p = row.querySelector('.js-pill');
  if (pill) { p.textContent = pill; p.className = 'pill js-pill ' + (pillClass || ''); } else p.remove();
  if (onOpen) {
    row.tabIndex = 0;
    row.addEventListener('click', (e) => { if (!e.target.closest('button')) onOpen(); });
    row.addEventListener('keydown', (e) => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(); } });
  }
  const a = row.querySelector('.js-actions');
  (actions || []).forEach(({ label, onClick, cls }) => {
    const b = document.createElement('button');
    b.className = (cls || 'btn-quiet') + ' sm'; b.textContent = label;
    b.addEventListener('click', onClick); a.appendChild(b);
  });
  return row;
}
function livePill(t) {
  if (t.state === 'ready') return { text: 'waiting', style: 'connecting' };
  if (t.route === 'direct' || t.route === 'relayed') return { text: t.route, style: t.route };
  return { text: t.state, style: 'connecting' };
}
function renderActivityLive() {
  if (liveRenderTimer) { clearTimeout(liveRenderTimer); liveRenderTimer = null; }
  const badge = $('#activity-badge');
  badge.textContent = String(live.size);
  badge.classList.toggle('hidden', !live.size);
  broadcastLive();
  if (curPanel !== 'activity') return;

  const list = $('#act-live');
  $('#act-live-section').hidden = !live.size;
  $('#act-live-meta').textContent = live.size ? `${live.size} running` : '';
  const rows = new Map([...list.children].map((row) => [row.dataset.id, row]));
  for (const [id, row] of rows) if (!live.has(id)) row.remove();
  for (const [id, t] of live) {
    const status = livePill(t);
    let row = rows.get(id);
    if (!row) {
      row = actRow({ dir: t.dir, name: t.name, pill: t.state, onOpen: () => {
        const item = live.get(id);
        if (!item) return;
        openDrawer({
          kind: item.dir === 'recv' ? 'Receiving' : 'Sending',
          title: item.name, sub: item.meta, pct: item.pct, id,
          pill: livePill(item).text, pillClass: livePill(item).style,
          canCancel: true, ticket: item.ticket,
          facts: [['Started', item.startedAt], ['Verified', 'BLAKE3, per chunk']],
        });
      } });
      row.dataset.id = id;
      list.append(row);
    }
    row.querySelector('.js-meta').textContent = t.meta;
    row.querySelector('.js-pct').textContent = t.state === 'transferring' ? Math.round(t.pct * 100) + '%' : '';
    const pill = row.querySelector('.js-pill');
    pill.textContent = status.text;
    pill.className = 'pill js-pill ' + status.style;
    if (drawerCtx?.id === id) {
      $('#drawer-sub').textContent = t.meta;
      $('#drawer-pill').textContent = pill.textContent;
      $('#drawer-pill').className = 'pill ' + status.style;
      setBar($('#drawer .w-fill'), null, $('#drawer-pct'), t.pct, 1);
      drawerCtx.ticket = t.ticket;
      $('#drawer-copy').classList.toggle('hidden', !t.ticket);
    }
  }
  updateActivityEmpty();
}
function updateActivityEmpty() {
  const hasLive = !$('#act-live-section').hidden;
  const hasHist = !$('#act-earlier-section').hidden;
  $('#act-empty').hidden = hasLive || hasHist;
}
const STATUS_LABEL = { active: 'In progress', done: 'Done', error: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' };
const STATUS_PILL = { done: 'done', error: 'failed', cancelled: 'failed', interrupted: 'resuming', active: 'connecting' };
let historyRequest = 0;
async function loadHistory() {
  const request = ++historyRequest;
  const list = $('#history-list'), section = $('#act-earlier-section');
  const clearBtn = $('#clear-history');
  let items = [];
  try { items = await invoke('list_transfers'); }
  catch (_) {
    if (request === historyRequest) toast({ title: 'Could not load history', kind: 'error', action: { label: 'Retry', onClick: loadHistory } });
    return;
  }
  if (request !== historyRequest) return;
  items = items.filter((item) => !live.has(item.id) && item.status !== 'active');
  const more = $('#more-history');
  more.hidden = true;
  more.onclick = null;
  list.innerHTML = '';
  section.hidden = !items.length;
  clearBtn.classList.toggle('hidden', !items.length);
  if (items.length) {
    let cursor = 0;
    const appendPage = () => {
      const page = items.slice(cursor, cursor + PAGE_SIZE);
      cursor += page.length;
      more.hidden = cursor === items.length;
      page.forEach((t) => {
        const dir = (t.direction || '').toLowerCase();
        // The engine resumes an interrupted or failed receive under the same id,
        // with the files that were chosen; only what is missing is downloaded.
        const resumable = dir === 'receive' && (t.status === 'interrupted' || t.status === 'error') && t.ticket && t.dest;
        const sources = (t.sources && t.sources.length) ? t.sources : (t.source ? [t.source] : []);
        const resendable = dir === 'send' && sources.length > 0;
        const actions = [];
        const failedish = t.status === 'error' || t.status === 'cancelled';
        if (resumable) actions.push({ label: 'Resume', cls: 'btn-ghost', onClick: () => { showPanel('receive'); resumeReceive(t); } });
        else if (resendable) actions.push({
          // "Retry" when it never got through, "Resend" when it did: same call,
          // but the label should say which situation the user is in.
          label: failedish ? 'Retry' : 'Resend', cls: 'btn-ghost',
          onClick: () => { showPanel('send'); startSend(sources); },
        });
        if (t.status === 'done' && t.dest) actions.push({ label: 'Reveal', onClick: () => revealFolder(t.dest) });
        const row = actRow({
          dir: dir === 'send' ? 'send' : 'recv',
          name: t.name || 'transfer',
          meta: `${fmtBytes(t.total_bytes)} · ${dir === 'send' ? 'sent' : 'received'}`,
          pct: null,
          pill: STATUS_LABEL[t.status] || t.status || '',
          pillClass: STATUS_PILL[t.status] || '',
          actions,
          onOpen: () => openDrawer({
            kind: dir === 'send' ? 'Sent' : 'Received',
            title: t.name || 'transfer',
            sub: `${t.file_count || 0} file${(t.file_count || 0) === 1 ? '' : 's'} · ${fmtBytes(t.total_bytes)}`,
            pct: t.total_bytes ? Math.min(1, (t.transferred || 0) / t.total_bytes) : null,
            pill: STATUS_LABEL[t.status] || t.status, pillClass: STATUS_PILL[t.status] || '',
            finished: t.status === 'done', ticket: t.ticket, canCancel: false,
            facts: [
              ['Status', STATUS_LABEL[t.status] || t.status],
              ['Size', fmtBytes(t.total_bytes)],
              ['Saved to', t.dest],
              ['Source', sources.join(', ')],
              ['Started', t.created_at ? new Date(t.created_at * 1000).toLocaleString() : ''],
              ['Verified', 'BLAKE3, per chunk'],
            ],
          }),
        });
        list.appendChild(row);
      });
    };
    more.onclick = appendPage;
    appendPage();
  }
  updateActivityEmpty();
}

/* ========================== E2: the detail drawer ========================
   One transfer, everything about it. Opened from any Activity row.
   ------------------------------------------------------------------------ */
let drawerCtx = null, drawerLastFocus = null;
function openDrawer(ctx) {
  drawerCtx = ctx;
  drawerLastFocus = document.activeElement;
  $('#drawer-kind').textContent = ctx.kind;
  $('#drawer-title').textContent = ctx.title;
  $('#drawer-sub').textContent = ctx.sub || '';
  $('#drawer-pct').textContent = ctx.pct == null ? '—' : Math.round(ctx.pct * 100) + '%';
  const pill = $('#drawer-pill');
  pill.textContent = ctx.pill || '';
  pill.className = 'pill ' + (ctx.pillClass || '');
  pill.classList.toggle('hidden', !ctx.pill);
  $('#drawer-rate').textContent = ctx.rate || '';
  $('#drawer .wire').classList.toggle('done', !!ctx.finished);
  const fill = $('#drawer .w-fill');
  if (fill) fill.style.strokeDashoffset = String(1 - (ctx.pct || 0));
  $$('#drawer .w-node').forEach((n) => n.classList.toggle('done', ctx.finished === true));

  const dl = $('#drawer-facts'); dl.innerHTML = '';
  (ctx.facts || []).forEach(([k, v]) => {
    if (v == null || v === '') return;
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v; dd.title = v;
    dl.append(dt, dd);
  });

  const ul = $('#drawer-files'); ul.innerHTML = '';
  const setFiles = (files) => {
    ul.innerHTML = '';
    let cursor = 0;
    const more = document.createElement('button');
    more.className = 'btn-quiet sm';
    more.textContent = 'Show more files';
    const append = () => {
      more.remove();
      (files || []).slice(cursor, cursor + PAGE_SIZE).forEach((f) => {
        const li = document.createElement('li'); li.className = 'file-row';
        const n = document.createElement('span'); n.className = 'file-name'; n.textContent = f.name; n.title = f.name;
        const sz = document.createElement('span'); sz.className = 'file-size'; sz.textContent = fmtBytes(f.size);
        li.append(n, sz); ul.appendChild(li);
      });
      cursor += PAGE_SIZE;
      if (files && cursor < files.length) ul.append(more);
    };
    more.onclick = append;
    append();
    if (!files || !files.length) {
      const li = document.createElement('li'); li.className = 'file-row';
      li.innerHTML = '<span class="file-name">File list unavailable for this transfer.</span>';
      ul.appendChild(li);
    }
  };
  setFiles(null);
  // Names and sizes come from the manifest the code commits to, so the drawer
  // shows verified content rather than anything a peer claimed.
  if (ctx.ticket) {
    invoke('inspect_ticket', { ticket: ctx.ticket })
      .then((p) => { if (drawerCtx === ctx) setFiles(p.files); })
      .catch(() => { if (drawerCtx === ctx) setFiles([]); });
  }

  $('#drawer-copy').classList.toggle('hidden', !ctx.ticket);
  $('#drawer-cancel').textContent = ctx.canCancel ? 'Cancel' : 'Close';
  $('#drawer').classList.remove('hidden');
  $('#drawer-close').focus();
}
function closeDrawer() {
  $('#drawer').classList.add('hidden');
  drawerCtx = null;
  $('#drawer-files').replaceChildren();
  if (drawerLastFocus && drawerLastFocus.focus) drawerLastFocus.focus();
  showNextOffer();
}
$('#drawer-close').addEventListener('click', closeDrawer);
$('#drawer').addEventListener('click', (e) => { if (e.target.id === 'drawer') closeDrawer(); });
$('#drawer-copy').addEventListener('click', () => {
  if (drawerCtx?.ticket) copyText(drawerCtx.ticket, $('#drawer-copy'), 'Copy code again');
});
$('#drawer-cancel').addEventListener('click', async () => {
  if (drawerCtx && drawerCtx.canCancel && drawerCtx.id) {
    const current = drawerCtx;
    try { await invoke('cancel_transfer', { id: current.id }); }
    catch (e) { toast({ title: 'Could not cancel transfer', sub: String(e), kind: 'error' }); return; }
    if (drawerCtx !== current) return;
  }
  closeDrawer();
});

/* ======================== G2: send text or clipboard ==================== */
function textStats() {
  const v = $('#text-body').value;
  const lines = v ? v.split(/\r?\n/).length : 0;
  const bytes = new TextEncoder().encode(v).length;
  $('#text-count').textContent = `${lines} line${lines === 1 ? '' : 's'} · ${bytes} byte${bytes === 1 ? '' : 's'}`;
  $('#text-send').disabled = v.trim().length === 0;
}
function openTextSheet() {
  $('#text-body').value = '';
  textStats();
  $('#sheet-text').classList.remove('hidden');
  $('#text-body').focus();
}
function closeTextSheet() { $('#sheet-text').classList.add('hidden'); showNextOffer(); }
$('#text-body').addEventListener('input', textStats);
$('#text-close').addEventListener('click', closeTextSheet);
$('#text-cancel').addEventListener('click', closeTextSheet);
$('#sheet-text').addEventListener('click', (e) => { if (e.target.id === 'sheet-text') closeTextSheet(); });
$('#text-clipboard').addEventListener('click', async () => {
  try { $('#text-body').value = await navigator.clipboard.readText(); textStats(); }
  catch (_) { $('#text-body').focus(); }
});
$('#text-send').addEventListener('click', async () => {
  const text = $('#text-body').value;
  if (!text.trim()) return;
  const btn = $('#text-send'); btn.disabled = true; btn.textContent = 'Preparing…';
  try {
    // Text is not a second protocol: it becomes a small file and takes the
    // ordinary send path, code and all.
    const path = await invoke('write_text_file', { text });
    closeTextSheet();
    showPanel('send');
    startSend(path);
  } catch (e) { toast({ title: 'Could not send the text', sub: String((e && e.message) || e), kind: 'error' }); }
  btn.disabled = false; btn.textContent = 'Get a code';
});

$('#clear-history').addEventListener('click', async () => {
  const question = 'Clear the transfer history on this device? Files already received are not deleted.';
  const dialog = HAS_TAURI && TAURI.dialog;
  const yes = dialog && dialog.ask
    ? await dialog.ask(question, { title: 'Clear history', kind: 'warning', okLabel: 'Clear', cancelLabel: 'Keep' }).catch(() => false)
    : window.confirm(question);
  if (!yes) return;
  try { await invoke('clear_transfers'); }
  catch (e) { toast({ title: 'Could not clear history', sub: String(e), kind: 'error' }); return; }
  loadHistory();
});

/* ============================== settings bits ============================ */
$('#copy-id').addEventListener('click', () => copyText($('#endpoint-id').textContent, $('#copy-id'), 'Copy'));
$('#change-folder').addEventListener('click', async () => {
  const dir = await invoke('pick_dest_dir').catch(() => null);
  if (dir) {
    if (!await setPref('destDir', dir)) return;
    localStorage.setItem('dropwire-default-dir', dir);
    const l = $('#default-folder-label'); l.textContent = dir; l.title = dir;
    recvDest = dir; setDestLabel(dir);
  }
});
document.addEventListener('click', (e) => {
  const a = e.target.closest('.js-ext');
  if (!a) return;
  e.preventDefault();
  invoke('open_external', { url: a.dataset.url }).catch(() => toast({ title: 'Could not open link', sub: a.dataset.url, kind: 'error' }));
});

/* ======================= drag & drop (real fs paths) ===================== */
if (HAS_TAURI && TAURI.webview && TAURI.webview.getCurrentWebview) {
  TAURI.webview.getCurrentWebview().onDragDropEvent((event) => {
    const dz = $('#send-pick'); const t = event.payload.type;
    if (anyModalOpen()) { dz.classList.remove('dragover'); return; }
    if (t === 'enter' || t === 'over') { if (curPanel !== 'send') showPanel('send'); dz.classList.add('dragover'); }
    else if (t === 'leave') dz.classList.remove('dragover');
    else if (t === 'drop') {
      dz.classList.remove('dragover');
      const p = event.payload.paths || [];
      if (p.length) {
        if (curPanel !== 'send') showPanel('send');
        startSend(p);
      }
    }
  }).catch(() => {});
}

/* ===================== NEARBY: discovery + two-sided consent =============
 * Being discoverable never means being reachable: every transfer needs BOTH
 * sides to confirm. With the toggle off, this device is invisible.
 * ------------------------------------------------------------------------ */
const nearby = {
  on: localStorage.getItem('dropwire-nearby') !== 'off',
  started: false,
  devices: new Map(),
  offers: new Map(),
  queue: [],
  offering: false,
  offerRow: null, // the device row being asked, while an offer waits
  offerId: null, // that offer's id, to take it back
  offerTimer: null,
  countdown: null,
  poll: null,
};
const OS_LABEL = { macos: 'macOS', windows: 'Windows', linux: 'Linux', android: 'Android', ios: 'iOS' };
const OS_ICON = {
  macos: '<svg viewBox="0 0 24 24" width="17" height="17"><rect x="3" y="5" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8 20h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  windows: '<svg viewBox="0 0 24 24" width="17" height="17"><rect x="3" y="4" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M9 21h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  android: '<svg viewBox="0 0 24 24" width="17" height="17"><rect x="6" y="3" width="12" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
  ios: '<svg viewBox="0 0 24 24" width="17" height="17"><rect x="6" y="3" width="12" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
  linux: '<svg viewBox="0 0 24 24" width="17" height="17"><rect x="3" y="4" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M9 21h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
};
function nearbySetSwitch(on) {
  [$('#nearby-toggle'), $('#nearby-toggle-2')].forEach((t) => { if (t) t.setAttribute('aria-checked', on ? 'true' : 'false'); });
}
function nearbyStatus(text) { const el = $('#nearby-status'); if (el && el.textContent !== text) el.textContent = text; }
function deviceVersion(d) { return JSON.stringify([d.name, d.os, d.fingerprint]); }
function deviceRow(d) {
  const row = document.getElementById('tpl-device').content.firstElementChild.cloneNode(true);
  row.dataset.eid = d.endpointId;
  row.dataset.version = deviceVersion(d);
  const name = d.name || 'Dropwire device';
  const n = row.querySelector('.js-name'); n.textContent = name; n.title = name;
  const os = (d.os || '').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(OS_LABEL, os)) {
    const b = row.querySelector('.js-os');
    b.textContent = OS_LABEL[os]; b.classList.remove('hidden');
    row.querySelector('.js-icon').innerHTML = OS_ICON[os];
  }
  const fp = row.querySelector('.js-fp');
  fp.textContent = 'pairing code ' + (d.fingerprint || '—');
  fp.title = 'Pairing code for ' + name + ': ' + (d.fingerprint || '—') + ' — compare it with the code shown on that device before accepting';
  row.querySelector('.js-send').addEventListener('click', () => offerToDevice(d, row));
  return row;
}
function renderDevices() {
  const list = $('#nearby-devices');
  if (!list) return;
  const rows = new Map([...list.querySelectorAll('.device')].map((row) => [row.dataset.eid, row]));
  for (const d of nearby.devices.values()) {
    const row = rows.get(d.endpointId);
    if (!row) list.appendChild(deviceRow(d));
    else if (row !== nearby.offerRow && row.dataset.version !== deviceVersion(d)) row.replaceWith(deviceRow(d));
    rows.delete(d.endpointId);
  }
  for (const row of rows.values()) if (row !== nearby.offerRow) row.remove();
  let empty = list.querySelector('.device-empty');
  if (!nearby.devices.size && !nearby.offerRow) {
    if (!empty) {
      empty = document.createElement('div');
      empty.className = 'device-empty';
      list.appendChild(empty);
    }
    const message = nearby.on
      ? 'No devices found. Open Dropwire on another device on this network.'
      : 'Turn on sharing to find devices on this network.';
    if (empty.textContent !== message) empty.textContent = message;
  } else if (empty) empty.remove();
}
// Schedule from completion, never on an interval. A response from a
// previous session must not repopulate the list after sharing is off.
let nearbySession = 0;
async function nearbyPoll(session) {
  try {
    const devs = await invoke('nearby_list');
    if (session !== nearbySession) return;
    nearby.devices = new Map(devs.map((d) => [d.endpointId, d]));
    renderDevices();
    const n = nearby.devices.size;
    nearbyStatus(n ? n + ' on this network' : 'Looking on this network…');
  } catch (_) {
    if (session !== nearbySession) return;
    nearby.devices.clear();
    renderDevices();
    nearbyStatus('Could not refresh devices. Retrying…');
  }
  nearby.poll = setTimeout(() => nearbyPoll(session), 2500);
}
async function changeNearby(on, persist = false) {
  const toggles = [$('#nearby-toggle'), $('#nearby-toggle-2')];
  toggles.forEach((b) => { b.disabled = true; });
  try {
    if (on) await invoke('nearby_start');
    else if (nearby.started) await invoke('nearby_stop');
    nearby.started = nearby.on = on;
    nearbySetSwitch(on);
    clearTimeout(nearby.poll);
    const session = ++nearbySession;
    nearby.devices.clear();
    renderDevices();
    if (on) nearbyPoll(session);
    else nearbyStatus('Sharing is off');
    if (persist && await setPref('nearbyOn', on)) localStorage.setItem('dropwire-nearby', on ? 'on' : 'off');
  } catch (e) {
    nearby.on = nearby.started;
    nearbySetSwitch(nearby.started);
    renderDevices();
    nearbyStatus(on ? 'Discovery unavailable' : 'Sharing may still be on');
    toast({ title: on ? 'Could not start sharing' : 'Could not stop sharing', sub: String(e), kind: 'error' });
  } finally {
    toggles.forEach((b) => { b.disabled = false; });
  }
}
function toggleNearby() { changeNearby(!nearby.started, true); }

/* ---- outgoing: tap a device to offer the live send ---- */
function setOffering(on) {
  nearby.offering = on;
  const list = $('#nearby-devices');
  if (list) list.classList.toggle('offering', on);
}
function offerToDevice(d, row) {
  if (nearby.offering) {
    // Tapping the device being asked takes the offer back; any other waits.
    if (nearby.offerRow === row && nearby.offerId) {
      invoke('nearby_cancel_offer', { offerId: nearby.offerId }).catch(() => {});
    } else {
      nearbyStatus('Waiting on the last offer. Tap that device again to take it back.');
    }
    return;
  }
  if (!liveSend) {
    toast({ title: 'Choose files first', sub: 'Then select this device to send them.' });
    $('#pick-file').focus();
    return;
  }
  const { els, id: transferId } = liveSend;
  const who = d.name || 'the device';
  setOffering(true);
  nearby.offerRow = row; nearby.offerId = null;
  const sendBtn = row && row.querySelector('.js-send');
  const sendLabelText = sendBtn ? sendBtn.textContent : '';
  if (row) row.classList.add('busy');
  if (sendBtn) sendBtn.textContent = 'Take back';
  els.status.textContent = `Asking ${who}, waiting for them to accept.`;
  const done = () => {
    setOffering(false);
    nearby.offerRow = null; nearby.offerId = null;
    if (row) row.classList.remove('busy');
    if (sendBtn) sendBtn.textContent = sendLabelText;
  };
  const ch = makeChannel();
  ch.onmessage = (u) => {
    if (!live.has(transferId)) { done(); return; }
    switch (u.kind) {
      case 'waiting': break;
      case 'accepted':
        done();
        // Remember this peer only when its transfer completes.
        els.peer = { ...d, name: u.name || d.name };
        els.status.textContent = `${u.name || d.name || 'They'} accepted, sending…`;
        if (els.svg) { els.svg.dataset.lit = '1'; els.svg.classList.remove('connecting'); igniteNode(els.svg, '.w-node.peer'); }
        break;
      case 'declined':
        // The send keeps going: the code still works for someone else.
        done();
        els.status.setAttribute('aria-live', 'assertive');
        els.status.textContent = u.unseen
          ? `${who} is not taking offers right now. The code still works.`
          : `${who} declined. The code still works for someone else.`;
        break;
      case 'failed':
        done();
        els.status.setAttribute('aria-live', 'assertive');
        els.status.textContent = `${u.reason || 'Could not reach ' + who + '.'} The code still works.`;
        break;
      case 'withdrawn':
        done();
        els.status.textContent = 'Offer taken back. The code still works.';
        break;
    }
  };
  invoke('nearby_offer', { endpointId: d.endpointId, transferId, onUpdate: ch })
    .then((offerId) => { if (nearby.offering && nearby.offerRow === row) nearby.offerId = offerId; })
    .catch((e) => {
      done();
      els.status.setAttribute('aria-live', 'assertive');
      els.status.textContent = (typeof e === 'string' && e) || 'Could not start the nearby offer.';
      console.warn(e);
    });
}

/* ---- incoming: the consent dialog ---- */
let offerState = null, offerLastFocus = null;
function offerPeer(offer) {
  return { endpointId: offer.fromEndpointId, name: offer.deviceName, fingerprint: offer.fingerprint };
}
const OFFER_TTL_MS = 112000; // just inside the sender's 115s self-decline
function anyModalOpen() {
  return !$('#nearby-offer-modal').classList.contains('hidden')
    || !$('#recv-preview').classList.contains('hidden')
    || !$('#sheet-settings').classList.contains('hidden')
    || !$('#sheet-text').classList.contains('hidden')
    || !$('#drawer').classList.contains('hidden')
    || !$('#onboarding').classList.contains('hidden');
}
function enqueueOffer(offer) {
  if (!offer || !offer.offerId) return;
  if (nearby.offers.has(offer.offerId)) return;
  nearby.offers.set(offer.offerId, offer);
  nearby.queue.push(offer);
  showNextOffer();
}
function showNextOffer() {
  if (offerState || anyModalOpen()) return;
  const next = nearby.queue.shift();
  if (next) {
    showOfferModal(next);
    // Trusted peers still wait their turn and never bypass the file preview.
    if (PREFS.skipCodeForTrusted && isTrusted(next.fromEndpointId)) $('#offer-accept').click();
  }
}
function showOfferModal(offer) {
  nearby.offers.set(offer.offerId, offer);
  // An offer is the one thing that needs a decision: say so on the tray icon.
  trayHeld = true; setTrayState('attention');
  // …and notify, but only if the user could not have seen the dialog.
  notify({
    title: (offer.deviceName || 'A nearby device') + ' wants to send you files',
    sub: `${offer.fileCount} file${offer.fileCount === 1 ? '' : 's'} · ${fmtBytes(offer.totalBytes)}`,
    kind: 'warn',
    action: { label: 'Review', onClick: () => invoke('show_main').catch(() => {}) },
  });
  offerState = offer;
  offerLastFocus = document.activeElement;
  $('#offer-device').textContent = offer.deviceName || 'A nearby device';
  $('#offer-count').textContent = offer.fileCount + ' file' + (offer.fileCount === 1 ? '' : 's');
  $('#offer-size').textContent = fmtBytes(offer.totalBytes) + ' · you will see the full list before saving';
  $('#offer-fp').textContent = offer.fingerprint || '···';
  $('#offer-note').textContent = 'Nothing is received until you accept. Declining tells them instantly.';
  const acceptBtn = $('#offer-accept'); acceptBtn.disabled = false; acceptBtn.textContent = 'Accept & preview';
  invoke('my_fingerprint').then((fp) => { $('#offer-my-fp').textContent = fp; }).catch(() => {});
  $('#nearby-offer-modal').classList.remove('hidden');
  if (nearby.offerTimer) clearTimeout(nearby.offerTimer);
  nearby.offerTimer = setTimeout(() => expireOfferModal(offer.offerId), OFFER_TTL_MS);
  // "Auto-declines in m:ss" — say what will happen, not just that time passes.
  let left = Math.round(OFFER_TTL_MS / 1000);
  const tick = () => {
    if (!offerState || offerState.offerId !== offer.offerId) return;
    const m = Math.floor(left / 60), s = String(left % 60).padStart(2, '0');
    $('#offer-countdown').textContent = `Auto-declines in ${m}:${s}`;
    left--;
  };
  tick();
  if (nearby.countdown) clearInterval(nearby.countdown);
  nearby.countdown = setInterval(tick, 1000);
  $('#offer-decline').focus();
}
function expireOfferModal(offerId) {
  if (!offerState || offerState.offerId !== offerId) return;
  nearby.offers.delete(offerId);
  clearInterval(nearby.countdown);
  $('#offer-note').textContent = 'This offer expired. Ask them to send again.';
  $('#offer-countdown').textContent = '';
  $('#offer-accept').disabled = true;
  setTimeout(() => { if (offerState && offerState.offerId === offerId) closeOfferModal(); }, 1600);
}
function closeOfferModal(showNext = true) {
  trayHeld = false;
  broadcastLive();
  if (nearby.offerTimer) { clearTimeout(nearby.offerTimer); nearby.offerTimer = null; }
  if (nearby.countdown) { clearInterval(nearby.countdown); nearby.countdown = null; }
  if (offerState) nearby.offers.delete(offerState.offerId);
  $('#nearby-offer-modal').classList.add('hidden');
  $('#offer-countdown').textContent = '';
  offerState = null;
  if (offerLastFocus && offerLastFocus.focus) offerLastFocus.focus();
  if (showNext) showNextOffer();
}
$('#offer-accept').addEventListener('click', async () => {
  const offer = offerState; if (!offer) return;
  const acceptBtn = $('#offer-accept');
  acceptBtn.disabled = true; acceptBtn.textContent = 'Connecting…';
  let ok = true;
  try { await invoke('nearby_respond', { offerId: offer.offerId, accept: true }); } catch (_) { ok = false; }
  const ticket = offer.ticket;
  if (!ok) { acceptBtn.textContent = 'Accept & preview'; expireOfferModal(offer.offerId); return; }
  if (offerState !== offer || !nearby.offers.has(offer.offerId)) return;
  closeOfferModal(false);
  // Same verified preview as the code flow: names and sizes come from the
  // manifest the code commits to, not from the sender's claim in the offer.
  openPreview(ticket, recvDest || PREFS.destDir || null, offerPeer(offer));
});
$('#offer-decline').addEventListener('click', async () => {
  const offer = offerState; if (!offer) { closeOfferModal(); return; }
  closeOfferModal();
  try { await invoke('nearby_respond', { offerId: offer.offerId, accept: false }); } catch (_) {}
});
// As with the preview, dismissing the offer is a decline, so the sender hears
// at once instead of waiting out the timer.
$('#nearby-offer-modal').addEventListener('click', (e) => { if (e.target.id === 'nearby-offer-modal') $('#offer-decline').click(); });

/* The sender took an offer back, or it expired, before it was answered here:
   close its dialog, or drop it from the queue if it was still waiting. */
function withdrawOffer(offerId) {
  if (!offerId) return;
  nearby.queue = nearby.queue.filter((o) => o.offerId !== offerId);
  nearby.offers.delete(offerId);
  if (offerState && offerState.offerId === offerId) {
    clearInterval(nearby.countdown);
    $('#offer-note').textContent = 'They took this offer back.';
    $('#offer-countdown').textContent = '';
    $('#offer-accept').disabled = true;
    setTimeout(() => { if (offerState && offerState.offerId === offerId) closeOfferModal(); }, 1600);
  }
}

// Keep keyboard navigation within an open dialog, including the preview.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const dialog = $('[role=dialog]:not(.hidden)');
  if (!dialog) return;
  const stops = [...dialog.querySelectorAll('button:enabled, input:enabled, textarea, a[href], [tabindex="0"]')]
    .filter((el) => el.getClientRects().length);
  const first = stops[0], last = stops[stops.length - 1];
  if (!dialog.contains(e.target) || e.target === (e.shiftKey ? first : last)) {
    e.preventDefault();
    (e.shiftKey ? last : first)?.focus();
  }
});

/* Escape closes the topmost overlay and returns focus to its trigger. */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('#nearby-offer-modal').classList.contains('hidden')) return $('#offer-decline').click();
  if (!$('#recv-preview').classList.contains('hidden')) return $('#preview-decline').click();
  if (!$('#sheet-text').classList.contains('hidden')) return closeTextSheet();
  if (!$('#drawer').classList.contains('hidden')) return closeDrawer();
  if (!$('#sheet-settings').classList.contains('hidden')) return closeSettings();
});

[$('#nearby-toggle'), $('#nearby-toggle-2')].forEach((t) => { if (t) t.addEventListener('click', toggleNearby); });
if (HAS_TAURI && TAURI.event && TAURI.event.listen) {
  TAURI.event.listen('nearby-offer', (ev) => enqueueOffer(ev.payload)).catch(() => {});
  TAURI.event.listen('nearby-offer-withdrawn', (ev) => withdrawOffer(ev.payload && ev.payload.offerId)).catch(() => {});
}

/* ====================== A1 / A2: first-run setup =========================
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
  syncHeader();
  $(step === 2 ? '#onboard-name' : '#onboard-start').focus();
}
function hideOnboarding() {
  $('#onboarding').classList.add('hidden');
  syncHeader();
  $('.nav .is-active').focus();
  showNextOffer();
}
$('#onboard-start').addEventListener('click', () => showOnboarding(2));
$('#onboard-name').addEventListener('input', () => $('#onboard-name').closest('.code-field').classList.remove('bad'));
$('#onboard-back').addEventListener('click', () => showOnboarding(1));
$('#onboard-nearby').addEventListener('click', (e) => {
  const b = e.currentTarget;
  b.setAttribute('aria-checked', b.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
});
$('#onboard-dest-change').addEventListener('click', async () => {
  const dir = await invoke('pick_dest_dir').catch(() => null);
  if (dir) { $('#onboard-dest').textContent = dir; $('#onboard-dest').title = dir; }
});
$('#onboard-finish').addEventListener('click', async () => {
  const btn = $('#onboard-finish'); btn.disabled = true;
  const name = ($('#onboard-name').value || '').trim();
  const on = $('#onboard-nearby').getAttribute('aria-checked') === 'true';
  const dest = $('#onboard-dest').title || $('#onboard-dest').textContent;
  // Each choice is saved on its own, so one refusal cannot skip the others,
  // and a name the engine refuses keeps setup open to fix it.
  if (!await setPref('nearbyOn', on) ||
      (dest && dest !== 'Downloads' && !await setPref('destDir', dest))) {
    btn.disabled = false;
    return;
  }
  if (name) {
    try { await invoke('set_device_name', { name }); }
    catch (e) {
      const field = $('#onboard-name').closest('.code-field');
      field.classList.add('bad', 'shake'); setTimeout(() => field.classList.remove('shake'), 400);
      toast({ title: 'That name cannot be used', sub: String((e && e.message) || e), kind: 'error' });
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

/* Push loaded preferences into the chrome that displays them. */
function applyPrefsToUi() {
  const dest = PREFS.destDir || DEFAULT_DEST;
  if (dest) {
    const l = $('#default-folder-label'); l.textContent = dest; l.title = dest;
    recvDest = dest; setDestLabel(dest);
  }
  if (PREFS.deviceName) {
    $('#device-name').textContent = PREFS.deviceName;
    $('#set-device-name').textContent = PREFS.deviceName;
  }
  applyTheme(PREFS.theme || 'auto');
  syncSettingSwitches();
  renderTrusted();
}

/* ================================= init ================================== */
(async function init() {
  await loadPrefs();
  initNotifications();
  const [dest, version, endpoint, name, fp] = await Promise.all(
    ['default_dest_dir', 'app_version', 'my_endpoint_id', 'device_name', 'my_fingerprint']
      .map((cmd) => invoke(cmd).catch(() => null))
  );
  DEFAULT_DEST = dest;
  applyPrefsToUi();
  if (version) {
    $('#app-version').textContent = 'v' + version;
    $('#app-version-2').textContent = 'v' + version;
  }
  if (endpoint) {
    $('#endpoint-id').textContent = endpoint;
    $('#endpoint-id').title = endpoint;
    setStatus('Ready to transfer', 'up');
  } else {
    $('#endpoint-id').textContent = HAS_TAURI ? '(unavailable)' : '(preview — run inside the app)';
    $('#copy-id').disabled = true;
    setStatus(HAS_TAURI ? 'Device unavailable' : 'Preview mode', 'warn');
  }
  if (name) { $('#device-name').textContent = name; $('#set-device-name').textContent = name; }
  if (fp) $('#set-fp').textContent = fp;

  // First run owns the window until setup is finished.
  if (!HAS_TAURI) {
    // The static webview is useful for layout review without the desktop shell.
    nearby.on = false;
    nearbySetSwitch(false);
    nearbyStatus('Desktop app required');
  } else if (!PREFS.onboarded) {
    $$('.onboard-ver').forEach((el) => { el.textContent = $('#app-version').textContent || ''; });
    $('#onboard-name').value = name || '';
    $('#onboard-fp').textContent = fp || '—';
    $('#onboard-nearby').setAttribute('aria-checked', String(PREFS.nearbyOn));
    $('#onboard-dest').textContent = PREFS.destDir || DEFAULT_DEST || 'Downloads';
    $('#onboard-dest').title = PREFS.destDir || DEFAULT_DEST || '';
    showOnboarding(1);
  } else {
    changeNearby(PREFS.nearbyOn);
  }
  renderDevices();
  renderActivityLive();

  // The tray panel hands work to the window that owns the pipelines.
  if (HAS_TAURI && TAURI.event && TAURI.event.listen) {
    TAURI.event.listen('tray-send', (ev) => { showPanel('send'); startSend(ev.payload); }).catch(() => {}); // a path or a list
    TAURI.event.listen('tray-code', (ev) => {
      if (anyModalOpen()) {
        toast({ title: 'Finish the open dialog first', sub: 'Paste the code again in Receive.', kind: 'warn' });
        return;
      }
      showPanel('receive');
      $('#recv-code-input').value = ev.payload;
      $('#recv-code-input').dispatchEvent(new Event('input'));
      submitCode();
    }).catch(() => {});
  }
})();
