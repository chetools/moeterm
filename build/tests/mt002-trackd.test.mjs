// MT-002 Track D ratchet pins (U100 tank / U110 / U200 pi-tuning).
// Each check fails on the pre-fix base and passes after the fix.
import { readFileSync } from "node:fs";
import { SCORE_CHARGE, TRAVEL_CHARGE } from "../unit110-core.js";
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : (fail++, console.log("FAIL", name)); };
const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const tank = read("tank.html"), u110 = read("unit110.html"), pi = read("pi-tuning.html");

// 1. U110 score formula text interpolates the core constants
//    (was hardcoded 3.5 in rulesText and 1.7 in standby vs 4.5).
check("U110 rulesText interpolates SCORE_CHARGE",
  u110.includes("Score = 1000 − ${SCORE_CHARGE} × shaded error area"));
check("U110 rulesText interpolates TRAVEL_CHARGE",
  u110.includes("${TRAVEL_CHARGE.toFixed(2)} × valve travel"));
check("U110 standby interpolates SCORE_CHARGE",
  u110.includes("Score = 1000 − ${SCORE_CHARGE} × error area"));
check("U110 no stale hardcoded charges",
  !u110.includes("1000 − 3.5") && !u110.includes("1000 − 1.7"));
check("U110 core charges are the pinned values",
  SCORE_CHARGE === 4.5 && TRAVEL_CHARGE === 0.20);

// 2. Banned student-facing beat/beats verb: none outside comments
//    and the heartbeat function beat().
const studentBeat = (html) => html.split("\n").filter((line) => {
  const t = line.trim();
  if (t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) return false;
  if (t.includes("function beat()") || t.includes("beat();")) return false;
  return /\bbeats?\b|\bbeaten\b/i.test(line);
});
check("tank no student-facing beat", studentBeat(tank).length === 0);
check("U110 no student-facing beat", studentBeat(u110).length === 0);
check("U200 no student-facing beat", studentBeat(pi).length === 0);
check("reworded phrases present",
  tank.includes("Tap outruns drain") &&
  u110.includes("trims outscore") &&
  pi.includes("'Top '+remScore") && pi.includes("— top it"));

// 3. Manual-round end WHY+WHAT computed line (tank R1/R4, U110 R1/R2).
for (const [name, html] of [["tank", tank], ["U110", u110]]) {
  check(name + " endFeedbackText defined + wired",
    html.includes("const endFeedbackText = () =>") &&
    (html.match(/endFeedbackText\(\) \? endFeedbackText\(\)/g) || []).length >= 5);
  check(name + " overflow feedback brakes earlier / before 95%",
    html.includes("brake earlier — cut the") && html.includes("before 95%"));
  check(name + " finished feedback names largest loss + next move",
    html.includes("biggest") && html.includes("<b>Why:</b>") &&
    html.includes("<b>Next:</b>"));
}
check("tank feedback manual rounds only",
  tank.includes("isAutoHeat(state.heat)"));
check("U110 feedback compares travel vs error loss",
  u110.includes("travelLoss > errLoss"));

// 4. U200 best not pre-populated: touched gate + placeholder +
//    Submit disabled until a best exists; Load IMC arms.
check("U200 EXP.touched flag", pi.includes("touched:false"));
check("U200 best recorded only when touched",
  pi.includes("EXP.mode!=='p'&&EXP.touched&&(!EXP.best"));
check("U200 placeholder until first move",
  (pi.match(/Move a slider to set your first tuning/g) || []).length >= 2);
check("U200 Submit disabled without best",
  pi.includes("!EXP.best||") && pi.includes('id="expSubmit" type="button" disabled'));
check("U200 slider input arms (Manual PI only)",
  pi.includes("if(EXP.mode!=='p')EXP.touched=true;"));
check("U200 stepper bump arms (Manual PI experiment only)",
  pi.includes("EXP.mode!=='p')EXP.touched=true;refresh();}"));
check("U200 Load IMC click arms",
  pi.includes("EXP.imcUsed=true;EXP.touched=true;"));
check("U200 new round resets touched, restore re-arms",
  pi.includes("window.__EXP.touched=false") &&
  pi.includes("window.__EXP.touched=true;window.__PI.restoredBest=true"));

// 5. U110 ?heat= practice param + math summary rename.
check("U110 practiceHeat from ?heat=",
  u110.includes('new URLSearchParams(location.search).get("heat")') &&
  u110.includes("createState(practiceHeat || heatNo, stepDelay())"));
check("U110 math summary renamed",
  u110.includes("<summary>Math · drain model</summary>") &&
  !u110.includes("Stage 5 · Math / ODE"));

// 6. Cheap: aria-pressed sync + U110 metrics dedupe.
check("U200 expTest aria-pressed sync",
  pi.includes("getElementById('expTest1').setAttribute('aria-pressed',String(EXP.test===1))") &&
  pi.includes("getElementById('expTest2').setAttribute('aria-pressed',String(EXP.test===2))"));
check("U200 expMode aria-pressed sync",
  pi.includes("b.setAttribute('aria-pressed',String(!!pair[1]));"));
check("U110 duplicate settle/recovery metric removed",
  !u110.includes("recovery after last drain change"));

console.log(`mt002-trackd: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
