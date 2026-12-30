// MoeTerm Unit 110 — teacher-only drain drip sound.
//
// One timbre only: qubodup "Slow Single Water Drop Splash"
// (Freesound 792932, CC0), trimmed to impact and normalised as
// drain-plop.mp3. Flow is indicated by drip frequency + volume
// only, exponential in the common drain multiplier k (outflow at
// the 60% target): k=0.55 -> 36/min, 0.22x; k=1.00 -> ~122/min,
// ~1.24x; k=1.25 -> 240/min, 3.2x. Student pages never load this.
//
// Mapping + scheduler are pure/injectable for node tests; the
// player wraps WebAudio and must be unlocked from a user gesture.

export const DRAIN_K_MIN = 0.55, DRAIN_K_MAX = 1.25;
export const DRAIN_RATE_MIN = 36, DRAIN_RATE_MAX = 240;   // drips/min
export const DRAIN_VOL_MIN = 0.22, DRAIN_VOL_MAX = 3.2;   // gain factor

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function drainSoundParams(k) {
  const kk = Number.isFinite(+k) ? +k : 1;
  const f = clamp((kk - DRAIN_K_MIN) / (DRAIN_K_MAX - DRAIN_K_MIN), 0, 1);
  return {
    k: kk, f,
    rate: DRAIN_RATE_MIN * Math.pow(DRAIN_RATE_MAX / DRAIN_RATE_MIN, f),
    volume: DRAIN_VOL_MIN * Math.pow(DRAIN_VOL_MAX / DRAIN_VOL_MIN, f),
  };
}

// k at elapsed seconds into the round; baseline 1.00 before the
// first disturbance event. Events: [[tSec, k], ...] any order.
export function drainKAt(events, elapsedSec) {
  let k = 1;
  for (const [t, ek] of [...(events || [])].sort((a, b) => a[0] - b[0]))
    if (elapsedSec >= t) k = ek;
  return k;
}

// Scheduler with injectable clock/timers. start() arms a round:
// no drips before startAtMs, first drip at startAtMs, then one
// every 60/rate(k) seconds, waking early at disturbance events so
// a rate change lands promptly. Stops itself at endAtMs.
export function createDrainScheduler({
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  onDrip = () => {},
} = {}) {
  let timer = null, round = null, nextDripAt = null;

  const clearPending = () => {
    if (timer !== null) { clearTimer(timer); timer = null; }
  };
  const stop = () => { clearPending(); round = null; nextDripAt = null; };

  function wake() {
    timer = null;
    if (!round) return;
    const t = now();
    if (t >= round.endAtMs) { stop(); return; }
    if (t < round.startAtMs) { arm(round.startAtMs); return; }
    if (nextDripAt === null || t >= nextDripAt) {
      const elapsed = (t - round.startAtMs) / 1000;
      const p = drainSoundParams(drainKAt(round.events, elapsed));
      onDrip({ atMs: t, elapsedSec: elapsed, ...p });
      nextDripAt = t + 60000 / p.rate;
    }
    // Wake at the next drip or the next disturbance event,
    // whichever is sooner, so rate/volume step with the event.
    const elapsed = (t - round.startAtMs) / 1000;
    let wakeAt = nextDripAt;
    for (const [et] of round.events) {
      const eventMs = round.startAtMs + et * 1000;
      if (et > elapsed && eventMs < wakeAt) wakeAt = eventMs;
    }
    arm(Math.min(wakeAt, round.endAtMs));
  }
  function arm(atMs) {
    clearPending();
    timer = setTimer(wake, Math.max(0, atMs - now()));
  }
  function start({ startAtMs, endAtMs, events = [] }) {
    stop();
    if (!Number.isFinite(startAtMs) || !Number.isFinite(endAtMs) ||
        endAtMs <= startAtMs) return false;
    round = { startAtMs, endAtMs,
      events: events.filter(([t, k]) =>
        Number.isFinite(+t) && Number.isFinite(+k))
        .map(([t, k]) => [+t, +k]) };
    nextDripAt = Math.max(startAtMs, now());
    arm(nextDripAt);
    return true;
  }
  return { start, stop, get running() { return round !== null; } };
}

// Browser player. unlock() must be called from a user gesture
// (Start click / test button) so the AudioContext may run; a
// suspended context simply drops drips until the next gesture.
export function createDrainSoundPlayer({
  url = "./drain-plop.mp3",
  storage = null,
  storageKey = "moeterm-drain-sound",
  onStatus = () => {},
} = {}) {
  let volume = 0.35, muted = false;
  try {
    const saved = JSON.parse(storage?.getItem(storageKey) || "null");
    if (Number.isFinite(saved?.volume))
      volume = clamp(saved.volume, 0, 1);
    if (typeof saved?.muted === "boolean") muted = saved.muted;
  } catch { /* defaults stand */ }

  let ctx = null, master = null, buffer = null, loading = null;
  const persist = () => {
    try { storage?.setItem(storageKey, JSON.stringify({ volume, muted })); }
    catch { /* private mode etc: settings just do not stick */ }
  };
  const applyGain = () => {
    if (master) master.gain.value = muted ? 0 : Math.pow(volume, 1.5);
  };
  function ensureContext() {
    if (!ctx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.ratio.value = 8;
      master = ctx.createGain();
      master.connect(comp); comp.connect(ctx.destination);
      applyGain();
    }
    return ctx;
  }
  function load() {
    if (buffer) return Promise.resolve(buffer);
    if (!loading) {
      loading = fetch(url)
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
        .then((b) => ensureContext().decodeAudioData(b))
        .then((buf) => { buffer = buf; onStatus("ready"); return buf; })
        .catch((err) => {
          loading = null;
          onStatus(`sound file failed to load (${err.message})`);
          return null;
        });
    }
    return loading;
  }
  // Call from a click/tap. Safe to call repeatedly.
  function unlock() {
    const c = ensureContext();
    if (!c) { onStatus("WebAudio unavailable in this browser"); return; }
    if (c.state === "suspended") c.resume().catch(() => {});
    load();
  }
  function playDrip(volumeFactor) {
    if (muted || !ctx || ctx.state !== "running") return;
    load().then((buf) => {
      if (!buf || muted || ctx.state !== "running") return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = volumeFactor;
      src.connect(g); g.connect(master);
      src.start();
    });
  }
  const scheduler = createDrainScheduler({
    onDrip: ({ volume: v }) => playDrip(v),
  });
  return {
    unlock,
    testDrip() { unlock(); playDrip(drainSoundParams(1).volume); },
    syncRound(round) {
      if (!round) { scheduler.stop(); return; }
      scheduler.start(round);
    },
    stop() { scheduler.stop(); },
    setVolume(v) {
      volume = clamp(Number.isFinite(+v) ? +v : volume, 0, 1);
      applyGain(); persist();
    },
    setMuted(m) { muted = !!m; applyGain(); persist(); },
    get volume() { return volume; },
    get muted() { return muted; },
    get running() { return scheduler.running; },
  };
}
