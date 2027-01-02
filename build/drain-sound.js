// MoeTerm Unit 100 R3 — teacher-only drain drip sound.
//
// One timbre only: qubodup "Slow Single Water Drop Splash"
// (Freesound 792932, CC0), trimmed to impact and normalised as
// drain-plop.mp3. Flow is indicated by drip frequency + volume
// only, exponential in the common drain multiplier k (outflow at
// the 60% target): k=0.55 -> 36/min, 0.22x; k=1.00 -> ~105/min,
// ~0.99x; k=1.35 -> 240/min, 3.2x. The k-clamp is 1.35 (raised
// from 1.25) so the scheduled k=1.30/1.32 drain steps sound
// distinct instead of both saturating at the ceiling.
// Student pages never load this.
//
// Drips are phase-anchored: impact times are the deterministic
// schedule from round t=0 (impact, then +60/rate(k at that
// impact), exactly unit100-core nextDrainImpact), never
// "wake time + interval", so timer jitter cannot accumulate
// phase drift and a mid-round join lands on the same phase as
// everyone else with no catch-up burst. The scheduler wakes a
// short lookahead before each impact and reports the impact's
// own timestamp, so the player can place the sample on the
// AudioContext clock at the exact phase instant.
//
// Mapping + scheduler are pure/injectable for node tests; the
// player wraps WebAudio and must be unlocked from a user gesture.

export const DRAIN_K_MIN = 0.55, DRAIN_K_MAX = 1.35;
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

// Reference drain flow q_ref(t), mirroring unit100-core qRefAt:
// drain outflow at the 60% reference level, proportional to
// k(t). Drip rate/volume are driven from q_ref (k recovered as
// q_ref / Q_REF_BASE) so the teacher audio and the student
// q_ref chart trace are the same disturbance signal. Tests pin
// this mirror to the core definition.
export const Q_REF_BASE = 5.86 * Math.sqrt(60 / 100); // MT-003 parity: PLANT_BETA 5.86
export const qRefAt = (events, elapsedSec) =>
  drainKAt(events, elapsedSec) * Q_REF_BASE;
export const drainSoundParamsForQRef = (qRef) =>
  drainSoundParams(Number.isFinite(+qRef) ? +qRef / Q_REF_BASE : 1);

// Next drip impact (round-elapsed seconds) strictly after
// afterElapsedSec, on the deterministic phase schedule anchored
// at t=0 — identical arithmetic to unit100-core nextDrainImpact
// (rates are pinned equal by test), duplicated so this module
// stays loadable without the core. Recomputing from t=0 on
// every call is what makes the phase immune to wake jitter.
export function nextDrainImpactElapsed(events, afterElapsedSec) {
  const after = Number.isFinite(+afterElapsedSec) ? +afterElapsedSec : 0;
  let t = 0;
  for (let i = 0; i < 2000 && t <= after; i++)
    t += 60 / drainSoundParamsForQRef(qRefAt(events, t)).rate;
  return t;
}

// Scheduler with injectable clock/timers. start() arms a round:
// impacts fall on the deterministic t=0 phase schedule (see
// nextDrainImpactElapsed); the timer only wakes LOOKAHEAD_MS
// before each impact and onDrip reports that impact's own
// timestamp (atMs / elapsedSec), never the wake time, so a late
// or early wake shifts nothing — the next impact is always
// recomputed from the phase anchor. Impacts already in the past
// (sleep, hidden tab, mid-round join) are skipped, never burst.
// stop() is a hard stop: pending timer cleared, round dropped,
// no further onDrip calls, running=false immediately.
export const DRAIN_LOOKAHEAD_MS = 120;
export function createDrainScheduler({
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  onDrip = () => {},
  lookaheadMs = DRAIN_LOOKAHEAD_MS,
} = {}) {
  let timer = null, round = null, nextImpactElapsed = null, dripIndex = 0;

  const clearPending = () => {
    if (timer !== null) { clearTimer(timer); timer = null; }
  };
  const stop = () => {
    clearPending(); round = null; nextImpactElapsed = null; dripIndex = 0;
  };
  const impactMs = () => round.startAtMs + nextImpactElapsed * 1000;

  function arm() {
    clearPending();
    if (!round) return;
    const wakeAt = Math.min(impactMs() - lookaheadMs, round.endAtMs);
    timer = setTimer(wake, Math.max(0, wakeAt - now()));
  }
  function wake() {
    timer = null;
    if (!round) return;
    const t = now();
    if (t >= round.endAtMs) { stop(); return; }
    // Emit every impact whose lookahead window has opened. In
    // normal running that is exactly one; after a sleep the
    // stale ones are skipped by the phase recompute below
    // instead of bursting.
    while (round && impactMs() - lookaheadMs <= t) {
      const atMs = impactMs();
      if (atMs >= round.endAtMs) { stop(); return; }
      if (atMs < t - lookaheadMs) {
        // Missed while asleep/hidden: rejoin the phase schedule
        // at the first impact still in the future.
        nextImpactElapsed = nextDrainImpactElapsed(
          round.events, (t - round.startAtMs) / 1000);
        continue;
      }
      const p = drainSoundParamsForQRef(
        qRefAt(round.events, nextImpactElapsed));
      onDrip({ atMs, elapsedSec: nextImpactElapsed,
        index: dripIndex++, qRef: qRefAt(round.events, nextImpactElapsed),
        ...p });
      nextImpactElapsed = nextDrainImpactElapsed(
        round.events, nextImpactElapsed);
    }
    arm();
  }
  function start({ startAtMs, endAtMs, events = [] }) {
    stop();
    if (!Number.isFinite(startAtMs) || !Number.isFinite(endAtMs) ||
        endAtMs <= startAtMs) return false;
    round = { startAtMs, endAtMs,
      events: events.filter(([t, k]) =>
        Number.isFinite(+t) && Number.isFinite(+k))
        .map(([t, k]) => [+t, +k]) };
    // Phase anchor: before the round, the first impact is the
    // t=0 impact; joining mid-round, it is the next phase impact
    // strictly after now — never an immediate off-phase drip
    // (that was the abrupt join/start glitch).
    const elapsedNow = (now() - startAtMs) / 1000;
    nextImpactElapsed = elapsedNow <= 0 ? 0
      : nextDrainImpactElapsed(round.events, elapsedNow);
    if (impactMs() >= endAtMs) { stop(); return false; }
    arm();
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
  const activeSources = new Set(); // sounding/scheduled drips, for hard stop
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
  // Place the sample on the AudioContext clock at the impact's
  // own phase instant (atMs), not whenever this callback ran.
  // A 5 ms gain ramp-in removes the start click; the first drip
  // of a round is softened further so round start never lands
  // as an abrupt full-volume glitch.
  function playDrip(volumeFactor, atMs = null, index = -1) {
    if (muted || !ctx || ctx.state !== "running") return;
    load().then((buf) => {
      if (!buf || muted || !ctx || ctx.state !== "running") return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      const delaySec = Number.isFinite(atMs)
        ? Math.max(0, (atMs - Date.now()) / 1000) : 0;
      const when = ctx.currentTime + delaySec;
      const peak = volumeFactor * (index === 0 ? 0.7 : 1);
      g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(peak, when + 0.005);
      src.connect(g); g.connect(master);
      activeSources.add(src);
      src.onended = () => activeSources.delete(src);
      src.start(when);
    });
  }
  // Immediate hard stop: no further scheduled drips, and every
  // already-sounding or lookahead-scheduled source is cut now.
  // Volume/mute settings survive; the next syncRound/testDrip
  // re-arms cleanly.
  function hardStop() {
    scheduler.stop();
    for (const src of [...activeSources]) {
      try { src.stop(); } catch { /* already ended */ }
      activeSources.delete(src);
    }
  }
  const scheduler = createDrainScheduler({
    onDrip: ({ volume: v, atMs, index }) => playDrip(v, atMs, index),
  });
  return {
    unlock,
    testDrip() { unlock(); playDrip(drainSoundParams(1).volume); },
    syncRound(round) {
      if (!round) { hardStop(); return; }
      scheduler.start(round);
    },
    stop: hardStop,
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
