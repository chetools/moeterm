// MoeTerm activity registry — single source of truth read by the student
// hub (index.html), the teacher console Activities tab (roster.html),
// and board setup. Frozen design: TANK-SPEC.md §2, §4, §6.
import { HEATS, finalSp, peakSp, finalStepT, peakStepT }
  from "./tank-core.js";
import { PI_TESTS, AUTOTUNE, KC_MAX, TAUI_MIN, TAUI_MAX }
  from "./pi-tuning-core.js";

// A46 denser schedules: peak then down. `target` stays the CLOSING
// target (finalError/settle); peakTarget drives the label and Best
// Recovery. Explicit step instants travel with the registry so the
// console never parses them back out of the schedule string.
// R1 manual ideal, R2 set-and-run P-only lagged, R3 set-and-run
// PI lagged (60 s two-hold schedule), R4 manual lagged S-curve.
// label stays the pinned peak->close form; shortLabel is the
// console step name; mode/valve mirror tank-core HEATS.
const TANK_SHORT = {
  1: "R1 · Manual Ideal 45s",
  2: "R2 · Auto P-Only Lagged 60s",
  3: "R3 · Auto PI Lagged 60s",
  4: "R4 · Manual Lagged 45s",
};
const tankHeats = Object.values(HEATS).map((def) => ({
  heat: def.heat,
  mode: def.mode,
  valve: def.valve,
  shortLabel: TANK_SHORT[def.heat],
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
  // instant inside 3-6 s is randomized per round (config.stepDelay)
  // and is not announced. Later steps are at fixed, disclosed
  // instants. Strings mirror tank-core HEATS exactly (R1:
  // 30->55@~4->35@16->60@28->42@37, 45 s; R2/R3: 30->55@~4->
  // 42@34, 60 s, real lagged valve; R4: 40->68@~4->48@16->75@28
  // ->55@37, 45 s).
  schedule: def.heat === 4
    ? "start 40% → 68% sometime 3–6 s after the start → 48% at 16 s → 75% at 28 s → down to 55% at 37 s · real lagged valve — brake early"
    : def.heat === 2
      ? "start 30% → 55% sometime 3–6 s after the start → down to 42% at 34 s · 60 s · set K_c, then run — real lagged valve, P-only leaves a steady-state offset"
      : def.heat === 3
        ? "start 30% → 55% sometime 3–6 s after the start → down to 42% at 34 s · 60 s · set K_c + τ_I, then run — real lagged valve, integral action erases the offset"
        : "start 30% → 55% sometime 3–6 s after the start → 35% at 16 s → 60% at 28 s → down to 42% at 37 s",
}));

export const ACTIVITIES = [
  {
    id: "tank-level",
    unit: 100,
    title: "Tank Level Control",
    subtitle: "LIC-101 · R1 Manual Ideal 45s → R2 Auto P-Only Lagged 60s → R3 Auto PI Lagged 60s → R4 Manual Lagged 45s · Overflow ends that student's round",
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
    subtitle: "Hold 60% while the drain changes · R1 Measured Drain 45s → R2 Unmeasured Drain 45s · Overflow ends that student's round",
    page: "unit110.html",
    available: true,
    // SP fixed 60; target = closing SP. finalStepT = nominal last
    // disturbance (actual +-2 s jittered instant travels in
    // config); finalK drives the Smoothest holding gate. Score:
    // 1000 - 4.5*softIAE - 0.20*travel (45 s 3-plateau rounds,
    // 2026-12-30; must match unit110-core SCORE/TRAVEL_CHARGE —
    // unit110.test.mjs pins heats/events/charges to the core).
    // settleSlack stays 6 s of recovery-window slack after the
    // nominal final disturbance.
    scoreCharge: 4.5, travelCharge: 0.20, settleSlack: 6,
    heats: [
      { heat: 1, label: "Round 1 · Measured Drain 45s (amber HV-102)",
        shortLabel: "R1 · Measured Drain 45s",
        target: 60, peakTarget: 60, finalStepT: 28, peakStepT: 28,
        duration: 45, h0: 60, finalK: 0.72, measured: true,
        events: [[12, 1.30], [28, 0.72]],
        schedule: "hold 60% · drain surge ~12 s, then low drain ~28 s (amber HV-102 names it)" },
      { heat: 2, label: "Round 2 · Unmeasured Drain 45s — listen to the drips",
        shortLabel: "R2 · Unmeasured Drain 45s",
        target: 60, peakTarget: 60, finalStepT: 28, peakStepT: 28,
        duration: 45, h0: 60, finalK: 0.68, measured: false,
        events: [[12, 1.32], [28, 0.68]],
        schedule: "hold 60% · drain surge ~12 s, then low drain ~28 s (listen to the drips, watch them fall)" },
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
    subtitle: "Stage 1 Lagged P-Only → Stage 2 Manual PI → Stage 3 IMC Fine-Tune → Stage 4 Showdown · submit your best K_c + \u03c4_I, then the instructor unleashes the Final Boss: MPC",
    // Student page built (pi-tuning.html); heats[] empty: the two
    // EVALUATION tests live under experiment.tests, not timed heats.
    // UNLOCKED 2026-12-28 (v3.3.0, user go after finish+audit;
    // teacher live test per UNIT200-LIVE-TEST.md before class).
    page: "pi-tuning.html",
    available: true,
    heats: [],
    experiment: {
      // Derived from pi-tuning-core so labels/durations can
      // never drift from the simulated tests.
      tests: PI_TESTS.map((t, i) => ({
        id: t.id, label: `Test ${i + 1} · ${t.label}`,
        duration: t.duration })),
      phases: ["experiment", "submit", "reveal", "rematch"],
      // 4 instructor-armable stages (7-step interactive,
      // 2026-12-30): ids/labels mirror pi-tuning-core U200_STAGES
      // exactly. Console arms a stage by writing heat = stage
      // 1-4 + roundState (experiment/submit Stages 1-3, reveal
      // Stage 4) + finalBoss=false; MPC stays locked until the
      // instructor's explicit "Unleash Final Boss: MPC" button
      // in Stage 4 writes finalBoss=true.
      stages: ["p-only", "manual-pi", "imc-fine-tune", "showdown"],
      stageLabels: ["Stage 1 · Lagged P-Only (find Ku)",
        "Stage 2 · Lagged Manual PI",
        "Stage 3 · IMC Starter + Fine-Tune",
        "Stage 4 · Showdown"],
      finalBoss: "instructor-unleash-stage4",
      kcRange: [0, KC_MAX], tauIRange: [TAUI_MIN, TAUI_MAX],
      autotune: { kc: AUTOTUNE.kc, tauI: AUTOTUNE.tauI },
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
        bestScore: "Combined score", kc: "K_c", tauI: "\u03c4_I",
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
    // MT-003: heat duration = PLANT seconds (report clock t,
    // survived, schedules); wallDuration = real seconds the round
    // takes (110/2.5=44). Roster wall-clock timers/clocks use
    // wallDuration; report-coherence uses plant elapsed.
    page: "unit210.html",
    available: true,
    heats: [
      { heat: 1, label: "Round 1 · MANUAL — you are both controllers",
        target: 62, peakTarget: 68, tempTarget: 50, finalStepT: 92, peakStepT: 36,
        duration: 110, timeScale: 2.5, wallDuration: 44, h0: 50, mode: "MANUAL",
        schedule: "50%/50 °C → 61 °C → 68% → 55%/43 °C → rebound 62%/50 °C (steps jitter ±4 s)" },
      { heat: 2, label: "Round 2 · AUTO paired PI — the loops fight",
        target: 62, peakTarget: 70, tempTarget: 51, finalStepT: 92, peakStepT: 36,
        duration: 110, timeScale: 2.5, wallDuration: 44, h0: 50, mode: "AUTO PAIRED",
        schedule: "50%/50 °C → 62 °C → 70% → 55%/44 °C → rebound 62%/51 °C (steps jitter ±4 s)" },
      { heat: 3, label: "Round 3 · AUTO ratio-decoupled — same targets",
        target: 62, peakTarget: 70, tempTarget: 51, finalStepT: 92, peakStepT: 36,
        duration: 110, timeScale: 2.5, wallDuration: 44, h0: 50, mode: "AUTO RATIO",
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
        kcT: "TIC K_c", tauIT: "TIC τ_I", kcL: "LIC K_c", tauIL: "LIC τ_I",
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
    // MT-003: scored duration = 130 PLANT s, wallDuration =
    // 130/3 = 43.3 real s; step-test duration 360 = WALL timeout.
    // Three scored rounds on identical targets (spec §2: 130 plant s,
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
        duration: 130, timeScale: 3, wallDuration: 130 / 3, mode: "MANUAL", scored: true,
        startTop: 76, startBot: 104, purityTop: 74, purityBot: 106,
        topTarget: 75, botTarget: 105,
        schedule: "76/104 °C → purity 74/106 °C ~10 s → back 76/104 °C ~68 s → 75/105 °C ~98 s (steps jitter ±4 s; valves locked until the first step)" },
      { heat: 2, label: "Round 2 · AUTO paired PI — the loops fight",
        target: 75, peakTarget: 74, finalStepT: 98, peakStepT: 10,
        duration: 130, timeScale: 3, wallDuration: 130 / 3, mode: "AUTO PAIRED", scored: true,
        startTop: 76, startBot: 104, purityTop: 74, purityBot: 106,
        topTarget: 75, botTarget: 105,
        schedule: "identical targets to Round 1: TIC-301 reflux→top, TIC-302 steam→bottom, single-loop tuning — detune live" },
      { heat: 2.5, label: "Step test · measure the gain matrix (unscored)",
        target: 76, peakTarget: 76, finalStepT: 90, peakStepT: 0,
        duration: 360, timeScale: 1, wallDuration: 360, mode: "STEP TEST", scored: false,
        stage: "steptest",
        startTop: 76, startBot: 104, topTarget: 76, botTarget: 104,
        schedule: "two +20-point step tests (reflux, then steam) from 35/38% valves at 76/104 °C; record each settled end (unlock 75 plant-s = 25 real s, auto-record 90 plant-s = 30 real s); 6 min wall timeout, no score" },
      { heat: 3, label: "Round 3 · AUTO decoupled — your measured matrix",
        target: 75, peakTarget: 74, finalStepT: 98, peakStepT: 10,
        duration: 130, timeScale: 3, wallDuration: 130 / 3, mode: "AUTO DECOUPLED", scored: true,
        startTop: 76, startBot: 104, purityTop: 74, purityBot: 106,
        topTarget: 75, botTarget: 105,
        schedule: "identical targets/instants redrawn: decoupler from your own measured matrix (fallback labelled if you did not measure)" },
    ],
    // Step-test stage model (spec §3): fixed order reflux then
    // steam, +20-point demand step, other valve held at start,
    // Record from 75 PLANT s (25 wall s), auto-record 90 plant s
    // (30 wall s) per test, 6-minute WALL activity timeout
    // (duration/wallDuration 360); recordFromS/timeoutS are plant s; matrix order [reflux→top, steam→top,
    // reflux→bottom, steam→bottom].
    stepTest: {
      stage: "steptest", afterHeat: 2, beforeHeat: 3, scored: false,
      duration: 360, wallDuration: 360, budgetS: 240, stepPoints: 20,
      startValves: { reflux: 35, steam: 38 },
      startTop: 76, startBot: 104,
      tests: [
        { id: "reflux", label: "Test 1 · reflux FV-301 +20 (35% → 55%)",
          valve: "reflux", from: 35, to: 55, recordFromS: 75, timeoutS: 90, recordFromWallS: 25, timeoutWallS: 30 },
        { id: "steam", label: "Test 2 · steam FV-302 +20 (38% → 58%)",
          valve: "steam", from: 38, to: 58, recordFromS: 75, timeoutS: 90, recordFromWallS: 25, timeoutWallS: 30 },
      ],
      matrixOrder: ["refluxTop", "steamTop", "refluxBot", "steamBot"],
      entryTolerance: 0.01, magnitudeClamp: [0.05, 0.45],
      fallbackMatrix: [-0.22, 0.05, -0.05, 0.22],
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
        kc301: "TIC-301 K_c", ti301: "TIC-301 τ_I",
        kc302: "TIC-302 K_c", ti302: "TIC-302 τ_I",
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
