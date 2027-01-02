// MT-002 Track C ratchet: zero confirmation modals on the roster
// console + hub, projector lands on the Live Board, hub Unit 210
// how-to present. Run: node build/tests/mt002-trackc.test.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const roster = readFileSync(join(here, "..", "roster.html"), "utf8") + readFileSync(join(here, "..", "roster", "roster-app.js"), "utf8") + readFileSync(join(here, "..", "roster", "roster-early.js"), "utf8") + readFileSync(join(here, "..", "roster", "roster.css"), "utf8"); // MT-011 split: roster code moved to build/roster/*
const hub = readFileSync(join(here, "..", "index.html"), "utf8") + readFileSync(join(here, "..", "index", "app.js"), "utf8") + readFileSync(join(here, "..", "index", "early.js"), "utf8") + readFileSync(join(here, "..", "index", "index.css"), "utf8"); // MT-017 split: hub code moved to build/index/*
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

// 2. MT-003 SUPERSEDES the MT-002 inline confirm bar: zero
//    blocking dialogs of any kind. Actions execute immediately
//    and offer in-place Undo (or staged Cancel for Reset-class
//    actions) in the non-modal undo bar. Old pins (awaited
//    confirmDialog/confirmDuringHeat, confirmBar ids,
//    lastConfirmClosedAt) replaced by stronger absence pins.
ok("roster: no confirmDialog/confirmDuringHeat machinery",
  !/confirmDialog|confirmDuringHeat/.test(rosterCode));
ok("roster: no confirm bar ids", !/confirmBar/.test(roster));
ok("roster: no lastConfirmClosedAt gate",
  !/lastConfirmClosedAt/.test(rosterCode));
ok("undo bar present (msg/action/cancel)",
  roster.includes("id=\"undoBar\"") &&
  roster.includes("id=\"undoBarMsg\"") &&
  roster.includes("id=\"undoBarAction\"") &&
  roster.includes("id=\"undoBarCancel\""));
ok("undo bar non-modal status, no dialog element",
  roster.includes("role=\"status\"") &&
  !/<dialog/.test(rosterCode) && !/showModal/.test(rosterCode));
ok("showUndoBar + showStagedBar helpers present",
  /function showUndoBar\(/.test(rosterCode) &&
  /function showStagedBar\(/.test(rosterCode));
ok("undo/staged offers wired at many action sites",
  (rosterCode.match(/showUndoBar\(|showStagedBar\(/g) || []).length >= 10);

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

// 5. MT-003 SUPERSEDES reset backdrop/inert panel: Reset is a
//    staged Cancel bar then Undo; no backdrop, no inerting.
ok("reset: no backdrop/inert machinery",
  !/resetBackdrop|resetInerted/.test(rosterCode));
ok("reset staged Cancel then Undo documented+wired",
  roster.includes("Reset is the one action whose Undo restore") &&
  /showStagedBar\(/.test(rosterCode));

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
for (const fact of ["paired", "ratio", "44 real seconds", "35", "70", "/500"]) {
  const start = hub.indexOf("Unit 210 — how to play");
  const end = hub.indexOf("Unit 300 — how to play");
  ok(`hub 210 how-to mentions ${fact}`,
    start >= 0 && end > start && hub.slice(start, end).includes(fact));
}

console.log(`\n${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);

