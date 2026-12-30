// MoeTerm Unit 200 — PI tuning experiment competition core.
// Pure, deterministic, no DOM/Firebase. Contract: ACTIVITY-INTERFACE §14.
// One submitted (Kc, tauI) is evaluated on BOTH tests; ranking and the
// reveal use these re-simulated scores, never client-reported scores.

export const KC_MIN = 0, KC_MAX = 30;          // %OP per %error (slider range)
export const TAUI_MIN = 3, TAUI_MAX = 180;   // reset time, s (slider range)
export const AUTOTUNE = Object.freeze({ kc: 8, tauI: 8 }); // IMC vicinity search, S plant
export const VALVE_SLEW = 10;  // %OP/s max valve slew (user decision 2026-12-27)
// Pure S distributed lag (user decision 2026-12-27, workshop-wide):
// 3 first-order lags in series, no true deadtime. On screen: "actuator lag".
export const ACTUATOR_LAGS = 3;
export const ACTUATOR_LAG_TAU = 0.55;  // s each

// Legal roundState transitions for the experiment competition.
// Existing heat states (armed/countdown/running) are NOT part of this
// table and keep their v2 transitions; pi-tuning never enters them.
export const PI_PHASES = ["experiment", "submit", "reveal", "rematch"];
export const PI_TRANSITIONS = Object.freeze({
  locked:     ["experiment"],
  ended:      ["experiment", "locked"],
  experiment: ["submit", "locked"],   // close window / abort
  submit:     ["reveal", "experiment", "locked"], // close / reopen (teacher mistake) / abort
  reveal:     ["rematch", "locked", "ended"],
  rematch:    ["ended", "locked"],
});
export const piTransitionLegal = (from, to) =>
  Array.isArray(PI_TRANSITIONS[from]) && PI_TRANSITIONS[from].includes(to);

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
    label: "Setpoint step 50% → 86% at 10 s, then down to 74% at 52 s",
    sp0: 50, sp1: 86, stepAt: 10, distAt: null, dist: 1, duration: 90,
    spSchedule: Object.freeze([[0, 50], [10, 86], [52, 74]]),
    distSchedule: Object.freeze([[0, 1]]) }),
  Object.freeze({ id: "dist",
    label: "Drain disturbance at SP 60%: drain ×0.62 at 14 s, " +
      "back to normal at 48 s, ×1.25 at 68 s",
    sp0: 60, sp1: 60, stepAt: null, distAt: 14, dist: 0.62, duration: 90,
    spSchedule: Object.freeze([[0, 60]]),
    distSchedule: Object.freeze([[0, 1], [14, 0.62], [48, 1], [68, 1.25]]) }),
]);
// Rematch (unseen, teacher-armed): same two-move shape as the
// practised tests — SP up then down, drain moves after — so the
// rematch is not easier than what students practised on. The
// autotune benchmark on it is recomputed, never hard-coded stale.
export const PI_REMATCH = Object.freeze({ id: "rematch",
  label: "Rematch: SP 55% → 82% at 10 s, down to 70% at 52 s; " +
    "drain ×0.8 at 30 s, back to normal at 62 s, ×1.15 at 76 s",
  sp0: 55, sp1: 82, stepAt: 10, distAt: 30, dist: 0.8, duration: 90,
  spSchedule: Object.freeze([[0, 55], [10, 82], [52, 70]]),
  distSchedule: Object.freeze([[0, 1], [30, 0.8], [62, 1], [76, 1.15]]) });

export function validTuning(kc, tauI) {
  return Number.isFinite(kc) && Number.isFinite(tauI) &&
    kc >= KC_MIN && kc <= KC_MAX && tauI >= TAUI_MIN && tauI <= TAUI_MAX;
}

// Deterministic PI simulation of one test. Plant (tank-core):
// dh/dt = 5.0*(u/100) - 2.93*drain*sqrt(max(h,0)/100), h,u in %.
// Controller: OP = bias + Kc*(e + (1/tauI)*integral e dt), e = SP-PV,
// bias = u_ss(sp0) = 58.6*sqrt(sp0/100). Anti-windup: conditional
// integration — integral frozen while OP saturated and error drives
// it deeper. Fixed dt=0.1 substeps; identical inputs -> identical rows.
export function simulatePiTest(test, kc, tauI) {
  if (!validTuning(kc, tauI)) return null;
  const dt = 0.1;
  let h = test.sp0, integral = 0, iae = 0, peak = h, overflowAt = null;
  const bias = 58.6 * Math.sqrt(test.sp0 / 100);
  let op = bias;  // actual stem position
  const lag = [bias, bias, bias];  // S-lag states, steady at bias
  const rows = [];
  const schedAt = (sched, t, fallback) => {
    let v = fallback;
    if (Array.isArray(sched)) for (const [ts, val] of sched)
      if (t >= ts) v = val;
    return v;
  };
  const eventAt = test.stepAt ?? test.distAt ?? 0;
  for (let i = 0; i <= Math.round(test.duration / dt); i++) {
    const t = i * dt;
    const sp = schedAt(test.spSchedule, t,
      (test.stepAt != null && t >= test.stepAt) ? test.sp1 : test.sp0);
    const drain = schedAt(test.distSchedule, t,
      (test.distAt != null && t >= test.distAt) ? test.dist : 1);
    const e = sp - h;
    const opRaw = bias + kc * e + (kc / tauI) * integral;
    const opDemand = Math.max(0, Math.min(100, opRaw));
    let lagIn = opDemand;
    for (let k = 0; k < ACTUATOR_LAGS; k++) {
      lag[k] += (lagIn - lag[k]) * (dt / ACTUATOR_LAG_TAU);
      lagIn = lag[k];
    }
    const rateSaturated = Math.abs(lagIn - op) > VALVE_SLEW * dt;
    op += Math.max(-VALVE_SLEW * dt, Math.min(VALVE_SLEW * dt, lagIn - op));
    rows.push({ t, h, sp, op, demand: opDemand });
    if (overflowAt === null && h >= 100) overflowAt = t;
    if (t >= eventAt) iae += Math.max(0, Math.abs(e) - 2) * dt;
    // Anti-windup: freeze while position- or rate-saturated and the
    // error drives the demand deeper past the actual stem.
    if (!(((opRaw !== opDemand) || rateSaturated) &&
          ((opDemand > op && e > 0) || (opDemand < op && e < 0))))
      integral += e * dt;
    h += (5.0 * op / 100 - 2.93 * drain * Math.sqrt(Math.max(h, 0) / 100)) * dt;
    h = Math.max(0, h);
    if (h > peak) peak = h;
  }
  const score = overflowAt !== null ? 0 : Math.max(0, 1000 - iae);
  return { rows, iae, score, peak, overflowAt };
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
