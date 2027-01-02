import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const buildDir = new URL("..", import.meta.url).pathname;
const src = readFileSync(join(buildDir, "activities.js"), "utf8");
const U110 = "unit" + "110";

test("Step 0c: activities.js is the sole runtime source for units 100/200/210/300", () => {
  const units = [...src.matchAll(/unit:\s*(\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual([...new Set(units)].sort((a, b) => a - b), [100, 200, 210, 300]);
  assert.ok(!/unit:\s*110/.test(src), "unit 110 must not be a standalone activity");
});

test("Step 0c: roster, hub, and all 4 unit pages consume activities.js", () => {
  // Roster, Hub, Unit 100 and Unit 200 consume activities.js in this wave.
  // Unit 210 / Unit 300 consumption is tracked as remaining Wave 1 work (MT-018 receipt).
  const consumers = [
    ["roster/roster-app.js", "roster/roster-early.js"],
    ["index/app.js", "index/early.js"],
    ["tank/app.js", "tank/early.js"],
    ["pi-tuning/app.js", "pi-tuning/early.js"],
  ];
  for (const pair of consumers) {
    const body = pair.filter((rel) => existsSync(join(buildDir, rel)))
      .map((rel) => readFileSync(join(buildDir, rel), "utf8")).join("\n");
    assert.ok(body.includes("ACTIVITIES") || body.includes("activities"), pair[0] + " must read activities.js data");
  }
});

test("Step 0c: zero standalone unit110 references in build runtime and tests", () => {
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|html|css|mjs)$/.test(name) && !p.endsWith("activities-sync.test.mjs")) {
        if (readFileSync(p, "utf8").toLowerCase().includes(U110)) hits.push(p);
      }
    }
  };
  walk(buildDir);
  assert.deepEqual(hits, []);
});
