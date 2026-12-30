// Unit 110 teacher-only drain drip: mapping + scheduler checks.
import * as d from "../drain-sound.js";
import * as core from "../unit110-core.js";
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : (fail++, console.log("FAIL", name)); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// Mapping endpoints, normal point, clamping, monotonicity.
let p = d.drainSoundParams(0.55);
check("k=0.55 endpoint", near(p.rate, 36, 1e-9) && near(p.volume, 0.22, 1e-9));
p = d.drainSoundParams(1.25);
check("k=1.25 endpoint", near(p.rate, 240, 1e-9) && near(p.volume, 3.2, 1e-9));
p = d.drainSoundParams(1.0);
check("k=1.00 normal", near(p.rate, 122, 1) && near(p.volume, 1.24, 0.02));
check("clamp low", d.drainSoundParams(0.3).rate === 36 &&
  d.drainSoundParams(0.3).volume === 0.22);
check("clamp high", d.drainSoundParams(1.6).rate === 240 &&
  d.drainSoundParams(1.6).volume === 3.2);
check("non-finite k falls back to 1",
  near(d.drainSoundParams(NaN).rate, d.drainSoundParams(1).rate, 1e-9));
let mono = true, prev = d.drainSoundParams(0.55);
for (let k = 0.56; k <= 1.251; k += 0.01) {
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
// (Trimmed Round 1 schedule; k=1.30 clamps to the k=1.25 rate.)
const ev = [[8, 1.30], [26, 0.72], [42, 1.15]];
check("kAt baseline/step", d.drainKAt(ev, 0) === 1 &&
  d.drainKAt(ev, 7.9) === 1 && d.drainKAt(ev, 8) === 1.30 &&
  d.drainKAt(ev, 30) === 0.72 && d.drainKAt([], 10) === 1);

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
  };
}
const clock = fakeClock(0);
const drips = [];
const sched = d.createDrainScheduler({
  now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
  onDrip: (x) => drips.push(x),
});
check("start accepts round", sched.start({
  startAtMs: 5000, endAtMs: 5000 + 55000, events: ev }) === true);
clock.advanceTo(4999);
check("silent during countdown", drips.length === 0);
clock.advanceTo(5000);
check("first drip at startAt, baseline k=1",
  drips.length === 1 && drips[0].k === 1 &&
  near(drips[0].rate, d.drainSoundParams(1).rate, 1e-9));
clock.advanceTo(5000 + 8000);    // up to first event at 8 s
const baseline = drips.filter((x) => x.elapsedSec < 8);
const spacing = baseline[1].atMs - baseline[0].atMs;
check("baseline spacing = 60/rate",
  near(spacing, 60000 / d.drainSoundParams(1).rate, 1));
clock.advanceTo(5000 + 12000);   // past the k=1.30 event
const fast = drips.filter((x) => x.elapsedSec >= 8);
check("event steps rate+volume up (clamped)", fast.length > 0 &&
  fast.every((x) => x.k === 1.30 && near(x.rate, 240, 1e-9) &&
    near(x.volume, 3.2, 1e-9)));
const beforeStop = drips.length;
sched.stop();
clock.advanceTo(5000 + 60000);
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
const clock3 = fakeClock(5000 + 12000);
const drips3 = [];
const sched3 = d.createDrainScheduler({
  now: clock3.now, setTimer: clock3.setTimer,
  clearTimer: clock3.clearTimer, onDrip: (x) => drips3.push(x),
});
sched3.start({ startAtMs: 5000, endAtMs: 5000 + 55000, events: ev });
clock3.advanceTo(5000 + 12000);
check("mid-round join uses current k",
  drips3.length === 1 && drips3[0].k === 1.30);

// Student silent-drop rate (unit110-core) must equal teacher rate.
let ratesMatch = true;
for (let k = 0.3; k <= 1.601; k += 0.05)
  if (!near(core.drainDropRate(k), d.drainSoundParams(k).rate, 1e-9))
    ratesMatch = false;
check("student drop rate == teacher drip rate", ratesMatch);

console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
