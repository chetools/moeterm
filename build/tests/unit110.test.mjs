// Unit 110 core deterministic checks (pure-S, schedules, late charge).
import * as c from "../unit110-core.js";
import { activityById } from "../activities.js";
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : (fail++, console.log("FAIL", name)); };
// 7-step shape: 2 rounds, both 45 s, 3 drain plateaus
// (0-12 nominal k=1 / 12-28 surge / 28-45 low), R1 measured,
// R2 unmeasured; registry must stay synced (drift guard below).
check("2 rounds 45/45 measured/unmeasured, 3 plateaus",
  Object.keys(c.ROUNDS).join() === "1,2" &&
  c.ROUNDS[1].duration === 45 && c.ROUNDS[1].measured === true &&
  JSON.stringify(c.ROUNDS[1].events) === "[[12,1.3],[28,0.72]]" &&
  c.ROUNDS[2].duration === 45 && c.ROUNDS[2].measured === false &&
  JSON.stringify(c.ROUNDS[2].events) === "[[12,1.32],[28,0.68]]" &&
  c.SCORE_CHARGE === 4.5 && c.TRAVEL_CHARGE === 0.20);
check("plateau k values distinct: baseline/surge/low",
  [1, 2].every((r) => {
    const ev = c.ROUNDS[r].events;
    return c.kAt(ev, 0) === 1 && c.kAt(ev, 11.999) === 1 &&
      c.kAt(ev, 12) > 1.25 && c.kAt(ev, 27.999) === c.kAt(ev, 12) &&
      c.kAt(ev, 28) < 0.8 && c.kAt(ev, 45) === c.kAt(ev, 28) &&
      c.finalK(r) === ev.at(-1)[1];
  }));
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
// do-nothing finishes both 45 s rounds but scores low
// (MT-003 plant parity: simulated 219 / 139 at charges
// 4.5 / 0.20, was 337 / 271 on the old slow plant); no free
// overflow either way — overflow requires over-opening.
let s = c.createState(2); c.advance(s, 45);
check("dn R2 low", s.finished && s.overflowT === null &&
  c.score(s) > 100 && c.score(s) < 200);
s = c.createState(1); c.advance(s, 45);
check("dn R1 low", s.finished && s.overflowT === null &&
  c.score(s) > 180 && c.score(s) < 280);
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
for (let t = 0; t < 45; t += 0.3) { c.setValve(s, s.h < 60 ? 100 : 0); c.advance(s, 0.3); }
check("bang-bang <300", c.score(s) < 300);
// late charge: zero at 0, large by 30 in R2, monotonic
check("late charge", c.lateEntryCharge(2, 0).softIae === 0 &&
  c.lateEntryCharge(2, 30).softIae > 100 &&
  c.lateEntryCharge(2, 45).softIae >= c.lateEntryCharge(2, 30).softIae);
// jitter validation clamps, config map form parses; duration-8
// binds on R1's last event (42+6=48 > 55-8=47), floor 2 on first
const ev = c.validEvents(1, { e0: "-9,1.30", e1: "99,9" });
check("events clamp", ev.length === 2 && ev[0][0] === 10 &&
  ev[1][0] === 30 && ev[1][1] <= 1.6);
check("events nominal fallback on wrong length",
  JSON.stringify(c.validEvents(2, [[12, 1.32]])) === "[[12,1.32],[28,0.68]]");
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
// stem lags demand (pure-S): 1 s after slam from the 15.1%
// holding valve, stem is slew-capped far from demand
// (MT-003 plant parity; was >45 from the old 45.4% hold).
s = c.createState(1); c.setValve(s, 100); c.advance(s, 1);
check("actuator lag", s.uAct < 30 && s.uAct > 15);
// q_ref: drain flow at the 60% reference level, proportional
// to k(t) only — flat between events, stepping at events, and
// a function of past k only (no future schedule in the value).
check("qRef base at k=1", Math.abs(c.Q_REF_BASE - 5.86 * Math.sqrt(0.6)) < 1e-12 &&
  Math.abs(c.qRefForK(1) - c.Q_REF_BASE) < 1e-12);
const evQ = [[12, 1.30], [28, 0.72]];
check("qRef steps with k, past only",
  c.qRefAt(evQ, 0) === c.Q_REF_BASE &&
  c.qRefAt(evQ, 11.999) === c.Q_REF_BASE &&
  Math.abs(c.qRefAt(evQ, 12) - 1.30 * c.Q_REF_BASE) < 1e-12 &&
  Math.abs(c.qRefAt(evQ, 27.999) - 1.30 * c.Q_REF_BASE) < 1e-12 &&
  Math.abs(c.qRefAt(evQ, 28) - 0.72 * c.Q_REF_BASE) < 1e-12 &&
  Math.abs(c.qRefAt(evQ, 45) - 0.72 * c.Q_REF_BASE) < 1e-12);
check("qRef axis headroom", c.qRefForK(1.32) < c.Q_REF_AXIS_MAX &&
  c.Q_REF_AXIS_MAX === 6.6);
check("qRef non-finite k falls back to baseline",
  c.qRefForK(NaN) === c.Q_REF_BASE);
// Chart wiring pins (html): progressive clip t<=now, live only
// when measured, revealed post-round; history carries qRef.
{
  const html = await import("node:fs").then((fs) =>
    fs.readFileSync(new URL("../unit110.html", import.meta.url), "utf8"));
  check("chart clips q_ref to t<=now",
    html.includes("if (p.t > nowT + 1e-9) break;"));
  check("chart q_ref measured-live / unmeasured-reveal",
    html.includes("state.measured || qRevealed"));
  check("history records qRef",
    html.includes("qRef: qRefAt(state.events, state.t)"));
  check("slim collapsible math panel 272px",
    html.includes("qref-callout math-panel") &&
    html.includes("width: min(272px, 100%)") &&
    html.includes("Math · drain model"));
}
// silent visual drain drops: same rate mapping as teacher sound.
// Clamp raised to k=1.35 so k=1.30/1.32 do not saturate.
check("drop rate endpoints", c.drainDropRate(0.55) === 36 &&
  c.drainDropRate(1.35) === 240 && Math.abs(c.drainDropRate(1) - 105) < 1);
check("drop rate 1.30/1.32 distinct, unsaturated",
  c.drainDropRate(1.30) < c.drainDropRate(1.32) &&
  c.drainDropRate(1.32) < 240);
check("drop rate clamps", c.drainDropRate(0.3) === 36 &&
  c.drainDropRate(1.6) === 240 &&
  c.drainDropRate(NaN) === c.drainDropRate(1));
let mono = true;
for (let k = 0.56; k <= 1.351; k += 0.01)
  if (!(c.drainDropRate(k) > c.drainDropRate(k - 0.01))) mono = false;
check("drop rate monotonic", mono);
// impact schedule: first at 0, baseline spacing, steps at events,
// late joiner lands on same phase (deterministic from t=0)
const ev2 = [[12, 1.32], [28, 0.68]];
check("impact after 0 is one baseline interval",
  Math.abs(c.nextDrainImpact(ev2, 0) - 60 / c.drainDropRate(1)) < 1e-9);
const join1 = c.nextDrainImpact(ev2, 30), join2 = c.nextDrainImpact(ev2, 30.01);
check("late join phase stable", join1 > 30 && join2 === join1);
check("impact spacing at k=1.35 is 0.25 s",
  Math.abs(c.nextDrainImpact([[0, 1.35]], 10) - 10.25) < 1e-9);
check("impact spacing at k=0.55 is 60/36 s",
  Math.abs(c.nextDrainImpact([[0, 0.55]], 10) - 7 * (60 / 36)) < 1e-9);
console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
