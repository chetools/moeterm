# Unit 300 — Distillation Column: Interacting Loops: spec

Status: spec + difficulty simulation complete 2026-12-27 evening at
the user's request. **Schedule-density amendment 2026-12-28**
(Phase 2C, local only, no deploy/push): reverse 80→68 s + extra
shallow purity move 75/105 °C at 98 s, 130 s kept — §2/§4/§6/§8/§9
numbers below are the amended ones; pre-amendment numbers are
labelled history where kept. Visual mock v1 exists
(`visual-v1/unit300-visual-v1.html`, notes `visual-v1/DESIGN-NOTES.md`)
and **visual approval was given by the user 2026-12-27 evening**
for mock v1 and the step-test screen mock — this spec freezes
dynamics, heats, scoring, lifecycle and seams; pixels are the
approved mocks. No game build, hub/console/board wiring,
Firebase, deploy or push is authorized by this document; those
follow a separate user go. Simulation evidence: `build/simulate.py`
(defaults = frozen parameters below) + `build/simulate-results.txt`.

Decisions closed by the user 2026-12-27 evening (do not re-litigate):
gain option (a) halved purity move 74/106 °C with the gain matrix
kept; failure bounds as §3; students **measure** the gain matrix
themselves in standby step tests (§3 activity, not revealed in
Heat 3); Heat 2 starts with single-loop IMC tuning so the loops
fight (§5). Standing standards (skill file): K_c/τ_I subscripted,
"Reset" only in the standby glossary, live bumpless tuning,
OP = bias + P + I visible, OP number at the valve, demand vs stem
always visible, anti-windup treats rate saturation like position
saturation, professional DCS/HMI with trend dominant and
controls+trend co-visible at 1366×768, valve-area clearance minima
in the schematic.

## 1. Dynamics

2×2 FOPDT deviation model about the start point reflux 35 %,
steam 38 %, top 76 °C, bottom 104 °C. Rows = top/bottom
temperature, columns = reflux/steam valve:

```
gain K (°C/valve %)   = [[-0.20, +0.18], [-0.15, +0.22]]
tau (s)               = [[ 12,    18  ], [ 22,    14  ]]
channel deadtime θ(s) = [[  2,     5  ], [  7,     3  ]]
```

Each channel: `dx_ij/dt = (K_ij · u_j(t-θ_ij) - x_ij)/τ_ij`, where
`u_j` is stem deviation from start %. Top = 76 + x_00 + x_01,
bottom = 104 + x_10 + x_11. Fixed 0.05 s substeps; deadtime by
stem-history ring buffer (actuator lag first, then channel
deadtime — buffering demand instead changes defaults to
704/924 and is a build defect) prefilled at steady state (θ are whole
multiples of the substep). Integration by elapsed wall time in
substeps, never frame count.

Channel deadtimes are **process** delays, explained honestly in
standby: a reflux change must wash down the trays before the
bottom temperature feels it (θ = 7 s, τ = 22 s — the slowest
channel), steam vapour reaches the bottom quickly (θ = 3 s) and
the top later (θ = 5 s). They are composition/temperature-front
transport, not valve deadtime.

Valve package (workshop real-valve standard, reconciled here):
every student valve in every mode is demand → 3 × 0.55 s lags in
series (pure-S actuator lag, student-facing name "actuator lag")
→ 10 %/s stem slew → clamp 0–100 %. **Change vs the visual mock:**
the mock used a 1 s first-order actuator lag; the spec replaces
it with the pure-S + slew package and keeps all channel gains,
τ and θ unchanged. Default AUTO scores move from the mock's
707 paired / 911 decoupled to 692 / 891 under the reconciled
(pre-amendment; amended defaults **717 / 885**, §9)
plant (§9) — same lesson, honest numbers. Demand (slider thumb /
controller OP / decoupler allocation demand) vs stem (valve bar,
schematic %, chip at the valve) always both visible; the thumb is
never lagged.

Column load: lagged hydraulic load, τ = 8 s,
`load_raw = (stemR + stemS)/175 × 100` % of flood; amber from
90 %. The gauge shows % of flood with no formula, so it does not
give the structure away before Heat 3. Pressure and levels are
controlled elsewhere (standby note); feed HV-303 fixed.

Pairing and interaction: RGA λ = 1/(1 − (0.18·−0.15)/(−0.20·0.22))
= **2.59** for reflux→top / steam→bottom. λ = open-loop gain /
gain with the other loop closed: closing the other loop
*divides* apparent gain by 2.59 (top −0.20 → −0.077, bottom
+0.22 → +0.085 under perfect other-loop control). The loops
fight via cross-coupling transients and integral interaction:
each loop's correction disturbs the other end, whose integral
answers, and so on. (This is also why detuning by λ is slow,
§5.) The reverse pairing has λ = 1 − 2.59 < 0 and is
never offered.

### Trap mechanism, proven analytically

Purity move top 76→74 °C, bottom 104→106 °C: solving
K·Δu = (−2, +2) with det K = −0.017 gives Δreflux = +47.1,
Δsteam = +41.2 points, i.e. steady-state valves **reflux 82.1 %,
steam 79.2 %**, sum 161.2, load **92.1 % of flood**. Flooding sum
is 175, so the combined overshoot margin at target is only
**13.8 valve points** — greedy play that slams both valves past
target floods (§9: ss+10/+10 floods 100 %). The originally
proposed 72/108 °C move needs Δ = (+94, +82), valves 129/120 % —
unreachable; that is why the move was halved (user decision).

One-sided play cannot reach both targets and trips or scores
near zero: reflux alone to hold top at 74 °C needs +10 points
(45 %), which drags the bottom to 104 − 1.5 = 102.5 °C, 3.5 °C
below its 106 °C target; pushing reflux to fix the bottom is
impossible (reflux only cools it). Steam alone symmetric.
Simulation: one-valve thinkers median ~0 (weeping trips as the
single valve is driven down chasing its temperature); even
optimised fixed one-valve play (45/38 or 35/48 + return) scores
only ~361 (reflux-only, nominal) with min subscore 0, far below
cautious honest play, so neither can win Both Ends (§6). Parking
both valves low (20/20) weeps 100 %; slamming both (96/94) floods
100 % (§9). Doing nothing scores 341 nominal (340.8 exact) and
finishes —
accepted ranking consequence (finisher above trips, §4), but it
cannot win any award (§6 qualifications).

## 2. Heats and schedules

Three scored heats on **identical targets**, plus the unscored
step-test activity between Heats 2 and 3 (§3). Heat length
**130 s**; purity step top 76→74 / bottom 104→106 °C at nominal
t = 10 s, reverse to 76/104 °C at nominal t = 68 s, then extra
shallow purity move top 75 / bottom 105 °C at nominal t = 98 s
(density amendment 2026-12-28; steady-state valves for 75/105 are
reflux 58.5 % / steam 58.6 %, load 66.9 % of flood). Step
instants jittered ±4 s per heat (three draws; targets and nominal
times disclosed in standby; exact instants not), so timed
anticipation does not pay. Clock shows remaining.

- **Heat 1 MANUAL.** Both valves on sliders + keyboard Q/A
  (reflux), P/L (steam), Shift = coarse, −/+ buttons. **Valves
  locked at 35/38 % until the first step instant** — standby
  says "hold steady until the setpoints move; doing nothing is
  correct until then." Pre-amendment this lock was load-bearing
  (unlocked pre-positioning + timed return scored 687, above
  typical/cautious). Under the amended schedule that script
  scores 482 median, below typical honest play (594) — the
  earlier reverse + extra move punish timed scripts — but the
  lock is kept: it makes the first step a clean reaction test
  and costs honest play nothing. After the step, valves are free (anticipating
  the *reverse* move by braking early is the intended lesson).
- **Heat 2 AUTO paired PI.** TIC-301 reflux→top (reverse-acting),
  TIC-302 steam→bottom, starting tuning single-loop IMC-style as
  mocked (§5) so the loops visibly fight; live K_c/τ_I tuning.
- **Step-test activity** (standby, unscored clock, §3): students
  measure the 2×2 gain matrix themselves.
- **Heat 3 AUTO decoupled.** Two virtual-demand PI loops plus
  static decoupler built from **the student's own measured
  matrix** (§3/§5); allocated vs demand valve bars, saturation
  stated on screen. Same targets, same nominal schedule; step
  jitter re-drawn (Heat 3 does not reuse Heat 2 instants — the
  comparison is structure, and reusing instants would reward
  memorised timing in a heat whose lesson is the decoupler).

Standby before each heat discloses: targets, duration, failure
bounds, ranking rule, award criteria, late-entry charge, jargon
(TIC/FV/TT, "you are the controller" in Heat 1, actuator lag,
τ_I = reset time in the glossary — the only place "Reset"
appears). No sum/difference or matrix hint anywhere before the
step-test activity; the load gauge carries no formula.

## 3. Failure bounds and the step-test activity

### Failure bounds (user-approved 2026-12-27, spec basis)

Trip ends that student's heat immediately; others keep playing.
Frozen state keeps reporting so the board card never dims.

- Top > 82 °C (heavy breakthrough; amber 79–82 °C).
- Bottom < 98 °C (lights lost to bottoms; amber 98–101 °C).
- Bottom > 112 °C (degradation; amber 109–112 °C).
- Load > 100 % sustained 5 s: flooding.
- Load < 30 % sustained 5 s: weeping. (Timers count whole
  0.05 s substeps: trip on the 100th consecutive substep
  outside the window.) Symmetric timers; one
  announceable rule — "outside the load window for 5 seconds
  and she trips."

Failure screen: cause + survival time, **no total**, subscores
marked AT TRIP, so a trip can never read as beating a finisher.
Simulation (§9) shows honest manual play trips 0 % at these
bounds, so the approved bounds stand unchanged.

### Step-test activity (students measure the matrix)

Placement: after Heat 2, before Heat 3, in standby under teacher
pacing (arm/start like a heat, but no score clock and no
standings). Budget **~4 minutes**: intro + two tests. Placing it
after Heat 2 means the matrix cannot trivialise Heat 1 manual or
Heat 2 paired play, and students measure with the fighting loops
fresh in mind: "you felt the interaction; now measure it."

Each test (reflux first, then steam; order fixed so the teacher
can talk to one screen state):

1. Plant reset to start point (35/38 %, 76/104 °C). Baseline
   PVs shown as 5 s averages; student copies them into the
   worksheet table on screen.
2. Student presses **Step +20**: the system moves test-valve
   demand exactly +20 points (reflux 35→55 % or steam 38→58 %)
   and locks both sliders for the test duration; the other
   valve stays at its start value. Actual Δu is recorded by the
   system. Demand vs stem visible as usual. (A free slider
   would let a +40 step or mid-test wiggle fake the gains.)
   +20 points gives final ΔT of −4.0/−3.0 °C (reflux) and
   +3.6/+4.4 °C (steam) — large against reading noise, and load
   peaks at (55+38)/175 = 53 % / (35+58)/175 = 53 %, nowhere
   near flood.
3. Student watches both temperatures settle. A "settled"
   indicator lights when |dT/dt| < 0.008 °C/s on both PVs over
   a trailing 10 s window; Record enables at 45 s, indicator
   expected ~76 s (reflux test) / ~70 s (steam test) (slowest channel reflux→bottom is 90 %
   settled at 60 s, 95 % at 75 s, 98 % at 90 s; §9), hard
   timeout 90 s auto-records. Student may record early once
   enabled — impatience is measured, literally: early recording
   underestimates gains, and Heat 3 inherits it.
4. Baseline and final PVs are **captured by the system**
   (5 s averages at baseline and at Record) and shown to the
   student, who types the gain values to 2 dp into the 2×2
   table. Entered gains are cross-checked against captured
   ΔT/Δu: disagreement > 0.03 °C/% prompts "that does not match
   the temperatures you recorded — check your arithmetic/sign"
   and must be corrected. Typing a remembered/shared matrix
   therefore fails unless the student's own measurement really
   produced it. Arithmetic is shown, not hidden — the lesson is
   measurement, not long division.

Guardrails (keep Heat 3 playable without revealing the true
matrix):

- **Sign check on entry:** each entry's sign is checked against
  what the student just watched (more reflux cools both ends;
  more steam heats both). Wrong sign prompts "check the sign —
  which way did the temperature move?" and requires correction
  or a retest. This reveals nothing they did not observe.
- **Magnitude clamp:** entries clamped to 0.05–0.45 °C/% with a
  visible "clamped" marker; a retest is offered once per valve.
- **Near-singular tempering:** if the entered matrix has
  det ≥ 0 or |det| < 0.008 (true det = −0.017), the decoupler
  is built from a tempered matrix: cross-terms scaled by 0.9
  repeatedly until |det| ≥ 0.008 with correct sign; if diagonal
  entries are so small that tempering alone cannot reach it,
  diagonal magnitudes are then raised (cap 0.45) until it does.
  The used matrix always satisfies |det| ≥ 0.008. The screen states "your matrix
  was near-singular; cross-terms were tempered so the decoupler
  stays stable" with entered vs used values side by side. No
  true values are shown. Simulation: guardrails intervene in
  6.5 % of careful, 25.5 % of typical, 40.5 % of sloppy measured
  matrices, and Heat 3 stays playable in all three populations
  (§9).
- **Missing/late matrix:** a student who joins at Heat 3 or
  never completes the activity gets the tempering path applied
  to a declared fallback matrix with correct signs and
  deliberately mediocre magnitudes (diagonals 0.15, cross-terms
  0.05), labelled "fallback matrix — you did not measure" on
  their screen and ineligible for Closest Matrix. The fallback
  decoupler scores 807 (§9) — below even a sloppy measurement
  (851 median) — so skipping the activity never pays, and it is
  not the true matrix.

Activity lifecycle: teacher-paced with a 6-minute activity
timeout; a student with only one test complete at timeout (or
joining late) uses their measured column for that valve and the
fallback column for the other, labelled as such; no complete
test = full fallback. `matrixSource` is derived by the console
from the activity completion record, never student-reported.
Measurement quality is **awarded, not scored**: Closest Matrix
(§6) by relative Frobenius error of entered vs true matrix,
valid signs required. No standings points — Heat 3 score already
rewards a good matrix through the decoupler, and double-counting
would punish the same sloppiness twice.

Heat 3 decoupler feed: K⁻¹ computed from the student's guarded
matrix, exact coefficients used internally, displayed rounded
to 1 dp as in the mock; guardrails also cap |K⁻¹| entries at
20 (temper cross-terms / raise diagonals) so a typo'd matrix
cannot demand wild allocation swings
(true-matrix values −12.9/+10.6/−8.8/+11.8 for reference in
teacher materials only, never on student screens before Heat 3).

## 4. Scoring and standings

```
top subscore    = max(0, 500 - 3.2 * softIAE_top)    band ±0.5 °C
bottom subscore = max(0, 500 - 3.2 * softIAE_bot)    band ±0.5 °C
total = top + bottom        (finishers only; trips show no total)
```

softIAE = ∫ max(0, |PV−SP| − 0.5) dt per end. Shading on both
trends is exactly the scored quantity, bands visible, so score
arithmetic reconciles on screen. Quadrature: fixed 0.05 s
substeps regardless of frame rate; SP sampled at substep
midpoint, softIAE charged on post-step PV — the exact convention
of `build/simulate.py`, so game scores and simulation medians
are the same quantity. The substep that crosses a trip limit is
charged, then integration stops. A hand-computed scripted
sequence must reproduce the score exactly in build tests.
Constants are the mock values (130 s, step 10 s, A = 3.2) with
reverse 68 s + extra move 98 s (density amendment) **kept after
simulation** against the §9 criteria; no
travel penalty (bang-bang already scores 0 and slamming trips;
travel is an award metric, §6, not a score term).

**Standings are tuple-sorted, never a scalar encoding:**
finishers above failures; finishers by total desc, tie-break
lower raw IAE sum (both ends, unrounded); failures by survival
desc, then lower softIAE sum. Per-heat place points (place p of
N ranked records earns N−p+1 points; exact tuple ties share the
average of the tied places' points; partial/superseded/void
records excluded, late records ranked but award-ineligible)
sum across the three heats for the cross-heat standing; a
missing heat earns 0 (present-but-tripped earns its place
points, so showing up and tripping beats absence); raw score
sums are forbidden. No fallback winner when nobody is
eligible. Whether standings additionally charge remaining time
to trips was left open in the mock; frozen here as **no** —
survival ordering already ranks trips, and a time charge would
double-punish the same event (simulation's remaining-time charge
exists only to compare strategies on one scalar and is labelled
as such).

**Late entry:** retroactive softIAE charge as if PVs had stayed
at start values under the schedule from heat start to join
instant, included in softIaeTop/Bot and rawIaeSum so snapshot
recomputation and tie-breaks see it; plus award-ineligibility
if first entry is >10 s after start (first entry = first fresh
report observed by console for that uid+roundId). Simulation at
nominal instants (regenerated 2026-12-28): joining at t = 80 s
caps the score at 443 even with perfect play after (retroactive
charge 87 °C·s per end: purity phase 10–68 s at 1.5 °C·s/s, then
SP = start values 68–98 s charge nothing), below cautious honest
play (§9); under jitter the cap varies with the drawn instants
but stays below cautious median. The cap is higher than the
pre-amendment 328 because the reverse comes earlier — the
award-ineligibility after 10 s is unchanged. A closed/sleeping tab fast-forwards on
resume with demand held (integration by elapsed wall time), so
closing the laptop is never a free pass; a student who never
returns is PARTIAL, excluded from standings.
The same charge applies via cleared storage / Back-to-hub /
parallel tab — resume is keyed uid + roundId (§7), so there is
no front-door-only fix.

## 5. AUTO structure, tuning, saturation, anti-windup

PI form: `OP = bias + sign·K_c·(e + (1/τ_I)∫e dt)`, e = SP − PV,
sign = −1 for TIC-301 (reverse-acting: top too hot → more
reflux), +1 for TIC-302 and both virtual loops. Bumpless
rescaling is defined on the integral *contribution* state
I = sign·K_c·(∫e dt)/τ_I in OP units: on any K_c/τ_I change I
is held and ∫e dt recomputed from it, so OP is continuous even
at K_c = 0 (OP = bias + I, P-term zero, integral still
accumulates at rate sign·K_c·e/τ_I = 0 — a K_c = 0 loop is
frozen at bias + I until K_c is raised, which standby states).
τ_I = reset time (seconds per repeat, glossary only). No bias
slider in scored heats (Unit 210 precedent: integral is the
self-adjusting bias; a bias slider is a back-door manual valve).
Bias shown read-only in the OP = bias + P + I decomposition.
Live K_c/τ_I sliders in Heats 2–3 with **bumpless** changes
(integral rescaled so OP is continuous at the change instant;
sliders change behaviour, not valve position). Controller action
updates automatically and visibly on slider input: OP/valve
bars, P and I contributions separately, saturation/anti-windup
state (which clamp, integral frozen or accumulating). OP number
at the valve; tuning panel leads with loop name + sliders and a
modest equation line, no duplicate large OP readout.

| loop | output | bias | K_c default | τ_I default | K_c range | τ_I range |
|---|---|---|---|---|---|---|
| H2 TIC-301 | reflux % (rev-acting) | 35 | 5.0 %/°C | 18 s | 0–15 | 3–60 s log |
| H2 TIC-302 | steam % | 38 | 5.3 %/°C | 22 s | 0–15 | 3–60 s log |
| H3 TIC-301 | v_top °C demand | 0 | 0.80 °C/°C | 20 s | 0–1.5 | 3–60 s log |
| H3 TIC-302 | v_bot °C demand | 0 | 0.80 °C/°C | 20 s | 0–1.5 | 3–60 s log |

Heat 2 defaults are the mocked single-loop IMC-style values
(τ_I ≈ 1.5τ, not textbook IMC τ_I = τ — the mocked values
fight more, per the user decision); the loops
start fighting (user decision). Honest simulation finding the
teacher debrief must not misstate: detuning both loops by λ
(K_c/2.59) is safe but slow — score 586 vs 717 default — while
the score-optimal paired direction is *faster* integral and
higher K_c: an asymmetric 2-D search inside the slider box
finds paired tunings scoring 874, above a typical measured
decoupler (873) and near the true-matrix decoupler (885).
Beyond the optimum oscillation collapses the score (corner
K_c 15/τ_I 3 both loops: 220). The lesson Heat 2 teaches is
therefore "two loops tuned as if alone interact and fight;
skilful tuning can largely compensate, at the cost of finding
and holding an aggressive tuning near oscillation — the
decoupler gets there by structure, at default tuning, from
your own measurements." Do not script "detune to win" or
"decoupler always beats paired" in student-facing text; the
default-vs-default gap (717 vs 885, gap 168) is the readable comparison.
Tuning sliders are locked at defaults through standby and
countdown (no presets — every student experiences the fighting
default); Heat 1 slider thumbs are forced to start values
during the valve lock, so demand cannot be preset to jump at
unlock.

Heat 3 allocation: ΔReflux = a·v_top + b·v_bot,
ΔSteam = c·v_top + d·v_bot from K⁻¹ of the student's guarded
matrix (§3), demands added to start valves, clamped 0–100 %
independently. Clamping breaks decoupling; screen shows demand
vs allocated bars and a "Valve saturated · decoupling broken"
badge while clamped. Virtual demands v clamp at ±10 °C.

Anti-windup (exact definition; simulation implements this):
paired loops — integral frozen while OP is position-saturated
and e drives further into saturation, **or** while
|demand − stem| > 5 points and e drives demand further from
stem (rate saturation treated like position saturation).
Heat 3 virtual loops — integral frozen against the ±10 °C
virtual clamp by the same conditional rule, **plus** frozen
while either allocated valve demand is outside 0–100 % and
sign(coeff_ji · e_i) drives that valve further into clamp
(coeff_ji = allocation coefficient from v_i to valve j).
Rate-saturation freeze does not apply to virtual loops (no
stem); allocated-clamp freeze is its Heat 3 analogue. PI
discretisation: OP computed from integral state before adding
the current substep's e·dt (simulation convention). Integral starts at 0 at heat start (bias =
start-point output, bumpless engagement). No autotune in this
unit (Unit 200 feature; here students measure by hand, §3). No
manual/AUTO transfer mid-heat.

## 6. Awards (per heat, qualifications frozen here)

Every award: finisher only (except Closest Matrix), late-entry
ineligible (§4) — if the tuple winner is ineligible, Winner
passes to the next eligible finisher; if none is eligible the
award is vacant (no fallback). Metrics compared unrounded;
exact ties share the award. Windows as stated. Each optimum
checked against degenerate play (§8).

- **Winner:** standings tuple (§4).
- **Both Ends** (signature award, each heat): highest
  min(top subscore, bottom subscore). One-sided play caps it
  near zero (§1); do-nothing min subscore ~170 cannot win
  against honest play.
- **Smoothest Valves** (Heat 1): lowest total stem travel
  (both stems, whole heat) among finishers settled in both
  ±0.5 °C bands at heat end — i.e. settled at the **extra-move
  target 75/105 °C** — with total ≥ 700 **and** min subscore
  ≥ 320 (floors kept unchanged, density amendment). Do-nothing
  (341) and token-move play (38/41 + return: total ~395,
  travel 12) are excluded by the floors; compromise-park
  (710, min 340, travel 110) passes the floors but is **not
  settled at 75/105 °C** at heat end, so it is excluded by the
  settled gate; the optimum among qualifiers is smooth
  coordinated play, which is the behaviour being taught.
- **Fastest Settle** (each heat): start of the **final
  continuous** both-bands period before the reverse step
  (**re-pointed to the new reverse, nominal 68 s**; purity
  window 10–68 s), sustained ≥ 5 s and still in band at
  reverse − 5 s; must settle-and-hold to qualify; measured from
  the step instant, ~0 values valid (no `> 0` filter). A
  transient band crossing that drifts out (compromise-park,
  steady state outside both bands) does not qualify.
  Anticipation cannot win it: valves locked until the step
  (Heat 1) and AUTO loops cannot move before SP does.
  Decoupled-true default settles at 29.7 s; paired default and
  compromise-park do not qualify (core tests).
- **Best Recovery** (each heat): during the purity phase only
  (step to reverse, **10–68 s nominal**), entered an amber zone
  (load ≥ 95 % or ≤ 35 %, top ≥ 79 °C, bottom ≤ 101 or
  ≥ 109 °C) **and** returned to both bands for 5 s before the
  reverse step,
  finisher; ranked by peak excursion past the amber edge
  normalised by zone width, ratio capped at 1.0 so deliberate
  flood-brinkmanship cannot dominate temperature recovery.
  Brinkmanship without recovery does not qualify. Computed
  from dictionary fields peakTop/minBot/peakBot/peakLoad/
  minLoad/amberEntered/recovered (§7).
  Honest play rarely enters amber (§9), so this award will
  often have no winner — acceptable, no fallback.
- **Closest Matrix** (step-test activity): lowest relative
  Frobenius error ‖K_entered − K_true‖/‖K_true‖ among students
  with valid signs who measured (fallback matrix ineligible).
  Optimum is careful settling and reading — the behaviour §3
  teaches. Award only, no standings points (§3).
- **Best Decoupler** (Heat 3): highest total among finishers
  who measured their own matrix (fallback ineligible). Rewards
  measurement + tuning together; a forged/perfect matrix is
  bounded by the trust residuals (§7) and Closest Matrix
  cross-checks entered values against observed step responses
  in the snapshot.

## 7. Lifecycle, seams, trust (classroom wiring, later build)

Inherits the Unit 100/210 shell rules wholesale (skill
checklist). Transition table — every row is a build requirement:

| event | required behaviour |
|---|---|
| Arm heat/activity | unlocks on student hubs, sets board config, shows connected count with names; does not start clock |
| Start | synchronized countdown from server `startAt`; gated on server-offset readiness; double-start guarded by roundId check (second console loses) |
| End during countdown | cancels; **never snapshots**; students return to standby/hub |
| End early (running) | explicit confirm naming elapsed/excluded; partial record, no awards/standings |
| Auto-end | console at startAt + duration + 3 s drain; visible heat clock; snapshot before `ended` flip |
| Abort running heat | no snapshot, no record; students to hub |
| Void recorded heat | teacher-only, confirm; record marked void, excluded everywhere, never deleted silently |
| Re-run completed heat | teacher chooses **practice** (default; unscored, labelled PRACTICE on every screen/board) or **scored-superseding** (new roundId; previous record superseded, excluded from standings/awards; never best-of-N, no individual restart inside a running heat) — Unit 210 precedent |
| Step-test activity re-run | practice by default; a scored re-measure supersedes the stored matrix only if teacher selects it before Heat 3 |
| Disarm mid-heat | refused while running (abort first); students never stranded without hub link |
| Snapshot failure | blocks re-arm; pending record persisted across console reload; retry **and** abort/void offered |
| Leftover round on console load | banner with adopt/void; auto-end held until resolved |
| Empty/depleted snapshot | confirm shows exclusion count + list before writing |
| Projector | read-only in code: no timers, writes, end/retry/void/export |
| Student reload / background tab | resume by uid + roundId incl. trend history; integrate by elapsed wall time in substeps; gap drawn as gap |
| Parallel tab / cleared storage | tab lock (one active tab per student per round; brief dual-report race is a recorded residual); console latches earliest observed trip per student per round, snapshot honours latch over later reports (resurrection-proof) |
| Direct URL before arm | standby preview, page enforces config state itself |
| Arm out of sequence (e.g. Heat 3 before step test) | console warns naming the skipped step; teacher may confirm (class runs on fallback matrices, labelled) or cancel; arm-wrong-heat corrected by disarm before start, no record |
| Step-test end/timeout | incomplete matrices handled per §3; late joiners get fallback columns; matrix supersession only before Heat 3 starts — after Heat 3, a re-measure is practice and cannot rewrite the matrix Heat 3 ran on |
| Scored re-run aborted / snapshot fails | previous record remains superseded only once the re-run snapshot succeeds; until then it stays live and the console banner says so |
| Second console | arm/end/abort/void/snapshot all roundId-guarded like Start; loser gets a named refusal, never a silent write |
| Countdown | 5 s, controls locked at defaults/start values, schedule disclosed; End during countdown cancels |
| Clock integrity | startAt server epoch authoritative; elapsed anchored monotonically (OS setback gains nothing); roundState flips are convenience signals nothing depends on |
| Roster delete/rename/offline/sign-in failure | delete stops reporting and excludes from snapshot; rename follows roster; offline/sign-in failure shows truthful not-connected status, never silent standby |
| Back button mid-heat | returns to hub view; heat state persists by uid+roundId, re-entry resumes with late-entry rules applied to any gap |
| Heat end | students return to hub; re-arm guards keyed on roundId, once per round |

Snapshot/trust rules: snapshot keyed by roundId, never
overwrites (console + rules); participants only (matching
activity/heat/round, fresh report, playing status); name/code
from roster, never from report; whitelist bounded scalars;
cross-field recomputation at snapshot (score from softIAE
primitives, status/survival coherence), incoherent rows clamped
or excluded with count/reasons to teacher; drain before
snapshot; results readable by roster + teacher only, teacher
write only, `$other` validate false; Reset room warns to export
first. **Client-trusted scoring is an accepted residual** for a
workshop leaderboard, unacceptable for graded assessment; forged
reports/scripted control are bounded (rules ranges, latch, tab
lock, recomputation) not eliminated. Names rendered with
`textContent` only; series capped in reporter and rules.

### Field dictionary (frozen seam contract)

No −1 sentinels anywhere; absent = field omitted + status enum
says why. Types/ranges are rules bounds; every emitted value
incl. ended-no-result reports must validate.

| field | type | units | range | producer → consumers |
|---|---|---|---|---|
| activityId | string | — | "unit300" | console → all |
| heatId | string enum | — | heat1\|heat2\|steptest\|heat3 | console → all |
| roundId | string | — | non-empty, ≤64 | console → all |
| status | string enum | — | STANDBY\|COUNTDOWN\|RUNNING\|FINISHED\|TRIPPED\|PARTIAL | student → board/snapshot |
| tripCause | string enum, omitted if none | — | TOP_HIGH\|BOTTOM_LOW\|BOTTOM_HIGH\|FLOODING\|WEEPING | student → board/snapshot |
| survivedS | number | s | 0–130 (=130 for finishers) | student → snapshot |
| softIaeTop / softIaeBot | number | °C·s | 0–2000 | student → snapshot (score recomputed) |
| rawIaeSum | number | °C·s | 0–4000 | student → tie-break |
| subTop / subBot / total | number | pts | 0–500 / 0–500 / 0–1000; total omitted if TRIPPED or PARTIAL | snapshot-recomputed |
| travelPct | number | % | 0–20000 | student → awards |
| peakLoadPct / minLoadPct | number | % flood | 0–200 | student → awards/board |
| settleS | number, omitted if never | s | 0–130 | student → awards |
| pvTop / pvBot | number | °C | 40–140 | student → board |
| spTop / spBot | number | °C | 70–80 / 100–110 | config → all |
| demR / demS / stemR / stemS | number | % | 0–100 | student → board |
| loadPct | number | % flood | 0–200 | student → board |
| kc301 / ti301 / kc302 / ti302 | number | per §5 | rules bound is union 0–15 / 3–60; heat-conditional range enforced client+snapshot | student → board/snapshot |
| matrixEntered | 4 numbers | °C/% | each −0.45–0.45, signs per §3 | student → snapshot |
| matrixUsed | 4 numbers | °C/% | each −0.45–0.45 | student → snapshot (guardrail audit) |
| matrixSource | string enum | — | MEASURED\|PARTIAL\|FALLBACK, console-derived | console → awards |
| lateEntryS | number | s | 0–130 | console → snapshot |
| seriesTop / seriesBot | number arrays | °C | ≤300 pts each, 0.5 s sampling, gaps as null | student → board |
| startAt / stepAtS / revAtS / durS | number | epoch ms / s | config, teacher-written | console → all (jitter instants readable by auth clients — recorded residual, §8) |
| practice / void / superseded / eligible | boolean | — | console-derived | console → snapshot/board |
| placePoints | number | pts | 0–100 | snapshot-computed |
| peakTop / peakBot / minBot | number | °C | 40–140 | student → awards |
| amberEntered / recovered | boolean | — | purity-phase window §6 | student → awards |
| settledAtEnd | boolean | — | both bands at heat end | student → awards |
| uid / reportTs | string / number | — / epoch ms | freshness ≤5 s at snapshot | student → console |
| stepBaseTop/Bot, stepFinalTop/Bot | number | °C | 40–140, system-captured §3 | student → snapshot |
| stepDeltaU | number | % | exactly 20 per test | system → snapshot |
| matrixOrder | fixed | — | [reflux→top, steam→top, reflux→bottom, steam→bottom] | contract |

Board/hub colours match student screen (PV black, SP red, band
green, scored error pink); status first in board detail line so
TRIPPED is never clamped off the card. Heat identity on board;
honest connection status (right activity/heat/status with names,
boot retry, error callbacks, write timeouts everywhere).

## 8. Degenerate-strategy analysis

Checked in simulation (§9), not just argued:

- **Do nothing:** 339 median (340.8 nominal exact), finisher,
  ranks above trips (accepted, §4) but below cautious honest
  play (585) and ineligible for every award (§6).
- **One valve only:** simulated one-valve thinkers median ~0
  (weeping trips); optimised fixed reflux-only 361 nominal, min
  subscore 0; Both Ends unwinnable.
- **Bang-bang 0/100:** score 0. **Slam both:** floods 100 %,
  rank 63. **Greedy ss+10/+10:** floods 100 %, rank 149 —
  flooding genuinely threatens greedy play (13.8-point margin,
  §1). **Park low 20/20:** weeps 100 %, rank 0 — no safe
  corner.
- **Anticipate the step:** unlocked pre-positioning at purity
  steady-state valves + timed return scores 482 median, below
  typical honest play (594) under the amended schedule; the
  Heat 1 valve lock (§2) is kept regardless. Timed return at
  the disclosed reverse instant is *intended* braking
  anticipation, jitter-robust and available to every honest
  player equally — the spec claims jitter defeats
  pre-positioning only, not reverse anticipation.
- **Compromise-park:** fixed 65/63 after the step + timed
  return at the disclosed reverse (68 s), extra move ignored,
  scores **709 median (710 nominal)** — above typical (594)
  and gamer (675) honest manual play, near the paired default
  (717), below the decoupled default (885). **Density-doc
  discrepancy, reported not hidden:** the schedule-density
  audit quoted park ~594, below typical; that number is
  reproduced only by delaying the return to 98 s (595 nominal),
  not by the spec's park definition (return at reverse). Under
  the implemented schedule the extra move does **not** kill
  the park exploit on score; what excludes park is the award
  gates — it cannot win Fastest Settle (never settle-and-hold
  in the purity phase) or Smoothest (not settled at 75/105 °C
  at heat end, §6). A fully scripted three-move park
  (65/63 → 35/38@68 → 58.5/58.6@98) scores 857 nominal, above
  honest manual play — shared steady-state positions remain a
  recorded trust residual. Heat 3's decoupler still beats park
  at default tuning.
- **Join late / reload / clear storage:** retroactive charge
  caps t = 80 join at 443 (§4; simulated late-join-then-typical
  median 406); uid+roundId resume + trip latch close
  resurrection (§7).
- **Park in the band:** ±0.5 °C band parking is intended
  tolerance; raw-IAE tie-break differentiates.
- **Extreme tuning:** paired corner 220, decoupled corner
  485 (finisher under spec anti-windup) — hanging yourself is
  punished by physics, optimum interior in both structures
  (§5/§9).
- **Skip / fake the step test:** fallback matrix scores 807,
  below sloppy measurement (851), award-ineligible; entered
  gains cross-checked against system-captured ΔT/Δu (§3), so a
  shared/remembered true matrix fails unless actually measured;
  sloppy measurement still playable via guardrails but scores
  below careful measurement (§9).
- **Recorded trust residuals:** jitter instants in auth-readable
  config (honest-play anticipation only); scripted/open-loop
  compromise-park play; shared steady-state valve positions
  across classes (mitigated by lock+jitter, not eliminated);
  client-trusted scoring (§7). Each is bounded, none is claimed
  closed.
- **Brinkmanship awards:** Best Recovery requires return to
  band; Smoothest requires settled at 75/105 + floors §6; Fastest Settle
  requires sustained settle (§6).

## 9. Difficulty calibration

Criteria (written before tuning) and evidence from
`build/simulate.py`, n = 400/strategy stochastic, fixed seeds,
defaults = frozen parameters above. Human model: one cursor
(conservative — keyboard gives two hands), reaction delay after
each step, adjustment interval, move gain/cap, gain-estimation
error, perceived-PV delay + reading error, slider noise,
lapses, wrong-valve confusion; gamer thinks coordinated
(solves both targets, watches load gauge, brakes near flood),
typical/cautious nudge-and-hold (initial feedforward jump, then
incremental paired nudges that hold position — integral human
action, not proportional pull-back).

| criterion | result | verdict |
|---|---|---|
| Typical manual finishes, trip rate ≤ few % | median 594, trips 0 % | pass |
| Gamer > typical > cautious > do-nothing | 675 > 594 > 585 > 339 | pass |
| Cautious not floored, no score floors | p10 528 | pass |
| Paired vs decoupled gap readable (defaults) | 717 vs 885 (gap 168) | pass |
| Decoupled on measured matrix still beats paired default | careful 881 / typical 873 / sloppy 851 | pass |
| Flooding threatens greedy play | ss+10/+10 floods 100 %; slam 100 % | pass |
| Degenerate cannot win | degenerate medians ≤ 482 < cautious 585 (compromise-park 709 excepted, §8) | pass* |
| Tuning optimum interior, corner oscillates | paired best-found 874 (2-D search), corner 220; decoupled opt K_c 0.65–0.8 (886/885), corner 485 | pass |
| Honest trips at approved bounds | 0 % all manual strategies | bounds stand |

Calibration changes from mock values: score constant A = 3.2 and
130 s kept; timing amended 2026-12-28 (reverse 80→68 s, extra
75/105 move at 98 s) and criteria re-checked above (*park
exception, §8). Other changes are the reconciled valve package
(§1), the Heat 1 valve lock (§2), slider ranges (§5), and the
step-test guardrails (§3), each documented where frozen.
Density-audit comparison (paired seeds): typical 610, gamer 693,
cautious 585, paired 717, decoupled-true 885, measured-typical
874, do-nothing 342 — implemented simulation agrees except
typical/gamer ~15 lower (seed/model noise) and park (709 vs
doc ~594, §8 discrepancy).
Step-test settling evidence: reflux +20 record at 45/60/75/90 s
→ bottom 81/90/95/98 % settled; steam +20 → top 88/95/98/99 %
— hence Record enables at 45 s, settled indicator ~76/70 s,
timeout 90 s. Exact-plant record-time matrices (no reading
error, gains to 2 dp) score Heat 3 ≈ 884–888: settling
impatience alone costs almost nothing, and Closest Matrix is
what differentiates care. The 881/873/851 measured populations
are therefore an **assumed-population sensitivity** (uniform
bias −4/−6/−10 % + per-entry sd 5/10/20 % for reading/entry
error), not derived step-test evidence — they bound how bad
measurement error can be before Heat 3 suffers, and even the
sloppy population beats the paired default and the fallback.
AUTO defaults are nominal-instant values; manual medians are
jittered (jitter extremes move paired default by <25 points).

## 10. Decisions recorded and open items

- **Schedule density amendment (2026-12-28, Phase 2C local):**
  76/104 →74/106@10 →76/104@68 reverse →75/105@98 extra; 130 s
  kept, jitter ±4 s ×3. Fastest Settle / Best Recovery windows
  re-pointed to reverse@68 (purity phase 10–68 s); Smoothest
  floors (700/320) kept, settled-at-end now means 75/105 °C.
  Park discrepancy vs density doc recorded in §8. No
  deploy/push; playtest feel still pending.

Recorded 2026-12-27 evening: gain option (a) 74/106 °C, matrix
kept, doubled gains rejected; failure bounds approved as §3
(symmetric 5 s load timers; instant weeping and warn-only
rejected); students measure the matrix (step-test activity §3,
against Muse's reveal lean — user's call, recorded); Heat 2
starts fighting (single-loop IMC, not pre-detuned by λ);
spec + simulation authorized, build/wiring/deploy not.

Open, in order:

1. ~~Visual approval~~ GIVEN 2026-12-27 evening for mock v1
   and the step-test screen mock.
2. Game build + audit per skill checklist (clean-round,
   six viewpoints); live Firebase/browser battery
   before classroom use; board load evidence at 25/50 students.
3. First classroom run instrumentation: Heat 1 trip rate,
   measured-matrix error distribution, Heat 3 score vs matrix
   error — revisit bounds/guardrails only on that evidence.
