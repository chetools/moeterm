// MoeTerm activity registry — single source of truth read by the student
// hub (index.html), the teacher console Activities tab (roster.html),
// and board setup. Frozen design: TANK-SPEC.md §2, §4, §6.
import { HEATS, finalSp, peakSp, finalStepT, peakStepT }
  from "./tank-core.js";

// A46 denser schedules: peak then down. `target` stays the CLOSING
// target (finalError/settle); peakTarget drives the label and Best
// Recovery. Explicit step instants travel with the registry so the
// console never parses them back out of the schedule string.
const tankHeats = Object.values(HEATS).map((def) => ({
  heat: def.heat,
  label: `Round ${def.heat} · to ${peakSp(def.heat)}%, ` +
    `then down to ${finalSp(def.heat)}%`,
  target: finalSp(def.heat),
  peakTarget: peakSp(def.heat),
  finalStepT: finalStepT(def.heat),
  peakStepT: peakStepT(def.heat),
  duration: def.duration,
  h0: def.h0,
  // Human-readable SP schedule for standby/console disclosure.
  // Targets and the step WINDOW are disclosed; the exact first-step
  // instant inside 3-15 s is randomized per heat (config.stepDelay,
  // Amendments A2/A3) and is not announced. Later steps are at
  // fixed, disclosed instants.
  // Bold-step schedules (2026-12-30 overhaul): all rounds 75 s,
  // steps at 5 (randomized 3-15 live)/24/43/60 s; strings mirror
  // tank-core HEATS exactly.
  schedule: def.heat === 1
    ? "start 30% → 55% sometime 3–15 s after the start → 35% at 24 s → 60% at 43 s → down to 42% at 60 s"
    : def.heat === 2
      ? "start 40% → 68% sometime 3–15 s after the start → 48% at 24 s → 75% at 43 s → down to 55% at 60 s"
      : "start 50% → 78% sometime 3–15 s after the start → 58% at 24 s → 85% at 43 s → down to 65% at 60 s",
}));

export const ACTIVITIES = [
  {
    id: "tank-level",
    unit: 100,
    title: "Tank Level Control",
    subtitle: "Manual control of LIC-101 · Rounds 1–3 · Overflow ends that student's round",
    page: "tank.html",
    available: true,
    heats: tankHeats,
    // Written to room config by the console on Arm (contract §7:
    // labels/units/precisions are flat string maps; precisions as
    // one-character strings, never numbers).
    board: {
      sortBy: "rank",
      sortDir: "desc",
      plot: "dual",
      sparkKey: "pv",
      sparkKey2: "sp",
      fields: ["status", "level", "sp", "softIae"], // A6: scored error area
      labels: {
        rank: "Rank", status: "Status", level: "Level", sp: "SP",
        // "Error area" is the scored (soft, beyond ±2%) integral the
        // student screen shades; iae is the raw integral (spec §5).
        softIae: "Error area", iae: "Raw error area",
        score: "Score", valve: "Valve (actual)", valveCmd: "Valve (commanded)", recoveryPeak: "Recovery peak",
        overshoot: "Overshoot", settleTime: "Settle time",
        valveTravel: "Valve travel", peakLevel: "Peak level",
        finalError: "Final error (PV-SP)", survived: "Survived",
      },
      units: { level: "%", sp: "%", iae: "%·s", softIae: "%·s", valve: "%", valveCmd: "%",
        overshoot: "%", settleTime: "s", recoveryPeak: "%", finalError: "%",
        valveTravel: "%", peakLevel: "%", survived: "s" },
      // Comparison metrics are reported/displayed at 2 dp (round 9),
      // so close scores/awards are not decided by coarser rounding.
      precisions: { rank: "0", level: "2", sp: "0", iae: "2", softIae: "2",
        score: "2", valve: "1", valveCmd: "1", settleTime: "2", overshoot: "2",
        valveTravel: "2", peakLevel: "2", recoveryPeak: "2",
        finalError: "2", survived: "2" },
    },
    awardMetrics: ["settleTime", "overshoot", "valveTravel", "peakLevel", "recoveryPeak", "finalError"],
  },
  {
    id: "disturbance-rejection",
    unit: 110,
    title: "Disturbance Rejection",
    subtitle: "Hold 60% while the drain changes · Rounds 1–2 · Overflow ends that student's round",
    page: "unit110.html",
    available: true,
    // SP fixed 60; target = closing SP. finalStepT = nominal last
    // disturbance (actual jittered instant travels in config);
    // finalK drives the Smoothest holding gate. Score differs from
    // Unit 100: 1000 - 3.5*softIAE - 0.20*travel (charges scaled
    // up when the rounds were trimmed 95/95/115 s -> 55/60 s,
    // 2026-12-29; must match unit110-core SCORE/TRAVEL_CHARGE).
    // settleSlack stays 6: it covers the +-6 s event jitter vs
    // nominal finalStepT, which did not change.
    scoreCharge: 3.5, travelCharge: 0.20, settleSlack: 6,
    heats: [
      { heat: 1, label: "Round 1 · drain measured (amber HV-102)",
        target: 60, peakTarget: 60, finalStepT: 42, peakStepT: 42,
        duration: 55, h0: 60, finalK: 1.15, measured: true,
        events: [[8, 1.30], [26, 0.72], [42, 1.15]],
        schedule: "hold 60% · drain changes ~8 s, ~26 s, ~42 s (amber HV-102 names it)" },
      { heat: 2, label: "Round 2 · drain not shown — listen to the drips",
        target: 60, peakTarget: 60, finalStepT: 43, peakStepT: 43,
        duration: 60, h0: 60, finalK: 0.85, measured: false,
        events: [[8, 0.65], [25, 1.28], [43, 0.85]],
        schedule: "hold 60% · drain changes ~8 s, ~25 s, ~43 s (listen to the drips, watch them fall)" },
    ],
    board: {
      sortBy: "rank", sortDir: "desc", plot: "dual",
      sparkKey: "pv", sparkKey2: "sp",
      fields: ["status", "level", "sp", "softIae"],
      labels: {
        rank: "Rank", status: "Status", level: "Level", sp: "SP",
        softIae: "Error area", iae: "Raw error area",
        score: "Score", valve: "Valve (actual)", valveCmd: "Valve (commanded)",
        overshoot: "Overshoot", settleTime: "Recovery time",
        valveTravel: "Valve travel", peakLevel: "Peak level",
        finalError: "Final error (PV-SP)", survived: "Survived",
      },
      units: { level: "%", sp: "%", iae: "%·s", softIae: "%·s", valve: "%", valveCmd: "%",
        overshoot: "%", settleTime: "s", finalError: "%",
        valveTravel: "%", peakLevel: "%", survived: "s" },
      precisions: { rank: "0", level: "2", sp: "0", iae: "2", softIae: "2",
        score: "2", valve: "1", valveCmd: "1", settleTime: "2", overshoot: "2",
        valveTravel: "2", peakLevel: "2", finalError: "2", survived: "2" },
    },
    awardMetrics: ["settleTime", "overshoot", "valveTravel", "peakLevel", "finalError"],
  },
  {
    id: "pi-tuning",
    unit: 200,
    title: "PI Controller Tuning",
    subtitle: "Stage 1 P-only (find Ku) → Manual PI → IMC starter · submit your best Kc + \u03c4I, beat autotune, then unleash the Final Boss: MPC",
    // Student page built (pi-tuning.html); heats[] empty: the two
    // EVALUATION tests live under experiment.tests, not timed heats.
    // UNLOCKED 2026-12-28 (v3.3.0, user go after finish+audit;
    // teacher live test per UNIT200-LIVE-TEST.md before class).
    page: "pi-tuning.html",
    available: true,
    heats: [],
    experiment: {
      tests: [
        { id: "step", label: "Test 1 · setpoint step 50% → 86% at 10 s, then down to 74% at 52 s", duration: 90 },
        { id: "dist", label: "Test 2 · drain disturbance at SP 60%: drain ×0.62 at 14 s, back to normal at 48 s, ×1.25 at 68 s", duration: 90 },
      ],
      phases: ["experiment", "submit", "reveal", "rematch"],
      // 3-act experiment flow (2026-12-30 overhaul): Stage 1
      // lagged P-only to find Ku, Stage 2 Manual PI, Stage 3 IMC
      // starter values; MPC stays locked until the explicit
      // "Unleash Final Boss: MPC" step in Reveal (Rematch MPC
      // benchmark gated the same way).
      stages: ["p-only", "manual-pi", "imc-starter"],
      finalBoss: "mpc-unleash-in-reveal",
      kcRange: [0, 30], tauIRange: [3, 180],
      autotune: { kc: 8, tauI: 8 },
      combinedScoreMax: 2000,
    },
    board: {
      sortBy: "submitted",
      sortDir: "desc",
      plot: "dual",
      sparkKey: "pv",
      sparkKey2: "sp",
      fields: ["status", "submitted"], // tuning/scores hidden until reveal (audit B2)
      labels: {
        bestScore: "Combined score", kc: "Kc", tauI: "\u03c4I",
        submitted: "Submitted", scoreStep: "Step test",
        scoreDist: "Disturbance test", status: "Status",
      },
      units: { kc: "%OP/%", tauI: "s" },
      precisions: { bestScore: "0", kc: "2", tauI: "0",
        scoreStep: "0", scoreDist: "0" },
    },
    awardMetrics: ["bestScore"],
  },
  {
    id: "blending",
    unit: 210,
    title: "Blending Tank — Interacting Loops",
    subtitle: "Level + temperature together · Manual, then paired vs ratio AUTO · Trip 35/70 °C",
    // Wired locally 2026-12-28; UNLOCKED v3.4.0 (Unit 210 + 300
    // deploy, muse_moeterm_u300_deploy_20261229_r1).
    // Spec: moeterm-unit210/UNIT210-SPEC.md.
    page: "unit210.html",
    available: true,
    heats: [
      { heat: 1, label: "Round 1 · MANUAL — you are both controllers",
        target: 62, peakTarget: 68, tempTarget: 50, finalStepT: 92, peakStepT: 36,
        duration: 110, h0: 50, mode: "MANUAL",
        schedule: "50%/50 °C → 61 °C → 68% → 55%/43 °C → rebound 62%/50 °C (steps jitter ±4 s)" },
      { heat: 2, label: "Round 2 · AUTO paired PI — the loops fight",
        target: 62, peakTarget: 70, tempTarget: 51, finalStepT: 92, peakStepT: 36,
        duration: 110, h0: 50, mode: "AUTO PAIRED",
        schedule: "50%/50 °C → 62 °C → 70% → 55%/44 °C → rebound 62%/51 °C (steps jitter ±4 s)" },
      { heat: 3, label: "Round 3 · AUTO ratio-decoupled — same targets",
        target: 62, peakTarget: 70, tempTarget: 51, finalStepT: 92, peakStepT: 36,
        duration: 110, h0: 50, mode: "AUTO RATIO",
        schedule: "identical targets/instants to Round 2: total feed sets level, hot fraction sets temperature" },
    ],
    board: {
      sortBy: "rank", sortDir: "desc", plot: "dual",
      sparkKey: "pv", sparkKey2: "temp",
      fields: ["status", "cause", "level", "temp", "survived", "score"],
      labels: {
        rank: "Rank", status: "Status", level: "Level", sp: "Level SP",
        temp: "Temp", tempSp: "Temp SP", score: "Score",
        scoreL: "Level score", scoreT: "Temp score",
        softIaeL: "Level error area", softIaeT: "Temp error area",
        rawIaeL: "Level raw error", rawIaeT: "Temp raw error",
        travel: "Valve travel", valveTravel: "Valve travel",
        valveHot: "Hot valve", valveCold: "Cold valve",
        cause: "Cause", survived: "Survived",
        settleTime: "Settle time", overshoot: "Overshoot",
        bothLoops: "Both Loops", peakLevel: "Peak level",
        peakTemp: "Peak temp", lowTemp: "Low temp",
        kcT: "TIC Kc", tauIT: "TIC τI", kcL: "LIC Kc", tauIL: "LIC τI",
      },
      units: { level: "%", sp: "%", temp: "°C", tempSp: "°C",
        softIaeL: "%·s", softIaeT: "°C·s", rawIaeL: "%·s", rawIaeT: "°C·s",
        travel: "%", valveTravel: "%", valveHot: "%", valveCold: "%",
        survived: "s", settleTime: "s", peakLevel: "%",
        peakTemp: "°C", lowTemp: "°C", tauIT: "s", tauIL: "s" },
      precisions: { rank: "0", level: "1", sp: "0", temp: "1", tempSp: "0",
        score: "0", scoreL: "0", scoreT: "0", softIaeL: "0", softIaeT: "0",
        rawIaeL: "0", rawIaeT: "0", travel: "0", valveTravel: "0",
        valveHot: "0", valveCold: "0", survived: "1", settleTime: "1",
        overshoot: "2", bothLoops: "0", peakLevel: "1",
        peakTemp: "1", lowTemp: "1", kcT: "2", tauIT: "0", kcL: "2", tauIL: "0" },
    },
    awardMetrics: ["bothLoops", "settleTime", "overshoot", "valveTravel", "peakLevel"],
  },
  {
    // Unit 300 distillation, UNLOCKED v3.4.0
    // (muse_moeterm_u300_deploy_20261229_r1). Spec:
    // moeterm-unit300/UNIT300-SPEC.md. Board/report field names are
    // the spec §7 frozen field dictionary (pvTop/pvBot, spTop/spBot,
    // loadPct, demR/demS, stemR/stemS, tripCause, survivedS,
    // softIaeTop/softIaeBot, subTop/subBot/total, travelPct,
    // settleS, kc301/ti301/kc302/ti302) — the unit300 reporter and
    // roster snapshot/awards must emit/consume exactly these names.
    // Derived award fields (not in the §7 dictionary, defined here):
    // bothEnds = min(subTop, subBot); bestRecovery = peak amber
    // excursion ratio capped at 1.0 (§6); matrixError = relative
    // Frobenius error of the entered gain matrix (§6 Closest Matrix).
    id: "distillation",
    unit: 300,
    title: "Distillation Column — Interacting Loops",
    subtitle: "TIC-301 top · TIC-302 bottom · interacting loops",
    page: "unit300.html",
    available: true,
    // Three scored rounds on identical targets (spec §2: 130 s,
    // purity step 76/104 -> 74/106 °C at nominal 10 s, reverse at
    // 68 s, extra move 75/105 °C at 98 s; instants jitter ±4 s)
    // plus the unscored step-test stage between Rounds 2 and 3
    // (spec §3), modelled as heat 2.5 so arm/start ordering is the
    // array order and config.heat stays numeric; scored:false and
    // stage:"steptest" mark it (spec heatId "steptest"). Generic
    // target/peakTarget/finalStepT/peakStepT mirror the TOP end for
    // roster code written against the single-PV units; top*/bot*
    // fields are authoritative. No h0: there is no level PV.
    heats: [
      { heat: 1, label: "Round 1 · MANUAL — you are both controllers",
        target: 75, peakTarget: 74, finalStepT: 98, peakStepT: 10,
        duration: 130, mode: "MANUAL", scored: true,
        startTop: 76, startBot: 104, purityTop: 74, purityBot: 106,
        topTarget: 75, botTarget: 105,
        schedule: "76/104 °C → purity 74/106 °C ~10 s → back 76/104 °C ~68 s → 75/105 °C ~98 s (steps jitter ±4 s; valves locked until the first step)" },
      { heat: 2, label: "Round 2 · AUTO paired PI — the loops fight",
        target: 75, peakTarget: 74, finalStepT: 98, peakStepT: 10,
        duration: 130, mode: "AUTO PAIRED", scored: true,
        startTop: 76, startBot: 104, purityTop: 74, purityBot: 106,
        topTarget: 75, botTarget: 105,
        schedule: "identical targets to Round 1: TIC-301 reflux→top, TIC-302 steam→bottom, single-loop tuning — detune live" },
      { heat: 2.5, label: "Step test · measure the gain matrix (unscored)",
        target: 76, peakTarget: 76, finalStepT: 90, peakStepT: 0,
        duration: 360, mode: "STEP TEST", scored: false,
        stage: "steptest",
        startTop: 76, startBot: 104, topTarget: 76, botTarget: 104,
        schedule: "two +20-point step tests (reflux, then steam) from 35/38% valves at 76/104 °C; record each settled end; ~4 min, 6 min timeout, no score" },
      { heat: 3, label: "Round 3 · AUTO decoupled — your measured matrix",
        target: 75, peakTarget: 74, finalStepT: 98, peakStepT: 10,
        duration: 130, mode: "AUTO DECOUPLED", scored: true,
        startTop: 76, startBot: 104, purityTop: 74, purityBot: 106,
        topTarget: 75, botTarget: 105,
        schedule: "identical targets/instants redrawn: decoupler from your own measured matrix (fallback labelled if you did not measure)" },
    ],
    // Step-test stage model (spec §3): fixed order reflux then
    // steam, +20-point demand step, other valve held at start,
    // Record from 45 s, hard timeout 90 s per test, 6-minute
    // activity timeout; matrix order [reflux→top, steam→top,
    // reflux→bottom, steam→bottom].
    stepTest: {
      stage: "steptest", afterHeat: 2, beforeHeat: 3, scored: false,
      duration: 360, budgetS: 240, stepPoints: 20,
      startValves: { reflux: 35, steam: 38 },
      startTop: 76, startBot: 104,
      tests: [
        { id: "reflux", label: "Test 1 · reflux FV-301 +20 (35% → 55%)",
          valve: "reflux", from: 35, to: 55, recordFromS: 45, timeoutS: 90 },
        { id: "steam", label: "Test 2 · steam FV-302 +20 (38% → 58%)",
          valve: "steam", from: 38, to: 58, recordFromS: 45, timeoutS: 90 },
      ],
      matrixOrder: ["refluxTop", "steamTop", "refluxBot", "steamBot"],
      entryTolerance: 0.03, magnitudeClamp: [0.05, 0.45],
      fallbackMatrix: [-0.15, 0.05, -0.05, 0.15],
    },
    board: {
      sortBy: "rank", sortDir: "desc", plot: "dual",
      sparkKey: "pvTop", sparkKey2: "pvBot",
      sparkMin: 65, sparkMax: 115,
      fields: ["status", "tripCause", "pvTop", "pvBot", "loadPct",
        "survivedS", "total"],
      labels: {
        rank: "Rank", status: "Status", tripCause: "Trip cause",
        pvTop: "Top temp", pvBot: "Bottom temp",
        spTop: "Top SP", spBot: "Bottom SP",
        loadPct: "Column load", total: "Score",
        subTop: "Top score", subBot: "Bottom score",
        softIaeTop: "Top error area", softIaeBot: "Bottom error area",
        rawIaeSum: "Raw error area (both ends)",
        travelPct: "Valve travel", settleS: "Settle time",
        survivedS: "Survived",
        demR: "Reflux demand", demS: "Steam demand",
        stemR: "Reflux valve (actual)", stemS: "Steam valve (actual)",
        peakTop: "Peak top", peakBot: "Peak bottom", minBot: "Low bottom",
        peakLoadPct: "Peak load", minLoadPct: "Low load",
        bothEnds: "Both Ends", bestRecovery: "Best Recovery",
        matrixError: "Closest Matrix (error)",
        kc301: "TIC-301 Kc", ti301: "TIC-301 τI",
        kc302: "TIC-302 Kc", ti302: "TIC-302 τI",
      },
      units: { pvTop: "°C", pvBot: "°C", spTop: "°C", spBot: "°C",
        loadPct: "% flood", softIaeTop: "°C·s", softIaeBot: "°C·s",
        rawIaeSum: "°C·s", travelPct: "%", settleS: "s", survivedS: "s",
        demR: "%", demS: "%", stemR: "%", stemS: "%",
        peakTop: "°C", peakBot: "°C", minBot: "°C",
        peakLoadPct: "% flood", minLoadPct: "% flood",
        ti301: "s", ti302: "s" },
      precisions: { rank: "0", pvTop: "1", pvBot: "1", spTop: "0",
        spBot: "0", loadPct: "0", total: "0", subTop: "0", subBot: "0",
        softIaeTop: "0", softIaeBot: "0", rawIaeSum: "0",
        travelPct: "0", settleS: "1", survivedS: "1",
        demR: "0", demS: "0", stemR: "0", stemS: "0",
        peakTop: "1", peakBot: "1", minBot: "1",
        peakLoadPct: "0", minLoadPct: "0",
        bothEnds: "0", bestRecovery: "2", matrixError: "3",
        kc301: "2", ti301: "0", kc302: "2", ti302: "0" },
    },
    // Spec §6 awards as metric fields: Both Ends (bothEnds),
    // Smoothest Valves (travelPct, Round 1), Fastest Settle
    // (settleS), Best Recovery (bestRecovery), Closest Matrix
    // (matrixError, step test), Best Decoupler (total, Round 3
    // measured-matrix finishers).
    awardMetrics: ["bothEnds", "travelPct", "settleS", "bestRecovery",
      "matrixError", "total"],
  },
];

export const activityById = (id) =>
  ACTIVITIES.find((a) => a.id === id) || null;

export const activityByUnit = (unit) =>
  ACTIVITIES.find((a) => a.unit === unit) || null;

// Deep copy so callers can merge into a config write without mutating
// the registry. Null for placeholders / unknown ids.
export function boardConfigFor(id) {
  const activity = activityById(id);
  return activity?.board ? structuredClone(activity.board) : null;
}
