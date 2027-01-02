// MoeTerm Unit 100 — tank dynamics, scoring, ranking, award metrics.
// Pure and DOM-free: imported by tank.html and by deterministic tests.
// Frozen parameters: TANK-SPEC.md §3–§5 (simulation-calibrated, §8),
// Amendment A1 (late entry, rank encoding).

export const ALPHA = 30.0;   // %/s level rise at full valve, before drain (A39 v2: 2x)
export const BETA = 5.86;    // gravity-drain coefficient (ratio preserved, holding unchanged)
export const VALVE_TAU = 1.65; // s; actuator lag total mean lag (3 x 0.55, below)
// Real valve from Round 2 on (standing standard: only Round 1 is
// instantaneous): pure-S actuator package — demand -> 3 first-order
// lags in series (each 0.55 s, total mean lag 1.65 s, the same
// package as Units 110/200) -> 10%/s stem slew. Starts slowly,
// gathers speed, eases in; no sharp deadtime.
export const ACTUATOR_LAG_TAU = VALVE_TAU / 3; // s each, 3 in series
export const VALVE_SLEW = 10; // %/s max stem travel
// Points per soft %*s, recalibrated for the 45 s schedules
// (2026-12-30, simulated). Achievable soft IAE differs by round
// (the lagged valve and the P-only offset accrue unavoidable
// error area), so the charge is per-round: skilled/best play
// lands ~670-760 in every round instead of one round's best
// being another round's mediocre. Measured soft IAE: R1 skilled
// feedforward+P 191 (do-nothing 644); R2 best K_c 380 (K_c=0.2:
// 613); R3 best K_c/tau_I 372; R4 best simple policy 476
// (do-nothing 785). SCORE_CHARGE stays as the Round 1 scalar
// for display/back-compat; score() uses scoreChargeFor(heat).
export const SCORE_CHARGES = { 1: 1.25, 2: 0.7, 3: 1.4, 4: 1.4, 5: 1.4 };
export const SCORE_CHARGE = SCORE_CHARGES[1];
export const scoreChargeFor = (heatNo) => SCORE_CHARGES[heatNo] ?? SCORE_CHARGE;
export const DEADBAND = 2;   // ±% around SP that costs no points
export const SCORE_BASE = 1000;
export const MAX_SUBSTEP = 0.05; // s; top crossing detected when it happens

// Unit 100 is 4 instructor-armable rounds. R1 manual ideal valve
// (45 s, bold multi-step); R2 set-and-run P-only and R3 set-and-run
// PI on the REAL lagged valve (60 s, two long holds 30->55->42 so
// offset, settling and ringing are each observable in-window —
// holistic physics audit 2026-12-30: the old ideal-valve /10-scaled
// auto rounds never reached SP and scored monotonically in Kc);
// R4 manual lagged valve on a bolder 45 s schedule.
// mode: "manual" | "P" | "PI"; valve: "ideal" (tau=0) | "lagged".
export const HEATS = {
  1: { heat: 1, mode: "manual", valve: "ideal", h0: 30, duration: 45, steps: [[0, 30], [4, 55], [16, 35], [28, 60], [37, 42]] },
  2: { heat: 2, mode: "manual", valve: "lagged", h0: 30, duration: 45, steps: [[0, 30], [4, 55], [16, 35], [28, 60], [37, 42]] },
  3: { heat: 3, mode: "manual", valve: "lagged", h0: 60, duration: 45, steps: [[0, 60]] },
  4: { heat: 4, mode: "P", valve: "lagged", h0: 30, duration: 60, steps: [[0, 30], [4, 55], [34, 42]] },
  5: { heat: 5, mode: "PI", valve: "lagged", h0: 30, duration: 60, steps: [[0, 30], [4, 55], [34, 42]] },
};
// Round 3 is the Measured Drain round: it reuses the Unit 110
// Round 1 drain schedule (calm, surge at 12 s, restricted at 28 s),
// applied as a multiplier on Tank 2 drain. The schedule is named
// on screen in Round 3 (measured), unlike the unmeasured variant.
export const DRAIN_EVENTS_110_R1 = [[12, 1.30], [28, 0.72]];
export const drainKAt = (heatNo, t) => {
  if (heatNo !== 3) return 1;
  let k = 1; for (const [et, ek] of DRAIN_EVENTS_110_R1) if (t >= et) k = ek;
  return k;
};
export const isAutoHeat = (heatNo) =>
  HEATS[heatNo]?.mode === "P" || HEATS[heatNo]?.mode === "PI";

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function heatDef(heatNo) {
  const def = HEATS[heatNo];
  if (!def) throw new Error(`unknown heat ${heatNo}`);
  return def;
}

// Round 1 valve is ideal/instantaneous (tau=0: learn the
// interface); from Round 2 the stem lags the demand through the
// S-curve package, controller and manual rounds alike.
export const valveTau = (heatNo) =>
  HEATS[heatNo]?.valve === "lagged" ? VALVE_TAU : 0;

// Amendment A2/A3: the first SP step instant is randomized per heat by
// the console (config.stepDelay) so anticipatory bang-bang cannot
// pre-open the valve. The 45 s schedules put the first step at 4 s
// and the second at 16 s, so the randomized window is 3-6 s
// (default 4 = the printed schedule); later steps keep spec times.
export const DEFAULT_STEP_DELAY = 4;
export const STEP_DELAY_MIN = 3;
export const STEP_DELAY_MAX = 6;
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

// finalSp is the CLOSING target (42/42/42/55): settle + finalError
// are judged against it. peakSp is the highest target (60/60/60/75):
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
// peak >= peak SP + 5 (65% / 65% / 65% / 80% for rounds 1-4) crossed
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

// Two interacting tanks in series (MT-007): feed enters Tank 1
// (h1, state.h1); the tanks exchange flow q12 both ways through
// the connecting line, driven by the head difference; Tank 2
// (h2, state.h, the measured level LT-102) drains to outlet.
// q12 > 0 flows Tank 1 -> Tank 2. Equal tank areas.
export const TANK_HEIGHT = 100; // % in both tanks; touching it overflows
export const K12 = 30.0; // %/s inter-tank flow at a 100% head difference
export const AREA_RATIO = 2; // Tank 1 cross-section / Tank 2 cross-section
export const q12 = (h1, h2) => {
  const d = (Number.isFinite(h1) ? h1 : 0) - (Number.isFinite(h2) ? h2 : 0);
  return K12 * Math.sign(d) * Math.sqrt(Math.abs(d) / 100);
};
export const h1Steady = (h2, k = 1) => {
  const q = k * BETA * Math.sqrt(Math.max(h2, 0) / 100);
  return h2 + 100 * (q / K12) ** 2;
};
export function deriv2(h1, h2, u, k = 1) {
  const flow = q12(h1, h2);
  const inflow = ALPHA * (clamp(Number.isFinite(u) ? u : 0, 0, 100) / 100);
  const drain = k * BETA * Math.sqrt(Math.max(h2, 0) / 100);
  return [(inflow - flow) / AREA_RATIO, flow - drain];
}

export function createState(heatNo, stepDelay = DEFAULT_STEP_DELAY) {
  const def = heatDef(heatNo);
  return {
    heat: def.heat,
    stepDelay: validStepDelay(stepDelay),
    t: 0,
    h: def.h0,
    h1: h1Steady(def.h0), // Tank 1 level % (Tank 2 is h)
    u: uSteady(def.h0),   // commanded valve %
    uAct: uSteady(def.h0), // actual valve % (lags demand in Round 4)
    _lag: [uSteady(def.h0), uSteady(def.h0), uSteady(def.h0)], // S-curve stages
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
  // Ideal valve (Round 1): actual stem follows the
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
    if (state.heat === 3) boundaries.push(12, 28); // drain events: k constant per substep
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
    // Actual valve chases the demand (S-curve package from
    // Round 2; Round 1 tau=0 so uAct === u exactly). Midpoint actual
    // drives this substep; the 3 lag stages advance exactly
    // (exponential per stage under held demand), then the stem
    // slew caps how far the output moves in the substep.
    const tau = valveTau(state.heat);
    const uAct0 = Number.isFinite(state.uAct) ? state.uAct : state.u;
    let uActMid = state.u, uActEnd = state.u;
    if (tau > 0) {
      if (!Array.isArray(state._lag) || state._lag.length !== 3 ||
          state._lag.some((v) => !Number.isFinite(v)))
        state._lag = [uAct0, uAct0, uAct0];
      const prop = (stages, dt) => {
        let x = state.u;
        return stages.map((st) => {
          const n = st + (x - st) * (1 - Math.exp(-dt / ACTUATOR_LAG_TAU));
          x = n; return n;
        });
      };
      const slew = (to, dt) =>
        uAct0 + clamp(to - uAct0, -VALVE_SLEW * dt, VALVE_SLEW * dt);
      uActMid = slew(prop(state._lag, step / 2)[2], step / 2);
      state._lag = prop(state._lag, step);
      uActEnd = slew(state._lag[2], step);
    }
    // Two-tank midpoint step: Tank 1 (a0) feeds Tank 2 (h0 = h).
    const a0 = Number.isFinite(state.h1) ? state.h1 : h1Steady(h0);
    const kMid = drainKAt(state.heat, segMid);
    const [daM, dbM] = deriv2(a0, h0, uActMid, kMid);
    const aMid = a0 + daM * (step / 2), hMid = h0 + dbM * (step / 2);
    const [da, db] = deriv2(Math.max(aMid, 0), Math.max(hMid, 0), uActMid, kMid);
    let newA = a0 + da * step, newH = h0 + db * step;
    if (hMid <= 0 && dbM < 0) { newA = a0 + daM * step; newH = h0 + dbM * step; }

    if (newA >= TANK_HEIGHT || newH >= TANK_HEIGHT) {
      let frac = 1;
      if (newH > h0) frac = Math.min(frac, clamp((100 - h0) / (newH - h0), 0, 1));
      if (newA > a0) frac = Math.min(frac, clamp((100 - a0) / (newA - a0), 0, 1));
      const live = step * frac;
      const err = Math.abs(sp - (h0 + Math.min(newH, 100)) / 2);
      state.iae += err * live;
      state.softIae += Math.max(0, err - DEADBAND) * live;
      state.t += live;
      state.h1 = Math.min(100, a0 + (newA - a0) * frac);
      state.h = Math.min(100, h0 + (newH - h0) * frac);
      if (newH >= newA) state.h = 100; else state.h1 = 100;
      state.peak = 100;
      if (inOvershootWindow) state.overshoot = Math.max(state.overshoot || 0, directionalExcess(100), 0);
      state.overflowT = state.t;
      state.uAct = uActEnd;
      break;
    }
    state.h1 = Math.max(0, newA);
    state.h = Math.max(0, newH);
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
    // move (t=28 s every round). Merely already being above the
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
  clamp(SCORE_BASE - scoreChargeFor(state.heat) *
    Math.max(0, state.softIae), 0, SCORE_BASE);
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
  // truncated (45 s rounds: honest max is 45 x 100 = 4500).
  // softIae stays <= iae, as advance/restore maintain.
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
    level1: belowRim(Number.isFinite(state.h1) ? state.h1 : h1Steady(state.h), overflowed),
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
const STATE_FIELDS = ["heat", "stepDelay", "t", "h", "h1", "u", "uAct", "_lag", "iae", "softIae",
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
  state.h1 = Number.isFinite(saved.h1) ? clamp(saved.h1, 0, 100) : h1Steady(state.h);
  state.u = clamp(state.u, 0, 100);
  // Legacy saves have no uAct: actual starts at the command.
  state.uAct = Number.isFinite(saved.uAct) ? clamp(saved.uAct, 0, 100) : state.u;
  if (valveTau(state.heat) === 0) state.uAct = state.u;
  // S-curve stages: legacy saves have none — start all at the stem.
  state._lag = Array.isArray(saved._lag) && saved._lag.length === 3 &&
      saved._lag.every((v) => Number.isFinite(v))
    ? saved._lag.map((v) => clamp(v, 0, 100))
    : [state.uAct, state.uAct, state.uAct];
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
  } else if (state.h >= 100 || state.h1 >= 100) {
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
  let h = h0, hUp = h1Steady(h0), integral = 0, peak = h0, crossings = 0, prevErrSign = 0;
  const trace = [{ t: 0, h, sp: sp0 }];
  for (let t = 0; t < duration - 1e-9; t += dt) {
    const sp = t + dt / 2 >= stepT ? sp1 : sp0;
    const e = sp - h;
    if (mode === "PI") integral += e * dt;
    const op = clamp(bias + kc * (e + (mode === "PI" ? integral / tauI : 0)),
      0, 100);
    // Midpoint step on the same two-tank ODE the rounds use.
    const [daM, dbM] = deriv2(hUp, h, op);
    const aMid = hUp + daM * (dt / 2), hMid = h + dbM * (dt / 2);
    const [da, db] = deriv2(Math.max(aMid, 0), Math.max(hMid, 0), op);
    hUp = Math.max(0, hUp + da * dt);
    h = Math.max(0, h + db * dt);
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

// ── Set-and-run auto rounds (Rounds 2-3) ───────────────────────
// The student sets K_c (and tau_I in Round 3), presses Run, and
// the 60 s schedule (30 -> 55% at 4 s -> 42% at 34 s) plays back
// fast; no live mid-run tweaking. REAL lagged valve (3 x 0.55 s
// S-lag + 10%/s slew, same package as R4/U110/U200) and the
// textbook law with NO hidden scaling:
//   OP demand = bias + K_c * (e + (1/tau_I) * integral of e dt)
// integral term off in Round 2 (P-only). bias is the holding valve
// at the starting level (+0.3%OP steady load) and is NOT returned:
// holding 55%/42% needs a permanently higher OP than bias, so
// P-only parks below SP (offset ~3.8% at K_c=1, ~2.3% at K_c=2,
// ~1.6% at K_c=3 — visible at every sane gain) and integral
// action erases it. Measured regimes (2026-12-30 sweep): K_c=0.5
// sluggish (peak 42% vs SP 55%); K_c=2-3 crisp, demand saturation
// 0-4% of the round, stem inside ~20-86%; K_c>=12 sustained
// ringing (>=3 SP-crossing cycles, saturation >55%); K_c=30
// bang-bang limit cycle. Score optimum is interior (K_c~3.8 P,
// K_c~3/tau_I~20 PI, soft IAE ~145-150; charge 1.4 -> ~790).
// offset is the STEADY-STATE offset: after the 60 s schedule the
// sim holds the closing SP (up to +240 s, not played back) until
// the level parks. Score/IAE/trace cover the 60 s schedule only.
export const AUTO_KC_MIN = 0.2, AUTO_KC_MAX = 30.0; // ~2.5 x Ku (~12)
export const AUTO_LOAD_BIAS = 0.3; // %OP over starting holding valve
export const AUTO_TAUI_MIN = 1, AUTO_TAUI_MAX = 30; // s/repeat (min 1: integral blow-up)
export const AUTO_HOLD_S = 240; // steady-state hold after the schedule

// Observed-oscillation statistics from a trace/rows array
// ({t,h,sp,sat?}): SP crossings that follow a >=2% excursion
// (so noise/band grazes never count), full cycles = crossings/2,
// tail peak-to-peak amplitude over the last 15 s, and demand
// saturation %. Coaching copy must key on THIS, never on the
// knob position alone. Shared with pi-tuning-core (re-exported).
export function oscillationStats(rows, fromT = 0) {
  let crossings = 0, prevSign = 0, excursion = 0, satCount = 0, n = 0;
  for (const r of rows || []) {
    if (r.t < fromT) continue;
    n++;
    if (r.sat) satCount++;
    const err = r.sp - r.h;
    excursion = Math.max(excursion, Math.abs(err));
    const sign = Math.sign(err);
    if (prevSign !== 0 && sign !== 0 && sign !== prevSign &&
        excursion >= 2) { crossings++; excursion = Math.abs(err); }
    if (sign !== 0) prevSign = sign;
  }
  const tEnd = rows && rows.length ? rows[rows.length - 1].t : 0;
  const tail = (rows || []).filter((r) => r.t >= tEnd - 15);
  const tailAmp = tail.length
    ? Math.max(...tail.map((r) => r.h)) -
      Math.min(...tail.map((r) => r.h)) : 0;
  return { crossings, cycles: Math.floor(crossings / 2), tailAmp,
           satPct: n ? 100 * satCount / n : 0 };
}

export function simulateAutoRun({ heat = 4, kc = 1.2, tauI = 12 } = {}) {
  const def = heatDef(heat);
  if (!isAutoHeat(heat)) throw new Error(`heat ${heat} is not an auto round`);
  const mode = def.mode; // "P" | "PI"
  const kcC = clamp(Number.isFinite(kc) ? kc : 1.2, AUTO_KC_MIN, AUTO_KC_MAX);
  const tauIC = clamp(Number.isFinite(tauI) ? tauI : 12,
    AUTO_TAUI_MIN, AUTO_TAUI_MAX);
  const bias = uSteady(def.h0) + AUTO_LOAD_BIAS; // hidden by design
  const dt = 0.05, holdEnd = def.duration + AUTO_HOLD_S;
  let h = def.h0, hUp = h1Steady(def.h0), integral = 0, iae = 0, softIae = 0, peak = def.h0;
  let stem = bias, lag = [bias, bias, bias];
  let finalLevel = def.h0, overflowT = null;
  const trace = [{ t: 0, h, sp: def.steps[0][1], op: bias,
                   demand: bias, sat: false }];
  for (let t = 0; t < holdEnd - 1e-9; t += dt) {
    const sp = t < def.duration ? spAt(heat, t + dt / 2) : finalSp(heat);
    const e = sp - h;
    const opRaw = bias + kcC *
      (e + (mode === "PI" ? integral / tauIC : 0));
    const demand = clamp(opRaw, 0, 100);
    // Pure-S actuator: 3 exact-exponential lag stages + slew.
    let x = demand;
    lag = lag.map((st) => {
      const n = st + (x - st) * (1 - Math.exp(-dt / ACTUATOR_LAG_TAU));
      x = n; return n;
    });
    const rateSaturated = Math.abs(x - stem) > VALVE_SLEW * dt;
    stem += clamp(x - stem, -VALVE_SLEW * dt, VALVE_SLEW * dt);
    // Conditional integration (anti-windup): freeze while position-
    // or rate-saturated and error drives demand deeper.
    if (mode === "PI" &&
        !(((opRaw !== demand) || rateSaturated) &&
          ((demand > stem && e > 0) || (demand < stem && e < 0))))
      integral += e * dt;
    const [daM, dbM] = deriv2(hUp, h, stem, drainKAt(heat, t + dt / 2));
    const aMid = hUp + daM * (dt / 2), hMid = h + dbM * (dt / 2);
    const [da, db] = deriv2(Math.max(aMid, 0), Math.max(hMid, 0), stem, drainKAt(heat, t + dt / 2));
    hUp = Math.max(0, hUp + da * dt);
    h = Math.max(0, h + db * dt);
    if (hUp >= 100 && overflowT === null) overflowT = t + dt;
    if (t < def.duration) {
      const err = Math.abs(sp - Math.max(hMid, 0));
      iae += err * dt;
      softIae += Math.max(0, err - DEADBAND) * dt;
      peak = Math.max(peak, h);
      if (h >= 100 && overflowT === null) overflowT = t + dt;
      if (Math.round((t + dt) * 20) % 2 === 0)
        trace.push({ t: +(t + dt).toFixed(2), h, sp, op: stem,
                     demand, sat: opRaw !== demand });
      if (t + dt >= def.duration - 1e-9) finalLevel = h;
    }
  }
  const runScore = overflowT !== null ? 0
    : clamp(SCORE_BASE - scoreChargeFor(heat) * softIae, 0, SCORE_BASE);
  const osc = oscillationStats(trace, def.steps[1][0]);
  return {
    heat, mode, kc: kcC, tauI: mode === "PI" ? tauIC : null,
    duration: def.duration, score: runScore, iae, softIae,
    finalLevel, finalSp: finalSp(heat), steadyLevel: h,
    offset: finalSp(heat) - h, peak, overflowT, trace,
    satPct: osc.satPct, crossings: osc.crossings,
    cycles: osc.cycles, tailAmp: osc.tailAmp,
  };
}
// Back-compat alias (the valve is no longer ideal; new code uses
// simulateAutoRun).
export const simulateIdealAuto = simulateAutoRun;
