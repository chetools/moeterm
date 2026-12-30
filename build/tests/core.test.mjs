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
for (const level of [30, 45, 49, 57, 74, 75, 83, 85, 88, 93]) {
  const s = core.createState(1); s.h = level; s.u = core.uSteady(level);
  core.advance(s, 60);
  check(`steady hold ${level}%`, near(s.h, level, 0.1),
    `u_ss=${core.uSteady(level).toFixed(2)} h60=${s.h.toFixed(4)}`);
}
// spec §3 u_ss table (rounded), A46 schedule levels
check("u_ss table matches spec §3/A39 (holding unchanged)",
  [30,45,49,57,74,75,83,85,88,93].map(h=>Math.round(core.uSteady(h))).join() === "32,39,41,44,50,51,53,54,55,57",
  [30,45,49,57,74,75,83,85,88,93].map(h=>core.uSteady(h).toFixed(1)).join("/"));
check("A39 dynamics constants",
  core.ALPHA === 10.0 && core.BETA === 5.86 && core.VALVE_TAU === 2.0 &&
  core.SCORE_CHARGE === 1.7 && core.valveTau(1) === 0 && core.valveTau(2) === 2.0 &&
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

// 4. Scripted IAE/score hand computation (A46): heat 1, valve left
// at u_ss(30) so h=30 throughout. SP: 30 (0-5, err0), 45 (5-30,
// err15/soft13), 57 (30-40, err27/soft25). IAE=25*15+10*27=645;
// soft=25*13+10*25=575; score = 1000 - 1.7*575 = 22.5.
{
  const s = core.createState(1); // u=uSteady(30) by construction
  core.advanceTo(s, 40);
  check("scripted IAE=645 soft=575 score=22.5 (1.7 charge)",
    near(s.iae, 645, 0.6) && near(s.softIae, 575, 0.6) && near(core.score(s), 22.5, 0.6),
    `iae=${s.iae.toFixed(2)} soft=${s.softIae.toFixed(2)} score=${core.score(s).toFixed(2)} h=${s.h.toFixed(3)}`);
  // Late-entry worked example (A1/A46): heat 2 entry at 60 s,
  // stepDelay 5: 74 (5-30, soft27), 83 (30-50, soft36), 75
  // (50-60, soft28) at h0=45: soft=675+720+280=1675, iae=1785.
  const late = core.lateEntryCharge(2, 60, 5);
  check("late-entry charge heat2@60 exact (schedule-derived)",
    late.softIae === 1675 && late.iae === 1785,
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
    near(core.rankValue(run), 1983, 1e-9)); // 1000 + (1000-1.7*10)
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
{ // pre-step: heat 3, level 70 held above starting SP 62 before t=5
  const s = core.createState(3); s.h = 70; s.u = core.uSteady(70); s.peak = 70;
  core.advanceTo(s, 5);
  check("A4: pre-step anticipatory rise is not overshoot",
    core.metrics(s).overshoot === 0 && s.peak >= 70,
    `overshoot=${core.metrics(s).overshoot} peak=${s.peak.toFixed(1)}`);
}
{ // up-step: heat 3 step at t=5 to SP 88, level 92
  const s = core.createState(3); s.t = 5; s.h = 92; s.u = core.uSteady(92); s.uAct = s.u;
  core.advance(s, 1);
  check("A46: up-step overshoot = level - SP ~4",
    near(core.metrics(s).overshoot, 4, 0.2),
    `overshoot=${core.metrics(s).overshoot} h=${s.h.toFixed(2)}`);
}
{ // A5 window: excursion at t=26 (21 s after step, before peak step)
  const s = core.createState(3); s.t = 26; s.h = 92; s.u = core.uSteady(92); s.uAct = s.u;
  core.advance(s, 2);
  check("A5: excursion >20s after step is not overshoot",
    core.metrics(s).overshoot === 0,
    `overshoot=${core.metrics(s).overshoot} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(3); s2.t = 24; s2.h = 92; s2.u = core.uSteady(92); s2.uAct = s2.u;
  core.advance(s2, 2);
  check("A5: excursion inside 20s window counts even if it outlasts it",
    near(core.metrics(s2).overshoot, 4, 0.2),
    `overshoot=${core.metrics(s2).overshoot}`);
}
{ // worst step counts: heat 1, 50 vs SP45 (=5), then 60 vs SP57 (=3)
  const s = core.createState(1); s.t = 5; s.h = 50; s.u = core.uSteady(50);
  core.advance(s, 1);
  s.t = 30; s.h = 60; s.u = core.uSteady(60);
  core.advance(s, 1);
  check("A3: least-overshoot metric is worst per-step excess",
    near(core.metrics(s).overshoot, 5, 0.2),
    `overshoot=${core.metrics(s).overshoot}`);
}
{ // A46 down-step: heat 2 closing step t=50 to SP 75. Level 83
  // (the peak, above new SP) is NOT overshoot; level 70 is 5.
  const s = core.createState(2); s.t = 50; s.h = 83; s.u = core.uSteady(83); s.uAct = s.u;
  core.advance(s, 1);
  check("A46: above SP after down-step is not overshoot",
    core.metrics(s).overshoot === 0,
    `overshoot=${core.metrics(s).overshoot} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(2); s2.t = 50; s2.h = 70; s2.u = core.uSteady(70); s2.uAct = s2.u;
  core.advance(s2, 1);
  check("A46: below SP after down-step is overshoot ~5",
    near(core.metrics(s2).overshoot, 5, 0.2),
    `overshoot=${core.metrics(s2).overshoot} h=${s2.h.toFixed(2)}`);
}
{ // never past SP post-step: overshoot 0
  const s = core.createState(3); s.t = 5; s.h = 85; s.u = core.uSteady(85); s.uAct = s.u; s.peak = 85;
  core.advance(s, 5);
  check("overshoot 0 when level stays below SP",
    core.metrics(s).overshoot === 0);
}
// Best Recovery threshold (A46): peakSP + 5 = 62/88/98, crossed
// upward from the peak step (t=30), return to the then-current band.
check("A46: recoveryThreshold = peakSP+5 (62/88/98)",
  [1,2,3].map(h=>core.recoveryThreshold(h)).join() === "62,88,98" &&
  [1,2,3].map(h=>core.peakSp(h)).join() === "57,83,93" &&
  [1,2,3].map(h=>core.finalSp(h)).join() === "49,75,85",
  [1,2,3].map(h=>core.recoveryThreshold(h)).join("/"));
{ // heat 1: peak 65 (>=62) from SP 57 drains back into 57±2
  const s = core.createState(1); s.t = 31; s.h = 57; core.setValve(s, 100);
  while (s.h < 65 && s.overflowT === null) core.advance(s, 0.05);
  core.setValve(s, 0);
  while (s.h > 59) core.advance(s, 0.05);
  check("A46: heat1 peak 65 qualifies (threshold 62)",
    core.metrics(s).recoveryPeak >= 62 && Math.abs(s.h - 57) <= 2,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(1); s2.t = 31; s2.h = 61; core.setValve(s2, 0);
  while (s2.h > 59) core.advance(s2, 0.05); // into band, peak 61 < 62
  check("A46: heat1 peak 61 does not qualify",
    core.metrics(s2).recoveryPeak === -1,
    `recoveryPeak=${core.metrics(s2).recoveryPeak} h=${s2.h.toFixed(2)}`);
}
{ // heat 3: threshold 98; 97 no, 98.5 yes (both return to 93±2)
  const s = core.createState(3); s.t = 31; s.h = 97; core.setValve(s, 0);
  while (s.h > 95) core.advance(s, 0.05);
  check("A46: heat3 peak 97 (<98) does not qualify",
    core.metrics(s).recoveryPeak === -1,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)}`);
  const s2 = core.createState(3); s2.t = 31; s2.h = 93; core.setValve(s2, 100);
  while (s2.h < 98.5 && s2.overflowT === null) core.advance(s2, 0.05);
  core.setValve(s2, 0);
  while (s2.h > 95) core.advance(s2, 0.05);
  check("A46: heat3 peak 98.5 (>=98) returned to band qualifies",
    core.metrics(s2).recoveryPeak >= 98 && Math.abs(s2.h - 93) <= 2,
    `recoveryPeak=${core.metrics(s2).recoveryPeak} h=${s2.h.toFixed(2)}`);
}
{ // A46: excursion crossing before the peak step earns nothing.
  const s = core.createState(1); s.t = 10; s.h = 57; core.setValve(s, 100);
  while (s.h < 65) core.advance(s, 0.05);
  core.setValve(s, 0);
  while (s.h > 47) core.advance(s, 0.05); // into 45±2 before t=30
  check("A46: pre-peak-step excursion is not Best Recovery",
    core.metrics(s).recoveryPeak === -1 && s.t < 30,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)} t=${s.t.toFixed(1)}`);
}
{ // A46: return to the CLOSING band counts — cross 88 in heat 2
  // peak segment, hold, drain into 75±2 after the down-step.
  const s = core.createState(2); s.t = 31; s.h = 83; core.setValve(s, 100);
  while (s.h < 89 && s.overflowT === null) core.advance(s, 0.05);
  s.u = core.uSteady(89); s.uAct = s.u;
  core.advanceTo(s, 51);
  core.setValve(s, 0);
  while (s.h > 77) core.advance(s, 0.05);
  check("A46: recovery returning to closing band qualifies",
    core.metrics(s).recoveryPeak >= 88 && Math.abs(s.h - 75) <= 2,
    `recoveryPeak=${core.metrics(s).recoveryPeak} h=${s.h.toFixed(2)} t=${s.t.toFixed(1)}`);
}
{ // settle on the closing segment: heat 3 final step t=50 to 85
  const s = core.createState(3); s.t = 50; s.h = 86; s.u = core.uSteady(86); s.uAct = s.u;
  core.advance(s, 10);
  check("settleTime ~0 when in closing band at down-step and stays",
    s.settleT !== null && s.settleT <= 0.1, `settleT=${s.settleT}`);
  const s2 = core.createState(3); s2.t = 50; s2.h = 70; s2.u = core.uSteady(70); s2.uAct = s2.u;
  core.advance(s2, 15);
  check("settleTime -1 in metrics when never in closing band",
    core.metrics(s2).settleTime === -1, `h=${s2.h.toFixed(1)}`);
  const s3 = core.createState(3); s3.t = 50; s3.h = 86; s3.u = core.uSteady(86); s3.uAct = s3.u;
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
check("heats match spec §4/A46",
  JSON.stringify(core.HEATS[1]) === JSON.stringify({heat:1,h0:30,duration:75,steps:[[0,30],[5,45],[30,57],[54,49]]}) &&
  JSON.stringify(core.HEATS[2]) === JSON.stringify({heat:2,h0:45,duration:65,steps:[[0,45],[5,74],[30,83],[50,75]]}) &&
  JSON.stringify(core.HEATS[3]) === JSON.stringify({heat:3,h0:62,duration:65,steps:[[0,62],[5,88],[30,93],[50,85]]}));
check("spAt step boundaries",
  core.spAt(1,4.99)===30 && core.spAt(1,5)===45 && core.spAt(1,30)===57 &&
  core.spAt(1,54)===49 && core.spAt(2,5)===74 && core.spAt(2,30)===83 &&
  core.spAt(2,50)===75 && core.spAt(3,5)===88 && core.spAt(3,30)===93 &&
  core.spAt(3,50)===85);
check("advance caps at duration and finishes",
  (()=>{const s=core.createState(2); core.advance(s,1000);
        return s.finished && s.t===65;})());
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
    tank.heats.map(h=>`${h.heat}:${h.peakTarget}->${h.target}:${h.duration}`).join() === "1:57->49:75,2:83->75:65,3:93->85:65" &&
    tank.heats[1].label === "Round 2 · to 83%, then down to 75%",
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
        a.heats.length===3 && a.board) &&
    ACTIVITIES.filter(a=>a.id==="blending")
      .every(a=>a.available && a.page==="unit210.html" &&
        a.heats.length===3 && a.board) &&
    ACTIVITIES.filter(a=>a.id==="distillation")
      .every(a=>a.available && a.page==="unit300.html" && a.board) &&
    !activityById("cascade-reactor"));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
