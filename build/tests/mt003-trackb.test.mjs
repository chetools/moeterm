// MT-003 Track B ratchets: U110 plant parity (FORK-2), U200
// hidden bias (FORK-3), K_c/tau_I notation (P2-5), U110
// late-entry consistency + single recovery metric (P2-7),
// why+what run-end feedback in U100/U110/U200.
import { readFileSync } from "node:fs";
import * as u110 from "../unit110-core.js";
import * as tank from "../tank-core.js";
import * as pi from "../pi-tuning-core.js";
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => {
  ok ? pass++ : (fail++, console.log("FAIL", name, extra));
};
const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const piHtml = read("pi-tuning.html") + read("pi-tuning/app.js") + read("pi-tuning/early.js") + read("pi-tuning/test.js") + read("pi-tuning/pi-tuning.css") + read("pi-tuning/work.css");
const tankHtml = read("tank.html") + read("tank/app.js") + read("tank/early.js");
const u110Html = read("unit110.html");

// FORK-2: same LIC-101 plant in U100/U110/U200.
check("plant coefficients identical 30/5.86",
  u110.PLANT_ALPHA === tank.ALPHA && u110.PLANT_BETA === tank.BETA &&
  u110.PLANT_ALPHA === pi.PLANT_ALPHA && u110.PLANT_BETA === pi.PLANT_BETA);
check("holding 60% identical ~15.13 in all three",
  Math.abs(u110.HOLD_U - tank.uSteady(60)) < 1e-9 &&
  Math.abs(u110.HOLD_U - pi.steadyValve(60)) < 1e-9 &&
  Math.abs(u110.HOLD_U - 15.13) < 0.01, String(u110.HOLD_U));
check("deriv matches tank at k=1 and pi tank slope",
  [0, 30, 60, 90].every((h) => [0, 15.13, 50, 100].every((u) =>
    Math.abs(u110.deriv(h, u, 1) - tank.deriv(h, u)) < 1e-9 &&
    Math.abs(u110.deriv(h, u, 1.3) -
      (pi.stepTank(h, u, 1.3, 0.1) - h) / 0.1) < 0.02)));
for (const r of [1, 2]) {
  const dn = u110.createState(r); u110.advance(dn, 45);
  const ff = u110.createState(r);
  for (let t = 0; t < 45; t += 0.5) {
    u110.setValve(ff, u110.holdingU(u110.kAt(ff.events, ff.t + 2)));
    u110.advance(ff, 0.5);
  }
  check(`R${r} separation dn<250 ff>950 gap>700, dn excursion real`,
    u110.score(dn) < 250 && u110.score(ff) > 950 &&
    u110.score(ff) - u110.score(dn) > 700 &&
    dn.peak > 65 && dn.finished && dn.overflowT === null,
    `dn=${u110.score(dn).toFixed(0)} ff=${u110.score(ff).toFixed(0)}`);
}
check("q_ref on new plant, axis headroom, math panel truthful",
  Math.abs(u110.Q_REF_BASE - 5.86 * Math.sqrt(0.6)) < 1e-12 &&
  u110.qRefForK(1.32) < u110.Q_REF_AXIS_MAX &&
  u110Html.includes("30·u<sub>stem</sub>/100") &&
  u110Html.includes("k·5.86·√(h/100)") &&
  !u110Html.includes("2.93"));

// FORK-3: no bias readout in U200 DOM/canvas labels.
check("no bias/P/I segments or cur.bias in pi page",
  !piHtml.includes("segBias") && !piHtml.includes("segP") &&
  !piHtml.includes("segI") && !piHtml.includes("cur.bias") &&
  !piHtml.includes(">BIAS<") && !piHtml.includes("seg-bias"));
check("demand-vs-stem bar only",
  piHtml.includes("id=\"segDemand\"") &&
  piHtml.includes("seg(\x27segDemand\x27,0,cur.demand)") &&
  piHtml.includes("stem catching up"));
check("op equation symbolic, demand total only",
  piHtml.includes("OP demand = bias") &&
  piHtml.includes("fmt(cur.demand,1)"));

// P2-5 notation: plain Kc/tauI slips gone, proper forms present.
for (const [name, html] of [["pi", piHtml], ["tank", tankHtml]]) {
  check(name + " no plain tauI", !html.includes("τI"));
  check(name + " no visible plain Kc/Ku",
    !html.includes("(Kc ") && !html.includes(" Kc ") &&
    !html.includes("Kc →") && !html.includes("your Ku") &&
    !html.includes("aria-label=\"Decrease Kc\""));
}
check("proper notation present",
  piHtml.includes("K<sub>c</sub>") && piHtml.includes("τ<sub>I</sub>") &&
  piHtml.includes("K_c") && piHtml.includes("τ_I") &&
  tankHtml.includes("K_c") && tankHtml.includes("τ_I"));

// P2-7 late entry aligns with tank-core.
{
  const s = u110.createState(1);
  u110.applyLateEntry(s, 45);
  check("post-buzzer entry does not mint finished",
    s.finished === false && s.joinedElapsed === 45 && s.lateCharge > 0);
  const s2 = u110.createState(2);
  u110.applyLateEntry(s2, 20);
  check("late entry starts at SP holding valve",
    s2.t === 20 && s2.h === 60 && s2.u === u110.HOLD_U &&
    s2.uAct === u110.HOLD_U && s2.softIae > 0);
  check("recompute refuses non-provisional",
    u110.recomputeLateEntry(s2, 10) === false && s2.joinedElapsed === 20);
  s2.entryProvisional = true; s2.entryWallMs = 123;
  const before = s2.softIae;
  check("recompute provisional once, charge delta, t follows",
    u110.recomputeLateEntry(s2, 10) === true &&
    s2.joinedElapsed === 10 && s2.t === 10 &&
    s2.softIae < before && s2.softIae >= 0 &&
    s2.entryProvisional === false &&
    u110.recomputeLateEntry(s2, 5) === false);
  const s3 = u110.createState(1);
  u110.applyLateEntry(s3, 44);
  s3.entryProvisional = true;
  check("recompute post-buzzer clamps clock, no finished",
    u110.recomputeLateEntry(s3, 99) === true &&
    s3.t === 45 && s3.finished === false);
  const saved = u110.serialize(u110.createState(1));
  saved.u = 0; saved.uAct = 0; saved.lag = [0, 0, 0];
  saved.entryProvisional = true; saved.entryWallMs = null;
  const restored = u110.restore(saved);
  check("restore keeps 0% valve, clears wall-less provisional",
    restored.u === 0 && restored.uAct === 0 &&
    restored.lag.every((v) => v === 0) &&
    restored.entryProvisional === false);
}
check("single recovery metric display in U110",
  u110Html.includes("recovery time") &&
  !u110Html.includes("recovery peak") &&
  u110.metrics(u110.createState(1)).recoveryPeak === -1);

// Why+what run-end present U100 manual+auto, U110, U200.
check("U100 manual why+next", tankHtml.includes("endFeedbackText") &&
  tankHtml.includes("<b>Why:</b>") && tankHtml.includes("<b>Next:</b>"));
check("U100 auto why+next", tankHtml.includes("Why: ${offsetText}") &&
  tankHtml.includes("Next: lower K_c"));
check("U110 why+next", u110Html.includes("endFeedbackText") &&
  u110Html.includes("<b>Why:</b>") && u110Html.includes("<b>Next:</b>"));
check("U200 why+next", piHtml.includes("id=\"expWhy\"") &&
  piHtml.includes("Why: Test") && piHtml.includes("Next:"));
console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
