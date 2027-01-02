// Regression pins for muse_moeterm_kc_stage4_fix_20261230_r1:
// P1 KC Run silent-disabled (tank.html), P1 U200 Stage 4 first-arm
// self-abort (roster.html), P2 stale autoRead (tank.html).
// Behavioural coverage: verify/kc_stage4_regression.py (Playwright).
import { readFileSync } from "node:fs";

const tank = readFileSync(new URL("../tank.html", import.meta.url), "utf8") + readFileSync(new URL("../tank/app.js", import.meta.url), "utf8") + readFileSync(new URL("../tank/early.js", import.meta.url), "utf8");
const roster = readFileSync(new URL("../roster.html", import.meta.url), "utf8") + readFileSync(new URL("../roster/roster-app.js", import.meta.url), "utf8") + readFileSync(new URL("../roster/roster-early.js", import.meta.url), "utf8") + readFileSync(new URL("../roster/roster.css", import.meta.url), "utf8"); // MT-011 split

let pass = 0, fail = 0;
const check = (name, cond, evidence = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${evidence ? "  [" + evidence + "]" : ""}`);
  cond ? pass++ : fail++;
};

// P1 KC: Run is aria-disabled while locked, never `disabled`, so a
// locked click can explain itself (no-dead-buttons rule).
check("KC Run never disabled-gated",
  !tank.includes('$("autoRun").disabled = !autoLive()') &&
  tank.includes('runBtn.setAttribute("aria-disabled", String(!live))'));
check("KC lock reasons cover armed/ended/unregistered",
  tank.includes("Waiting for your instructor to press Start") &&
  tank.includes("This round has ended") &&
  tank.includes("you are not registered for this"));
check("KC locked click gives inline feedback, not silent return",
  tank.includes('lastAutoLockReason = reason;\n    $("autoRead").textContent ='));
check("KC locked button copy says locked, live copy says Run",
  tank.includes('"🔒 Run locked"') && tank.includes('"▶ Run 60 s"'));

// P2: readout resets on round/mode key change even with no best.
check("autoRead resets on key change without restored best",
  tank.includes("autoKeyChanged") &&
  tank.includes('$("autoRead").textContent = autoDefaultRead(heatNo)'));

// P1 Stage 4: expected post-reveal identity captured, not stale submit.
check("Stage 4 arm captures expected reveal identity",
  roster.includes('if (revealed) captured.roundState = "reveal";') &&
  roster.includes('const st = revealed ? "reveal" : roundState();'));

console.log(`kc-stage4-regression: ${pass} pass, ${fail} fail`);
if (fail) process.exit(1);
