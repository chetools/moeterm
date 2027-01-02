// MT-003 integrator ratchet: plant-vs-wall duration contract,
// notation, version. duration = PLANT seconds everywhere;
// wallDuration/timeScale carry the real-seconds truth and the
// roster must use them at wall-clock sites while comparing
// report fields on the plant clock.
import { readFileSync } from "node:fs";
import { ACTIVITIES } from "../activities.js";
import * as u210 from "../unit210-core.js";
import * as u300 from "../unit300-core.js";

let fails = 0, n = 0;
const ok = (name, c, d = "") => {
  n++; console.log((c ? "PASS " : "FAIL ") + name + (d ? " " + d : ""));
  if (!c) fails++;
};
const byId = (id) => ACTIVITIES.find((a) => a.id === id);

for (const h of byId("blending").heats) {
  ok("U210 heat " + h.heat + " plant/wall fields",
    h.duration === u210.DUR && h.timeScale === u210.TIME_SCALE &&
    Math.abs(h.wallDuration - u210.WALL_DUR) < 1e-9 &&
    h.wallDuration <= 45);
}
for (const h of byId("distillation").heats.filter((x) => x.scored)) {
  ok("U300 heat " + h.heat + " plant/wall fields",
    h.duration === u300.CORE_DUR &&
    h.timeScale === u300.CORE_TIME_SCALE &&
    Math.abs(h.wallDuration - u300.CORE_WALL_DUR) < 1e-9 &&
    h.wallDuration <= 45);
}
const step = byId("distillation").heats.find((x) => x.stage === "steptest");
ok("U300 step-test 360 is wall timeout (timeScale 1)",
  step.duration === 360 && step.wallDuration === 360 &&
  step.timeScale === 1);
const st = byId("distillation").stepTest;
ok("step-test record/auto plant+wall labels",
  st.tests.every((x) => x.recordFromS === 75 && x.timeoutS === 90 &&
    x.recordFromWallS === 25 && x.timeoutWallS === 30));

const roster = readFileSync(new URL("../roster.html", import.meta.url), "utf8") + readFileSync(new URL("../roster/roster-app.js", import.meta.url), "utf8") + readFileSync(new URL("../roster/roster-early.js", import.meta.url), "utf8") + readFileSync(new URL("../roster/roster.css", import.meta.url), "utf8"); // MT-011 split
ok("roster helpers heatTimeScale/heatWallDuration/plant elapsed",
  /function heatTimeScale\(/.test(roster) &&
  /function heatWallDuration\(/.test(roster) &&
  /heatPlantElapsedNow/.test(roster));
ok("roster auto-end + clocks + abort + endHeat use wall duration",
  (roster.match(/heatWallDuration\(/g) || []).length >= 8);
ok("roster snapshot elapsed is plant seconds",
  /elapsed here is PLANT seconds/.test(roster));
ok("roster registry load carries timeScale/wallDuration",
  /timeScale: Number\.isFinite\(\+h\.timeScale\)/.test(roster) &&
  /wallDuration: Number\.isFinite\(\+h\.wallDuration\)/.test(roster));

const act = readFileSync(new URL("../activities.js", import.meta.url), "utf8");
ok("activities notation K_c/tau_I, no plain Kc/tauI labels",
  act.includes("K_c") && !/set Kc|best Kc|"Kc"|TIC Kc|LIC Kc/.test(act) &&
  !act.includes("τI"));
const ver = readFileSync(new URL("../version.js", import.meta.url), "utf8");
ok("version v3.4.6 single source", ver.includes("\"3.4.6\""));
const hub = readFileSync(new URL("../index.html", import.meta.url), "utf8") + readFileSync(new URL("../index/app.js", import.meta.url), "utf8") + readFileSync(new URL("../index/early.js", import.meta.url), "utf8") + readFileSync(new URL("../index/index.css", import.meta.url), "utf8"); // MT-017 split
ok("hub how-to wall durations, no 110 s/130 s round claim",
  hub.includes("44 real seconds") && hub.includes("43 real seconds") &&
  !hub.includes("together for 110 s") &&
  !hub.includes("together for 130 s"));

console.log(fails ? fails + " FAILURES" : "ALL PASS (" + n + ")");
process.exit(fails ? 1 : 0);
