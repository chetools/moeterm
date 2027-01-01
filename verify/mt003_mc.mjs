#!/usr/bin/env node
// MT-003 Track E — Monte Carlo player-archetype harness.
//
// Drives the ACTUAL JS cores in build/*-core.js headlessly (no Python
// port: the repo simulate.py files mirror older plants/schedules —
// root simulate.py still has ALPHA=5 and 95 s heats — so reusing them
// would measure a game students no longer play).
//
// Archetypes (per unit, all rounds of the unit played per run):
//   novice  — chaotic: long reaction delay (1.5-3 s wall), coarse
//             infrequent moves (every 2-4 s, quantized 5-10 %OP),
//             large noise, attention lapses, wild tuning choices.
//   median  — median Grade-12: reaction delay 0.5-1 s, moves every
//             0.8-1.5 s, proportional-ish manual control around an
//             imperfect steady-state estimate, modest noise, sane
//             tuning near defaults/IMC.
//   optimal — near-best known strategy/tuning, no delay, continuous
//             moves, +-5% jitter so the 200 runs are not 200 copies
//             of one run. Tunings from a factor sweep on the base
//             cores (2027-01-01): U100 Kc1.5 P / Kc1.5+tauI25 PI
//             (NOTE: tank-core comment claiming Kc~3.8 / Kc3+tauI20
//             optimal is stale — those score ~680/745 vs ~869/868),
//             U200 AUTOTUNE, U210 paired 2xKc/2xtauI and ratio
//             2.5xKc/1.5xtauI over defaults, U300 paired 2xKc/0.5xtauI,
//             decoupled defaults + exact measured matrix.
//
// Randomisation per run mirrors the console: U100 first-step delay
// 3-6 s, U110 event jitter +-2 s, U210/U300 step jitter +-4 s.
// Every run is seeded independently (hash of unit/archetype/index),
// so results are identical for any worker count.
//
// Compute honesty: CPU only. The cores are plain JS arithmetic; there
// is no GPU code path (no cuda/torch/cupy anywhere in the cores).
// Running this on the GPU host does not make it GPU compute.
//
// Usage: node verify/mt003_mc.mjs [--runs 200] [--seed 20270101]
//        [--workers 8] [--out harness/mt003_mc_results.json]
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { execSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

import * as tank from "../build/tank-core.js";
import * as u110 from "../build/unit110-core.js";
import * as pi from "../build/pi-tuning-core.js";
import * as u210 from "../build/unit210-core.js";
import * as u300 from "../build/unit300-core.js";

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---- seeded RNG ----------------------------------------------------
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i); h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
class Rng {
  constructor(seed) { this.f = mulberry32(seed); }
  u(lo, hi) { return lo + (hi - lo) * this.f(); }
  logu(lo, hi) { return Math.exp(this.u(Math.log(lo), Math.log(hi))); }
  gauss(sd) {
    const u = Math.max(this.f(), 1e-12), v = this.f();
    return sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  chance(p) { return this.f() < p; }
}

// Archetype human parameters (wall-seconds).
const HUMAN = {
  novice:  { delay: [1.5, 3.0], interval: [2.0, 4.0], quant: 5,
             noise: 6, lapse: 0.25 },
  median:  { delay: [0.5, 1.0], interval: [0.8, 1.5], quant: 1,
             noise: 1.5, lapse: 0.03 },
  optimal: { delay: [0, 0], interval: [0.05, 0.05], quant: 0,
             noise: 0, lapse: 0 },
};
function human(rng, arch) {
  const p = HUMAN[arch];
  return { delay: rng.u(...p.delay), interval: rng.u(...p.interval),
           quant: p.quant, noise: p.noise, lapse: p.lapse };
}
// MT-003 integrator: HUMAN delay/interval are WALL seconds. Units
// whose sim steps plant time faster than wall (U210 2.5x, U300 3x)
// must convert: a 1 wall-s reaction is 2.5/3 plant-s of plant
// evolution. Without this, compression would falsely flatter
// novice/median separation.
function humanPlant(rng, arch, timeScale) {
  const h = human(rng, arch);
  return { ...h, delay: h.delay * timeScale,
           interval: h.interval * timeScale };
}
const quantize = (v, q) => (q > 0 ? Math.round(v / q) * q : v);

// Delayed-perception snapshot buffer (sampled every sim step).
class Perception {
  constructor(delay) { this.delay = delay; this.buf = []; }
  push(t, snap) { this.buf.push([t, snap]); }
  at(t) {
    const want = t - this.delay;
    let s = this.buf[0][1];
    for (const [bt, bs] of this.buf) { if (bt <= want) s = bs; else break; }
    while (this.buf.length > 2 && this.buf[1][0] <= want) this.buf.shift();
    return s;
  }
}

// ---- Unit 100 (tank) ----------------------------------------------
function u100Manual(rng, arch, heat) {
  const stepDelay = rng.u(3, 6);
  const s = tank.createState(heat, stepDelay);
  const hum = human(rng, arch);
  const ssErr = arch === "novice" ? rng.u(0.6, 1.5)
              : arch === "median" ? rng.u(0.9, 1.1) : 1;
  const gain = arch === "novice" ? rng.u(1.5, 3)
             : arch === "median" ? rng.u(2.2, 3.2) : 0;
  const perc = new Perception(hum.delay);
  let nextAdj = 0, rate = 0;
  while (!s.finished && s.overflowT === null) {
    const sp = tank.spAt(heat, s.t, stepDelay);
    perc.push(s.t, { h: s.h, sp });
    if (s.t >= nextAdj - 1e-9) {
      nextAdj = s.t + hum.interval;
      if (!rng.chance(hum.lapse)) {
        const p = perc.at(s.t);
        let u;
        if (arch === "optimal") {
          // Feedback-linearising: pick a desired level rate, invert
          // the plant; lead the lagged valve by predicting ahead.
          const lead = heat === 4 ? 1.4 : 0;
          const ePred = p.sp - (p.h + rate * lead);
          const wantRate = clamp(0.85 * ePred, -7, 7);
          u = (100 / tank.ALPHA) *
              (wantRate + tank.BETA * Math.sqrt(Math.max(p.h, 0) / 100));
        } else {
          // Proportional + rate braking (median brakes, novice barely).
          const brake = arch === "median" ? 3.0 : 0.3;
          u = tank.uSteady(p.sp) * ssErr + gain * (p.sp - p.h) -
              brake * rate + rng.gauss(hum.noise);
        }
        const cap = arch === "median" ? 65 : 100;
        tank.setValve(s, clamp(quantize(u, hum.quant), 0, cap));
      }
    }
    const hBefore = s.h;
    tank.advance(s, 0.05);
    rate = 0.7 * rate + 0.3 * ((s.h - hBefore) / 0.05);
  }
  return { score: tank.score(s), finish: s.overflowT === null };
}
function u100Auto(rng, arch, heat) {
  let kc, tauI;
  if (arch === "novice") { kc = rng.logu(0.1, 25); tauI = rng.u(1, 30); }
  else if (arch === "median") { kc = rng.u(0.8, 1.8); tauI = rng.u(10, 30); }
  else if (heat === 2) { kc = 1.5 * rng.u(0.95, 1.05); tauI = 12; }
  else { kc = 1.5 * rng.u(0.95, 1.05); tauI = 25 * rng.u(0.95, 1.05); }
  const r = tank.simulateAutoRun({ heat, kc, tauI });
  return { score: r.score, finish: r.overflowT === null };
}
function runU100(rng, arch) {
  const rounds = [u100Manual(rng, arch, 1), u100Auto(rng, arch, 2),
                  u100Auto(rng, arch, 3), u100Manual(rng, arch, 4)];
  return aggregate(rounds);
}

// ---- Unit 110 ------------------------------------------------------
function u110Round(rng, arch, round) {
  const def = u110.roundDef(round);
  const events = def.events.map(([t, k]) => [t + rng.u(-2, 2), k]);
  const s = u110.createState(round, events);
  const hum = human(rng, arch);
  const ssErr = arch === "novice" ? rng.u(0.8, 1.25)
              : arch === "median" ? rng.u(0.95, 1.05) : 1;
  // Same plant as U100 manual (MT-003 parity), so same student
  // gain/braking model as u100Manual; the pre-parity gains
  // (novice 2.5-5, median 3-4.5, no braking) collapsed median
  // to ~244 on the faster plant -- an archetype artifact, not
  // a difficulty signal.
  const gain = arch === "novice" ? rng.u(1.5, 3)
             : arch === "median" ? rng.u(2.2, 3.2) : 0;
  const perc = new Perception(hum.delay);
  let nextAdj = 0, rate = 0;
  let bias = u110.HOLD_U * ssErr; // trimmed by experience, below
  while (!s.finished && s.overflowT === null) {
    perc.push(s.t, { h: s.h });
    if (s.t >= nextAdj - 1e-9) {
      nextAdj = s.t + hum.interval;
      if (!rng.chance(hum.lapse)) {
        const p = perc.at(s.t);
        let u;
        if (arch === "optimal") {
          // Feedforward on the (measured/known) drain + plant inverse
          // with lead for the actuator lag.
          const k = u110.kAt(s.events, s.t);
          const ePred = u110.SP - (p.h + rate * 1.2);
          const wantRate = clamp(0.5 * ePred, -4, 4);
          // MT-003 parity plant: dh/dt = 30*u/100 - 5.86*k*sqrt(h/100)
          // (old 2.93/SPEED form referenced a removed export).
          u = (100 / u110.PLANT_ALPHA) * (wantRate +
              k * u110.PLANT_BETA * Math.sqrt(Math.max(p.h, 0) / 100));
        } else {
          // Bias trim learning: persistent error nudges the baseline
          // valve the student returns to (manual integral action).
          const e = u110.SP - p.h;
          bias = clamp(bias + (arch === "median" ? 0.02 : 0.02) * e,
                       10, 90);
          u = bias + gain * e - (arch === "median" ? 3.0 : 0.3) * rate +
                rng.gauss(hum.noise);
        }
        u110.setValve(s, clamp(quantize(u, hum.quant), 0, 100));
      }
    }
    const hBefore = s.h;
    u110.advance(s, 0.05);
    rate = 0.7 * rate + 0.3 * ((s.h - hBefore) / 0.05);
  }
  return { score: u110.score(s), finish: s.overflowT === null };
}
function runU110(rng, arch) {
  return aggregate([u110Round(rng, arch, 1), u110Round(rng, arch, 2)]);
}

// ---- Unit 200 (PI tuning) ------------------------------------------
function runU200(rng, arch) {
  let kc, tauI;
  if (arch === "novice") { kc = rng.logu(0.05, 30); tauI = rng.logu(3, 180); }
  else if (arch === "median") { kc = rng.u(0.4, 1.3); tauI = rng.u(12, 60); }
  else { kc = pi.AUTOTUNE.kc * rng.u(0.95, 1.05);
         tauI = pi.AUTOTUNE.tauI * rng.u(0.95, 1.05); }
  const rounds = pi.PI_TESTS.map((test) => {
    const r = pi.simulatePiTest(test, kc, tauI);
    return { score: r.score, finish: r.overflowAt === null };
  });
  // Native scale: sum of both tests (max 2000), as the unit ranks.
  return { score: rounds.reduce((a, r) => a + r.score, 0),
           finish: rounds.every((r) => r.finish),
           rounds: rounds.map((r) => r.score),
           roundFinish: rounds.map((r) => r.finish) };
}

// ---- shared tuning-factor sampler (U210/U300 auto rounds) ----------
function tuningFactor(rng, arch, kind, optFactor = 1) {
  if (arch === "optimal") return optFactor * rng.u(0.95, 1.05);
  if (arch === "median")
    return kind === "kc" ? rng.u(0.7, 1.4) : rng.u(0.7, 1.5);
  return kind === "kc" ? rng.logu(0.2, 5) : rng.logu(0.25, 4);
}

// ---- Unit 210 ------------------------------------------------------
function u210Manual(rng, arch, jitter) {
  const g = u210.createState(1, jitter);
  const hum = humanPlant(rng, arch, u210.TIME_SCALE);
  const ssErr = arch === "novice" ? rng.u(0.75, 1.3)
              : arch === "median" ? rng.u(0.92, 1.08) : 1;
  const gainL = arch === "novice" ? rng.u(5, 10)
              : arch === "median" ? rng.u(2, 3.5) : 0;
  const gainT = arch === "novice" ? rng.u(0.02, 0.05)
              : arch === "median" ? rng.u(0.008, 0.016) : 0;
  const perc = new Perception(hum.delay);
  let nextAdj = 0;
  while (!g.done) {
    const sp = u210.spAt(g.sched, g.t);
    perc.push(g.t, { h: g.h, T: g.T, sp });
    if (g.t >= nextAdj - 1e-9) {
      nextAdj = g.t + hum.interval;
      if (!rng.chance(hum.lapse)) {
        const p = perc.at(g.t);
        let S, x;
        if (arch === "optimal") {
          const wantRate = clamp(0.18 * (p.sp.h - p.h), -1.2, 1.2);
          S = (wantRate + 5 * Math.sqrt(Math.max(p.h, 0) / 50)) / 0.05;
          x = clamp((p.sp.T - 20) / 60 + 0.02 * (p.sp.T - p.T), 0.03, 0.97);
        } else {
          S = 100 * Math.sqrt(p.sp.h / 50) * ssErr + gainL * (p.sp.h - p.h);
          x = clamp((p.sp.T - 20) / 60 + gainT * (p.sp.T - p.T), 0.03, 0.97);
        }
        g.uhT = clamp(quantize(S * x + rng.gauss(hum.noise), hum.quant), 0, 100);
        g.ucT = clamp(quantize(S * (1 - x) + rng.gauss(hum.noise), hum.quant), 0, 100);
      }
    }
    u210.stepGame(g, u210.DT);
  }
  return { score: u210.scores(g).total, finish: !g.cause };
}
function u210Auto(rng, arch, heat, jitter) {
  const g = u210.createState(heat, jitter);
  const tun = u210.TUNING[heat];
  const opt = heat === 2 ? { kc: 2, tau: 2 } : { kc: 2.5, tau: 1.5 };
  for (const loop of ["tic", "lic"]) {
    const d = tun[loop];
    g[loop].setTuning(
      clamp(d.kc * tuningFactor(rng, arch, "kc", opt.kc), d.kcMin, d.kcMax),
      clamp(d.tauI * tuningFactor(rng, arch, "tau", opt.tau),
            d.tauMin, d.tauMax));
  }
  while (!g.done) u210.stepGame(g, u210.DT);
  return { score: u210.scores(g).total, finish: !g.cause };
}
function runU210(rng, arch) {
  const jitter = () => [0, 1, 2, 3].map(() => rng.u(-4, 4));
  return aggregate([u210Manual(rng, arch, jitter()),
                    u210Auto(rng, arch, 2, jitter()),
                    u210Auto(rng, arch, 3, jitter())]);
}

// ---- Unit 300 ------------------------------------------------------
const K_TRUE = [[-0.20, 0.18], [-0.15, 0.22]];
const K_FALLBACK = [[-0.22, 0.05], [-0.05, 0.22]];
function kinv(m) {
  const det = m[0][0] * m[1][1] - m[0][1] * m[1][0];
  return [[m[1][1] / det, -m[0][1] / det], [-m[1][0] / det, m[0][0] / det]];
}
function u300Manual(rng, arch, jitter) {
  const g = u300.createState(1, jitter);
  const hum = humanPlant(rng, arch, u300.CORE_TIME_SCALE);
  const perc = new Perception(hum.delay);
  let nextAdj = 0;
  while (!g.done) {
    perc.push(g.t, { top: g.plant.top, bot: g.plant.bot, sp: [...g.sp] });
    if (g.t >= nextAdj - 1e-9) {
      nextAdj = g.t + hum.interval;
      if (!rng.chance(hum.lapse)) {
        const p = perc.at(g.t);
        const e = [p.sp[0] - p.top, p.sp[1] - p.bot];
        let dem;
        if (arch === "novice") {
          // Single-loop intuition only; coupling ignored (the lesson).
          dem = [35 - rng.u(3, 6) * e[0], 38 + rng.u(3, 6) * e[1]];
        } else {
          // Steady-state feedforward from a gain matrix (exact for
          // optimal, the rough fallback matrix for median) plus
          // decoupled proportional feedback through its inverse.
          const m = arch === "optimal" ? K_TRUE : K_FALLBACK;
          const inv = kinv(m);
          const fb = arch === "optimal" ? 1.2 : 0.7;
          const want = [p.sp[0] - 76 + fb * e[0], p.sp[1] - 104 + fb * e[1]];
          dem = [35 + inv[0][0] * want[0] + inv[0][1] * want[1],
                 38 + inv[1][0] * want[0] + inv[1][1] * want[1]];
        }
        g.manDem = dem.map((v) =>
          clamp(quantize(v + rng.gauss(hum.noise), hum.quant), 0, 100));
      }
    }
    u300.stepGame(g, u300.CORE_DT);
  }
  return { score: u300.scores(g).total, finish: !g.cause };
}
function u300Auto(rng, arch, heat, jitter) {
  let opts = {};
  if (heat === 3) {
    const err = arch === "optimal" ? 0.005 : arch === "median" ? 0.03 : 0.10;
    const matrix = arch === "novice" && rng.chance(0.5)
      ? K_FALLBACK.map((row) => [...row])
      : K_TRUE.map((row) => row.map((v) => v + rng.gauss(err)));
    opts = { matrix, matrixSource: "MEASURED" };
  }
  const g = u300.createState(heat, jitter, opts);
  const defaults = heat === 2 ? [[5.0, 18], [5.3, 22]]
                              : [[0.80, 20], [0.80, 20]];
  const opt = heat === 2 ? { kc: 2, tau: 0.5 } : { kc: 1, tau: 1 };
  g.loops.forEach((loop, i) => {
    loop.setTuning(defaults[i][0] * tuningFactor(rng, arch, "kc", opt.kc),
                   defaults[i][1] * tuningFactor(rng, arch, "tau", opt.tau));
  });
  while (!g.done) u300.stepGame(g, u300.CORE_DT);
  return { score: u300.scores(g).total, finish: !g.cause };
}
function runU300(rng, arch) {
  const jitter = () => [0, 1, 2].map(() => rng.u(-4, 4));
  return aggregate([u300Manual(rng, arch, jitter()),
                    u300Auto(rng, arch, 2, jitter()),
                    u300Auto(rng, arch, 3, jitter())]);
}

function aggregate(rounds) {
  return { score: rounds.reduce((a, r) => a + r.score, 0) / rounds.length,
           finish: rounds.every((r) => r.finish),
           rounds: rounds.map((r) => r.score),
           roundFinish: rounds.map((r) => r.finish) };
}

const UNITS = {
  U100: { run: runU100, scoreMax: 1000,
          wallClockS: [1, 2, 3, 4].reduce((a, h) => a + tank.HEATS[h].duration, 0),
          wallNote: "sum of 4 round durations (45+60+60+45)" },
  U110: { run: runU110, scoreMax: 1000,
          wallClockS: u110.ROUNDS[1].duration + u110.ROUNDS[2].duration,
          wallNote: "sum of 2 round durations (45+45)" },
  U200: { run: runU200, scoreMax: 2000,
          wallClockS: pi.PI_TESTS.reduce((a, t) => a + t.duration, 0),
          wallNote: "sum of 2 test horizons (90+90 sim-s; played back " +
                    "at 4x = 45 s viewing; experiment time itself is " +
                    "instructor-paced, not core-fixed)" },
  U210: { run: runU210, scoreMax: 1000,
          wallClockS: 3 * u210.WALL_DUR, plantClockS: 3 * u210.DUR,
          timeScale: u210.TIME_SCALE,
          wallNote: "3 rounds x 44 wall s (110 plant s at 2.5x)" },
  U300: { run: runU300, scoreMax: 1000,
          wallClockS: 3 * u300.CORE_WALL_DUR,
          plantClockS: 3 * u300.CORE_DUR,
          timeScale: u300.CORE_TIME_SCALE,
          wallNote: "3 rounds x 43.3 wall s (130 plant s at 3x; " +
                    "excludes step-test activity)" },
};
const ARCHETYPES = ["novice", "median", "optimal"];

function runShard({ unit, arch, start, count, baseSeed }) {
  const out = [];
  for (let i = start; i < start + count; i++) {
    const rng = new Rng(hashSeed(`${baseSeed}:${unit}:${arch}:${i}`));
    const r = UNITS[unit].run(rng, arch);
    out.push({ i, score: r.score, finish: r.finish, rounds: r.rounds,
               roundFinish: r.roundFinish });
  }
  return out;
}

if (!isMainThread) {
  parentPort.on("message", (msg) => {
    parentPort.postMessage({ id: msg.id, results: runShard(msg) });
  });
} else {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : dflt;
  };
  const runs = Number(opt("--runs", 200));
  const baseSeed = Number(opt("--seed", 20270101));
  const nWorkers = Math.max(1, Math.min(Number(opt("--workers", 8)),
                                        os.cpus().length));
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const outPath = resolve(repoRoot, opt("--out",
                                        "harness/mt003_mc_results.json"));

  // Shard into ~25-run chunks across a worker pool.
  const shards = [];
  for (const unit of Object.keys(UNITS))
    for (const arch of ARCHETYPES)
      for (let s = 0; s < runs; s += 25)
        shards.push({ unit, arch, start: s,
                      count: Math.min(25, runs - s), baseSeed });
  const t0 = Date.now();
  const collected = new Map(); // unit:arch -> results[]
  await new Promise((resolvePromise, reject) => {
    let next = 0, done = 0;
    const workers = [];
    const dispatch = (w) => {
      if (next >= shards.length) { w.terminate(); return; }
      const id = next++;
      w.postMessage({ id, ...shards[id] });
    };
    for (let i = 0; i < nWorkers; i++) {
      const w = new Worker(fileURLToPath(import.meta.url));
      workers.push(w);
      w.on("message", ({ id, results }) => {
        const sh = shards[id];
        const key = `${sh.unit}:${sh.arch}`;
        if (!collected.has(key)) collected.set(key, []);
        collected.get(key).push(...results);
        if (++done === shards.length) {
          for (const ww of workers) ww.terminate();
          resolvePromise();
        } else dispatch(w);
      });
      w.on("error", reject);
      dispatch(w);
    }
  });
  const runtimeS = (Date.now() - t0) / 1000;

  const pct = (sorted, q) =>
    sorted[Math.min(sorted.length - 1,
                    Math.max(0, Math.floor(q * sorted.length)))];
  const r1 = (v) => Math.round(v * 10) / 10;
  const units = {};
  for (const [unit, def] of Object.entries(UNITS)) {
    units[unit] = { score_max: def.scoreMax,
                    wall_clock_s: Math.round(def.wallClockS * 10) / 10,
                    plant_clock_s: def.plantClockS ?? def.wallClockS,
                    time_scale: def.timeScale ?? 1,
                    wall_clock_note: def.wallNote, archetypes: {} };
    for (const arch of ARCHETYPES) {
      const rs = collected.get(`${unit}:${arch}`)
        .sort((a, b) => a.i - b.i);
      const scores = rs.map((r) => r.score).sort((a, b) => a - b);
      const nRounds = rs[0].rounds.length;
      units[unit].archetypes[arch] = {
        n: rs.length,
        median: r1(pct(scores, 0.5)),
        p10: r1(pct(scores, 0.1)),
        p90: r1(pct(scores, 0.9)),
        mean: r1(scores.reduce((a, b) => a + b, 0) / scores.length),
        finish_rate: Math.round(1000 *
          rs.filter((r) => r.finish).length / rs.length) / 1000,
        round_medians: Array.from({ length: nRounds }, (_, k) =>
          r1(pct(rs.map((r) => r.rounds[k]).sort((a, b) => a - b), 0.5))),
        round_finish_rates: Array.from({ length: nRounds }, (_, k) =>
          Math.round(1000 * rs.filter((r) => r.roundFinish[k]).length /
                     rs.length) / 1000),
      };
    }
    const optArch = units[unit].archetypes.optimal;
    units[unit].unwinnable_check = {
      optimal_finish_rate: optArch.finish_rate,
      optimal_median_frac_of_max:
        Math.round(1000 * optArch.median / def.scoreMax) / 1000,
      pass: optArch.finish_rate >= 0.95 &&
            optArch.median >= 0.6 * def.scoreMax,
    };
  }

  let gitHead = null;
  try {
    gitHead = execSync("git rev-parse HEAD", { cwd: repoRoot })
      .toString().trim();
  } catch { /* results still valid without it */ }

  const report = {
    generated_by: "verify/mt003_mc.mjs",
    git_head: gitHead,
    base_seed: baseSeed,
    runs_per_unit_archetype: runs,
    workers: nWorkers,
    runtime_s: Math.round(runtimeS * 100) / 100,
    host: os.hostname(),
    gpu_name: process.env.MT003_GPU || null,
    compute: "CPU only (node worker_threads driving build/*-core.js); " +
             "cores contain no GPU code path — GPU presence on the " +
             "host is not GPU compute",
    score_note: "U100/U110/U210/U300: mean of round scores (max 1000). " +
                "U200: sum of both PI tests (max 2000), native ranking scale.",
    finish_note: "finish = no overflow/trip in any round of the unit",
    human_time_note: "archetype reaction delay/move interval are " +
      "wall seconds, converted to plant seconds (x time_scale) " +
      "for U210/U300 manual rounds",
    units,
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");

  console.log(`runtime ${report.runtime_s}s  workers ${nWorkers}  ` +
              `runs/unit/arch ${runs}`);
  for (const [unit, u] of Object.entries(units)) {
    const a = u.archetypes;
    console.log(`${unit} wall=${u.wall_clock_s}s max=${u.score_max} ` +
      `novice med=${a.novice.median} fin=${a.novice.finish_rate} | ` +
      `median med=${a.median.median} fin=${a.median.finish_rate} | ` +
      `optimal med=${a.optimal.median} fin=${a.optimal.finish_rate} | ` +
      `unwinnable_pass=${u.unwinnable_check.pass}`);
  }
  console.log(`wrote ${outPath}`);
}
