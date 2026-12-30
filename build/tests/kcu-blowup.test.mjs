// Blow-up / regime pins (holistic physics audit 2026-12-30).
// U200 aligned plant (Kp 2.70, tau 29.6 s, 3x0.55 s lags + slew)
// has Ku=11.5; Kc max 30 = 2.6x Ku. U100 R2/R3 now run the REAL
// lagged valve with unscaled Kc (60 s two-hold schedule): P-only
// offset shrinks then rings past Ku~12; PI optimum interior;
// (Kc max, tauI min) is a bang-bang limit cycle. Thresholds are
// measured on the actual simulators, with margin.
import * as core from "../tank-core.js";
import * as pi from "../pi-tuning-core.js";
import { readFileSync } from "node:fs";

let pass = 0, fail = 0;
const check = (name, cond, evidence = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${evidence ? "  [" + evidence + "]" : ""}`);
  cond ? pass++ : fail++;
};
const piMetrics = (r) => {
  const tail = r.rows.filter((x) => x.t >= 60).map((x) => x.h);
  return { tailAmp: Math.max(...tail) - Math.min(...tail),
           sat: r.rows.filter((x) => x.sat).length / r.rows.length };
};

// --- Unit 200 ---
const ku = pi.findUltimateGain();
check("U200 Ku = 11.5 (sustained oscillation onset)", ku.ku === 11.5,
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
  const m = piMetrics(pi.simulatePiTest(pi.PI_TESTS[0], 3, pi.TAUI_MIN));
  check("U200 PI aggressive integral alone (Kc=3, tauI=1) rings hard",
    m.tailAmp > 4, `tailAmp=${m.tailAmp.toFixed(1)}`);
}

// --- Unit 100 R2/R3 set-and-run (real lagged valve) ---
check("U100 auto ranges (Kc max 30 ~2.5xKu, tauI min 1)",
  core.AUTO_KC_MAX === 30 && core.AUTO_TAUI_MIN === 1);
{
  const r = core.simulateAutoRun({ heat: 2, kc: core.AUTO_KC_MAX });
  const gentle = core.simulateAutoRun({ heat: 2, kc: 2 });
  check("U100 R2 P-only at Kc max: bang-bang limit cycle, >=3 cycles",
    r.satPct > 60 && r.cycles >= 3 && gentle.satPct === 0,
    `satMax=${r.satPct.toFixed(0)}% cycles=${r.cycles} satKc2=${gentle.satPct.toFixed(0)}%`);
}
{
  const r = core.simulateAutoRun({ heat: 3, kc: core.AUTO_KC_MAX,
    tauI: core.AUTO_TAUI_MIN });
  check("U100 R3 PI at (Kc max, tauI min): cycles + saturation + punished",
    r.cycles >= 3 && r.satPct > 60 && r.score < 550,
    `cycles=${r.cycles} sat=${r.satPct.toFixed(0)}% score=${r.score.toFixed(0)}`);
}
{
  const r = core.simulateAutoRun({ heat: 3, kc: 2, tauI: core.AUTO_TAUI_MIN });
  check("U100 R3 aggressive integral alone (Kc=2, tauI=1) rings/overshoots",
    r.peak > 65 && r.cycles >= 2,
    `peak=${r.peak.toFixed(1)} cycles=${r.cycles} score=${r.score.toFixed(0)}`);
}

// --- Seam pins: UI sliders agree with cores ---
const tank = readFileSync(new URL("../tank.html", import.meta.url), "utf8");
const piHtml = readFileSync(new URL("../pi-tuning.html", import.meta.url), "utf8");
const roster = readFileSync(new URL("../roster.html", import.meta.url), "utf8");
check("tank.html auto sliders match core ranges",
  tank.includes('id="autoKc" min="0.2" max="30"') &&
  tank.includes('id="autoTauI" min="1" max="30"'));
check("pi-tuning.html Kc slider + tauI log scale match core ranges",
  piHtml.includes('id="kc" min="0" max="30"') &&
  piHtml.includes("Math.pow(180,Number(tiEl.value)/1000)"));
check("roster competitor inputs match core/rules ranges",
  roster.includes('id="piCompKc" type="number" min="0" max="30"') &&
  roster.includes('id="piCompTauI" type="number" min="3" max="180"'));

// --- Sync-clock false lock: auto rounds exempt, manual guard kept ---
check("clockAhead exempts set-and-run auto heats",
  /const clockAhead = \(\) => !!state && phase === "RUNNING" &&\s*!isAutoHeat\(state\.heat\) &&/.test(tank));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
