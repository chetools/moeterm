# MoeTerm Unit 100 — Live Battery Checklist

Local checks done 2026-12-28 (stubbed Firebase, 1366×768): shipped
tests 55/55; hub, console `?test=30`, tank standby, tank Heat 3
running all render, zero page errors, tank document-exact no scroll.
Screenshots: `verify/live-battery/`. Everything below needs the live
Firebase project and your teacher sign-in. Do in order; stop at
first failure and note step number + what you saw.

## 0. Decisions before touching live (yours) — DONE 2026-12-28
- [x] Deploy approved and executed: rules released 14:30:50Z,
      Pages production deployment 9b530319-bef1-41b0-aa06-db0c1e44c75f
      (moeterm.stemunleashed.org), served bytes verified, Unit 200
      locked. See DEPLOY-PREP.md attempt 2. No billing prompt.
- [ ] Confirm moeterm.stemunleashed.org is in Firebase Auth
      authorized domains (console-only) if teacher sign-in fails.

## 1. Rules smoke (Firebase console, Rules Playground or live)
- [ ] Student write to own data node with valveCmd=50 accepted;
      valveCmd=150 rejected. Pass: accept/reject as stated.
- [ ] Student write to results/ rejected; teacher create accepted,
      overwrite of existing result rejected.
- [ ] Config startAt >15 s in past rejected.

## 2. Join → hub (one student laptop + console)
- [ ] Console: sign in, Open joining. Student joins with a name.
      Pass: name+code on Roll Call, hub shows Unit 100 LOCKED.
- [ ] Duplicate name variant (spaces/case) rejected. Lock roster.
      Pass: late join refused; Admit one admits exactly one.

## 3. Arm → standby → countdown → Heat 1
- [ ] Activities: Arm Unit 100 Heat 1. Pass: student auto-navigates
      to standby, controls locked, lag warning for Heat 2 visible.
- [ ] Start. Pass: 5 s countdown synced both screens, valve unlocks
      at zero, step to 45% at 3–15 s, 62% at 35 s, ends 75 s.
- [ ] Live Board card updates ~2 Hz, rank/score sane, status first.

## 4. Overflow + finish + awards
- [ ] Heat 3 (or Heat 2): one student full valve to overflow.
      Pass: heat ends for them only, card stays bright OVERFLOW,
      others keep playing; auto-end at duration+3 s.
- [ ] Awards view + projector wall auto-switch at heat end.
      Pass: winner + 4 award cards fit wall, no identity codes shown.
- [ ] Hub shows result; standings points present. Export Results
      downloads JSON with the record.

## 5. Reload / reconnect
- [ ] Mid-heat student reload: resumes same heat/level/score.
- [ ] Student Wi-Fi off 30 s mid-heat, back on: offline banner,
      then reporting resumes, no reload needed.
- [ ] Second tab same student: spectator, controls locked.

## 6. Projector + scale
- [ ] Projector mode on wall machine: read-only (no Arm/Start/
      Reset effect), codes hidden, Awards fit 1366×768.
- [ ] `roster.html?test=30` then `?test=50`: board auto-fits,
      no errors, console responsive. (Local test=30 already PASS;
      repeat live for board cost with real reports if possible.)
- [ ] School network: Firebase hosts reachable from student VLAN
      (readiness page green). Highest environmental risk.

## 7. Cleanup
- [ ] Void test heat if recorded; Reset room only after Export.
      Pass: standings cleared, joining closed, epoch advanced.

Known accepted residuals at battery time: audit round 50 majors
(late-offset double integration, console name truncation, readout
clip at secondary widths) — user directed ignore 2026-12-28.
Hub still lists "Unit 300 Jacketed Reactor — Cascade" (stale
registry text; blending/distillation superseded it) — cosmetic,
fix at wiring.

## Local fix pending deploy approval (2026-12-28, NOT deployed)
Live Heat 1 finished/recorded (Battery Test, 826). User flagged
board-card hierarchy: name truncated ("Ba…"), code too prominent,
traces unlabelled. Fixed locally in build/roster.html only:
name wraps 2 lines (long names shrink a step), identity code
~10px under name (still hidden on projector), Details under
score, trace narrowed to 190x30 with "— PV · — SP" legend
(dual plot), duplicate score/error-area removed from card meta,
original colours kept. Card Details rewritten in plain language:
"How the score works" box (1000 start, ±2% band free,
1.7 points per % beyond band per second, worked line with the
student's own error area; overflow freeze/survival ranking),
every field labelled+explained, internal fields hidden.
Verified: core 55/55, PI 61/61, static 0 fail; test=30 dual
board + projector 1366x768 Chromium+Firefox, projector grid
fits (bottom 639/768), narrow 340px column names unclipped,
Details finished+overflow rendered/inspected.
Screenshots: verify/board-card-20261228/.
roster.html sha256 3c1bbbec8d41a6c5fe8f5c44543e1d28ff3ed5d04185759cef6a9d004cfc23ef
Deploy requires separate user go; live site still has old card.

## Local batch pending deploy (2026-12-28, NOT deployed)
Batched with board-card fix above, same deploy go:
1. No steady-state valve indication (user: HOLD marker makes it
   too easy): HOLD marker/legend + numeric holding-valve text
   removed from tank.html (how-to, coaching, screen-reader),
   hub how-to in index.html ("Find the holding setting
   yourself"), Unit 110 practice (45% valve disclosures).
   Units 210/300 had none (builders checked). Generic brake/trim
   coaching remains; holding position internal only (coaching
   triggers, Smoothest gate; hub wording generic). PI bias in
   Unit 200 OP=bias+P+I kept (controller structure) — flagged:
   numeric bias equals steady-state valve at initial SP.
   Difficulty was calibrated aided-interface; score impact is a
   playtest item, heats NOT recalibrated. Spec Amendment A45.
2. Start Heat confirmation modal removed (user: just start it):
   warnings (no/few connected, joining open, re-run) now a
   non-blocking notice after the start write. Hard guards kept
   (projector/armed/in-flight/pending snapshot/server offset/
   multi-window fresh-config re-read). Other confirms unchanged.
3. ROSTER_CAP 60 -> 500: reconnect-duplicate headroom, circuit
   breaker not class-size limit; gates only Open joining/Admit
   one. Rules count caps already dropped; counter backlogged.
   ACTIVITY-INTERFACE.md + TANK-SPEC.md corrected.
Verified: core 55/55, PI 61/61, static 0 fail; tank
standby+Heat3 running, hub how-to, console Activities at
1366x768 Chromium+Firefox, no HOLD, no scroll on tank, zero
page errors. Screenshots: verify/nohold-20261228/.
4. Projector Awards auto-fit scroll jump (live defect): fit math
   now document coordinates (rect + scrollY) in awards + board/
   roll-call branches, synchronous fixed-point loop (no rAF
   step-down), scrollbar-gutter stable. Zoom label "Wall 100%".
   Awards tools note: "Activities and Export are on the teacher
   console."
5. Projector view wall toggle (teacher laptop drives projector):
   console button toggles body.wall in same tab/session (toolbar/
   Activities/Export/danger/codes hidden, auto-fit, "Teacher
   console" returns restoring view+zoom). WALL is display-only
   (wallView()); action guards stay keyed on confined PROJECTOR,
   so auto-end/snapshot/latches keep running in wall. Confined
   ?projector=1 stays for a separate wall machine; its "Teacher
   console ↗" opens roster.html without the param in a new tab.
Verified: core 55/55, PI 61/61, static 554 pass 0 fail;
test=30 projector awards scrolled to bottom >2 s through
periodic renders: zoom/scrollHeight/scrollY unchanged both
engines (Chromium 85%, Firefox 85%); console arm/start -> wall
mid-heat -> auto-end+snapshot fired in wall -> return restored
Activities + Export + codes. Screenshots/results:
verify/autofit-scroll-20261228/.
Hashes: roster.html b066e998ca20f69ef513b329d06367dfd8d590ad14f70e3bdd5e0a230abf9dfc
tank.html cc64098f8d5dc04fb1cbc751be10ad4aaf271f5c2ddc31ea359d72ae9a0dd98e
index.html db461f98f0d0aeececcac1f7ad7b81eb8c619116c577a55ab1af256a99463ead
unit110.html 623ed8c7a2f67a94fb9d8d1024579ba9f18024342becafedbb726f4148d7a266
Deploy requires separate user go; live site unchanged.
6. Succinct teacher-voice how-to (tank 283->117 words, hub
   1431->698, Unit 110 99->64; coaching <=~20 words; word ceilings
   in static checks). Heat->Round display rename everywhere
   user-facing (tank/index/roster/pi-tuning/activities, Units
   110/210/300 + builders; internal heat fields untouched).
   Priority bug fix: trend history gap after reload backfilled
   (advanceWithHistory 0.1 s steps) + spectator tab mirrors
   active tab read-only; root cause was reload-gap single-jump
   append + frozen spectator, not clock-offset double-integration
   (that major remains unproven/unfixed). Export CSV beside
   Export Results (RFC4180, BOM). REPLAY: traces [t,pv,sp,cmd,
   stem] 2 Hz in snapshot record.traces (<=200 pts, ~3.5 KB per
   75 s student-round, ~175 KB at 50 students), Replay button per
   awards row, panel with trend/error shading/valve ghost/
   readouts/play-pause/scrub/0.5-1-2x, works in wall (codes
   hidden), JSON export includes traces, "Open replay file"
   imports export offline, old exports show "No trace recorded".
   **RULES DEPLOY REQUIRED with this batch** (new traces node;
   rules JSON valid, no numChildren) — rules first, then Pages,
   merged tree only. Pre-mortem: verify/PREMORTEM.md.
Verified: core 55/55, PI 61/61, static 562 pass 0 fail;
classroom battery verify/classroom_battery.py 42/42 Chromium+
Firefox (console lifecycle, CSV/JSON parse, replay scrub/play,
export traces, import round-trip, old-format graceful, wall,
tank reload/spectator/history invariants). Screenshots:
verify/howto-succinct-20261228/ (incl. battery-*-replay.png).
Hashes: tank 0a3e83d206ad09f4235fdc327602a43eca59675721bdd6aad412e457e0a5c81a
index 764b3d84d2b158f706bba31728dfe5c1e0e8fee39c0114e1e76a26ef91eb90ae
roster 7fcd7a14e51db0508d327bac78daf266617167f602ab392d9c5f9db2bceba38e
pi-tuning f6ec465eba06963738f55f71efbb10f7ddd44fcd8db7d3396a98c69f0ad03af4
activities ee137e517c22b1be60cdc3cfbe1cc937adf193a89b54c7adedd879143aa9c60b
rules f9d4c3f923b6a3606883911332a9b47cf935fedf72d9ee863bfbf58fc8fb94d2
unit110 7dcebb0f35c5d72c8a6c388693ba550aa21de252d86ab90e987ac3cf354730dd
unit210 012cedd609914f87b17af0b10869ee4b4dad4cfa3aa35f79b655ba0fb27fba6d
unit300 0b64fa0b38e906cd459e857df881ff4611753e948988fbfdfdca2ec208eb034c
Deploy requires separate user go; live site unchanged.

## Batch DEPLOYED 2026-12-28 (user go 10:44 EST)
Rules released 15:46Z (f9d4c3f9…), Pages production deployment
5d02b3e7-e815-4398-8f64-205fffd4a960 at 15:46:51Z, served bytes
hash-verified on moeterm.stemunleashed.org (index/tank/roster/
activities/pi-tuning/readiness/demo + /api/ping ok), Unit 200
still locked COMING LATER. Rollback: Pages 9b530319… + rules
b91afda8… (rules-live-before-batch2.json on nvidia4060; Pages
first, then rules). Detail: DEPLOY-PREP.md. Export + spectator
battery items confirmed by user; cleanup (Reset room) and live
re-check of new batch still open.

## Local batch pending deploy (2026-12-28 tracks A-D + flicker/reset, NOT deployed)
Integration verified locally only; no deploy, no live writes.
1. Stem shading (demand vs actual stem) on tank, Unit 110,
   Units 210/300 valve sliders and PI AUTO OP bar: fill to stem,
   hatched gap demand<->stem, stem tick, single OP number = stem,
   aria carries both. Geometry asserted <=2px both engines
   (verify/stemshade_geometry.py, stemshade_geometry_210300.py;
   crops/full shots in verify/stemshade-20261228/).
2. Multi-student replay: Replay round defaults top 3, picker
   lists all 30, cap 5 enforced, Award winners / Clear / Top 3,
   no-trace students labelled, compact no-trace stage, import
   defaults to newest trace-bearing round, wall-safe (no codes).
   verify/replay_multi_check.py 44/44.
3. Layout stability (flicker): Activities two fixed control rows,
   fixed-width timer/connected/pill slots, reserved button/banner
   space; boxes stable <=1px across locked/arm/countdown/running/
   ticks/end/disarm, board, awards, hub, tank.
   verify/layout_stability_check.py 78/78. Intentional-shift
   exceptions documented in verify/PREMORTEM.md.
4. No dead buttons: gated console buttons are aria-disabled via
   gateButton(), never disabled; a click always shows the exact
   reason (loading pieces / action holding the lock + elapsed).
   verify/button_clickthrough_check.py 116/116 (real clicks,
   incl. Reset dialog->confirm->cleared and both dead scenarios).
5. Reset hardening: pending snapshot carries roomEpoch
   (freshRoomEpoch captured before persist; retry rebuilds keep
   it); stale pending after Reset/joining-reopen discharges
   loudly instead of resurrecting results; snapshot + ended-flip
   writes are epoch-guarded root updates (rules reject queued
   writes after an epoch advance). verify/reset_check.py 32/32.
6. Schedule-density simulation ONLY (verify/SCHEDULE-DENSITY.md,
   verify/schedule_density/): denser schedules proposed for
   100/110/200, mostly rejected for 210/300 manual; nothing
   implemented, awaiting parent/user verdict. Not a deploy item.
7. Integration fixes: verify/static-checks.py pins updated for
   epoch-guarded pending/results writes, gateButton admit/adopt,
   Round rename, reserved brake-line height (573 pass 0 fail).
   verify/classroom_battery.py extended inline (Activities text
   no "Heat", Activities boxes <=1px arm/start/tick, multi-replay
   top3/cap5, Reset real-click cleared+banners gone; deep checks
   remain the standalone scripts above): 56/56 both engines.
   Battery caught one defect: saved trend history t rounded to
   0.1 s could duplicate (points >=0.09 s apart, same bucket);
   tank.html saveLocal now dedupes by rounded t and loadLocal
   keeps strictly-increasing only. Tank hash below is post-fix
   (pre-fix integration hash was 94ccabe8...).
Verified full suite 2026-12-28: core 55/55, PI 61/61,
static 573 pass 0 fail, classroom_battery 56/56,
stemshade_geometry 132 ok ALL PASS, stemshade_geometry_210300
ALL PASS (tol 2px), replay_multi 44/44, reset 32/32,
layout_stability 78/78, button_clickthrough 116/116,
Unit 110 core 6/6, Unit 210 core 11/11, Unit 300 core 40/40.
Screenshots: verify/stemshade-20261228/ (stemshade crops
tank/unit110 opening+closing both engines, replay-multi both,
activities-running both, replay-notrace both, reset-verified
both).
Hashes (full sha256):
tank.html 2f18d6373a3d688e3c30e078f9609dfb3cccd496dde2917cb6ecd734e1918869
roster.html e0f38dc4ff84a7cf8edd76729705155886b26897d5968a075d6deb72df79ee9b
index.html 6f411211ef3cdb80b64daf924362b5ae3c809c362f6dff3cda5084687555a0d1
pi-tuning.html 4ddd3d7ab32c326857ba60223af150d3be9e6e77ad479734a4e211e11650d315
activities.js ee137e517c22b1be60cdc3cfbe1cc937adf193a89b54c7adedd879143aa9c60b
unit110.html 20058edb9c5cf1aa87aa05ba4ccd30c5bc1f1f51b9248b8eeb4ec641b6e68f5d
unit210.html 52a4d171c5ebe7e172580968f91fff2d189cc572bd13bc66f114bc35c98bf832
unit300.html 40ec055f56d011c23cdfbffac9a2cb796c558ced0fa33f4555144a849012a783
rules f9d4c3f923b6a3606883911332a9b47cf935fedf72d9ee863bfbf58fc8fb94d2
Deploy needs: **Pages only.** Rules file hash f9d4c3f9... is
identical to the deployed rules (released 15:46Z, see batch
above) — rules unchanged this batch, no rules deploy needed.
Merged tree only, separate user go; live site unchanged.

## Phase 3 schedule batch DEPLOYED 2026-12-28 (user go)
Denser schedules + awards chips/History deployed Pages-only:
production deployment c23e6071-f9a4-4ed0-8c04-e8332507b736 at
2026-12-28T17:28Z, served bytes hash-verified 17:29Z (index
e188c6fb…, tank 8ea5d149…, roster e06c46a4…, activities
f06e10bf…, pi-tuning 9c3e64b7…, tank-core b3a19bef…,
/api/ping ok), Unit 200 still locked, rules unchanged
(f9d4c3f9…). Calibration: Unit 100 typical 848/644/705,
Unit 200 autotune 1643. Preflight core 64/64, PI 65/65,
static 574/0. Rollback: Pages c1f49153-725f-4446-8cb4-431a44200eaa.
Detail: DEPLOY-PREP.md Phase 3. Live re-check still open:
play a denser round (peak then down-move), awards chips
(`100·R1`) + History with real records, hard-refresh if a
browser cached old tank-core.js (JS max-age 4 h on custom
domain). Units 110/210/300 remain practice-only, not shipped.

## v3.1.8 live re-check (2026-12-28)
Hard-refresh console; masthead corner should read v3.1.8.
Reset room now opens an in-page panel naming live counts —
"Reset everything" clears + verifies, Cancel/Esc changes
nothing. Awards caption appears once.

## v3.1.10 / v3.2.0 checks (2026-12-28)
- v3.1.10 live: hard-refresh console, stamp v3.1.10. Reset room,
  confirm banner stays gone after reload and with a second stale
  console tab open. Replay valve bars show single OP % only.
- v3.2.0 (not deployed): Unit 110 reveal armed R1, measured
  HV-102 R1/R2, NO INDICATION R3, awards chips 110·R1..R3,
  Fastest Recovery card, CSV/JSON include 110.
- Recovery audit 2026-12-28 ~13:52 EST: live still v3.1.11
  (110 locked); local v3.2.0 = live + 110 wiring only (roster
  diff 160 lines, all 110). Batteries nvidia4060 both engines:
  core 64, PI 65, 110 core 10, static 590/0, classroom 58/58,
  layout 116/116, buttons 122/122, replay 58/58, reset 38/38,
  unit110 18/18. NOT deployed; awaiting user go.

## v3.2.2 live (2026-12-28 16:21 EST)
Unit 110 + slider root fix deployed Pages-only, deployment
e8c1997e-5e8d-44df-891e-791e37fec666, rollback 28146246…
(v3.1.11). Hard-refresh; stamp should read v3.2.2. Live checks:
hub Unit 110 available / Unit 200 COMING LATER; arm 110 R1 →
reveal full-screen, slider tick through thumb centre; toolbar
one row; trend dominates running screen. Detail: DEPLOY-PREP.md.

## v3.3.0 Unit 200 unlock deployed 2026-12-28
Deployment 9cdbb715-8344-48c0-b9a1-9b10bc162bda, Pages-only, rules
unchanged, served bytes verified both domains. Remaining: teacher
hard-refresh (stamp v3.3.0) + UNIT200-LIVE-TEST.md §§1-5 before class.
