# Audit log — Unit 100

## Round 1 (2026-12-27): verifier + six viewpoints
Verifier: 38/40 core checks, 29/31 static pass. Critics: 11 blocker /
44 material / 46 minor pre-dedup, 8/37/grouped after dedup.

### Adjudication
CONFIRMED (fix in round 2): snapshot includes non-participants/stale/
countdown-end bogus record; late-entry/wait-out winning strategy;
snapshot poisoning via forged name/code; snapshot deadlock no abort;
arm navigation suppressed Heat 2+; tank scrolls at 1366×768; phone
valve separated from trend; board big number = rank encoding; deadband
shading shows full not soft IAE; degenerate award optima; fastest
settle excludes ~0; rank encoding survival inversion + tie-break;
standings reward overflow; stale snapshot/no drain; no console clock/
auto-end; heat end doesn't return to hub; demo.html missing (copied);
standby hides preview; schedule/rules undisclosed; jargon unglossed;
hub latest-heat unlabelled + overflowAt field mismatch; trend trace
lost on reload; IAE quadrature boundary bias; frozen series stop
sampling; award windows/rounding; evidence files absent from build
tree (copy simulate.py/results/tests in); board plot colours inverted
vs student screen; detail clamp cuts IAE; greyed contrast; −/+ keyboard;
clock offset readiness; config boot retry; multi-tab/console races
(partial); unbounded writes (rules bounds); console reload countdown
label; readiness/start guards; projector = full console (add projector
mode); results across sessions warning; winner value = rank encoding
shown as Score; contract doc drift (status casing, settleTime −1).

SPEC ERRORS (amend TANK-SPEC.md): §3 trap wording — leaving valve at
previous level's steady state holds starting level, does not overflow;
overflow needs sustained u > 58.6% or late braking. §5 tie-break
wording vs encoding. New clauses: late-entry retroactive error charge
+ award ineligibility after 10 s; award qualifications (finisher +
settled for overshoot/smoothest; recovery = peak ≥95% then back in
band, finisher); standings place-points; snapshot participant/freshness
rules; auto-end; projector mode.

ACCEPTED RESIDUALS (recorded, not defects): client-trusted scoring —
workshop leaderboard, not graded assessment (repo-documented); bounded
by rules field ranges + restore invariants, not eliminated. Deadband
parking 2% below SP scores like on-target — intended tolerance;
winner tie-break by raw IAE differentiates. Identity recovery via
teacher delete+admit (existing system behaviour). Board render cost:
measure in live battery with test mode 25/50 before the day.

## Round 2 (2026-12-27): verifier 60/60 core, 61/63 static; critics
5 critical / 42 major / 34 minor consolidated. Not clean.

CONFIRMED fix round 3: wipe/parallel-tab resurrection (console
overflow-observed latch + tab lock + uid in resume key); countdown-state
auto-end; snapshot overwrite guard + projector read-only; pending
snapshot persistence; empty re-run warning; softIae bound+snapshot;
recovery metric from core (peak>=95 then back in band); early-end
partial record no awards; standings eligibility + no fallback crown;
unregistered play; ended-state fabricated result; shading stops at
freeze; arrow keys after -/+; awards advance to just-ended heat;
registry-failure fallback controls; valve change advances state first;
simulate.py defaults = frozen parameters; hover/disabled contrast;
P&ID signal reroute outside tank; results read roster-only;
randomized step instant (config stepDelay, undisclosed) against
anticipatory bang-bang; instructions visible on hub before arming +
valve!=level explanation; late-entry charge disclosed on screen;
proximity warning >=95% (amber) / rate-of-rise; board heat identity +
clock; connected = right activity/heat/status with names; abort
running heat without snapshot; start dialog names heat, in-flight
guards; leftover-round warning on console load; snapshot exclusion
count/list; multi-console: projector read-only, start transaction-ish
guard via roundId check; offline timeouts on console writes + reporter
status honesty; config listener retry/error callback; series caps in
rules; board fit/zoom in projector, detail clamp, stale contrast,
card keyboard access; aria-live throttling; landscape height query.

AMEND/ACCEPT: do-nothing finisher above overflow (user ranking rule);
client-trusted scores bounded not eliminated; cross-field consistency
checks added at snapshot (rank/status/score coherence, clamp/reject);
identity recovery teacher-mediated; standings place-points linear.

## Round 3: verifier core 75/75, static 94/97 (1 blocker root);
critics 2 critical / 24 major / 38 minor / 10 nit. Not clean.
CONFIRMED fix round 4: recoveryPeak -1 rules/snapshot bound; demo-link
trap (remove from hub); dashed future-SP legend; banner overwrite;
"nothing was changed" false claim; guard reset/signout/delete in live
heat; projector button; error sign SP-PV labelled with unit; overflow
threshold text 58.6%; Best Recovery threshold heat-relative
(peak>=max(80,SP+5) + return); Least Overshoot across all steps;
board red discipline + overflow salience; board auto-fit + fixed
0-100 sparkline scale; tab-lock stable key; report roundId + snapshot
match; finished-state message; awards cards clickable detail;
partial heat not shown Complete on hub; test import path in build/tests.
ACCEPT/AMEND: client-authoritative trust model stated in spec
(workshop leaderboard, not graded; bounds+consistency+latch mitigate);
anticipatory feedforward is intended skill (schedule disclosed,
instant randomized 3-15s); identity first-come claim existing system;
stepDelay readable in config (needed by clients) residual.

## Round 4: verifier PASS all batteries. Critics 1 blocker/46 major/41 minor deduped.
CONFIRMED fix round 5: projector session persistence + visible sign-out;
disarm returns class to hub; projector back to board on arm/start; board
filters current round + counts; snapshot rebuild on retry; stale RUNNING
not converted to finisher (INCOMPLETE); pending roundId check; braking
line in banner; spectator display frozen; abort/partial student banners
truthful (config endKind); board Err = soft error area; hub ended/pending
state; recovery fallback removed; overshoot counted only after each step
instant; settle awards require final in-band; console first-seen latch
for eligibility (wipe-in-10s); recovery threshold finalSP+5; standby
trend height; focus outline; danger pulse contrast; legend collision;
clock offset gates (console start blocked until offset known; student
no mid-heat re-anchor); missing softIae/joinedElapsed ineligible.
AMEND/ACCEPT: brand red in masthead/primary actions vs ISA discipline in
work area; identity/Sybil/flooding existing-system residuals; score floor
and deadband aim-point are designed tolerances; anticipatory feedforward
intended (A3); board legibility auto-fit accepted with zoom override.

## Round 5: verifier core 93/93, static 128/131 (1 major INCOMPLETE>15s);
critics 0 blockers, 24 major, minors. Not clean.
CONFIRMED fix round 6: hold note per current SP leg; hub return-to-heat
pinned; final-second End partial + standings finisher/overflow only;
console writes re-read config guard; timers re-arm on offset; retry
shrink confirm; metrics precision 2dp (level/survived/finalError);
overshoot window 20s after each step; shipped tests updated A4;
finisher promotion requires report t near duration + fresh <=2s;
console latch award-metric extremes (wipe-proof); standings points
normalized to 30; recovery requires final in-band; landscape phone
layout; P&ID labels larger; stale report t-vs-elapsed check;
INCOMPLETE >15s recorded; clock offset gates both sides.
AMEND/ACCEPT: stepDelay readable (A3); single-console results survival
(teacher console is the system of record; projector read-only);
identity/flooding residuals; projector legibility auto-fit + zoom;
deadband aim-point designed tolerance.

## Round 6: verifier PASS (99+140+49). Critics 0 blocker/19 major/33 minor.
CONFIRMED fix round 7: P&ID label clearance; danger % contrast; how-to
open overflow; liquid reaches rim; score/softIae latch (max observed);
auto-end freshness deferral + INCOMPLETE confirm count; roll-call
projector view; beforeunload live-heat guard; valve input disclosure;
offline banner prominent; award definitions student-legible; recovery
excursion only after final step; board softIae field spec amendment;
contract overshoot doc row.
AMEND/ACCEPT A6: anticipatory feedforward dominant play intended;
do-nothing finisher above overflow (user rule); stepDelay readable;
single-console record survival; identity residuals; shading contrast
graphical (labels carry meaning); phone portrait scroll accepted
(Chromebook primary); text-scaling limits.

## Round 7: verifier PASS (105+162+50). Critics 0 blocker/18 major/41 minor.
CONFIRMED fix round 8: lateCharge persisted/restored disclosure; step
window 3-15s + H1 second step disclosed; brake line phase-aware;
recovery threshold not singled on tank screen; void-pending clears
roundId/endKind voided hub+tank truthful; abort preserves trend;
LT plain field circle + solid tap; banner stacking no overlap;
SP preview contrast; hub pill wraps phone; reporter latest-wins
(no ack blocking); mergePoints cumulative cap; leftover re-evaluate
on offset; resumed clock reconcile; first-seen unrounded; signal
arrowheads; pending persistence failure visible.
AMEND/ACCEPT A7: recovery farming cost accepted (award for daring
recovery, score price disclosed); ISA minor symbology beyond LT;
phone landscape schematic small (Chromebook primary); queued console
write residual (Firebase semantics); identity residuals.

## Round 8: verifier core116/static180/181 (track-click disclosure minor).
Critics 1 blocker/9 major/32 minor. NOTE tank.html changed mid-audit
by parallel visual-clearance work; freeze build during round 9 audit.
CONFIRMED fix round 9: chooseHeat guarded re-read + Start heat/armId
check; hub copies endKind; confirm dialogs recompute elapsed/early;
auto-end depleted confirm incl INCOMPLETE majority; two-console
snapshot exists = success not pending; metrics unrounded comparison
(2dp+); recovery excursion must cross threshold after final step;
SR live PV/SP/score throttled + proximity announce; focus placement
transitions; stale terminal reports roundId required for latch/
snapshot; track-click disclosure restored.
AMEND/ACCEPT: award tie-breaks disclosed in hub; minor symbology.

## User playtest 2026-12-27: WAY too easy for video-game kids, nobody
will overflow. Difficulty recalibration required: faster dynamics +
valve lag, fast-reaction human model. Spec change pending user retest.

## Round 9: verifier PASS 118+190+50. Critics 0 blocker/22 major/44 minor.
CONFIRMED fix round 10: endHeat timeout catch/reset; void deletes
landed results record; void recorded clears config roundId; brake
instruction rate-aware; recovery crossing disclosed hub; SR SP-change
announce immediate; focus preservation awards/hub; board detail
scroll/focus; first-seen latch ignores STANDBY; disarm returns tank
students; arm clears stale board keys.
AMEND/ACCEPT: practice touch = Heat1 learnable + practice playable;
award sweep/smoothest single-move optima accepted; flooding/identity
residuals; LT tap symbology minor; calibration superseded by v2
recalibration pending user approval.

## Round 10: verifier PASS 118+203+50. Critics 1 blocker/37 major/~40 minor.
CONFIRMED fix round 11: B1 boot race identity/config resume; in-flight
action cross-guards; void/reset serialize End; unknown activity
operator recovery controls; leftover pending honesty; export includes
pending; heat write failure revert; valveTravel clamp rules cap;
roundId-less RUNNING no latch; latch rescan on roster arrival;
cross-field consistency checks; phone readout clipping; hub row SR;
login labels; SP step visual flash; holding marker on valve scale;
own metrics on end banner; load-error truthful.
AMEND/ACCEPT: practice/coaching/difficulty pending v2 approval;
flooding/identity/clock/tab-lock residuals; standings normalization
accepted; award sweep accepted A7.

## Round 11: verifier PASS 120+226+50. Critics 0 blocker/13 major/~33 minor.
CONFIRMED fix round 12: brake line distance-aware hysteresis; auto-end
re-arm after recovery actions; failed early End partial recompute;
projector sign-out confined/warned; disabled buttons visible;
phone landscape coaching wraps; auto-return cancels on interaction +
announced; reporter stop cancels queued; first-seen floors late
charge inside 10s; smoothest quality floor (score>=500? settle
within duration-20); recovery farm forfeits settle/overshoot awards
if excursion after window.
AMEND/ACCEPT: bang-bang optimum/feedforward A3/A6; flooding residual.

## Round 12: verifier PASS 120+239+50. Critics 0 blocker/8 major/17 minor.
CONFIRMED fix round 13: A8 spec; smoothest settle origin; forfeit any
qualifying recovery; test-mode roundId seeding; projector auto-fit
card width; SR coaching announcements; clock offset listener early +
re-anchor before start; countdown sighting records presence, first-seen
charge floor only >10s eligibility (not honest delay score floor);
restore h=100 overflow.
AMEND/ACCEPT: flooding residual.

## Round 13: verifier PASS 121+246+50. Critics 0 blocker/25 major/36 minor.
CONFIRMED fix round 14: recoveryAfterWindow latch only qualifying
excursion; late charge disclosed hub pinned; standby hub return warns
auto-nav; leftover decline no-op; enteredRound cleared re-arm;
dialog lock excludes rename/prompt, auto-end not blocked by dialogs;
unknown duration End partial; standby banner no clip 1366x768;
latch wall-clock coherence (elapsed check); first-seen uses report t;
clock fallback wait longer/reanchor if offset arrives before step;
recovery score floor >=300; smoothest final rate near steady.
AMEND/ACCEPT: multi-console/queued writes/flooding/tab-lock device
residuals; standings pricing; bang-bang/HOLD marker design;
projector legibility/zoom limits.

## Round 14: verifier PASS 121+258+50. Critics 1 blocker/16 major/25 minor.
CONFIRMED fix round 15: excludedCount cap 1000 + roster cap rules;
A9 gates disclosed; settle/overshoot score floor 300; console actions
gated offline; identity switch/not-me; INCOMPLETE disclosed hub;
SR brake assertive; latch persistence throttle.
AMEND/ACCEPT: bang-bang/no-lag teaching (v2 lag pending approval);
flooding rate residual; projector legibility; phone landscape trend.

## Round 15: verifier PASS 121+269+50. Critics 0 blocker/6 major/25 minor;
student-cold CLEAN.
CONFIRMED fix round 16: leftover Dismiss does not auto-snapshot;
overflowed score labelled frozen-at-overflow / capped display;
rename editor layout; startAt freshness bound rules.
AMEND/ACCEPT: write-rate flooding + Sybil joining-open residuals
(teacher roll-call/delete recovery, roster cap 60).

## Round 16: verifier PASS 121+280+50. Critics 0/13/26, build NOT frozen
(parallel Unit 200 landed mid-audit; PI panel out of Unit 100 scope).
CONFIRMED fix round 17: brake coaching later (ETA<2.5s/within 3pts);
feedforward allowed text; join load timeout error; brake/late text
no clip 1366x768; Start late-landing reissue countdown; auto-end
defer after modal dialog; suspend wall-clock check.
AMEND/ACCEPT: queued config writes, Heat1 open-loop smoothest,
offline-at-buzzer INCOMPLETE, zoom trend collapse.

## Round 17: verifier PASS 121+293+50. Critics 0/7/20.
CONFIRMED fix round 18: void/abort re-read after confirm, abort
past buzzer refused; ineligible marker top list/results/own place;
trend dead-zone 541-650px height compact rules; clock offset
re-anchor on reconnect integrating gap; brake cue ETA<1.5/within2.
NOTE: §8 calibration superseded by user playtest, v2 difficulty
approval pending - do not re-litigate until user verdict.

## Round 18: verifier PASS 121+300+50. Critics 0/13/35.
CONFIRMED fix round 19: standby trend/schematic not collapse;
phone landscape alerts legible; 320px no h-overflow; snapshot
rebuild delayed after dialog for queued reports; pending retry
status-shrink guard; reporter offline gate (no queued replay);
smoothest final valve within 5; identity code explained.
AMEND/ACCEPT: calibration/bang-bang/HOLD pending v2 difficulty
verdict; identity reclaim = teacher delete+readmit (standings
split accepted); projector legibility floor warning only.

## Round 19: verifier PASS 121+310+50. Critics 1 blocker/17/24.
CONFIRMED fix round 20: worst banner stack trend reserve >=80px
1366x768 no scroll; finishEnd round-identity recheck; metric latch
time coherence; projector never persists latches; pre-rise coaching
rate-aware; startAt freshness now-120s.
AMEND/ACCEPT: wipe mulligan <=10s, Heat3 constant smoothest,
two-console TOCTOU, projector legibility, forced-colors.

## Round 20: verifier PASS 121+324+50. Critics 0/10/50.
CONFIRMED fix round 21: name-taken message instructor re-admit route;
abort/void dialogs name elapsed/counts; export results fresh read;
phone landscape alerts trend/readouts reserve.
AMEND/ACCEPT A14: deadband parking optimum, award quantities
hub-disclosed only, console session persistence, 200% zoom stack,
calibration/coaching pending v2.

## Round 21: verifier PASS 121+330+50 (1 minor PV % clip). Critics 1/7/25.
CONFIRMED fix round 22: 761-999px width trend reserve/no overlap;
feedforward coaching only within 8s of disclosed step; reporter
history re-adopt on takeover + decouple history failure backoff;
Reset confirm counts; hub prefers latest non-partial result.
AMEND/ACCEPT: trend share/P&ID label size below Chromebook width,
calibration pending v2.

## Round 22: verifier PASS 121+338+50. Critics 0/8/36.
CONFIRMED fix round 23: valve thumb sync on late entry/reload;
Home/End/Page keys guarded/documented; console load watchdog;
phone landscape single-alert trend reserve.
AMEND/ACCEPT A15: award tie diversity, eligibility cliff,
standings field-size, phone portrait scroll co-visibility.

## Round 23: verifier PASS 121+345+50. Critics 0/8/33.
CONFIRMED fix round 24: winner criterion all-overflow disclosure;
ghost board after abort/void/disarm; recovery disarm confirm;
late-entry charge recomputed when offset arrives; reporter stop
clears wantRun (no reconnect bypass).
AMEND/ACCEPT A16: standings categorical gap, secondary viewport
trend/banner compression.

## Round 24: verifier PASS 121+352+50. Critics 0/13/24.
CONFIRMED fix round 25: auto-end decline no modal re-prompt;
all-terminal early End full record; admit-one disabled while
joining open; standby/countdown tablet trend reserve; PV readout
occlusion 541-700 band; provisional entry not reported until
offset known; console latches gated on offset known.
AMEND/ACCEPT A17: recovery farming Heat3, Sybil post-snapshot,
arm/disarm unconfirmed, P&ID label size banner states.
NOTE standing standard (memory 2026-12-27): Heat1 instant valve,
then real valve deadtime+lag+slew - pending playtest/calibration,
not yet implemented Unit100.

## Round 25: verifier PASS 121+365+50. Critics 1/6/25.
CONFIRMED fix round 26: visual breakpoint hole 1000-1150 alert
stack; snapshot terminal coherence vs elapsed; Start reissue
only before startAt; presence preserves eligibility.
AMEND A18: all-terminal early End full record (disclose hub).
ACCEPT: feedforward coaching differentiation, worst-stack trend
91px primary.

## Round 26: verifier PASS 121+379+50. Critics 0/8/32.
CONFIRMED fix round 27: hub activities/result above fold;
tank late text present-early exception; console toolbar gated
until state loaded; plain overflow banner no clip; presentEarly
from console sighting time not client clock; storage prune.
AMEND/ACCEPT A19: skewed fallback terminal, standby banner
scroll secondary viewports.

## Round 27: verifier PASS 121+390+50. Critics 0/19/34.
CONFIRMED fix round 28: Arm refuses over armed/unknown;
first-seen floor from console elapsed; trend annotation labels
not crossed by lines; phone-landscape alert stack no clip.
AMEND/ACCEPT A20: coaching precision, pending per-browser,
stale confirms, tab-lock eventual, latch persistence, SR stale,
text-spacing, keyboard hijack, roll-call presence wording.

## Round 28: verifier PASS 121+400+50. Critics 0/15/34.
CONFIRMED fix round 29: locked standby banner overflow;
leftover banner revalidated/hidden on round change; award
coherence peak<100, settle<=duration.
AMEND/ACCEPT A21: coaching direction edges, metrics display,
spectator preview, load-gate scope, grant transient, joining
stale, manual End clock, provisional exclusion, registry latch,
queued snapshot resurrection.

## Round 29: verifier PASS 121+418+50. Critics 0/6/27.
CONFIRMED fix round 30: visual band 761-1024x541-700 valve/HOLD
visible no scroll/clip.
AMEND A22: presentEarly eligibility ratified; instant valve is
Heat1 scaffold per standing standard, real valve from Unit110;
plant/scoring bang-bang accepted Unit100; wall-clock jump residual.

## Round 30: verifier PASS 121+421+50. Critics 0/6/23.
CONFIRMED fix round 31: standings coherence peak<100;
missing softIae/joinedElapsed rank0/excluded; overflow stack
1093x614 & 844x390 readouts visible; Unit100 controls above
fold 1366x768 console.
AMEND/ACCEPT A23: rules access pre-arm, stale toolbar export.

## Round 31: verifier PASS 121+434+50. Critics 0/4/24.
CONFIRMED fix round 32: standby offline prominent truthful;
delete/rename post-snapshot disclosure.
AMEND/ACCEPT A24: 200% zoom occlusion, text-spacing trend.

## Round 32: verifier PASS 121+445+50. Critics 0/8/31.
CONFIRMED fix round 33: terminal offline wording; post-buzzer
entry not eligible finisher; metric latch integral time bound;
abort count fresh+countdown.
AMEND/ACCEPT A25: wipe rescue, no-activity config, storage fail.

## Round 33: verifier PASS 127+459+50. Critics 0/6/32.
CONFIRMED fix round 34: HOLD legend visible; leftover armed
visible Roll Call; Activities phone no h-overflow; stale
terminal reports accepted when roundId+coherent.
AMEND/ACCEPT A26: clock time-base, calibration aids.

## Round 34: verifier PASS 127+470+50, process CLEAN. Critics 0/7/17.
CONFIRMED fix round 35: near-rim peak cap below 100; latch
whitelist fields only; projector hides identity codes;
projector awards not switch during live heat.
AMEND A27: stale terminal snapshot ratified; mid-heat join
disclosure, armed visibility off Roll Call accepted.

## Round 35: verifier PASS 130+480+50, process+scoring CLEAN.
Critics 0/1/12. CONFIRMED fix round 36: clamp iae/softIae
emissions to rules bound. AMEND A28 minors accepted.

## Round 36: verifier PASS 134+482+50. Critics 0/2/16.
CONFIRMED fix round 37: terminal board cards never dimmed/
no-signal. AMEND A29: rules availability, minors accepted.

## Round 37: verifier PASS 134+484+50, scoring CLEAN.
Critics 0/2/19. CONFIRMED fix round 38: hub overshoot
clarifier accurate; HOLD tick aligns thumb centre.
AMEND A30: provisional offset-never, minors accepted.

## Round 38: verifier PASS 134+486+50, process CLEAN.
Critics 0/0/15 minors. AMEND A31 all accepted residuals.

## Round 39: student+scoring CLEAN. Critics 0/5/13.
CONFIRMED fix round 40: brake latch clears on SP step;
trend annotations no overlap 1366.
AMEND A32: focus mgmt, latch poison, face-impossible accepted.

## Round 40: verifier PASS 134+489+50, process+scoring CLEAN.
Critics 0/1/10. CONFIRMED fix round 41: offset known only
after connected delivery, tank+console. AMEND A33 minors.

## Round 41: verifier PASS 134+492+50. Critics 0/2/22.
CONFIRMED fix round 42: startAt freshness now-15s;
timing coherence settle/survived vs joined/report clock.
AMEND A34 minors accepted.

## Round 42: verifier PASS 134+495+50, process CLEAN.
Critics 0/5/15. CONFIRMED fix round 43: projector awards
on ended; console offset non-number guard; missing level
demote. AMEND A35 corrupted-save majors/minors accepted.

## Round 43: verifier PASS 134+498+50, process CLEAN.
Critics 0/2/16. CONFIRMED fix round 44: terminal latch
integral time bound; tab-lock timestamp validity.
AMEND A36 minors accepted.

## Round 44: verifier PASS 134+501+50, scoring+visual CLEAN.
Critics 0/0/12 minors. AMEND A37 all accepted.

## Round 45: critics 0/0/12 minors, scoring+visual CLEAN.
AMEND A38 minors accepted. Checkpoint reported to user:
0 majors rounds 44-45; pending v2 verdict + live battery.

## v2 difficulty fold-in approved by user 2026-12-27 22:29 EST.

## Round 46 v2: verifier PASS 144+512+55. Critics 0/8/21.
CONFIRMED fix r47: late-charge points x1.7, lag wording
honest tau, valve-head no wrap/trend restore, metric latch
alpha10, test-mode toolbar gate, sign-in recovery retry,
teacher error truthfulness/visibility, landed-record notice.
AMEND A40 minors accepted.

## Round 47: verifier PASS 144+523+55. Critics 0/1/14.
CONFIRMED fix r48: sign-in retry student state, projector
toolbar JS guard, shrink-retry stale RUNNING re-judge.
AMEND A41 minors accepted; Heat1 second step 35s recorded.

## Round 48: verifier PASS 144+527+55, teacher/scoring/visual CLEAN.
Critics 0/3/10. CONFIRMED fix r49 brake ETA, feedforward
window, preview-ended fabrication. AMEND A42 minors.

## Round 49: verifier PASS 144+533+55 scoring/visual CLEAN.
Critics 0/2/15. CONFIRMED fix r50 projector awards fit,
queued destructive write guard, Heat1 OP sync. AMEND A43.

## Round 50: verifier PASS 144+538+55 student CLEAN.
Critics 0/3/18. CONFIRMED fix r51 late-offset double
integration, console name truncation, readout clip.
AMEND A44 minors.
