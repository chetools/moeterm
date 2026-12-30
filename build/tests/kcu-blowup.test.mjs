// Blow-up range pins (muse_moeterm_kc_kcu_blowup_fix_20261230_r1).
// Theory: U200 lagged tank (Kp 2.65, tau 55.8 s, 3x0.55 s actuator
// lags + 10%/s slew) has empirical ultimate gain Ku=22 (sustained
// limit cycle, findUltimateGain); Kc max is 2.5x Ku. U100 R2/R3
// valve is ideal (first-order tank tau~24 s, Kp~2.4, Kc scaled
// /10): P-only has NO finite ultimate gain, so the proof there is
// hard OP saturation; PI rings (zeta~0.3 at Kc=60/tauI=1) with
// repeated SP crossings. Thresholds are measured on the actual
// simulators, with margin, not copied from the implementation.
import * as core from "../tank-core.js";
import * as pi from "../pi-tuning-core.js";
import { readFileSync } from "node:fs";

let pass = 0, fail = 0;
const check = (name, cond, evidence = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${evidence ? "  [" + evidence + "]" : ""}`);
  cond ? pass++ : fail++;
};
const autoMetrics = (r) => {
  const tr = r.trace; let cross = 0;
  for (let i = 1; i < tr.length; i++)
    if (tr[i].sp === tr[i - 1].sp &&
        Math.sign(tr[i - 1].sp - tr[i - 1].h) !== Math.sign(tr[i].sp - tr[i].h)) cross++;
  return { cross, sat: tr.filter((p) => p.op <= 0.01 || p.op >= 99.99).length / tr.length };
};
const piMetrics = (r) => {
  const tail = r.rows.filter((x) => x.t >= 60).map((x) => x.h);
  return { tailAmp: Math.max(...tail) - Math.min(...tail),
           sat: r.rows.filter((x) => x.sat).length / r.rows.length };
};

// --- Unit 200 (Stages 1-3 slider, Stage 4 competitor range) ---
const ku = pi.findUltimateGain();
check("U200 Ku = 22 (sustained oscillation onset)", ku.ku === 22,
  `ku=${ku.ku} tailAmp=${ku.tailAmp.toFixed(1)}`);
check("U200 Kc max >= 2.5x Ku", pi.KC_MAX >= 2.5 * ku.ku,
  `KC_MAX=${pi.KC_MAX} Ku=${ku.ku}`);
check("U200 tauI min = 1 (integral blow-up reachable)",
  pi.TAUI_MIN === 1 && pi.validTuning(pi.KC_MAX, pi.TAUI_MIN) &&
  !pi.validTuning(pi.KC_MAX + 1, pi.TAUI_MIN));
{
  const m = piMetrics(pi.simulatePOnlyTest(pi.PI_TESTS[0], pi.KC_MAX));
  check("U200 Stage1 P-only at Kc max: severe limit cycle + saturation",
    m.tailAmp > 8 && m.sat > 0.6,
    `tailAmp=${m.tailAmp.toFixed(1)} sat=${m.sat.toFixed(2)}`);
}
{
  const m = piMetrics(pi.simulatePiTest(pi.PI_TESTS[0], pi.KC_MAX, pi.TAUI_MIN));
  const blow = pi.evaluateTuning(pi.KC_MAX, pi.TAUI_MIN).combined;
  const auto = pi.evaluateTuning(pi.AUTOTUNE.kc, pi.AUTOTUNE.tauI).combined;
  check("U200 PI at (Kc max, tauI min): ringing, saturation, score punished",
    m.tailAmp > 8 && m.sat > 0.6 && blow < auto - 80,
    `tailAmp=${m.tailAmp.toFixed(1)} sat=${m.sat.toFixed(2)} combined=${blow.toFixed(0)} autotune=${auto.toFixed(0)}`);
}
{
  const m = piMetrics(pi.simulatePiTest(pi.PI_TESTS[0], 8, pi.TAUI_MIN));
  check("U200 PI aggressive integral alone (Kc=8, tauI=1) rings hard",
    m.tailAmp > 8, `tailAmp=${m.tailAmp.toFixed(1)}`);
}

// --- Unit 100 R2/R3 set-and-run (ideal valve) ---
check("U100 auto ranges raised (Kc max 60, tauI min 1)",
  core.AUTO_KC_MAX === 60 && core.AUTO_TAUI_MIN === 1);
{
  const m = autoMetrics(core.simulateIdealAuto({ heat: 2, kc: core.AUTO_KC_MAX }));
  const gentle = autoMetrics(core.simulateIdealAuto({ heat: 2, kc: 6 }));
  check("U100 R2 P-only at Kc max: OP bang-bangs on the rails (no finite Ku)",
    m.sat > 0.15 && gentle.sat === 0,
    `sat60=${m.sat.toFixed(2)} sat6=${gentle.sat.toFixed(2)}`);
}
{
  const r = core.simulateIdealAuto({ heat: 3, kc: core.AUTO_KC_MAX, tauI: core.AUTO_TAUI_MIN });
  const m = autoMetrics(r);
  check("U100 R3 PI at (Kc max, tauI min): repeated SP crossings + saturation",
    m.cross >= 6 && m.sat > 0.2 && r.peak > 60,
    `cross=${m.cross} sat=${m.sat.toFixed(2)} peak=${r.peak.toFixed(1)}`);
}
{
  const r = core.simulateIdealAuto({ heat: 3, kc: 6, tauI: core.AUTO_TAUI_MIN });
  check("U100 R3 aggressive integral alone (Kc=6, tauI=1) overshoots hard",
    r.peak > 65, `peak=${r.peak.toFixed(1)} vs SP peak 60`);
}

// --- Seam pins: UI sliders agree with cores ---
const tank = readFileSync(new URL("../tank.html", import.meta.url), "utf8");
const piHtml = readFileSync(new URL("../pi-tuning.html", import.meta.url), "utf8");
const roster = readFileSync(new URL("../roster.html", import.meta.url), "utf8");
check("tank.html auto sliders match core ranges",
  tank.includes('id="autoKc" min="0.2" max="60"') &&
  tank.includes('id="autoTauI" min="1" max="30"'));
check("pi-tuning.html Kc slider + tauI log scale match core ranges",
  piHtml.includes('id="kc" min="0" max="55"') &&
  piHtml.includes("Math.pow(180,Number(tiEl.value)/1000)"));
check("roster competitor inputs match core ranges",
  roster.includes('id="piCompKc" type="number" min="0" max="55"') &&
  roster.includes('id="piCompTauI" type="number" min="1" max="180"'));

// --- Sync-clock false lock: auto rounds exempt, manual guard kept ---
check("clockAhead exempts set-and-run auto heats",
  /const clockAhead = \(\) => !!state && phase === "RUNNING" &&\s*!isAutoHeat\(state\.heat\) &&/.test(tank));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
