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
check("A39 dynamics constants",
  core.ALPHA === 10.0 && core.BETA === 5.86 && core.VALVE_TAU === 2.0 &&
  core.SCORE_CHARGE === 0.9 && core.valveTau(1) === 0 && core.valveTau(2) === 2.0 &&
  core.valveTau(3) === 2.0);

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

// 3. Full valve from 90% (heat 3): overflow exactly at h=100, frozen after
{
  const s = core.createState(3); s.h = 90; core.setValve(s, 100);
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
// at u_ss(30) so h=30 throughout. SP: 30 (0-5, err0), 55 (5-24,
// err25/soft23), 35 (24-40, err5/soft3). IAE=19*25+16*5=555;
// soft=19*23+16*3=485; score = 1000 - 0.9*485 = 563.5.
{
  const s = core.createState(1); // u=uSteady(30) by construction
  core.advanceTo(s, 40);
  check("scripted IAE=555 soft=485 score=563.5 (0.9 charge)",
    near(s.iae, 555, 0.6) && near(s.softIae, 485, 0.6) && near(core.score(s), 563.5, 0.6),
    `iae=${s.iae.toFixed(2)} soft=${s.softIae.toFixed(2)} score=${core.score(s).toFixed(2)} h=${s.h.toFixed(3)}`);
  // Late-entry worked example (A1): Round 2 entry at 60 s,
  // stepDelay 5: 68 (5-24, soft26), 48 (24-43, soft6), 75
  // (43-60, soft33) at h0=40: soft=494+114+561=1169, iae=1279.
  const late = core.lateEntryCharge(2, 60, 5);
  check("late-entry charge heat2@60 exact (schedule-derived)",
    late.softIae === 1169 && late.iae === 1279,
    JSON.stringify(late));
}

// 5. Rank encoding ordering
{
  const fin0 = core.createState(3); fin0.finished = true; fin0.softIae = 5000; // score 0
  const ovLate = core.createState(3); ovLate.overflowT = 84.9; ovLate.softIae = 0;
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
    near(core.rankValue(run), 1991, 1e-9)); // 1000 + (1000-0.9*10)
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
{ // pre-step: Round 3, level 70 held above starting SP 50 before t=5
  const s = core.createState(3); s.h = 70; s.u = core.uSteady(70); s.peak = 70;
  core.advanceTo(s, 5);
  check("A4: pre-step anticipatory rise is not overshoot",
    core.metrics(s).overshoot === 0 && s.peak >= 70,
    `overshoot=${core.metrics(s).overshoot} peak=${s.peak.toFixed(1)}`);
}
{ // up-step: Round 3 step at t=5 to SP 78, level 82
  const s = core.createState(3); s.t = 5; s.h = 82; s.u = core.uSteady(82); s.uAct = s.u;
  core.advance(s, 1);
  check("up-step overshoot = level - SP ~4",
    near(core.metrics(s).overshoot, 4, 0.2),
    `overshoot=${core.metrics(s).overshoot} h=${s.h.toFixed(2)}`);
}
{ // A5 window: Round 1 step t=5 to 55 (segment ends t=24).
  // Excursion at t=22 inside the window counts; at t=25 the SP is
  // the down-step 35, so sitting above it is not overshoot.
  const s = core.createState(1); s.t = 22; s.h = 60; s.u = core.uSteady(60);
  core.advance(s, 1);
  check("A5: excursion inside step window counts",
    near(core.metrics(s).overshoot, 5, 0.2),
    `overshoot=${core.metrics(s).overshoot}`);
  const s2 = core.createState(1); s2.t = 25; s2.h = 40; s2.u = core.uSteady(40);
  core.advance(s2, 2);
  check("A5: above SP after down-step segment starts is not overshoot",
    core.metrics(s2).overshoot === 0,
    `overshoot=${core.metrics(s2).overshoot} h=${s2.h.toFixed(2)}`);
}
{ // worst step counts: Round 1, 60 vs SP55 (=5), then 63 vs SP60 (=3)
  const s = core.createState(1); s.t = 5; s.h = 60; s.u = core.uSteady(60);
  core.advance(s, 1);
  s.t = 43; s.h = 63; s.u = core.uSteady(63);
  core.advance(s, 1);
  check("A3: least-overshoot metric is worst per-step excess",
    near(core.metrics(s).overshoot, 5, 0.2),
    `overshoot=${core.metrics(s).overshoot}`);
}
{ // down-step: Round 2 closing step t=60 to SP 55. Level 75
  // (the peak, above new SP) is NOT overshoot; level 50 is 5.
  const s = core.createState(2); s.t = 60; s.h = 75; s.u = core.uSteady(75); s.uAct = s.u;
  core.advance(s, 1);
  check("above SP after down-step is not overshoot",
    core.metrics(s).overshoot === 0,
    `overshoot=${core.metrics(s).overshoot} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(2); s2.t = 60; s2.h = 50; s2.u = core.uSteady(50); s2.uAct = s2.u;
  core.advance(s2, 1);
  check("below SP after down-step is overshoot ~5",
    near(core.metrics(s2).overshoot, 5, 0.2),
    `overshoot=${core.metrics(s2).overshoot} h=${s2.h.toFixed(2)}`);
}
{ // never past SP post-step: overshoot 0
  const s = core.createState(3); s.t = 5; s.h = 75; s.u = core.uSteady(75); s.uAct = s.u; s.peak = 75;
  core.advance(s, 5);
  check("overshoot 0 when level stays below SP",
    core.metrics(s).overshoot === 0);
}
// Best Recovery threshold: peakSP + 5 = 65/80/90, crossed upward
// from the peak step (t=43), return to the then-current band.
check("recoveryThreshold = peakSP+5 (65/80/90)",
  [1,2,3].map(h=>core.recoveryThreshold(h)).join() === "65,80,90" &&
  [1,2,3].map(h=>core.peakSp(h)).join() === "60,75,85" &&
  [1,2,3].map(h=>core.finalSp(h)).join() === "42,55,65",
  [1,2,3].map(h=>core.recoveryThreshold(h)).join("/"));
{ // Round 1: peak 68 (>=65) from SP 60 drains back into 60±2
  const s = core.createState(1); s.t = 44; s.h = 60; core.setValve(s, 100);
  while (s.h < 68 && s.overflowT === null) core.advance(s, 0.05);
  core.setValve(s, 0);
  while (s.h > 62) core.advance(s, 0.05);
  check("Round1 peak 68 qualifies (threshold 65)",
    core.metrics(s).recoveryPeak >= 65 && Math.abs(s.h - 60) <= 2,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(1); s2.t = 44; s2.h = 64; core.setValve(s2, 0);
  while (s2.h > 62) core.advance(s2, 0.05); // into band, peak 64 < 65
  check("Round1 peak 64 does not qualify",
    core.metrics(s2).recoveryPeak === -1,
    `recoveryPeak=${core.metrics(s2).recoveryPeak} h=${s2.h.toFixed(2)}`);
}
{ // Round 3: threshold 90; 89 no, 91 yes (both return to 85±2)
  const s = core.createState(3); s.t = 44; s.h = 89; core.setValve(s, 0);
  while (s.h > 87) core.advance(s, 0.05);
  check("Round3 peak 89 (<90) does not qualify",
    core.metrics(s).recoveryPeak === -1,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(3); s2.t = 44; s2.h = 85; core.setValve(s2, 100);
  while (s2.h < 91 && s2.overflowT === null) core.advance(s2, 0.05);
  core.setValve(s2, 0);
  while (s2.h > 87) core.advance(s2, 0.05);
  check("Round3 peak 91 (>=90) returned to band qualifies",
    core.metrics(s2).recoveryPeak >= 90 && Math.abs(s2.h - 85) <= 2,
    `recoveryPeak=${core.metrics(s2).recoveryPeak} h=${s2.h.toFixed(2)}`);
}
{ // Excursion crossing before the peak step earns nothing.
  const s = core.createState(1); s.t = 10; s.h = 55; core.setValve(s, 100);
  while (s.h < 68) core.advance(s, 0.05);
  core.setValve(s, 0);
  while (s.h > 57) core.advance(s, 0.05); // into 55±2 before t=43
  check("pre-peak-step excursion is not Best Recovery",
    core.metrics(s).recoveryPeak === -1 && s.t < 43,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)} t=${s.t.toFixed(1)}`);
}
{ // Return to the CLOSING band counts — cross 80 in Round 2 peak
  // segment, hold, drain into 55±2 after the down-step.
  const s = core.createState(2); s.t = 44; s.h = 75; core.setValve(s, 100);
  while (s.h < 82 && s.overflowT === null) core.advance(s, 0.05);
  s.u = core.uSteady(82); s.uAct = s.u;
  core.advanceTo(s, 61);
  core.setValve(s, 0);
  while (s.h > 57) core.advance(s, 0.05);
  check("recovery returning to closing band qualifies",
    core.metrics(s).recoveryPeak >= 80 && Math.abs(s.h - 55) <= 2,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)} t=${s.t.toFixed(1)}`);
}
{ // settle on the closing segment: Round 3 final step t=60 to 65
  const s = core.createState(3); s.t = 60; s.h = 66; s.u = core.uSteady(66); s.uAct = s.u;
  core.advance(s, 10);
  check("settleTime ~0 when in closing band at down-step and stays",
    s.settleT !== null && s.settleT <= 0.1, `settleT=${s.settleT}`);
  const s2 = core.createState(3); s2.t = 60; s2.h = 50; s2.u = core.uSteady(50); s2.uAct = s2.u;
  core.advance(s2, 15);
  check("settleTime -1 in metrics when never in closing band",
    core.metrics(s2).settleTime === -1, `h=${s2.h.toFixed(1)}`);
  const s3 = core.createState(3); s3.t = 60; s3.h = 66; s3.u = core.uSteady(66); s3.uAct = s3.u;
  core.advance(s3, 3); core.setValve(s3, 0); core.advance(s3, 10);
  check("leaving band before 5s resets settle clock",
    s3.settleT === null, `h=${s3.h.toFixed(1)} settleT=${s3.settleT}`);
}

// 7. Serialize/restore round-trip + corruption
{
  const s = core.createState(2); core.setValve(s, 70); core.advance(s, 20);
  const r = core.restore(JSON.parse(JSON.stringify(core.serialize(s))));
  check("serialize/restore round-trip",
    r && r.t === s.t && r.h === s.h && r.u === s.u && r.uAct === s.uAct && r.iae === s.iae &&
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

// 8. Heat definitions vs spec §4
check("heats match bold-step schedules (playtest overhaul)",
  JSON.stringify(core.HEATS[1]) === JSON.stringify({heat:1,h0:30,duration:75,steps:[[0,30],[5,55],[24,35],[43,60],[60,42]]}) &&
  JSON.stringify(core.HEATS[2]) === JSON.stringify({heat:2,h0:40,duration:75,steps:[[0,40],[5,68],[24,48],[43,75],[60,55]]}) &&
  JSON.stringify(core.HEATS[3]) === JSON.stringify({heat:3,h0:50,duration:75,steps:[[0,50],[5,78],[24,58],[43,85],[60,65]]}));
check("spAt step boundaries",
  core.spAt(1,4.99)===30 && core.spAt(1,5)===55 && core.spAt(1,24)===35 &&
  core.spAt(1,43)===60 && core.spAt(1,60)===42 &&
  core.spAt(2,5)===68 && core.spAt(2,24)===48 && core.spAt(2,43)===75 &&
  core.spAt(2,60)===55 && core.spAt(3,5)===78 && core.spAt(3,24)===58 &&
  core.spAt(3,43)===85 && core.spAt(3,60)===65);
check("advance caps at duration and finishes",
  (()=>{const s=core.createState(2); core.advance(s,1000);
        return s.finished && s.t===75;})());
check("advance negative/zero dt no-op",
  (()=>{const s=core.createState(1); core.advance(s,-5); return s.t===0;})());

// 8b. A39 valve lag: Heat 1 instantaneous, Heats 2-3 tau=2 s.
// Actual stem follows command first-order; metrics report both.
{
  const s1 = core.createState(1); core.setValve(s1, 100); core.advance(s1, 0.05);
  check("A39: Heat 1 valve instantaneous (uAct = command)",
    s1.uAct === 100, `uAct=${s1.uAct}`);
  const s2 = core.createState(2); const u0 = s2.uAct;
  core.setValve(s2, 100); core.advance(s2, 2); // one tau
  const expect = 100 + (u0 - 100) * Math.exp(-1);
  check("A39: Heat 2 stem lags tau=2 (63% of step in 2 s)",
    near(s2.uAct, expect, 0.05) && s2.u === 100,
    `uAct=${s2.uAct.toFixed(2)} expect=${expect.toFixed(2)} cmd=${s2.u}`);
  const m = core.metrics(s2);
  check("A39: metrics valve=actual, valveCmd=commanded",
    near(m.valve, s2.uAct, 0.05) && m.valveCmd === 100,
    `valve=${m.valve} valveCmd=${m.valveCmd}`);
  core.advance(s2, 20);
  check("A39: stem converges to command",
    near(s2.uAct, 100, 0.1), `uAct=${s2.uAct.toFixed(3)}`);
}

// 9. Registry shape vs spec §2/§6
{
  const tank = activityById("tank-level");
  check("registry: 5 units 100/110/200/210/300",
    ACTIVITIES.length === 5 &&
    ACTIVITIES.map(a=>a.unit).join() === "100,110,200,210,300");
  check("registry tank heats labels/targets (peak then down)",
    tank.heats.map(h=>`${h.heat}:${h.peakTarget}->${h.target}:${h.duration}`).join() === "1:60->42:75,2:75->55:75,3:85->65:75" &&
    tank.heats[1].label === "Round 2 · to 75%, then down to 55%",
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

// 10. Bold steps + score calibration (playtest overhaul)
{
  for (const heat of [1, 2, 3]) {
    const def = core.heatDef(heat);
    const moves = def.steps.slice(1).map(([, v], i) => v - def.steps[i][1]);
    check(`Round ${heat}: every SP move bold 15-30%, up and down`,
      moves.every(m => Math.abs(m) >= 15 && Math.abs(m) <= 30) &&
      moves.some(m => m > 0) && moves.some(m => m < 0),
      `moves=${moves.join(",")}`);
    check(`Round ${heat}: peak headroom >=15% below rim, recovery thr <100`,
      core.peakSp(heat) <= 85 && core.recoveryThreshold(heat) <= 90,
      `peak=${core.peakSp(heat)} thr=${core.recoveryThreshold(heat)}`);
  }
  // Calibration policies (0.25 s control updates): do-nothing
  // floors at 0 every round; skilled feedforward+P scores in a
  // rewarding-but-not-trivial band at SCORE_CHARGE 0.9.
  const clamp01 = (v) => Math.min(100, Math.max(0, v));
  const runPolicy = (heat, policy) => {
    const st = core.createState(heat); let nextCtl = 0;
    while (!st.finished && st.overflowT === null) {
      if (st.t >= nextCtl - 1e-9) { policy(st); nextCtl += 0.25; }
      core.advance(st, 0.05);
    }
    return st;
  };
  for (const heat of [1, 2, 3]) {
    const idle = runPolicy(heat, () => {});
    const skilled = runPolicy(heat, (st) => {
      const sp = core.spAt(st.heat, st.t, st.stepDelay);
      core.setValve(st, clamp01(core.uSteady(sp) + 3.0 * (sp - st.h)));
    });
    check(`Round ${heat}: do-nothing scores 0, skilled 650-900, no overflow`,
      core.score(idle) === 0 && core.score(skilled) >= 650 &&
      core.score(skilled) <= 900 && skilled.overflowT === null &&
      skilled.settleT !== null,
      `idleSoft=${idle.softIae.toFixed(0)} skilledSoft=${skilled.softIae.toFixed(0)} skilledScore=${core.score(skilled).toFixed(0)}`);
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


console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
