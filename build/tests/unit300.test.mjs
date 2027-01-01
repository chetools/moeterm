// Unit 300 registry tests (distillation entry in activities.js).
// Run: node build/tests/unit300.test.mjs
// Field names pinned here are the UNIT300-SPEC.md §7 frozen field
// dictionary plus the derived award fields defined in the registry
// (bothEnds, bestRecovery, matrixError); the unit300 reporter and
// roster snapshot/awards must match them exactly.
import { ACTIVITIES, activityById, activityByUnit, boardConfigFor }
  from "../activities.js";
import { createState, stepGame, scores, makeStepTest, stepStepTest,
  recordStepTest, checkColumn } from "../unit300-core.js";

let fails = 0, n = 0;
const ok = (name, c, d = "") => {
  n++; console.log((c ? "PASS" : "FAIL") + " " + name + " " + d);
  if (!c) fails++;
};

ok("registry has 5 activities", ACTIVITIES.length === 5,
  ACTIVITIES.map((a) => a.id).join(","));
ok("no cascade-reactor placeholder", !activityById("cascade-reactor"));

const blend = activityById("blending");
ok("blending (Unit 210) available", blend && blend.available &&
  blend.page === "unit210.html" && blend.heats.length === 3);

const dist = activityById("distillation");
ok("distillation is Unit 300, available, unit300.html",
  dist && dist.unit === 300 && dist.available &&
  dist.page === "unit300.html" && activityByUnit(300) === dist);
ok("distillation title/subtitle from placeholder",
  dist.title === "Distillation Column — Interacting Loops" &&
  dist.subtitle === "TIC-301 top · TIC-302 bottom · interacting loops");

// Heats: 3 scored rounds (130 plant-s = ~43 wall-s at TIME_SCALE 3,
// MT-003; identical targets) + unscored step-test stage between
// Rounds 2 and 3 as heat 2.5. Durations/gates pinned below are
// plant-seconds; wall-clock ratchets live in mt003-tracka.test.mjs.
ok("heats order 1,2,2.5(steptest),3",
  dist.heats.map((h) => h.heat).join() === "1,2,2.5,3",
  dist.heats.map((h) => `${h.heat}:${h.mode}`).join(" | "));
const scored = dist.heats.filter((h) => h.scored);
ok("3 scored heats, 130 plant-s, identical targets",
  scored.length === 3 && scored.every((h) => h.duration === 130 &&
    h.startTop === 76 && h.startBot === 104 &&
    h.purityTop === 74 && h.purityBot === 106 &&
    h.topTarget === 75 && h.botTarget === 105 &&
    h.peakStepT === 10 && h.finalStepT === 98));
ok("heat modes MANUAL / AUTO PAIRED / AUTO DECOUPLED",
  scored.map((h) => h.mode).join("|") ===
    "MANUAL|AUTO PAIRED|AUTO DECOUPLED");
const stage = dist.heats[2];
ok("step-test stage unscored, 6 min timeout",
  stage.stage === "steptest" && stage.scored === false &&
  stage.duration === 360);
ok("stepTest model: reflux then steam, +20, record 75 plant-s (25 wall), timeout 90 plant-s (30 wall)",
  dist.stepTest && dist.stepTest.afterHeat === 2 &&
  dist.stepTest.beforeHeat === 3 && dist.stepTest.scored === false &&
  dist.stepTest.stepPoints === 20 &&
  dist.stepTest.tests.map((t) => `${t.valve}:${t.from}->${t.to}`).join() ===
    "reflux:35->55,steam:38->58" &&
  dist.stepTest.tests.every((t) => t.recordFromS === 75 &&
    t.timeoutS === 90) &&
  dist.stepTest.matrixOrder.join() ===
    "refluxTop,steamTop,refluxBot,steamBot" &&
  JSON.stringify(dist.stepTest.fallbackMatrix) ===
    JSON.stringify([-0.22, 0.05, -0.05, 0.22]));

// Board: Unit 210 pattern (sortBy rank desc, spark keys, string
// precisions), spec §7 field names.
const b = boardConfigFor("distillation");
ok("board sortBy rank desc, dual plot, pvTop/pvBot sparks",
  b.sortBy === "rank" && b.sortDir === "desc" && b.plot === "dual" &&
  b.sparkKey === "pvTop" && b.sparkKey2 === "pvBot");
ok("board fields spec names",
  b.fields.join() ===
    "status,tripCause,pvTop,pvBot,loadPct,survivedS,total",
  b.fields.join());
ok("labels cover board fields + award metrics",
  [...b.fields, ...dist.awardMetrics]
    .every((f) => typeof b.labels[f] === "string"));
ok("precisions are strings (contract §7)",
  Object.values(b.precisions).every((v) => typeof v === "string"));
ok("units for temps/load/valves",
  b.units.pvTop === "°C" && b.units.pvBot === "°C" &&
  b.units.loadPct === "% flood" && b.units.stemR === "%" &&
  b.units.stemS === "%" && b.units.travelPct === "%");
b.fields.push("MUTATED");
ok("boardConfigFor deep copy",
  !boardConfigFor("distillation").fields.includes("MUTATED"));

// Awards (spec §6) incl. Closest Matrix.
ok("awardMetrics incl Closest Matrix (matrixError)",
  dist.awardMetrics.join() ===
    "bothEnds,travelPct,settleS,bestRecovery,matrixError,total",
  dist.awardMetrics.join());
ok("Closest Matrix label present",
  /Closest Matrix/.test(b.labels.matrixError));


// --- 2027-01-01 scoring-flag regressions (HANDOFF flags a/b/c) ---
// (a) Entry tolerance 0.01 (was 0.03): a shared true matrix must fail
// an early 50 s record, while honest 2dp arithmetic passes.
ok("entryTolerance pinned 0.01", dist.stepTest.entryTolerance === 0.01);
function recordedColumn(valve, recordT) {
  const st = makeStepTest(valve); st.started = true;
  let guard = 0;
  while (st.t < recordT && guard++ < 5000) stepStepTest(st, 0.05);
  recordStepTest(st);
  return st;
}
{
  const stR = recordedColumn(0, 50), stS = recordedColumn(1, 50);
  ok("shared true reflux column fails 50 s record",
    !checkColumn(stR, [-0.20, -0.15]).ok);
  ok("shared true steam column fails 50 s record",
    !checkColumn(stS, [0.18, 0.22]).ok);
  for (const st of [stR, stS]) {
    const honest = [0, 1].map((i) =>
      Math.round(((st.final[i] - st.base[i]) / 20) * 100) / 100);
    ok("honest 2dp gains pass checkColumn", checkColumn(st, honest).ok,
      honest.join(","));
  }
}
// (b) Partial matrix never scores below skipping to fallback.
// Fallback diagonals 0.22 (was 0.15): fallback 712, partials >= 731
// over record times and +-0.01 entered perturbations, measured ~885.
function runHeat3(matrix) {
  const g = createState(3, [0, 0, 0], { matrix });
  let guard = 0;
  while (!g.done && guard++ < 10000) stepGame(g, 0.05);
  return scores(g).total;
}
const FALLBACK_M = [[-0.22, 0.05], [-0.05, 0.22]];
const fallbackScore = runHeat3(FALLBACK_M);
ok("fallback score below measured, near paired",
  fallbackScore > 680 && fallbackScore < 760, fallbackScore.toFixed(0));
for (const recordT of [45, 60, 89]) {
  const cols = [0, 1].map((v) => {
    const st = recordedColumn(v, recordT);
    return [(st.final[0] - st.base[0]) / 20,
            (st.final[1] - st.base[1]) / 20];
  });
  const partialR = runHeat3([[cols[0][0], 0.05], [cols[0][1], 0.22]]);
  const partialS = runHeat3([[-0.22, cols[1][0]], [-0.05, cols[1][1]]]);
  ok("partial reflux-only >= fallback @" + recordT + "s",
    partialR >= fallbackScore,
    partialR.toFixed(0) + " vs " + fallbackScore.toFixed(0));
  ok("partial steam-only >= fallback @" + recordT + "s",
    partialS >= fallbackScore,
    partialS.toFixed(0) + " vs " + fallbackScore.toFixed(0));
  const measured = runHeat3([[cols[0][0], cols[1][0]],
                             [cols[0][1], cols[1][1]]]);
  ok("measured beats fallback @" + recordT + "s",
    measured > fallbackScore + 100, measured.toFixed(0));
}
// (c) Decoupler beats compromise-park, incl. the scripted three-move
// park (65/63 -> 35/38 @68 s -> 58.5/58.6 @98 s, 857 nominal).
{
  const decoupler = runHeat3([[-0.20, 0.18], [-0.15, 0.22]]);
  const g = createState(1, [0, 0, 0], {});
  let guard = 0;
  while (!g.done && guard++ < 10000) {
    g.manDem = g.t < 68 ? [65, 63] : g.t < 98 ? [35, 38] : [58.5, 58.6];
    stepGame(g, 0.05);
  }
  const park = scores(g).total;
  ok("decoupler strictly beats scripted compromise-park",
    decoupler > park, decoupler.toFixed(0) + " vs " + park.toFixed(0));
}

console.log(fails ? fails + " FAILURES" : `ALL PASS (${n})`);
process.exit(fails ? 1 : 0);
