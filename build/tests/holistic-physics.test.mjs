// Holistic UX/physics audit pins (muse_moeterm_holistic_ux_physics_20261230_r1).
// (a) well-tuned OP headroom: saturation <5% + PV tracks every
//     labeled SP step; (b) high Kc: >=3 oscillation cycles or
//     genuine instability; (c) benchmarks match current plant.
import * as tk from "../tank-core.js";
import * as pi from "../pi-tuning-core.js";
import * as u110 from "../unit110-core.js";
import { activityById } from "../activities.js";
import { readFileSync } from "node:fs";

let pass = 0, fail = 0;
const check = (name, cond, ev = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${ev ? "  [" + ev + "]" : ""}`);
  cond ? pass++ : fail++;
};
const satPct = (rows, from) => pi.oscillationStats(rows, from).satPct;
const segEndErr = (rows, t, sp) =>
  Math.abs(rows[Math.round(t / 0.1)].h - sp);

// --- U200 well-tuned headroom + tracking (both tests) ---
for (const [label, kc, ti] of [["autotune", pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI],
    ["IMC", pi.imcInitialTuning(5).kc, pi.imcInitialTuning(5).tauI],
    ["manual-good 1.9/9", 1.9, 9]]) {
  const e = pi.evaluateTuning(kc, ti);
  check(`U200 ${label}: sat<5% both tests`,
    satPct(e.step.rows, 10) < 5 && satPct(e.dist.rows, 14) < 5,
    `step=${satPct(e.step.rows, 10).toFixed(1)}% dist=${satPct(e.dist.rows, 14).toFixed(1)}%`);
  check(`U200 ${label}: tracks 72% then 60% steps`,
    segEndErr(e.step.rows, 51, 72) < 3 && segEndErr(e.step.rows, 89, 60) < 2,
    `err51=${segEndErr(e.step.rows, 51, 72).toFixed(1)} err89=${segEndErr(e.step.rows, 89, 60).toFixed(1)}`);
}
{
  const m1 = pi.simulateMpcTest(pi.PI_TESTS[0]);
  const m2 = pi.simulateMpcTest(pi.PI_TESTS[1]);
  check("U200 MPC: sat<5% both tests, tracks steps, beats autotune",
    satPct(m1.rows, 10) < 5 && satPct(m2.rows, 14) < 5 &&
    segEndErr(m1.rows, 89, 60) < 2 &&
    m1.score + m2.score > pi.evaluateTuning(pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI).combined,
    `sat=${satPct(m1.rows, 10).toFixed(1)}/${satPct(m2.rows, 14).toFixed(1)}% comb=${(m1.score + m2.score).toFixed(0)}`);
}
// Labeled steps actually occur inside every stage horizon.
check("U200 every stage horizon covers all labeled steps (90 s)",
  pi.U200_STAGES.every((s) => s.simHorizonS >= 90) &&
  pi.PI_TESTS[0].spSchedule.at(-1)[0] < 90 &&
  pi.PI_TESTS[1].distSchedule.at(-1)[0] < 90 &&
  pi.PI_REMATCH.distSchedule.at(-1)[0] < 90);
// --- U200 regimes: sluggish -> crisp -> ringing -> blow-up ---
{
  const lo = pi.simulatePOnlyTest(pi.PI_TESTS[0], 0.5);
  const mid = pi.simulatePOnlyTest(pi.PI_TESTS[0], 2);
  const kuR = pi.simulatePOnlyTest(pi.PI_TESTS[0], 12);
  const max = pi.simulatePOnlyTest(pi.PI_TESTS[0], pi.KC_MAX);
  const oKu = pi.oscillationStats(kuR.rows, 10);
  const oMax = pi.oscillationStats(max.rows, 10);
  check("U200 P regimes: sluggish<crisp score, Ku/max >=3 cycles",
    lo.score < mid.score - 100 && oKu.cycles >= 3 && oMax.cycles >= 3 &&
    oKu.tailAmp >= 4 && max.score < mid.score - 150,
    `lo=${lo.score.toFixed(0)} mid=${mid.score.toFixed(0)} kuCycles=${oKu.cycles} maxCycles=${oMax.cycles} max=${max.score.toFixed(0)}`);
  const blow = pi.evaluateTuning(pi.KC_MAX, 1);
  check("U200 PI blow-up punished vs autotune",
    blow.combined < pi.evaluateTuning(pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI).combined - 300,
    `blow=${blow.combined.toFixed(0)}`);
}
// --- U100 R2/R3 headroom, offset lesson, ringing ---
{
  const r2 = tk.simulateAutoRun({ heat: 2, kc: 0.8 });
  const r3 = tk.simulateAutoRun({ heat: 3, kc: 0.8, tauI: 8 });
  check("U100 R2 Kc0.8: sat<5%, PV reaches near 55% hold, offset stays",
    r2.satPct < 5 && r2.peak > 48 && r2.offset > 0.5,
    `sat=${r2.satPct.toFixed(1)}% peak=${r2.peak.toFixed(1)} offset=${r2.offset.toFixed(1)}`);
  check("U100 R3 Kc0.8/tauI8: sat<5%, offset erased, beats R2",
    r3.satPct < 5 && Math.abs(r3.offset) < 0.05 && r3.score > r2.score,
    `sat=${r3.satPct.toFixed(1)}% score=${r3.score.toFixed(0)} vs R2 ${r2.score.toFixed(0)}`);
  const ring = tk.simulateAutoRun({ heat: 2, kc: 12 });
  const badTi = tk.simulateAutoRun({ heat: 3, kc: 2, tauI: 1 });
  check("U100 high Kc / bad tauI: >=2-3 cycles, score punished",
    ring.cycles >= 3 && badTi.cycles >= 2 && badTi.score < r3.score - 200,
    `ringCycles=${ring.cycles} badTiCycles=${badTi.cycles} badTiScore=${badTi.score.toFixed(0)}`);
  // Optimum interior: best score not at either Kc rail.
  let bestKc = 0, bestScore = -1;
  for (let kc = 0.2; kc <= 30; kc *= 1.25) {
    const s = tk.simulateAutoRun({ heat: 2, kc }).score;
    if (s > bestScore) { bestScore = s; bestKc = kc; }
  }
  check("U100 R2 score optimum interior (not at Kc rail)",
    bestKc > 1 && bestKc < 12, `bestKc=${bestKc.toFixed(1)} score=${bestScore.toFixed(0)}`);
}
// --- U100 manual + U110 audited headroom ---
for (const heat of [1, 4]) {
  const s = tk.createState(heat);
  for (let t = 0; t < tk.HEATS[heat].duration; t += 0.1) {
    if (Math.round(t * 10) % 5 === 0) {
      const sp = tk.spAt(heat, t);
      tk.setValve(s, Math.max(0, Math.min(100,
        tk.uSteady(sp) + 2 * (sp - s.h))));
    }
    tk.advance(s, 0.1);
  }
  check(`U100 R${heat} manual FF+P policy finishes, no overflow`,
    s.finished && s.overflowT === null && tk.score(s) > 550,
    `score=${tk.score(s).toFixed(0)} peak=${s.peak.toFixed(1)}`);
}
for (const n of [1, 2]) {
  const idle = u110.createState(n); u110.advance(idle, 45);
  const s = u110.createState(n);
  for (let t = 0; t < 45; t += 0.5) {
    const k = u110.kAt(s.events, t);
    u110.setValve(s, Math.max(0, Math.min(100,
      u110.HOLD_U * k + 2.5 * (60 - s.h))));
    u110.advance(s, 0.5);
  }
  check(`U110 R${n}: holding valves at parity plant, FF beats do-nothing`,
    Math.abs(u110.holdingU(0.68) - 10.29) < 0.05 &&
    Math.abs(u110.holdingU(1.32) - 19.97) < 0.05 && // MT-003 parity: HOLD_U 45.4->15.13
    u110.score(s) > u110.score(idle) + 300 && s.peak < 70,
    `ff=${u110.score(s).toFixed(0)} idle=${u110.score(idle).toFixed(0)} peak=${s.peak.toFixed(1)}`);
}
// --- Benchmarks / registry / coaching truthfulness seams ---
{
  const act = activityById("pi-tuning");
  check("registry benchmarks = core (autotune, labels, ranges)",
    act.experiment.autotune.kc === pi.AUTOTUNE.kc &&
    act.experiment.kcRange[1] === pi.KC_MAX &&
    act.experiment.tests[0].label.includes("72%") &&
    act.experiment.tests[0].duration === pi.PI_TESTS[0].duration);
  const html = readFileSync(new URL("../pi-tuning.html", import.meta.url), "utf8");
  check("P-only saturation copy truthful (no anti-windup claim)",
    html.includes("OP SATURATED — P-ONLY: NO INTEGRAL TO WIND UP") &&
    html.includes("pOnly?'OP SATURATED"));
  check("ringing banner keyed on observed oscillation",
    html.includes("oscillationStats(SIM.rows") &&
    html.includes("osc.cycles>=2&&osc.tailAmp>=2") &&
    !html.includes("Number(kcEl.value)>=20"));
  const tank = readFileSync(new URL("../tank.html", import.meta.url), "utf8");
  check("tank auto coaching keyed on observed cycles/saturation",
    tank.includes("r.cycles >= 2 && r.tailAmp >= 2") &&
    tank.includes("simulateAutoRun"));
}
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
