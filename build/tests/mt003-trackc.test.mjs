// MT-003 Track C ratchet: roster zero-blocking-dialog Undo/Cancel
// plus console/wall separate auto-fit zoom and header chip.
// Run: node build/tests/mt003-trackc.test.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const roster = readFileSync(join(here, "..", "roster.html"), "utf8");
const rootRoster = readFileSync(
  join(here, "..", "..", "roster.html"), "utf8");

let fails = 0, n = 0;
const ok = (name, c, d = "") => {
  n++;
  console.log((c ? "PASS" : "FAIL") + " " + name +
    (d ? " " + d : ""));
  if (!c) fails++;
};
const count = (re) => (roster.match(re) || []).length;

// 1. No blocking dialog anywhere: native or in-page two-step.
ok("no confirm call", !/(^|[^.\w])confirm\s*\(/m.test(roster));
ok("no alert call", !/(^|[^.\w])alert\s*\(/m.test(roster));
ok("no prompt call", !/(^|[^.\w])prompt\s*\(/m.test(roster));
ok("no showModal", !roster.includes("showModal"));
ok("no alertdialog role", !roster.includes("alertdialog"));
ok("no confirmDialog helper", !roster.includes("confirmDialog"));
ok("no confirm bar", !roster.includes("confirmBar"));
ok("no reset panel/backdrop",
  !roster.includes("resetPanel") &&
  !roster.includes("resetBackdrop"));
ok("no inert background", !/\.inert\s*=\s*true/.test(roster));

// 2. Undo bar + staged Cancel infrastructure present.
ok("undo bar markup",
  roster.includes("id=\"undoBar\"") &&
  roster.includes("id=\"undoBarAction\"") &&
  roster.includes("id=\"undoBarCancel\""));
ok("showUndoBar defined + used",
  count(/showUndoBar\(/g) >= 15,
  "sites=" + count(/showUndoBar\(/g));
ok("showStagedBar defined + used (reset/signout/auto-end)",
  count(/showStagedBar\(/g) >= 4,
  "sites=" + count(/showStagedBar\(/g));
ok("staged bar has Cancel", roster.includes("Cancel stops it"));
ok("config snapshot/restore helpers",
  roster.includes("captureConfigSnapshot") &&
  roster.includes("restoreConfigSnapshot") &&
  roster.includes("armedUndoPatch"));

// 3. Every formerly two-step action now executes + offers Undo
//    (or staged Cancel where Undo cannot exist).
for (const [label, frag] of [
  ["delete undo", "Delete undone"],
  ["void recorded undo", "Void undone: record restored"],
  ["void pending undo", "Void undone: pending snapshot restored"],
  ["rename undo", "Rename undone"],
  ["joining undo", "Joining change undone"],
  ["end undo", "End undone"],
  ["abort undo", "Abort undone"],
  ["disarm undo", "Disarm undone"],
  ["countdown cancel undo", "Countdown restarted (Undo)"],
  ["pi close undo", "Experiment window reopened (Undo)"],
  ["pi reveal undo", "Reveal undone"],
  ["pi abort undo", "PI competition restored (Undo)"],
  ["retry shrink undo", "Rebuilt snapshot record swapped in"],
  ["adopt undo", "Adopt undone"],
  ["reset undo", "Reset undone"],
  ["reset staged cancel", "Reset cancelled"],
  ["signout staged cancel", "Sign out cancelled"],
  ["auto-end staged", "needsStaging"],
  ["results record restore", "writeResultsRecord"],
]) {
  ok(label, roster.includes(frag));
}

// 4. Console + wall zoom separate persisted, label = applied.
ok("wall zoom key kept",
  roster.includes("\"moeterm-board-zoom\""));
ok("console zoom key separate",
  roster.includes("\"moeterm-console-zoom\""));
ok("manual flag persisted per mode",
  roster.includes("-manual"));
ok("zoom label shows auto state",
  roster.includes("manualZoom ? \"\" : \" auto\""));
ok("zoom mode label console/wall",
  roster.includes("Console size") &&
  roster.includes("Wall size"));
ok("auto-fit not wall-gated",
  !roster.includes("if (!wallView() || manualZoom) return;"));
ok("console card geometry in fit",
  roster.includes("wallView() ? 440 : 340"));
ok("measured zero-scroll correction",
  roster.includes(
    "document.documentElement.scrollHeight > window.innerHeight"));

// 5. Persistent active unit/stage header chip.
ok("chip markup", roster.includes("id=\"activeUnitChip\""));
ok("chip updater", roster.includes("updateActiveUnitChip"));

// 6. Root roster.html kept in sync with the shipped build copy
//    (merged deploy tree overlays build/ over root).
ok("root roster in sync with build", rootRoster === roster);

console.log("mt003-trackc: " + (n - fails) + "/" + n + " PASS");
process.exit(fails ? 1 : 0);
