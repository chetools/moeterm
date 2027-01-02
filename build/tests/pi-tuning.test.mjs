// Unit 200 experiment competition — contract §14 tests.
// Run: node build/tests/pi-tuning.test.mjs
import { readFileSync } from "node:fs";
import * as pi from "../pi-tuning-core.js";
import { ACTIVITIES, activityById, boardConfigFor } from "../activities.js";
import { HEATS } from "../tank-core.js";

let pass = 0, fail = 0;
const check = (name, cond, ev = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${ev ? "  [" + ev + "]" : ""}`);
  cond ? pass++ : fail++;
};
const near = (a, b, t) => Math.abs(a - b) <= t;

// Transitions: legal table + illegal skips
for (const [f, t] of [["locked","experiment"],["ended","experiment"],
  ["experiment","submit"],["submit","reveal"],["submit","experiment"],
  ["reveal","rematch"],
  ["rematch","ended"],["experiment","locked"],["submit","locked"]])
  check(`legal ${f}->${t}`, pi.piTransitionLegal(f, t));
for (const [f, t] of [["locked","submit"],["locked","reveal"],
  ["experiment","reveal"],["experiment","rematch"],["submit","rematch"],
  ["reveal","submit"],["rematch","experiment"],["armed","experiment"],
  ["countdown","experiment"],["running","submit"],["ended","reveal"]])
  check(`illegal ${f}->${t}`, !pi.piTransitionLegal(f, t));

// Re-simulation known values (aligned plant: step 50->72@10
// ->60@52; drain x0.62@14 ->1.0@48 ->x1.25@68)
const auto = pi.evaluateTuning(pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI);
check("autotune step ≈920", near(auto.scoreStep, 920, 1), auto.scoreStep.toFixed(1));
check("autotune dist ≈991", near(auto.scoreDist, 991, 1), auto.scoreDist.toFixed(1));
check("autotune combined ≈1911", near(auto.combined, 1911, 1), auto.combined.toFixed(1));
check("typical 2.5/30 combined ≈1890",
  near(pi.evaluateTuning(2.5, 30).combined, 1890, 2),
  pi.evaluateTuning(2.5, 30).combined.toFixed(1));
check("IMC step ≈852", near(pi.evaluateTuning(pi.imcInitialTuning(5).kc, 26.6).scoreStep, 852, 2));
check("test labels disclose second move",
  pi.PI_TESTS[0].label.includes("down to 60%") &&
  pi.PI_TESTS[1].label.includes("×1.25"),
  pi.PI_TESTS.map(t=>t.label).join(" | "));
check("rematch same two-move shape, autotune ≈926",
  pi.PI_REMATCH.spSchedule.length === 3 &&
  pi.PI_REMATCH.distSchedule.length === 4 &&
  near(pi.simulatePiTest(pi.PI_REMATCH, pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI).score, 926, 1),
  pi.simulatePiTest(pi.PI_REMATCH, pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI).score.toFixed(1));
check("determinism", pi.evaluateTuning(2.5, 30).combined ===
  pi.evaluateTuning(2.5, 30).combined);
check("overflow scores 0", (() => {
  const r = pi.simulatePiTest({ sp0: 50, sp1: 100, stepAt: 0, distAt: null,
    dist: 1, duration: 90 }, 5, 10);
  return r.overflowAt !== null && r.score === 0; })());
for (const [k, t] of [[-0.1, 17], [30.1, 17], [3, 0.9], [3, 181], [NaN, 17], [3, Infinity]])
  check(`reject tuning ${k}/${t}`, pi.evaluateTuning(k, t) === null);
check("boundary tuning accepted", pi.evaluateTuning(0, 3) !== null &&
  pi.evaluateTuning(30, 180) !== null);
// Autotune honesty: near the combined optimum on a coarse grid,
// extreme tuning visibly worse (oscillation punished by physics).
{
  let best = 0;
  for (let kc = 0; kc <= 30; kc += 1)
    for (let ti = 3; ti <= 180; ti *= 1.35)
      best = Math.max(best, pi.evaluateTuning(kc, ti).combined);
  check("autotune within 40 pts of coarse-grid optimum (sat-constrained pick)",
    auto.combined >= best - 40, `auto ${auto.combined.toFixed(0)} best ${best.toFixed(0)}`);
  const extreme = pi.evaluateTuning(30, 3);
  check("extreme Kc30/tauI3 scores worse than autotune",
    extreme.combined < auto.combined - 40,
    `extreme ${extreme.combined.toFixed(0)} auto ${auto.combined.toFixed(0)}`);
  const tail = pi.simulatePiTest(pi.PI_TESTS[0], 30, 3).rows
    .filter((r) => r.t >= 60).map((r) => r.h);
  check("extreme tuning oscillates in tail (PV range > 6)",
    Math.max(...tail) - Math.min(...tail) > 6,
    `${Math.min(...tail).toFixed(1)}..${Math.max(...tail).toFixed(1)}`);
}

// Ranking ignores forged client scores; resubmission = latest row wins
// (caller passes latest report per uid).
const { ranked, excluded } = pi.rankSubmissions([
  { uid: "a", name: "Ana", code: "AAA111", kc: 1.15, tauI: 55,
    submitted: true, bestScore: 9999 },
  { uid: "b", name: "Ben", code: "BBB222", kc: 2.5, tauI: 30,
    submitted: true, bestScore: 1 },
  { uid: "c", name: "Cat", code: "CCC333", kc: 31, tauI: 30, submitted: true },
  { uid: "d", name: "Dan", code: "DDD444", kc: 3, tauI: 20, submitted: false },
]);
check("forged bestScore does not win", ranked[0].uid === "b");
check("ranked score is re-simulated", near(ranked[0].combined,
  pi.evaluateTuning(2.5, 30).combined, 1e-9));
check("out-of-range + unsubmitted excluded", excluded.length === 2);

// Snapshot shape vs results rules (scalar fields, heat 0, no partial)
const snap = pi.buildPiSnapshot({ roundId: "r-test", endedAt: 123,
  rows: [{ uid: "b", name: "Ben", code: "BBB222", kc: 2.5, tauI: 30,
           submitted: true, bestScore: 1 }] });
check("snapshot activity/heat/no-partial", snap.payload.activity === "pi-tuning" &&
  snap.payload.heat === 0 && !("partial" in snap.payload));
check("snapshot winner award", snap.payload.awards.winner.uid === "b" &&
  near(snap.payload.awards.winner.value, ranked[0].combined, 1e-9));
check("snapshot rank/score/place/status mirrors",
  snap.payload.students.b.rank === snap.payload.students.b.bestScore &&
  snap.payload.students.b.score === snap.payload.students.b.bestScore &&
  snap.payload.students.b.place === 1 &&
  snap.payload.students.b.status === "SUBMITTED");
check("snapshot student scalars only",
  Object.values(snap.payload.students.b).every((v) =>
    ["number", "boolean", "string"].includes(typeof v)));
const empty = pi.buildPiSnapshot({ roundId: "r0", endedAt: 1, rows: [] });
check("zero submissions: empty snapshot, no award",
  !empty.payload.awards && Object.keys(empty.payload.students).length === 0);

// Registry
const act = activityById("pi-tuning");
check("registry kcRange 0-30 (slider/core/rules seam)",
  act.experiment.kcRange[0] === 0 && act.experiment.kcRange[1] === 30 &&
  pi.KC_MAX === 30 && act.experiment.tauIRange[0] === 1 && pi.TAUI_MIN === 1 &&
  act.experiment.autotune.kc === pi.AUTOTUNE.kc);
check("registry pi-tuning defined, unlocked v3.3.0", act && act.available &&
  act.page === "pi-tuning.html" && act.heats.length === 0 &&
  act.experiment.tests.length === 2 && act.experiment.phases.length === 4);
// Audit B2: wall must not rank by client score or publish tuning pre-reveal
check("board sorts by submitted, hides tuning/scores",
  boardConfigFor("pi-tuning").sortBy === "submitted" &&
  !boardConfigFor("pi-tuning").fields.some((f) =>
    ["kc","tauI","bestScore","scoreStep","scoreDist"].includes(f)));
check("tank-level registry: 5 rounds (MT-007 two-tank)", activityById("tank-level").available &&
  activityById("tank-level").heats.length === 5);
check("110 wired, 210+300 unlocked v3.4.0, placeholder gone",
  activityById("disturbance-rejection").available &&
  activityById("disturbance-rejection").heats.length === 2 &&
  activityById("blending").available &&
  activityById("distillation").available &&
  activityById("distillation").page === "unit300.html" &&
  !ACTIVITIES.some((a) => a.id === "cascade-reactor"));

// Rules: new states/fields accepted, bounds present, old states intact
const rules = readFileSync(new URL("../firebase/database.rules.json",
  import.meta.url), "utf8");
const parsed = JSON.parse(rules);
const cfg = parsed.rules.rooms.$room.config;
for (const st of ["locked","armed","countdown","running","ended",
                  "experiment","submit","reveal","rematch"])
  check(`rules roundState ${st}`, cfg.roundState[".validate"].includes(`'${st}'`));
check("rules competitor bounds", cfg.competitorKc[".validate"].includes("<= 30") &&
  cfg.competitorTauI[".validate"].includes(">= 3"));
const data = parsed.rules.rooms.$room.students.$uid.data;
for (const f of ["kc","tauI","bestScore","scoreStep","scoreDist","submitted"])
  check(`rules data.${f} bounded`, !!data[f]?.[".validate"]);
check("rules status EXPERIMENT/SUBMITTED",
  data.status[".validate"].includes("'EXPERIMENT'") &&
  data.status[".validate"].includes("'SUBMITTED'"));
check("rules joining unchanged",
  cfg.joining[".validate"].includes("'admit-one'"));
check("rules results never-overwrite unchanged",
  parsed.rules.rooms.$room.results.$roundId[".write"]
    .includes("data.exists() === false"));


// --- Playtest overhaul Track C: P-only Ku, IMC starter, R3 sync ---
{
  const p2 = pi.simulatePOnlyTest(pi.PI_TESTS[0], 2);
  const p4 = pi.simulatePOnlyTest(pi.PI_TESTS[0], 4);
  // Offset: P-only settles below the 72% SP (no integral memory).
  check("P-only offset at Kc2 (>1% below SP72)",
    72 - p2.rows[519].h > 1, (72 - p2.rows[519].h).toFixed(2));
  check("P-only offset shrinks with Kc but persists at Kc4",
    72 - p4.rows[519].h > 0.4 && 72 - p4.rows[519].h < 72 - p2.rows[519].h,
    (72 - p4.rows[519].h).toFixed(2));
  check("P-only tauI=Infinity not submittable",
    pi.evaluateTuning(4, Infinity) === null &&
    pi.simulatePOnlyTest(pi.PI_TESTS[0], 31) === null);
  const ku = pi.findUltimateGain();
  check("Ku = 6.5 (first sustained P-only oscillation)",
    ku.ku === 6.5 && ku.tailAmp >= 2, `Ku ${ku.ku} amp ${ku.tailAmp.toFixed(2)}`);
  const below = pi.simulatePOnlyTest(
    { sp0: 50, sp1: 72, stepAt: 10, duration: 240,
      spSchedule: [[0, 50], [10, 72]], distSchedule: [[0, 1]] }, 5);
  const tail = below.rows.filter((r) => r.t >= 210).map((r) => r.h);
  check("below Ku oscillation decays (tail amp < 0.5)",
    Math.max(...tail) - Math.min(...tail) < 0.5);
  const imc = pi.imcInitialTuning(5);
  check("IMC starter Kc 0.54 / tauI 26.6 (lambda 5)",
    near(imc.kc, 0.54, 0.01) && near(imc.tauI, 26.6, 0.01),
    `${imc.kc.toFixed(2)}/${imc.tauI.toFixed(1)}`);
  const imcEv = pi.evaluateTuning(imc.kc, imc.tauI);
  check("IMC starter strong (combined >1500) but beatable (< autotune)",
    imcEv.combined > 1500 && imcEv.combined < auto.combined,
    imcEv.combined.toFixed(1));
  check("IMC formula constants Kp7.75 tau27.8 theta1.65",
    pi.PLANT_MODEL.kp === 7.75 && pi.PLANT_MODEL.tau === 27.8 &&
    pi.PLANT_MODEL.theta === 1.65 &&
    near(imc.kc, 27.8 / (7.75 * (5 + 1.65)), 1e-9));
  const html = readFileSync(new URL("../pi-tuning.html", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/app.js", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/early.js", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/test.js", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/pi-tuning.css", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/work.css", import.meta.url), "utf8");
  check("U100 auto rounds 4/5: 60s lagged, identical schedules (MT-007)",
    HEATS[4].duration === 60 && HEATS[5].duration === 60 &&
    HEATS[4].valve === "lagged" && HEATS[5].valve === "lagged" &&
    JSON.stringify(HEATS[4].steps) === JSON.stringify([[0,30],[4,55],[34,42]]) &&
    JSON.stringify(HEATS[5].steps) === JSON.stringify(HEATS[4].steps));
  check("Reveal Manual pinned to its 45s schedule (pi-tuning-core)",
    JSON.stringify(pi.U200_REVEAL_MANUAL.steps) ===
      JSON.stringify([[0,40],[4,68],[16,48],[28,75],[37,55]]) &&
    pi.U200_REVEAL_MANUAL.h0 === 40 &&
    pi.U200_REVEAL_MANUAL.duration === 45 &&
    html.includes("Unit 100 Round 4") &&
    html.includes("40% \u2192 68% at 4 s \u2192 48% at 16 s \u2192 75% at 28 s \u2192 55% at 37 s") &&
    !html.includes("[5,78]") && !html.includes("Round 3 schedule"));
  check("scaffold stages wired (P-only / Manual PI / IMC gated)",
    html.includes('id="expModeP"') && html.includes('id="expModePi"') &&
    html.includes('id="expImc" type="button" disabled') &&
    html.includes("EXP.manualRun") && html.includes("simulatePOnlyTest"));
  check("Stage 4 Comparison + MPC gating wired (MT-007 rename)",
    html.includes("n===12&&!MPCADV.started") &&
    html.includes("Comparison + MPC") &&
    html.includes("ACT 1") && html.includes("ACT 2"));
  check("Math panel present with ODE/PI/IMC/MPC (MT-003: ODE on shared 30/5.86 plant)",
    html.includes('id="mathPanel"') && html.includes("dh/dt = 30.0") &&
    html.includes("0.01·|Δdemand|"));
}

// --- 7-step Track C: U200 stages, room lock, Showdown Acts ---
{
  check("U200_STAGES shape (4 stages, modes, horizons)",
    pi.U200_STAGES.length === 4 &&
    pi.U200_STAGES.map(x => x.stage).join(",") === "1,2,3,4" &&
    pi.U200_STAGES.map(x => x.mode).join(",") === "p,pi,imc,showdown" &&
    pi.U200_STAGES[0].simHorizonS === 90 &&
    pi.U200_STAGES[0].softWindowS === 90 &&
    pi.U200_STAGES[0].submittable === false &&
    pi.U200_STAGES[3].submittable === false);
  const room = (heat, extra = {}) => ({ activeActivity: "pi-tuning",
    heat, roundState: "experiment", ...extra });
  for (const st of [1, 2, 3, 4]) {
    const g = pi.u200StageGate(room(st));
    check(`room stage ${st} locked, no local select/unleash`,
      g.locked && g.stage === st && !g.canSelectStage &&
      !g.canUnleashLocally);
  }
  check("room stage 1 cannot reach IMC/MPC (act 0, no mpc)",
    pi.u200StageGate(room(1)).act === 0 &&
    !pi.u200StageGate(room(1, { finalBoss: true })).mpcVisible);
  check("solo fallback (no/invalid heat): local stage + unleash",
    pi.u200StageGate(null, { stage: 4 }).solo &&
    pi.u200StageGate(room(0), { stage: 2 }).stage === 2 &&
    pi.u200StageGate({ activeActivity: "tank-level", heat: 3 },
      { stage: 4 }).canUnleashLocally);
  const act1 = pi.resolveShowdown(room(4, { competitorName: "Ana",
    competitorKc: 2.5, competitorTauI: 30, finalBoss: false }));
  check("Act 1: room #1 Ana vs autotuned PI only, MPC excluded",
    act1.act === 1 && act1.topStudent.name === "Ana" &&
    act1.topStudent.kc === 2.5 && act1.topStudent.tauI === 30 &&
    act1.topStudent.source === "room" &&
    act1.racers.join(",") === "top-student,autotuned-pi" &&
    !act1.mpcVisible);
  const act2 = pi.resolveShowdown(room(4, { competitorName: "Ana",
    competitorKc: 2.5, competitorTauI: 30, finalBoss: true }));
  check("Act 2: instructor finalBoss adds MPC (3-way)",
    act2.act === 2 && act2.mpcVisible &&
    act2.racers.join(",") === "top-student,autotuned-pi,mpc");
  check("finalBoss strict boolean (truthy string does not unleash)",
    pi.resolveShowdown(room(4, { finalBoss: "true" })).act === 1);
  const soloShow = pi.resolveShowdown(null, { stage: 4 },
    { kc: 0.54, tauI: 26.6 });
  check("solo Act 1 falls back to local best run",
    soloShow.act === 1 && soloShow.topStudent.name === "Your best run" &&
    soloShow.topStudent.source === "local");
  check("out-of-range competitor tuning rejected to fallback",
    pi.resolveShowdown(room(4, { competitorName: "Eve",
      competitorKc: 99, competitorTauI: 30 }), {},
      { name: "Local", kc: 2, tauI: 20 }).topStudent.name === "Local");
  const html = readFileSync(new URL("../pi-tuning.html", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/app.js", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/early.js", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/test.js", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/pi-tuning.css", import.meta.url), "utf8") + readFileSync(new URL("../pi-tuning/work.css", import.meta.url), "utf8");
  check("page wires gate/competitorName/mpcFinal/stage buttons",
    html.includes("u200StageGate") && html.includes("competitorName") &&
    html.includes("gate.mpcFinal") && html.includes('id="expStage4"') &&
    html.includes("U200.locked&&U200.stage!==pair[1]") &&
    html.includes("instructor-only in a room"));
  check("slim 272px collapsible panel + Equations so far + stage focus",
    html.includes("width:min(272px,92vw)") &&
    html.includes("Equations so far") &&
    html.includes('id="mathStage"') && html.includes("MATH_STAGE") &&
    html.includes("+0.03") && html.includes("h &gt; 96") &&
    html.includes("0.01·|Δdemand|"));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
