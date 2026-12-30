// Unit 110 core deterministic checks (pure-S, schedules, late charge).
import * as c from "../unit110-core.js";
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : (fail++, console.log("FAIL", name)); };
// do-nothing R2 overflows, score ~0; R1/R3 finish low
let s = c.createState(2); c.advance(s, 95);
check("dn R2 overflow score0", s.overflowT !== null && c.score(s) < 1);
s = c.createState(1); c.advance(s, 95);
check("dn R1 low", c.score(s) < 400);
// feedforward holding tracking scores high, recovery 0-ish
s = c.createState(1);
for (let t = 0; t < 95; t += 0.5) {
  c.setValve(s, c.holdingU(c.kAt(s.events, s.t + 2))); c.advance(s, 0.5);
}
check("ff R1 >850", c.score(s) > 850 && s.finished);
// bang-bang loses to typical-scale play
s = c.createState(2);
for (let t = 0; t < 95; t += 0.3) { c.setValve(s, s.h < 60 ? 100 : 0); c.advance(s, 0.3); }
check("bang-bang <300", c.score(s) < 300);
// late charge: zero at 0, large by 40 in R2, monotonic
check("late charge", c.lateEntryCharge(2, 0).softIae === 0 &&
  c.lateEntryCharge(2, 40).softIae > 50 &&
  c.lateEntryCharge(2, 60).softIae >= c.lateEntryCharge(2, 40).softIae);
// jitter validation clamps, config map form parses
const ev = c.validEvents(1, { e0: "10,1.25", e1: "99,0.95", e2: "74,9" });
check("events clamp", ev[0][0] === 10 && ev[1][0] <= 52 && ev[2][1] <= 1.6);
// chunk invariance + restore
let a = c.createState(3), b = c.createState(3);
c.setValve(a, 30); c.setValve(b, 30); c.advance(a, 40);
for (let i = 0; i < 80; i++) c.advance(b, 0.5);
check("chunk invariance", Math.abs(a.h - b.h) < 0.05 &&
  Math.abs(a.softIae - b.softIae) < 0.5);
check("restore", Math.abs(c.restore(c.serialize(a)).h - a.h) < 1e-9);
// metrics bounds/sentinels
const m = c.metrics(a);
check("metrics", m.sp === 60 && m.recoveryPeak === -1 &&
  m.settleTime >= -1 && m.softIae <= m.iae && m.level <= 100);
// stem lags demand (pure-S): 1 s after slam, stem far from demand
s = c.createState(1); c.setValve(s, 100); c.advance(s, 1);
check("actuator lag", s.uAct < 70 && s.uAct > 45);
// silent visual drain drops: same rate mapping as teacher sound
check("drop rate endpoints", c.drainDropRate(0.55) === 36 &&
  c.drainDropRate(1.25) === 240 && Math.abs(c.drainDropRate(1) - 122) < 1);
check("drop rate clamps", c.drainDropRate(0.3) === 36 &&
  c.drainDropRate(1.6) === 240 &&
  c.drainDropRate(NaN) === c.drainDropRate(1));
let mono = true;
for (let k = 0.56; k <= 1.251; k += 0.01)
  if (!(c.drainDropRate(k) > c.drainDropRate(k - 0.01))) mono = false;
check("drop rate monotonic", mono);
// impact schedule: first at 0, baseline spacing, steps at events,
// late joiner lands on same phase (deterministic from t=0)
const ev3 = [[14, 0.68], [42, 1.25], [70, 0.88], [96, 1.15]];
check("impact after 0 is one baseline interval",
  Math.abs(c.nextDrainImpact(ev3, 0) - 60 / c.drainDropRate(1)) < 1e-9);
const join1 = c.nextDrainImpact(ev3, 50), join2 = c.nextDrainImpact(ev3, 50.01);
check("late join phase stable", join1 > 50 && join2 === join1);
check("impact spacing at k=1.25 is 0.25 s",
  Math.abs(c.nextDrainImpact([[0, 1.25]], 10) - 10.25) < 1e-9);
check("impact spacing at k=0.55 is 60/36 s",
  Math.abs(c.nextDrainImpact([[0, 0.55]], 10) - 7 * (60 / 36)) < 1e-9);
console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
