# MoeTerm Unit 200 — Tier 3 UX & Pedagogy Harness: North Star

Base: `fb2aa427` (live v3.4.1). Branch: `feat/u200-ux-harness`.
This file is frozen for the harness run. Changes need a new iteration
note in `01_FIX_LEDGER.json`, not a silent edit here.

## The 50-minute arc (Grade 12 + teacher)

Start state: students arrive from Unit 110 knowing a real air-operated
valve lags (demand → 3×0.55 s lags → 10%/s stem slew) and that they
brake early by hand. Unit 200 takes their hand off the valve: LIC-101
is in AUTO, they set only K_c and τ_I, and the controller moves LV-101.
End state: every student has felt P-only offset and Ku ringing, removed
offset with integral action, seen a model-based IMC start, watched the
room's best tuning race autotune and then a fair MPC, and can say in
plain words what each knob does and what MPC's only edge is (planning
ahead on the same plant, same lag, same scoring — no peeking).

| Stage | Student does | Teacher does | Idea that must land |
|---|---|---|---|
| 0 Standby/Autotune | Preview Test 1, drag K_c/τ_I, run Autotune | Open Unit 200, let preview settle | AUTO: you tune, controller moves valve |
| 1 Lagged P-Only (find Ku) | Crank K_c, watch offset shrink then ringing sustain | Arm Stage 1, ask "where does ringing stop settling?" | Offset stays; actuator lag sets Ku ≈ 11.5 |
| 2 Lagged Manual PI | Two knobs, both tests, submit best | Arm Stage 2, close experiment → submissions | Integral removes offset; knobs fight |
| 3 IMC Starter + Fine-Tune | Unlock IMC K_c 1.65 / τ_I 26.6 s, fine-tune, resubmit | Arm Stage 3 | Model-based start, then judgment |
| 4 Showdown | Watch top student vs autotune (Act 1); MPC joins on unleash (Act 2) | Arm Stage 4, unleash Final Boss when ready | Fair race: same lag/slew/scoring |
| 5 Reveal / Watch MPC / Rematch | Read final board, watch MPC replay, rematch unseen test vs competitor | Reveal, arm rematch, end competition | Planning ahead is MPC's only edge |

Pacing rule: no long steady stretch with nothing changing. Each stage
has one job, one visible success signal, and a teacher-controlled gate
to the next. A student who is lost at any point should be able to say
which stage they are in, what the one knob/job is, and what "good"
looks like on the trend.

## DO_NOT_DUMB_DOWN invariants

UX fixes change presentation, gating, copy, and layout only. They must
never weaken, simplify away, or contradict:

- Simulation physics and scoring in `build/pi-tuning-core.js`:
  tank `dh/dt = 10.0·(u/100) − 5.86·drain·√(h/100)`, pure-S actuator
  lag (3×0.55 s) + 10%/s stem slew, demand clamped 0–100%, overflow
  (h ≥ 100%) scores zero on that test, score = 1000 − error area
  outside the ±2% band, combined = Test 1 + Test 2.
- IMC math: K_c = τ/(K_p(λ+θ)) ≈ 1.65, τ_I = min(τ, 4(λ+θ)) ≈ 26.6 s
  from K_p 2.70, τ 29.6 s, θ 1.65 s, λ 5 s.
- MPC math/objective and fairness: 12 s plan, current SP only, drain
  estimated online, no future SP/drain peeking, same lag/slew/scoring,
  move penalty and rim/saturation terms as in core; MPC joins only on
  the instructor Final Boss unleash in Stage 4.
- Autotune benchmark honesty: step test → FOPDT fit → IMC start →
  search; benchmark is a reference, not a ranked student.
- Notation and honesty: K_c, τ_I (reset time, s/repeat),
  OP = bias + K_c·(e + (1/τ_I)∫e dt); numeric bias/P/I terms stay
  hidden (teacher explains bias); tuning changes bumpless; "Round"
  not "Heat" in student copy; "actuator lag" is the student-facing
  name; no steady-state valve answer shown.
- Math drawer (`mathDrawer` / Math & Optimization panel): equations
  shown must remain exactly what the page simulates — friendly version,
  no hidden tricks, no contradiction with stage copy.
- Instructor gating: in a room, exactly the armed stage is live;
  students cannot skip ahead or back; Stage 4 needs the snapshot;
  submissions are re-simulated by the console from submitted
  K_c + τ_I, never taken from student laptops.
- Regression gates that must stay green:
  `build/tests/pi-tuning.test.mjs`,
  `build/tests/pi-tuning-mpc.test.mjs`,
  `build/tests/kcu-blowup.test.mjs`,
  `build/tests/kc-stage4-regression.test.mjs`
  (and the full `node --test build/tests/*.test.mjs` suite).

## Frozen surface_id taxonomy (8)

`header_chrome`, `stage_gating_submit`, `tuning_controls`,
`trend_chart_tank`, `score_benchmark_card`, `hint_coaching_banner`,
`teacher_control_panel`, `reveal_mpc_replay`.

Every finding, fix, and ledger entry names exactly one surface_id.
New surfaces are not invented mid-run; a finding that fits none is
logged against the nearest surface with a note.

## Canonical defect_class (5)

`gating`, `layout`, `copy`, `sync`, `domain`.

- gating: wrong control live/dead, wrong stage reachable, submit
  affordance contradicts submittability.
- layout: clipping, cramping, crossing, hierarchy, affordance styling
  that misreads as clickable (or the reverse).
- copy: wording that spoils, contradicts another surface, or a
  Grade 12 student would not understand.
- sync: teacher/student/config state disagree, stale state survives a
  transition, double-click/async races.
- domain: physics, scoring, IMC/MPC, notation, or pedagogy truth.

## Roles in this harness

- Role 1a (Mechanical Baseline Sensor): capture only, zero opinions.
  Settled PNGs + action diffs + console errors + readiness gate.
- Role 1b (Stress Probes): backtrack, rapid double-click/mid-flight,
  cross-client sync. Non-blocking; flake = PROBE_INCONCLUSIVE.
- Role 2 (blind, later): reads only the staged iter_01 artifacts and
  this north star; never sees Role 1's opinions (there are none).

## SETTLED_DESIGN_LOCKS

Append-only. A lock is added only when the teacher/user settles a
design decision during the harness run, with date and one-line reason.
Nothing is edited or removed; a reversed lock gets a new entry naming
the entry it supersedes.

- LOCK-001 (2026-12-30): Collapse 4 header rows to 2 compact rows + flat non-button chips + single instructor-locked stage breadcrumb OVER 8-pill stepper bar BECAUSE 1280x720 must fit tank/chart/KPIs unclipped.
- LOCK-002 (2026-12-30): Stage 1 hides Submit, 1837 score race, and Ku spoiler + adds Record-my-Ku input/check OVER observational-only Stage 1 BECAUSE students must discover and record Ku without competing score goals.
- LOCK-003 (2026-12-30): Stage 3 hides numeric IMC values until clicking Load IMC starting values OVER upfront IMC numbers BECAUSE students should experience model-based values actively applying.
- LOCK-004 (2026-12-30): Add 1-line live "Students currently see: ..." banner on Teacher Unit 200 panel, restyle End/abort as red destructive (separated + guarded), and restyle UNLEASH FINAL BOSS: MPC as gold/purple showtime accent OVER keeping Final Boss red BECAUSE destructive abort actions must stand apart from normal classroom showtime cues.
- LOCK-005 (2026-12-30): Enforce native disabled=true on every aria-disabled="true" nav/control button (blocking Watch MPC hijack in Rematch), add explicit "Back to Standby" button in Autotune + enabled Standby pill, and highlight Stage 3 [Load IMC starting values] as active gold pill in Stage 3 OVER keeping Manual PI gold BECAUSE armed-stage affordances must match live controls.

## MT-002 Full-Site Locked Contract (Carlos, 2027-01-01)

Added by MT-002 (muse_moeterm_metaplan_audit_fix_20270101_r1) at base
`a88129cf`. The Unit 200 invariants above remain intact; this section
extends the contract to the whole site.

1. Scope: all 5 units (U100 `tank.html`, U110 `unit110.html`, U200
   `pi-tuning.html`, U210 `unit210.html`, U300 `unit300.html`), Student
   Hub (`index.html`), Teacher Console / Live Board (`roster.html`,
   `projector.html`). Cold fresh-eyes scrutiny on U210, U300, roster.
2. Viewports: students Chromebook 1366x768 (primary) + 1280x720 with
   zero vertical page scroll during active gameplay (PFD + trend +
   controls + status above the fold). Teacher/Live Board 1366x768 +
   1920x1080 projector with 30 simulated students.
3. Grade-12 gamer bar: run wall-clock ceiling 45 s; first interactive
   control within 15 s of page load; short scannable objectives (no
   text walls); run-end feedback states WHY points were lost and WHAT
   move improves the next run.
4. Visual/PFD consistency: high cross-unit consistency (PV/SP/OP/alarm
   colours, Run/Reset/Submit/Mute/Help layout, status bar, PFD style);
   compromises only for substantial ergonomic gain. Centering, margins,
   spacing, PFD wiring/pipe routing, figure proportions, >=4 px label
   clearance. Zero banned UI words: "Beat"/"Beats" for sections/steps,
   "in plain English".
5. Teacher Console: ZERO confirmation modals; blocking confirms are
   replaced by direct reversible Cancel/Undo in place. Harden
   double-click stage advance, late joiners, tab-refresh sync,
   unambiguous active unit/stage indicator, 30-student 1080p grid fit.
   Teacher controls on the projector are acceptable.
6. Mode B: auto-fix clear P0/P1 mechanical, click-flow,
   layout/centering/margin, PFD/wiring/proportion, modal-to-undo and
   invariant defects, each ratcheted into `verify/ux_regression.py`
   and/or `build/tests/*.test.mjs`. Genuine judgment calls (major
   pacing/physics/copy trade-offs) are parked as binary [A]/[B]
   FORK_NEEDED items, never guessed.
