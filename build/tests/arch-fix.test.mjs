import test from "node:test";
import assert from "node:assert";
import * as pi from "../pi-tuning-core.js";

test("Ku coaching does not fire at Kc=9", () => {
  assert.equal(pi.kuCoaching(9, { cycles: 3, tailAmp: 5 }), "strong_ringing");
  assert.equal(pi.kuCoaching(11.5, { cycles: 3, tailAmp: 5 }), "at_past_ku");
  assert.equal(pi.kuCoaching(30, { cycles: 5, tailAmp: 9 }), "saturation_limited");
});
test("tauI<3 cannot silently submit; phase gated", () => {
  assert.equal(pi.submitGate({ kc: 3.9, ti: 1 }, "experiment").ok, false);
  assert.equal(pi.submitGate({ kc: 3.9, ti: 2 }, "submit").reason, "taui_floor");
  assert.equal(pi.submitGate({ kc: 3.9, ti: 3 }, "locked").reason, "not_live");
  assert.equal(pi.submitGate({ kc: 3.9, ti: 3 }, "experiment").ok, true);
});
test("IMC preset values stable", () => {
  const imc = pi.imcInitialTuning(5);
  assert.ok(Math.abs(imc.kc - 1.65) < 0.02, imc.kc);
  assert.ok(Math.abs(imc.tauI - 26.6) < 0.2, imc.tauI);
});
test("Autotune re-optimum matches live physics", () => {
  assert.equal(pi.AUTOTUNE.kc, 3.9);
  assert.equal(pi.AUTOTUNE.tauI, 4);
  const e = pi.evaluateTuning(pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI);
  assert.ok(Math.abs(e.combined - 1863.6) < 1, e.combined);
  assert.ok(e.combined > pi.evaluateTuning(3, 8).combined);
});
