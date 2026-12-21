// Run with Node and Playwright. Exercise the shipped static webviews with a
// deterministic Tauri bridge. Real socket and storage tests live in core/tests.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const { readFileSync } = require('node:fs');
const asset = name => readFileSync(path.join(__dirname, '..', name), 'utf8');
for (const file of ['ui/index.html', 'ui/app.css', 'ui/app.js', 'www/index.html', 'www/styles.css']) {
  assert.doesNotMatch(asset(file), /surreal[ -]experience|horizon(?:-narrow)?\.webp/i, file);
}
assert.equal(asset('ui/transfer.svg'), asset('www/transfer.svg'));

function mockBridge() {
  const prefs = { onboarded: false, deviceName: 'Studio Mac', nearbyOn: true, trusted: [], theme: 'dark' };
  const events = {};
  const calls = [];
  const handlers = {
    get_settings: () => prefs,
    set_pref: ({ key, value }) => { prefs[key] = value; return prefs; },
    set_device_name: ({ name }) => { prefs.deviceName = name; return prefs; },
    app_version: () => '1.1.0',
    my_endpoint_id: () => 'abc'.repeat(20),
    my_fingerprint: () => '042 112 123 456',
    device_name: () => prefs.deviceName,
    default_dest_dir: () => '/home/user/Downloads',
    nearby_list: () => [],
    list_transfers: () => [],
    pick_paths: () => ['/Music/song.wav'],
  };
  window.stub = { prefs, events, calls, handlers, broadcasts: [] };
  window.__TAURI__ = {
    core: {
      Channel: class {},
      invoke: async (cmd, args) => {
        calls.push([cmd, args]);
        return handlers[cmd]?.(args);
      },
    },
    event: {
      listen: async (name, handler) => { events[name] = handler; },
      emit: async (name, payload) => { window.stub.broadcasts.push([name, payload]); },
    },
  };
}

async function test(browser) {
  const page = await browser.newPage({ viewport: { width: 920, height: 640 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(mockBridge);
  await page.route('**/*', route => {
    const name = path.basename(new URL(route.request().url()).pathname);
    return route.fulfill({ path: path.join(__dirname, '../ui', name) });
  });
  const click = selector => page.locator(selector).click();
  const visible = selector => page.locator(selector).waitFor({ state: 'visible' });
  const count = selector => page.locator(selector).count();
  const run = fn => page.evaluate(fn);
  const fit = async selector => {
    const box = await page.locator(selector).boundingBox();
    assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= page.viewportSize().width + 1
      && box.y + box.height <= page.viewportSize().height + 1, selector + ' must fit ' + JSON.stringify({box,viewport:page.viewportSize()}));
  };
  await page.goto('http://localhost/index.html');
  await visible('#onboard-start');
  await fit('#onboard-start');
  await click('#onboard-start');
  await fit('#onboard-finish');
  await click('#onboard-finish');
  await visible('#nearby-panel');
  assert.equal(await run(() => stub.calls.some(([c]) => c === 'list_transfers')), false);
  for (const [width, height] of [[1280, 840], [1040, 745], [920, 640]]) {
    await page.setViewportSize({ width, height });
    await run(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    for (const sel of ['#send-pick', '#pick-folder', '#nearby-panel', '.statusbar']) await fit(sel);
    assert(await run(() => $('#send-pick').getBoundingClientRect().bottom <= $('#nearby-panel').getBoundingClientRect().top));
    assert(await run(() => $('.nav').getBoundingClientRect().right < $('.utilities').getBoundingClientRect().left));
    await click('#tab-about');
    await run(() => $('.profile img').decode());
    for (const sel of ['.profile img', '.colophon', '.profile .links']) await fit(sel);
    await page.keyboard.press('ArrowRight');
    await visible('#pick-file');
  }
  await click('#open-settings');
  await click('#settings-about');
  await visible('#panel-about');
  assert.equal(await run(() => document.activeElement.id), 'tab-about');
  assert.equal(await page.textContent('#app-version-2'), 'v1.1.0');
  await click('.links [data-url="https://akoum.me/"]');
  assert(await run(() => stub.calls.some(([cmd, args]) => cmd === 'open_external' && args.url === 'https://akoum.me/')));
  await click('#quick-theme');
  await page.waitForSelector('html[data-theme=light]');
  await click('#quick-theme');
  await page.waitForSelector('html[data-theme=dark]');
  await click('#open-settings');
  await click('[data-theme-set=light]');
  await page.waitForSelector('html[data-theme=light]');
  await click('[data-theme-set=dark]');
  await page.keyboard.press('Escape');
  await click('#tab-send');
  await page.keyboard.press('ArrowDown');
  await visible('#recv-start');
  await fit('#recv-start');
  assert.equal(await page.textContent('#page-title'), 'Receive');
  console.log('Setup, themes, keyboard navigation and frame sizing passed');

  // Close an in-flight inspection and retry the same code. A late answer
  // belongs to the original request, even if the ticket string is identical.
  await run(() => {
    stub.handlers.inspect_ticket = () => new Promise(resolve => { stub.old = resolve; });
  });
  await page.fill('#recv-code-input', 'blobExample');
  await click('#recv-start');
  await click('#preview-decline');
  const result = await run(async () => {
    const files = Array.from({ length: 100000 }, (_, i) => ({ name: 'file-' + i, size: 2 }));
    stub.handlers.inspect_ticket = () => ({ files, totalBytes: 200000, route: 'direct' });
    const start = performance.now();
    $('#recv-start').click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    stub.old({ files: [{ name: 'wrong', size: 1 }], totalBytes: 1 });
    return Math.round(performance.now() - start);
  });
  assert.equal(await count('#preview-files li'), 100);
  assert.match(await page.textContent('#preview-summary'), /100000 files/);
  await fit('#preview-accept');
  await click('#preview-all');
  assert(await page.isDisabled('#preview-accept'));
  await click('[data-index="3"]');
  await click('#preview-next');
  await click('[data-index="105"]');
  assert.equal(await page.textContent('#preview-seltotal'), '4 B');
  await click('#preview-prev');
  assert(await page.isChecked('[data-index="3"]'));
  assert.equal(await run(() => stub.calls.some(([cmd]) => cmd.startsWith('start_receive'))), false);
  await run(() => {
    stub.handlers.start_receive_selected = ({ onEvent, selected }) => {
      stub.selected = selected;
      onEvent.onmessage({ id: 'rx', kind: 'done', stats: { bytes: 4, seconds: 1,
        renamed: [{ name: 'old', saved_as: 'new' }] } });
      return 'rx';
    };
  });
  await click('#preview-accept');
  assert.deepEqual(await run(() => stub.selected), [3, 105]);
  assert.equal(await count('#preview-files li'), 0);
  assert.equal(await run(() => live.size), 0);
  assert.match(await page.textContent('#recv-list details'), /old → new/);
  await click('.toast .js-close');
  await click('.js-another');
  console.log('100,000 files, 100 visible rows, two-frame check in ' + result + ' ms. Selection, stale response and early completion passed');

  await click('#tab-send');
  await run(() => {
    stub.handlers.start_send = ({ onEvent }) => new Promise(resolve => {
      stub.send = onEvent;
      stub.reply = resolve;
    });
    stub.handlers.cancel_transfer = ({ id }) => stub.send.onmessage({ kind: 'cancelled', id });
  });
  await click('#pick-file');
  await click('#send-list .js-cancel');
  await run(() => stub.reply('slow'));
  await page.waitForSelector('#send-list .xfer', { state: 'detached' });
  assert(await run(() => stub.calls.some(([c, args]) => c === 'cancel_transfer' && args.id === 'slow')));
  await click('#pick-file');
  await run(() => {
    stub.send.onmessage({ id: 'tx', kind: 'ready', ticket: 'blobPrivate' });
    stub.reply('tx');
    stub.handlers.list_transfers = () => Array.from({ length: 250 }, (_, i) => ({
      id: String(i), direction: 'send', name: 'Song ' + i, total_bytes: 4096, status: 'done',
    }));
  });
  assert.equal(await run(() => live.get('tx').state), 'ready');
  assert(!await run(() => JSON.stringify(stub.broadcasts).includes('blobPrivate')));
  await click('#tab-activity');
  assert.equal(await count('#history-list .act-row'), 100);
  await click('#more-history');
  assert.equal(await count('#history-list .act-row'), 200);
  await run(() => {
    stub.row = $('#act-live .act-row');
    stub.row.focus();
    stub.send.onmessage({ id: 'tx', kind: 'transferring', total: 10, offset: 6, route: 'direct' });
  });
  assert(await run(() => document.activeElement === stub.row && stub.row.isConnected));
  assert.equal(await page.textContent('#act-live .js-pct'), '60%');
  await run(() => stub.send.onmessage({ id: 'tx', kind: 'done', stats: { bytes: 10 } }));
  await click('#tab-send');
  await click('#send-list .js-cancel');
  assert.equal(await count('#send-list .xfer'), 0);
  console.log('Cancellation, early ready, tray privacy, paged history, focus retention and stop sharing passed');

  await run(() => {
    stub.handlers.nearby_list = () => new Promise(resolve => { stub.delayed = resolve; });
  });
  await click('#nearby-toggle');
  await click('#nearby-toggle');
  await click('#nearby-toggle');
  await run(() => stub.delayed([{ endpointId: 'stale', name: 'Stale' }]));
  assert.equal(await count('.device'), 0);
  assert.equal(await page.textContent('#nearby-status'), 'Sharing is off');
  await run(() => { stub.handlers.nearby_list = () => []; });
  await click('#nearby-toggle');
  await click('#open-settings');
  await run(() => {
    stub.handlers.inspect_ticket = () => ({ files: [{ name: 'a', size: 1 }], totalBytes: 1 });
    stub.handlers.start_receive = ({ onEvent }) => { stub.receive = onEvent; return 'rx2'; };
    stub.handlers.trust_remember = ({ device }) => { stub.remembered = device.endpointId; return stub.prefs; };
    stub.events['nearby-offer']({ payload: { offerId: 'o', fromEndpointId: 'peer', ticket: 'blobNearby', fileCount: 1 } });
  });
  await click('#settings-close');
  await click('#offer-accept');
  await click('#preview-decline');
  await click('#tab-receive');
  await page.fill('#recv-code-input', 'blobManual');
  await click('#recv-start');
  await click('#preview-accept');
  await run(() => stub.receive.onmessage({ id: 'rx2', kind: 'done', stats: { bytes: 1 } }));
  assert.equal(await run(() => stub.remembered), undefined);
  console.log('Stale discovery, queued offer and no trust after decline passed');

  await page.setViewportSize({ width: 360, height: 470 });
  await page.goto('http://localhost/tray.html');
  await run(() => {
    const payload = [{ name: 'track.wav', dir: 'send', state: 'transferring', pct: .5 }];
    stub.events['live-transfers']({ payload });
    stub.row = $('.tray-row');
    payload[0].pct = .7;
    stub.events['live-transfers']({ payload });
  });
  assert(await run(() => stub.row.isConnected));
  assert.equal(await page.textContent('.js-state'), '70%');
  await fit('#tray-open');
  assert.deepEqual(errors, []);
  console.log('Tray progress and layout passed');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try { await test(browser); } finally { await browser.close(); }
})().catch(error => { console.error(error.stack.slice(0,800)); process.exitCode = 1; });
