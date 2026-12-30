// Independent verifier battery — MoeTerm Unit 100 (TANK-SPEC §9).
// Expectations hand-computed from spec, not copied from implementation.
import * as core from "../tank-core.js";
import { ACTIVITIES, boardConfigFor, activityById } from "../activities.js";

let pass = 0, fail = 0;
const check = (name, cond, evidence = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${evidence ? "  [" + evidence + "]" : ""}`);
  cond ? pass++ : fail++;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// 1. Steady hold at each schedule level, 60 s, ±0.1 (spec §9)
for (const level of [30, 35, 42, 55, 60, 40, 48, 68, 75, 50, 58, 65, 85]) {
  const s = core.createState(1); s.h = level; s.u = core.uSteady(level);
  core.advance(s, 60);
  check(`steady hold ${level}%`, near(s.h, level, 0.1),
    `u_ss=${core.uSteady(level).toFixed(2)} h60=${s.h.toFixed(4)}`);
}
// spec §3 u_ss table (rounded), bold-step schedule levels
check("u_ss table matches spec §3/A39 (holding unchanged)",
  [30,35,42,55,60,40,48,68,75,50,58,65,85].map(h=>Math.round(core.uSteady(h))).join() === "32,35,38,43,45,37,41,48,51,41,45,47,54",
  [30,35,42,55,60,40,48,68,75,50,58,65,85].map(h=>core.uSteady(h).toFixed(1)).join("/"));
check("dynamics constants (45 s rounds, per-round charge)",
  core.ALPHA === 10.0 && core.BETA === 5.86 && core.VALVE_TAU === 2.0 &&
  core.SCORE_CHARGE === 1.25 && core.scoreChargeFor(2) === 0.85 &&
  core.scoreChargeFor(3) === 0.85 && core.scoreChargeFor(4) === 0.7 &&
  core.valveTau(1) === 0 && core.valveTau(2) === 0 &&
  core.valveTau(3) === 0 && core.valveTau(4) === 2.0 &&
  core.isAutoHeat(2) && core.isAutoHeat(3) &&
  !core.isAutoHeat(1) && !core.isAutoHeat(4));

// 2. Drain to empty: analytic empty time from 30%: sqrt(h) falls at
// BETA/20=0.293 /s -> t=sqrt(30)/0.293=18.7 s. Then stays 0.
{
  const s = core.createState(1); core.setValve(s, 0);
  let minH = 99, tEmpty = null;
  for (let i = 0; i < 1900; i++) { core.advance(s, 0.05);
    minH = Math.min(minH, s.h); if (tEmpty === null && s.h === 0) tEmpty = s.t; }
  check("drain empties ~18.7s, never negative, stops at 0",
    tEmpty !== null && near(tEmpty, 18.7, 0.3) && minH >= 0 && s.h === 0 && !s.finished === false,
    `tEmpty=${tEmpty?.toFixed(2)} minH=${minH} hEnd=${s.h} finished=${s.finished}`);
  check("deriv(0,0)=0 no negative flow", core.deriv(0, 0) === 0);
}

// 3. Full valve from 90% (round 4, lagged): overflow at h=100, frozen
{
  const s = core.createState(4); s.h = 90; core.setValve(s, 100);
  core.advance(s, 65);
  const t1 = s.overflowT, iae1 = s.iae;
  core.advance(s, 10);
  check("overflow at h=100 exactly, state frozen",
    s.h === 100 && t1 !== null && t1 > 3 && t1 < 8 && s.overflowT === t1 && s.iae === iae1,
    `overflowT=${t1?.toFixed(2)} h=${s.h}`);
  const m = core.metrics(s);
  check("overflow metrics: valve 0, level 100, survived=overflowT",
    m.valve === 0 && m.level === 100 && near(m.survived, t1, 0.05),
    JSON.stringify(m));
  check("statusOf OVERFLOW", core.statusOf(s, "RUNNING") === "OVERFLOW");
}

// 4. Scripted IAE/score hand computation: Round 1, valve left
// at u_ss(30) so h=30 throughout. SP: 30 (0-4, err0), 55 (4-16,
// err25/soft23), 35 (16-28, err5/soft3), 60 (28-37, err30/soft28),
// 42 (37-40, err12/soft10). IAE=300+60+270+36=666;
// soft=276+36+252+30=594; score = 1000 - 1.25*594 = 257.5.
{
  const s = core.createState(1); // u=uSteady(30) by construction
  core.advanceTo(s, 40);
  check("scripted IAE=666 soft=594 score=257.5 (1.25 charge)",
    near(s.iae, 666, 0.6) && near(s.softIae, 594, 0.6) && near(core.score(s), 257.5, 0.6),
    `iae=${s.iae.toFixed(2)} soft=${s.softIae.toFixed(2)} score=${core.score(s).toFixed(2)} h=${s.h.toFixed(3)}`);
  // Late-entry worked example (A1): Round 2 entry at the buzzer
  // (45 s), stepDelay 4, level held at h0=30: soft =
  // 12*23 + 12*3 + 9*28 + 8*10 = 644; iae = 300+60+270+96 = 726.
  const late = core.lateEntryCharge(2, 45, 4);
  check("late-entry charge heat2@45 exact (schedule-derived)",
    late.softIae === 644 && late.iae === 726,
    JSON.stringify(late));
}

// 5. Rank encoding ordering
{
  const fin0 = core.createState(3); fin0.finished = true; fin0.softIae = 5000; // score 0
  const ovLate = core.createState(3); ovLate.overflowT = 44.9; ovLate.softIae = 0;
  const ovEarly = core.createState(3); ovEarly.overflowT = 20; ovEarly.softIae = 0;
  const ovTieLowIae = core.createState(3); ovTieLowIae.overflowT = 50; ovTieLowIae.softIae = 100; ovTieLowIae.iae = 150;
  const ovTieHighIae = core.createState(3); ovTieHighIae.overflowT = 50; ovTieHighIae.softIae = 300; ovTieHighIae.iae = 400;
  check("finisher(score0) > latest overflow",
    core.rankValue(fin0) > core.rankValue(ovLate),
    `${core.rankValue(fin0)} vs ${core.rankValue(ovLate).toFixed(4)}`);
  check("survival order: late > early overflow",
    core.rankValue(ovLate) > core.rankValue(ovEarly));
  check("tie-break: same survival, lower IAE ranks higher",
    core.rankValue(ovTieLowIae) > core.rankValue(ovTieHighIae),
    `${core.rankValue(ovTieLowIae).toFixed(4)} vs ${core.rankValue(ovTieHighIae).toFixed(4)}`);
  // Adversarial: tie in survival AND softIae but different raw IAE
  // (deadband difference). Per amendment A1 the raw-IAE tie-break is
  // applied at snapshot/awards ordering, NOT in the board rank
  // encoding: rankValue ties exactly, then snapshot sort
  // (rank desc, raw IAE asc) puts the lower-IAE student first.
  const a = core.createState(3); a.overflowT = 50; a.softIae = 100; a.iae = 120;
  const b = core.createState(3); b.overflowT = 50; b.softIae = 100; b.iae = 200;
  const snapshotOrder = [b, a]
    .map((st) => ({ rank: core.rankValue(st), iae: st.iae }))
    .sort((x, y) => (y.rank - x.rank) || (x.iae - y.iae));
  check("A1: rank ties on equal survival+softIAE; snapshot tie-break raw IAE asc",
    core.rankValue(a) === core.rankValue(b) &&
      snapshotOrder[0].iae === 120 && snapshotOrder[1].iae === 200,
    `rankA=${core.rankValue(a).toFixed(4)} rankB=${core.rankValue(b).toFixed(4)} order=${snapshotOrder.map((r) => r.iae).join(",")}`);
  // Adversarial: running student early (score~1000) vs finisher low score
  const run = core.createState(3); run.softIae = 10;
  check("running rank in finisher band (1000+score)",
    near(core.rankValue(run), 1991.5, 1e-9)); // 1000 + (1000-0.85*10)
}

// 6. Award metrics on scripted traces
{
  const s = core.createState(3);
  const u0 = s.u;
  core.setValve(s, 80); core.setValve(s, 30); core.setValve(s, 30); // no-op move
  check("valveTravel sums |Δu|",
    near(s.valveTravel, Math.abs(80-u0)+50, 1e-9),
    `travel=${s.valveTravel.toFixed(2)} u0=${u0.toFixed(2)}`);
}
// Overshoot (A3/A4/A5, directional A46): worst excess past SP in
// the direction of each step, only within 20 s after that step
// while its SP is in force. Pre-step anticipatory rise is not
// overshoot; on the closing down-step, sitting ABOVE the new SP
// is not overshoot — draining below it is.
{ // pre-step: Round 4, level 70 held above starting SP 40 before t=4
  const s = core.createState(4); s.h = 70; s.u = core.uSteady(70);
  s.uAct = s.u; s._lag = [s.u, s.u, s.u]; s.peak = 70;
  core.advanceTo(s, 3.9);
  check("A4: pre-step anticipatory rise is not overshoot",
    core.metrics(s).overshoot === 0 && s.peak >= 70,
    `overshoot=${core.metrics(s).overshoot} peak=${s.peak.toFixed(1)}`);
}
{ // up-step: Round 4 step at t=4 to SP 68, level 72
  const s = core.createState(4); s.t = 4; s.h = 72; s.u = core.uSteady(72);
  s.uAct = s.u; s._lag = [s.u, s.u, s.u];
  core.advance(s, 1);
  check("up-step overshoot = level - SP ~4",
    near(core.metrics(s).overshoot, 4, 0.2),
    `overshoot=${core.metrics(s).overshoot} h=${s.h.toFixed(2)}`);
}
{ // A5 window: Round 1 step t=4 to 55 (segment ends t=16).
  // Excursion at t=14 inside the window counts; at t=17 the SP is
  // the down-step 35, so sitting above it is not overshoot.
  const s = core.createState(1); s.t = 14; s.h = 60; s.u = core.uSteady(60);
  core.advance(s, 1);
  check("A5: excursion inside step window counts",
    near(core.metrics(s).overshoot, 5, 0.2),
    `overshoot=${core.metrics(s).overshoot}`);
  const s2 = core.createState(1); s2.t = 17; s2.h = 40; s2.u = core.uSteady(40);
  core.advance(s2, 2);
  check("A5: above SP after down-step segment starts is not overshoot",
    core.metrics(s2).overshoot === 0,
    `overshoot=${core.metrics(s2).overshoot} h=${s2.h.toFixed(2)}`);
}
{ // worst step counts: Round 1, 60 vs SP55 (=5), then 63 vs SP60 (=3)
  const s = core.createState(1); s.t = 4; s.h = 60; s.u = core.uSteady(60);
  core.advance(s, 1);
  s.t = 28; s.h = 63; s.u = core.uSteady(63);
  core.advance(s, 1);
  check("A3: least-overshoot metric is worst per-step excess",
    near(core.metrics(s).overshoot, 5, 0.2),
    `overshoot=${core.metrics(s).overshoot}`);
}
{ // down-step: Round 4 closing step t=37 to SP 55. Level 75
  // (the peak, above new SP) is NOT overshoot; level 50 is 5.
  const s = core.createState(4); s.t = 37; s.h = 75; s.u = core.uSteady(75);
  s.uAct = s.u; s._lag = [s.u, s.u, s.u];
  core.advance(s, 1);
  check("above SP after down-step is not overshoot",
    core.metrics(s).overshoot === 0,
    `overshoot=${core.metrics(s).overshoot} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(4); s2.t = 37; s2.h = 50; s2.u = core.uSteady(50);
  s2.uAct = s2.u; s2._lag = [s2.u, s2.u, s2.u];
  core.advance(s2, 1);
  check("below SP after down-step is overshoot ~5",
    near(core.metrics(s2).overshoot, 5, 0.2),
    `overshoot=${core.metrics(s2).overshoot} h=${s2.h.toFixed(2)}`);
}
{ // never past SP post-step: overshoot 0
  const s = core.createState(4); s.t = 4; s.h = 65; s.u = core.uSteady(65);
  s.uAct = s.u; s._lag = [s.u, s.u, s.u]; s.peak = 65;
  core.advance(s, 5);
  check("overshoot 0 when level stays below SP",
    core.metrics(s).overshoot === 0);
}
// Best Recovery threshold: peakSP + 5 = 65/65/65/80, crossed upward
// from the peak step (t=28), return to the then-current band.
check("recoveryThreshold = peakSP+5 (65/65/65/80)",
  [1,2,3,4].map(h=>core.recoveryThreshold(h)).join() === "65,65,65,80" &&
  [1,2,3,4].map(h=>core.peakSp(h)).join() === "60,60,60,75" &&
  [1,2,3,4].map(h=>core.finalSp(h)).join() === "42,42,42,55",
  [1,2,3,4].map(h=>core.recoveryThreshold(h)).join("/"));
{ // Round 1: peak 68 (>=65) from SP 60 drains back into 60±2
  const s = core.createState(1); s.t = 29; s.h = 60; core.setValve(s, 100);
  while (s.h < 68 && s.overflowT === null) core.advance(s, 0.05);
  core.setValve(s, 0);
  while (s.h > 62) core.advance(s, 0.05);
  check("Round1 peak 68 qualifies (threshold 65)",
    core.metrics(s).recoveryPeak >= 65 && Math.abs(s.h - 60) <= 2,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(1); s2.t = 29; s2.h = 64; core.setValve(s2, 0);
  while (s2.h > 62) core.advance(s2, 0.05); // into band, peak 64 < 65
  check("Round1 peak 64 does not qualify",
    core.metrics(s2).recoveryPeak === -1,
    `recoveryPeak=${core.metrics(s2).recoveryPeak} h=${s2.h.toFixed(2)}`);
}
{ // Round 4: threshold 80; 79 no, 81 yes (both return to 75±2)
  const s = core.createState(4); s.t = 29; s.h = 79; core.setValve(s, 0);
  s.uAct = 0; s._lag = [0, 0, 0];
  while (s.h > 77) core.advance(s, 0.05);
  check("Round4 peak 79 (<80) does not qualify",
    core.metrics(s).recoveryPeak === -1,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(4); s2.t = 29; s2.h = 75; core.setValve(s2, 100);
  while (s2.h < 81 && s2.overflowT === null) core.advance(s2, 0.05);
  core.setValve(s2, 0); s2.uAct = 0; s2._lag = [0, 0, 0];
  while (s2.h > 77 && s2.t < 37) core.advance(s2, 0.05);
  check("Round4 peak 81 (>=80) returned to band qualifies",
    core.metrics(s2).recoveryPeak >= 80 && Math.abs(s2.h - 75) <= 2,
    `recoveryPeak=${core.metrics(s2).recoveryPeak} h=${s2.h.toFixed(2)} t=${s2.t.toFixed(1)}`);
}
{ // Excursion crossing before the peak step earns nothing.
  const s = core.createState(1); s.t = 5; s.h = 55; core.setValve(s, 100);
  while (s.h < 68) core.advance(s, 0.05);
  core.setValve(s, 0);
  while (s.h > 57) core.advance(s, 0.05); // into 55±2 before t=28
  check("pre-peak-step excursion is not Best Recovery",
    core.metrics(s).recoveryPeak === -1 && s.t < 28,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)} t=${s.t.toFixed(1)}`);
}
{ // Return to the CLOSING band counts — cross 80 in Round 4 peak
  // segment, hold, drain into 55±2 after the down-step.
  const s = core.createState(4); s.t = 29; s.h = 75; core.setValve(s, 100);
  while (s.h < 82 && s.overflowT === null) core.advance(s, 0.05);
  s.u = core.uSteady(82); s.uAct = s.u; s._lag = [s.u, s.u, s.u];
  core.advanceTo(s, 38);
  core.setValve(s, 0); s.uAct = 0; s._lag = [0, 0, 0];
  while (s.h > 57 && s.t < 45) core.advance(s, 0.05);
  check("recovery returning to closing band qualifies",
    core.metrics(s).recoveryPeak >= 80 && Math.abs(s.h - 55) <= 2,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)} t=${s.t.toFixed(1)}`);
}
{ // settle on the closing segment: Round 4 final step t=37 to 55
  const s = core.createState(4); s.t = 37; s.h = 56; s.u = core.uSteady(56);
  s.uAct = s.u; s._lag = [s.u, s.u, s.u];
  core.advance(s, 8);
  check("settleTime ~0 when in closing band at down-step and stays",
    s.settleT !== null && s.settleT <= 0.1, `settleT=${s.settleT}`);
  const s2 = core.createState(4); s2.t = 37; s2.h = 40; s2.u = core.uSteady(40);
  s2.uAct = s2.u; s2._lag = [s2.u, s2.u, s2.u];
  core.advance(s2, 8);
  check("settleTime -1 in metrics when never in closing band",
    core.metrics(s2).settleTime === -1, `h=${s2.h.toFixed(1)}`);
  const s3 = core.createState(4); s3.t = 37; s3.h = 56; s3.u = core.uSteady(56);
  s3.uAct = s3.u; s3._lag = [s3.u, s3.u, s3.u];
  core.advance(s3, 3); core.setValve(s3, 0); s3.uAct = 0; s3._lag = [0, 0, 0];
  core.advance(s3, 5);
  check("leaving band before 5s resets settle clock",
    s3.settleT === null, `h=${s3.h.toFixed(1)} settleT=${s3.settleT}`);
}

// 7. Serialize/restore round-trip + corruption
{
  const s = core.createState(4); core.setValve(s, 70); core.advance(s, 20);
  const r = core.restore(JSON.parse(JSON.stringify(core.serialize(s))));
  check("serialize/restore round-trip",
    r && r.t === s.t && r.h === s.h && r.u === s.u && r.uAct === s.uAct &&
    JSON.stringify(r._lag) === JSON.stringify(s._lag) && r.iae === s.iae &&
    r.softIae === s.softIae && r.valveTravel === s.valveTravel,
    `t=${r?.t.toFixed(2)} h=${r?.h.toFixed(3)}`);
  check("restore rejects garbage",
    core.restore(null) === null && core.restore({heat: 9}) === null &&
    core.restore({heat: 1, t: "x", h: 1, u: 1, iae: 0, softIae: 0, peak: 1, valveTravel: 0}) === null);
  const r2 = core.restore({...core.serialize(s), h: 150, u: -5});
  check("restore clamps h/u", r2.h === 100 && r2.u === 0);
  // Adversarial: restored overflow state with overflowT set but h<100
  const r3 = core.restore({...core.serialize(s), overflowT: 10, finished: true});
  check("restore keeps overflow/finished flags (frozen)",
    r3.overflowT === 10 && core.advance(r3, 5).t === r3.t);
}

// 8. Heat definitions vs the 7-step brief (4 rounds x 45 s)
check("heats match 4-round schedules (7-step interactive)",
  JSON.stringify(core.HEATS[1]) === JSON.stringify({heat:1,mode:"manual",valve:"ideal",h0:30,duration:45,steps:[[0,30],[4,55],[16,35],[28,60],[37,42]]}) &&
  JSON.stringify(core.HEATS[2]) === JSON.stringify({heat:2,mode:"P",valve:"ideal",h0:30,duration:45,steps:[[0,30],[4,55],[16,35],[28,60],[37,42]]}) &&
  JSON.stringify(core.HEATS[3]) === JSON.stringify({heat:3,mode:"PI",valve:"ideal",h0:30,duration:45,steps:[[0,30],[4,55],[16,35],[28,60],[37,42]]}) &&
  JSON.stringify(core.HEATS[4]) === JSON.stringify({heat:4,mode:"manual",valve:"lagged",h0:40,duration:45,steps:[[0,40],[4,68],[16,48],[28,75],[37,55]]}));
check("spAt step boundaries",
  core.spAt(1,3.99)===30 && core.spAt(1,4)===55 && core.spAt(1,16)===35 &&
  core.spAt(1,28)===60 && core.spAt(1,37)===42 &&
  core.spAt(2,4)===55 && core.spAt(3,37)===42 &&
  core.spAt(4,4)===68 && core.spAt(4,16)===48 && core.spAt(4,28)===75 &&
  core.spAt(4,37)===55);
check("advance caps at duration and finishes",
  (()=>{const s=core.createState(2); core.advance(s,1000);
        return s.finished && s.t===45;})());
check("advance negative/zero dt no-op",
  (()=>{const s=core.createState(1); core.advance(s,-5); return s.t===0;})());

// 8b. Valve: Rounds 1-3 ideal/instant; Round 4 pure-S actuator
// package (3 lags, total mean lag tau=2.0 s, 10%/s slew). The
// S-curve starts slowly: in 2 s the stem covers only ~29% of a
// full step (a single first-order tau=2 lag would cover 63%).
{
  const s1 = core.createState(1); core.setValve(s1, 100); core.advance(s1, 0.05);
  check("Round 1 valve instantaneous (uAct = command)",
    s1.uAct === 100, `uAct=${s1.uAct}`);
  const s2 = core.createState(4); const u0 = s2.uAct;
  core.setValve(s2, 100); core.advance(s2, 0.05);
  check("Round 4 stem slew caps travel (<=10%/s)",
    s2.uAct - u0 <= 0.5 + 1e-9 && s2.uAct > u0,
    `move=${(s2.uAct-u0).toFixed(3)} in 0.05 s`);
  core.advance(s2, 1.95); // 2 s total = one total mean lag
  const frac = (s2.uAct - u0) / (100 - u0);
  check("Round 4 S-curve: slow start (~29% of step in 2 s)",
    frac > 0.2 && frac < 0.4 && s2.u === 100,
    `uAct=${s2.uAct.toFixed(2)} frac=${frac.toFixed(3)} cmd=${s2.u}`);
  const m = core.metrics(s2);
  check("metrics valve=actual stem, valveCmd=demand",
    near(m.valve, s2.uAct, 0.05) && m.valveCmd === 100,
    `valve=${m.valve} valveCmd=${m.valveCmd}`);
  const s3 = core.createState(4); core.setValve(s3, 60); core.advance(s3, 15);
  check("Round 4 stem converges to demand",
    near(s3.uAct, 60, 0.1) && s3.overflowT === null,
    `uAct=${s3.uAct.toFixed(3)} h=${s3.h.toFixed(1)}`);
}

// 9. Registry shape vs spec §2/§6
{
  const tank = activityById("tank-level");
  check("registry: 5 units 100/110/200/210/300",
    ACTIVITIES.length === 5 &&
    ACTIVITIES.map(a=>a.unit).join() === "100,110,200,210,300");
  check("registry tank heats labels/targets (4 rounds, peak then down)",
    tank.heats.map(h=>`${h.heat}:${h.peakTarget}->${h.target}:${h.duration}`).join() === "1:60->42:45,2:60->42:45,3:60->42:45,4:75->55:45" &&
    tank.heats[3].label === "Round 4 · to 75%, then down to 55%",
    tank.heats.map(h=>h.label).join(" | "));
  const b = boardConfigFor("tank-level");
  check("board config per spec §6",
    b.sortBy==="rank" && b.plot==="dual" && b.sparkKey==="pv" && b.sparkKey2==="sp" &&
    b.fields.join() === "status,level,sp,softIae");
  check("precisions are strings (contract §7)",
    Object.values(b.precisions).every(v=>typeof v==="string"),
    JSON.stringify(b.precisions));
  check("labels cover board fields",
    b.fields.every(f=>typeof b.labels[f]==="string"));
  const m = core.metrics(core.createState(1));
  const reportFields = [...Object.keys(m), "status"]; // tank.html adds status
  check("report fields cover spec §6 list",
    ["rank","score","status","level","sp","valve","iae","survived",
     "settleTime","overshoot","valveTravel","peakLevel","heat"]
     .every(f=>reportFields.includes(f)),
    reportFields.join(","));
  check("board fields subset of report fields",
    b.fields.every(f=>reportFields.includes(f)));
  b.fields.push("MUTATED");
  check("boardConfigFor deep copy", !boardConfigFor("tank-level").fields.includes("MUTATED"));
  // Unit 200 UNLOCKED v3.3.0 (user go 2026-12-28); Units 210+300
  // UNLOCKED v3.4.0 (muse_moeterm_u300_deploy_20261229_r1). The
  // legacy "cascade-reactor" placeholder id is gone.
  check("110+200+210+300 available w/ pages; no placeholder",
    ACTIVITIES.filter(a=>a.id==="pi-tuning")
      .every(a=>a.available && a.page==="pi-tuning.html") &&
    ACTIVITIES.filter(a=>a.id==="disturbance-rejection")
      .every(a=>a.available && a.page==="unit110.html" &&
        a.heats.length===2 && a.board) &&
    ACTIVITIES.filter(a=>a.id==="blending")
      .every(a=>a.available && a.page==="unit210.html" &&
        a.heats.length===3 && a.board) &&
    ACTIVITIES.filter(a=>a.id==="distillation")
      .every(a=>a.available && a.page==="unit300.html" && a.board) &&
    !activityById("cascade-reactor"));
}

// 10. Bold steps + score calibration (45 s schedules)
{
  for (const heat of [1, 2, 3, 4]) {
    const def = core.heatDef(heat);
    const moves = def.steps.slice(1).map(([, v], i) => v - def.steps[i][1]);
    check(`Round ${heat}: every SP move bold 15-30%, up and down`,
      moves.every(m => Math.abs(m) >= 15 && Math.abs(m) <= 30) &&
      moves.some(m => m > 0) && moves.some(m => m < 0),
      `moves=${moves.join(",")}`);
    check(`Round ${heat}: peak headroom >=25% below rim, recovery thr <100`,
      core.peakSp(heat) <= 75 && core.recoveryThreshold(heat) <= 80,
      `peak=${core.peakSp(heat)} thr=${core.recoveryThreshold(heat)}`);
  }
  // Calibration policies (0.25 s control updates): skilled
  // feedforward+P scores in a rewarding-but-not-trivial band in
  // both manual rounds; do-nothing trails by 200+ points.
  const clamp01 = (v) => Math.min(100, Math.max(0, v));
  const runPolicy = (heat, policy) => {
    const st = core.createState(heat); let nextCtl = 0;
    while (!st.finished && st.overflowT === null) {
      if (st.t >= nextCtl - 1e-9) { policy(st); nextCtl += 0.25; }
      core.advance(st, 0.05);
    }
    return st;
  };
  for (const heat of [1, 4]) {
    const kp = heat === 1 ? 3.0 : 1.5; // lagged valve: gentler gain
    const idle = runPolicy(heat, () => {});
    const skilled = runPolicy(heat, (st) => {
      const sp = core.spAt(st.heat, st.t, st.stepDelay);
      core.setValve(st, clamp01(core.uSteady(sp) + kp * (sp - st.h)));
    });
    check(`Round ${heat}: skilled 600-900, do-nothing 200+ behind, no overflow`,
      core.score(skilled) >= 600 && core.score(skilled) <= 900 &&
      core.score(idle) <= core.score(skilled) - 200 &&
      skilled.overflowT === null,
      `idleSoft=${idle.softIae.toFixed(0)} idleScore=${core.score(idle).toFixed(0)} skilledSoft=${skilled.softIae.toFixed(0)} skilledScore=${core.score(skilled).toFixed(0)}`);
  }
}

// 11. Ideal-valve bridge: P-only offset, PI removes it
{
  const pOnly = core.simulateIdealValve({ mode: "P" });
  check("ideal P-only: clear proportional offset, no oscillation",
    pOnly.offset > 4 && pOnly.offset < 9 && pOnly.overshoot === 0 &&
    pOnly.crossings === 0 && pOnly.finalLevel < pOnly.finalSp,
    `offset=${pOnly.offset.toFixed(2)} final=${pOnly.finalLevel.toFixed(2)} peak=${pOnly.peak.toFixed(2)}`);
  const pi = core.simulateIdealValve({ mode: "PI" });
  check("ideal PI: integral action removes offset",
    Math.abs(pi.offset) < 0.6 && pi.overshoot < 3.5 && pi.crossings <= 1,
    `offset=${pi.offset.toFixed(3)} overshoot=${pi.overshoot.toFixed(2)} crossings=${pi.crossings}`);
  const gentle = core.simulateIdealValve({ mode: "P", kc: 0.4 });
  const firm = core.simulateIdealValve({ mode: "P", kc: 3.0 });
  check("ideal P-only: larger K_c shrinks (never erases) offset",
    gentle.offset > pOnly.offset && pOnly.offset > firm.offset &&
    firm.offset > 1.5,
    `kc0.4=${gentle.offset.toFixed(2)} kc1.2=${pOnly.offset.toFixed(2)} kc3=${firm.offset.toFixed(2)}`);
  check("ideal bridge hides bias (no bias/steady valve in result)",
    !("bias" in pOnly) && !("bias" in pi) &&
    core.IDEAL_BRIDGE.sp1 - core.IDEAL_BRIDGE.sp0 === 25);
}



// 12. Set-and-run auto rounds: R2 P-only offset, R3 PI zero offset
{
  // Acceptance: steady-state offset 5-12% below SP at EVERY
  // allowed K_c in [0.2, 6.0] (swept, not just endpoints).
  let minOff = Infinity, maxOff = -Infinity, prevOff = Infinity, mono = true;
  for (let kc = 0.2; kc <= 6.001; kc += 0.2) {
    const r = core.simulateIdealAuto({ heat: 2, kc });
    minOff = Math.min(minOff, r.offset); maxOff = Math.max(maxOff, r.offset);
    if (r.offset > prevOff + 1e-9) mono = false;
    prevOff = r.offset;
  }
  check("R2 P-only: offset 5-12% below SP for all K_c in [0.2, 6.0]",
    minOff >= 5 && maxOff <= 12 && mono,
    `offset range ${minOff.toFixed(2)}..${maxOff.toFixed(2)}%`);
  const r2lo = core.simulateIdealAuto({ heat: 2, kc: 0.2 });
  const r2hi = core.simulateIdealAuto({ heat: 2, kc: 6.0 });
  check("R2: bigger K_c scores better, never overflows, hides bias",
    r2hi.score > r2lo.score && r2hi.overflowT === null &&
    !("bias" in r2hi) && r2hi.mode === "P" && r2hi.tauI === null &&
    r2hi.trace.length > 400 && r2hi.trace.at(-1).t === 45,
    `score kc0.2=${r2lo.score.toFixed(0)} kc6=${r2hi.score.toFixed(0)} trace=${r2hi.trace.length}`);
  check("R2: K_c clamped to the allowed band",
    core.simulateIdealAuto({ heat: 2, kc: 99 }).kc === 60.0 &&
    core.simulateIdealAuto({ heat: 2, kc: 0 }).kc === 0.2);
  // Acceptance: R3 PI offset drops to 0.0% (defaults and a firm
  // tuning); integral action is what does it, same K_c in R2
  // still parks ~9% below.
  const r3 = core.simulateIdealAuto({ heat: 3 });
  const r3firm = core.simulateIdealAuto({ heat: 3, kc: 6, tauI: 30 });
  check("R3 PI: offset 0.0% at defaults and firm tuning",
    Math.abs(r3.offset) < 0.05 && Math.abs(r3firm.offset) < 0.05 &&
    r3.mode === "PI" && r3.tauI === 12 && !("bias" in r3),
    `offset default=${r3.offset.toFixed(3)} kc6/tauI30=${r3firm.offset.toFixed(3)} score=${r3.score.toFixed(0)}`);
  let best2 = 0, best3 = 0;
  for (let kc = 0.2; kc <= 6.001; kc += 0.4) {
    best2 = Math.max(best2, core.simulateIdealAuto({ heat: 2, kc }).score);
    for (let tauI = 3; tauI <= 30; tauI += 3)
      best3 = Math.max(best3,
        core.simulateIdealAuto({ heat: 3, kc, tauI }).score);
  }
  check("R3 best score beats R2 best (integral action pays)",
    best3 > best2, `best R2=${best2.toFixed(0)} best R3=${best3.toFixed(0)}`);
  let threw = false;
  try { core.simulateIdealAuto({ heat: 1 }); } catch { threw = true; }
  check("simulateIdealAuto rejects manual rounds", threw);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
