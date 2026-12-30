# MoeTerm Unit 100 — Tank Level Control: Frozen Specification v1

Frozen 2026-12-27 after visual approval (tank HMI mock v5, student hub,
teacher Activities tab, projector Awards). Changes require an amendment
entry at the end of this file and start a new audit round. Chat is not
the record; this file is.

## 1. Visual system (approved)

- Professional DCS/HMI, never cartoonish; one visual system from tank
  through jacketed-reactor cascade. MoeTerm masthead/wordmark identical
  to login (`Moe` red, `Term` white, uppercase, tagline below); compact
  masthead on activity work screens, full masthead with motif on shell
  pages (hub, console, awards).
- ISA-101 colour discipline: grey ground, muted liquid, red only for
  SP/alarm/overflow, green only for normal/ready.
- Trend plot dominates (~70% width, full work-area height);
  PV/SP/ERROR/OP readouts under the plot; valve output full-width at
  bottom, large thumb, −/+ buttons, arrow keys, drag.
- P&ID schematic narrow left column; all process/signal routing
  orthogonal (90° elbows); labels and arrowheads in clear space; dashed
  signal lines with clear gaps at bubble, valve, and tank wall.
- Every foreground/background pair explicit. A button that renders with
  invisible label fails acceptance (learned 2026-12-27).
- No scrolling during a heat on Chromebook 1366×768. Responsive to
  phone/tablet/wide.

## 2. Session architecture (approved)

- Student flow: join (existing) → activity hub listing units
  (100 Tank, 110 Disturbance, 200 PI Tuning, 300 Cascade Reactor),
  locked/greyed until teacher arms one. Arm navigates students into
  the activity standby screen; Start runs a synchronized 5 s countdown;
  heat end returns students to hub; completed row shows winner and
  opens awards.
- Teacher console: third tab **Activities** beside Roll Call and Live
  Board. Arm / heat select / Start / End / Disarm. Arming writes the
  activity's Live Board configuration automatically.
- One activity registry (id, unit, title, page, board config, heats,
  award metrics) read by hub, console, and board setup.
- State in room config, flat teacher-written keys (existing rules
  permit; config reads authorized for signed-in students, writes
  teacher-only): `activeActivity`, `roundId`, `roundState`
  (locked/armed/countdown/running/ended), `heat`, `startAt`
  (server-epoch ms). Activity pages enforce state themselves: direct
  URL access before arming shows standby, cannot start early.
- Synchronized start from server timestamp; activity clock t = seconds
  since startAt. Reload mid-heat resumes saved local state for that
  roundId. Late admission joins schedule at current elapsed time.
- Contract: this is an extension to ACTIVITY-INTERFACE.md (round
  control + results snapshot); version bump and change record required
  on implementation.

## 3. Tank dynamics (calibrated by simulation, §8)

- Level h in %, valve u in % (0–100, no reverse flow).
- dh/dt = 5.0·(u/100) − 2.93·√(max(h,0)/100)  [%/s]
  Gravity drain: outflow → 0 as h → 0; no negative flow, no negative
  inventory. h clamped [0,100], integrated in substeps ≤0.05 s so a
  top crossing is detected when it happens.
- Steady-state valve: 30%→32%, 45%→39%, 62%→46%, 78%→52%, 90%→56%.
  Holding a higher level needs a permanently higher valve position —
  the core lesson. Leaving the valve where it held the previous level
  overflows the tank: that is the designed trap.
- No freeboard: h = 100% is overflow, game over for that student that
  heat. Others keep playing. Bottom 0% is empty, not game over.

## 4. Heats (escalating setpoints)

| Heat | Start | Schedule | Duration |
|------|-------|----------|----------|
| 1 | 30% steady | t=5 s → 45%, t=45 s → 62% | 95 s |
| 2 | 45% steady | t=5 s → 78% (one big step) | 85 s |
| 3 | 62% steady | t=5 s → 90% (one big step) | 85 s |

Rushing a big upward step risks overflow; braking early is the skill.

## 5. Scoring and ranking

- Error area IAE = ∫|SP − h| dt. Soft IAE counts only error beyond a
  ±2% deadband: ∫max(0, |SP − h| − 2) dt. Shaded on the trend.
- Score = max(0, 1000 − soft IAE), 1 point per %·s. Live on student
  screen and board.
- Ranking: finishers above overflowed students. Finishers by score
  descending. Overflowed by survival time descending (earlier overflow
  ranks lower), tie-break lower IAE at overflow.
- Board encoding (single numeric sort field `rank`, descending):
  running/finished `1000 + score`; overflowed `survivalSeconds`
  (+ score/10000 tiebreak fraction).
- Overflowed activity keeps reporting frozen final state
  (status OVERFLOW, level 100, valve 0) so the board card stays bright
  and ranked, never dimmed as no-signal.

## 6. Live Board contract mapping

- Reporter: activity `tank-level`, schema 1; series `pv`, `sp`
  sampled 10 Hz; reports 2 Hz.
- Board config written on Arm: `sortBy:"rank"`, `plot:"dual"`,
  `sparkKey:"pv"`, `sparkKey2:"sp"`,
  `fields:["status","level","sp","iae"]` with labels/units/precisions
  (precisions as strings, per contract §7).
- Report data fields: `rank, score, status, level, sp, valve, iae,
  survived, settleTime, overshoot, valveTravel, peakLevel, heat`.
  Status first in detail line so OVERFLOW is never clamped off the card.

## 7. Results and awards

- At heat end the console snapshots results to a permanent results
  record per roundId (rank, score, IAE, overflow time, award metrics
  per student) before the next heat overwrites live state. Database
  rules gain a teacher-write results node; students read.
- Awards per heat: Heat Winner, Fastest Settle (enter ±2% of final SP
  and stay 5 s), Least Overshoot (peak − final SP, finishers),
  Smoothest Valve (least total valve travel, finishers), Best Recovery
  (highest peak survived without overflow).
- Projector: Awards toggle beside Live Board; heat selector;
  Workshop Standings (cumulative); Export Results. Clicking a student
  card opens their detail. Student hub completed row shows winner and
  own result, opens awards.

## 8. Difficulty calibration (simulation evidence)

Monte Carlo, 600 runs/strategy/heat, human model: reaction delay
0.3–1.2 s, adjustment interval 0.7–5 s by strategy, gain, steady-state
estimation error, slider noise, attention lapses. Strategies: rusher
(bang-bang, late brake), cautious (low gain, valve cap 78%), typical
(proportional, imperfect ss estimate), skilled (brisk + rate braking).
Script: `simulate.py`, seed 20261227, results `sim-results.json`.

Median outcomes at frozen parameters (ALPHA 5.0, BETA 2.93):

| Heat | Strategy | Overflow | Median score (finishers) |
|------|----------|----------|--------------------------|
| 1 | rusher / cautious / typical / skilled | 0.2/0/0/0% | 765 / 648 / 854 / 834 |
| 2 | rusher / cautious / typical / skilled | 1.7/0/0/0% | 685 / 534 / 771 / 755 |
| 3 | rusher / cautious / typical / skilled | 20/0/0/0% | 755 / 613 / 814 / 801 |

Calibration criteria met: rusher overflows materially only in Heat 3;
cautious always finishes but scores ~200 below typical; brisk braking
wins; no score floors at zero. Earlier parameter sets (strong drain,
u_ss(88)=75%) produced zero overflow for every strategy — rejected:
the trap must be real. Sensitivity re-check is part of audit (§10).

## 9. Acceptance battery (defined before build)

Deterministic:
- Steady state: u = u_ss(h) holds h within ±0.1% for 60 s at each
  schedule level; u=0 drains to 0 and stops (no negative h/flow);
  u=100 from 90% overflows and game-over fires exactly at h=100.
- Scripted valve sequence reproduces hand-computed IAE/score/rank
  encoding, including overflow survival ordering and tie-break.
- Award metrics on scripted traces: settle, overshoot, travel, peak.
- No invisible labels: rendered screenshots, Chromebook + phone,
  every button/pill text contrast-checked.
Live:
- Join → hub locked → arm → standby → countdown → heat → awards →
  hub complete; direct URL before arm cannot start; reload mid-heat
  resumes; delete stops reporting; rename follows; board card shows
  status/level/SP/IAE and dual trend; overflow card stays bright.
- 30-student load: board render cost within Stage-4 hardening budget;
  test mode preview at 25/50 before the day.

## 10. Audit procedure (standard)

Pre-mortem before build. Then clean-round audit, bounded
(2026-12-28, user direction; supersedes the original zero-findings
rule after the loop reached round 51): freeze state, deterministic
checks first, six fresh clean-context viewpoints — (1) student cold,
(2) teacher/operator, (3) process engineer, (4) scoring/game
designer, (5) visual/accessibility, (6) adversarial/reliability —
adjudicate and re-severitise findings against this spec (major =
student stuck/loses result, unfair scoring, teacher cannot run or
recover, wrong physics taught, data loss, unreadable at classroom
size; spec gaps and everything else are minors), fix confirmed
blockers/majors together, targeted re-audit of changed areas +
seams + one end-to-end pass (full rounds only for first delivery,
pre-classroom gate, or architectural change). Clean = acceptance
battery green + zero blockers + zero majors; minors/spec gaps go to
a backlog in TANK-AUDIT-LOG.md for the user and never trigger
another round. Max 2 full rounds per milestone, then stop and
report counts/trend with a continue/stop recommendation; checkpoint
counts to the user after every round. See
`local-clean-round-audit` skill.

## Amendments

(none yet)

### Amendment A1 (2026-12-27, audit round 1)
- §3 correction: leaving the valve at the previous level's steady-state
  position holds the starting level (self-regulating), it does not
  overflow. Overflow requires sustained valve > 58.6% (u_ss at 100%)
  or braking too late after a rush.
- Late entry: joining/reloading with no saved state after heat start
  charges retroactive error as if level had stayed at heat start level
  under the SP schedule; award-ineligible if first entry >10 s after
  start (report field joinedElapsed).
- Awards: Fastest Settle / Least Overshoot / Smoothest Valve require
  finisher who settled (settleTime >= 0; ~0 counts). Best Recovery:
  finisher, peak >= 95%, returned to ±2% band. Winner tie-break raw IAE.
- Standings: place points per heat, not raw score sum (overflow cannot
  outscore finishers).
- Snapshot: only participants (matching activity+heat, fresh report,
  status RUNNING/FINISHED/OVERFLOW); name/code from roster, whitelisted
  bounded fields; End during countdown cancels, never snapshots;
  abort/void path for pending snapshot and recorded heats.
- Console auto-ends at startAt+duration+3 s; heat clock shown.
  Projector mode (?projector=1) hides console toolbar/danger controls.
- Rank encoding overflow: survival + score/100000; tie-break score
  (soft IAE), then raw IAE in snapshot ordering.

### Amendment A2 (2026-12-27, audit round 2)
- Step instant randomized per heat: console writes config.stepDelay
  (3-8 s) at Start; schedule targets disclosed, exact instant not.
- Console latches observed OVERFLOW per student per round; snapshot
  honours earliest overflow over later reports. One active tab per
  student per round (tab lock); resume key includes uid.
- Snapshot never overwrites an existing record for roundId; projector
  mode is read-only (no auto-end/snapshot/controls). Pending snapshot
  persisted until ended-write succeeds. Empty/depleted snapshot and
  early End require explicit confirm; early End = partial record,
  no awards/standings. Standings exclude award-ineligible late entrants;
  no fallback winner when none eligible.
- Best Recovery from core metric: peak >=95% followed by return to
  ±2% band, finisher. Results readable by roster members + teacher only.
- Cross-field consistency enforced at snapshot (status/rank/score/
  survived coherence); incoherent rows clamped or excluded with count.

### Amendment A3 (2026-12-27, audit round 3)
- Trust model explicit: scores are client-computed and self-reported;
  acceptable for a workshop leaderboard, never for graded assessment.
  Mitigations: rules bounds, snapshot consistency recomputation,
  overflow latch, tab lock. Determined forgery is out of scope.
- Anticipatory (feedforward) control is an intended skill: targets
  disclosed, step instant randomized 3-15 s. §8 medians are reactive
  baselines, not optimal-play ceilings.
- Best Recovery threshold: peak >= max(80%, final SP+5) with return to
  band. Least Overshoot measured per step, worst step counts.
- Reports carry roundId; snapshot matches it when present.

### Amendment A4 (2026-12-27, audit round 4)
- ISA-101 colour discipline applies to the work area/board cards; brand
  red remains in masthead, identity chip, primary actions.
- Stale RUNNING at snapshot = INCOMPLETE, not finisher. Settle-based
  awards require final level in ±2% band. Overshoot counted only after
  each step instant. Recovery threshold = final SP + 5.
- Eligibility uses console first-seen time per round when available.
- Projector sign-in uses session persistence with visible sign-out;
  removing ?projector=1 on that browser is an accepted residual.

### Amendment A5 (2026-12-27, audit round 5)
- Overshoot counted within 20 s after each step instant only.
- Standings points normalized: winner ~30 regardless of field size.
- Best Recovery requires final level in ±2% band.
- Trend ~80% of work width (dominant), schematic remainder.

### Amendment A6 (2026-12-27, audit round 6)
- Board detail error field is softIae ("Error area"), superseding §6 iae.
- Recovery excursion must occur after the final step instant.
- Accepted residuals: anticipatory feedforward is optimal play by
  design; abstention ranks above overflow per §5; stepDelay readable
  in config; console browser is system of record; Chromebook is the
  primary student device (phone portrait may scroll).

### Amendment A7 (2026-12-27, audit round 7)
- Best Recovery farming at score cost is accepted: the award prices
  daring recovery against score; eligibility gates remain.
- Chromebook primary; phone landscape schematic may be small.

### Amendment A8 (2026-12-27, audit round 12)
- Smoothest Valve quality floor: score >=500, settled at least 20 s
  before heat end (final-step instant + settleTime <= duration-20),
  finished in band.
- Any qualifying Best Recovery excursion forfeits Fastest Settle and
  Least Overshoot eligibility that heat.

### Amendment A9 (2026-12-27, audit round 14)
- Best Recovery requires score >=300. Fastest Settle/Least Overshoot
  require score >=300. Smoothest final valve within 10 points of
  holding position for recorded level.

### Amendment A10 (2026-12-27, audit round 15)
- Accepted residuals: write-rate flooding by a roster student and
  Sybil name claims while joining is open; recovery is teacher
  roll-call/delete/admit-one, roster capped at 500 (A45).

### Amendment A11 (2026-12-27, audit round 16)
- Accepted residuals: queued stale console config writes (Start
  protected by startAt freshness), Heat 1 constant-valve Smoothest
  path, offline-at-buzzer INCOMPLETE with void-and-rerun remedy,
  trend collapse under heavy browser zoom.

### Amendment A12 (2026-12-27, audit round 18)
- HOLD marker, brake coaching and rate readout are intended aids;
  §8 calibration is superseded by user playtest (v2 difficulty
  approval pending). Identity recovery is teacher delete+re-admit;
  standings split across uids accepted. Smoothest final valve
  within 5 points of holding.

### Amendment A13 (2026-12-27, audit round 19)
- Accepted residuals: save-wipe re-entry within 10 s (mulligan),
  constant-valve Smoothest paths, two-console TOCTOU races,
  projector auto-fit legibility, forced-colors rendering.

### Amendment A14 (2026-12-27, audit round 20)
- Accepted residuals: deadband-edge parking optimum, award
  quantities disclosed on hub only (no live award readouts),
  console session persistence in browser profile, 200% zoom
  alert-stack collapse.

### Amendment A15 (2026-12-27, audit round 22)
- Accepted residuals: settle/overshoot award ties decided by raw
  IAE, 10 s eligibility cliff under randomized step, standings
  field-size pricing, phone portrait trend/valve scroll.

### Amendment A16 (2026-12-27, audit round 23)
- Accepted residuals: standings linear place points across
  finisher/overflow divide; trend/banner compression at
  secondary viewports below Chromebook size.

### Amendment A17 (2026-12-27, audit round 24)
- Accepted residuals: Best Recovery farming cost varies by heat,
  Sybil identity post-snapshot removal requires void/re-run,
  Arm/ordinary Disarm unconfirmed, P&ID label size in banner states.

### Amendment A18 (2026-12-27, audit round 25)
- All-terminal early End (every participant FINISHED/OVERFLOW,
  none excluded) records a full result with awards/standings,
  superseding A2 partial rule for that case only. Disclosed hub.
- Accepted residuals: feedforward coaching not EV-differentiated
  by heat; worst alert stack trend compression at 1366x768.

### Amendment A19 (2026-12-27, audit round 26)
- Accepted residuals: terminal state minted on unsynchronized
  fallback clock; standby banner internal scroll at secondary
  viewports/125% zoom.

### Amendment A20 (2026-12-27, audit round 27)
- Accepted residuals: coaching cue precision/timing, pending
  snapshot per-browser, confirm-dialog staleness, tab lock
  eventual consistency, latch persistence quota, SR label
  bucketing, WCAG text-spacing compression, global arrow keys,
  roll-call presence wording.

### Amendment A21 (2026-12-27, audit round 28)
- Accepted residuals: coaching direction edges, own-metrics
  display scope, spectator preview, console load-gate scope,
  transient grant failure, joining stale judgement, manual End
  clock, provisional-entry exclusion, registry-load latches,
  queued snapshot write resurrection.

### Amendment A22 (2026-12-27, audit round 29)
- presentEarly: console-witnessed presence (standby/countdown/
  first 10s) preserves award/standings eligibility despite
  joinedElapsed>10; late charge still applies. Ratifies build.
- Instantaneous valve is the Unit 100 scaffold (standing
  workshop standard: Heat 1 instant, real air-operated valve
  deadtime+lag+slew from Unit 110 onward). Bang-bang-to-HOLD
  optimal play and steady-state-only low scores accepted here.
- Accepted residual: forward wall-clock jump integration.

### Amendment A23 (2026-12-27, audit round 30)
- Accepted residuals: award rules access before arming,
  toolbar Export JSON staleness offline.

### Amendment A24 (2026-12-27, audit round 31)
- Accepted residuals: 200% zoom alert-stack occlusion,
  WCAG text-spacing trend collapse.

### Amendment A25 (2026-12-27, audit round 32)
- Accepted residuals: save-wipe rescue pricing, corrupt
  no-activity config recovery, silent storage failure.

### Amendment A26 (2026-12-27, audit round 33)
- Accepted residuals: elapsed schedule vs remaining clock,
  calibration evidence scope pending playtest.

### Amendment A27 (2026-12-27, audit round 34)
- Stale terminal reports with matching roundId and coherent
  clocks snapshot despite age (ratifies round 34).
- Accepted residuals: mid-heat first-join disclosure timing,
  armed banner Roll Call only.

### Amendment A28 (2026-12-27, audit round 35)
- Accepted residual minors: name message, empty disclosure,
  partial awards wording, heat desync, card detail staleness,
  projector popup, armed+joining, summary focus, HOLD clip
  secondary, focus ring, P&ID label size, future series points.

### Amendment A29 (2026-12-27, audit round 36)
- Accepted residuals: hub rules reading time, tie completeness,
  LT tap drawing, content deletion zoom, latch shape corruption.

### Amendment A30 (2026-12-27, audit round 37)
- Accepted residuals: offset never arrives exclusion,
  wordmark contrast secondary, calibration reproducibility.

### Amendment A31 (2026-12-27, audit round 38)
- Accepted residual minors: rate arrow deadband, hold-repeat
  disclosure, step-window colour, test preview coherence,
  console schedule disclosure, projector sign-in/view key,
  award quantization, board precision, secondary viewport
  occlusion/scroll, tab semantics, countdown SR, codes in
  results record, reporter/rules cap mismatch.

### Amendment A32 (2026-12-27, audit round 39)
- Accepted residuals: award-detail focus, metric latch
  poisoning transient, face-impossible finisher forgery scope.

### Amendment A33 (2026-12-27, audit round 40)
- Accepted residual minors round 40.

### Amendment A34 (2026-12-27, audit round 41)
- Accepted residual minors round 41.

### Amendment A35 (2026-12-27, audit round 42)
- Accepted residuals: corrupted-save finished/settleT,
  round 42 minors.

### Amendment A36 (2026-12-27, audit round 43)
- Accepted residual minors round 43.

### Amendment A37 (2026-12-27, audit round 44)
- Accepted residual minors round 44.

### Amendment A38 (2026-12-27, audit round 45)
- Accepted residual minors round 45.

### Amendment A39 (2026-12-27, user approved v2 difficulty)
- Dynamics alpha=10.0 beta=5.86 (2x, holding unchanged).
- Targets Heat1 30->45->62, Heat2 45->80, Heat3 62->93.
- Durations 75/65/65 s. Score 1000 - 1.7*softIAE.
- Valve lag tau=2.0 s Heats 2-3; Heat 1 instantaneous
  per standing scaffold standard (real valve reveal Unit 110).
- Commanded vs actual valve shown where lag applies.

### Amendment A40 (2026-12-27, audit round 46)
- Accepted residual minors round 46.

### Amendment A41 (2026-12-27, audit round 47)
- Heat 1 second step at t=35 s (recorded; build already so).
- Accepted residual minors round 47.

### Amendment A42 (2026-12-27, audit round 48)
- Accepted residual minors round 48.

### Amendment A43 (2026-12-27, audit round 49)
- Accepted residual minors round 49.

### Amendment A44 (2026-12-28, audit round 50)
- Accepted residual minors round 50.

### Amendment A45 (2026-12-28, user direction)
- No steady-state valve indication on any student screen: HOLD
  marker/legend and numeric holding-valve disclosures removed
  (tank, hub how-to, Unit 110; Units 210/300 had none). Generic
  brake/trim coaching remains; holding position stays internal
  (coaching triggers, Smoothest Valve gate). Supersedes A12's
  HOLD-marker aid. Difficulty calibration was aided-interface;
  score impact is a playtest item, heats not recalibrated.
- Roster cap 60 -> 500: reconnect-duplicate headroom (lost
  browser profile = new anonymous identity), circuit breaker not
  class-size limit; gates only Open joining / Admit one. Rules
  count caps dropped 2026-12-28, counter scheme backlogged.
- Start Heat has no confirmation modal: Start starts immediately.
  Warnings (no/few students connected, joining open, re-run)
  show as a non-blocking notice after the start write; hard
  guards (projector, armed, in-flight, pending snapshot, server
  offset, multi-window fresh-config re-read) unchanged. Other
  confirms (Abort/Reset/Void/Delete/Disarm) unchanged.

### Amendment A46 (2026-12-28, denser schedules + awards selector)
- Unit 100 schedules (durations unchanged 75/65/65 s; first step
  still jittered 3-15 s, later steps fixed/disclosed). Every round
  peaks then steps DOWN for the close — close below the holding
  position, let the drain pull it down, reopen to brake:
  R1 30 -> 45 (3-15 s) -> 57 @30 s -> 49 @54 s;
  R2 45 -> 74 (3-15 s) -> 83 @30 s -> 75 @50 s;
  R3 62 -> 88 (3-15 s) -> 93 @30 s -> 85 @50 s.
  Round label shows peak then down ("Round 2 · to 83%, then down
  to 75%"). `finalSp` is the closing target (49/75/85; settle and
  finalError judge against it); `peakSp` (57/83/93) drives the
  label and Best Recovery. Supersedes A39 targets and A41 timing.
- Award gates re-based: Least Overshoot is directional (excess
  past SP in each step's direction, worst over steps, 20 s window
  while that SP is in force — above SP after the down-step is not
  overshoot, draining below it is). Best Recovery: cross peak
  SP + 5 (62/88/98) upward from the peak step (30 s), return to
  the ±2% band around the then-current SP, finish in the closing
  band (supersedes A4/A6 final-SP threshold/anchor). Fastest
  Settle is on the closing segment (15-21 s; settle + 5 s hold
  fits). Smoothest Valve gate: settle instant <= duration - 5
  (supersedes A8 duration - 20, impossible on the closing
  segment) plus the existing score >= 500 / holding-valve floors.
- Late-entry charges recompute from the schedule (A1 unchanged).
  Worked examples (stepDelay 5 s, level held at h0): join R2 at
  60 s charges soft 1675 %·s (iae 1785); join R1 at 30 s soft 325;
  join R3 at 50 s soft 1180; full-round absence soft R1 1282 /
  R3 1495 (score floored at 0 either way).
- Calibration (simulation, verify/SCHEDULE-DENSITY.md, paired
  seeds n=800): typical median R1 852->848, R2 652->644, R3
  699->705; settled-in-band dead time R1 81.5->75.3%, R2
  73.6->51.6%, R3 74.0->56.0%; rusher overflow preserved
  (R3 99.9->97.5%). No score-charge change.
- Unit 200 tests (90 s each): step SP 50 -> 86 @10 s -> 74 @52 s
  (down); disturbance SP 60, drain x0.62 @14 s -> x1.0 @48 s ->
  x1.25 @68 s. Labels disclose every move. Autotune (8/8)
  benchmark recomputed: step 643 + disturbance 1000 = 1643
  combined (was 654 + 998 = 1651); typical 2.5/30 combined 1445.
  Rematch keeps the same two-move shape (SP 55 -> 82 @10 -> 70
  @52; drain x0.8 @30 -> x1.0 @62 -> x1.15 @76), autotune 768.
- Awards record selector: one slim toolbar row — latest-per-round
  chips (100·R1/R2/R3 | Standings), History dropdown for
  superseded/older/partial records grouped by round with ended
  time + label, Export/Replay-file right-aligned on the same row,
  selected-record caption line below. Wall view: chips only (no
  history/export/replay-file). Default selection unchanged
  (newest record).
