// Unit 300 registry tests (distillation entry in activities.js).
// Run: node build/tests/unit300.test.mjs
// Field names pinned here are the UNIT300-SPEC.md §7 frozen field
// dictionary plus the derived award fields defined in the registry
// (bothEnds, bestRecovery, matrixError); the unit300 reporter and
// roster snapshot/awards must match them exactly.
import { ACTIVITIES, activityById, activityByUnit, boardConfigFor }
  from "../activities.js";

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

// Heats: 3 scored rounds (130 s, identical targets) + unscored
// step-test stage between Rounds 2 and 3 as heat 2.5.
ok("heats order 1,2,2.5(steptest),3",
  dist.heats.map((h) => h.heat).join() === "1,2,2.5,3",
  dist.heats.map((h) => `${h.heat}:${h.mode}`).join(" | "));
const scored = dist.heats.filter((h) => h.scored);
ok("3 scored heats, 130 s, identical targets",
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
ok("stepTest model: reflux then steam, +20, record 45 s, timeout 90 s",
  dist.stepTest && dist.stepTest.afterHeat === 2 &&
  dist.stepTest.beforeHeat === 3 && dist.stepTest.scored === false &&
  dist.stepTest.stepPoints === 20 &&
  dist.stepTest.tests.map((t) => `${t.valve}:${t.from}->${t.to}`).join() ===
    "reflux:35->55,steam:38->58" &&
  dist.stepTest.tests.every((t) => t.recordFromS === 45 &&
    t.timeoutS === 90) &&
  dist.stepTest.matrixOrder.join() ===
    "refluxTop,steamTop,refluxBot,steamBot" &&
  JSON.stringify(dist.stepTest.fallbackMatrix) ===
    JSON.stringify([-0.15, 0.05, -0.05, 0.15]));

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

console.log(fails ? fails + " FAILURES" : `ALL PASS (${n})`);
process.exit(fails ? 1 : 0);
