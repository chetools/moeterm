# MoeTerm Unit 200 — Live Test Checklist (~15 min)

Run this AFTER the unlock deploy, before the class does. One teacher
console + one student laptop (two browser tabs on it is enough for the
tab test) + projector/wall if available. Do in order; stop at first
failure and note the step number + what you saw. Expected scores below
are exact for the current plant/schedules — if they differ, something
served is stale or changed.

## 0. Unlock deploy — DONE 2026-12-28 v3.3.0 (deployment 9cdbb715-8344-48c0-b9a1-9b10bc162bda, rollback e8c1997e v3.2.2, served bytes verified, rules unchanged). Teacher: hard-refresh to v3.3.0, then run §§1-5.

- [x] `build/activities.js`: pi-tuning `available:false` → `true`
      (Units 100/110 stay `true`, Unit 300 placeholder stays `false`).
- [x] `build/version.js`: minor bump **3.2.2 → 3.3.0** (new unit).
- [x] Ship the full 15-file ship list as a merged tree (repo HEAD +
      ship-list overlay — never `build/` alone; it lacks
      `readiness.html`, `projector.html`, `functions/api/`,
      `migrations/`). Changed files at minimum: `activities.js`,
      `pi-tuning.html`, `roster.html`, `index.html`, `version.js`.
      Exclude tests, `simulate.py`, screenshots, `ACTIVITY-INTERFACE.md`.
- [x] **Rules change: NO.** Evidence (checked 2026-12-28 against
      `build/firebase/database.rules.json`): student `kc` 0–30,
      `tauI` 3–180, `bestScore` 0–2000, `scoreStep`/`scoreDist`
      0–1000, `submitted` boolean, status `EXPERIMENT`/`SUBMITTED`,
      competitor `competitorKc` 0–30 / `competitorTauI` 3–180 are
      already bounded; `results/` is readable by roster+teacher,
      teacher-create-only, never-overwrite; snapshot extra scalar
      fields pass the `$field` validate. Verify the live rules hash
      still matches the deployed 2026-12-28 rules before assuming.
- [x] Update the two locked-registry test assertions in the unlock
      change (`build/tests/pi-tuning.test.mjs`,
      `build/tests/core.test.mjs` "pi-tuning locked"), then re-run:
      pi 71/71, core 64/64, unit110 10/10, static-checks 0 fail,
      `verify/unit200_battery.py` 70/70 (nvidia4060, both engines).
- [x] Record the prior Pages deployment ID before deploying
      (rollback target; v3.2.2 = `e8c1997e-5e8d-44df-891e-791e37fec666`).
- [x] Served-bytes after deploy: `/version.js` reads 3.3.0;
      `/activities.js` pi-tuning `available:true`;
      `/pi-tuning.html`, `/roster.html`, `/index.html`,
      `/valve-slider.css`, `/valve-slider.js` hashes match the merged
      tree; `/readiness.html` loads; `/api/ping` returns ok JSON.
- [x] Cache: custom-domain JS can be cached up to 4 h. Hard-refresh
      (Ctrl/Cmd-Shift-R) every browser. **Pass: corner stamp reads
      v3.3.0.** Older stamp = stale cache, not a deploy failure —
      hard-refresh again before debugging anything else.

## 1. Hub + console see Unit 200 (2 min)

- [ ] Student hub (hard-refreshed, stamp v3.3.0): Unit 200 card is
      available (not greyed/locked); Units 100/110 unchanged.
- [ ] Teacher console → Activities: ONE Unit 200 panel
      ("PI tuning — experiment & submit", state LOCKED). Pass: no
      second generic Unit 200 "COMING LATER" card.
- [ ] Join one student, lock the roster. Pass: name+code on Roll Call.

## 2. Experiment (4 min)

- [ ] Console: **Open experiment**. Pass: panel state EXPERIMENT;
      student on the hub is pulled into the PI page automatically
      (no clicking needed).
- [ ] Student page: trend plot is the big element; Test 1 / Test 2
      buttons; "Autotune benchmark: 643 + 1000 = 1643 — beat it."
      Sliders K<sub>c</sub> 0–30 and τ<sub>I</sub> 3–180 s, thumbs
      centred on tracks (check in Firefox).
- [ ] Drag K<sub>c</sub> to 30, τ<sub>I</sub> to 3 s. Pass: level
      visibly oscillates around the 74% setpoint and the combined
      score is worse than 1643 (about 1575). This is the
      hang-themselves case working.
- [ ] Set K<sub>c</sub> 8, τ<sub>I</sub> 8 s. Pass: Test 1 ≈ 643,
      Test 2 ≈ 1000, combined 1643. OP strip reads
      "OP demand = bias + P + I = …% · stem …%" with NO numeric
      bias/P/I values (teacher explains bias verbally; segment bar
      labelled BIAS/P/I, no numbers) — demand and actual stem are
      different numbers while the valve catches up.
- [ ] **Submit best tuning**. Pass: submitted state shows; then move
      sliders away and **reload the student page**. Pass: submission
      and best tuning are restored (reload must not un-submit).
- [ ] Open the PI page in a second tab on the same laptop. Pass:
      second tab says "Spectator tab", controls disabled; first tab
      still reports. Close the second tab.

## 3. Close, reopen, reveal (4 min)

- [ ] Console: **Close experiment → submissions**. Pass: confirm
      dialog names how many have submitted; state SUBMIT; student
      page title "SUBMISSIONS OPEN — resubmit freely".
- [ ] Console: **Reopen experiment**, confirm, then close again.
      Pass: state returns EXPERIMENT then SUBMIT; the earlier
      submission is still recorded (not wiped).
- [ ] Console: **Close submissions → reveal**. Pass: confirm names
      valid/missing students; after a short drain the state is
      REVEAL and the console lists re-simulated scores
      ("… step … + disturbance … = … (re-simulated)").
- [ ] Student page flips to Reveal by itself: board columns
      Test 1 / Test 2 / Combined; autotune benchmark row
      643 / 1000 / 1643 marked "not a student, tuned offline on the
      exact model"; your test student ranked by combined score.
      Pass: no other names, no Round 1/2/3 columns.
- [ ] Competitor K<sub>c</sub>/τ<sub>I</sub> inputs on the console
      are prefilled with the winner's tuning (not 8/8 unless the
      winner really submitted 8/8).

## 4. Watch, servant, rematch (3 min)

- [ ] Student: **Watch autotune**. Pass: autotune runs Test 1 on
      the same screen, sliders locked at K<sub>c</sub> 8 /
      τ<sub>I</sub> 8 s, final score 643 stated.
- [ ] Student: **Your tuned PI controller**. Demand 88%, send.
      Pass: controller moves the valve itself; level follows;
      "Restrict drain" disturbs it and it recovers. No valve slider
      for the student to touch.
- [ ] Console: **Arm rematch**. Pass: state REMATCH; student page
      shows the unseen schedule, a purple dashed competitor trace,
      and "competitor K<sub>c</sub> …, scored … — beat it" with the
      winner's tuning (768 only if competitor is 8/8). Student
      sliders start at their submitted best; live retuning redraws
      their trace.

## 5. End, awards, cleanup (2 min)

- [ ] Console: **End / abort competition**. Pass: state ENDED;
      student sees the competition-complete banner + hub link.
- [ ] Awards: chip "200·PI", "Competition Winner", combined /2000,
      K<sub>c</sub>/τ<sub>I</sub>, Test 1 + Test 2, Best Test 1 /
      Best Test 2 / Autotune Benchmark cards, table with Code +
      Status + Combined. Pass: no "Round 0", no empty award cards,
      no Replay button on PI rows. Standings include the PI result.
- [ ] Projector/wall: awards fit, identity codes hidden, read-only.
- [ ] Export Results (JSON) downloads and contains the PI record.
- [ ] Cleanup: **Void this round** (Awards) to remove the test
      record from standings, then Reset room only after export.
      Pass: standings cleared, joining closed.

## Abort / rollback

- Mid-test abort: **End / abort competition** ends the phase for
  everyone; a recorded snapshot is removed only via Void (Awards),
  never overwritten. If the console reloads mid-phase, the phase and
  competitor prefill are reconstructed from config/results — check
  the panel state before pressing anything.
- Deploy rollback: redeploy the recorded prior Pages deployment
  (v3.2.2 `e8c1997e-…` if that is still the previous one). Pages
  first; rules only if rules were changed (they should not be).
  After rollback, hard-refresh and confirm stamp v3.2.2 and Unit 200
  locked again. Any PI results recorded stay in Firebase; void them
  from Awards if they should not count.

Known accepted residuals: a second teacher console racing the first
is not atomic (system-wide, same for heats); Test 2 score saturates
near 1000 for good tunings (it still separates poor ones); numeric
bias/P/I deliberately not shown (teacher decision 2026-12-28 —
bias explained verbally in class).
