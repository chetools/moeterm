// MT-003 Track D ratchet (FORK-4 [4A]): explicit ?test=1 hook on
// tank / unit110 / hub (build + root). Both directions:
//  (a) hook present and enables offline/practice manual control;
//  (b) gated on exactly test=1, normal student flow unchanged
//      (RUNNING + registered still required without the param,
//      reporting/save suppression only under the hook).
// Static pins; behavioural proof is the Playwright port-5323 run
// recorded in the MT-003 D return. Run:
//   node --test build/tests/mt003-trackd.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, p), "utf8");
const tank = read("../tank.html") + read("../tank/app.js") + read("../tank/early.js");
const u110 = read("../unit110.html");
const hub = read("../index.html") + read("../index/app.js") + read("../index/early.js") + read("../index/index.css"); // MT-017 split: hub code moved to build/index/*
const root = read("../../index.html");
const pages = { tank, u110, hub, root };

const HOOK =
  'const MT003_TEST = new URLSearchParams(location.search).get("test") === "1";';

test("hook present, exact-value gated, on all four pages", () => {
  for (const [name, src] of Object.entries(pages)) {
    assert.ok(src.includes(HOOK), `${name}: exact ?test=1 hook`);
    assert.ok(src.includes("window.__mt003Test = MT003_TEST;"),
      `${name}: observable flag`);
    // No loose truthiness / hard-coded enablement anywhere.
    assert.ok(!/MT003_TEST\s*=\s*true/.test(src), `${name}: not hard-coded`);
    assert.ok(!/get\("test"\)\s*(\)|&&|\|\|)/.test(
      src.replace(HOOK, "")), `${name}: no ungated test param use`);
    assert.ok(!src.includes('get("test") !=='), `${name}: no inverted gate`);
  }
});

for (const [name, src, auto] of [["tank", tank, true], ["unit110", u110, false]]) {
  test(`${name}: ?test=1 enables manual valve offline/practice`, () => {
    assert.ok(src.includes(auto
      ? "(MT003_TEST && state && !isAutoHeat(state.heat) &&"
      : "(MT003_TEST && state && state.overflowT === null &&"),
      "controlsLive test branch");
    assert.ok(src.includes("if (!MT003_TEST && (removed || spectator"),
      "guard banner bypassed only under hook");
    assert.ok(src.includes("advanceWithHistory(Math.min(") &&
      src.includes("heatDef(state.heat).duration, state.t + 0.05"),
      "local tick advance in practice");
    assert.ok(src.includes('phase !== "RUNNING"'),
      "practice advance does not fight the class clock");
  });

  test(`${name}: without param student flow unchanged; test never reports/saves`, () => {
    // Normal branch intact: RUNNING + registered + clock gates.
    assert.ok(src.includes('(phase === "RUNNING" && state &&'),
      "normal controlsLive branch preserved");
    assert.ok(src.includes("!state.finished && registered && !spectator && !removed &&"),
      "registration gate preserved");
    assert.ok(src.includes("clockReady() && !clockAhead());"),
      "clock gate preserved");
    // Practice isolation under the hook.
    assert.ok(src.includes("MT003_TEST || spectator ||"),
      "reporting suppressed in test mode");
    assert.ok(src.includes("if (MT003_TEST) return; // MT-003 D: practice never overwrites"),
      "save suppressed in test mode");
    assert.ok(src.includes("if (!MT003_TEST && !disarmReturning &&"),
      "disarm redirect suppressed only in test mode");
    assert.ok(src.includes("if (removed && !MT003_TEST)"),
      "removed early-return preserved without param");
  });
}

test("hub: ?test=1 practice bypass, propagated, gated", () => {
  assert.ok(hub.includes(
    'if (MT003_TEST && activity.page) return "ready";'),
    "locked activities openable in test mode");
  assert.ok(hub.includes('(MT003_TEST ? "&test=1" : "")'),
    "hook propagated to activity page only in test mode");
  assert.ok(hub.includes("if (MT003_TEST && !next)"),
    "identity panel kept without joining only in test mode");
  // Normal flow pins: locked is still the default fall-through and
  // auto-navigation still requires an armed/running round state.
  assert.ok(hub.includes('return "locked";'), "locked default preserved");
  assert.ok(hub.includes(
    '["armed","countdown","running","experiment","submit","reveal","rematch"]'),
    "maybeNavigate round-state gate preserved");
});

test("root index: ?test=1 practice bypass, gated", () => {
  assert.ok(root.includes("if (MT003_TEST) { // MT-003 D: practice bypass"),
    "practice panel shown in test mode");
  assert.ok(root.includes('document.getElementById("demoLink").href += "&test=1";'),
    "hook propagated to practice activity");
  assert.ok(root.includes("const open = MT003_TEST || joining.mode"),
    "join controls enabled only via hook or open joining");
  assert.ok(root.includes("if (MT003_TEST && !next) return;"),
    "showIdentity guard gated on hook");
  assert.ok(root.includes('"Joining is closed"'),
    "closed-joining student flow preserved");
});
