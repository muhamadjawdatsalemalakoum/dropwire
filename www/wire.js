/* The wire: a line from the computer that sends to the one that receives.
 *
 * While bytes move it draws the transfer as it happens. Left to right is how
 * much has arrived, up is how fast it was going at that point, so a dip in the
 * network stays visible where it happened. Meter turns progress events into a
 * speed and a time left that are steady enough to read.
 */

const now = () => performance.now() / 1000;

class Meter {
  constructor() { this.reset(); }
  /** Forget the pace, not the best one: after a pause or a lost connection. */
  reset() { this.samples = []; this.left = null; }
  push(offset, t = now()) {
    const s = this.samples;
    const last = s[s.length - 1];
    if (last && offset < last[1]) s.length = 0; // started over
    if (last && t - last[0] < .02) last[1] = offset; else s.push([t, offset, last && this.stalled(t - last[0])]);
    while (s.length > 2 && t - s[1][0] > 12) s.shift();
  }
  /** Whether nothing came for a while: the other computer slept, say. On a slow
      line that is how far apart the events always are. */
  stalled(gap) {
    const [a, b] = this.samples.slice(-2);
    return gap > 2 && !(b && gap < 4 * (b[0] - a[0]));
  }
  /** Bytes a second over the last `span` seconds. It falls when nothing comes,
      and what comes after a stall is not averaged with it: the line would show
      a whole stretch as slow that was as fast as the rest. */
  rate(span = 2, t = now()) {
    const s = this.samples;
    if (s.length < 2) return 0;
    let first = s.length - 2;
    while (first > 0 && t - s[first][0] < span && !s[first][2]) first--;
    const last = s[s.length - 1];
    // Events come about twelve times a second. Longer than half a second
    // without one means that the line is quiet, and the clock keeps counting.
    const end = t - last[0] > .5 ? t : last[0];
    if (t - last[0] > 5) return 0;
    const dt = end - s[first][0];
    return dt > 0 ? (last[1] - s[first][1]) / dt : 0;
  }
  /** Seconds left, or null while it is too early to say. */
  timeLeft(total, t = now()) {
    const s = this.samples;
    if (!s.length || s[s.length - 1][0] - s[0][0] < 1) return null;
    const pace = this.rate(10, t);
    if (pace <= 0) return null;
    const left = (total - s[s.length - 1][1]) / pace;
    // Follow quickly when far off, slowly when close: it counts down evenly.
    if (this.left == null || Math.abs(left - this.left) > this.left * .35) this.left = left;
    else this.left += (left - this.left) * .2;
    return Math.max(0, this.left);
  }
}

const WIRE_COLUMNS = 140;
const WIRE_W = 1000, WIRE_H = 100;

class Wire {
  constructor(label) {
    const el = this.el = document.createElement('div');
    el.className = 'wire';
    el.dataset.state = 'idle';
    el.setAttribute('role', 'progressbar');
    el.setAttribute('aria-label', label);
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', '100');
    el.innerHTML = `
      <div class="wire-plot">
        <svg viewBox="0 0 ${WIRE_W} ${WIRE_H}" preserveAspectRatio="none" aria-hidden="true">
          <path class="w-track" d="M0 ${WIRE_H}H${WIRE_W}"/>
          <path class="w-area"/><path class="w-gap"/><path class="w-line"/>
        </svg>
        <span class="w-pulse" aria-hidden="true"><svg viewBox="0 0 90 100" preserveAspectRatio="none"><path d="M0 100C22 100 28 34 45 34S68 100 90 100"/></svg></span>
        <span class="w-cross" hidden></span>
        <span class="w-head" aria-hidden="true"></span>
        <span class="w-node from" aria-hidden="true"></span><span class="w-node to" aria-hidden="true"></span>
        <span class="w-tip" hidden></span>
      </div>
      <div class="wire-names" aria-hidden="true"><span class="w-from"></span><span class="w-to"></span></div>`;
    this.plot = el.querySelector('.wire-plot');
    this.line = el.querySelector('.w-line');
    this.area = el.querySelector('.w-area');
    this.gap = el.querySelector('.w-gap');
    this.head = el.querySelector('.w-head');
    this.cross = el.querySelector('.w-cross');
    this.tip = el.querySelector('.w-tip');
    this.columns = new Float64Array(WIRE_COLUMNS).fill(-1);
    this.gaps = [];
    this.start = 0;      // fraction that was here before this began
    this.target = 0;     // fraction that has arrived
    this.shown = 0;      // fraction drawn, easing toward the target
    this.speed = 0;
    this.peak = 0;
    this.scale = 0;
    this.lastFrame = 0;
    this.frame = 0;
    this.tick = this.tick.bind(this);
    this.plot.addEventListener('pointermove', (e) => this.inspect(e));
    this.plot.addEventListener('pointerleave', () => this.inspect(null));
  }
  ends(from, to) {
    this.el.querySelector('.w-from').textContent = from;
    this.el.querySelector('.w-to').textContent = to;
  }
  set state(value) { if (this.el.dataset.state !== value) this.el.dataset.state = value; }
  get state() { return this.el.dataset.state; }
  /** Only how far it is, without a speed: reading files before a send. */
  fill(fraction) {
    this.start = this.target = clamp01(fraction);
    this.describe('');
    this.schedule();
  }
  /** What was already here when the receive began, or began again. */
  begin(fraction) {
    const f = clamp01(fraction);
    if (!this.peak && f > this.start) this.start = f;
    this.target = Math.max(this.target, f);
    this.schedule();
  }
  /** Bytes arrived: how far it is now, and how fast that stretch went. */
  push(fraction, speed) {
    const to = clamp01(fraction);
    const from = Math.min(this.target, to);
    if (to < this.target - .02) { this.columns.fill(-1); this.gaps = []; this.start = 0; }
    this.speed = speed;
    if (speed > 0) {
      this.peak = Math.max(this.peak, speed);
      const last = Math.min(WIRE_COLUMNS - 1, Math.floor(to * WIRE_COLUMNS));
      for (let i = Math.floor(from * WIRE_COLUMNS); i <= last; i++) {
        this.columns[i] = this.columns[i] < 0 ? speed : this.columns[i] * .6 + speed * .4;
      }
    }
    this.target = to;
    this.schedule();
  }
  /** The connection was lost here. */
  mark() {
    if (this.target > 0 && this.gaps[this.gaps.length - 1] !== this.target) this.gaps.push(this.target);
    this.speed = 0;
    this.schedule();
  }
  finish() { this.target = 1; this.speed = 0; this.schedule(); }
  describe(text) {
    const pct = Math.floor(this.target * 100);
    if (this.el.getAttribute('aria-valuenow') !== String(pct)) this.el.setAttribute('aria-valuenow', String(pct));
    this.el.setAttribute('aria-valuetext', text ? `${pct}%, ${text}` : `${pct}%`);
  }
  schedule() { if (!this.frame) this.frame = requestAnimationFrame(this.tick); }
  /* Glide between events, but never more than some twenty times a second, and
     only while there is a difference to show. A hidden window gets no frames. */
  tick(t) {
    this.frame = 0;
    const still = reducedMotion.matches || !this.el.isConnected || !this.el.offsetParent;
    if (!still && t - this.lastFrame < 45) { this.schedule(); return; }
    const step = still ? 1 : Math.min(1, (t - this.lastFrame) / 240);
    this.lastFrame = t;
    const goal = this.peak * 1.12;
    this.shown += (this.target - this.shown) * step;
    this.scale += (goal - this.scale) * (this.scale ? step : 1);
    if (Math.abs(this.target - this.shown) < .0004) this.shown = this.target;
    if (Math.abs(goal - this.scale) < goal * .002) this.scale = goal;
    this.draw();
    if (this.shown !== this.target || this.scale !== goal) this.schedule();
  }
  height(speed) { return this.scale > 0 && speed > 0 ? Math.min(1, speed / this.scale) * WIRE_H : 0; }
  draw() {
    const x = this.shown * WIRE_W;
    const y = (v) => (WIRE_H - v).toFixed(1);
    const points = [[0, 0]];
    // Flat up to where this part began: no speed is known before it.
    const begun = Math.min(this.start, this.shown) * WIRE_W;
    if (begun > 0) points.push([begun * .99, 0], [begun, 0]);
    let lastHeight = 0;
    for (let i = Math.floor(this.start * WIRE_COLUMNS); i < WIRE_COLUMNS; i++) {
      const cx = (i + .5) / WIRE_COLUMNS * WIRE_W;
      if (cx >= x) break;
      if (this.columns[i] < 0 || cx <= points[points.length - 1][0]) continue;
      lastHeight = this.height(this.columns[i]);
      points.push([cx, lastHeight]);
    }
    const done = this.target >= 1 && this.shown >= .999;
    const headHeight = done || !this.speed ? 0 : this.height(this.speed);
    points.push([x, done ? 0 : headHeight || (this.state === 'live' ? 0 : lastHeight)]);
    // Each point pulls the curve toward it and the curve runs through the
    // middle between two: smooth, and never higher than the speeds it joins.
    let d = `M0 ${WIRE_H}`;
    for (let i = 1; i < points.length - 1; i++) {
      const [px, ph] = points[i], [nx, nh] = points[i + 1];
      d += `Q${px.toFixed(1)} ${y(ph)} ${((px + nx) / 2).toFixed(1)} ${y((ph + nh) / 2)}`;
    }
    const [ex, eh] = points[points.length - 1];
    d += `L${ex.toFixed(1)} ${y(eh)}`;
    this.line.setAttribute('d', d);
    this.area.setAttribute('d', `${d}V${WIRE_H}H0Z`);
    this.gap.setAttribute('d', this.gaps.map((g) => `M${(g * WIRE_W).toFixed(1)} 0V${WIRE_H}`).join(''));
    this.head.style.left = `${(this.shown * 100).toFixed(2)}%`;
    this.head.style.bottom = `${points[points.length - 1][1].toFixed(1)}%`;
  }
  /** Point at the line to read the speed at that spot. */
  inspect(e) {
    let speed = -1, at = 0;
    if (e) {
      const box = this.plot.getBoundingClientRect();
      at = clamp01((e.clientX - box.left) / box.width);
      const i = Math.min(WIRE_COLUMNS - 1, Math.floor(at * WIRE_COLUMNS));
      if (at <= this.shown) speed = this.columns[i];
    }
    this.tip.hidden = this.cross.hidden = speed < 0;
    if (speed < 0) return;
    this.tip.textContent = `${fmtRate(speed)} at ${Math.round(at * 100)}%`;
    this.tip.style.left = this.cross.style.left = `${(at * 100).toFixed(2)}%`;
    this.tip.classList.toggle('flip', at > .8);
    this.cross.style.height = `${this.height(speed).toFixed(1)}%`;
  }
}
const clamp01 = (n) => (n > 0 ? Math.min(1, n) : 0);
