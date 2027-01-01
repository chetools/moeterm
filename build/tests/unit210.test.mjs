// Unit 210 core tests (shipped core). Run: node build/tests/unit210.test.mjs
import * as U from "../unit210-core.js";
let fails = 0, n = 0;
const ok = (name, c, d = "") => { n++; console.log((c ? "PASS" : "FAIL") + " " + name + " " + d); if (!c) fails++; };
const run = (heat, fn, jitter = [0,0,0,0]) => {
  const g = U.createState(heat, jitter);
  while (!g.done) { if (fn) fn(g); U.stepGame(g, U.DT); }
  return g;
};
ok("schedule H1 rebound", JSON.stringify(U.HEATS[1].sched) ===
  JSON.stringify([[0,50,50],[6,50,61],[36,68,61],[66,55,43],[92,62,50]]));
ok("schedule H2=H3 rebound", JSON.stringify(U.HEATS[2].sched) ===
  JSON.stringify([[0,50,50],[6,50,62],[36,70,62],[66,55,44],[92,62,51]]) &&
  JSON.stringify(U.HEATS[3].sched) === JSON.stringify(U.HEATS[2].sched));
let g = run(1), s = U.scores(g);
// MT-003 ambient loss: do-nothing 177.4 -> ~170.3 (softT 756 -> ~767.8;
// tank drifts ~0.5 C below the 50/50 equilibrium toward room temp).
ok("do-nothing ~170.3 with ambient loss", Math.abs(s.total - 170.35) < 0.05 &&
  Math.abs(g.softL - 738) < 1e-9 && Math.abs(g.softT - 767.76) < 0.05, JSON.stringify(s));
ok("do-nothing award-ineligible", U.settleMetric(g) === null &&
  U.overshootMetric(g) === null && !U.smoothestQualifies(g));
g = run(2); s = U.scores(g);
ok("paired default nominal ~392.2 (ambient)", Math.abs(s.total - 392.2) < 1.5, s.total.toFixed(2));
g = run(3); s = U.scores(g);
ok("ratio default nominal ~611.3 (ambient)", Math.abs(s.total - 611.3) < 1.5, s.total.toFixed(2));
ok("ratio beats paired by >180", U.scores(run(3)).total - U.scores(run(2)).total > 180);
g = run(1, (g) => { if (g.t >= 6) { g.uhT = 100; g.ucT = 50; } });
ok("hot-only overflows", g.cause === "overflow", g.cause + " @" + g.survived.toFixed(1));
g = run(1, (g) => { g.uhT = 0; g.ucT = 100; });
ok("full cold fails", !!g.cause, g.cause);
for (const [bias, kc, ti, e, intE] of [[50,2.8,18,12,300],[50,2.2,36,-20,-500],[100,2.2,36,20,900]]) {
  const pi = U.makePI(bias, kc, ti, 0, bias === 100 ? 200 : 100);
  pi.intE = intE; pi.step(e, 0.05); const before = pi.raw;
  pi.setTuning(kc * 2.7, ti * 0.4);
  ok("bumpless bias" + bias, Math.abs(pi.raw - before) < 1e-9);
}
{ const pi = U.makePI(50, 2.8, 18, 0, 100); pi.step(0, 0.05); pi.setTuning(10, 5);
  ok("Kc not a valve", pi.op === 50); }
g = run(3, (g) => { g.lic.setTuning(8, 8); g.tic.setTuning(10, 5); });
ok("ratio valves bounded", g.uh <= 100.001 && g.uc <= 100.001);
g = run(2, null, [4,-4,4,-4]);
ok("jitter finishes", g.done && !g.cause && g.t === 110); // 110 plant-s = 44 wall-s (MT-003)
ok("validJitter clamps", JSON.stringify(U.validJitter({j0:99,j1:-99,j2:1.5,j3:"x"})) === "[4,-4,1.5,0]");
ok("validJitter fallback", JSON.stringify(U.validJitter(null)) === "[0,0,0,0]");
// late entry: t=92 ceiling 267 (spec S7 worked example, nominal)
{ const c = U.lateEntryCharge(1, 92, [0,0,0,0]);
  const ceil = Math.max(0, 500 - 0.5 * c.softL) + Math.max(0, 500 - 0.6 * c.softT);
  ok("late-join t92 ceiling ~267", Math.abs(ceil - 267) < 2, ceil.toFixed(1));
  const g2 = U.createState(1); U.applyLateEntry(g2, 92);
  ok("applyLateEntry charges", g2.joinedElapsed === 92 && g2.softL > 0 && g2.t === 92); }
// metrics: no sentinels, bounded, cause casing
g = run(1); const m = U.metrics(g);
ok("metrics no -1 sentinel", m.settleTime === U.NO_SETTLE && m.overshoot === U.NO_OVERSHOOT);
ok("metrics cause none", m.cause === "none" && m.survived === 110);
ok("metrics score recomputes", Math.abs(U.recomputeScore(m).score - m.score) < 0.05);
g = run(3, (g) => { g.lic.setTuning(4, 24); g.tic.setTuning(4.5, 12); });
ok("ratio tuned settles rebound", U.settleMetric(g) !== null && U.settleMetric(g) + 5 <= 18,
  "settle=" + U.settleMetric(g));
ok("ratio tuned overshoot qualifies", U.overshootMetric(g) !== null && U.overshootMetric(g) < 0.3);
ok("ratio tuned smoothest qualifies", U.smoothestQualifies(g));
const m3 = U.metrics(g);
ok("metrics H3 tunings+S/x", m3.kcT === 4.5 && m3.kcL === 4 && m3.feedS > 0 && m3.hotFrac > 0);
// serialize/restore round-trip mid-round incl PI integral
{ const g1 = U.createState(2, [1,-2,3,0]); U.advanceTo(g1, 47.35);
  const g2 = U.restore(JSON.parse(JSON.stringify(U.serialize(g1))));
  U.advanceTo(g1, 110); U.advanceTo(g2, 110);
  ok("restore parity", Math.abs(U.scores(g1).total - U.scores(g2).total) < 1e-9 &&
    g1.cause === g2.cause, U.scores(g1).total.toFixed(3) + "/" + U.scores(g2).total.toFixed(3)); }
// rank tuple scalar: finisher > failure even if failure subscores high
{ const gf = run(1); const gx = run(1, (g) => { if (g.t >= 6) { g.uhT = 100; g.ucT = 50; } });
  ok("rank finisher>failure", U.rankValue(gf) > U.rankValue(gx)); }
console.log(fails ? fails + " FAILURES" : `ALL PASS (${n})`);
process.exit(fails ? 1 : 0);
