// MoeTerm Unit 110 — disturbance rejection dynamics/scoring/metrics.
// Pure, DOM-free. Spec: UNIT110-SPEC.md + WIRING-PREMORTEM.md.
// Pure-S valve (user 2026-12-27): demand -> 3x0.55 s lags -> 10%/s slew.
export const SP = 60, DEADBAND = 2, SCORE_BASE = 1000;
// Trimmed 2026-12-29 to 2 rounds 55/60 s (charges 3.5/0.20);
// compressed again 2026-12-30 to 45 s 3-plateau rounds (below).
// MT-003 FORK-2 plant parity (2027-01-01): U110 ran its own
// slow plant (dh/dt = 1.7*(5u/100 - k*2.93*sqrt(h/100)), holding
// 60% at 45.4% valve) under the same LIC-101 tag as U100/U200
// (30/5.86, holding 60% at 15.1%). Recalibrated to the exact
// U100/U200 plant below. Archetypes at charges 4.5/0.20, R1/R2:
// do-nothing 337/271 -> 219/139 (excursion min 46.7/45.9 ->
// 45.2/44.3, peak 66.2/67.8 -> 68.0/69.9: disturbance lesson
// preserved, slightly stronger), feedforward 992/991 ->
// 997/997, reactive P2.5 720/664 -> 978/969, 2 s-check human
// (K=1.2 trim) -> 801/758, bang-bang 0/0 (peak 96.5/95.8).
// Separation do-nothing vs good control widens; charge kept
// 4.5 (activities.js registry syncs it; outside Track B).
export const SCORE_CHARGE = 4.5, TRAVEL_CHARGE = 0.20;
// SAME plant as Unit 100 (tank-core ALPHA/BETA) and Unit 200
// (pi-tuning-core PLANT_ALPHA/PLANT_BETA): dh/dt [%/s] =
// 30*(u_stem/100) - 5.86*k*sqrt(h/100). Holding 60% at k=1
// takes 15.13% valve in all three units.
export const PLANT_ALPHA = 30.0, PLANT_BETA = 5.86;
export const HOLD_U = 100 * (PLANT_BETA / PLANT_ALPHA) * Math.sqrt(SP / 100);
export const MAX_SUBSTEP = 0.05;
// 7-step interactive (2026-12-30): both rounds 45 s, 3 clean
// drain plateaus — 0-12 s nominal baseline (k=1.00), 12-28 s
// heavy drain surge, 28-45 s low drain / recovery. Each shift
// lasts 12-17 s so it is unmistakable on the q_ref chart and in
// the teacher drip audio. R2 (unmeasured) surges a touch harder
// and recovers lower than R1 (measured).
export const ROUNDS = {
  1: { heat: 1, duration: 45, measured: true,
       events: [[12, 1.30], [28, 0.72]] },
  2: { heat: 2, duration: 45, measured: false,
       events: [[12, 1.32], [28, 0.68]] },
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const roundDef = (n) => {
  const d = ROUNDS[n]; if (!d) throw new Error(`unknown round ${n}`); return d;
};
// Actual events: console may jitter +-2 s at Start (tightened
// from +-6 s for the 45 s 3-plateau rounds: +-6 s would erase
// the 12 s baseline plateau), carried in config as map
// {e0:"t,k",...}. Validate/clamp defensively; fall back nominal.
// Clamp window [max(2, t-2), min(duration-8, t+2)] = [10,14] /
// [26,30] on both rounds: disjoint, so jitter can never reorder
// events, and >=15 s of low-drain recovery always remains. The
// identical event list must drive the teacher drain sound, or
// audio and plant desync.
export function validEvents(n, raw) {
  const def = roundDef(n);
  let list = null;
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === "object")
    list = Object.keys(raw).sort().map((key) => {
      const [t, k] = String(raw[key]).split(",").map(Number); return [t, k];
    });
  if (!list || list.length !== def.events.length) return def.events.map((e) => [...e]);
  return list.map(([t, k], i) => [
    clamp(Number.isFinite(t) ? t : def.events[i][0],
      Math.max(2, def.events[i][0] - 2), Math.min(def.duration - 8, def.events[i][0] + 2)),
    clamp(Number.isFinite(k) ? k : def.events[i][1], 0.3, 1.6),
  ]).sort((a, b) => a[0] - b[0]);
}
export const kAt = (events, t) => {
  let k = 1; for (const [et, ek] of events) if (t >= et) k = ek; return k;
};
export const finalK = (n) => roundDef(n).events.at(-1)[1];
export const holdingU = (k) => HOLD_U * k; // valve holding SP at drain k

// Reference drain flow q_ref(t): the drain outflow the tank would
// have at the 60% reference level, in the same flow units as the
// deriv() outflow term k*5.86*sqrt(h/100) with h pinned at SP.
// q_ref is proportional to k(t) only — it deliberately does NOT
// use the actual level, so it is a pure disturbance trace: flat
// between drain changes, stepping exactly when the drain steps,
// and directly comparable across students/rounds. At k=1,
// q_ref = 5.86*sqrt(0.60) ~= 4.54; the chart's right axis is
// 0..Q_REF_AXIS_MAX so the largest scheduled step (k=1.32,
// q_ref ~= 5.99) keeps clear headroom below the plot top.
export const Q_REF_BASE = PLANT_BETA * Math.sqrt(SP / 100);
export const Q_REF_AXIS_MAX = 6.6;
export const qRefForK = (k) =>
  (Number.isFinite(+k) ? +k : 1) * Q_REF_BASE;
export const qRefAt = (events, t) => qRefForK(kAt(events, t));

// Silent visual drain drops (student page) use the SAME rate
// mapping as the teacher-only drip sound in drain-sound.js
// (drainSoundParams): exponential in k, 36/min at k=0.55,
// ~105/min at k=1.00, 240/min at k=1.35. The k-clamp sits at
// 1.35 (raised from 1.25) so the scheduled k=1.30/1.32 steps
// stay distinct instead of both saturating at the ceiling rate.
// Duplicated here as a pure function so the student page loads
// no audio code; tests pin both mappings to identical rates.
export function drainDropRate(k) {
  const kk = Number.isFinite(+k) ? +k : 1;
  const f = clamp((kk - 0.55) / 0.80, 0, 1);
  return 36 * Math.pow(240 / 36, f); // drops/min
}
// Next drop impact time (round-elapsed seconds) strictly after
// afterT, on the deterministic schedule that starts with an
// impact at t=0 and steps 60/rate(k at that impact). Computing
// from t=0 every time means a late joiner/reload lands on the
// same phase as everyone else, with no catch-up burst. Bounded:
// at most ~4 impacts/s over a round.
export function nextDrainImpact(events, afterT) {
  let t = 0;
  for (let i = 0; i < 2000 && t <= afterT; i++)
    t += 60 / drainDropRate(kAt(events, t));
  return t;
}

export function createState(n, rawEvents) {
  const def = roundDef(n);
  return {
    heat: def.heat, duration: def.duration, measured: def.measured,
    events: validEvents(n, rawEvents),
    t: 0, h: SP, u: HOLD_U, uAct: HOLD_U, lag: [HOLD_U, HOLD_U, HOLD_U],
    iae: 0, softIae: 0, peak: SP, valveTravel: 0,
    overflowT: null, finished: false,
    settleT: null, overshoot: 0, joinedElapsed: 0, lateCharge: 0,
    entryWallMs: null, entryProvisional: false,
    _exited: false, _cand: null, _candOver: 0,
  };
}
export function setValve(state, u) {
  if (!Number.isFinite(u)) return state.u;
  const c = clamp(u, 0, 100);
  state.valveTravel += Math.abs(c - state.u); state.u = c; return c;
}
// Late-entry charge: softIAE the UNCONTROLLED plant (valve held at
// HOLD_U) accumulates 0..entry under actual events. (Tank formula
// would be 0 here: SP == start level — see pre-mortem #1.)
export function lateEntryCharge(n, entry, rawEvents) {
  const def = roundDef(n), events = validEvents(n, rawEvents);
  const end = clamp(Number.isFinite(entry) ? entry : 0, 0, def.duration);
  let h = SP, soft = 0, iae = 0;
  for (let t = 0; t < end; t += MAX_SUBSTEP) {
    const dt = Math.min(MAX_SUBSTEP, end - t), tm = t + dt / 2;
    h = clamp(h + deriv(h, HOLD_U, kAt(events, tm)) * dt, 0, 100);
    soft += Math.max(0, Math.abs(h - SP) - DEADBAND) * dt;
    iae += Math.abs(h - SP) * dt;
    if (h >= 100) { soft += (end - t - dt) * 38; iae += (end - t - dt) * 40; break; }
  }
  return { entry: end, softIae: soft, iae };
}
export function applyLateEntry(state, entry) {
  const c = lateEntryCharge(state.heat, entry, state.events);
  state.joinedElapsed = c.entry; state.lateCharge = c.softIae;
  if (c.entry <= 0) return state;
  state.softIae += c.softIae; state.iae += c.iae;
  state.t = c.entry;
  // A1 assumption, same as tank-core: the retroactive charge is
  // the uncontrolled error area, and play starts at SP with the
  // holding valve (demand = stem = lag stages).
  state.h = SP; state.u = HOLD_U; state.uAct = HOLD_U;
  state.lag = [HOLD_U, HOLD_U, HOLD_U];
  state.peak = Math.max(state.peak, SP);
  // MT-003 P2-7: a first entry at/after the buzzer is NOT a
  // finisher (tank-core round 33). The old code minted
  // finished=true here, ranking a post-buzzer entrant above
  // every overflow. The page turns that entry into
  // endedNoResult; finished is only minted by advance().
  return state;
}
export function advance(state, dtWall) {
  if (state.overflowT !== null || state.finished) return state;
  let remaining = Math.min(Math.max(Number.isFinite(dtWall) ? dtWall : 0, 0),
    state.duration - state.t + 1);
  const lastT = state.events.at(-1)[0];
  const prevK = state.events.length > 1 ? state.events.at(-2)[1] : 1;
  const overDir = state.events.at(-1)[1] > prevK ? -1 : 1; // opposite excursion
  while (remaining > 1e-9 && state.overflowT === null && !state.finished) {
    const dt = Math.min(MAX_SUBSTEP, remaining, state.duration - state.t);
    if (dt <= 1e-9) break;
    const tm = state.t + dt / 2, k = kAt(state.events, tm);
    // midpoint-ish: stem lags toward demand, slew-limited
    let x = state.u;
    for (let i = 0; i < 3; i++) { state.lag[i] += (x - state.lag[i]) * (dt / 0.55); x = state.lag[i]; }
    state.uAct += clamp(x - state.uAct, -10 * dt, 10 * dt);
    const hMid = state.h + deriv(state.h, state.uAct, k) * dt / 2;
    state.iae += Math.abs(hMid - SP) * dt;
    state.softIae += Math.max(0, Math.abs(hMid - SP) - DEADBAND) * dt;
    state.h += deriv(hMid, state.uAct, k) * dt;
    state.t += dt; remaining -= dt;
    state.peak = Math.max(state.peak, Math.min(state.h, 100));
    // recovery/overshoot after last disturbance
    if (state.t >= lastT && state.settleT === null) {
      const ov = overDir < 0 ? Math.max(0, state.h - SP) : Math.max(0, SP - state.h);
      if (Math.abs(state.h - SP) > DEADBAND) {
        state._exited = true; state._cand = null; state._candOver = 0;
      } else if (state._exited) {
        if (state._cand === null) { state._cand = state.t; state._candOver = ov; }
        else state._candOver = Math.max(state._candOver, ov);
        if (state.t - state._cand >= 3) {
          state.settleT = state._cand - lastT;
          state.overshoot = state._candOver;
        }
      } else state.overshoot = Math.max(state.overshoot, ov);
    } else if (state.settleT !== null) {
      const ov = overDir < 0 ? Math.max(0, state.h - SP) : Math.max(0, SP - state.h);
      state.overshoot = Math.max(state.overshoot, ov);
    }
    if (state.h >= 100) {
      state.h = 100; state.overflowT = state.t;
      const rem = state.duration - state.t; // remaining-time charge
      state.softIae += rem * 38; state.iae += rem * 40;
    }
    state.h = Math.max(state.h, 0);
    if (state.t >= state.duration - 1e-9 && state.overflowT === null) {
      state.t = state.duration; state.finished = true;
      if (state.settleT === null && !state._exited) state.settleT = 0;
      if (Math.abs(state.h - SP) > DEADBAND) state.settleT = null;
    }
  }
  return state;
}
export const score = (s) => clamp(SCORE_BASE - SCORE_CHARGE * s.softIae
  - TRAVEL_CHARGE * Math.min(s.valveTravel, 100000), 0, SCORE_BASE);
export const rankValue = (s) => s.overflowT !== null
  ? s.overflowT + score(s) / 100000 : 1000 + score(s);
export const statusOf = (s, phase) => s.overflowT !== null ? "OVERFLOW"
  : s.finished ? "FINISHED" : phase;
export function metrics(s) {
  const of = s.overflowT !== null;
  const belowRim = (v) => { const r = +v.toFixed(2); return !of && r >= 100 ? 99.99 : r; };
  const iaeC = clamp(Number.isFinite(s.iae) ? s.iae : 0, 0, 10000);
  return {
    rank: +rankValue(s).toFixed(6), score: +score(s).toFixed(2),
    level: belowRim(s.h), sp: SP,
    valve: of ? 0 : +s.uAct.toFixed(1), valveCmd: of ? 0 : +s.u.toFixed(1),
    iae: +iaeC.toFixed(2),
    softIae: +clamp(s.softIae, 0, iaeC).toFixed(2),
    survived: +(s.overflowT ?? s.t).toFixed(2),
    settleTime: s.settleT === null ? -1 : +s.settleT.toFixed(2),
    overshoot: +Math.max(0, s.overshoot).toFixed(2),
    finalError: +(s.h - SP).toFixed(2),
    valveTravel: +clamp(s.valveTravel, 0, 100000).toFixed(2),
    peakLevel: belowRim(s.peak),
    // Schema-compat sentinel only (shared report shape): U110
    // has ONE recovery metric, settleTime (labelled Recovery
    // time); recoveryPeak is never displayed for this unit.
    recoveryPeak: -1,
    joinedElapsed: s.joinedElapsed || 0, heat: s.heat,
  };
}
const SAVE_FIELDS = ["heat", "t", "h", "u", "uAct", "lag", "iae", "softIae",
  "peak", "valveTravel", "overflowT", "finished", "settleT", "overshoot",
  "joinedElapsed", "lateCharge", "entryWallMs", "entryProvisional",
  "_exited", "_cand", "_candOver", "events"];
export const serialize = (s) => Object.fromEntries(
  SAVE_FIELDS.map((f) => [f, s[f]]));
export function restore(saved) {
  if (!saved || !ROUNDS[saved.heat]) return null;
  const s = createState(saved.heat, saved.events);
  for (const f of SAVE_FIELDS) if (saved[f] !== undefined) s[f] = saved[f];
  const num = (v, d) => Number.isFinite(+v) && v !== null && v !== "" ? +v : d;
  s.t = clamp(num(s.t, 0), 0, s.duration);
  s.h = clamp(num(s.h, SP), 0, 100);
  // MT-003 P2-7: a saved 0% valve/stem/lag is a real position,
  // not a missing value; the old (+v || HOLD_U) restored it
  // to the holding valve.
  s.u = clamp(num(s.u, HOLD_U), 0, 100);
  s.uAct = clamp(num(s.uAct, HOLD_U), 0, 100);
  if (!Array.isArray(s.lag) || s.lag.length !== 3) s.lag = [s.uAct, s.uAct, s.uAct];
  s.lag = s.lag.map((v) => clamp(num(v, HOLD_U), 0, 100));
  // Provisional entry only counts with a plausible wall instant
  // (tank-core round 24); legacy saves are synchronized entries.
  s.entryWallMs = Number.isFinite(s.entryWallMs) && s.entryWallMs > 0
    ? s.entryWallMs : null;
  s.entryProvisional = s.entryProvisional === true && s.entryWallMs !== null;
  s.iae = clamp(+s.iae || 0, 0, 10000);
  s.softIae = clamp(+s.softIae || 0, 0, s.iae);
  s.valveTravel = clamp(+s.valveTravel || 0, 0, 100000);
  s.peak = clamp(+s.peak || SP, 0, 100);
  s.overshoot = clamp(+s.overshoot || 0, 0, 100);
  if (s.joinedElapsed >= s.duration) return null;
  if (s.h >= 100 && s.overflowT === null) s.overflowT = s.t;
  return s;
}

// --- tank-page adapter surface (clone reuses Unit 100 shell) ---
export const advanceTo = (s, targetT) => advance(s, targetT - s.t);
export const spAt = () => SP;
export const heatDef = (n) => ({ heat: n, h0: SP, duration: roundDef(n).duration, steps: [[0, SP]] });
export const effectiveSteps = () => [[0, SP]];
export const valveTau = () => 0.55;
export const validStepDelay = (v) => v;
export function recomputeLateEntry(state, correctedElapsed) {
  // MT-003 P2-7: align with tank-core. Only a provisional entry
  // corrects, exactly once; the old adapter corrected any state
  // any number of times, never cleared entryProvisional, could
  // drive iae/softIae negative, and left state.t behind the
  // corrected entry so the sync gap re-integrated.
  if (!state || !state.entryProvisional) return false;
  if (!Number.isFinite(correctedElapsed)) return false;
  const old = lateEntryCharge(state.heat, state.joinedElapsed, state.events);
  const next = lateEntryCharge(state.heat, correctedElapsed, state.events);
  state.softIae = Math.max(0, state.softIae + next.softIae - old.softIae);
  state.iae = Math.max(0, state.iae + next.iae - old.iae);
  if (state.t <= old.entry + 1e-9) state.t = next.entry;
  state.joinedElapsed = next.entry; state.lateCharge = next.softIae;
  state.entryProvisional = false;
  // Corrected entry post-buzzer: clamp the clock, never mint
  // finished; the page discards this state as endedNoResult.
  if (next.entry >= state.duration) state.t = state.duration;
  return true;
}
export const uSteady = () => HOLD_U;
export const deriv = (h, uStem, k = 1) =>
  PLANT_ALPHA * clamp(Number.isFinite(uStem) ? uStem : 0, 0, 100) / 100 -
  PLANT_BETA * k * Math.sqrt(Math.max(h, 0) / 100);
