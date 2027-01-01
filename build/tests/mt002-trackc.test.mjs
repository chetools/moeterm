// MT-002 Track C ratchet: zero confirmation modals on the roster
// console + hub, projector lands on the Live Board, hub Unit 210
// how-to present. Run: node build/tests/mt002-trackc.test.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const roster = readFileSync(join(here, "..", "roster.html"), "utf8");
const hub = readFileSync(join(here, "..", "index.html"), "utf8");
const projector = readFileSync(join(here, "..", "..", "projector.html"), "utf8");

let fails = 0, n = 0;
const ok = (name, c, d = "") => {
  n++;
  console.log((c ? "PASS" : "FAIL") + " " + name + (d ? " " + d : ""));
  if (!c) fails++;
};

// Drop full-line comments (//, /*, *, <!--) so historical prose
// about the old native dialog does not trip the ban; code lines
// are checked verbatim.
const codeOnly = (src) => src
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
const rosterCode = codeOnly(roster);
const hubCode = codeOnly(hub);

// 1. No native confirm anywhere in roster/hub code.
ok("roster: no window.confirm", !/window\.confirm\s*\(/.test(rosterCode));
ok("hub: no window.confirm", !/window\.confirm\s*\(/.test(hubCode));
ok("roster: no bare confirm(", !/(^|[^\w.])confirm\s*\(/m.test(rosterCode));
ok("hub: no bare confirm(", !/(^|[^\w.])confirm\s*\(/m.test(hubCode));

// 2. Every confirmDialog / confirmDuringHeat call site is awaited.
//    A missed await makes the Promise truthy and the destructive
//    action proceeds unconfirmed — this is the critical pin.
for (const [label, src, fn] of [
  ["confirmDialog", rosterCode, "confirmDialog"],
  ["confirmDuringHeat", rosterCode, "confirmDuringHeat"],
]) {
  const sites = [...src.matchAll(new RegExp(fn + "\\s*\\(", "g"))]
    .filter((m) => !src.slice(Math.max(0, m.index - 20), m.index)
      .includes("function "));
  const awaited = sites.filter((m) =>
    /await\s+$/.test(src.slice(Math.max(0, m.index - 12), m.index)));
  ok(`${label}: all ${sites.length} call sites awaited`,
    sites.length > 0 && awaited.length === sites.length,
    `awaited=${awaited.length}/${sites.length}`);
}
ok("confirmDialog sites >= 18 (17 actions + helper)",
  (rosterCode.match(/await confirmDialog\(/g) || []).length >= 18);
ok("confirmDuringHeat sites = 3 awaited",
  (rosterCode.match(/await confirmDuringHeat\(/g) || []).length === 3);
ok("confirmDuringHeat is async",
  /async function confirmDuringHeat\(/.test(rosterCode));
ok("inline confirm bar present",
  roster.includes('id="confirmBar"') &&
  roster.includes('id="confirmBarConfirm"') &&
  roster.includes('id="confirmBarCancel"'));
ok("confirm bar stamps lastConfirmClosedAt on resolve",
  /lastConfirmClosedAt = Date\.now\(\);\s*\n\s*const back/.test(roster));

// 3. Hub identity switch is an inline two-step, auto-disarming.
ok("hub identity two-step arm text",
  hub.includes('"Confirm switch identity?"'));
ok("hub identity adjacent cancel",
  hub.includes('id="notMeCancelBtn"'));
ok("hub identity auto-disarm 6s",
  /setTimeout\(disarmNotMe, 6000\)/.test(hub));

// 4. Projector lands on the Live Board; tabs untouched.
ok("projector mode defaults consoleView=board",
  roster.includes('if (PROJECTOR) consoleView = "board";'));
ok("wall toggle lands on board",
  /MT-002: projector view lands on the Live Board[\s\S]{0,200}consoleView = "board";/
    .test(roster));
ok("root projector.html routes to projector mode",
  projector.includes('params.set("projector", "1")') &&
  projector.includes("roster.html?projector=1"));
ok("projector title says Live Board",
  projector.includes("<title>MoeTerm Projector — Live Board</title>"));

// 5. Reset panel backdrop + inert background.
ok("reset backdrop present", roster.includes('id="resetBackdrop"'));
ok("reset background inerted while open",
  roster.includes("for (const el of resetInerted) el.inert = true;") &&
  roster.includes("for (const el of resetInerted) el.inert = false;"));

// 6. Double-click Start/Arm idempotent (neutral, not NOT applied).
ok("idempotent gate kind handled as notice",
  roster.includes('btn.dataset.gateKind === "idempotent"'));
ok("start countdown idempotent wording",
  roster.includes("Countdown already running — Start was already applied."));
ok("arm already-armed idempotent wording",
  roster.includes("is already ` +\n              `armed — Start it when the class is ready.") ||
  roster.includes("armed — Start it when the class is ready."));

// 7. Hub: no student-facing "beat", Unit 210 how-to present.
ok("hub: no beat wording", !/\bbeat\b/i.test(hub));
ok("hub: Unit 210 how-to present",
  hub.includes("<h3>Unit 210 — how to play</h3>"));
for (const fact of ["paired", "ratio", "110 s", "35", "70", "/500"]) {
  const start = hub.indexOf("Unit 210 — how to play");
  const end = hub.indexOf("Unit 300 — how to play");
  ok(`hub 210 how-to mentions ${fact}`,
    start >= 0 && end > start && hub.slice(start, end).includes(fact));
}

console.log(`\n${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);

