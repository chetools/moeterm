// Unit 110 teacher-only drain drip: mapping + scheduler checks.
import * as d from "../drain-sound.js";
import * as core from "../unit110-core.js";
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : (fail++, console.log("FAIL", name)); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// Mapping endpoints, normal point, clamping, monotonicity.
let p = d.drainSoundParams(0.55);
check("k=0.55 endpoint", near(p.rate, 36, 1e-9) && near(p.volume, 0.22, 1e-9));
p = d.drainSoundParams(1.35);
check("k=1.35 endpoint (clamp >= 1.35)", d.DRAIN_K_MAX >= 1.35 &&
  near(p.rate, 240, 1e-9) && near(p.volume, 3.2, 1e-9));
p = d.drainSoundParams(1.0);
check("k=1.00 normal", near(p.rate, 105, 1) && near(p.volume, 0.99, 0.02));
// Scheduled k=1.28/1.30 must not saturate at the ceiling.
check("k=1.28/1.30 distinct, unsaturated",
  d.drainSoundParams(1.30).rate < d.drainSoundParams(1.32).rate &&
  d.drainSoundParams(1.32).rate < 240 &&
  d.drainSoundParams(1.30).volume < d.drainSoundParams(1.32).volume);
check("clamp low", d.drainSoundParams(0.3).rate === 36 &&
  d.drainSoundParams(0.3).volume === 0.22);
check("clamp high", d.drainSoundParams(1.6).rate === 240 &&
  d.drainSoundParams(1.6).volume === 3.2);
check("non-finite k falls back to 1",
  near(d.drainSoundParams(NaN).rate, d.drainSoundParams(1).rate, 1e-9));
let mono = true, prev = d.drainSoundParams(0.55);
for (let k = 0.56; k <= 1.351; k += 0.01) {
  const cur = d.drainSoundParams(k);
  if (!(cur.rate > prev.rate && cur.volume > prev.volume)) mono = false;
  prev = cur;
}
check("rate+volume strictly increasing in k", mono);
// Exponential: equal k steps multiply rate/volume by equal factors.
const r1 = d.drainSoundParams(0.9).rate / d.drainSoundParams(0.8).rate;
const r2 = d.drainSoundParams(1.1).rate / d.drainSoundParams(1.0).rate;
check("exponential rate", near(r1, r2, 1e-9));

// kAt: baseline 1 before first event, steps at events.
// (45 s 3-plateau Round 1 schedule; k=1.30 below 1.35 clamp.)
const ev = [[12, 1.30], [28, 0.72]];
check("kAt baseline/step", d.drainKAt(ev, 0) === 1 &&
  d.drainKAt(ev, 11.9) === 1 && d.drainKAt(ev, 12) === 1.30 &&
  d.drainKAt(ev, 27.9) === 1.30 && d.drainKAt(ev, 28) === 0.72 &&
  d.drainKAt([], 10) === 1);

// q_ref mirror: identical to unit110-core, and params driven
// from q_ref equal params driven from k.
check("qRefAt mirrors core", [0, 11.9, 12, 28, 45].every((t) =>
  near(d.qRefAt(ev, t), core.qRefAt(ev, t), 1e-12)));
check("params from q_ref == params from k",
  near(d.drainSoundParamsForQRef(d.qRefAt(ev, 20)).rate,
    d.drainSoundParams(1.30).rate, 1e-9));
// Phase schedule identical to core nextDrainImpact.
check("impact phase == core nextDrainImpact",
  [0, 3.3, 12, 20.7, 28, 44].every((t) =>
    near(d.nextDrainImpactElapsed(ev, t), core.nextDrainImpact(ev, t), 1e-9)));

// Scheduler with a fake clock: no drips during countdown, first
// drip at startAt, spacing follows rate, event steps the rate,
// stop() and endAt both silence it.
function fakeClock(startMs) {
  let t = startMs, seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: t + ms }); return id; },
    clearTimer: (id) => timers.delete(id),
    advanceTo(target) {
      for (;;) {
        let next = null;
        for (const [id, tm] of timers)
          if (tm.at <= target && (!next || tm.at < next.tm.at)) next = { id, tm };
        if (!next) break;
        timers.delete(next.id); t = next.tm.at; next.tm.fn();
      }
      t = target;
    },
    // Sleep/hidden tab: time jumps, due timers fire late, once,
    // all observing the post-jump clock.
    jumpTo(target) {
      t = target;
      for (;;) {
        let next = null;
        for (const [id, tm] of timers)
          if (tm.at <= target && (!next || tm.at < next.tm.at)) next = { id, tm };
        if (!next) break;
        timers.delete(next.id); next.tm.fn();
      }
    },
  };
}
const clock = fakeClock(0);
const drips = [];
const sched = d.createDrainScheduler({
  now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
  onDrip: (x) => drips.push(x),
});
check("start accepts round", sched.start({
  startAtMs: 5000, endAtMs: 5000 + 45000, events: ev }) === true);
clock.advanceTo(4999);
check("no impact lands during countdown (lookahead only schedules)",
  drips.every((x) => x.atMs >= 5000));
clock.advanceTo(5000);
check("first drip phase-anchored at startAt, baseline k=1",
  drips.length === 1 && drips[0].atMs === 5000 &&
  drips[0].elapsedSec === 0 && drips[0].index === 0 && drips[0].k === 1 &&
  near(drips[0].rate, d.drainSoundParams(1).rate, 1e-9));
clock.advanceTo(5000 + 12000);   // up to first event at 12 s
const baseline = drips.filter((x) => x.elapsedSec < 12);
const spacing = baseline[1].atMs - baseline[0].atMs;
check("baseline spacing = 60/rate",
  near(spacing, 60000 / d.drainSoundParams(1).rate, 1));
clock.advanceTo(5000 + 20000);   // into the k=1.30 surge plateau
const fast = drips.filter((x) => x.elapsedSec >= 12);
check("event steps rate+volume up (unsaturated k=1.30)", fast.length > 0 &&
  fast.every((x) => x.k === 1.30 &&
    near(x.rate, d.drainSoundParams(1.30).rate, 1e-9) && x.rate < 240 &&
    near(x.volume, d.drainSoundParams(1.30).volume, 1e-9)));
// Phase anchoring: every impact sits exactly on the t=0
// schedule, regardless of when timers woke.
check("impacts on deterministic phase schedule", drips.every((x, i) =>
  i === 0 || near(x.elapsedSec,
    d.nextDrainImpactElapsed(ev, drips[i - 1].elapsedSec), 1e-9)));
const beforeStop = drips.length;
sched.stop();
clock.advanceTo(5000 + 50000);
check("stop silences scheduler", drips.length === beforeStop &&
  sched.running === false);
// Self-stop at endAt.
const clock2 = fakeClock(0);
const drips2 = [];
const sched2 = d.createDrainScheduler({
  now: clock2.now, setTimer: clock2.setTimer,
  clearTimer: clock2.clearTimer, onDrip: (x) => drips2.push(x),
});
sched2.start({ startAtMs: 0, endAtMs: 10000, events: [] });
clock2.advanceTo(30000);
check("no drips at/after endAt", drips2.length > 0 &&
  drips2.every((x) => x.atMs < 10000) && sched2.running === false);
check("invalid round rejected",
  sched2.start({ startAtMs: 100, endAtMs: 100 }) === false &&
  sched2.running === false);
// Joining mid-round (console reload): drips start immediately at
// the current k, not from the baseline.
const clock3 = fakeClock(5000 + 20000);
const drips3 = [];
const sched3 = d.createDrainScheduler({
  now: clock3.now, setTimer: clock3.setTimer,
  clearTimer: clock3.clearTimer, onDrip: (x) => drips3.push(x),
});
sched3.start({ startAtMs: 5000, endAtMs: 5000 + 45000, events: ev });
check("mid-round join: no immediate off-phase drip", drips3.length === 0);
clock3.advanceTo(5000 + 21000);
check("mid-round join lands on next phase impact at current k",
  drips3.length >= 1 && drips3[0].k === 1.30 &&
  near(drips3[0].elapsedSec, d.nextDrainImpactElapsed(ev, 20), 1e-9));
// Hard stop before the lookahead window: nothing is emitted.
const clock4 = fakeClock(0);
const drips4 = [];
const sched4 = d.createDrainScheduler({
  now: clock4.now, setTimer: clock4.setTimer,
  clearTimer: clock4.clearTimer, onDrip: (x) => drips4.push(x),
});
sched4.start({ startAtMs: 5000, endAtMs: 60000, events: ev });
sched4.stop();
clock4.advanceTo(60000);
check("hard stop before start emits nothing, running=false",
  drips4.length === 0 && sched4.running === false);
// Sleep/hidden gap: missed impacts are skipped, never burst —
// after a 20 s jump at most the lookahead-window drips appear,
// all phase-anchored in the future.
const clock5 = fakeClock(0);
const drips5 = [];
const sched5 = d.createDrainScheduler({
  now: clock5.now, setTimer: clock5.setTimer,
  clearTimer: clock5.clearTimer, onDrip: (x) => drips5.push(x),
});
sched5.start({ startAtMs: 0, endAtMs: 45000, events: ev });
clock5.advanceTo(2000);
const preSleep = drips5.length;
clock5.jumpTo(22000); // slept 20 s; pending timer fires late, once
const postSleep = drips5.slice(preSleep);
check("sleep gap: no catch-up burst, impacts stay on phase",
  postSleep.every((x) => x.atMs >= 22000 - d.DRAIN_LOOKAHEAD_MS) &&
  postSleep.length <= 3);

// Student silent-drop rate (unit110-core) must equal teacher rate.
let ratesMatch = true;
for (let k = 0.3; k <= 1.601; k += 0.05)
  if (!near(core.drainDropRate(k), d.drainSoundParams(k).rate, 1e-9))
    ratesMatch = false;
check("student drop rate == teacher drip rate", ratesMatch);

console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
