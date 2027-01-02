// MoeTerm Unit 210 — blending tank dynamics/scoring/metrics.
// Pure, DOM-free. Frozen spec: moeterm-unit210/UNIT210-SPEC.md
// (schedule-density amendment 2026-12-28: rebound final segment).
// Semantics identical to practice build core + simulate.py:
// midpoint SP, controller on pre-step PV, pure-S actuator lag
// (3x0.55 s lags -> 10%/s stem slew), post-step soft-IAE charge,
// failure-step charged then stop. Travel = stem movement both
// valves (calibration definition; spec S4 wording amended).
export const DUR = 110, DT = 0.05, SLEW = 10, LAG_TAU = 0.55;
// MT-003 FORK-1 [1B] compression: DUR is PLANT (sim) seconds and all
// dynamics/schedules/scoring stay in plant time, unchanged. The page
// advances the plant clock TIME_SCALE x wall clock, so a round takes
// WALL_DUR = 110/2.5 = 44 wall seconds (was 110). Scoring integrals
// are per plant-second, so no score constant rescales; the only
// wall-dependent constants are input repeat rate and late-entry
// conversion, handled in unit210.html (joinedElapsed is plant-s:
// the 10 plant-s award-late line is now ~4 wall-s).
export const TIME_SCALE = 2.5, WALL_DUR = DUR / TIME_SCALE;
export const wallToSim = (wallS) => wallS * TIME_SCALE;
export const simToWall = (simS) => simS / TIME_SCALE;
// P2-3 ambient heat loss: tank loses heat to the room (25 C) at
// K_AMB per plant-second at 50% level, scaling as 50/h (same wall
// area, less inventory -> faster temperature decay when level is
// low). At 50 C / 50% this is -0.0012*25 = -0.030 C per plant-s,
// a ~0.54 C steady-state offset the feed split must cover (small
// vs the +-1 C band, but no longer zero); at zero feed a 60 C tank
// at 50% decays to ~55.6 C over the 110 plant-s round instead of
// freezing at 60 C forever.
export const T_AMB = 25, K_AMB = 0.0012;
export const A_L = 0.50, A_T = 0.60, TRAVEL_PTS = 0.05;
export const BAND_L = 2, BAND_T = 1;
export const TRIP_LO = 35, TRIP_HI = 70;
export const HEATS = {
  1: { heat: 1, mode: "MANUAL",
       sched: [[0,50,50],[6,50,61],[36,68,61],[66,55,43],[92,62,50]] },
  2: { heat: 2, mode: "MANUAL TRANSFORMED",
       sched: [[0,50,50],[6,50,62],[36,70,62],[66,55,44],[92,62,51]] },
  3: { heat: 3, mode: "AUTO RATIO",
       sched: [[0,50,50],[6,50,62],[36,70,62],[66,55,44],[92,62,51]] },
};
// AUTO tuning defaults + slider ranges (single source for both
// pages' control builders and standby text; spec section 5).
export const TUNING = {
  2: { tic: { kc: 2.8, tauI: 18, kcMin: 0.2, kcMax: 20, tauMin: 5, tauMax: 120 },
       lic: { kc: 2.2, tauI: 36, kcMin: 0.2, kcMax: 20, tauMin: 8, tauMax: 150 } },
  3: { lic: { kc: 2.2, tauI: 36, kcMin: 0.2, kcMax: 20, tauMin: 8, tauMax: 150 },
       tic: { kc: 2.5, tauI: 18, kcMin: 0.2, kcMax: 20, tauMin: 5, tauMax: 120 } },
};
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const heatDef = (n) => {
  const d = HEATS[n]; if (!d) throw new Error(`unknown round ${n}`); return d;
};
export function spAt(sched, t) {
  let s = sched[0];
  for (const e of sched) if (t >= e[0]) s = e;
  return { h: s[1], T: s[2] };
}
// Jitter: 4 step-instant offsets, each +-4 s. Console writes them at
// Start as config map {j0..j3} (flat scalars, rules-friendly; Rounds
// 2/3 share the drawn instants via console reuse). Validate/clamp.
export function validJitter(raw) {
  let list = null;
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === "object")
    list = [0,1,2,3].map((i) => raw["j" + i]);
  if (!list || list.length !== 4) return [0,0,0,0];
  return list.map((v) => clamp(Number.isFinite(+v) ? +v : 0, -4, 4));
}
// Config map values must be strings (rules $item validate).
export const jitterToConfig = (j) =>
  Object.fromEntries(validJitter(j).map((v, i) => ["j" + i, v.toFixed(3)]));

export function makePI(bias, Kc, tauI, lo, hi) {
  return { bias, Kc, tauI, lo, hi, intE: 0, P: 0, I: 0,
    op: bias, raw: bias, sat: false, frozen: false, e: 0,
    step(e, dt, freeze) {
      this.e = e; this.P = this.Kc * e; this.I = this.Kc * this.intE / this.tauI;
      this.raw = this.bias + this.P + this.I;
      this.op = clamp(this.raw, this.lo, this.hi);
      this.sat = this.op !== this.raw;
      this.frozen = !!freeze || (this.sat && ((e > 0) === (this.raw > this.hi)));
      if (!this.frozen) this.intE += e * dt;
      const cmd = this.op;
      this.I = this.Kc * this.intE / this.tauI;
      this.raw = this.bias + this.P + this.I;
      this.op = clamp(this.raw, this.lo, this.hi);
      this.sat = this.op !== this.raw;
      return cmd;
    },
    setTuning(Kc, tauI) { // bumpless: raw OP continuous at current e
      const rawBefore = this.bias + this.Kc * (this.e + this.intE / this.tauI);
      this.Kc = Kc; this.tauI = tauI;
      this.intE = tauI * ((rawBefore - this.bias) / Kc - this.e);
      this.P = Kc * this.e; this.I = Kc * this.intE / tauI;
      this.raw = rawBefore;
      this.op = clamp(rawBefore, this.lo, this.hi);
      this.sat = this.op !== rawBefore;
      return this.op;
    } };
}

export function createState(heat, rawJitter) {
  const def = heatDef(heat), jitter = validJitter(rawJitter);
  const sched = def.sched.map((s, i) =>
    [s[0] + (i > 0 ? jitter[i - 1] : 0), s[1], s[2]]);
  const g = { heat, mode: def.mode, sched, jitter, duration: DUR,
    t: 0, h: 50, T: 50, uh: 50, uc: 50, uhT: 50, ucT: 50, ah: 50, ac: 50,
    travel: 0, softL: 0, softT: 0, rawL: 0, rawT: 0,
    cause: null, done: false, survived: 0, allocSat: false, S: 100, x: 50,
    Salloc: 100, peakH: 50, peakT: 50, lowT: 50, amber: false,
    tic: null, lic: null, xh: [50,50,50], xc: [50,50,50],
    segReached: sched.map(() => false),
    segOver: sched.map(() => [0,0]),
    finalInBandSince: null, settleTime: null, settledAtEnd: false,
    joinedElapsed: 0, lateChargeL: 0, lateChargeT: 0,
    entryWallMs: null, entryProvisional: false };
  if (heat === 2) { g.manS = 100; g.manX = 50; } /* MT-007: R2 manual transformed demands (total feed S, hot fraction x percent) */
  if (heat === 3) { g.lic = makePI(100, 2.2, 36, 0, 200); g.tic = makePI(50, 2.5, 18, 5, 95); }
  return g;
}

export function stepGame(g, dt) {
  if (g.done) return g;
  const sp = spAt(g.sched, g.t + dt / 2);
  let uhT, ucT;
  if (g.heat === 1) { uhT = g.uhT; ucT = g.ucT; }
  else if (g.heat === 2) {
    /* MT-007: student sets total feed S and hot fraction x directly;
       allocation maps them to the physical valves HV-211/HV-212 with
       the same allocation limit as Round 3, then lag + slew animate
       the stems below. */
    g.S = clamp(Number.isFinite(g.manS) ? g.manS : 100, 0, 200);
    g.x = clamp(Number.isFinite(g.manX) ? g.manX : 50, 5, 95);
    const xf2 = g.x / 100, Sa2 = Math.min(g.S, 100 / xf2, 100 / (1 - xf2));
    g.allocSat = Sa2 < g.S - 1e-9; g.Salloc = Sa2;
    uhT = Sa2 * xf2; ucT = Sa2 * (1 - xf2);
  } else {
    g.S = g.lic.step(sp.h - g.h, dt, g.allocSat && sp.h > g.h);
    g.x = g.tic.step(sp.T - g.T, dt);
    const xf = g.x / 100, Sa = Math.min(g.S, 100 / xf, 100 / (1 - xf));
    g.allocSat = Sa < g.S - 1e-9; g.Salloc = Sa;
    uhT = Sa * xf; ucT = Sa * (1 - xf);
  }
  g.uhT = clamp(uhT, 0, 100); g.ucT = clamp(ucT, 0, 100);
  const a = 1 - Math.exp(-dt / LAG_TAU);
  let inp = g.uhT;
  for (let j = 0; j < 3; j++) { g.xh[j] += (inp - g.xh[j]) * a; inp = g.xh[j]; }
  inp = g.ucT;
  for (let j = 0; j < 3; j++) { g.xc[j] += (inp - g.xc[j]) * a; inp = g.xc[j]; }
  const m = SLEW * dt;
  const uh = g.uh + clamp(g.xh[2] - g.uh, -m, m);
  const uc = g.uc + clamp(g.xc[2] - g.uc, -m, m);
  g.travel += Math.abs(uh - g.uh) + Math.abs(uc - g.uc);
  g.uh = uh; g.uc = uc; g.ah = g.uh; g.ac = g.uc;
  const S = g.ah + g.ac;
  g.h += (0.05 * S - 5 * Math.sqrt(Math.max(g.h, 0) / 50)) * dt;
  if (S > 0.5) {
    const Tb = (80 * g.ah + 20 * g.ac) / S;
    g.T += (S / 100) * (50 / Math.max(g.h, 10)) / 18 * (Tb - g.T) * dt;
  }
  // Ambient loss always acts, incl. zero feed (P2-3): T -> T_AMB.
  g.T -= K_AMB * (50 / Math.max(g.h, 10)) * (g.T - T_AMB) * dt;
  g.h = Math.max(g.h, 0); g.t += dt;
  g.softL += Math.max(0, Math.abs(g.h - sp.h) - BAND_L) * dt;
  g.softT += Math.max(0, Math.abs(g.T - sp.T) - BAND_T) * dt;
  g.rawL += Math.abs(g.h - sp.h) * dt;
  g.rawT += Math.abs(g.T - sp.T) * dt;
  g.peakH = Math.max(g.peakH, g.h);
  g.peakT = Math.max(g.peakT, g.T);
  g.lowT = Math.min(g.lowT, g.T);
  if (g.h >= 95 || g.T >= 67 || g.T <= 38) g.amber = true;
  let seg = 0;
  for (let si = 1; si < g.sched.length; si++) if (g.t >= g.sched[si][0]) seg = si;
  const inBands = Math.abs(g.h - sp.h) <= BAND_L && Math.abs(g.T - sp.T) <= BAND_T;
  if (inBands) g.segReached[seg] = true;
  if (seg >= 1) {
    const pv = [g.h, g.T];
    for (let vi = 0; vi < 2; vi++) {
      const d = g.sched[seg][vi + 1] - g.sched[seg - 1][vi + 1];
      if (d !== 0) g.segOver[seg][vi] = Math.max(g.segOver[seg][vi],
        Math.max(0, Math.sign(d) * (pv[vi] - g.sched[seg][vi + 1])));
    }
  }
  const finalT = g.sched[g.sched.length - 1][0];
  if (g.t >= finalT && inBands) {
    if (g.finalInBandSince === null) g.finalInBandSince = Math.max(finalT, g.t - dt);
    if (g.settleTime === null && g.t - g.finalInBandSince >= 5 - 1e-9)
      g.settleTime = g.finalInBandSince - finalT;
  } else if (g.t >= finalT) g.finalInBandSince = null;
  if (g.h >= 100) g.cause = "overflow";
  else if (g.T >= TRIP_HI) g.cause = "trip-high";
  else if (g.T <= TRIP_LO) g.cause = "trip-low";
  if (g.cause || g.t >= DUR - 1e-9) {
    g.done = true; g.survived = Math.min(g.t, DUR); g.settledAtEnd = inBands;
    if (!g.cause) g.t = DUR;
  }
  return g;
}
export function advanceTo(g, targetT) {
  const target = clamp(Number.isFinite(targetT) ? targetT : g.t, 0, DUR);
  while (!g.done && g.t + DT <= target + 1e-9) stepGame(g, DT);
  return g;
}
export function scores(g) {
  const sL = Math.max(0, 500 - A_L * g.softL);
  const sT = Math.max(0, 500 - A_T * g.softT);
  const pen = TRAVEL_PTS * g.travel;
  return { sL, sT, pen, total: Math.max(0, sL + sT - pen) };
}
export const settleMetric = (g) => (g.done && !g.cause) ? g.settleTime : null;
export function overshootMetric(g) {
  if (!g.done || g.cause) return null;
  let total = 0;
  for (let i = 1; i < g.sched.length; i++) {
    if (!g.segReached[i]) return null;
    for (let v = 0; v < 2; v++) {
      const d = g.sched[i][v + 1] - g.sched[i - 1][v + 1];
      if (d !== 0) total += g.segOver[i][v] / Math.abs(d);
    }
  }
  return total;
}
export const smoothestQualifies = (g) => !!(g.done && !g.cause && g.settledAtEnd);

// Late entry: charge both softIAEs as if PVs stayed at start point
// (50%/50C) under the schedule until entry (spec S7). Raw IAE too.
export function lateEntryCharge(heat, entry, rawJitter) {
  const def = heatDef(heat), jitter = validJitter(rawJitter);
  const sched = def.sched.map((s, i) => [s[0] + (i > 0 ? jitter[i - 1] : 0), s[1], s[2]]);
  const end = clamp(Number.isFinite(entry) ? entry : 0, 0, DUR);
  let softL = 0, softT = 0, rawL = 0, rawT = 0;
  for (let t = 0; t < end - 1e-9; t += DT) {
    const dt = Math.min(DT, end - t), sp = spAt(sched, t + dt / 2);
    softL += Math.max(0, Math.abs(50 - sp.h) - BAND_L) * dt;
    softT += Math.max(0, Math.abs(50 - sp.T) - BAND_T) * dt;
    rawL += Math.abs(50 - sp.h) * dt;
    rawT += Math.abs(50 - sp.T) * dt;
  }
  return { entry: end, softL, softT, rawL, rawT };
}
export function applyLateEntry(g, entry) {
  const c = lateEntryCharge(g.heat, entry, g.jitter);
  g.joinedElapsed = c.entry; g.lateChargeL = c.softL; g.lateChargeT = c.softT;
  g.softL += c.softL; g.softT += c.softT; g.rawL += c.rawL; g.rawT += c.rawT;
  g.t = Math.max(g.t, c.entry);
  if (c.entry >= DUR) { g.done = true; g.survived = DUR; }
  return g;
}
export function recomputeLateEntry(g, correctedElapsed) {
  const old = lateEntryCharge(g.heat, g.joinedElapsed, g.jitter);
  const next = lateEntryCharge(g.heat, correctedElapsed, g.jitter);
  g.softL += next.softL - old.softL; g.softT += next.softT - old.softT;
  g.rawL += next.rawL - old.rawL; g.rawT += next.rawT - old.rawT;
  g.joinedElapsed = next.entry; g.lateChargeL = next.softL; g.lateChargeT = next.softT;
  return g;
}

export const statusOf = (g, phase) =>
  g.cause ? "FAILED" : g.done ? "FINISHED" : phase;
// Tuple ranking (spec S4): finishers above failures; finishers by
// total desc then raw IAE asc; failures by survival desc then
// softIAE sum asc. rank scalar is board-sort only, never displayed
// as score: finisher 1000+total, failure survived (<=110 plant-s).
export const rankValue = (g) => {
  const sc = scores(g);
  return g.cause ? Math.min(g.survived, DUR) : 1000 + sc.total;
};
// Report/snapshot metrics. No -1 sentinels: settleTime/overshoot
// use 9999 = did-not-qualify (rules-bounded, award filters exclude).
export const NO_SETTLE = 9999; // settleTime rules bound is 10000
export const NO_OVERSHOOT = 99; // overshoot rules bound is 100
export function metrics(g) {
  const sc = scores(g), sp = spAt(g.sched, Math.min(g.t, DUR));
  const r2 = (v) => +(+v).toFixed(2);
  const settle = settleMetric(g), over = overshootMetric(g);
  return {
    heat: g.heat, rank: +rankValue(g).toFixed(4),
    score: r2(sc.total), scoreL: r2(sc.sL), scoreT: r2(sc.sT),
    level: r2(clamp(g.h, 0, 100)), sp: sp.h,
    temp: r2(clamp(g.T, 0, 100)), tempSp: sp.T,
    valveHot: r2(g.ah), valveCold: r2(g.ac),
    valveHotCmd: r2(g.uhT), valveColdCmd: r2(g.ucT),
    softIaeL: r2(clamp(g.softL, 0, 10000)), softIaeT: r2(clamp(g.softT, 0, 10000)),
    rawIaeL: r2(clamp(g.rawL, 0, 10000)), rawIaeT: r2(clamp(g.rawT, 0, 10000)),
    softIae: r2(clamp(g.softL + g.softT, 0, 10000)),
    iae: r2(clamp(g.rawL + g.rawT, 0, 10000)),
    finalError: r2(g.h - spAt(g.sched, DUR)[0]),
    finalTempError: r2(g.T - spAt(g.sched, DUR)[1]),
    travel: r2(clamp(g.travel, 0, 100000)),
    valveTravel: r2(clamp(g.travel, 0, 100000)),
    cause: g.cause || "none",
    survived: r2(g.cause ? g.survived : (g.done ? DUR : g.t)),
    settleTime: settle === null ? NO_SETTLE : r2(settle),
    overshoot: over === null ? NO_OVERSHOOT : r2(Math.min(over, 98)),
    bothLoops: r2(Math.min(sc.sL, sc.sT)),
    peakLevel: r2(clamp(g.peakH, 0, 100)),
    peakTemp: r2(clamp(g.peakT, 0, 100)), lowTemp: r2(clamp(g.lowT, 0, 100)),
    amberEntered: g.amber ? 1 : 0,
    settledAtEnd: g.settledAtEnd ? 1 : 0,
    joinedElapsed: r2(g.joinedElapsed || 0),
    ...(g.tic ? { kcT: r2(g.tic.Kc), tauIT: r2(g.tic.tauI) } : {}),
    ...(g.lic ? { kcL: r2(g.lic.Kc), tauIL: r2(g.lic.tauI) } : {}),
    ...(g.heat >= 2 ? { feedS: r2(g.Salloc ?? g.S), hotFrac: r2(g.x) } : {}),
  };
}
// Snapshot recomputation from primitives (console trust boundary).
export function recomputeScore(d) {
  const sL = Math.max(0, 500 - A_L * clamp(+d.softIaeL || 0, 0, 10000));
  const sT = Math.max(0, 500 - A_T * clamp(+d.softIaeT || 0, 0, 10000));
  const pen = TRAVEL_PTS * clamp(+d.travel || 0, 0, 100000);
  return { scoreL: sL, scoreT: sT, score: Math.max(0, sL + sT - pen),
           bothLoops: Math.min(sL, sT) };
}

const SAVE_FIELDS = ["heat","t","h","T","uh","uc","uhT","ucT","ah","ac",
  "travel","softL","softT","rawL","rawT","cause","done","survived",
  "allocSat","S","x","Salloc","peakH","peakT","lowT","amber","xh","xc",
  "segReached","segOver","finalInBandSince","settleTime","settledAtEnd",
  "joinedElapsed","lateChargeL","lateChargeT","entryWallMs","manS","manX",
  "entryProvisional","jitter"];
export function serialize(g) {
  const out = Object.fromEntries(SAVE_FIELDS.map((f) => [f, g[f]]));
  for (const id of ["tic", "lic"]) if (g[id]) out[id] = {
    Kc: g[id].Kc, tauI: g[id].tauI, intE: g[id].intE, e: g[id].e };
  return out;
}
export function restore(saved) {
  if (!saved || !HEATS[saved.heat]) return null;
  const g = createState(saved.heat, saved.jitter);
  for (const f of SAVE_FIELDS) if (saved[f] !== undefined) g[f] = saved[f];
  g.t = clamp(+g.t || 0, 0, DUR);
  g.h = clamp(+g.h || 50, 0, 100); g.T = clamp(+g.T || 50, 0, 100);
  for (const f of ["uh","uc","uhT","ucT","ah","ac"])
    g[f] = clamp(Number.isFinite(+g[f]) ? +g[f] : 50, 0, 100);
  for (const f of ["xh","xc"])
    g[f] = Array.isArray(g[f]) && g[f].length === 3
      ? g[f].map((v) => clamp(+v || 50, 0, 100)) : [50,50,50];
  for (const id of ["tic", "lic"]) if (g[id] && saved[id]) {
    g[id].Kc = clamp(+saved[id].Kc || g[id].Kc, 0.2, 20);
    g[id].tauI = clamp(+saved[id].tauI || g[id].tauI, 3, 200);
    g[id].intE = clamp(+saved[id].intE || 0, -100000, 100000);
    g[id].e = clamp(+saved[id].e || 0, -100, 100);
    g[id].P = g[id].Kc * g[id].e;
    g[id].I = g[id].Kc * g[id].intE / g[id].tauI;
    g[id].raw = g[id].bias + g[id].P + g[id].I;
    g[id].op = clamp(g[id].raw, g[id].lo, g[id].hi);
  }
  if (g.joinedElapsed >= DUR) return null;
  if (!g.cause && g.h >= 100) { g.cause = "overflow"; g.done = true; g.survived = g.t; }
  if (!g.cause && g.T >= TRIP_HI) { g.cause = "trip-high"; g.done = true; g.survived = g.t; }
  if (!g.cause && g.T <= TRIP_LO) { g.cause = "trip-low"; g.done = true; g.survived = g.t; }
  return g;
}
