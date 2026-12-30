// Unit 110 core deterministic checks (pure-S, schedules, late charge).
import * as c from "../unit110-core.js";
import { activityById } from "../activities.js";
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : (fail++, console.log("FAIL", name)); };
// Trimmed shape: 2 rounds, 55 s measured / 60 s unmeasured, and the
// registry entry must stay synced with the core (drift guard).
check("2 rounds 55/60 measured/unmeasured",
  Object.keys(c.ROUNDS).join() === "1,2" &&
  c.ROUNDS[1].duration === 55 && c.ROUNDS[1].measured === true &&
  JSON.stringify(c.ROUNDS[1].events) === "[[8,1.3],[26,0.72],[42,1.15]]" &&
  c.ROUNDS[2].duration === 60 && c.ROUNDS[2].measured === false &&
  JSON.stringify(c.ROUNDS[2].events) === "[[8,0.65],[25,1.28],[43,0.85]]");
{
  const act = activityById("disturbance-rejection");
  check("activities synced with core ROUNDS + charges",
    act.heats.length === 2 &&
    act.scoreCharge === c.SCORE_CHARGE &&
    act.travelCharge === c.TRAVEL_CHARGE &&
    act.heats.every((h) => {
      const r = c.ROUNDS[h.heat];
      return r && h.duration === r.duration &&
        h.measured === r.measured &&
        JSON.stringify(h.events) === JSON.stringify(r.events) &&
        h.finalStepT === r.events.at(-1)[0] &&
        h.finalK === r.events.at(-1)[1];
    }));
}
// do-nothing finishes both trimmed rounds but scores low
// (simulated 371 / 104 at charges 3.5 / 0.20); no free overflow
// either way — overflow now requires over-opening the valve.
let s = c.createState(2); c.advance(s, 60);
check("dn R2 low", s.finished && s.overflowT === null && c.score(s) < 200);
s = c.createState(1); c.advance(s, 55);
check("dn R1 low", s.finished && c.score(s) < 450);
// feedforward holding tracking scores high, recovery 0-ish
for (const r of [1, 2]) {
  s = c.createState(r);
  for (let t = 0; t < s.duration; t += 0.5) {
    c.setValve(s, c.holdingU(c.kAt(s.events, s.t + 2))); c.advance(s, 0.5);
  }
  check(`ff R${r} >950`, c.score(s) > 950 && s.finished);
}
// bang-bang loses to typical-scale play
s = c.createState(2);
for (let t = 0; t < 60; t += 0.3) { c.setValve(s, s.h < 60 ? 100 : 0); c.advance(s, 0.3); }
check("bang-bang <300", c.score(s) < 300);
// late charge: zero at 0, large by 30 in R2, monotonic
check("late charge", c.lateEntryCharge(2, 0).softIae === 0 &&
  c.lateEntryCharge(2, 30).softIae > 100 &&
  c.lateEntryCharge(2, 45).softIae >= c.lateEntryCharge(2, 30).softIae);
// jitter validation clamps, config map form parses; duration-8
// binds on R1's last event (42+6=48 > 55-8=47), floor 2 on first
const ev = c.validEvents(1, { e0: "-9,1.30", e1: "99,0.72", e2: "99,9" });
check("events clamp", ev[0][0] === 2 && ev[1][0] === 32 &&
  ev[2][0] === 47 && ev[2][1] <= 1.6);
// chunk invariance + restore
let a = c.createState(2), b = c.createState(2);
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
const ev2 = [[8, 0.65], [25, 1.28], [43, 0.85]];
check("impact after 0 is one baseline interval",
  Math.abs(c.nextDrainImpact(ev2, 0) - 60 / c.drainDropRate(1)) < 1e-9);
const join1 = c.nextDrainImpact(ev2, 30), join2 = c.nextDrainImpact(ev2, 30.01);
check("late join phase stable", join1 > 30 && join2 === join1);
check("impact spacing at k=1.25 is 0.25 s",
  Math.abs(c.nextDrainImpact([[0, 1.25]], 10) - 10.25) < 1e-9);
check("impact spacing at k=0.55 is 60/36 s",
  Math.abs(c.nextDrainImpact([[0, 0.55]], 10) - 7 * (60 / 36)) < 1e-9);
console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
