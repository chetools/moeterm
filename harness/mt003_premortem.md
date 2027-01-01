# MT-003 pre-mortem — 5 lenses

Scope: MT-003 changes — schedule/round compression, plant parity
across units, bias hiding, undo, and the `?test=1` hook (Track D,
FORK-4 [4A]). Each lens: how it fails in the classroom, mitigation,
and the check that proves it. Bounded: blockers/majors only.

## 1. Domain / Physics

- **Failure:** compression or parity edits quietly change the plant
  students feel — e.g. U100 R1 loses its ideal (instant) valve, a
  later round loses the pure-S actuator lag (3×0.55 s, ≤10 %/s), or
  U110/U200 gain/tau drift so taught tuning (Kc, τ_I, offset) no
  longer matches the sim. Bias hiding done wrong either leaks the
  steady-state valve (answer given away) or hides OP entirely so
  students cannot connect demand vs stem.
- **Mitigation:** plant constants live in cores only; pages display,
  never redefine. Bias/steady-state numbers stay out of student DOM
  (teacher explains bias); OP at the valve and demand-vs-stem stay
  visible. Any schedule compression keeps step sizes/order and the
  overflow-at-100 % rule.
- **Check:** core tests + `holistic-physics`/`kcu-blowup` pins green;
  grep student pages for bias/ss numeric readouts (must be absent);
  Monte Carlo medians re-run after any plant/schedule change and
  compared to the pre-change archetype table, same inputs both sides.

## 2. Monte Carlo Stress

- **Failure:** compressed rounds make rusher overflow near-certain or
  cautious trivially safe; score charge tuned on one archetype
  collapses separation between typical and skilled; a fitted-to-output
  parameter is presented as calibration. U110/U200/U210 have no
  in-repo `simulate.py`, so their compression is argued, not measured.
- **Mitigation:** re-run U100 (`simulate.py`, N=600×4 archetypes) and
  U300 (`docs/unit300/simulate.py`, n=400) before/after with identical
  seeds/inputs; report overflow %, median/p25 (U100) and
  median/p10/p90 + trip causes (U300) per archetype. For units
  without a script, say so and use core-test benchmarks — do not
  invent medians.
- **Check:** archetype ordering preserved (skilled > typical >
  cautious/rusher on median, rusher highest overflow); no archetype
  pinned at 0 % or 100 % overflow; numbers quoted only from a run
  whose inputs match the shipped core constants.

## 3. Grade-12 Flow (≤45 s rounds, ≤15 s to first control)

- **Failure:** compression plus instructions/banner reading eats the
  round; first SP step lands before a student has touched the valve;
  undo invites fiddling instead of braking; `?test=1` practice teaches
  a flow (no countdown, no registration) that differs from the real
  start, so first-control time in class is worse than in testing.
- **Mitigation:** first step a few seconds in, disclosed schedule,
  how-to open in standby and collapsed while running; controls live
  at countdown zero with focus placed on the valve; undo is
  single-action, no modal, and never rewinds scored error silently.
  Test hook changes enablement only — same layout, same controls.
- **Check:** timed Playwright run per manual page: load → valve
  enabled → first nudge accepted, ≤15 s with margin; round duration
  ≤45 s in core defs; no confirmation modal on undo/return paths
  (MT-002 zero-modal ratchet still green).

## 4. Visual / PFD Craft (1366×768 student, 1920×1080 teacher)

- **Failure:** compressed trend squeezes PV/SP/error/OP readouts;
  bias-hiding removal leaves a hole or shifts the valve row; slider
  thumb/track centreline drifts (the recurring defect); P&ID labels
  touch lines at 1366×768; teacher board at 1080p with ~30 students
  clips names/scores.
- **Mitigation:** 5C kernel — cells/channels/clearance, containers
  sized from content, never shrink text/symbols/gaps to fit; start
  from `visual-lib` components; trend dominates, orthogonal P&ID.
- **Check:** render at 1366×768 and 1920×1080 (plus 1280×720 floor),
  zero scroll on student pages, bbox/gap/centre checks clean, then
  inspect full frame + dense crops — clean checker is necessary, not
  sufficient. Firefox slider rendering checked, not only Chromium.

## 5. Classroom Recovery

- **Failure:** a student adds `?test=1` mid-round and practices
  instead of playing, or test practice reports/saves over a real
  heat; undo after overflow resurrects a finished round; compression
  leaves no slack when Wi-Fi/Firebase drops, a tab sleeps, or a
  student joins late — teacher has no clean re-arm path.
- **Mitigation:** hook is exact-value gated (`test=1` only), practice
  never reports to the board and never overwrites a saved heat
  (Track D pins), disarm/removed flows unchanged without the param.
  Late entry keeps its disclosed charge; offline banner keeps the
  round clock honest; re-arm mints a fresh round rather than
  resurrecting state. Undo bounded to before terminal states.
- **Check:** Playwright both directions — with `?test=1` manual
  controls live offline, without it valve stays disabled in standby;
  ratchet test asserts reporting/save suppression and preserved
  RUNNING+registered gate; reload/sleep/late-join paths covered by
  existing core + kc-stage4 regression, re-run after MT-003 merges.
