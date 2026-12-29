// The shipped window and tray panel in a real browser, against a scripted
// shell, and the website. Sockets and storage are tested for real in core/tests.
//
//   node tests/ui.cjs [part of a name]
//
// Needs Playwright. The app's window is Chromium on Windows and WebKit on macOS
// and Linux: BROWSER=webkit runs the same tests in that one. CHROMIUM_PATH is
// for a Chromium that Playwright did not install.
const playwright = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { existsSync, readFileSync, readdirSync } = require('node:fs');

const ROOT = path.join(__dirname, '..');
const read = (name) => readFileSync(path.join(ROOT, name), 'utf8');
const VERSION = JSON.parse(read('src-tauri/tauri.conf.json')).version;

/* What the interface asks of the shell. Handlers can be replaced per test. */
function mockBridge({ onboarded, version, launch }) {
  const prefs = { onboarded, deviceName: 'Studio Mac', nearbyOn: true, trusted: [], theme: 'dark', trayOnClose: true, launchIdent: true };
  const events = {}, calls = [], sends = {}, receives = {};
  let sent = 0;
  const stream = (map, id, onEvent) => { map[id] = (m) => onEvent.onmessage({ id, ...m }); return id; };
  const handlers = {
    get_settings: () => prefs,
    set_pref: ({ key, value }) => { prefs[key] = value; return prefs; },
    set_device_name: ({ name }) => { prefs.deviceName = name; return prefs; },
    trust_remember: ({ device }) => { prefs.trusted.push({ ...device, transfers: 1, lastSeen: 1 }); return prefs; },
    app_version: () => version,
    my_endpoint_id: () => 'abc'.repeat(20),
    my_fingerprint: () => '042 112 123 456',
    device_name: () => prefs.deviceName,
    default_dest_dir: () => '/home/user/Downloads',
    nearby_list: () => [],
    list_transfers: () => [],
    take_opened_with: () => [],
    // A launch waits for the test to say go, so a slow machine cannot miss it.
    take_launch: () => launch && new Promise((go) => { stub.launch = go; }),
    paste_files: () => [],
    pick_paths: () => ['/Music/song.wav'],
    pick_dest_dir: () => '/media/drive',
    find_code: ({ text }) => {
      const code = /blob[a-z0-9]+/i.exec(text)?.[0] || null;
      return code === 'blobcut' ? { code: null, cutOff: true } : { code, cutOff: false };
    },
    space_for: ({ bytes }) => ({ free: 5e9, needed: bytes * 2, verdict: 'ok' }),
    qr_svg: () => '<svg viewBox="0 0 1 1"></svg>',
    inspect_ticket: () => ({ files: [{ name: 'a.txt', size: 1 }], totalBytes: 1, route: 'direct' }),
    start_send: ({ onEvent }) => stream(sends, 'tx' + (++sent), onEvent),
    start_receive: ({ onEvent }) => stream(receives, 'rx', onEvent),
    start_receive_selected: ({ onEvent }) => stream(receives, 'rx', onEvent),
    resume_transfer: ({ id, onEvent }) => stream(receives, id, onEvent),
    cancel_transfer: ({ id }) => (sends[id] || receives[id])?.({ kind: 'cancelled' }),
    pause_transfer: ({ id }) => receives[id]({ kind: 'paused' }),
    nearby_offer: ({ onUpdate }) => { window.stub.answer = (m) => onUpdate.onmessage(m); return 'offer'; },
  };
  window.stub = { prefs, events, calls, handlers, sends, receives, broadcasts: [], clipboard: '', sounding: 0 };
  if (window.AudioContext) window.AudioContext = class extends AudioContext {
    constructor() { super(); stub.sounding++; }
    close() { stub.sounding--; return super.close(); }
  };
  stub.called = (cmd) => calls.filter(([c]) => c === cmd).map(([, args]) => args);
  Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: async (text) => { stub.clipboard = text; }, readText: async () => stub.clipboard,
  } });
  window.__TAURI__ = {
    core: { Channel: class {}, invoke: async (cmd, args) => { calls.push([cmd, args]); return handlers[cmd]?.(args); } },
    event: {
      listen: async (name, handler) => { events[name] = handler; },
      emit: async (name, payload) => { stub.broadcasts.push([name, payload]); },
    },
  };
}

/** A window with helpers, closed and checked for script errors afterwards. */
async function open(browser, { file = 'index.html', size = [920, 640], onboarded = true, launch = false, reducedMotion = launch ? 'no-preference' : 'reduce' } = {}) {
  const page = await browser.newPage({ viewport: { width: size[0], height: size[1] }, reducedMotion });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The shell allows nothing inline. Neither does this.
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(mockBridge, { onboarded, version: VERSION, launch });
  await page.route('**/*', (route) => {
    const name = path.basename(new URL(route.request().url()).pathname);
    return route.fulfill({ path: path.join(ROOT, 'ui', name),
      headers: name.endsWith('.html') ? { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'; img-src 'self' data:" } : undefined });
  });
  await page.goto('http://localhost/' + file);
  const t = {
    page, errors,
    run: (fn, arg) => page.evaluate(fn, arg),
    click: (s) => page.locator(s).click(),
    visible: (s) => page.locator(s).first().waitFor({ state: 'visible' }),
    gone: (s) => page.locator(s).waitFor({ state: 'hidden' }),
    count: (s) => page.locator(s).count(),
    text: async (s) => (await page.locator(s).first().innerText()).trim(),
    focused: () => page.evaluate(() => document.activeElement.id || document.activeElement.className),
    calls: (cmd) => page.evaluate((c) => stub.called(c), cmd),
    /** Wait until a selector's text matches. */
    async says(s, pattern) {
      try { await page.waitForFunction(([sel, src]) => new RegExp(src).test(document.querySelector(sel)?.innerText || ''), [s, pattern.source]); }
      catch (_) { assert.match(await t.text(s), pattern, s); }
    },
    async paste(text, { target = 'body', html = false } = {}) {
      await page.evaluate(([value, sel, rich]) => {
        const data = new DataTransfer();
        if (value) data.setData('text/plain', value);
        if (rich) data.setData('text/html', `<b>${value}</b>`);
        document.querySelector(sel).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      }, [text, target, html]);
    },
    async fits(s) {
      const box = await page.locator(s).first().boundingBox();
      const { width, height } = page.viewportSize();
      assert(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `${s} must fit: ${JSON.stringify(box)}`);
    },
    async close() { assert.deepEqual(errors, []); await page.close(); },
  };
  return t;
}
const TICKET = 'blobprivate';
/** A send whose code is ready. */
const ready = async (t, id, files = 2) => {
  await t.page.waitForFunction((i) => stub.sends[i], id);
  await t.run(([i, n]) => stub.sends[i]({ kind: 'ready', ticket: i === 'tx1' ? 'blobprivate' : 'blob' + i, skipped: 0, files: n, bytes: 2.5e6 }), [id, files]);
};
const DEVICE = { endpointId: 'peer', name: 'Rana’s MacBook', os: 'macos', fingerprint: '311 902 554 120' };
/** Put devices on the network and wait for their tiles. */
const network = async (t, devices) => {
  await t.run((list) => { stub.handlers.nearby_list = () => list; }, devices);
  await t.click('#nearby-toggle');
  await t.click('#nearby-toggle');
  await t.page.waitForFunction((n) => document.querySelectorAll('.device').length === n, devices.length);
};

/* In the page: what has an outline and is not something to press or type in. */
function outlined() {
  const mayHave = '.btn-ghost, .code-field, .text-area, .switch-track, .w-node, .w-head, .w-cross, input';
  return [...new Set([...document.body.querySelectorAll('*')].filter((el) => {
    const s = getComputedStyle(el);
    return !el.matches(mayHave) && el.checkVisibility() && ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(s[`border${side}Width`]));
  }).map((el) => `${el.tagName} .${el.className}`))];
}
/* Every visible text against what is really behind it (WCAG 2.2 AA). */
function lowContrast() {
  const parse = (c) => {
    const n = c.match(/[\d.]+/g).map(Number);
    return c.startsWith('color(srgb') ? [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1] : [n[0], n[1], n[2], n[3] ?? 1];
  };
  const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3])).concat(1);
  const light = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; })
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const failures = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement;
    if (!walk.currentNode.textContent.trim() || el.closest('.sr-only, :disabled, script, [inert]')) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !el.checkVisibility()) continue;
    const layers = [];
    for (let p = el; p; p = p.parentElement) {
      const c = parse(getComputedStyle(p).backgroundColor);
      if (c[3]) layers.push(c);
      if (c[3] === 1 || p.matches('.on-blue')) break;
    }
    // The title bar has no background of its own: the blue field runs under it.
    let back = el.closest('.on-blue') ? parse(getComputedStyle($('.drop-hero')).backgroundColor) : [255, 255, 255, 1];
    for (const c of layers.reverse()) back = over(c, back);
    const style = getComputedStyle(el);
    const front = over(parse(style.color), back);
    const [a, b] = [light(front), light(back)];
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    const size = parseFloat(style.fontSize), large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) failures.push(`${ratio.toFixed(2)} "${walk.currentNode.textContent.trim().slice(0, 40)}" .${el.className}`);
  }
  return [...new Set(failures)];
}

const tests = {
  async 'setup, themes, keyboard navigation and frame sizes'(browser) {
    const t = await open(browser, { onboarded: false });
    await t.visible('#onboard-start');
    await t.fits('#onboard-start');
    await t.click('#onboard-start');
    await t.fits('#onboard-finish');
    await t.click('#onboard-finish');
    await t.visible('#nearby-panel');
    assert.equal((await t.calls('list_transfers')).length, 0, 'the history is read when it is shown');
    for (const [width, height] of [[1280, 840], [1040, 745], [920, 640]]) {
      await t.page.setViewportSize({ width, height });
      await t.run(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      for (const s of ['#send-pick', '#pick-folder', '#nearby-panel', '.statusbar', '.tb-controls']) await t.fits(s);
      const apart = await t.run(() => {
        const box = (s) => $(s).getBoundingClientRect();
        return box('#send-pick').bottom <= box('#nearby-panel').top && box('.nav').right < box('.utilities').left
          && box('.utilities').right <= box('.tb-controls').left;
      });
      assert(apart, `nothing overlaps at ${width}x${height}`);
      await t.click('#tab-about');
      await t.run(() => $('.profile img').decode());
      for (const s of ['.profile img', '.colophon', '.profile .links']) await t.fits(s);
      await t.page.keyboard.press('ArrowRight');
      await t.visible('#pick-file');
    }
    await t.click('#open-settings');
    await t.click('#settings-about');
    await t.visible('#panel-about');
    assert.equal(await t.focused(), 'tab-about');
    assert.equal(await t.text('#app-version-2'), 'v' + VERSION);
    await t.click('.links [data-url="https://akoum.me/"]');
    assert.equal((await t.calls('open_external'))[0].url, 'https://akoum.me/');
    await t.click('#quick-theme');
    await t.page.waitForSelector('html[data-theme=light]');
    await t.page.keyboard.press('Control+,');
    await t.click('[data-theme-set=dark]');
    await t.page.waitForSelector('html[data-theme=dark]');
    await t.page.keyboard.press('Escape');
    await t.gone('#sheet-settings');
    await t.page.keyboard.press('Control+2');
    await t.fits('#recv-start');
    assert.equal(await t.page.textContent('#page-title'), 'Receive');
    await t.close();
  },

  async 'opening: the launch animation never stands in the way'(browser) {
    /** Dropwire just opened, with the animation on screen for as long as it may. */
    const launch = async (options) => {
      const t = await open(browser, { launch: true, ...options });
      await t.page.waitForFunction(() => stub.launch);
      await t.run(() => { identArt.ms = 60000; stub.launch(true); });
      await t.visible('#ident svg');
      return t;
    };
    const quiet = async (t) => {
      await t.page.waitForFunction(() => !document.getElementById('ident') && !stub.sounding);
      assert.equal(await t.run(() => document.getAnimations().filter((a) => a.playState === 'running').length), 0);
    };

    // By itself: the app starts under it, and it leaves nothing behind.
    let t = await open(browser, { launch: true });
    await t.page.waitForFunction(() => stub.launch);
    await t.run(() => { identArt.ms = 700; stub.launch(true); });
    await t.visible('#ident svg');
    await t.page.waitForFunction(() => stub.called('nearby_start').length === 1);
    assert.equal(await t.count('#ident'), 1, 'nearby devices are found while it plays');
    await quiet(t);
    await t.close();

    // It ends even when the picture says it takes a minute.
    t = await launch();
    await t.page.waitForFunction(() => !document.getElementById('ident'), null, { timeout: 7000 });
    await quiet(t);
    await t.close();

    // The key that skips it does not press the button underneath, however long
    // it is held. The next one does.
    t = await launch({ onboarded: false });
    await t.visible('#onboard-start');
    await t.page.keyboard.down('Enter');
    await t.page.keyboard.down('Enter');
    await quiet(t);
    await t.page.keyboard.up('Enter');
    await t.visible('#onboard-start');
    await t.page.keyboard.press('Enter');
    await t.visible('#onboard-finish');
    await t.close();

    // A click skips it too, and a shortcut does its own work at the same time.
    t = await launch();
    const button = await t.page.locator('#pick-file').boundingBox();
    await t.page.mouse.click(button.x + 20, button.y + 20);
    await quiet(t);
    assert.equal((await t.calls('pick_paths')).length, 0);
    await t.close();
    t = await launch();
    await t.page.keyboard.press('Control+2');
    await t.visible('#recv-code-input');
    await quiet(t);
    await t.close();

    // The window can be closed while it plays.
    t = await launch();
    assert(await t.run(() => {
      const b = $('#win-close').getBoundingClientRect();
      return $('#win-close').contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }), 'the close button is above it');
    // Someone who wants to send a file comes first: gone in the same moment.
    assert.equal(await t.run(() => {
      stub.events['nearby-offer']({ payload: { offerId: 'o', fromEndpointId: 'z', deviceName: 'Z', ticket: 'blobz', fileCount: 1, totalBytes: 9 } });
      return !!document.getElementById('ident');
    }), false);
    await t.visible('#nearby-offer-modal');
    assert.equal(await t.focused(), 'offer-decline');
    await t.close();

    // So do files: handed over, or held over the window.
    t = await launch();
    await t.run(() => { stub.handlers.take_opened_with = () => ['/Music/song.wav']; stub.events['opened-with']({}); });
    await t.visible('.xfer');
    await quiet(t);
    await t.close();
    t = await launch();
    await t.run(() => onDrag({ type: 'enter', position: { x: 10, y: 10 } }));
    assert.equal(await t.count('#ident'), 0);
    await t.close();

    // Motion turned off while it plays, motion off from the start, and a shell
    // that says no: straight to the window.
    t = await launch();
    await t.page.emulateMedia({ reducedMotion: 'reduce' });
    await quiet(t);
    await t.close();
    t = await open(browser);
    assert.equal(await t.count('#ident'), 0);
    assert.equal((await t.calls('take_launch')).length, 0);
    await t.click('#open-settings');
    await t.click('#ident-toggle');
    assert.deepEqual((await t.calls('set_pref')).pop(), { key: 'launchIdent', value: false });
    assert.equal(await t.page.getAttribute('#ident-toggle', 'aria-checked'), 'false');
    await t.close();
    t = await open(browser, { reducedMotion: 'no-preference' });
    await t.page.waitForFunction(() => !document.getElementById('ident'));
    assert.equal(await t.run(() => stub.sounding), 0);
    await t.close();
  },

  async 'preview: 100,000 files, choices, late answers'(browser) {
    const t = await open(browser);
    await t.click('#tab-receive');
    // Close an inspection that is still running and try the same code again.
    // Its late answer belongs to the first request, even for an equal code.
    await t.run(() => { stub.handlers.inspect_ticket = () => new Promise((done) => { stub.old = done; }); });
    await t.page.fill('#recv-code-input', 'blobexample');
    await t.click('#recv-start');
    await t.click('#preview-decline');
    await t.gone('#recv-preview');
    const ms = await t.run(async () => {
      const files = Array.from({ length: 100000 }, (_, i) => ({ name: 'file-' + i, size: 2 }));
      stub.handlers.inspect_ticket = () => ({ files, totalBytes: 200000, route: 'direct' });
      // The best of three: the first one also pays for a new browser's first paint, slow code is slow every time.
      const times = [];
      for (let i = 0; i < 3; i++) {
        if (i) { declinePreview(); await new Promise((done) => setTimeout(done, 50)); }
        const start = performance.now();
        openPreview('blobexample', '/home/user/Downloads');
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        times.push(Math.round(performance.now() - start));
      }
      stub.old({ files: [{ name: 'wrong', size: 1 }], totalBytes: 1 });
      return Math.min(...times);
    });
    assert(ms < 500, `100,000 files took ${ms} ms`);
    assert.equal(await t.count('#preview-files li'), 100);
    await t.says('#preview-summary', /100,000 files/);
    await t.fits('#preview-accept');
    await t.click('#preview-all');
    assert(await t.page.isDisabled('#preview-accept'));
    await t.click('[data-index="3"]');
    await t.click('#preview-next');
    await t.click('[data-index="105"]');
    assert.equal(await t.text('#preview-seltotal'), '4 B');
    await t.click('#preview-prev');
    assert(await t.page.isChecked('[data-index="3"]'));
    assert.equal((await t.calls('start_receive_selected')).length, 0, 'nothing starts before it is accepted');
    // The folder can still change, and the space is checked for that folder.
    await t.click('#preview-change');
    await t.says('#preview-dest', /media\/drive/);
    await t.page.waitForFunction(() => stub.called('space_for').at(-1)?.dest === '/media/drive' && stub.called('space_for').at(-1).bytes === 4);
    await t.says('#preview-space', /free/);
    await t.click('#preview-accept');
    const [args] = await t.calls('start_receive_selected');
    assert.deepEqual([args.selected, args.dest], [[3, 105], '/media/drive']);
    assert.equal(await t.count('#preview-files li'), 0);
    // Done can come before the command has answered.
    await t.run(() => stub.receives.rx({ kind: 'done', stats: { bytes: 4, seconds: 1, renamed: [{ name: 'old', savedAs: 'new' }] } }));
    assert.equal(await t.run(() => live.size), 0);
    assert.match(await t.page.textContent('#recv-list details'), /old → new/);
    await t.click('#recv-list .js-cancel');
    await t.page.waitForSelector('#recv-list .xfer', { state: 'detached' });
    // Not enough room: said before anything is downloaded, and not forbidden.
    await t.run(() => { stub.handlers.space_for = ({ bytes }) => ({ free: 1, needed: bytes, verdict: 'short' }); openPreview('blobexample', '/x'); });
    await t.says('#preview-space', /Not enough room/);
    await t.says('#preview-accept', /Receive anyway/);
    await t.close();
  },

  async 'codes: a whole message, a cut code, your own code, no code'(browser) {
    const t = await open(browser);
    await t.click('#tab-receive');
    await t.paste('Hi!\n\nHere is the code:\nblobfriend\n\nBye', { target: '#recv-code-input' });
    await t.visible('#preview-accept');
    assert.deepEqual((await t.calls('inspect_ticket')).map((a) => a.ticket), ['blobfriend']);
    // Leaving the preview frees the code on the other side.
    await t.page.keyboard.press('Escape');
    await t.gone('#recv-preview');
    assert.deepEqual((await t.calls('send_control')), [{ ticket: 'blobfriend', kind: 'decline' }]);
    await t.paste('blobcut', { target: '#recv-code-input' });
    await t.says('#recv-error', /end of this code is missing/);
    assert.equal(await t.page.getAttribute('#recv-code-input', 'aria-invalid'), 'true');
    await t.page.fill('#recv-code-input', 'hello');
    assert.equal(await t.page.textContent('#recv-error'), '');
    await t.page.keyboard.press('Enter');
    await t.says('#recv-error', /no code in this/);
    // Pasted anywhere, on any tab, it opens as well.
    await t.click('#tab-about');
    await t.paste('see blobanywhere');
    await t.visible('#preview-accept');
    await t.page.keyboard.press('Escape');
    // Other text becomes a send. A file or a picture goes straight out.
    await t.paste('just words', { html: true });
    await t.visible('#sheet-text');
    assert.equal(await t.page.inputValue('#text-body'), 'just words');
    assert.equal((await t.calls('paste_files')).length, 1, 'rich text is not read as a picture');
    await t.page.keyboard.press('Escape');
    await t.run(() => { stub.handlers.paste_files = () => ['/tmp/Pasted image.png']; });
    await t.paste('');
    await ready(t, 'tx1');
    await t.says('#send-list .js-name', /Pasted image\.png/);
    await t.paste('blobprivate', { target: 'body', html: true });
    await t.says('#recv-error', /your own code/);
    // An unreachable sender says so, and offers to try again.
    await t.run(() => { stub.handlers.inspect_ticket = async () => { throw { kind: 'unreachable', message: 'x' }; }; });
    await t.paste('blobfar', { target: '#recv-code-input' });
    await t.says('#preview-title', /cannot be reached/);
    await t.run(() => { stub.handlers.inspect_ticket = () => ({ files: [{ name: 'a', size: 1 }], totalBytes: 1 }); });
    await t.click('#preview-accept');
    await t.says('#preview-accept', /Receive 1 file/);
    await t.close();
  },

  async 'sending: invitation, tray privacy, cancel, history, stop sharing'(browser) {
    const t = await open(browser);
    // Cancel before the shell has answered at all.
    await t.run(() => {
      stub.start = stub.handlers.start_send;
      stub.handlers.start_send = ({ onEvent }) => new Promise((done) => { stub.reply = () => { stub.sends.slow = (m) => onEvent.onmessage({ id: 'slow', ...m }); done('slow'); }; });
    });
    await t.click('#pick-file');
    await t.click('#send-list .js-cancel');
    await t.run(() => stub.reply());
    await t.page.waitForSelector('#send-list .xfer', { state: 'detached' });
    assert.deepEqual(await t.calls('cancel_transfer'), [{ id: 'slow' }]);

    await t.run(() => { stub.handlers.start_send = stub.start; });
    await t.click('#pick-file');
    await ready(t, 'tx1');
    await t.fits('.js-invite');
    await t.says('#send-list .js-sub', /2 files · 2\.4 MB/);
    await t.says('#status-text', /code is waiting/);
    await t.click('.js-invite');
    const message = await t.run(() => stub.clipboard);
    assert.match(message, /song\.wav/);
    assert.match(message, /https:\/\/akoum\.me\/products\/dropwire/);
    assert(message.split('\n').includes(TICKET), 'the code stands on a line of its own');
    await t.click('.js-more');
    await t.visible('.js-qr');
    assert.equal(await t.text('.js-code'), TICKET);
    assert(!await t.run((code) => JSON.stringify(stub.broadcasts).includes(code), TICKET), 'the tray never sees a code');

    await t.run(() => { stub.handlers.list_transfers = () => Array.from({ length: 250 }, (_, i) => ({
      id: String(i), direction: i % 2 ? 'send' : 'receive', name: 'Song ' + i, total_bytes: 4096, transferred: 1024, file_count: 1,
      status: i === 4 ? 'interrupted' : 'done', ticket: 'blobold', dest: '/home/user/Music', source: '/Music/' + i, created_at: 1.7e9 - i * 7200,
    })); });
    await t.click('#tab-activity');
    assert.equal(await t.count('#history-list .act-row'), 100);
    assert(await t.count('#history-list .act-day') > 5, 'grouped by day');
    await t.click('#more-history');
    assert.equal(await t.count('#history-list .act-row'), 200);
    await t.click('[data-filter=open]');
    assert.equal(await t.count('#history-list .act-row'), 1);
    await t.says('#history-list .js-meta', /1\.0 KB of 4\.0 KB arrived/);
    await t.click('[data-filter=all]');
    await t.page.fill('#act-search', 'song 24');
    assert.equal(await t.count('#history-list .act-row'), 11);
    await t.page.fill('#act-search', 'nothing like it');
    await t.visible('#act-none');
    await t.page.fill('#act-search', '');
    // Details never dial the other side.
    await t.click('#history-list .act-row >> nth=0');
    await t.visible('#drawer');
    await t.page.keyboard.press('Escape');
    assert.equal((await t.calls('inspect_ticket')).length, 0);

    // Progress never takes the focus away.
    await t.run(() => { stub.row = $('#act-live .act-id'); stub.row.focus(); stub.sends.tx1({ kind: 'transferring', total: 10, offset: 6, route: 'unknown' }); });
    await t.says('#act-live .js-pct', /60%/);
    assert(await t.run(() => document.activeElement === stub.row && stub.row.isConnected));
    await t.run(() => stub.sends.tx1({ kind: 'done', stats: { bytes: 10, seconds: 2 } }));
    await t.visible('.toast');
    await t.click('#tab-send');
    await t.says('#send-list .js-pct', /^Sent$/);
    await t.click('#send-list .js-cancel');
    await t.page.waitForSelector('#send-list .xfer', { state: 'detached' });
    assert.equal((await t.calls('cancel_transfer')).length, 2, 'stop sharing reaches the engine');
    await t.close();
  },

  async 'receiving: lost connection, pause, resume, failure'(browser) {
    const t = await open(browser);
    await t.click('#tab-receive');
    await t.paste('blobfriend', { target: '#recv-code-input' });
    await t.click('#preview-accept');
    await t.page.waitForFunction(() => stub.receives.rx);
    const emit = (m) => t.run((x) => stub.receives.rx(x), m);
    const card = '#recv-list .xfer';
    await emit({ kind: 'transferring', offset: 100e6, total: 400e6, route: 'direct' });
    await t.says(card + ' .js-pct', /25%/);
    await t.says(card + ' .js-route', /direct/);
    await emit({ kind: 'reconnecting', attempt: 1, waitMs: 9000 });
    await t.says(card + ' .js-rate', /Trying again in \d+ s/);
    await t.says('#status-text', /Reconnecting/);
    assert.equal(await t.run(() => live.get('rx').state), 'reconnecting');
    await t.click(card + ' button:text("Try now")');
    assert.equal((await t.calls('reconnect_now')).length, 1);
    await t.run(() => window.dispatchEvent(new Event('online')));
    assert.equal((await t.calls('reconnect_now')).length, 2, 'a network that returns is used at once');
    await emit({ kind: 'transferring', offset: 110e6, total: 400e6, route: 'relayed' });
    await t.says(card + ' .js-status', /Nothing was lost/);
    assert.equal(await t.run(() => $('#recv-list .w-gap').getAttribute('d').split('M').length - 1), 1, 'the trace shows where');
    await t.click(card + ' button:text("Pause")');
    await t.says(card + ' .js-rate', /Paused/);
    assert.equal(await t.run(() => live.size), 0);
    await t.click(card + ' button:text("Resume")');
    assert.deepEqual((await t.calls('resume_transfer')).map((a) => a.id), ['rx']);
    assert.equal(await t.count(card), 1, 'it goes on in the same card');
    await emit({ kind: 'transferring', offset: 120e6, total: 400e6, route: 'direct' });
    // A large download is not thrown away by one click.
    await t.click(card + ' .js-cancel');
    await t.says(card + ' .js-cancel', /Discard 114 MB\?/);
    assert.equal((await t.calls('cancel_transfer')).length, 0);
    await emit({ kind: 'error', code: 'diskFull', message: 'The disk is full.' });
    await t.says(card + ' .js-status', /disk is full/);
    await t.click(card + ' button:text("Change folder")');
    assert.equal((await t.calls('start_receive')).at(-1).dest, '/media/drive');
    await emit({ kind: 'done', stats: { bytes: 400e6, seconds: 8, already: 120e6, savedAs: 'a (1).txt', renamed: [{ name: 'a.txt', savedAs: 'a (1).txt' }] } });
    await t.says(card + ' .js-pct', /Received/);
    await t.says(card + ' .js-rate', /381 MB, the last 267 MB in 8\.0 s/);
    await t.says(card + ' .js-left', /33 MB\/s on average/);
    await t.click(card + ' button:text("Show in folder")');
    assert.equal((await t.calls('reveal_path')).at(-1).path, '/media/drive/a (1).txt', 'under the name it was given');
    // Activity too: the file of that name may be another one.
    await t.run(() => { stub.handlers.list_transfers = () => ['a (1).txt', undefined].map((saved_as, i) => ({
      id: 'old' + i, direction: 'receive', name: 'a.txt', saved_as, total_bytes: 4096, transferred: 4096, file_count: 1, status: 'done',
      ticket: 'blobold', dest: '/home/user/Music', created_at: 1.7e9 - i,
    })); });
    await t.click('#tab-activity');
    await t.click('#history-list button:text("Show in folder")');
    assert.equal((await t.calls('reveal_path')).at(-1).path, '/home/user/Music/a (1).txt');
    await t.click('#history-list button:text("Open folder")');
    assert.equal((await t.calls('reveal_path')).at(-1).path, '/home/user/Music', 'not known, so not guessed');
    await t.close();
  },

  async 'pace and endings: a stall, cancelling, the last one'(browser) {
    const t = await open(browser);
    const card = '#send-list .xfer';
    await t.click('#pick-file');
    await t.page.waitForFunction(() => stub.sends.tx1);
    await t.run(() => stub.sends.tx1({ kind: 'error', code: 'other', message: 'It broke.' }));
    // The next attempt has no name yet. Cancel is for that one, not the last.
    await t.run(() => {
      const start = stub.handlers.start_send;
      stub.handlers.start_send = async (args) => { await new Promise((go) => { stub.go = go; }); return start(args); };
    });
    await t.click(card + ' button:text("Try again")');
    await t.click(card + ' .js-cancel');
    assert.deepEqual(await t.calls('cancel_transfer'), []);
    await t.run(() => stub.go());
    await t.page.waitForSelector(card, { state: 'detached' });
    assert.deepEqual((await t.calls('cancel_transfer')).map((a) => a.id), ['tx2']);

    // A stall is one dip, and what comes after it is as fast as it was. On a
    // slow line, where the events are always this far apart, nothing is a stall.
    const pace = await t.run(() => {
      const feed = (steps) => { const m = new Meter(); let time = 0, at = 0; return steps.map(([dt, bytes]) => { m.push(at += bytes, time += dt); return m.rate(1, time); }); };
      const fast = Array(40).fill([.08, 8e6]);
      return { stall: feed([...fast, [25, 8e6], [.08, 8e6], [.08, 8e6]]).slice(-3), slow: feed(Array(9).fill([3, 16e3]).concat([[4, 16e3], [2, 16e3]])).slice(-4) };
    });
    assert(pace.stall[0] < 1e6 && pace.stall[1] > 99e6 && pace.stall[2] > 99e6, JSON.stringify(pace));
    assert(pace.slow.every((v) => v > 3.9e3 && v < 8.1e3), JSON.stringify(pace));

    // Nothing keeps running once the last transfer is gone.
    await t.click('#pick-file');
    await t.page.waitForFunction(() => stub.go);
    await t.run(() => stub.go());
    await t.page.waitForFunction(() => stub.sends.tx3);
    await t.run(() => stub.sends.tx3({ kind: 'transferring', total: 100, offset: 10, route: 'direct' }));
    assert(await t.run(() => ticker !== null));
    await t.run(() => stub.sends.tx3({ kind: 'cancelled' }));
    await t.page.waitForSelector(card, { state: 'detached' });
    assert.equal(await t.run(() => ticker), null);
    await t.close();
  },

  async 'nearby: tap a device, two waiting, take back, consent'(browser) {
    const t = await open(browser);
    // A slow answer must not fill the list again after sharing is off.
    await t.run(() => { stub.handlers.nearby_list = () => new Promise((done) => { stub.late = done; }); });
    await t.click('#nearby-toggle');
    await t.click('#nearby-toggle');
    await t.click('#nearby-toggle');
    await t.run(() => stub.late([{ endpointId: 'stale', name: 'Stale' }]));
    assert.equal(await t.count('.device'), 0);
    assert.equal(await t.text('#nearby-status'), 'Sharing is off');
    await t.click('#nearby-toggle');
    await network(t, [DEVICE, { ...DEVICE, endpointId: 'other', name: 'Studio PC', os: '<b>' }]);

    // One tap: choose files, get a code, ask that device.
    await t.says('.device', /Send files/);
    await t.click('.device >> nth=0');
    await ready(t, 'tx1');
    await t.page.waitForFunction(() => stub.answer);
    assert.deepEqual((({ endpointId, transferId }) => [endpointId, transferId])((await t.calls('nearby_offer'))[0]), ['peer', 'tx1']);
    await t.says('#send-list .js-status', /311 902 554 120.*042 112 123 456/);
    await t.says('.device', /Take back/);
    // The pulse that travels along the wire leaves it at the end. That must not
    // make the card scroll sideways (WebKit showed a scrollbar for it).
    assert.equal(await t.run(() => getComputedStyle(document.querySelector('#send-list')).overflowX), 'hidden');
    await t.click('.device >> nth=0');
    assert.equal((await t.calls('nearby_cancel_offer')).length, 1);
    await t.run(() => stub.answer({ kind: 'withdrawn' }));
    await t.says('#send-list .js-status', /Taken back/);
    await t.visible('.js-invite');
    await t.says('.device', /Send it/);

    // With two codes waiting it is never a guess.
    await t.click('#pick-file-2');
    await ready(t, 'tx2');
    await t.click('.device >> nth=0');
    await t.visible('#sheet-choose');
    assert.equal(await t.count('.choice'), 3);
    await t.click('.choice >> nth=1');
    await t.page.waitForFunction(() => stub.called('nearby_offer').length === 2);
    assert.equal((await t.calls('nearby_offer'))[1].transferId, 'tx1');
    await t.run(() => stub.answer({ kind: 'accepted', name: 'Rana’s MacBook' }));
    await t.run(() => { stub.sends.tx1({ kind: 'peerJoined' }); stub.sends.tx1({ kind: 'transferring', offset: 1e6, total: 2.5e6, route: 'unknown' }); });
    await t.says('#send-list .xfer:last-child .w-to', /Rana/);
    await t.run(() => stub.sends.tx1({ kind: 'peerLeft' }));
    await t.says('#send-list .xfer:last-child .js-rate', /receiver left/);
    await t.run(() => stub.sends.tx1({ kind: 'done', stats: { bytes: 2.5e6, seconds: 1 } }));
    assert.deepEqual((await t.calls('trust_remember')).map((a) => a.device.endpointId), ['peer']);

    // Files dropped on a device go to that device.
    await t.run(() => {
      onDrag({ type: 'enter', position: { x: 10, y: 10 } });
      const box = $('.drop-device[data-eid=other]').getBoundingClientRect();
      onDrag({ type: 'drop', position: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, paths: ['/a', '/b'] });
    });
    await ready(t, 'tx3');
    await t.page.waitForFunction(() => stub.called('nearby_offer').length === 3);
    assert.equal((await t.calls('nearby_offer'))[2].endpointId, 'other');
    assert(await t.page.isHidden('#drop-overlay'));

    // A request waits for the open dialog, and declining trusts nobody.
    await t.click('#open-settings');
    await t.run(() => stub.events['nearby-offer']({ payload: { offerId: 'o', fromEndpointId: 'new', deviceName: 'New', ticket: 'blobnearby', fileCount: 1, totalBytes: 9 } }));
    assert(await t.page.isHidden('#nearby-offer-modal'));
    await t.click('#settings-close');
    await t.click('#offer-accept');
    await t.visible('#preview-accept');
    await t.click('#preview-decline');
    await t.page.keyboard.press('Control+2');
    await t.paste('blobmanual', { target: '#recv-code-input' });
    await t.click('#preview-accept');
    await t.page.waitForFunction(() => stub.receives.rx);
    await t.run(() => stub.receives.rx({ kind: 'done', stats: { bytes: 1 } }));
    assert.equal((await t.calls('trust_remember')).length, 1);
    await t.close();
  },

  async 'dialogs: focus, window controls, messages, reading contrast, no borders'(browser) {
    const t = await open(browser);
    await network(t, [DEVICE]);
    await t.run(() => { stub.handlers.list_transfers = () => ['done', 'interrupted', 'error', 'cancelled'].map((status, i) => ({
      id: 'h' + i, direction: i % 2 ? 'receive' : 'send', name: 'Item ' + i, status, total_bytes: 9e6, transferred: 3e6, created_at: 1.7e9, ticket: 'blobz', dest: '/d', source: '/s' })); });
    for (const theme of ['dark', 'light']) {
      await t.run((name) => applyTheme(name), theme);
      const check = async (where) => {
        assert.deepEqual(await t.run(lowContrast), [], `${theme}: ${where}`);
        assert.deepEqual(await t.run(outlined), [], `${theme}: ${where}, no container has a border`);
      };
      await t.click('#tab-send');
      await check('send');
      await t.click('#tab-receive');
      await check('receive');
      await t.click('#tab-activity');
      await t.visible('#history-list .act-row');
      await check('activity');
      await t.click('#history-list .act-row >> nth=1');
      await check('details');
      await t.page.keyboard.press('Escape');
      await t.click('#tab-about');
      await check('about');
      await t.click('#open-settings');
      await check('settings');
      // The focus stays inside, and the window can still be closed.
      for (let i = 0; i < 40; i++) await t.page.keyboard.press('Tab');
      assert(await t.run(() => $('#sheet-settings').contains(document.activeElement)));
      assert(await t.run(() => {
        const b = $('#win-close').getBoundingClientRect();
        return $('#win-close').contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
      }), 'the close button is above the dialog');
      // A message never covers the dialog it comes up over.
      await t.run(() => toast({ title: 'Something happened', sub: 'And here is why.', kind: 'error' }));
      assert(await t.run(() => $('.toast').getBoundingClientRect().bottom <= $('#sheet-settings .sheet').getBoundingClientRect().top));
      await check('message');
      await t.click('.toast .js-close');
      await t.page.keyboard.press('Escape');
      assert.equal(await t.focused(), 'open-settings');
      await t.run(() => openTextSheet('words'));
      await check('text');
      await t.page.keyboard.press('Escape');
      await t.run(() => openPreview('blobx', '/d'));
      await t.visible('#preview-accept');
      await check('preview');
      await t.page.keyboard.press('Escape');
      await t.run((id) => stub.events['nearby-offer']({ payload: { offerId: id, fromEndpointId: 'z', deviceName: 'Z', ticket: 'blobz', fileCount: 1, totalBytes: 9 } }), theme);
      await t.visible('#nearby-offer-modal');
      await check('request');
      await t.click('#offer-decline');
      await t.run(() => onDrag({ type: 'enter', position: { x: 10, y: 10 } }));
      await check('drop');
      await t.run(() => onDrag({ type: 'leave' }));
    }
    // Cards in every state.
    await t.click('#tab-send');
    await t.click('#pick-file');
    await ready(t, 'tx1');
    const states = [null, { kind: 'transferring', offset: 1e6, total: 2.5e6 }, { kind: 'peerLeft' }, { kind: 'error', code: 'other', message: 'It stopped.' }];
    for (const event of states) {
      if (event) await t.run((m) => stub.sends.tx1(m), event);
      for (const theme of ['dark', 'light']) {
        await t.run((name) => applyTheme(name), theme);
        assert.deepEqual(await t.run(lowContrast), [], `${theme}: card after ${event?.kind || 'ready'}`);
        assert.deepEqual(await t.run(outlined), [], `${theme}: card after ${event?.kind || 'ready'}, no border`);
      }
    }
    await t.close();
  },

  async 'motion stops at once, and an idle window does nothing'(browser) {
    const t = await open(browser, { reducedMotion: 'no-preference' });
    await t.click('#pick-file');
    await ready(t, 'tx1');
    await network(t, [DEVICE]);
    await t.click('.device');
    await t.page.waitForFunction(() => stub.answer);
    const moving = () => t.run(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations === Infinity).length);
    assert.equal(await moving(), 1, 'the wire is looking for the other side');
    await t.page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await moving(), 0);
    await t.page.emulateMedia({ reducedMotion: 'no-preference' });
    await t.run(() => stub.answer({ kind: 'declined' }));
    await t.says('#send-list .js-status', /declined/);
    assert.equal(await moving(), 0);
    // Waiting for hours must cost nothing: no frames and no timers but the
    // look at the network every few seconds.
    await t.page.waitForTimeout(700);
    const work = await t.run(async () => {
      let frames = 0; const mutations = [];
      const raf = window.requestAnimationFrame;
      window.requestAnimationFrame = (f) => { frames++; return raf(f); };
      new MutationObserver((m) => { mutations.push(...m.map((x) => `${x.type} ${x.target.id || x.target.className} ${x.attributeName || ''}`)); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      await new Promise((done) => setTimeout(done, 3000));
      return { frames, mutations, ticker };
    });
    assert.deepEqual(work, { frames: 0, mutations: [], ticker: null });
    await t.close();
  },

  async 'tray panel: progress, layout, handing over'(browser) {
    const t = await open(browser, { file: 'tray.html', size: [360, 470] });
    await t.says('#tray-net', /Ready/);
    await t.run(() => {
      const payload = [{ name: 'track.wav', dir: 'send', state: 'transferring', pct: .5, meta: '5 MB of 10 MB' }, { name: 'b', dir: 'recv', state: 'ready', meta: 'Waiting' }];
      stub.events['live-transfers']({ payload });
      stub.row = $('.tray-row');
      payload[0].pct = .7;
      stub.events['live-transfers']({ payload });
    });
    assert(await t.run(() => stub.row.isConnected));
    assert.equal(await t.text('.js-state'), '70%');
    await t.fits('#tray-open');
    for (const theme of ['dark', 'light']) {
      await t.run((name) => stub.events['ui-theme']({ payload: name }), theme);
      assert.deepEqual(await t.run(lowContrast), [], theme);
      assert.deepEqual(await t.run(outlined), [], theme);
    }
    await t.paste('the message with blobcode in it');
    await t.page.waitForFunction(() => stub.broadcasts.length);
    assert.deepEqual(await t.run(() => stub.broadcasts), [['tray-code', 'the message with blobcode in it']]);
    await t.close();
  },

  async 'website: every page, the demo, nothing from elsewhere'(browser) {
    const pages = ['index.html', '404.html', ...readdirSync(path.join(ROOT, 'www/guides')).map((f) => 'guides/' + f)];
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: 'reduce' });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        const file = path.join(ROOT, 'www', url.pathname.replace('/dropwire', ''));
        if (url.host !== 'localhost' || !existsSync(file)) { errors.push('asked for ' + url); return route.abort(); }
        return route.fulfill({ path: file });
      });
      for (const name of pages) {
        await page.goto('http://localhost/dropwire/' + name);
        const [wide, broken] = await page.evaluate(async () => {
          const images = [...document.images];
          images.forEach((i) => { i.loading = 'eager'; });
          await Promise.all(images.map((i) => i.decode().catch(() => {})));
          const missing = [...document.querySelectorAll('a[href^="#"]')].filter((a) => !document.querySelector(a.getAttribute('href')));
          return [document.documentElement.scrollWidth > innerWidth, [...images.filter((i) => !i.naturalWidth), ...missing].map((e) => e.outerHTML)];
        });
        assert(!wide, `${name} is wider than ${width} px`);
        assert.deepEqual(broken, [], name);
      }
      // With motion off the finished transfer is there at once.
      await page.goto('http://localhost/dropwire/index.html');
      assert.equal(await page.textContent('#demo-pct'), 'Sent');
      await page.click('#demo-go');
      await page.waitForFunction(() => document.getElementById('demo').dataset.phase === 'live');
      await page.click('#demo-go');
      assert.equal(await page.getAttribute('#demo', 'data-phase'), 'lost');
      await page.waitForFunction(() => document.getElementById('demo').dataset.phase === 'live');
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
};

(async () => {
  for (const file of ['ui/index.html', 'ui/app.css', 'ui/app.js', 'www/index.html', 'www/styles.css']) {
    assert.doesNotMatch(read(file), /surreal[ -]experience|horizon(?:-narrow)?\.webp/i, file);
  }
  // The website shares these with the app, and offers this version.
  for (const file of ['transfer.svg', 'wire.js']) assert.equal(read('ui/' + file), read('www/' + file), file);
  const downloads = read('www/index.html').match(/releases\/download\/\S+?(?=")/g);
  assert.equal(downloads.length, 5);
  for (const url of downloads) assert(url.startsWith(`releases/download/v${VERSION}/`) && url.split(VERSION).length === 3, url);
  // The shell's content policy: nothing inline, nothing from elsewhere.
  for (const file of readdirSync(path.join(ROOT, 'ui')).filter((f) => f.endsWith('.html'))) {
    assert.doesNotMatch(read('ui/' + file), /<script(?![^>]*\ssrc=)|\sstyle="|\son\w+="|(?:src|href)="https?:/i, file);
  }
  const only = process.argv[2];
  const { BROWSER = 'chromium', CHROMIUM_PATH } = process.env;
  const browser = await playwright[BROWSER].launch({ executablePath: BROWSER === 'chromium' && CHROMIUM_PATH || undefined });
  let failed = 0;
  const test = async (name) => {
    try { await tests[name](browser); console.log('ok    ' + name); }
    catch (e) { failed++; console.error(`FAIL  ${name}\n${String(e.stack).slice(0, 1200)}`); }
  };
  const names = Object.keys(tests).filter((name) => !only || name.includes(only));
  // The one that measures time has the machine to itself. The rest run together.
  const timed = names.filter((name) => name.startsWith('preview'));
  for (const name of timed) await test(name);
  await Promise.all(names.filter((name) => !timed.includes(name)).map(test));
  await browser.close();
  process.exitCode = failed ? 1 : 0;
})();
