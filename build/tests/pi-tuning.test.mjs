// Unit 200 experiment competition — contract §14 tests.
// Run: node build/tests/pi-tuning.test.mjs
import { readFileSync } from "node:fs";
import * as pi from "../pi-tuning-core.js";
import { ACTIVITIES, activityById, boardConfigFor } from "../activities.js";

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

// Re-simulation known values (A46 denser tests: step 50->86@10
// ->74@52; drain x0.62@14 ->1.0@48 ->x1.25@68)
const auto = pi.evaluateTuning(8, 8);
check("autotune step ≈643", near(auto.scoreStep, 643, 1), auto.scoreStep.toFixed(1));
check("autotune dist ≈1000", near(auto.scoreDist, 1000, 1), auto.scoreDist.toFixed(1));
check("autotune combined ≈1643", near(auto.combined, 1643, 1), auto.combined.toFixed(1));
check("typical 2.5/30 combined ≈1445",
  near(pi.evaluateTuning(2.5, 30).combined, 1445, 2),
  pi.evaluateTuning(2.5, 30).combined.toFixed(1));
check("IMC step ≈385", near(pi.evaluateTuning(1.15, 55).scoreStep, 385, 1));
check("test labels disclose second move",
  pi.PI_TESTS[0].label.includes("down to 74%") &&
  pi.PI_TESTS[1].label.includes("×1.25"),
  pi.PI_TESTS.map(t=>t.label).join(" | "));
check("rematch same two-move shape, autotune ≈768",
  pi.PI_REMATCH.spSchedule.length === 3 &&
  pi.PI_REMATCH.distSchedule.length === 4 &&
  near(pi.simulatePiTest(pi.PI_REMATCH, 8, 8).score, 768, 1),
  pi.simulatePiTest(pi.PI_REMATCH, 8, 8).score.toFixed(1));
check("determinism", pi.evaluateTuning(2.5, 30).combined ===
  pi.evaluateTuning(2.5, 30).combined);
check("overflow scores 0", (() => {
  const r = pi.simulatePiTest({ sp0: 50, sp1: 100, stepAt: 0, distAt: null,
    dist: 1, duration: 90 }, 5, 10);
  return r.overflowAt !== null && r.score === 0; })());
for (const [k, t] of [[-0.1, 17], [30.1, 17], [3, 2.9], [3, 181], [NaN, 17], [3, Infinity]])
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
  check("autotune within 30 pts of coarse-grid optimum",
    auto.combined >= best - 30, `auto ${auto.combined.toFixed(0)} best ${best.toFixed(0)}`);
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
  pi.KC_MAX === 30);
check("registry pi-tuning defined, unlocked v3.3.0", act && act.available &&
  act.page === "pi-tuning.html" && act.heats.length === 0 &&
  act.experiment.tests.length === 2 && act.experiment.phases.length === 4);
// Audit B2: wall must not rank by client score or publish tuning pre-reveal
check("board sorts by submitted, hides tuning/scores",
  boardConfigFor("pi-tuning").sortBy === "submitted" &&
  !boardConfigFor("pi-tuning").fields.some((f) =>
    ["kc","tauI","bestScore","scoreStep","scoreDist"].includes(f)));
check("tank-level registry unchanged", activityById("tank-level").available &&
  activityById("tank-level").heats.length === 3);
check("110 wired, 210+300 unlocked v3.4.0, placeholder gone",
  activityById("disturbance-rejection").available &&
  activityById("disturbance-rejection").heats.length === 3 &&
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

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
