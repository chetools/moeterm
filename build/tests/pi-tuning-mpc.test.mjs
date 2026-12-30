// Unit 200 fair S-curve MPC — fairness, parity, runtime, wiring.
// Run: node --test build/tests/pi-tuning-mpc.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pi from "../pi-tuning-core.js";

const [T1, T2] = pi.PI_TESTS;
const REM = pi.PI_REMATCH;
const auto = (t) => pi.simulatePiTest(t, pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI);
const rowAt = (r, t) => r.rows[Math.round(t / 0.1)];

test("shared plant: stepValve is S-lag + 10%/s slew, stepTank exact", () => {
  const v = pi.newValve(0);
  const stems = [];
  for (let i = 0; i < 30; i++) stems.push(pi.stepValve(v, 100, 0.1));
  // S-curve: stem increments grow at first (lag), never exceed slew.
  assert.ok(stems[1] - stems[0] > stems[0] - 0, "lag: slow start");
  for (let i = 1; i < stems.length; i++)
    assert.ok(stems[i] - stems[i - 1] <= 1 + 1e-9, "slew <= 10%/s");
  assert.ok(stems[29] > 20 && stems[29] < 100, "stem still catching up");
  // Tank: steady valve holds level exactly; drain multiplier bites.
  const h0 = 64;
  assert.ok(Math.abs(pi.stepTank(h0, pi.steadyValve(h0), 1, 0.1) - h0) < 1e-9);
  assert.ok(pi.stepTank(h0, pi.steadyValve(h0), 1.25, 0.1) < h0);
  assert.equal(pi.clampOp(140), 100);
  assert.equal(pi.clampOp(-5), 0);
});

test("autotune parity: benchmark = core AUTOTUNE on aligned plant", () => {
  const a = pi.evaluateTuning(pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI);
  assert.ok(Math.abs(a.scoreStep - 874.8) < 0.5, a.scoreStep);
  assert.ok(Math.abs(a.scoreDist - 961.8) < 0.5, a.scoreDist);
  assert.ok(Math.abs(auto(REM).score - 878.8) < 0.5);
});

test("MPC >= autotune on T1/T2/Rematch, zero overflow", () => {
  for (const [name, t] of [["T1", T1], ["T2", T2], ["Rematch", REM]]) {
    const m = pi.simulateMpcTest(t), a = auto(t);
    console.log(`${name}: MPC ${m.score.toFixed(2)} vs autotune ` +
      `${a.score.toFixed(2)} (peak ${m.peak.toFixed(1)})`);
    assert.ok(m.score >= a.score, `${name} MPC ${m.score} < auto ${a.score}`);
    assert.equal(m.overflowAt, null, `${name} overflow`);
    assert.ok(m.peak < 100, `${name} peak ${m.peak}`);
  }
});

test("MPC deterministic, demand clamped, stem slew-limited, lag real", () => {
  const m1 = pi.simulateMpcTest(T1), m2 = pi.simulateMpcTest(T1);
  assert.equal(m1.score, m2.score);
  let maxGap = 0;
  for (let i = 0; i < m1.rows.length; i++) {
    const r = m1.rows[i];
    assert.ok(r.demand >= 0 && r.demand <= 100, "demand clamp");
    if (i) assert.ok(Math.abs(r.op - m1.rows[i - 1].op) <= 1 + 1e-9,
      "stem slew <= 10%/s");
    maxGap = Math.max(maxGap, Math.abs(r.demand - r.op));
  }
  // No lag-free shortcut: demand and stem separate widely in transit.
  assert.ok(maxGap > 10, `demand/stem gap ${maxGap}`);
  // S-curve landing: settles on SP, overshoot inside the ±2 band.
  assert.ok(m1.peak <= 74.5, `peak ${m1.peak}`);
  assert.ok(Math.abs(rowAt(m1, 50).h - 72) < 0.5, "settled at 72");
  assert.ok(Math.abs(rowAt(m1, 88).h - 60) < 0.5, "settled at 60");
});

test("fairness: future SP moves cannot change earlier MPC demand", () => {
  const base = pi.simulateMpcTest(T1);
  const variant = pi.simulateMpcTest({ ...T1,
    spSchedule: [[0, 50], [10, 72], [52, 50]] });  // differs only t>=52
  for (const r of base.rows) {
    if (r.t >= 52) break;
    const v = variant.rows[Math.round(r.t / 0.1)];
    assert.equal(v.demand, r.demand, `demand at t=${r.t}`);
    assert.equal(v.h, r.h, `level at t=${r.t}`);
    assert.equal(v.op, r.op, `stem at t=${r.t}`);
  }
});

test("fairness: future drain moves cannot change earlier MPC demand", () => {
  const base = pi.simulateMpcTest(REM);
  const variant = pi.simulateMpcTest({ ...REM,
    distSchedule: [[0, 1], [30, 0.8], [62, 0.5], [76, 1.6]],
    spSchedule: [[0, 55], [10, 75], [52, 63]] });  // drain differs t>=62
  for (const r of base.rows) {
    if (r.t >= 62) break;
    const v = variant.rows[Math.round(r.t / 0.1)];
    assert.equal(v.demand, r.demand, `demand at t=${r.t}`);
    assert.equal(v.drainHat, r.drainHat, `drainHat at t=${r.t}`);
  }
});

test("drain observer converges from measurements only (T2)", () => {
  const m = pi.simulateMpcTest(T2);
  assert.ok(Math.abs(rowAt(m, 30).drainHat - 0.62) < 0.03,
    `drainHat@30 ${rowAt(m, 30).drainHat}`);
  assert.ok(Math.abs(rowAt(m, 60).drainHat - 1) < 0.03,
    `drainHat@60 ${rowAt(m, 60).drainHat}`);
  assert.ok(Math.abs(rowAt(m, 85).drainHat - 1.25) < 0.03,
    `drainHat@85 ${rowAt(m, 85).drainHat}`);
  // Disturbance rejected inside the band: near-perfect score.
  assert.ok(m.score > 999.5, `T2 MPC score ${m.score}`);
});

test("MPC runtime < 25 ms per 90 s sim (median of 7, warmed)", () => {
  for (const [name, t] of [["T1", T1], ["T2", T2], ["Rematch", REM]]) {
    pi.simulateMpcTest(t);
    const ts = [];
    for (let k = 0; k < 7; k++) {
      const t0 = performance.now();
      pi.simulateMpcTest(t);
      ts.push(performance.now() - t0);
    }
    ts.sort((a, b) => a - b);
    console.log(`${name} MPC runtime median ${ts[3].toFixed(2)} ms ` +
      `(max ${ts[6].toFixed(2)} ms)`);
    assert.ok(ts[3] < 25, `${name} median ${ts[3]} ms`);
  }
});

test("page wiring: dedup import, Watch MPC, local Rematch benchmark", () => {
  const html = readFileSync(new URL("../pi-tuning.html", import.meta.url),
    "utf8");
  // simulate() deduplicated into the core; no page-local physics.
  assert.ok(html.includes("from './pi-tuning-core.js'"));
  assert.ok(html.includes("simulateMpcTest"));
  // 2.93 may appear only as displayed ODE text in the Math panel,
  // never as page physics code.
  assert.ok(!html.includes("2.93*") && !html.includes("2.93 *"),
    "tank constant must live in core only (panel equation text excepted)");
  assert.ok(!/lag\[q\]\+=/.test(html), "actuator lag must live in core only");
  // Watch MPC view alongside Watch autotune, allowed in Reveal.
  assert.ok(html.includes('data-view="12">Watch MPC'));
  assert.ok(html.includes("12:{kind:'replay',mpc:true"));
  // Watch MPC gated behind Final Boss unleash in Reveal/ended.
  assert.ok(html.includes("bossOn?[6,8,12,10,9]:[6,8,10,9]"));
  assert.ok(html.includes("if(n===12&&!BOSS.unleashed)"));
  assert.ok(html.includes("OP demand (MPC)"));
  assert.ok(html.includes("Valve Stem (lagged)"));
  // Fixed local MPC benchmark option in Rematch (STATES[7] flow).
  assert.ok(html.includes('id="benchMpc"'));
  assert.ok(html.includes("REMATCH_BENCH"));
  assert.ok(html.includes("simulateMpc(rematchState())"));
});

test("mpc_valve_penalty_check: small move penalty exists, stated truthfully", () => {
  const o = pi.MPC_OBJECTIVE;
  assert.equal(o.movePenalty, 0.01);
  assert.equal(o.satWeight, 0.3);
  assert.equal(o.satBandLo, 15);
  assert.equal(o.satBandHi, 85);
  assert.equal(o.hysteresis, 0.03);
  assert.equal(o.horizonS, 12);
  assert.equal(o.softBand, 2);
  assert.equal(o.centreWeight, 0.02);
  assert.equal(o.rimThreshold, 96);
  assert.equal(o.rimWeight, 50);
  assert.equal(o.demandMin, 0);
  assert.equal(o.demandMax, 100);
  assert.equal(o.slewPerS, 10);
  const html = readFileSync(new URL("../pi-tuning.html", import.meta.url), "utf8");
  assert.ok(html.includes("0.01·|Δdemand|"), "panel states move penalty");
  assert.ok(html.includes("soft penalty"), "panel: rim is soft, not hard h<100");
  assert.ok(html.includes("never peeks"), "panel: no-peeking stated");
});

test("3-way showdown parity: student vs autotune vs MPC, same tests", () => {
  const sh = pi.threeWayShowdown(2.5, 30);
  assert.ok(Math.abs(sh.student.combined -
    pi.evaluateTuning(2.5, 30).combined) < 1e-9);
  assert.ok(Math.abs(sh.autotune.combined -
    pi.evaluateTuning(pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI).combined) < 1e-9);
  assert.ok(Math.abs(sh.mpc.combined -
    (pi.simulateMpcTest(T1).score + pi.simulateMpcTest(T2).score)) < 1e-9);
  assert.ok(sh.mpc.combined >= sh.autotune.combined);
  assert.ok(sh.autotune.combined > sh.student.combined);
  console.log(`showdown student ${sh.student.combined.toFixed(1)} ` +
    `autotune ${sh.autotune.combined.toFixed(1)} MPC ${sh.mpc.combined.toFixed(1)}`);
  assert.equal(pi.threeWayShowdown(31, 30), null);
});

test("Final Boss gating: MPC hidden until explicit unleash", () => {
  const html = readFileSync(new URL("../pi-tuning.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="unleashMpc"'));
  assert.ok(html.includes("Unleash Final Boss: MPC"));
  assert.ok(html.includes("if(BOSS.unleashed)"), "MPC row gated");
  assert.ok(html.includes("bench.disabled=!BOSS.unleashed"),
    "Rematch MPC benchmark gated");
  assert.ok(html.includes("if(Number(b.dataset.view)===12)b.disabled=!BOSS.unleashed"),
    "Watch MPC nav re-enabled on unleash (not one-way disable)");
  assert.ok(html.includes("three-way showdown"), "Act 2 labelled");
  // Track C: in a room MPC appears only on instructor finalBoss.
  assert.ok(html.includes("gate.locked&&window.__setFinalBoss"),
    "room finalBoss drives MPC visibility");
  assert.ok(html.includes("competitorName"), "top student name wired");
  const act1 = pi.resolveShowdown({ activeActivity: "pi-tuning",
    heat: 4, competitorName: "Ana", competitorKc: 2.5,
    competitorTauI: 30, finalBoss: false });
  assert.ok(!act1.racers.includes("mpc"), "Act 1 excludes MPC");
  const act2 = pi.resolveShowdown({ activeActivity: "pi-tuning",
    heat: 4, competitorName: "Ana", competitorKc: 2.5,
    competitorTauI: 30, finalBoss: true });
  assert.ok(act2.racers.includes("mpc"), "Act 2 includes MPC");
});
