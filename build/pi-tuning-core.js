// MoeTerm Unit 200 — PI tuning experiment competition core.
// Pure, deterministic, no DOM/Firebase. Contract: ACTIVITY-INTERFACE §14.
// One submitted (Kc, tauI) is evaluated on BOTH tests; ranking and the
// reveal use these re-simulated scores, never client-reported scores.

import { oscillationStats } from "./tank-core.js";
export { oscillationStats };

// Kc max 30 = 2.5 x Ku (Ku~12 on the aligned plant,
// findUltimateGain below): students can push well past sustained
// oscillation into hard saturation limit-cycling.
export const KC_MIN = 0, KC_MAX = 30;          // %OP per %error (slider range)
export const TAUI_MIN = 1, TAUI_MAX = 180;   // reset time, s (min 1: integral blow-up)
export const AUTOTUNE = Object.freeze({ kc: 1.9, tauI: 9 });
// Re-searched 2026-12-30 under the student objective (tauI >= 3 s
// submittable floor, pump scale 3.0): Kc 1.9 / tauI 9, ~1911.
export const TAU_I_FLOOR = 3;
export function submitGate(best, phase) {
  if (!["experiment", "submit", "reveal", "Retry Round"].includes(phase))
    return { ok: false, reason: "not_live" };
  if (!best) return { ok: false, reason: "no_best" };
  if (best.ti < TAU_I_FLOOR) return { ok: false, reason: "taui_floor" };
  return { ok: true, reason: "ok" };
}
export function kuCoaching(kc, osc) {
  if (kc >= 8) return "overflow_risk";
  if (osc && osc.cycles >= 2 && osc.tailAmp >= 2 && kc >= 6)
    return "at_past_ku";
  if (kc >= 4) return "strong_ringing";
  return "watch";
}
export const VALVE_SLEW = 10;  // %OP/s max valve slew (user decision 2026-12-27)
// Pure S distributed lag (user decision 2026-12-27, workshop-wide):
// 3 first-order lags in series, no true deadtime. On screen: "actuator lag".
export const ACTUATOR_LAGS = 3;
export const ACTUATOR_LAG_TAU = 0.55;  // s each

// Legal roundState transitions for the experiment competition.
// Existing heat states (armed/countdown/running) are NOT part of this
// table and keep their v2 transitions; pi-tuning never enters them.
export const PI_PHASES = ["experiment", "submit", "reveal", "Retry Round"];
export const PI_TRANSITIONS = Object.freeze({
  locked:     ["experiment"],
  ended:      ["experiment", "locked"],
  experiment: ["submit", "locked"],   // close window / abort
  submit:     ["reveal", "experiment", "locked"], // close / reopen (teacher mistake) / abort
  reveal:     ["Retry Round", "locked", "ended"],
  Retry Round:    ["ended", "locked"],
});
export const piTransitionLegal = (from, to) =>
  Array.isArray(PI_TRANSITIONS[from]) && PI_TRANSITIONS[from].includes(to);

// ---- Instructor-armable stages (7-step interactive, Track C) ----
// Room contract (Wave 0, frozen): rooms/<room>/config flat scalars
// activeActivity="pi-tuning", heat = stage 1-4, roundState =
// experiment/submit/reveal/Retry Round, competitorKc/competitorTauI =
// room #1 student's submitted tuning, competitorName = that
// student's display name, finalBoss = boolean instructor trigger
// for Act 2. No D1/rules change. A config without a valid heat is
// NOT an armed room stage: the page falls back to solo practice
// (local stage selection + local Final Round button), so the
// console must always write heat 1-4 when arming a room.
export const U200_STAGES = Object.freeze([
  Object.freeze({ stage: 1, id: "p-only", mode: "p",
    label: "Stage 1 · Lagged P-Only (find Ku)",
    knobs: Object.freeze(["kc"]), simHorizonS: 90, softWindowS: 90,
    submittable: false }),
  Object.freeze({ stage: 2, id: "manual-pi", mode: "pi",
    label: "Stage 2 · Lagged Manual PI",
    knobs: Object.freeze(["kc", "tauI"]), simHorizonS: 90,
    softWindowS: 90, submittable: true }),
  Object.freeze({ stage: 3, id: "imc-fine-tune", mode: "imc",
    label: "Stage 3 · IMC Starter + Fine-Tune",
    knobs: Object.freeze(["kc", "tauI"]), simHorizonS: 90,
    softWindowS: 90, submittable: true }),
  Object.freeze({ stage: 4, id: "Final Round", mode: "Final Round",
    label: "Stage 4 · Final Round",
    knobs: Object.freeze([]), simHorizonS: 90,
    softWindowS: 90, submittable: false }),
]);

// Pure stage-lock decision from a room config (or null/garbage).
// locked=true only for an armed room stage; then the student is
// pinned to exactly that stage (no skip to IMC/MPC, no local
// Final Round). Act 2 / MPC is visible only when the instructor
// has written finalBoss === true (strict boolean, never truthy
// strings). Solo callers pass their local stage/start instead.
export function u200StageGate(cfg, local = {}) {
  const heat = cfg && cfg.activeActivity === "pi-tuning"
    ? Number(cfg.heat) : NaN;
  const locked = Number.isInteger(heat) && heat >= 1 && heat <= 4;
  const localStage = Number.isInteger(local.stage) &&
    local.stage >= 1 && local.stage <= 4 ? local.stage : 1;
  const stage = locked ? heat : localStage;
  const finalBoss = locked ? cfg.finalBoss === true
    : local.finalBoss === true;
  const act = stage !== 4 ? 0 : finalBoss ? 2 : 1;
  return Object.freeze({
    locked, solo: !locked, stage,
    stageDef: U200_STAGES[stage - 1],
    finalBoss, act,
    mpcVisible: act === 2,
    canSelectStage: !locked,
    canUnleashLocally: !locked && stage === 4 && !finalBoss,
    view: stage === 4 ? "Final Round" : "experiment",
  });
}

// Pure Stage 4 race resolution. Act 1 races ONLY the top student
// vs Autotuned PI; MPC joins only in Act 2 (finalBoss). Top
// student comes from the room config (competitorName/Kc/TauI =
// actual #1 submission) when present and in range, else the
// caller's fallback (solo: local best run; reveal snapshot top).
export function resolveShowdown(cfg, local = {}, fallback = null) {
  const gate = u200StageGate(cfg, local);
  const kc = cfg ? Number(cfg.competitorKc) : NaN;
  const tauI = cfg ? Number(cfg.competitorTauI) : NaN;
  const name = cfg && typeof cfg.competitorName === "string" &&
    cfg.competitorName.trim() ? cfg.competitorName.trim() : null;
  let topStudent = null;
  if (name && validTuning(kc, tauI))
    topStudent = Object.freeze({ name, kc, tauI, source: "room" });
  else if (fallback && validTuning(Number(fallback.kc),
      Number(fallback.tauI)))
    topStudent = Object.freeze({
      name: typeof fallback.name === "string" && fallback.name.trim()
        ? fallback.name.trim() : "Your best run",
      kc: Number(fallback.kc), tauI: Number(fallback.tauI),
      source: fallback.source || "local" });
  const racers = gate.act === 2
    ? Object.freeze(["top-student", "autotuned-pi", "mpc"])
    : gate.act === 1
      ? Object.freeze(["top-student", "autotuned-pi"])
      : Object.freeze([]);
  return Object.freeze({ ...gate, topStudent, racers });
}

// Reveal Card 1 manual schedule: synced to Track A's Unit 100
// Round 4 (tank-core HEATS[4], read-only): 45 s manual lagged
// S-curve, h0=40, steps 40->68@4->48@16->75@28->55@37. Tests
// pin this against HEATS[4] so the card can never drift again.
export const U200_REVEAL_MANUAL = Object.freeze({
  h0: 40, duration: 45, scoreFrom: 4,
  steps: Object.freeze([[0, 40], [4, 68], [16, 48], [28, 75],
    [37, 55]].map((r) => Object.freeze(r))),
});

// The two evaluation tests. Soft-IAE scoring identical to the mock:
// score = max(0, 1000 - integral max(0,|e|-2) dt) from the event instant;
// overflow (h>=100) scores 0 for that test.
// A46 denser tests (90 s each, unchanged): the step test also
// steps DOWN (integral unwinding is scored, not just rising), and
// the disturbance test starts at 14 s with three drain moves
// instead of 42 s of nothing then one. Schedules are disclosed to
// students — they practise on these exact tests.
export const PI_TESTS = Object.freeze([
  Object.freeze({ id: "step",
    label: "Setpoint step 50% → 72% at 10 s, then down to 60% at 52 s",
    sp0: 50, sp1: 72, stepAt: 10, distAt: null, dist: 1, duration: 90,
    spSchedule: Object.freeze([[0, 50], [10, 72], [52, 60]]),
    distSchedule: Object.freeze([[0, 1]]) }),
  Object.freeze({ id: "dist",
    label: "Drain disturbance at SP 60%: drain ×0.62 at 14 s, " +
      "back to normal at 48 s, ×1.25 at 68 s",
    sp0: 60, sp1: 60, stepAt: null, distAt: 14, dist: 0.62, duration: 90,
    spSchedule: Object.freeze([[0, 60]]),
    distSchedule: Object.freeze([[0, 1], [14, 0.62], [48, 1], [68, 1.25]]) }),
]);
// Retry Round (unseen, teacher-armed): same two-move shape as the
// practised tests — SP up then down, drain moves after — so the
// Retry Round is not easier than what students practised on. The
// autotune benchmark on it is recomputed, never hard-coded stale.
export const PI_REMATCH = Object.freeze({ id: "Retry Round",
  label: "Retry Round: SP 55% → 75% at 10 s, down to 63% at 52 s; " +
    "drain ×0.8 at 30 s, back to normal at 62 s, ×1.15 at 76 s",
  sp0: 55, sp1: 75, stepAt: 10, distAt: 30, dist: 0.8, duration: 90,
  spSchedule: Object.freeze([[0, 55], [10, 75], [52, 63]]),
  distSchedule: Object.freeze([[0, 1], [30, 0.8], [62, 1], [76, 1.15]]) });

export function validTuning(kc, tauI) {
  return Number.isFinite(kc) && Number.isFinite(tauI) &&
    kc >= KC_MIN && kc <= KC_MAX && tauI >= TAUI_MIN && tauI <= TAUI_MAX;
}

// ---- Shared plant: the ONE valve + tank model for PI and MPC ----
// pi-tuning.html imports these instead of carrying its own copy, so
// the page, the console re-simulation and the MPC benchmark can
// never drift onto different physics.
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const clampOp = (v) => clamp(v, 0, 100);

// Valve state: {lag:[x,x,x], op, rateSaturated}. Starts steady at
// the given stem position. stepValve advances the pure-S actuator
// lag (3 x tau=0.55 s) and the 10%/s stem slew by dt under a held
// OP demand; returns the new stem position. Demand is NOT the stem:
// the lag + slew are exactly what students must brake early for.
export function newValve(stem) {
  return { lag: [stem, stem, stem], op: stem, rateSaturated: false };
}
export function stepValve(valve, demand, dt) {
  let lagIn = demand;
  for (let k = 0; k < ACTUATOR_LAGS; k++) {
    valve.lag[k] += (lagIn - valve.lag[k]) * (dt / ACTUATOR_LAG_TAU);
    lagIn = valve.lag[k];
  }
  valve.rateSaturated = Math.abs(lagIn - valve.op) > VALVE_SLEW * dt;
  valve.op += clamp(lagIn - valve.op, -VALVE_SLEW * dt, VALVE_SLEW * dt);
  return valve.op;
}

// Tank: dh/dt = 30.0*(u/100) - 5.86*drain*sqrt(max(h,0)/100),
// h,u in %. SAME plant as Unit 100 (tank-core ALPHA/BETA) — the
// holistic audit (2026-12-30) found Unit 200 running at half
// speed (5.0/2.93), which starved the valve: OP pegged at 100%
// for 12+ s on the old 50->86% step and hid Kc sensitivity.
// Holding valve is unchanged (same ratio). One explicit Euler
// step of dt (0.1 s everywhere).
export const PLANT_ALPHA = 30.0, PLANT_BETA = 5.86;
export function stepTank(h, op, drain, dt) {
  return Math.max(0,
    h + (PLANT_ALPHA * op / 100 -
         PLANT_BETA * drain * Math.sqrt(Math.max(h, 0) / 100)) * dt);
}

// Steady valve that holds level h against drain multiplier d.
// Used for the PI bias and the MPC trim estimate (never displayed
// as a numeric steady-state readout to students).
export const steadyValve = (h, drain = 1) =>
  (100 * 5.86 / 30) * drain * Math.sqrt(Math.max(h, 0) / 100);

// Soft-IAE scoring increment: error inside the ±2% band is free.
export const softIaeStep = (e, dt) => Math.max(0, Math.abs(e) - 2) * dt;
export const scoreFromIae = (iae, overflowAt) =>
  overflowAt !== null ? 0 : Math.max(0, 1000 - iae);

// Schedule value at time t (last entry with ts <= t). Only the
// current value is ever returned; callers cannot see future moves
// through this helper's result.
export function schedAt(sched, t, fallback) {
  let v = fallback;
  if (Array.isArray(sched)) for (const [ts, val] of sched)
    if (t >= ts) v = val;
  return v;
}

// Deterministic PI simulation of one test. Plant (tank-core):
// dh/dt = 30.0*(u/100) - 5.86*drain*sqrt(max(h,0)/100), h,u in %.
// Controller: OP = bias + Kc*(e + (1/tauI)*integral e dt), e = SP-PV,
// bias = u_ss(sp0) = (100*5.86/30)*sqrt(sp0/100). Anti-windup: conditional
// integration — integral frozen while OP saturated and error drives
// it deeper. Fixed dt=0.1 substeps; identical inputs -> identical rows.
export function simulatePiTest(test, kc, tauI) {
  if (!validTuning(kc, tauI)) return null;
  return simulatePiInternal(test, kc, tauI);
}

// P-only experiment (tauI = infinity): integral action OFF, so the
// level settles with a steady offset and, past the ultimate gain
// Ku, the actuator lag makes it ring without settling. Not a
// submittable tuning (validTuning still rejects tauI=Infinity);
// this is the Stage-1 scaffold students explore before Manual PI.
export function simulatePOnlyTest(test, kc) {
  if (!Number.isFinite(kc) || kc < KC_MIN || kc > KC_MAX) return null;
  return simulatePiInternal(test, kc, Infinity);
}

function simulatePiInternal(test, kc, tauI) {
  const dt = 0.1;
  let h = test.sp0, integral = 0, iae = 0, peak = h, overflowAt = null;
  const bias = steadyValve(test.sp0);
  const valve = newValve(bias);  // stem + S-lag states, steady at bias
  const rows = [];
  const scoreFrom = test.scoreFrom ?? test.stepAt ?? test.distAt ?? 0;
  const scoreUntil = test.scoreUntil ?? Infinity;
  for (let i = 0; i <= Math.round(test.duration / dt); i++) {
    const t = i * dt;
    const sp = schedAt(test.spSchedule, t,
      (test.stepAt != null && t >= test.stepAt) ? test.sp1 : test.sp0);
    const drain = schedAt(test.distSchedule, t,
      (test.distAt != null && t >= test.distAt) ? test.dist : 1);
    const e = sp - h;
    const p = kc * e, iTerm = tauI === Infinity ? 0 : (kc / tauI) * integral;
    const opRaw = bias + p + iTerm;
    const opDemand = clampOp(opRaw);
    const op = stepValve(valve, opDemand, dt);
    rows.push({ t, h, sp, op, demand: opDemand,
                p, i: iTerm, bias, sat: opRaw !== opDemand });
    if (overflowAt === null && h >= 100) overflowAt = t;
    if (t >= scoreFrom && t <= scoreUntil) iae += softIaeStep(e, dt);
    // Anti-windup: freeze while position- or rate-saturated and the
    // error drives the demand deeper past the actual stem.
    // (test.aw === false is the page's windup demo only.)
    if (test.aw === false ||
        !(((opRaw !== opDemand) || valve.rateSaturated) &&
          ((opDemand > op && e > 0) || (opDemand < op && e < 0))))
      integral += e * dt;
    h = stepTank(h, op, drain, dt);
    if (h > peak) peak = h;
  }
  return { rows, iae, score: scoreFromIae(iae, overflowAt), peak, overflowAt };
}

// ---- Fair S-curve MPC (Reveal "Watch MPC" + Retry Round benchmark) ----
// 100% fair, zero peeking, same plant as PI:
//  * The controller sees only the CURRENT setpoint (held flat over
//    the prediction horizon) and the measured level/stem. It never
//    reads future SP steps or the true hidden drain multiplier;
//    the true drain is used only by stepTank to advance the world.
//  * Drain is estimated online (observer): invert the tank equation
//    from the measured level change and the known stem position,
//    low-pass filtered. Disturbances are detected from the level
//    moving, exactly as a real controller would see them.
//  * Every 0.2 s (and immediately when the current SP changes) it
//    re-plans: candidate predictive OPdemand policies
//    demand = clamp(trim_hat + Kp*e - Kd*rate) are rolled forward
//    12 s through the exact shared stepValve/stepTank at dt=0.1 s,
//    scored on soft-IAE + a small |e| centring term + terminal
//    error + a demand-move penalty, and the best policy's first
//    demand is applied. The Kd (braking) term is what makes the
//    level land in an S-curve instead of overshooting: demand is
//    cut while the level is still rising fast, because the plan
//    can see the actuator lag + slew carrying the stem on.
//  * Same demand clamp 0-100, same valve, same tank, same scoring
//    as simulatePiTest. No lag-free manual shortcut.
export const MPC_HORIZON_S = 12;
export const MPC_CONTROL_DT = 0.2;
// Exact planner objective, exported so the student Math panel and
// tests state it truthfully (mpc_valve_penalty_check): per plan,
// cost = MOVE_PENALTY*|first demand - current demand|
//      + sum over the 12 s horizon of
//        (max(0,|e|-2) + 0.02*|e|)*dt          (tracking + centring)
//      + sum of (h-96)*50*dt while h > 96       (soft rim penalty;
//        h<100 is NOT a hard planner constraint — overflow is
//        scored 0 by the shared scoring, and the rim term keeps
//        plans off it)
//      + sum of 0.3*max(0, demand-85, 15-demand)*dt
//                                               (saturation-band
//        penalty: plans that peg the valve pay, so MPC keeps OP
//        headroom instead of flat-lining at the rails)
//      + 2*(max(0,|eT|-2) + 0.1*|eT|)          (terminal error).
// So YES, a valve-move penalty exists beyond the hard constraints
// (demand clamp 0-100%, actuator lag + 10%/s slew in the plant):
// a small 0.01 per %OP of first-move demand change, plus a 0.03
// hysteresis a rival policy must beat. It is deliberately tiny —
// it stops demand chatter, it does not trade away tracking.
export const MPC_OBJECTIVE = Object.freeze({
  horizonS: MPC_HORIZON_S, controlDt: MPC_CONTROL_DT,
  softBand: 2, centreWeight: 0.02,
  rimThreshold: 96, rimWeight: 50,
  terminalWeight: 2, terminalCentreWeight: 0.1,
  movePenalty: 0.01, hysteresis: 0.03,
  satBandLo: 15, satBandHi: 85, satWeight: 0.3,
  demandMin: 0, demandMax: 100, slewPerS: VALVE_SLEW,
});
// Candidate (Kp, Kd) braking policies: Kp %OP/%error, Kd %OP per
// (%level/s). Kd/Kp is the braking look-ahead time (0.7/1.4/2.8 s).
const MPC_POLICIES = Object.freeze(
  [2, 3.5, 5, 7, 10, 14, 20, 30].flatMap((kp) =>
    [0.7, 1.4, 2.8].map((r) => Object.freeze([kp, kp * r]))));

export function simulateMpcTest(test) {
  if (!test || !Number.isFinite(test.sp0) ||
      !Number.isFinite(test.duration) || test.duration <= 0) return null;
  const dt = 0.1;
  const horizonSteps = Math.round(MPC_HORIZON_S / dt);
  const controlEvery = Math.round(MPC_CONTROL_DT / dt);
  const scoreFrom = test.scoreFrom ?? test.stepAt ?? test.distAt ?? 0;
  const scoreUntil = test.scoreUntil ?? Infinity;
  let h = test.sp0, iae = 0, peak = h, overflowAt = null;
  const valve = newValve(steadyValve(test.sp0));
  let drainHat = 1;             // nominal drain until observer says else
  let demand = valve.op, rate = 0, prevSp = null, bestPolicy = 0;
  const rows = [];
  const predValve = newValve(0);  // scratch, reused: no per-plan allocs

  // Roll one candidate policy 12 s ahead from the current measured
  // state. spNow is held flat; drainHat is held flat. Neither the
  // future schedule nor the true drain is visible in here.
  // Prunes as soon as the partial cost cannot beat `limit`.
  function policyCost(idx, spNow, trimHat, limit) {
    const kp = MPC_POLICIES[idx][0], kd = MPC_POLICIES[idx][1];
    predValve.lag[0] = valve.lag[0];
    predValve.lag[1] = valve.lag[1];
    predValve.lag[2] = valve.lag[2];
    predValve.op = valve.op;
    let ph = h, prate = rate;
    let cost = MPC_OBJECTIVE.movePenalty * Math.abs(
      clampOp(trimHat + kp * (spNow - h) - kd * rate) - demand);
    for (let j = 0; j < horizonSteps; j++) {
      const dem = clampOp(trimHat + kp * (spNow - ph) - kd * prate);
      const op = stepValve(predValve, dem, dt);
      const nh = stepTank(ph, op, drainHat, dt);
      prate = (nh - ph) / dt;
      ph = nh;
      const ae = Math.abs(spNow - ph);
      cost += (Math.max(0, ae - MPC_OBJECTIVE.softBand) +
        MPC_OBJECTIVE.centreWeight * ae) * dt;
      cost += MPC_OBJECTIVE.satWeight * Math.max(0,
        dem - MPC_OBJECTIVE.satBandHi,
        MPC_OBJECTIVE.satBandLo - dem) * dt;
      if (ph > MPC_OBJECTIVE.rimThreshold)  // stay off the rim
        cost += (ph - MPC_OBJECTIVE.rimThreshold) *
          MPC_OBJECTIVE.rimWeight * dt;
      if (cost > limit) return cost;
    }
    const aeT = Math.abs(spNow - ph);
    return cost + MPC_OBJECTIVE.terminalWeight *
      (Math.max(0, aeT - MPC_OBJECTIVE.softBand) +
       MPC_OBJECTIVE.terminalCentreWeight * aeT);
  }

  function plan(spNow) {
    const trimHat = steadyValve(spNow, drainHat);
    // Settled on SP: trim demand to the estimated steady valve.
    if (Math.abs(spNow - h) < 0.08 && Math.abs(rate) < 0.03)
      return clampOp(trimHat);
    // Previous winner first (warm start + pruning bound); a rival
    // must beat it by a small hysteresis so demand does not chatter
    // between near-equal policies.
    let best = bestPolicy;
    let bestCost = policyCost(bestPolicy, spNow, trimHat, Infinity);
    for (let idx = 0; idx < MPC_POLICIES.length; idx++) {
      if (idx === bestPolicy) continue;
      const c = policyCost(idx, spNow, trimHat,
        bestCost - MPC_OBJECTIVE.hysteresis);
      if (c < bestCost - MPC_OBJECTIVE.hysteresis) { bestCost = c; best = idx; }
    }
    bestPolicy = best;
    const [kp, kd] = MPC_POLICIES[best];
    return clampOp(trimHat + kp * (spNow - h) - kd * rate);
  }

  for (let i = 0; i <= Math.round(test.duration / dt); i++) {
    const t = i * dt;
    const sp = schedAt(test.spSchedule, t,
      (test.stepAt != null && t >= test.stepAt) ? test.sp1 : test.sp0);
    // True drain advances the world only; the controller below
    // never receives it.
    const drain = schedAt(test.distSchedule, t,
      (test.distAt != null && t >= test.distAt) ? test.dist : 1);
    if (i % controlEvery === 0 || sp !== prevSp) demand = plan(sp);
    prevSp = sp;
    const op = stepValve(valve, demand, dt);
    rows.push({ t, h, sp, op, demand, drainHat,
                bias: steadyValve(sp, drainHat), p: 0, i: 0,
                sat: demand <= 0 || demand >= 100 });
    if (overflowAt === null && h >= 100) overflowAt = t;
    if (t >= scoreFrom && t <= scoreUntil) iae += softIaeStep(sp - h, dt);
    const nh = stepTank(h, op, drain, dt);
    // Drain observer: from measured level change + known stem only.
    const dhdt = (nh - h) / dt;
    const denom = PLANT_BETA * Math.sqrt(Math.max(h, 0) / 100);
    if (denom > 0.2)
      drainHat += (clamp((PLANT_ALPHA * op / 100 - dhdt) / denom, 0.2, 2.5)
                   - drainHat) * 0.35;
    rate = dhdt;
    h = nh;
    if (h > peak) peak = h;
  }
  return { rows, iae, score: scoreFromIae(iae, overflowAt), peak, overflowAt };
}


// ---- Experiment scaffold: plant model, IMC starter, Ku ----
// FOPDT model of the lagged tank around 50%, from the +10% OP step
// test the Autotune view runs: Kp = dPV/dOP at the new steady
// state, tau = time to 63.2% of the rise, theta = effective dead
// time of the pure-S actuator lag (3 x 0.55 s). Measured on the
// exact shared plant; pinned by tests.
export const PLANT_MODEL = Object.freeze({
  kp: 7.75,    // %PV per %OP (measured +2% OP step, pump x3)
  tau: 27.8,   // s (measured 63.2% rise time, pump x3)
  theta: 1.65, // s (3 x 0.55 s actuator lags)
});

// IMC (SIMC form) starting values, unlocked after a manual run:
//   Kc   = tau / (Kp * (lambda + theta))
//   tauI = min(tau, 4 * (lambda + theta))
// lambda = desired closed-loop time constant (s); smaller is
// faster/more aggressive. Default lambda=5 s gives Kc ~0.54,
// tauI 26.6 s — a strong start students then fine-tune, not the
// searched optimum (autotune still beats it).
export function imcInitialTuning(lambda = 5) {
  if (!Number.isFinite(lambda) || lambda <= 0) return null;
  const { kp, tau, theta } = PLANT_MODEL;
  const kc = clamp(tau / (kp * (lambda + theta)), KC_MIN, KC_MAX);
  const tauI = clamp(Math.min(tau, 4 * (lambda + theta)),
    TAUI_MIN, TAUI_MAX);
  return { kc, tauI, lambda, kp, tau, theta };
}

// Ultimate gain Ku for P-only control on the lagged tank, found by
// scanning Kc on a long single step (50% -> 72% at 10 s, 240 s):
// Ku is the smallest Kc whose level oscillation is SUSTAINED
// (peak-to-peak >= 2% in the last 30 s), not merely ringing that
// decays. On the aligned plant Ku ~ 12 %OP/%error: below it
// P-only settles with offset, at/above it the actuator lag
// sustains a limit cycle (demand saturates, so amplitude stays
// bounded and the tank does not overflow — students can safely
// find it).
export function findUltimateGain() {
  const test = { sp0: 50, sp1: 72, stepAt: 10, duration: 240,
    spSchedule: [[0, 50], [10, 72]], distSchedule: [[0, 1]],
    scoreFrom: 10 };
  const amp = (rows, a, b) => {
    let lo = Infinity, hi = -Infinity;
    for (const r of rows) if (r.t >= a && r.t < b) {
      if (r.h < lo) lo = r.h;
      if (r.h > hi) hi = r.h;
    }
    return hi - lo;
  };
  for (let kc = 1; kc <= KC_MAX; kc += 0.5) {
    const rows = simulatePOnlyTest(test, kc).rows;
    const tailAmp = amp(rows, 210, 240);
    if (tailAmp >= 2)
      return { ku: kc, tailAmp, offset: 72 - rows[rows.length - 1].h };
  }
  return { ku: null, tailAmp: 0, offset: null };
}

// 3-Act Final Round Final Round on the identical lagged plant/tests:
// best student tuning vs Autotuned PI vs fair MPC, combined over
// both PI_TESTS. Same simulatePiTest/simulateMpcTest, same
// scoring — parity is by construction, pinned by tests.
export function threeWayShowdown(kc, tauI) {
  const student = evaluateTuning(kc, tauI);
  if (!student) return null;
  const autotune = evaluateTuning(AUTOTUNE.kc, AUTOTUNE.tauI);
  const mpcTests = PI_TESTS.map((t) => simulateMpcTest(t));
  return {
    student: { kc, tauI, combined: student.combined,
      scoreStep: student.scoreStep, scoreDist: student.scoreDist },
    autotune: { kc: AUTOTUNE.kc, tauI: AUTOTUNE.tauI,
      combined: autotune.combined, scoreStep: autotune.scoreStep,
      scoreDist: autotune.scoreDist },
    mpc: { combined: mpcTests[0].score + mpcTests[1].score,
      scoreStep: mpcTests[0].score, scoreDist: mpcTests[1].score },
  };
}

// Combined evaluation of one tuning on both tests.
export function evaluateTuning(kc, tauI) {
  if (!validTuning(kc, tauI)) return null;
  const [step, dist] = PI_TESTS.map((t) => simulatePiTest(t, kc, tauI));
  return { kc, tauI, scoreStep: step.score, scoreDist: dist.score,
           combined: step.score + dist.score, step, dist };
}

// Rank submissions by RE-SIMULATED combined score. Input rows are
// untrusted client reports: {uid, name, code, kc, tauI, submitted,
// bestScore?...}. Only submitted rows with in-range tuning rank;
// name/code must be supplied by the caller from the roster.
// Client-reported scores are carried for display comparison only.
export function rankSubmissions(rows) {
  const ranked = [], excluded = [];
  for (const r of rows || []) {
    if (!r || r.submitted !== true && r.submitted !== 1) {
      excluded.push({ uid: r?.uid ?? null, name: r?.name ?? null, why: "not submitted" }); continue;
    }
    const ev = (typeof r.kc === "number" && typeof r.tauI === "number")
      ? evaluateTuning(r.kc, r.tauI) : null;
    if (!ev) { excluded.push({ uid: r.uid, name: r.name ?? null, why: "tuning out of range" }); continue; }
    ranked.push({ uid: r.uid, name: r.name, code: r.code, kc: ev.kc,
      tauI: ev.tauI, scoreStep: ev.scoreStep, scoreDist: ev.scoreDist,
      combined: ev.combined,
      reportedCombined: Number.isFinite(+r.bestScore) ? +r.bestScore : null });
  }
  ranked.sort((a, b) => b.combined - a.combined ||
    b.scoreStep - a.scoreStep || String(a.uid).localeCompare(String(b.uid)));
  return { ranked, excluded };
}

// Results snapshot payload for a closed submission window, in the
// existing results/<roundId> shape (rules: activity/heat/endedAt
// required, student fields scalar, awards {uid,name,code,value}).
// heat 0 = experiment competition (not a heat; never partial).
// Scores written are the re-simulated ones.
export function buildPiSnapshot({ roundId, endedAt, rows }) {
  const { ranked, excluded } = rankSubmissions(rows);
  const students = {};
  ranked.forEach((r, i) => {
    // rank/score/status mirror the heat snapshot shape so generic
    // hub/awards consumers sort and label PI rows correctly;
    // rank = combined score (sort key, never displayed as score).
    students[r.uid] = { name: r.name, code: r.code, kc: r.kc, tauI: r.tauI,
      submitted: true, status: "SUBMITTED", rank: r.combined,
      score: r.combined, place: i + 1,
      scoreStep: r.scoreStep, scoreDist: r.scoreDist,
      bestScore: r.combined };
  });
  const payload = { activity: "pi-tuning", heat: 0, endedAt, students };
  if (excluded.length) {
    payload.excludedCount = Math.min(1000, excluded.length);
    payload.excluded = excluded.map((x) => `${x.uid}: ${x.why}`)
      .join("; ").slice(0, 2000);
  }
  if (ranked.length) {
    const w = ranked[0];
    payload.awards = { winner: { uid: w.uid, name: w.name, code: w.code,
      value: w.combined } };
  }
  return { roundId, payload, ranked, excluded };
}
