# HANDOFF — MoeTerm Unit 300 distillation: visual review + gain decision

> **Schedule-density amendment 2026-12-28 (Phase 2C local):** reverse
> 80→68 s + extra 75/105 °C move at 98 s, 130 s kept. Timing/score
> numbers below are pre-amendment history; current values are in
> `UNIT300-SPEC.md` §2/§6/§8/§9 and `build/simulate-results.txt`.

Written 2026-12-27 evening at the user's request ("give me a hand off
of this because this is getting ridiculous" — repeated visual-defect
iterations in the review chat). This file is the complete state.
Read it plus the files below; do not re-derive from chat history.

## Read first

- `~/workspace/custom-skills/local-moeterm-game-development/SKILL.md`
  — especially the valve-area clearance rule (numeric minima, §6/§8).
  The user has flagged cramped valves / dashed lines over boxes /
  text padding repeatedly (Units 100, 210, 300). Audit enlarged
  schematic crops against those minima BEFORE presenting anything;
  full-frame "looks fine" does not clear it. Widen the schematic
  column and let the trend yield; never squeeze the valve area.
- `~/workspace/moeterm-unit300/visual-v1/DESIGN-NOTES.md` — full
  design record, plant model, open questions, dated visual-fix log.
- `~/MEMORY.md` Unit 300 bullet / `~/memory/topics/moeterm.md`.

## Files

- Mock: `~/workspace/moeterm-unit300/visual-v1/unit300-visual-v1.html`
  (single file, mock bar outside the student screen switches states:
  standby / Heat 1 manual / Heat 2 paired PI / Heat 3 decoupled /
  flooding trip; AUTO heats tick live, bumpless K_c/τ_I tuning,
  OP = bias + P + I split bars, OP % at the valves).
- Renders: `~/workspace/moeterm-unit300/audit-1366/` — all five
  states at 1366×768 + schematic/trend/control crops + phone and
  landscape. Re-render with:
  `cd ~/workspace/moeterm-unit300/audit-1366 && PYTHONPATH=~/workspace/.pylibs PLAYWRIGHT_BROWSERS_PATH=~/workspace/.playwright-browsers python3 shoot300.py`
  Last render: all states no scroll at 1366×768, zero console errors.
- Do NOT touch other units' files. Unit 210 runs in its own chat.
  No wiring / hub / console / Firebase / deploy / push for Unit 300.

## Where the visual stands (all user corrections applied)

Sequence context: Unit 210 blending first, Unit 300 distillation is
the boss-level cross-interacting game (reflux FV-301 + steam FV-302
→ top TIC-301 + bottom TIC-302, pairing reflux→top, steam→bottom,
RGA λ = 2.59). Jacketed reactor dropped, do not revive.

Schematic as of last render:
- Condenser E-301 centred on the column axis directly above C-301;
  reflux drum V-301 up beside it; reflux enters at the very top
  head; reboiler E-302 centred directly below; vapour enters at the
  very bottom. (User repeated this correction twice — reflux must
  not return low, vapour must not enter high.)
- Schematic column widened to 456 px for clearance. Measured:
  reflux valve straight runs 68/60 units, steam 150/44, feed 52/44;
  actuator domes clear of vessels/labels; dashed signals in gutters
  (TIC-301 route passes under the condenser, not over its box).
- One valve = one colour: FV-301 all blue, FV-302 all red,
  HV-303 black with handwheel; stems lengthened, dome-to-bowtie
  gap 13 units.
- Condenser ports centred on their faces: CW IN left mid-height,
  CW OUT top centre, condensate right mid-height to drum top,
  vapour bottom centre.
- Reflux drum enlarged (100×38); drum text padded clear of outline
  and liquid line. Text-padding minimum ≥6 units inside vessels/
  bubbles/chips is in the skill rule.
- Bottoms drawn as liquid product out of the reboiler side (user:
  not from the vapour; supersedes the earlier sump-tee drawing).
  Steam condensate drips straight down from the reboiler bottom.
- Column-load strip + mode pill below the schematic shrunk for
  vertical room. Load gauge = % of flood, no formula shown.
- Independent chemical-engineer P&ID review applied earlier
  (thermosiphon reboiler, TT taps at top/bottom stages, feed
  HV-303 fixed, T-profile labelled, pressure/levels controlled
  elsewhere note). Relief/vents/pumps deliberately omitted.

Visual approval: GIVEN by user 2026-12-27 evening for BOTH
mock v1 and the step-test screen mock, after the schematic
overlap fix. Implement the approved look faithfully.

## Parked decisions (user has NOT decided; do not assume)

1. **Gain / schedule — DECIDED 2026-12-27 evening: option (a)**,
   halved move 74/106 °C, gains kept as mocked (no mock change
   needed); doubled gains at 72/108 rejected by the user.
   Background: gain matrix °C/valve %:
   reflux→top −0.20, steam→top +0.18, reflux→bottom −0.15,
   steam→bottom +0.22; RGA 2.59. Originally proposed purity move
   top 76→72 / bottom 104→108 °C needs Δreflux +94 / Δsteam +82
   points (129%/120% from 35%/38% start — unreachable).
   - (a) Mock as-is: halve the move to 74/106 °C, keep gains.
     Reflux 35→82%, steam 38→79%, load ~92% of flood. Paired
     score 707 vs decoupled 911 at t=112 s, identical targets.
   - (b) Double all gains (−0.40/+0.36/−0.30/+0.44), keep 72/108.
     RGA, valve moves, load identical; paired K_c halves;
     temperature error areas roughly double at the mock score
     constant (paired ~410, decoupled ~820); 112 °C trip only
     4 °C above bottom target instead of 6 °C.
   - (c) Intermediate scaling: ugly matrix entries, no benefit.
   - Muse recommendation on record: (a). User parked it pending
     visual approval.
2. **Failure bounds — APPROVED 2026-12-27 evening** as spec
   basis (revisit if difficulty simulation shows honest-play
   trips): top >82 °C; bottom <98 / >112 °C; flooding load
   >100% for 5 s (load = (reflux+steam)/175, target sum 161 vs
   flood sum 175, amber from 90%); weeping load <30% for 5 s,
   symmetric timer (instant trip and warn-only rejected).
   Mock updated to the 5 s weeping timer + standby wording.
3. Heat timing 130 s, step at 10 s, reverse at 80 s — mock values
   pending difficulty simulation.
4. Score split top/bottom 500/500, ±0.5 °C bands, score constant
   3.2/°C·s — mock placeholders pending difficulty simulation.
   Trip display shows no total; whether standings also charge
   remaining time is open.
5. Step-test route — DECIDED 2026-12-27 evening: students
   measure the gain matrix themselves via standby MAN step
   tests; NOT revealed in Heat 3. Spec must design time
   allowance, measured-matrix → decoupler feed, sloppy-
   measurement fallback.
6. Heat 2 starting tuning — DECIDED 2026-12-27 evening:
   single-loop IMC as mocked, loops start fighting, students
   detune live; NOT pre-detuned by λ.

## Standing workshop standards that apply here

- Notation: K_c, τ_I subscripted everywhere; "Reset" only in a
  standby glossary (τ_I = reset time, seconds per repeat).
  OP = bias + K_c·(e + (1/τ_I)∫e dt); tuning live + bumpless;
  OP number lives at the valve.
- Real-valve package (workshop-wide, decided 2026-12-27): after
  Unit 100 Heat 1's instantaneous valve, every student valve is a
  real air-operated valve — pure-S actuator lag (3×0.55 s lags,
  student-facing name "actuator lag") + 10%/s slew, demand vs
  stem shown. NOTE: the Unit 300 mock predates finalising this;
  its plant uses FOPDT deadtimes + 1 s actuator lag. Reconciling
  Unit 300's valve package with the pure-S standard is part of
  spec/difficulty work, not yet done — flag it, don't silently
  change the mock's dynamics.
- Professional DCS/HMI visuals, trend dominant, orthogonal P&ID,
  controls + trend co-visible at 1366×768, slider thumbs centred
  on tracks (verify in enlarged crop; user flags this repeatedly).

## Next steps, in order

1. User visual verdict / further visual corrections on the mock.
2. Gain option (a) 74/106 °C and failure bounds both decided
   2026-12-27; mock, DESIGN-NOTES.md, MEMORY.md updated.
3. DONE 2026-12-27 evening (user asked): Unit 300 spec +
   difficulty simulation — `UNIT300-SPEC.md`,
   `build/simulate.py` (defaults = frozen spec parameters),
   `build/simulate-results.txt`. Headlines under reconciled
   pure-S valve package: manual gamer 733 / typical 621 /
   cautious 540, 0% honest trips (approved bounds stand);
   paired fighting default 692 vs decoupled true-matrix 891,
   measured-matrix 844–886, fallback 802; mock timing
   130 s/step 10/reverse 80 and score constant 3.2 kept.
   Step-test activity designed in spec §3 (system-captured
   PVs, +20 step locked, guardrails, Closest Matrix award).
   Two independent audits (process + scoring/adversarial)
   run and findings resolved in spec/sim. Remaining, in
   order: build/audit per skill checklist (visual approval of
   mock v1 + step-test screen GIVEN 2026-12-27 evening).
   No wiring/deploy without explicit go.
4. Step-test screen mock BUILT 2026-12-27 evening at user
   request: `visual-v1/unit300-steptest-mock.html` (7 mock-bar
   states: ready / T1 running / T1 entry with sign prompt /
   T2 running / T2 entry / matrix complete entered=used /
   partial-fallback), cloned from mock v1 shell/schematic,
   traces simulated from spec plant (pure-S actuator).
   Renders in `audit-1366/unit300-steptest-*.png`, script
   `audit-1366/shoot-steptest.py`; all states no scroll at
   1366×768, zero console errors, phone no horizontal
   overflow, crops inspected, flow click-tested. Approval
   pending for this mock and mock v1.

5. Playable practice game BUILT 2026-12-27 evening at user request
   ("Build the playable practice game", after approving both
   visuals): `build/unit300.html` single file (builder
   `build/build_unit300.py`, source `build/unit300.js.part`, tests
   `build/core.test.mjs`, renders `build/play-*.png` via
   `build/shoot_play.py`). All three heats + step-test activity per
   spec; scripted paired 692 / decoupled true 891 / measured 893 /
   fallback 802. `window.__U300` hooks flagged for removal at
   wiring. Open: user playtest verdict; classroom wiring/deploy
   separate go. Note spec §5 bumpless wording: holding I alone
   jumps OP by ΔP on a K_c change; build holds OP continuous
   (I absorbs ΔP) per mock/skill standard.
   Independent clean-context audit (dynamics/adversarial/visual):
   dynamics CLEAN exact vs simulation; build majors fixed and
   re-verified (Best Recovery purity-window peaks, check-gains
   advance race, slider-focus keyboard death, finished-state
   trend/readout overlap, trip score-box overflow, landscape
   practice-bar crush). Spec-level flags for user decision, NOT
   fixed in code: (a) ±0.03 check tolerance lets a shared true
   matrix pass after a 50 s record; (b) partial matrix scores
   667-744, below full fallback 802 — skipping pays; (c)
   optimised compromise-park 65/64 return@75 scores 916 nominal,
   above decoupler default 891. Spec text stale: §5 bumpless
   sentence, §9 measured-matrix numbers vs results file,
   simulate.py load timers trip on 101st substep vs spec/game
   100th.
