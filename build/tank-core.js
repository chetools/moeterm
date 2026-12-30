// MoeTerm Unit 100 — tank dynamics, scoring, ranking, award metrics.
// Pure and DOM-free: imported by tank.html and by deterministic tests.
// Frozen parameters: TANK-SPEC.md §3–§5 (simulation-calibrated, §8),
// Amendment A1 (late entry, rank encoding).

export const ALPHA = 10.0;   // %/s level rise at full valve, before drain (A39 v2: 2x)
export const BETA = 5.86;    // gravity-drain coefficient (ratio preserved, holding unchanged)
export const VALVE_TAU = 2.0; // s; actual valve chases command, Heats 2-3 only (A39)
// Points per soft %*s. Recalibrated 1.7 -> 0.9 for the bold-step
// schedules (2026-12-30, simulated): a skilled feedforward+P
// policy accrues soft IAE ~203/344/348 (was 57/155/128), scoring
// ~817/691/687; reactive P-only ~696/612/617; do-nothing still
// floors at 0 in every round (soft >= 1120). Keeping 1.7 would
// have capped skilled play near 410-655.
export const SCORE_CHARGE = 0.9;
export const DEADBAND = 2;   // ±% around SP that costs no points
export const SCORE_BASE = 1000;
export const MAX_SUBSTEP = 0.05; // s; top crossing detected when it happens

// Playtest overhaul (2026-12-30): bold, tactile SP steps in every
// round — every move is 18-28% (up AND down), so students feel a
// real rush/brake and a real drain-down/brake each segment, with
// safe headroom: peaks 60/75/85% leave 40/25/15% below the rim
// (was 93% peak / 98% recovery threshold in Round 3). One rhythm
// for all rounds (steps at 5/24/43/60 s, 75 s rounds), levels
// escalate. Peak is the third move; the close steps down 18-20%.
export const HEATS = {
  1: { heat: 1, h0: 30, duration: 75, steps: [[0, 30], [5, 55], [24, 35], [43, 60], [60, 42]] },
  2: { heat: 2, h0: 40, duration: 75, steps: [[0, 40], [5, 68], [24, 48], [43, 75], [60, 55]] },
  3: { heat: 3, h0: 50, duration: 75, steps: [[0, 50], [5, 78], [24, 58], [43, 85], [60, 65]] },
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function heatDef(heatNo) {
  const def = HEATS[heatNo];
  if (!def) throw new Error(`unknown heat ${heatNo}`);
  return def;
}

// A39 scaffold: Heat 1 valve is instantaneous (learn the interface);
// Heats 2-3 the actual stem lags the command (first-order, tau=2 s).
export const valveTau = (heatNo) => (heatNo === 1 ? 0 : VALVE_TAU);

// Amendment A2/A3: the first SP step instant is randomized per heat by
// the console (config.stepDelay, 3-15 s, default 5) so anticipatory
// bang-bang cannot pre-open the valve. Later steps keep spec times.
export const DEFAULT_STEP_DELAY = 5;
export const STEP_DELAY_MIN = 3;
export const STEP_DELAY_MAX = 15;
export const validStepDelay = (v) =>
  Number.isFinite(v) ? clamp(v, STEP_DELAY_MIN, STEP_DELAY_MAX)
    : DEFAULT_STEP_DELAY;

export function effectiveSteps(heatNo, stepDelay = DEFAULT_STEP_DELAY) {
  const sd = validStepDelay(stepDelay);
  return heatDef(heatNo).steps.map(([ts, v], i) => [i === 1 ? sd : ts, v]);
}

export function spAt(heatNo, t, stepDelay = DEFAULT_STEP_DELAY) {
  let sp = heatDef(heatNo).steps[0][1];
  for (const [ts, v] of effectiveSteps(heatNo, stepDelay)) if (t >= ts) sp = v;
  return sp;
}

// finalSp is the CLOSING target (42/55/65): settle + finalError
// are judged against it. peakSp is the highest target (60/75/85):
// the round label and Best Recovery are judged against it (A46).
export const finalSp = (heatNo) => heatDef(heatNo).steps.at(-1)[1];
export const finalStepT = (heatNo, stepDelay = DEFAULT_STEP_DELAY) =>
  effectiveSteps(heatNo, stepDelay).at(-1)[0];
export const peakSp = (heatNo) =>
  Math.max(...heatDef(heatNo).steps.map(([, v]) => v));
export const peakStepT = (heatNo, stepDelay = DEFAULT_STEP_DELAY) =>
  effectiveSteps(heatNo, stepDelay)
    .find(([, v]) => v === peakSp(heatNo))[0];

// Best Recovery threshold (A46, re-based from A4's final SP + 5):
// peak >= peak SP + 5 (65% / 80% / 90% for rounds 1-3) crossed
// upward during/after the peak move, then return to the ±2% band
// around the then-current SP.
export const recoveryThreshold = (heatNo) => peakSp(heatNo) + 5;

// Valve % that holds level h steady. Holding a higher level needs a
// permanently higher valve position — the core lesson of the activity.
export const uSteady = (h) =>
  100 * (BETA / ALPHA) * Math.sqrt(Math.max(h, 0) / 100);

// dh/dt [%/s]. Gravity drain -> 0 as h -> 0: no negative flow, ever.
// Non-finite valve input is treated as closed rather than poisoning h.
export const deriv = (h, u) =>
  ALPHA * (clamp(Number.isFinite(u) ? u : 0, 0, 100) / 100) -
  BETA * Math.sqrt(Math.max(h, 0) / 100);

export function createState(heatNo, stepDelay = DEFAULT_STEP_DELAY) {
  const def = heatDef(heatNo);
  return {
    heat: def.heat,
    stepDelay: validStepDelay(stepDelay),
    t: 0,
    h: def.h0,
    u: uSteady(def.h0),   // commanded valve %
    uAct: uSteady(def.h0), // actual valve % (lags command in Heats 2-3)
    iae: 0,          // ∫|SP-h| dt
    softIae: 0,      // ∫max(0, |SP-h|-DEADBAND) dt — what score charges
    peak: def.h0,
    valveTravel: 0,  // Σ|Δu| over student adjustments
    overflowT: null, // survival time; null while alive
    finished: false,
    settleT: null,   // s after final step to enter ±2% and stay 5 s
    joinedElapsed: 0, // s after heat start when first entered (A1)
    lateCharge: 0,   // retroactive soft-IAE points charged at entry (A1)
    // Round 24: entry made before the server offset was known was
    // charged from the raw local clock, which may be skewed. The
    // entry wall-clock instant is kept (persisted) so joinedElapsed
    // and the charge can be recomputed from the corrected entry
    // instant when the offset arrives, before finish/overflow.
    entryWallMs: null,     // local Date.now() at first entry
    entryProvisional: false, // entry clock was unsynchronized
    overshoot: 0,    // worst excess over SP within 20 s after a step (A5)
    recoveryPeak: null, // highest qualifying peak returned to band (A3)
    _excursionPeak: null,
    _bandSince: null,
  };
}

export function setValve(state, u) {
  if (!Number.isFinite(u)) return state.u; // NaN guard: keep position
  const clamped = clamp(u, 0, 100);
  state.valveTravel += Math.abs(clamped - state.u);
  state.u = clamped;
  // Heat 1 instantaneous valve (A39): actual stem follows the
  // command immediately, not only on the next advance() substep,
  // so OP readout/report/coaching never show a stale actual.
  if (valveTau(state.heat) === 0) state.uAct = clamped;
  return state.u;
}

// Exact retroactive charge for late entry (Amendment A1): as if the
// level had stayed at the heat start level under the SP schedule from
// t=0 to entry. Piecewise-constant SP, so the integral is exact.
// Clearing storage mid-heat lands here too — waiting out a heat or
// wiping state can never beat having played it.
export function lateEntryCharge(heatNo, elapsed, stepDelay = DEFAULT_STEP_DELAY) {
  const def = heatDef(heatNo);
  const entry = clamp(Number.isFinite(elapsed) ? elapsed : 0, 0, def.duration);
  let iae = 0, softIae = 0;
  const steps = effectiveSteps(heatNo, stepDelay);
  for (let i = 0; i < steps.length; i++) {
    const segStart = steps[i][0];
    const segEnd = Math.min(entry, steps[i + 1]?.[0] ?? def.duration);
    if (segEnd <= segStart) continue;
    const err = Math.abs(steps[i][1] - def.h0);
    iae += err * (segEnd - segStart);
    softIae += Math.max(0, err - DEADBAND) * (segEnd - segStart);
  }
  return { entry, iae, softIae };
}

export function applyLateEntry(state, elapsed) {
  const def = heatDef(state.heat);
  const { entry, iae, softIae } =
    lateEntryCharge(state.heat, elapsed, state.stepDelay);
  state.joinedElapsed = entry;
  state.lateCharge = softIae;
  if (entry <= 0) return state;
  state.iae += iae;
  state.softIae += softIae;
  state.t = entry;
  state.h = def.h0;
  state.u = uSteady(def.h0);
  state.uAct = state.u;
  state.peak = Math.max(state.peak, def.h0);
  // Round 33: a first entry at/after the buzzer is NOT a finisher.
  // Entry is clamped to the duration for charge purposes, but
  // finished is only ever minted by advance() integrating a heat
  // the student actually entered before it ran out; the page turns
  // a post-buzzer first entry into endedNoResult instead. Minting
  // finished here gave a post-buzzer entrant rank 1000 (above
  // every overflowed student) and, with presentEarly, eligibility
  // to win a heat they never played.
  return state;
}

// Round 24: recompute a provisional late entry once the server
// offset is known. correctedElapsed is the entry instant on the
// synchronized clock (entryWallMs + offset - startAt, in seconds).
// The retroactive charge is delta-adjusted into iae/softIae so
// error already accrued by playing since entry is preserved; an
// ahead-of-server laptop stops overcharging / wrongly crossing the
// 10 s eligibility line, a behind-server laptop stops undercharging
// / wrongly keeping eligibility. No-op for a synchronized entry and
// once finished/overflowed (the recorded result stands). If nothing
// has integrated past the entry instant yet (controls were locked
// awaiting the offset), state.t moves to the corrected entry so the
// next advance integrates the sync gap at the holding valve, exactly
// as if the level had stayed put — the A1 assumption.
export function recomputeLateEntry(state, correctedElapsed) {
  if (!state || !state.entryProvisional) return false;
  // Round 25: terminal states correct too. Provisional entries are
  // never reported while running (tank.html), so a heat that
  // finished/overflowed on the fallback clock before the offset
  // arrived can still have its charge corrected before its first
  // report; the delta adjustment preserves played error either way.
  if (!Number.isFinite(correctedElapsed)) return false;
  const def = heatDef(state.heat);
  const old = lateEntryCharge(state.heat, state.joinedElapsed,
    state.stepDelay);
  const next = lateEntryCharge(state.heat, correctedElapsed,
    state.stepDelay);
  state.iae = Math.max(0, state.iae + next.iae - old.iae);
  state.softIae = Math.max(0, state.softIae + next.softIae - old.softIae);
  if (state.t <= old.entry + 1e-9) state.t = next.entry;
  state.joinedElapsed = next.entry;
  state.lateCharge = next.softIae;
  state.entryProvisional = false;
  if (next.entry >= def.duration) {
    // Corrected entry was post-buzzer (round 33): clamp the clock
    // for charge purposes but do not mint finished — the page
    // discards this state as endedNoResult.
    state.t = def.duration;
  }
  return true;
}

// Advance by dt seconds in substeps. Midpoint (RK2) integration with
// the error integrand evaluated at the substep midpoint, and substeps
// split at SP step boundaries, so scripted IAE matches hand
// computation (no boundary bias). Overflow crossing time is linearly
// interpolated inside the substep. No-op once overflowed/finished, so
// a backgrounded tab can catch up by elapsed wall time safely.
export function advance(state, dt) {
  if (state.overflowT !== null || state.finished || !(dt > 0)) return state;
  const def = heatDef(state.heat);
  const steps = effectiveSteps(state.heat, state.stepDelay);
  let remaining = Math.min(dt, def.duration - state.t);
  while (remaining > 1e-9) {
    // Never straddle an SP step or an overshoot-window boundary:
    // SP and window membership are constant inside a substep.
    const boundaries = steps.slice(1).flatMap(([ts]) => [ts, ts + 20]);
    // Also land exactly on the settle-proof deadline (_bandSince + 5 s):
    // a substep straddling it could exit the band after the full 5 s
    // stay yet reset the clock before credit was evaluated (round 10).
    if (state._bandSince !== null && state.settleT === null)
      boundaries.push(state._bandSince + 5);
    boundaries.sort((a, b) => a - b);
    const nextBoundary = boundaries.find((ts) => ts > state.t + 1e-9);
    let step = Math.min(MAX_SUBSTEP, remaining);
    if (nextBoundary !== undefined) step = Math.min(step, nextBoundary - state.t);
    const sp = spAt(state.heat, state.t + step / 2, state.stepDelay);
    // Overshoot (A4/A5) counts only within 20 s after each step
    // instant: pre-step anticipatory rise is feedforward, and a late
    // excursion long after the step is not step overshoot.
    const segMid = state.t + step / 2;
    // Directional overshoot (A46): excess PAST SP in the direction
    // of the step that set it, within 20 s after that step and
    // while that SP is still in force. On the closing down-step,
    // sitting above the new SP is the starting point, not
    // overshoot; draining below it is.
    let overshootDir = 0;
    for (let i = 1; i < steps.length; i++) {
      const [ts, v] = steps[i];
      const segEnd = steps[i + 1]?.[0] ?? Infinity;
      if (segMid >= ts && segMid < Math.min(ts + 20, segEnd))
        overshootDir = Math.sign(v - steps[i - 1][1]);
    }
    const inOvershootWindow = overshootDir !== 0;
    const directionalExcess = (level) =>
      overshootDir > 0 ? level - sp : sp - level;
    const h0 = state.h;
    // Actual valve chases the command (A39, Heats 2-3; Heat 1 tau=0
    // so uAct === u exactly). Midpoint actual drives this substep.
    const tau = valveTau(state.heat);
    const uAct0 = Number.isFinite(state.uAct) ? state.uAct : state.u;
    const uActMid = tau === 0 ? state.u
      : state.u + (uAct0 - state.u) * Math.exp(-step / (2 * tau));
    const uActEnd = tau === 0 ? state.u
      : state.u + (uAct0 - state.u) * Math.exp(-step / tau);
    const hMid = h0 + deriv(h0, uActMid) * (step / 2);
    // Near empty the midpoint can cross zero, where deriv() clamps the
    // drain to 0 and the level would stall asymptotically above 0.
    // Fall back to the explicit step there so the tank actually empties.
    const h1 = hMid <= 0 && deriv(h0, uActMid) < 0
      ? h0 + deriv(h0, uActMid) * step
      : h0 + deriv(Math.max(hMid, 0), uActMid) * step;

    if (h1 >= 100) {           // no freeboard: touching the top ends it
      const frac = h1 > h0 ? clamp((100 - h0) / (h1 - h0), 0, 1) : 0;
      const live = step * frac;
      // Error over the live fraction only, midpoint level of the rise.
      const err = Math.abs(sp - (h0 + 100) / 2);
      state.iae += err * live;
      state.softIae += Math.max(0, err - DEADBAND) * live;
      state.t += live;
      state.h = 100;
      state.peak = 100;
      if (inOvershootWindow) state.overshoot = Math.max(state.overshoot || 0, directionalExcess(100), 0);
      state.overflowT = state.t;
      state.uAct = uActEnd;
      break;
    }
    state.h = Math.max(0, h1);
    state.uAct = uActEnd;
    state.t += step;
    remaining -= step;
    state.peak = Math.max(state.peak, state.h);
    // Least Overshoot (A3/A4/A5, directional A46): worst excess
    // past the SP in the step's direction, within 20 s after the
    // step instant only.
    if (inOvershootWindow)
      state.overshoot = Math.max(state.overshoot || 0,
        directionalExcess(state.h), 0);
    // Best Recovery (A46 peak segment; A3/A4/A6 shape): the
    // excursion must cross peak SP+5 upward during/after the PEAK
    // move (t=43 s every round). Merely already being above the
    // threshold when that step lands does not start an excursion;
    // the level must first be below it and then cross it. A
    // qualifying excursion later returns to the ±2% band around
    // the then-current SP (peak or closing target). Overflow never
    // counts (advance stops at the rim before this).
    const recThr = recoveryThreshold(state.heat);
    if (segMid >= peakStepT(state.heat, state.stepDelay)) {
      if (state._excursionPeak !== null) {
        state._excursionPeak = Math.max(state._excursionPeak, state.h);
      } else if (h0 < recThr && state.h >= recThr) {
        state._excursionPeak = state.h;
      }
    }
    if (state._excursionPeak !== null &&
        Math.abs(state.h - sp) <= DEADBAND) {
      state.recoveryPeak = Math.max(state.recoveryPeak ?? 0, state._excursionPeak);
      state._excursionPeak = null;
    }
    const err = Math.abs(sp - Math.max(hMid, 0));
    state.iae += err * step;
    state.softIae += Math.max(0, err - DEADBAND) * step;
    // Fastest-settle tracking against the final setpoint. In band AT
    // the final step instant counts from that instant (settle ~0 for
    // a pre-positioned level), not one substep later (round 10).
    const finalT = finalStepT(state.heat, state.stepDelay);
    if (state.t >= finalT - 1e-9 &&
        Math.abs(state.h - finalSp(state.heat)) <= DEADBAND) {
      state._bandSince ??= Math.max(state.t, finalT);
      if (state.settleT === null && state.t - state._bandSince >= 5 - 1e-9) {
        state.settleT = Math.max(0,
          state._bandSince - finalStepT(state.heat, state.stepDelay));
      }
    } else {
      state._bandSince = null;
    }
  }
  if (state.t >= def.duration - 1e-9 && state.overflowT === null) {
    state.t = def.duration;
    state.finished = true;
  }
  return state;
}

export const advanceTo = (state, targetT) => advance(state, targetT - state.t);

export const score = (state) =>
  clamp(SCORE_BASE - SCORE_CHARGE * Math.max(0, state.softIae), 0, SCORE_BASE);
export const survived = (state) => state.overflowT ?? state.t;

// Single numeric board sort field (descending): finishers/running above
// overflowed; overflowed ordered by survival, score fraction (max
// 0.01, A1) breaks ties without inverting survival differences above
// that scale. Raw-IAE final tie-break is snapshot ordering (A1).
export function rankValue(state) {
  if (state.overflowT !== null) return state.overflowT + score(state) / 100000;
  return 1000 + score(state);
}

export function statusOf(state, phase) {
  if (state.overflowT !== null) return "OVERFLOW";
  if (state.finished) return "FINISHED";
  return phase; // STANDBY | COUNTDOWN | RUNNING | ENDED, from the page
}

// Report/awards fields (TANK-SPEC.md §6, A1). settleTime -1 = never
// settled. iae is the raw integral; softIae is the scored error area.
// Comparison fields carry 2 dp (round 9): integer/1-dp rounding was
// deciding close scores and awards before the console compared them.
export function metrics(state) {
  // Near-rim rounding guard (round 35): a sub-rim value must never
  // round up to 100 — the console treats peak/recovery/level 100 on
  // a non-overflowed row as face-incoherent and strips awards.
  // Only a genuine overflow may emit 100.
  const belowRim = (v, allowRim) => {
    const r = +v.toFixed(2);
    return !allowRim && r >= 100 ? 99.99 : r;
  };
  const overflowed = state.overflowT !== null;
  // Error integrals clamped to the rules bound (round 36): a
  // corrupted/hand-edited save restored with iae/softIae over the
  // 10000 validate cap made every report rules-rejected (one
  // out-of-bound leaf rejects the whole write), silently excluding
  // the student from board, latch and snapshot. Honest play cannot
  // reach the cap (max 75 s x 100 = 7500), so nothing honest is
  // truncated. softIae stays <= iae, as advance/restore maintain.
  const iaeC = clamp(Number.isFinite(state.iae) ? state.iae : 0, 0, 10000);
  const softIaeC = clamp(Number.isFinite(state.softIae)
    ? state.softIae : 0, 0, iaeC);
  return {
    rank: +rankValue(state).toFixed(6),
    score: +score(state).toFixed(2),
    level: belowRim(state.h, overflowed),
    sp: spAt(state.heat, state.t, state.stepDelay),
    valve: state.overflowT !== null ? 0
      : +(Number.isFinite(state.uAct) ? state.uAct : state.u).toFixed(1),
    valveCmd: state.overflowT !== null ? 0 : +state.u.toFixed(1),
    iae: +iaeC.toFixed(2),
    softIae: +softIaeC.toFixed(2),
    survived: +survived(state).toFixed(2),
    settleTime: state.settleT === null ? -1 : +state.settleT.toFixed(2),
    // Worst overshoot within 20 s after a step (A5). No fallback:
    // a pre-step peak is not overshoot.
    overshoot: +(Number.isFinite(state.overshoot)
      ? Math.max(0, state.overshoot) : 0).toFixed(2),
    // Signed final error PV - final SP (%): settle awards require
    // |finalError| <= DEADBAND at heat end (A4).
    finalError: +(state.h - finalSp(state.heat)).toFixed(2),
    // Emitted value clamped to the rules/snapshot bound (round 11):
    // frantic slider wiggling must not push the whole report over
    // the 100000 validate cap and starve the board.
    valveTravel: +clamp(Number.isFinite(state.valveTravel)
      ? state.valveTravel : 0, 0, 100000).toFixed(2),
    peakLevel: belowRim(state.peak, overflowed),
    // A recovery peak returned to band, so it is sub-rim by
    // definition even if the student later overflowed.
    recoveryPeak: state.recoveryPeak === null || state.recoveryPeak === undefined
      ? -1 : belowRim(state.recoveryPeak, false),
    // Full precision: the 10 s award-eligibility boundary must not be
    // crossed by rounding (10.04 s is ineligible, not "10.0").
    joinedElapsed: state.joinedElapsed || 0,
    heat: state.heat,
  };
}

// localStorage resume (keyed by roundId in the page). Only known fields
// cross the boundary, in either direction.
const STATE_FIELDS = ["heat", "stepDelay", "t", "h", "u", "uAct", "iae", "softIae",
  "peak", "valveTravel", "overflowT", "finished", "settleT", "overshoot",
  "joinedElapsed", "lateCharge", "entryWallMs", "entryProvisional",
  "recoveryPeak", "_excursionPeak", "_bandSince"];
export function serialize(state) {
  const out = {};
  for (const k of STATE_FIELDS) out[k] = state[k];
  return out;
}

// Restore with invariants clamped: a hand-edited or corrupted save
// cannot resurrect an overflow, exceed score bounds, or leave the
// level/valve/time ranges. Overflow is irreversible.
export function restore(saved) {
  if (!saved || !HEATS[saved.heat]) return null;
  const def = heatDef(saved.heat);
  const state = createState(saved.heat, saved.stepDelay);
  for (const k of ["t", "h", "u", "iae", "softIae", "peak", "valveTravel"]) {
    if (!Number.isFinite(saved[k])) return null;
    state[k] = saved[k];
  }
  state.t = clamp(state.t, 0, def.duration);
  state.h = clamp(state.h, 0, 100);
  state.u = clamp(state.u, 0, 100);
  // Legacy saves have no uAct: actual starts at the command.
  state.uAct = Number.isFinite(saved.uAct) ? clamp(saved.uAct, 0, 100) : state.u;
  if (valveTau(state.heat) === 0) state.uAct = state.u;
  // Aligned to the rules bound (round 36): restoring above 10000
  // would emit reports the rules reject wholesale. metrics() also
  // clamps, so even a state corrupted after restore stays in bounds.
  state.iae = clamp(state.iae, 0, 10000);
  state.softIae = clamp(state.softIae, 0, state.iae); // score() clamps 0..1000
  state.peak = clamp(state.peak, state.h, 100);
  state.valveTravel = clamp(state.valveTravel, 0, 100000);
  state.joinedElapsed = Number.isFinite(saved.joinedElapsed)
    ? clamp(saved.joinedElapsed, 0, def.duration) : 0;
  // Round 33: joinedElapsed at the duration means the first entry
  // was at/after the buzzer — no result exists to resume (an older
  // build saved such an entry as a score-0 finisher). Reject the
  // save so the page falls through to endedNoResult.
  if (state.joinedElapsed >= def.duration) return null;
  state.settleT = Number.isFinite(saved.settleT)
    ? clamp(saved.settleT, 0, def.duration) : null;
  state.overshoot = Number.isFinite(saved.overshoot)
    ? clamp(saved.overshoot, 0, 100) : 0; // legacy save: unknown, not peak-derived
  const recThr = recoveryThreshold(saved.heat);
  // A qualifying recovery/excursion can only exist after an upward
  // threshold crossing following the peak move (A46; round 9 shape),
  // so a save timestamped at or before that step cannot carry either.
  const afterFinalStep = state.t > peakStepT(saved.heat, state.stepDelay);
  state.recoveryPeak = Number.isFinite(saved.recoveryPeak) &&
      saved.recoveryPeak >= recThr && afterFinalStep
    ? clamp(saved.recoveryPeak, recThr, 100) : null;
  state._excursionPeak = Number.isFinite(saved._excursionPeak) &&
      saved._excursionPeak >= recThr && afterFinalStep
    ? clamp(saved._excursionPeak, recThr, 100) : null;
  // lateCharge is disclosure state, persisted with the save so a
  // resumed/ended screen quotes the charge actually applied, not 0.
  // Legacy saves without it re-derive the exact A1 charge from
  // joinedElapsed; a present value is bounded by the scored error.
  state.lateCharge = Number.isFinite(saved.lateCharge)
    ? clamp(saved.lateCharge, 0, state.softIae)
    : lateEntryCharge(saved.heat, state.joinedElapsed, state.stepDelay).softIae;
  // Provisional-entry bookkeeping (round 24) survives a reload so an
  // offset arriving in the new load can still correct the entry.
  // Only a plausible wall-clock instant counts; legacy saves have
  // neither field and are treated as synchronized entries.
  state.entryWallMs = Number.isFinite(saved.entryWallMs) &&
      saved.entryWallMs > 0 ? saved.entryWallMs : null;
  state.entryProvisional = saved.entryProvisional === true &&
    state.entryWallMs !== null;
  // _bandSince is only meaningful inside the settle window: at/after
  // the final step, not in the future of the saved clock, and only
  // while the saved level is actually in the final band. Anything
  // else (e.g. 0, which would mint a negative settle time on the
  // next tick) is discarded, not clamped into validity.
  state._bandSince = Number.isFinite(saved._bandSince) &&
      saved._bandSince >= finalStepT(saved.heat, state.stepDelay) &&
      saved._bandSince <= state.t &&
      Math.abs(state.h - finalSp(saved.heat)) <= DEADBAND
    ? saved._bandSince : null;
  if (Number.isFinite(saved.overflowT)) {
    state.overflowT = clamp(saved.overflowT, 0, def.duration);
    state.h = 100;
    state.peak = 100;
    state.finished = false;
  } else if (state.h >= 100) {
    // At the rim is overflow, however saved — including a t=0 save
    // (round 13): no freeboard means h=100 is never a live state,
    // so a restored full tank cannot be played back down.
    state.overflowT = state.t;
    state.peak = 100;
    state.finished = false;
  } else {
    state.overflowT = null;
    state.finished = saved.finished === true || state.t >= def.duration;
    if (state.finished) state.t = def.duration;
  }
  return state;
}

// ── Ideal-valve bridge (playtest overhaul) ─────────────────────
// A short, friendly auto-control demo for the Math panel: the
// valve is IDEAL (tau = 0, stem = demand instantly — Round 1's
// valve), SP steps once, and the controller is the textbook law
//   OP = bias + K_c * (e + (1/tau_I) * integral of e dt)
// with the integral term switched off for P-only. The bias is the
// holding valve at the starting level and is deliberately NOT
// returned: students should see that P-only parks below SP
// (proportional offset — the error itself must supply the extra
// valve opening) and that integral action slowly supplies it
// instead, erasing the offset. Pure/DOM-free so tests can pin
// offset-without-oscillation (P) and zero offset (PI).
export const IDEAL_BRIDGE = {
  h0: 40, sp0: 40, sp1: 65, stepT: 5, duration: 60,
  kcDefault: 1.2, tauIDefault: 12,
};

export function simulateIdealValve({ mode = "P", kc = IDEAL_BRIDGE.kcDefault,
    tauI = IDEAL_BRIDGE.tauIDefault } = {}) {
  const { h0, sp0, sp1, stepT, duration } = IDEAL_BRIDGE;
  const bias = uSteady(h0); // hidden from students by design
  const dt = 0.05;
  let h = h0, integral = 0, peak = h0, crossings = 0, prevErrSign = 0;
  const trace = [{ t: 0, h, sp: sp0 }];
  for (let t = 0; t < duration - 1e-9; t += dt) {
    const sp = t + dt / 2 >= stepT ? sp1 : sp0;
    const e = sp - h;
    if (mode === "PI") integral += e * dt;
    const op = clamp(bias + kc * (e + (mode === "PI" ? integral / tauI : 0)),
      0, 100);
    // Midpoint step on the same tank ODE the rounds use.
    const hMid = h + deriv(h, op) * (dt / 2);
    h = Math.max(0, h + deriv(Math.max(hMid, 0), op) * dt);
    peak = Math.max(peak, h);
    const sign = Math.sign(sp1 - h);
    if (t >= stepT && prevErrSign !== 0 && sign !== 0 && sign !== prevErrSign)
      crossings++;
    if (sign !== 0) prevErrSign = sign;
    if (Math.round((t + dt) * 20) % 5 === 0)
      trace.push({ t: +(t + dt).toFixed(2), h, sp });
  }
  return {
    mode, kc, tauI: mode === "PI" ? tauI : null,
    finalLevel: h, finalSp: sp1, offset: sp1 - h,
    peak, overshoot: Math.max(0, peak - sp1), crossings, trace,
  };
}
