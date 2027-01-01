# MT-003 Wave 0 inventory — verify / tests / Monte Carlo

Base `de618a545803294da51688b0c079f8cd18051941`, catalogued 2027-01-01
(MT-003 Track D). Counts: **9** `verify/*.py`, **15** `build/tests/*.test.mjs`
(before Track D adds `mt003-trackd.test.mjs` → 16), **3** Monte Carlo
`simulate.py` files (2 unique; root and `build/` copies are byte-identical,
md5 `db97f8b7…`). No other `.py` exists in the repo.

## verify/*.py (9)

Playwright scripts run on nvidia4060 with
`env -u DISPLAY -u WAYLAND_DISPLAY uv run --no-project --offline --with playwright --with pillow python …`,
Chromium `--no-sandbox`. Ports are hard-coded per script (8975–8978);
three scripts hard-code a stale worktree root and will serve the wrong
tree if run as-is — flagged ⚠.

| Script | Lines | Kind | Covers | Notes / gaps |
|---|---|---|---|---|
| `verify/ship_verify.py` | 215 | deterministic gate, no browser | Merged deploy tree by construction (root files + `build/` minus tests/png/simulate): every `activities.js` page + roster + index present with real `<title>`, no excluded files | Pre-push gate; `--build-merged DIR` builds deploy source. The gate that would have caught the 210/300 Join-fallback omission |
| `verify/ux_regression.py` | 572 | Playwright ratchet, self-serves `build/` 8975–8979 | Unit 200 UX-001..005, 007..015, LOCK-001..003, zero console/page errors, DO_NOT_DUMB_DOWN numerics (IMC 1.65/26.6, autotune 1911, mathDrawer); also loads `unit300.html?test=1`, `unit210.html?test=1` | Permanent ratchet; exit 0 iff all pass. No tank/unit110/hub coverage |
| `verify/u200_harness_capture.py` | 609 | Playwright capture harness, 8975→8979 | Unit 200 student (`?test=1`) + teacher roster (`?test=1`, `__piArmStage`) across standby/autotune/stages 1–4/reveal/watch-MPC/rematch at 1280×720 + 1440×900; click-every-control diffs, console errors, capture-readiness gate; Role 1b stress probes non-blocking | Capture, not assertion-first; output under `harness/iter_*` |
| `verify/kc_stage4_regression.py` | 353 | Playwright regression, Firebase mock (`page.route` gstatic + localStorage/BroadcastChannel), build dir arg | Kc Run copy/state (practice, armed, Arm+Start, ended, default-room unregistered), autoRead reset on practice switch, U200 Stage 4 first-arm | Exit 0 iff checks pass + 0 console/page errors |
| `verify/kcu_blowup_pw.py` | 292 | Playwright, same mock harness | Blow-up/regime behaviour companion to `kcu-blowup.test.mjs` (docstring still says kc_stage4 — stale) | Docstring copy-paste drift |
| `verify/arch_fix_verify.py` | 117 | Playwright one-off, 8978 | U200 arch-fix: Stage 1 Kc 9/30 coaching + PNGs at 1366×768/1280×720 | ⚠ hard-coded root `~/workspace/wt-u200-arch` |
| `verify/arch_ship_verify.py` | 46 | Playwright one-off, 8978 | U200 Stage 4 showdown test1/test2 titles | ⚠ hard-coded root `~/workspace/wt-u200-archship` |
| `verify/full_site_verify.py` | 78 | Playwright one-off, 8977 | Track1 E2E student→teacher (pi-tuning + roster `?test=1`), Stage 4 overflow PNG | ⚠ hard-coded root `~/workspace/wt-fullsite` |
| `verify/build_unit210_classroom.py` | 201 | generator, no browser | Generates shipped `build/unit210.html` from practice shell + classroom UI part; assert-guarded transforms; `--check` hash-compares | Not a verify of behaviour; regeneration must retain F06/F07/F14 transforms |

Gaps: no Playwright ratchet for tank (U100), unit110, hub/index, or
roster beyond U200 capture; three one-offs serve stale worktrees;
no single runner/CI entry that runs verify + tests together; ports
collide if scripts run in parallel (8975/8977/8978 fixed).

## build/tests/*.test.mjs (15 + 1 Track D)

Two styles: `node:test` files (run `node --test <file>`) and
check-counter scripts (run `node <file>`, print PASS/FAIL, exit code).
Static HTML pins are common (read page, assert strings) alongside
core-import behavioural tests.

| Test | Lines | Style | Covers |
|---|---|---|---|
| `core.test.mjs` | 494 | check-counter | U100 tank-core verifier battery, hand-computed from TANK-SPEC §9; activities registry |
| `unit110.test.mjs` | 144 | check-counter | U110 core: 2 rounds 45/45 s, 3 drain plateaus, pure-S lag, schedules, late charge, registry sync |
| `unit210.test.mjs` | 71 | check-counter | U210 core schedules (rebound), run-to-done heats |
| `unit300.test.mjs` | 170 | check-counter | U300 registry field dictionary, step-test record/checkColumn, scores |
| `pi-tuning.test.mjs` | 280 | check-counter | U200 experiment competition contract §14 |
| `pi-tuning-mpc.test.mjs` | 204 | node:test | U200 fair S-curve MPC fairness/parity/runtime/wiring |
| `holistic-physics.test.mjs` | 139 | check-counter | OP headroom/saturation, high-Kc ringing, benchmarks vs current plant (tank+pi+110 cores) |
| `kcu-blowup.test.mjs` | 95 | check-counter | Blow-up regimes: U200 Ku=11.5, Kc max 30; U100 R2/R3 lagged-valve offset/ringing, PI optimum interior |
| `drain-sound.test.mjs` | 196 | check-counter | U110 teacher drain-drip mapping + scheduler |
| `arch-fix.test.mjs` | 27 | node:test | U200 Ku coaching bands, tauI<3 submit gate |
| `kc-stage4-regression.test.mjs` | 41 | check-counter, static pins | Kc Run silent-disabled, Stage 4 arm, autoRead reset (behaviour in verify/ twin) |
| `mt002-tracka.test.mjs` | 68 | node:test, static pins | U210 run-end why+what, wording (env override proves fail-on-base) |
| `mt002-trackb.test.mjs` | 90 | check-counter, static pins | U300 why+what, step-test Record gate, pre-step lock, SVG spacing |
| `mt002-trackc.test.mjs` | 114 | check-counter, static pins | Zero confirmation modals roster+hub, projector Live Board, hub U210 how-to |
| `mt002-trackd.test.mjs` | 92 | check-counter, static pins | U100/U110/U200 MT-002 pins incl. U110 score-formula constants |
| `mt003-trackd.test.mjs` | — | node:test, static pins | **New (Track D):** `?test=1` hook present + exact-gated on tank/unit110/hub/root, practice isolation (no report/save), normal flow preserved |

Gaps: no DOM/behavioural test for tank/unit110/hub pages themselves
(static pins + cores only); no test that runs the whole suite;
mixed runner conventions (a `node --test build/tests/` sweep would
execute check-counter files as plain scripts — they still pass/fail
by exit code, but counts are not comparable).

## Monte Carlo scripts (3 files, 2 unique)

| Script | Unit | Model / archetypes | Metrics | Notes |
|---|---|---|---|---|
| `simulate.py` = `build/simulate.py` (178 lines, identical) | U100 tank | `dh/dt = ALPHA·u/100 − BETA·sqrt(h/100)`, ALPHA 5.0, BETA 2.93, DT 0.05; 4 human archetypes — rusher (bang-bang, late brake), cautious (low gain, valve cap 78), typical (proportional, imperfect ss estimate), skilled (brisk + rate braking); sampled reaction delay, adjustment interval, gain, ss-estimation error, slider noise, attention lapses; N=600 per heat×strategy | overflow %, median/p25 finisher score, median IAE, peak, travel, settle %, median overflow t | Legacy serial shared-rng stream by default (bit-identical, ~8 s); `MOETERM_SIM_WORKERS>1` opt-in per-block seeds (medians shift ≤11 pts). Score in script is provisional 1 pt/soft %·s — check against current `scoreChargeFor` before quoting |
| `docs/unit300/simulate.py` (606 lines) | U300 distillation | 2×2 FOPDT about reflux 35 %/steam 38 %, K=[[-0.20,+0.18],[-0.15,+0.22]], tau [[12,18],[22,14]] s, deadtime [[2,5],[7,3]] s; valve package 3×0.55 s lags + 10 %/s slew; manual archetypes (`MANUAL` specs, gain-estimation error), fixed-demand, one-valve, bang-bang, paired PI, decoupled (measured-matrix error/bias), fallback matrix; n=400/block, independently seeded, process pool | median/p10/p90 rankScore (trip charged remaining time at trip error rate), trip cause %, sub-scores, paired-tuning grid search | Defaults = UNIT300-SPEC frozen parameters; keep in sync manually (spec S9) |

Gaps: **no Monte Carlo script in-repo for U110, U200, or U210**
(calibration for those lives in core tests / holistic-physics pins
and past session work, not a rerunnable `simulate.py`); U100 script
duplicated root+build with no sync check (identical today);
U100 provisional score charge may drift from shipped scoring;
archetype parameters are hand-set, not fitted to classroom data.
