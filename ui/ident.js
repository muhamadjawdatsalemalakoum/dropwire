/* The launch animation: when it plays, and everything that ends it.
 *
 * It plays once, when someone opens Dropwire themselves. The shell knows that
 * (take_launch in src-tauri/src/lib.rs), and says no when Dropwire was opened
 * to send a file, started at login, took long to start, or has it turned off.
 *
 * It covers the window but holds nothing up. The app starts under it as it
 * always does, and a key, a click, or anything that needs the window ends it.
 */
const ident = (() => {
  const box = $('#ident');
  const LONGEST = 5000; // whatever the picture says about itself
  let art = null, timer = null, over = false;

  /** Leave: with a fade, or at once when something else wants to be seen. */
  function end(atOnce) {
    if (over) return;
    over = true;
    clearTimeout(timer);
    try { art?.stop(); } catch (e) { console.warn(e); }
    const gone = () => box.remove();
    if (atOnce || !art || !canAnimate()) { gone(); return; }
    box.classList.add('leaving');
    box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-out', fill: 'forwards' });
    // Not the animation's own end: a window that is not drawn never gets there.
    setTimeout(gone, 230);
  }
  function skipByKey(e) {
    if (over || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    end();
    // A shortcut still does what it does. Any other key was meant for this
    // and must not press the button underneath, also not while it is held.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault(); e.stopPropagation();
    const held = (r) => { if (r.repeat) { r.preventDefault(); r.stopPropagation(); } };
    addEventListener('keydown', held, true);
    addEventListener('keyup', () => removeEventListener('keydown', held, true), { capture: true, once: true });
  }
  async function start() {
    if (!canAnimate() || !HAS_TAURI) { end(true); return; }
    // The answer comes with the window. One that never does must not keep it covered.
    timer = setTimeout(() => end(true), 3000);
    const fresh = await invoke('take_launch').catch(() => false);
    if (over) return;
    if (!fresh) { end(true); return; }
    clearTimeout(timer);
    timer = setTimeout(() => end(), Math.min(identArt.ms, LONGEST));
    try { art = identArt.play(box); } catch (e) { console.warn(e); end(true); }
  }
  addEventListener('keydown', skipByKey, true);
  box.addEventListener('mousedown', (e) => { e.preventDefault(); end(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) end(true); });
  reducedMotion.addEventListener?.('change', () => { if (!canAnimate()) end(true); });
  start();
  return { end };
})();
