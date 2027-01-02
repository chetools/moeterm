// MT-003 Track A ratchets: U210/U300 wall-clock compression to
// <=45 s (FORK-1 [1B]), U300 step-test gate in plant time, U210
// ambient heat loss (P2-3), run-end why+what feedback presence.
// Run: node --test build/tests/mt003-tracka.test.mjs
// Numbers: U210 110 plant-s / 2.5 = 44.0 wall-s (was 110 wall-s);
// U300 130 plant-s / 3 = 43.3 wall-s (was 130); step test record
// unlock 75 plant-s = 25 wall-s, auto-record 90 plant-s = 30 wall-s
// (was 75/90 wall-s). Dynamics/scoring stay in plant time, so
// plant-time trajectories and gate gains are unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as U210 from "../unit210-core.js";
import * as U300 from "../unit300-core.js";

const html210 = readFileSync(new URL("../unit210.html", import.meta.url), "utf8") + readFileSync(new URL("../unit210/app.js", import.meta.url), "utf8") + readFileSync(new URL("../unit210/early.js", import.meta.url), "utf8") + readFileSync(new URL("../unit210/unit210.css", import.meta.url), "utf8"); // MT-017 split
const html300 = readFileSync(new URL("../unit300.html", import.meta.url), "utf8") + readFileSync(new URL("../unit300/app.js", import.meta.url), "utf8") + readFileSync(new URL("../unit300/unit300.css", import.meta.url), "utf8");
const core300 = readFileSync(new URL("../unit300-core.js", import.meta.url), "utf8");

test("U210 wall duration <= 45 s from exported constants", () => {
  assert.equal(U210.DUR, 110); // plant-seconds, unchanged
  assert.equal(U210.TIME_SCALE, 2.5);
  assert.equal(U210.WALL_DUR, 44);
  assert.ok(U210.WALL_DUR <= 45);
  assert.equal(U210.wallToSim(44), 110);
  assert.equal(U210.simToWall(110), 44);
  // First target step at 6 plant-s = 2.4 wall-s (<=15 s to control).
  assert.ok(U210.simToWall(6) <= 15);
});

test("U300 wall duration <= 45 s from exported constants", () => {
  assert.equal(U300.CORE_DUR, 130); // plant-seconds, unchanged
  assert.equal(U300.CORE_TIME_SCALE, 3);
  assert.ok(Math.abs(U300.CORE_WALL_DUR - 130 / 3) < 1e-9);
  assert.ok(U300.CORE_WALL_DUR <= 45);
  assert.equal(U300.wallToSim(U300.CORE_WALL_DUR), 130);
  // Valves unlock at first step 10 plant-s = 3.3 wall-s.
  assert.ok(U300.simToWall(10) <= 15);
});

test("pages advance plant clock from wall clock (not 1:1)", () => {
  // U210: tick + late entry convert wall -> plant.
  assert.match(html210, /advanceGameTo\(clamp\(simElapsedNow\(\), game\.t, DUR\)\)/);
  assert.match(html210, /applyLateEntry\(game, Math\.min\(wallToSim\(elapsed\), DUR\)\)/);
  assert.match(html210, /0:44 LEFT/);
  // U300: scored tick, late entry, and step-test stamp/target.
  assert.match(html300, /advanceTo\(clamp\(simElapsedNow\(\),game\.t,DUR\)\)/);
  assert.match(html300, /applyLateEntry\(game,Math\.min\(elapsed\*TIME_SCALE,DUR\)\)/);
  assert.match(html300, /var target=\(now-stepStamp\)\/1000\*TIME_SCALE/);
  assert.match(html300, /stepStamp=performance\.now\(\)-ss\.st\.t\*1000\/TIME_SCALE/);
  assert.match(html300, /0:43 LEFT/);
  // Hold-to-repeat preserves % per plant-second in both pages.
  assert.match(html210, /90 \/ TIME_SCALE/);
  assert.match(html300, /90\/TIME_SCALE/);
});

test("U300 step-test record gate scaled consistently, gains pass 0.01", () => {
  assert.equal(U300.CORE_STEP_RECORD_T, 75); // plant-s
  assert.equal(U300.CORE_STEP_AUTO_T, 90); // plant-s
  assert.equal(U300.CORE_STEP_RECORD_WALL, 25); // wall-s
  assert.equal(U300.CORE_STEP_AUTO_WALL, 30); // wall-s
  assert.ok(U300.CORE_STEP_AUTO_WALL <= 45);
  assert.match(html300, /st\.t>=STEP_RECORD_T/);
  for (const valve of [0, 1]) {
    // At the record-unlock gate (75 plant-s = 25 wall-s) honest 2dp
    // gains from captured temps pass the 0.01 check.
    const st = U300.makeStepTest(valve); st.started = true;
    while (st.t < U300.CORE_STEP_RECORD_T - 1e-9) U300.stepStepTest(st, 0.05);
    assert.equal(st.recorded, false); // no auto-record before 90
    U300.recordStepTest(st);
    const honest = [0, 1].map((i) =>
      Math.round(((st.final[i] - st.base[i]) / 20) * 100) / 100);
    assert.ok(U300.checkColumn(st, honest).ok,
      `valve ${valve} honest gains ${honest} pass at gate`);
    // Auto-record fires at 90 plant-s if the student never records.
    const st2 = U300.makeStepTest(valve); st2.started = true;
    let guard = 0;
    while (!st2.recorded && guard++ < 5000) U300.stepStepTest(st2, 0.05);
    assert.ok(Math.abs(st2.recordT - 90) < 0.1,
      `valve ${valve} auto-record at ${st2.recordT} plant-s`);
  }
});

test("U210 ambient loss: temp decays toward ambient at zero feed", () => {
  assert.equal(U210.T_AMB, 25);
  assert.equal(U210.K_AMB, 0.0012);
  // Isolate: valves shut, level pinned at 50% (no drain), T0 = 60 C.
  // Analytic: 25 + 35*exp(-0.0012*110) = 55.68; discrete steps 55.65.
  const g = U210.createState(1);
  g.T = 60; g.uhT = 0; g.ucT = 0; g.uh = 0; g.uc = 0;
  g.xh = [0, 0, 0]; g.xc = [0, 0, 0];
  let prev = g.T;
  while (!g.done) {
    g.h = 50; U210.stepGame(g, U210.DT);
    assert.ok(g.T < prev, "strictly decaying, never frozen");
    prev = g.T;
  }
  assert.ok(g.T > 55.4 && g.T < 55.9, `60 C -> ${g.T.toFixed(2)} C in 110 plant-s`);
  // Below ambient it warms toward ambient (sign is honest).
  const g2 = U210.createState(1);
  g2.T = 10; g2.uhT = 0; g2.ucT = 0; g2.uh = 0; g2.uc = 0;
  g2.xh = [0, 0, 0]; g2.xc = [0, 0, 0];
  for (let i = 0; i < 200; i++) { g2.h = 50; U210.stepGame(g2, U210.DT); }
  assert.ok(g2.T > 10 && g2.T < 25, `10 C -> ${g2.T.toFixed(2)} C toward ambient`);
  // Normal operation: do-nothing equilibrium sits below 50 C
  // (ambient offset ~0.5 C the feed split must cover), not at 50.
  const g3 = U210.createState(1);
  while (!g3.done) U210.stepGame(g3, U210.DT);
  assert.ok(g3.T > 49 && g3.T < 49.8, `do-nothing ends ${g3.T.toFixed(2)} C`);
});

test("run-end why+what feedback present in both pages", () => {
  // U210 (MT-002): biggest-loss tip + per-trip next-time move.
  assert.match(html210, /Biggest loss:/);
  assert.match(html210, /Next run:/);
  assert.match(html210, /<b>Next time:<\/b>/);
  // U300 (MT-002): Why/What-next-time for every trip + finisher.
  assert.ok((html300.match(/<b>Why:<\/b>/g) || []).length >= 5);
  assert.ok((html300.match(/<b>What next time:<\/b>/g) || []).length >= 5);
});

test("U300 core block byte-identical in page and core module", () => {
  const block = (s) => s.slice(s.indexOf("/*CORE-BEGIN*/"),
    s.indexOf("/*CORE-END*/") + "/*CORE-END*/".length);
  assert.equal(block(html300), block(core300));
});
