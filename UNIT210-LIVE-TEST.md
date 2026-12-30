# Unit 210 — live test after unlock (~15 min, teacher)

Status at writing (2026-12-28): Unit 210 is **wired but locked**
(`available:false` in `build/activities.js`). Nothing below runs
until the unlock deploy in the last section is done on a separate
go. Local verification already done: core tests 28/28, rules
exact-payload 66/66, static checks 630 pass / 0 fail, classroom
battery 70/70 (Firefox + Chromium, incl. console arm/start/board/
snapshot/awards/practice re-run/Round-3 jitter reuse), calibration
re-run n=400 on nvidia4060 matching spec medians.

## Before you start

1. Hard-refresh the console and one student laptop (Ctrl/Cmd-Shift-R).
   The corner stamp must read the new version (minor bump from
   whatever is current at deploy; 3.3.2 at writing, so expect
   **v3.4.0** unless another deploy lands first). If the stamp is
   older, you are on cached files — hard-refresh again.
2. Student hub shows **Unit 210 — Blending Tank** as openable (not
   COMING LATER). Console Activities tab shows the Unit 210 row with
   Rounds 1–3 and the "Practice re-run" checkbox.
3. Join one student laptop (or your own second browser) so the board
   has a real report, not just you watching standby.

## Round 1 — MANUAL (3 min)

1. Arm Round 1. Student page auto-navigates; standby lists targets
   (61 °C → 68% → 55%/43 °C → rebound 62%/50 °C), trips 35/70 °C,
   scoring 500+500, late-entry charge, actuator lag, no pausing.
   **Pass:** controls disabled until Start; no Spacebar pause.
2. Start. Countdown ~5 s, then both valve sliders live. Drag hot up:
   thumb moves instantly, stem shading lags (starts slowly, gathers
   speed, max 10%/s), OP number follows the stem.
   **Pass:** demand vs stem visibly different during a big move;
   both trends draw PV (black) vs SP (red) with green scored band
   and pink error; level and temperature both respond to either valve.
3. Deliberately flood it: hot valve to 100%, leave cold at 50%.
   **Pass:** overflow at 100% ends only that student, banner says
   OVERFLOW, **no total**, subscores shown "at trip", board card
   turns alarm with cause + survived time, other students keep going.
4. End round from console. **Pass:** snapshot recorded; Awards shows
   Round Winner (or longest survivor if everyone failed), Both Loops,
   and the results table with Level/Temp/Cause/Survived columns.

## Round 2 — AUTO paired (3 min)

1. Arm Round 2, Start, touch nothing.
   **Pass:** standby says AUTO = automatic control, **not autotune**,
   preset tunings, bias fixed at start point with **no bias/P/I
   numbers anywhere** (OP total + labelled segment bar only).
   Untouched default should finish around **score ≈ 375–400**
   (nominal no-jitter 398.6; jitter moves it a little) and the two
   loops visibly fight after each step.
2. Drag Kc up hard (toward 20) on TIC-210.
   **Pass:** OP does not jump at the change instant (bumpless), then
   the loop oscillates; saturation text appears when OP clamps.
3. End round. Awards/standings update; Round 2 record supersedes
   nothing (first scored record).

## Round 3 — AUTO ratio (3 min)

1. Arm Round 3. **Pass:** standby now reveals the structure —
   LIC-210 sets total feed S = hot + cold, TIC-210 sets hot
   fraction x. (This must NOT have been visible in Rounds 1–2.)
2. Start, touch nothing. **Pass:** same targets as Round 2, score
   lands around **≈ 610–620** (nominal 615.8) — clearly above the
   Round 2 default. That gap is the lesson; if Round 3 ≈ Round 2,
   stop and report before class.
3. End round. Awards include Both Loops / Smoothest Valves /
   Fastest Settle cards when qualified (Best Recovery often has no
   winner — that is correct, no fallback).

## Re-run behaviour (2 min)

1. Arm Round 1 again. **Pass:** "Practice re-run" checkbox is
   **checked by default** because a scored record exists.
2. Start, end early or let it finish. **Pass:** record is flagged
   practice, awards empty, standings/awards still show the original
   scored Round 1 result; hub result still counts the scored run.
3. Uncheck the box and re-run only if you want to confirm the scored
   path: new record supersedes the old in standings, old record kept
   and labelled superseded. Never best-of-N.

## Late join + reload (2 min, optional but recommended)

1. Start any round; join a second laptop ~30 s in.
   **Pass:** it enters with the missed error area already charged
   (score starts visibly below 1000) and is award-ineligible
   (>10 s late). Joining at the rebound (t≈92 s) caps the ceiling
   near **267** before playing the tail.
2. Reload the student tab mid-round. **Pass:** same round resumes
   with score/trends intact, no restart. Open a second tab on the
   same laptop: it must say spectator and not report.

## Cleanup

- Void any test records you do not want in standings (Awards →
  Void this round), or Reset room if this was a pure rehearsal.
- Disarm Unit 210 when done so student hubs return to Activities.

## Unlock deploy change list (separate go — NOT done yet)

1. **Rules first (required):** deploy
   `build/firebase/database.rules.json`. It adds exactly two things
   vs live: student status `FAILED` in the enum, and record-level
   `practice` boolean. Without it, temperature-trip reports and
   practice re-run snapshots are rejected by Firebase. Evidence:
   `verify/unit210_rules_check.py` exact-payload 66/66 against the
   amended file; all other Unit 210 fields (temp, subscores,
   tunings, jitter string map, dual series/traces, sentinels
   settle 9999 / overshoot 99) already fit existing bounds.
2. **Registry flip:** `available:false` → `true` for `blending` in
   `build/activities.js` (only change to that entry).
3. **Version:** minor bump in `build/version.js` from whatever is
   current at deploy time (3.3.2 at writing → 3.4.0). Do not reuse
   a patch number another chat may have taken; re-read the file
   immediately before editing.
4. **Ship list (Pages, whole merged `build/` tree, never a subset):**
   new `unit210.html`, `unit210-core.js`; changed `activities.js`,
   `index.html`, `roster.html`, `version.js`. Everything else in
   `build/` ships as-is (incl. drain-sound files). Order:
   rules → Pages → served-bytes → this checklist.
5. **Served-bytes checks:** fetch `/version.js` (new stamp),
   `/unit210.html`, `/unit210-core.js`, `/activities.js` (blending
   `available:true`), `/roster.html`, `/index.html` from
   moeterm.stemunleashed.org and hash-compare against local build;
   `/api/ping` ok; Units 100/110/200 still available.
6. **Rollback:** record the current production deployment id before
   deploying; rollback = redeploy that id (Pages) — rules additions
   are purely permissive (new enum value + optional boolean), so
   leaving them in place after a Pages rollback is safe. Re-locking
   is just `available:false` + redeploy if a partial rollback is
   preferred.
7. No GitHub push is part of the unlock unless separately approved;
   repo may lag live (existing housekeeping item).
