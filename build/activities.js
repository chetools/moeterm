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
  schedule: def.heat === 1
    ? "start 30% → 45% sometime 3–15 s after the start → 57% at 30 s → down to 49% at 54 s"
    : def.heat === 2
      ? "start 45% → 74% sometime 3–15 s after the start → 83% at 30 s → down to 75% at 50 s"
      : "start 62% → 88% sometime 3–15 s after the start → 93% at 30 s → down to 85% at 50 s",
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
    subtitle: "Hold 60% while the drain changes · Rounds 1–3 · Overflow ends that student's round",
    page: "unit110.html",
    available: true,
    // SP fixed 60; target = closing SP. finalStepT = nominal last
    // disturbance (actual jittered instant travels in config);
    // finalK drives the Smoothest holding gate. Score differs from
    // Unit 100: 1000 - 2*softIAE - 0.12*travel.
    scoreCharge: 2.0, travelCharge: 0.12, settleSlack: 6,
    heats: [
      { heat: 1, label: "Round 1 · drain measured (amber HV-102)",
        target: 60, peakTarget: 60, finalStepT: 74, peakStepT: 74,
        duration: 95, h0: 60, finalK: 1.10, measured: true,
        events: [[16, 1.25], [46, 0.95], [74, 1.10]],
        schedule: "hold 60% · drain changes ~16 s, ~46 s, ~74 s (amber HV-102 names it)" },
      { heat: 2, label: "Round 2 · drain measured — ignore it and overflow",
        target: 60, peakTarget: 60, finalStepT: 76, peakStepT: 76,
        duration: 95, h0: 60, finalK: 0.95, measured: true,
        events: [[16, 0.55], [48, 1.05], [76, 0.95]],
        schedule: "hold 60% · drain changes ~16 s, ~48 s, ~76 s (amber HV-102 names it)" },
      { heat: 3, label: "Round 3 · drain not shown — listen to the drips",
        target: 60, peakTarget: 60, finalStepT: 96, peakStepT: 96,
        duration: 115, h0: 60, finalK: 1.15, measured: false,
        events: [[14, 0.68], [42, 1.25], [70, 0.88], [96, 1.15]],
        schedule: "hold 60% · drain changes ~14 s, ~42 s, ~70 s, ~96 s (listen to the drips, watch them fall)" },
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
    subtitle: "Experiment, submit your best Kc + \u03c4I, beat autotune",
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
    // Wired locally 2026-12-28, LOCKED until separate deploy go
    // (UNIT210-LIVE-TEST.md). Spec: moeterm-unit210/UNIT210-SPEC.md.
    page: "unit210.html",
    available: false,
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
    // Placeholder for Unit 300 (not wired): id kept as the legacy
    // "cascade-reactor" because build/tests reference it; the
    // student-facing title/subtitle name the actual unit.
    id: "cascade-reactor",
    unit: 300,
    title: "Distillation Column — Interacting Loops",
    subtitle: "TIC-301 top · TIC-302 bottom · interacting loops",
    page: null,
    available: false,
    heats: [],
    board: null,
    awardMetrics: [],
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
