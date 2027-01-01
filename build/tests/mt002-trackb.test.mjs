// MT-002 track B ratchet pins (Unit 300): run-end WHY+WHAT, step-test
// Record gate, Round 1 pre-step lock, wording + SVG label spacing.
// Static pins over build/unit300.html: each behavioural pin fails on
// the pre-MT-002 base and passes now (one preserved-behaviour pin for
// the 90 s auto-record is labelled as such).
// Run: node build/tests/mt002-trackb.test.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, "..", "unit300.html"), "utf8");

let fails = 0, n = 0;
const ok = (name, c, d = "") => {
  n++; console.log((c ? "PASS" : "FAIL") + " " + name + (d ? " " + d : ""));
  if (!c) fails++;
};
const has = (re) => re.test(html);

// --- 1. Run-end WHY+WHAT (finishHeat) ---
ok("finish computes per-end subscore loss",
  has(/lossTop=500-sc\.sTop/) && has(/lossBot=500-sc\.sBot/) &&
  has(/worstTop=lossTop>=lossBot/));
ok("finish tip names worst end + strongest lever, both interact",
  has(/reflux moves the top most/) && has(/steam moves the bottom most/) &&
  has(/Both valves move both ends/) && has(/smaller/));
ok("finish tip: better matrix when fallback/partial",
  has(/game\.matrixSource==="FALLBACK"/) &&
  has(/game\.matrixSource==="PARTIAL"/) &&
  has(/measure both step-test columns/));
for (const cause of ["TOP_HIGH", "BOTTOM_LOW", "BOTTOM_HIGH",
                     "FLOODING", "WEEPING"]) {
  ok("trip WHY+WHAT for " + cause,
    has(new RegExp(cause + ':"<b>Why:</b>[^"]*<b>What next time:</b>')));
}
ok("finish glosses Soft IAE as error area",
  has(/<b>Error area \(soft IAE\)<\/b>/) && !has(/<b>Soft IAE<\/b>/));
ok("finish labels Travel not charged",
  has(/<b>Travel \(not charged\)<\/b>/) && !has(/<b>Travel<\/b>/));

// --- 2. Step-test Record gate: settled or >=75 s ---
// MT-003: 75/90 are PLANT seconds (25/30 wall s at 3x); gate
// arithmetic unchanged, constants STEP_RECORD_T/STEP_AUTO_T.
ok("recordReady = settled or >=75 plant-s",
  has(/function recordReady\(st\)\{[^}]*st\.settled\|\|st\.t>=STEP_RECORD_T/) &&
  has(/STEP_RECORD_T=75/) && has(/STEP_AUTO_T=90/));
ok("Record button gated by recordReady in both render paths",
  has(/var rec=recordReady\(st\);/) &&
  has(/if\(rec&&live&&!recordReady\(stepState\.st\)\)rec\.disabled=true;/));
ok("no 45 s Record enable text remains",
  !has(/Record enables at 45/) && !has(/enabled at 45 s/) &&
  !has(/st\.t<45/) && !has(/var rec=st\.t>=45;/));
ok("banner/countdown say when Record unlocks and why (plant+wall)",
  has(/Record unlocks when settled or at 75 plant-seconds/) &&
  has(/25 real seconds/) &&
  has(/accurate enough to pass the check/));
ok("preserved: auto-record at 90 plant-s still in core",
  has(/st\.started&&st\.t>=STEP_AUTO_T-1e-9\)recordStepTest\(st\);/));

// --- 3. Round 1 pre-step valves disabled until first step ---
ok("applyManualLock locks until stepT, Round 1 only",
  has(/function applyManualLock\(\)\{/) &&
  has(/if\(stage!==1\|\|!game\)return;/) &&
  has(/var locked=game\.t<game\.stepT;/));
ok("pre-step lock disables sliders+steppers with locked label/title",
  has(/\(locked until first step\)/) &&
  has(/Locked until first step/) &&
  has(/el\.disabled=locked\|\|!live;/) &&
  has(/data-step\^=/));
ok("lock re-applied on render + blanket enable (unlocks at step)",
  (html.match(/applyManualLock\(\)/g) || []).length >= 2 &&
  has(/phase==="running"&&!spectator&&!game\.done/));

// --- 4. Wording + SVG label spacing ---
ok("structure outscores fighting (not beats)",
  has(/structure outscores fighting/) && !has(/structure beats fighting/));
function textY(label) {
  const m = html.match(new RegExp(
    '<text x="[\\d.]+" y="([\\d.]+)"[^>]*>' + label + "</text>"));
  return m ? +m[1] : NaN;
}
const vY = textY("V-301"), drumY = textY("REFLUX DRUM");
ok("V-301 / REFLUX DRUM baseline gap >=16 units",
  drumY - vY >= 16, `gap=${drumY - vY}`);
const floodRect = html.match(
  /<rect x="134" y="([\d.]+)" width="64" height="([\d.]+)" rx="2" fill="#e00122"\/>/);
const tProfY = textY("T PROFILE");
ok("FLOODING chip clear of T PROFILE label",
  !!floodRect && +floodRect[1] + +floodRect[2] < tProfY - 10,
  floodRect ? `floodBottom=${+floodRect[1] + +floodRect[2]} tProfileY=${tProfY}` : "no rect");

console.log(fails ? fails + " FAILURES" : `ALL PASS (${n})`);
process.exit(fails ? 1 : 0);
