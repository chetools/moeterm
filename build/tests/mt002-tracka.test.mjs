// MT-002 track A ratchet: run-end WHY+WHAT tips + wording pins for
// build/unit210.html. Static pins only (no DOM). Run:
//   node --test build/tests/mt002-tracka.test.mjs
// MT002_UNIT210_HTML overrides the page path (used to prove these
// pins FAIL on the pre-fix base from `git show`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const pagePath = process.env.MT002_UNIT210_HTML ||
  fileURLToPath(new URL("../unit210.html", import.meta.url));
const html = readFileSync(pagePath, "utf8") + readFileSync(fileURLToPath(new URL("../unit210/app.js", import.meta.url)), "utf8") + readFileSync(fileURLToPath(new URL("../unit210/early.js", import.meta.url)), "utf8") + readFileSync(fileURLToPath(new URL("../unit210/unit210.css", import.meta.url)), "utf8"); // MT-017 split: code moved to build/unit210/*

test("finished banner appends a computed biggest-loss tip", () => {
  assert.match(html, /function finishTip\(sc\)/);
  assert.match(html, /finishTip\(sc\)/);
  // Largest of the three losses is identified from the subscores.
  assert.match(html, /\["level", 500 - sc\.sL,/);
  assert.match(html, /\["temperature", 500 - sc\.sT,/);
  assert.match(html, /\["valve travel", sc\.pen,/);
  assert.match(html, /losses\.sort\(\(a, b\) => b\[1\] - a\[1\]\)/);
  assert.match(html, /Biggest loss: /);
  assert.match(html, /Next run: /);
});

test("each biggest-loss case gives its specific next-run move", () => {
  assert.match(html, /brake earlier on total feed: smaller hot\+cold moves together/);
  assert.match(html, /change the hot\/cold split, not total feed/);
  assert.match(html, /fewer, smaller valve moves/);
  // AUTO rounds get tuning moves, not valve moves.
  assert.match(html, /detune the level loop/);
  assert.match(html, /hot-cold split, not total feed: gentler TIC tuning/);
  assert.match(html, /fewer, smaller tuning changes cut valve travel/);
});

test("trip banner adds a what-next-time line per cause", () => {
  assert.match(html, /TRIP_TIPS\[game\.cause\]/);
  assert.match(html, /<b>Next time:<\/b>/);
  assert.match(html, /"overflow": "cut total feed earlier/);
  assert.match(html, /"trip-high": "raise the cold share earlier/);
  assert.match(html, /"trip-low": "raise the hot share earlier/);
});

test("wording: detuning outscores, soft IAE glossed at finish/standby", () => {
  assert.doesNotMatch(html, /can beat fighting/);
  assert.match(html, /Detuning outscores fighting/);
  const glosses = html.match(/error area \(soft IAE\)/gi) || [];
  assert.ok(glosses.length >= 2,
    "expected >=2 'error area (soft IAE)' glosses, got " + glosses.length);
});

test("SVG HV/OP label baselines keep >=28 units separation", () => {
  // Bbox-measured: HV text extends ~2.9 below baseline, OP text
  // ~16.0 above it, so 28 units baseline separation = ~9 units
  // bbox gap (>=4 px rendered even at the smallest finished-banner schematic scale, 1280x720 R2; base was 19, ~0 gap).
  const y = (re) => {
    const m = html.match(re);
    assert.ok(m, "label not found: " + re);
    return Number(m[1]);
  };
  const hv211 = y(/<text x="105" y="([\d.]+)"[^>]*>HV-211<\/text>/);
  const hotOp = y(/<text id="hotPctSvg" x="105" y="([\d.]+)"/);
  const hv212 = y(/<text x="315" y="([\d.]+)"[^>]*>HV-212<\/text>/);
  const coldOp = y(/<text id="coldPctSvg" x="315" y="([\d.]+)"/);
  assert.ok(hotOp - hv211 >= 28, `hot separation ${hotOp - hv211}`);
  assert.ok(coldOp - hv212 >= 28, `cold separation ${coldOp - hv212}`);
});
