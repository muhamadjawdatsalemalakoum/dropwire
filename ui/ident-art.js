/* What plays when Dropwire opens: a picture and a sound.
 *
 * Only this file knows what it looks like. When it plays, and what ends it, is
 * in ident.js. `play` draws into an empty box and starts at once; the `stop`
 * it returns must leave nothing running and nothing sounding.
 *
 * This one is a stand-in: Dropwire's own logo drawing its wire.
 */
const identArt = {
  ms: 1500,
  play(box) {
    box.innerHTML = `<svg class="ident-mark" viewBox="0 0 62 36" fill="currentColor">
      <path d="M8 24h15l8-16.6L39 24h15" pathLength="1" fill="none" stroke="currentColor" stroke-width="6.4" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="8" cy="24" r="8"/><circle cx="54" cy="24" r="8"/></svg>`;
    const [wire, from, to] = box.querySelectorAll('path, circle');
    const pop = [{ transform: 'scale(0)' }, { transform: 'scale(1)' }];
    from.animate(pop, { duration: 260, easing: EASE_OUT, fill: 'both' });
    wire.animate([{ strokeDasharray: '0 2', opacity: 0 }, { strokeDasharray: '0 2', opacity: 1, offset: .02 }, { strokeDasharray: '1 2', opacity: 1 }],
      { duration: 560, delay: 160, easing: 'ease-in-out', fill: 'both' });
    to.animate(pop, { duration: 320, delay: 660, easing: EASE_OUT, fill: 'both' });
    return this.sound([[0, 392], [.66, 587.33]]);
  },
  /** Soft notes at [seconds, hertz]. Without a sound device it stays a picture. */
  sound(notes) {
    let audio;
    try {
      audio = new AudioContext();
      for (const [at, hertz] of notes) {
        const note = audio.createOscillator(), level = audio.createGain(), t = audio.currentTime + at;
        note.frequency.value = hertz;
        level.gain.setValueAtTime(0, t);
        level.gain.linearRampToValueAtTime(.09, t + .02);
        level.gain.exponentialRampToValueAtTime(.0001, t + .7);
        note.connect(level).connect(audio.destination);
        note.start(t); note.stop(t + .72);
      }
    } catch (_) {}
    return { stop: () => audio?.close().catch(() => {}) };
  },
};
