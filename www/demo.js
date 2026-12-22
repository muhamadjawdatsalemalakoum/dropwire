/* The transfer in the first section. wire.js is the app's own file, a copy that
   tests/ui.cjs keeps identical; the numbers it draws are made up here.
   Runs once when it comes into view. The button cuts the connection. */
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const fmtRate = (n) => `${fmtSize(n)}/s`;

(() => {
  const demo = document.getElementById("demo");
  const el = (id) => document.getElementById("demo-" + id);
  const [pct, rate, left, go] = [el("pct"), el("rate"), el("left"), el("go")];
  const TOTAL = 1.3e9, STEP = 0.08;
  let wire, meter, offset, time, speed, phase, wait, lostAt, timer = 0;

  /** How fast the made-up network is at this moment: about 90 MB/s, never even. */
  const network = (t) => 92e6 + 11e6 * Math.sin(t * 1.7) + 7e6 * Math.sin(t * 4.3 + 1) - 48e6 * Math.exp(-((t - 4.2) ** 2) / 0.35);

  function show(big, now, next) { pct.textContent = big; rate.textContent = now; left.textContent = next || ""; }
  function to(name) { phase = demo.dataset.phase = wire.state = name; go.disabled = name === "lost"; }
  function fresh() {
    wire = new Wire("Simulated transfer");
    wire.ends("This computer", "Studio");
    el("wire").replaceChildren(wire.el);
    meter = new Meter();
    offset = time = speed = 0;
    lostAt = [0.56];
  }
  function cut() {
    wire.mark();
    meter.reset();
    speed = 0;
    wait = 2.4;
    to("lost");
    show(pct.textContent, "Connection lost");
  }
  function finish() {
    wire.finish();
    to("done");
    show("Sent", `${fmtSize(TOTAL)} in ${Math.round(time)} s`, `${fmtRate(TOTAL / time)} on average`);
    go.textContent = "Send it again";
    stop();
  }
  function tick() {
    time += STEP;
    const big = `${Math.floor((offset / TOTAL) * 100)}%`;
    if (phase === "lost") {
      wait -= STEP;
      show(big, wait > 0.6 ? `Trying again in ${Math.ceil(wait - 0.6)} s` : "Reconnecting");
      if (wait <= 0) to("live");
      return;
    }
    speed += (network(time) - speed) * 0.16; // a connection picks up speed
    offset = Math.min(TOTAL, offset + speed * STEP);
    meter.push(offset, time);
    const pace = meter.rate(1, time), rest = meter.timeLeft(TOTAL, time);
    wire.push(offset / TOTAL, pace || speed);
    show(big, fmtRate(pace || speed), rest == null ? "" : rest < 2 ? "almost done" : `${Math.ceil(rest)} s left`);
    if (offset >= TOTAL) finish();
    else if (offset / TOTAL >= lostAt[0]) { lostAt.shift(); cut(); }
  }
  function start() { if (!timer) timer = setInterval(tick, STEP * 1000); }
  function stop() { clearInterval(timer); timer = 0; }
  function play() {
    fresh();
    to("live");
    go.textContent = "Cut the connection";
    start();
  }

  go.hidden = false;
  go.addEventListener("click", () => {
    if (phase === "live") { lostAt = [2]; cut(); } else if (phase === "done") play();
  });
  // With motion turned off, the finished picture is there from the start.
  if (reducedMotion.matches) {
    fresh();
    to("live");
    while (phase !== "done") tick();
    return;
  }
  fresh();
  to("idle");
  show("Ready", "1.3 GB in 61 files", "");
  let begun = false;
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return stop();
    if (!begun) { begun = true; setTimeout(play, 700); } else if (phase === "live" || phase === "lost") start();
  }, { threshold: 0.35 }).observe(demo);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop(); else if (begun && (phase === "live" || phase === "lost")) start();
  });
})();
