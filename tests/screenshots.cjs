// Makes the pictures of the app for the README, the docs and the site: the
// shipped interface against a scripted shell, with made-up files and people.
//
//   node tests/screenshots.cjs [folder]     (www/screenshots without one)
//
// Needs Playwright with Chromium. Look at the result before committing it.
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

const UI = path.join(__dirname, '..', 'ui');
const OUT = process.argv[2] || path.join(__dirname, '..', 'www', 'screenshots');
const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'tauri.conf.json'), 'utf8')).version;

/* The shell, as far as the pictures need it. */
function shell({ theme, version }) {
  const GB = 1024 ** 3, MB = 1024 ** 2;
  // Wednesday morning, wherever this runs.
  const today = Math.floor(new Date().setHours(9, 41, 0, 0) / 1000), day = 86400;
  const FILES = ['Ceremony, wide.mov:1.62', 'Ceremony, close.mov:1.34', 'Speeches.mov:0.88', 'First dance.mov:0.41', 'Room tone.wav:0.09', 'Shot list.pdf:0.002']
    .map((f) => f.split(':')).map(([name, gb]) => ({ name: 'Wedding, day one/' + name, size: Math.round(gb * GB) }));
  const TOTAL = window.TOTAL = FILES.reduce((sum, f) => sum + f.size, 0);
  const past = (id, direction, name, status, total, files, at, part = 1) => ({
    id, direction, name, status, total_bytes: total, transferred: total * part, file_count: files, created_at: at - 90, updated_at: at,
    ticket: 'blob' + id, dest: direction === 'receive' ? '/Users/ana/Downloads/Dropwire' : null, source: direction === 'send' ? '/Users/ana/' + name : null,
  });
  const history = [
    past('h1', 'receive', 'Drone footage', 'done', 29.7 * GB, 18, today - 2900),
    past('h2', 'send', 'Contract, signed.pdf', 'done', 2.4 * MB, 1, today - 5400),
    past('h3', 'receive', 'Archive 2019 to 2023', 'interrupted', 212 * GB, 48210, today - day + 32000, .62),
    past('h4', 'send', 'Album masters', 'done', 3.1 * GB, 14, today - day + 9000),
    past('h5', 'send', 'Holiday photos', 'cancelled', 1.9 * GB, 640, today - 2 * day + 21000, .2),
    past('h6', 'receive', 'Score, final version.pdf', 'done', 11 * MB, 1, today - 2 * day + 4000),
  ];
  const prefs = { onboarded: true, deviceName: 'Ana’s laptop', nearbyOn: true, trusted: [], theme, trayOnClose: true };
  let n = 0;
  const handlers = {
    get_settings: () => prefs, set_pref: () => prefs, app_version: () => version, device_name: () => prefs.deviceName,
    my_endpoint_id: () => 'b7c1f0'.repeat(10), my_fingerprint: () => '042 112 123 456', default_dest_dir: () => '/Users/ana/Downloads/Dropwire',
    nearby_list: () => [{ endpointId: 'a', name: 'Studio', os: 'macos', fingerprint: '311 902 554 120' }, { endpointId: 'b', name: 'Editing PC', os: 'windows', fingerprint: '870 441 009 662' }],
    list_transfers: () => history, pick_paths: () => ['/Users/ana/Wedding, day one'], paste_files: () => [], take_opened_with: () => [],
    qr_svg: () => '<svg viewBox="0 0 1 1"></svg>', find_code: ({ text }) => ({ code: text, cutOff: false }),
    space_for: ({ bytes }) => ({ free: 212 * GB, needed: bytes, verdict: 'ok' }),
    inspect_ticket: () => ({ route: 'direct', totalBytes: TOTAL, files: FILES }),
    start_send: ({ onEvent }) => {
      const id = 'tx' + (++n); window.send = (m) => onEvent.onmessage({ id, ...m });
      setTimeout(() => send({ kind: 'ready', ticket: 'blobaebc3f9', files: FILES.length, bytes: TOTAL, skipped: 0 }), 10); return id;
    },
    start_receive: ({ onEvent }) => { window.receive = (m) => onEvent.onmessage({ id: 'rx', ...m }); return 'rx'; },
    nearby_offer: ({ onUpdate }) => { window.answer = (m) => onUpdate.onmessage(m); return 'offer'; },
  };
  const events = window.events = {};
  window.__TAURI__ = {
    core: { Channel: class {}, invoke: async (cmd, args) => handlers[cmd]?.(args) },
    event: { listen: async (name, handler) => { events[name] = handler; }, emit: async () => {} },
  };
  /** Let a transfer run up to a point. The clock is moved by hand, so the line gets its shape at once. */
  window.run = (tell, upTo, dip) => {
    let clock = performance.now(), offset = 0;
    performance.now = () => clock;
    while (offset < TOTAL * upTo) {
      const f = offset / TOTAL;
      const pace = 104e6 * (1 - .72 * Math.exp(-(((f - dip) / .035) ** 2))) * (.92 + .07 * Math.sin(f * 41) + .05 * Math.sin(f * 97)) * Math.min(1, .2 + f * 16);
      offset += pace * .08; clock += 80;
      tell({ kind: 'transferring', offset: Math.min(offset, TOTAL * upTo), total: TOTAL, route: 'direct' });
    }
  };
}

async function open(browser, theme, { file = 'index.html', size = [1280, 840] } = {}) {
  const page = await browser.newPage({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  page.on('pageerror', (e) => { throw e; });
  await page.addInitScript(shell, { theme, version: VERSION });
  await page.route('**/*', (route) => route.fulfill({ path: path.join(UI, path.basename(new URL(route.request().url()).pathname)) }));
  await page.goto('http://localhost/' + file);
  return page;
}
async function save(page, name) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(500);
  const png = (await page.screenshot()).toString('base64');
  const webp = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/webp', .9).split(',')[1];
  }, png);
  fs.writeFileSync(path.join(OUT, name + '.webp'), Buffer.from(webp, 'base64'));
  console.log(name);
}
/** A folder on its way to the device nearby. */
async function sending(page) {
  await page.click('.device');
  await page.waitForFunction(() => window.answer);
  await page.evaluate(() => { answer({ kind: 'accepted', name: 'Studio' }); send({ kind: 'peerJoined' }); run(send, .61, .34); });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const shots = {
    async 'app-send'(name, theme = 'light') {
      const page = await open(browser, theme);
      await save(page, name);
    },
    async 'app-ready'(name) {
      const page = await open(browser, 'light');
      await page.click('#pick-file');
      await page.waitForSelector('[data-phase="ready"]');
      await save(page, name);
    },
    async 'app-sending'(name, theme = 'light') {
      const page = await open(browser, theme);
      await sending(page);
      await save(page, name);
    },
    'app-sending-dark': (name) => shots['app-sending'](name, 'dark'),
    async 'app-receive'(name) {
      const page = await open(browser, 'light');
      await page.click('#tab-receive');
      await save(page, name);
    },
    async 'app-preview'(name) {
      const page = await open(browser, 'light');
      await page.click('#tab-receive');
      await page.fill('#recv-code-input', 'blobxyz');
      await page.click('#recv-start');
      await page.waitForSelector('#preview-files li');
      await save(page, name);
    },
    async 'app-reconnecting'(name) {
      const page = await open(browser, 'dark');
      await page.click('#tab-receive');
      await page.fill('#recv-code-input', 'blobxyz');
      await page.click('#recv-start');
      await page.waitForSelector('#preview-files li');
      await page.click('#preview-accept');
      await page.waitForFunction(() => window.receive);
      await page.evaluate(() => { run(receive, .38, .2); receive({ kind: 'reconnecting', attempt: 3, waitMs: 4000 }); });
      await save(page, name);
    },
    async 'app-activity'(name) {
      const page = await open(browser, 'light');
      await sending(page);
      await page.click('#tab-activity');
      await save(page, name);
    },
    async 'app-request'(name) {
      const page = await open(browser, 'light');
      await page.evaluate(() => events['nearby-offer']({ payload: { offerId: 'o', fromEndpointId: 'a', deviceName: 'Studio', fingerprint: '311 902 554 120', ticket: 'blobz', fileCount: 6, totalBytes: TOTAL } }));
      await save(page, name);
    },
    async 'app-tray'(name) {
      const page = await open(browser, 'light', { file: 'tray.html', size: [360, 470] });
      await page.waitForFunction(() => events['live-transfers']);
      await page.evaluate(() => events['live-transfers']({ payload: [{ dir: 'send', name: 'Wedding, day one', meta: '99 MB/s · 20 s left', state: 'transferring', pct: .61 }] }));
      await save(page, name);
    },
  };
  const only = process.env.ONLY;
  await Promise.all(Object.entries(shots).filter(([name]) => !only || name.includes(only)).map(([name, shoot]) => shoot(name)));
  await browser.close();
})();
