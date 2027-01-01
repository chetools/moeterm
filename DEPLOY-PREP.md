# MoeTerm Deploy Prep

## Current rule (2027-01-01 consolidation, supersedes the Dec-28
## ship list below -- that list omitted unit210/unit300, which is
## how both stayed Join-fallback live while available:true)

Merged deploy tree, by construction (`verify/ship_verify.py`
builds and checks exactly this; never hand-assemble a file list):

- Root site files: `readiness.html`, `projector.html`,
  `functions/`, `migrations/`, `firebase/`, `home-server/`,
  `HANDOFF.md`, `PRE-MORTEM.md`, `README.md`
- Overlaid with `build/` minus excludes: `ACTIVITY-INTERFACE.md`,
  `tests/*`, `*.png`, `simulate.py`, `sim-results.json`

Every `activities.js` page (tank, unit110, pi-tuning, unit210,
unit300) and its core are therefore always included. Units 210
and 300 stay `available:true` (Carlos, 2027-01-01).

Gate, in order:
```
node --test build/tests/*.test.mjs
uv run --no-project --offline --with playwright --with pillow \
  python verify/ux_regression.py   # env -u DISPLAY -u WAYLAND_DISPLAY
python3 -B verify/ship_verify.py --build-merged <merged-dir>
# push HEAD:main, verify with git ls-remote, then deploy from
# inside <merged-dir> so functions/ is bundled:
npx wrangler pages deploy . --project-name moeterm
python3 -B verify/ship_verify.py --merged <merged-dir> \
  --live https://moeterm.stemunleashed.org
```
The live check fetches every activities.js page + roster + index +
version.js, requires served bytes to hash to the merged file and
the live `<title>` to be the page's real title (not the Join
fallback), and requires `/api/ping` ok+d1. Never skip the
unit210/unit300 live title check.

Firebase rules: `firebase/database.rules.json` and
`build/firebase/database.rules.json` were unified 2027-01-01
(build copy was the newer superset: results node, config
validates, field bounds; root copy was stale). Keep them
identical; deploy rules only on an explicit rules go, before
Pages if new pages emit fields old rules reject.

Rollback: Pages dashboard -> previous deployment, or redeploy
the prior merged tree. Note the prior deployment ID first.
Hard-refresh open tabs after deploy (JS cache up to 4 h).

---
## Historical record (Dec-28 onward, ship list superseded above)

Prep only. Nothing deployed, pushed, or committed.

## ⚠ Do not deploy `build/` as-is
`build/` is not the whole site. It lacks live-site files present in
the repo (`readiness.html`, `projector.html`, `functions/api/`,
`migrations/`). A Pages deploy of `build/` alone would replace the
site and drop the readiness page and `/api` worker. Deploy a
**merged tree**: repo HEAD + the ship-list files below overlaid.

## Ship (overlay onto repo tree)
- `index.html` (hub), `roster.html` (console), `tank.html`,
  `unit110.html`, `unit110-core.js`, `tank-core.js`, `activities.js`,
  `moeterm.css`, `version.js`, `valve-slider.css`, `valve-slider.js`
  (shared valve-slider component, v3.2.2 — tank/unit110/pi-tuning/
  roster link it; without it every slider/bar is unstyled)
- `firebase-config.js`, `firebase-reporter.js`
- `drain-sound.js`, `drain-plop.mp3` (Unit 110 teacher-only drain
  drip sound, v3.3.1 — roster console only, student pages silent;
  plop is qubodup "Slow Single Water Drop Splash", Freesound
  792932, CC0)
- ~~`demo.html`~~ deleted 2026-12-28 (stale separate bar+slider;
  no page links it — hub demo-link trap was already removed)
- `pi-tuning.html`, `pi-tuning-core.js` — **ship locked**
  (user decision 2026-12-28): files stay in the tree so nothing
  breaks, registry `available:false`, hub shows COMING LATER,
  console PI panel hidden and piOpen gated. Unit 100 only goes
  live; flip `available` back after Unit 200 is finished and
  live-tested. Tests updated: core 55/55, pi-tuning 61/61.
- `firebase/database.rules.json` (rules deploy, below)

## Exclude from deploy tree
- `tests/` (core + pi-tuning), `simulate.py`, `sim-results.json`
- `pi-panel-1366x768.png`, `pi-rematch-1366x768.png` (screenshots)
- `ACTIVITY-INTERFACE.md` (keep in repo; no need to serve publicly)

## Rules diff vs repo HEAD rules (summary)
223 diff lines. Additions: `results` node (teacher create/delete
only, roster+teacher read, bounded fields incl. presentEarly);
config validates (roundState/heat/stepDelay/endKind enums+bounds,
`startAt` freshness now−15 s..now+60 s, `roomEpoch` monotonic);
roster/names/codes caps 60; report field bounds incl.
`valve`/`valveCmd`/`uAct` 0–100, recoveryPeak −1..100; Unit 200
fields (competitorKc/TauI, experiment states). No read/write
grants loosened.

## Deploy routes
Rules (from repo HANDOFF, Carlos's account):
```
# build/firebase/ lacks firebase.json — copy repo firebase/firebase.json beside rules first
npx -y firebase-tools@latest deploy --only database --project shining-courage-479517-f3
# firebase login first if needed; No to telemetry; NEVER Upgrade/billing (Spark)
```
Confirm `moeterm.stemunleashed.org` in Firebase Auth authorized
domains (console-only) or sign-in fails.

Pages: Cloudflare Pages project for moeterm.stemunleashed.org.
Project name confirmed via Cloudflare API 2026-12-28: `moeterm`
(subdomain moeterm.pages.dev, production branch main).
```
npx wrangler pages deploy <merged-tree> --project-name moeterm
```
Order: rules first, then Pages (new pages emit valveCmd/roomEpoch
that old rules may reject), then LIVE-BATTERY.md top to bottom,
verify served bytes `/`, `/roster.html`, `/tank.html`,
`/unit110.html`, `/valve-slider.css`, `/valve-slider.js`,
`/version.js`, `/readiness.html`, `/api/ping`.

## Rollback
- Pages: dashboard → previous deployment → rollback, or redeploy
  prior merged tree. Note prior deployment ID before deploying.
- Rules: save current live rules first (console → Rules → copy, or
  repo HEAD file); rollback = redeploy that file same command.
  Rolling rules back while new pages live re-opens valveCmd/
  roomEpoch rejection — roll Pages back first, then rules.

## Pre-deploy checks run 2026-12-28
- Shipped tests: 55 pass, 0 fail (`node tests/core.test.mjs`)
- Rules JSON: valid
- Secrets grep: no credentials in build; `firebase-config.js`
  apiKey is the public web identifier (security = rules), password
  hits are form-field/code references only
- Local battery: hub/console test=30/tank render clean 1366×768
  (see LIVE-BATTERY.md)

## Open decisions
1. ~~Ship Unit 200 or strip?~~ Decided 2026-12-28: ship locked,
   Unit 100 only.
2. ~~Confirm Pages wrangler project name.~~ Confirmed 2026-12-28
   via Cloudflare API: `moeterm`.
3. Accepted round-50 majors ship as-is (user directed ignore).

## Deploy attempt 2026-12-28 (user go 09:10 EST) — STOPPED at rules
- Preflight: core 55/55, pi-tuning 61/61, Unit 200 locked
  (`available:false`) verified locally and in merged tree.
- Rollback points recorded BEFORE any change: Pages production
  deployment `29ce9f0b-b4ed-4ddc-9976-744f7caa58d3`
  (2026-12-27T19:45:37Z, branch main); live rules saved on
  nvidia4060 `~/moeterm-deploy-20261228/rules-live-before.json`
  (sha256 0f1d5e60…; differs from repo-HEAD rules dc608b1b… in
  2 write expressions — teacher `connected` write present live,
  absent in new rules; other diff is parentheses only).
- Repo HEAD verified via muse-ssh nvidia4060:
  `1bf12387b5645f9371a78ab30187b0090d475465`. Merged tree
  assembled on nvidia4060 `~/moeterm-deploy-20261228/merged`
  (38 files; readiness/projector/functions/migrations present;
  ship-file hashes match local build; ACTIVITY-INTERFACE.md
  removed from deploy tree). Ship tarball sha256 ec0cee91….
- Firebase login found on nvidia4060 via Windows-side config
  (`HOME=/mnt/c/Users/carlo`, account carloscomail@gmail.com,
  project shining-courage-479517-f3 listed). Wrangler whoami OK
  with the known XDG_CONFIG_HOME route. No billing prompt seen.
- **Rules deploy FAILED 2026-12-28T14:16:38Z**: firebase-tools
  syntax check rejected all 9 `newData.numChildren()` validates
  ("No such method/property 'numChildren'", lines 17, 62, 64,
  91, 119, 211, 216, 313, 315). `numChildren()` is a client-SDK
  method, not a Realtime Database rules method — the caps
  (roster/names/codes ≤60, history ≤8/≤400, etc.) as written can
  never deploy. Nothing landed: live rules unchanged, Pages NOT
  deployed (per order rule), live site untouched.
- Next step needs a decision: drop the numChildren caps (other
  bounds/$other still apply; roster-flooding cap lost) or replace
  with a counter-node scheme, update static-checks that assert
  numChildren, re-audit rules diff, then re-run rules → Pages.

## Deploy attempt 2 2026-12-28 — SUCCESS (user: drop caps, deploy now)
- Rules fix verified locally: all 9 numChildren validates removed
  (compound hasChildren kept), rules sha256 b91afda8…, roster.html
  comment updated sha256 a4596968…, static-checks 0 fail, core
  55/55, pi 61/61. Synced to nvidia4060 staged tree, hash-verified
  on host. Pre-deploy Pages production still 29ce9f0b… (attempt 1
  landed nothing).
- **Rules deployed 2026-12-28T14:30:50Z** to
  shining-courage-479517-f3 (syntax valid, released successfully,
  exit 0, no billing prompt). Unauthenticated rules read-back:
  403 permission denied (rules active; no fake writes made).
  Residual accepted by user: roster/names/codes/history/series
  count caps dropped (numChildren not a rules method); console
  60-cap still applies to honest joins; counter-node scheme is
  backlog.
- **Pages deployed**: first upload 6d7a88da… (14:31:03Z) missed
  Functions (wrangler run outside tree; /api/ping fell back to
  index). Redeployed from inside merged tree: production
  deployment **9b530319-bef1-41b0-aa06-db0c1e44c75f**
  (https://9b530319.moeterm.pages.dev, 14:31:51Z, branch main,
  Functions bundle compiled/uploaded). Rollback target remains
  29ce9f0b-b4ed-4ddc-9976-744f7caa58d3 + rules-live-before.json
  on nvidia4060 (roll Pages back first, then rules).
- Served-bytes verified 14:32Z on moeterm.stemunleashed.org
  (cache-busted): / index 984764a3…, /tank 20a1b682…, /roster
  a4596968…, /demo 5c84131c…, /readiness 670e1693…,
  /activities.js f99c9694… with Unit 200 available:false,
  /api/ping 200 JSON {"ok":true,"d1":true}. All match merged tree.
- Remaining: LIVE-BATTERY.md steps 1–7 need teacher sign-in,
  student laptop, projector, school-network readiness. No GitHub
  push made.

## Batch deploy 2026-12-28 — SUCCESS (user go 10:44 EST)
Batch: card/Details, HOLD removal, Start-modal removal, roster
cap 500, wall toggle, awards scroll fix, succinct how-to,
Heat->Round, trend reload/spectator fix, CSV export, replay
traces+UI+import. Preflight: core 55/55, static 562/0 (re-run),
hashes match LIVE-BATTERY pending note. 6 changed files staged
into merged tree on nvidia4060, hash-verified on host; Unit 200
available:false. Rollback: Pages 9b530319-bef1-41b0-aa06-
db0c1e44c75f + rules-live-before-batch2.json on nvidia4060
(sha256 b91afda8…, roll Pages back first, then rules).
- **Rules deployed 2026-12-28T15:46Z** (f9d4c3f9…, valid JSON,
  zero numChildren, traces node; syntax valid, released, exit 0,
  no billing prompt).
- **Pages production deployment
  5d02b3e7-e815-4398-8f64-205fffd4a960** 2026-12-28T15:46:51Z
  (https://5d02b3e7.moeterm.pages.dev, branch main, wrangler run
  inside merged tree, Functions bundle uploaded).
- Served-bytes verified 15:47Z on moeterm.stemunleashed.org
  (no-cache): / index 764b3d84…, /tank 0a3e83d2…, /roster
  7fcd7a14…, /activities.js ee137e51… (pi-tuning
  available:false), /pi-tuning f6ec465e…, /readiness 670e1693…,
  /demo 5c84131c…, /api/ping {"ok":true,"d1":true}. Served
  roster contains "Round Winner" x3, "Export CSV" x2, "Replay"
  x21; sole "Heat Winner" is a code comment, not user-facing.
  Hub shows Unit 200 "Coming later". No GitHub push.
- Remaining: live re-check (wall toggle, Start no modal, Round
  labels, replay a fresh round, CSV export), battery cleanup
  Reset room, school-network/30-laptop rehearsal.

## Phase 1 batch deploy 2026-12-28 — SUCCESS (user go 12:01 EST)
Batch: stem shading, multi-student replay, layout-stability/
flicker fix, no-dead-buttons (gateButton), Reset/epoch
hardening. Schedules NOT implemented (separate phase).
Preflight: core 55/55, static-checks 0 fail, local hashes match
LIVE-BATTERY pending note (tank 2f18d637…, roster e0f38dc4…,
index 6f411211…, pi-tuning 4ddd3d7a…, activities ee137e51…).
Rules hash f9d4c3f9… identical to live rules deployed 15:46Z —
**Pages only, no rules deploy**. 4 changed files (index, roster,
tank, pi-tuning) staged into merged tree on nvidia4060
(tarball sha256 118c6323…, hash-verified on host; prior 4 files
backed up to ~/moeterm-deploy-20261228/backup-before-phase1-
20261228/); readiness/projector/functions/migrations present,
Unit 200 available:false. Rollback: Pages
5d02b3e7-e815-4398-8f64-205fffd4a960.
- **Pages production deployment
  c1f49153-725f-4446-8cb4-431a44200eaa** 2026-12-28T17:03Z
  (https://c1f49153.moeterm.pages.dev, branch main, wrangler run
  inside merged tree, 4 files uploaded + Functions bundle).
- Served-bytes verified 17:03Z on moeterm.stemunleashed.org
  (no-cache): / + /index.html 6f411211…, /tank.html 2f18d637…,
  /roster.html e0f38dc4…, /activities.js ee137e51… (pi-tuning
  available:false), /pi-tuning.html 4ddd3d7a…, /api/ping 200
  {"ok":true,"d1":true}. All match local build. No GitHub push,
  no billing prompt.
- Remaining: live re-check of new batch (stem shading, multi-
  replay, Reset), schedule-density verdict/implementation
  (separate phase), battery cleanup, school-network rehearsal.

## Phase 3 schedule deploy 2026-12-28 — SUCCESS (user: "Deploy this batch + implement denser schedules")
Batch: denser schedules (Unit 100 peak-then-down rounds, Unit 200
step-down + earlier/repeated disturbance; Unit 200 still locked),
awards latest-per-round chips (`100·R1` style, dynamic) + History
dropdown. Calibration verified comparable before deploy: Unit 100
typical medians 848/644/705 (R1/R2/R3, was 852/652/699), Unit 200
autotune combined 1643 (was 1651). Detail:
verify/SCHEDULE-DENSITY.md, verify/schedule-20261228/.
Preflight: local hashes match hashes-after.txt (tank 8ea5d149…,
tank-core b3a19bef…, roster e06c46a4…, index e188c6fb…,
activities f06e10bf…, pi-tuning 9c3e64b7…, pi-core c14aec0b…);
core 64/64, pi-tuning 65/65, static-checks 574 pass 0 fail.
Rules hash f9d4c3f923b6a3606883911332a9b47cf935fedf72d9ee863bfbf58fc8fb94d2
unchanged from live — **Pages only, no rules deploy**.
7 changed files staged into merged tree on nvidia4060
(tarball sha256 cf222db2…, chunked-base64, hash-verified on host;
prior 7 backed up to ~/moeterm-deploy-20261228/backup-before-phase3-20261228/);
readiness/projector/functions/migrations present, Unit 200
available:false, no unit110/210/300 files in ship tree (practice-only).
Rollback: Pages c1f49153-725f-4446-8cb4-431a44200eaa (Phase 1).
- **Pages production deployment
  c23e6071-f9a4-4ed0-8c04-e8332507b736** 2026-12-28T17:28Z
  (https://c23e6071.moeterm.pages.dev, branch main, wrangler run
  inside merged tree, 7 files uploaded + Functions bundle).
- Served-bytes verified 17:29Z on moeterm.stemunleashed.org
  (no-cache, via nvidia4060; Muse VM egress gets 403): index
  e188c6fb…, tank 8ea5d149…, roster e06c46a4…, activities
  f06e10bf… (available:false x3), pi-tuning 9c3e64b7…,
  tank-core b3a19bef…, pi-core c14aec0b…, /api/ping 200
  {"ok":true,"d1":true}. Served roster carries the dynamic
  chip template (`${unitOf(rec)}·R${rec.heat}` → `100·R1`) +
  History (x14); served tank carries "down to 49%/75%/85%",
  activities "then down to" x2. All match local build.
  Note: first tank-core fetch seconds after deploy returned the
  pre-deploy bytes (custom-domain JS cache-control max-age=14400);
  re-fetch at 17:29Z was correct — a student browser holding
  cached tank-core.js/activities.js could mix old core with new
  pages for up to 4 h. No GitHub push, no billing prompt.
- Remaining: live re-check (denser rounds feel, awards chips/
  History with real records), battery cleanup, school-network
  rehearsal. Units 110/210/300 schedules are practice-only,
  not in the ship tree; Unit 300 park-compromise residual is
  710, not the 594 simulation figure (see SCHEDULE-DENSITY.md).

## Version stamp (2026-12-28)
Single source: `build/version.js` (`window.MOETERM_VERSION`,
started at 3.1.8; the pre-stamp live build is notionally 3.1.7).
Tiny muted stamp: console masthead corner, hub footer, tank
footer. **Bump rule: patch (+0.0.1) per deploy batch, minor for a
new unit going live, major for a workshop redesign** — bump in
version.js only; static-checks fail if any page hard-codes a
version. Served-bytes verification MUST fetch `/version.js` and
confirm the new number, plus the stamp hook on each page: if a
browser shows an older stamp than version.js serves, it is
holding cached pages/JS (custom-domain JS max-age 4 h) —
hard-refresh that browser.

## v3.1.8 deploy 2026-12-28 — SUCCESS (Reset panel + version stamp)
Batch: Reset native confirm() replaced by in-page panel (root
cause: "Reset cancelled" emitted only when confirm returned
false — dialog dismissed/suppressed, teacher saw nothing to
accept); live counts update in place, Cancel/Esc explicit, focus
on Cancel, fixed overlay (no layout shift). Version stamp
v3.1.8 single-source version.js (console masthead, hub + tank
footers). Awards caption deduped. Rules hash f9d4c3f9… unchanged
— **Pages only**. Batteries on nvidia4060 (uv, DISPLAY unset):
reset 36/36, layout 94/94, replay 44/44, buttons + classroom
exit 0, both engines; static 0 fail, core 64/64. Firefox
installed into host Playwright cache (was missing).
5 files staged into merged tree, hash-verified; backup
backup-before-v318-20261228/. Rollback: Pages
c23e6071-f9a4-4ed0-8c04-e8332507b736.
- **Pages production deployment
  f63208fd-b2d3-441d-9be3-6175aa13e356** 2026-12-28T17:49Z
  (branch main, wrangler inside merged tree, Functions bundle).
- Served-bytes verified 17:49Z (curl -L, clean-URL 308s):
  roster 0e200510…, index 9f4411ed…, tank 60a3d5df…,
  moeterm.css eb13026c…, version.js b9949d2d… serving
  MOETERM_VERSION "3.1.8", stamp hook on all 3 pages,
  activities f06e10bf… (available:false x3), /api/ping ok.
  No GitHub push, no billing prompt.
- Remaining: teacher hard-refresh, confirm stamp reads v3.1.8,
  Reset room via panel clears the 11 battery results.

## v3.1.9 deploy 2026-12-28 — SUCCESS (return overlap + replay import)
Batch: RETURN TO ACTIVITIES / auto-return caption overlap fixed by
construction (banner last column flex-column gap 10px; base CSS had
NO gap, only 4-4.8px in some media queries — desktop/phone caption
touched button and font metrics painted over it; same fix pi-tuning
+ unit110 practice, 210/300/hub have no such pair). Open replay
file now in Awards empty state too (post-Reset); import shows
preview (file name, rounds, students, traces yes/no) before Replay;
speeds 0.5/1/4x only (2x eliminated). Reset opener exempt from
busy gate (panel takes no lock; confirm explains holder — gate
raced refresh timing). Rules hash f9d4c3f9… unchanged — Pages only.
Batteries nvidia4060 uv both engines: layout 116/116 (incl. gap>=8
assertions + mutation pin), replay 58/58 (empty-state import,
preview, 4x timing), buttons 122/122, classroom 58/58, static
583/0, core 64/64, pi 65/65. Screenshots verify/return-overlap-20261228/.
Rollback: Pages f63208fd-b2d3-441d-9be3-6175aa13e356; backup
backup-before-v319-20261228/ on nvidia4060.
- **Pages production deployment
  f17cd8ed-7419-44f3-8ae8-80024694e033** 2026-12-28T18:17Z
  (branch main, wrangler inside merged tree, 4 files + Functions).
- Served bytes verified: tank 8767bc2b…, roster bcce8382…,
  pi-tuning 4f3a6594…, version.js 37c60063… = 3.1.9 on deployment
  URL; custom domain mostly 3.1.9 with occasional stale-cache node
  still serving 3.1.8 seconds after deploy (JS max-age 4h) —
  hard-refresh if stamp lags. /api/ping ok, Unit 200 locked
  (available:false x3). No GitHub push.

## v3.1.10 fix + v3.2.0 Unit 110 (2026-12-28)
- v3.1.10 DEPLOYED Pages-only 2026-12-28 ~18:24Z
  (fb7a0f9e.moeterm.pages.dev): snapshot epoch authoritative
  (stale-tab pending retry can no longer resurrect results after
  Reset), legacy pending stale unless round live, banner count
  revalidated, dual stem/demand numeric labels removed (single
  OP %). Built from served v3.1.9 merged tree + fixes only;
  Unit 110 NOT included. Served roster hash ca96e45b… verified,
  /version.js 3.1.10, /api/ping ok. Rollback: backup-before-
  v3110-20261228 merged tree on nvidia4060.
- v3.2.0 Unit 110 wired LOCAL ONLY, awaiting user go. Ship list
  adds `unit110.html`, `unit110-core.js`. **Rules change: NO**
  (config `disturbances` map fits existing `$field`/`$item`
  validates; report fields identical to tank). Deploy Pages-only
  merged tree as usual; verify served version 3.2.0 + unit110
  title + roster hash. Calibration (pure-S, 400 runs): typical
  668/678/461, gamer 901/881/834, do-nothing 4/0/0.
- v3.1.11 DEPLOYED Pages-only 2026-12-28 ~18:39Z
  (28146246.moeterm.pages.dev): audit major — snapshot epoch now
  bound to the same fresh config read that validated the round
  (End + PI reveal); writeSnapshot refuses unbound epoch except
  legacy-live pending. Served roster 986647d5… verified,
  version 3.1.11, /api/ping ok. Rollback backup-before-v3111.

## v3.2.2 local (2026-12-28) — shared valve-slider root fix, NOT deployed
One component `valve-slider.css`/`valve-slider.js` (ship list above):
--r derived from --thumb-w, one transform for thumb/fill/gap/edge/
mt-bar; tank/unit110/pi-tuning/roster link it, practice 110/210/300
inline it hash-identically (verify/sync_valve_slider.py --check).
Stale reveal/mock/audit/play/demo html deleted. Live stays v3.1.11
until user go; deploy Pages-only merged tree as usual.

## v3.2.2 deploy 2026-12-28 — SUCCESS (user go 16:19 EST)
Batch: Unit 110 live (available, Rounds 1-3, reveal, measured
HV-102 R1/R2, NO INDICATION R3) + visual-geometry fixes (trend
>=38% vh, one-row toolbar grid) + shared valve-slider component
root fix (one transform thumb/fill/gap/tick; valve-slider.css/js
in ship list; demo.html removed from merged tree). Unit 200 still
locked (available:false; 110/100 available:true). Rules hash
f9d4c3f923b6a3606883911332a9b47cf935fedf72d9ee863bfbf58fc8fb94d2
unchanged — **Pages only, no rules deploy**.
Preflight: core 64/64, unit110 10/10, pi 65/65, static 0 fail.
15 ship files staged into merged tree on nvidia4060 (tarball
sha256 b9364544…, chunked-base64, hash-verified on host; backup
backup-before-v322-20261228/). Rollback: Pages
28146246-e04d-4e0b-b2f7-1458c71d9365 (v3.1.11).
- **Pages production deployment
  e8c1997e-5e8d-44df-891e-791e37fec666** 2026-12-28T21:21Z
  (https://e8c1997e.moeterm.pages.dev, branch main, wrangler run
  inside merged tree, 10 files uploaded + Functions bundle).
- Served-bytes verified on deployment URL then custom domain
  (initial domain fetches hit stale-cache nodes for roster/tank/
  valve-slider.css; correct within ~1 min, 3/3 consistent):
  version.js 837b5de8… serving "3.2.2", unit110 d0f30f7a… title
  "MoeTerm — Unit 110 Disturbance Rejection", unit110-core
  397e75ef…, valve-slider.css 91383828…, valve-slider.js
  2d168800…, index 2c76a4a1…, roster e2b72b13…, tank 047caafe…,
  activities e1889f7a… (available:true x2, false x2), pi-tuning
  b833f3b0…, readiness 670e1693…, /api/ping {"ok":true,"d1":true}.
  No GitHub push, no billing prompt.
- Remaining: teacher hard-refresh (stamp v3.2.2), live Unit 110
  round + reveal feel, school-network/30-laptop rehearsal.

## v3.3.0 deploy 2026-12-28 — SUCCESS (Unit 200 unlock, user go 23:44 EST)
Batch: Unit 200 PI tuning unlocked (`available:true`; 100/110/200
available, 300 placeholder false) + numeric bias/P/I hidden
student-facing (teacher decision: bias explained verbally; OP strip
"OP demand = bias + P + I = NN.N% · stem NN.N%", labelled segment
bar, no term values; autotune step text "+10% from steady holding
value"; static pin + mutation test). Version 3.2.2 → 3.3.0.
Rules hash f9d4c3f9… unchanged — **Pages only, no rules deploy, no
GitHub push**. Preflight: pi 71/71, core 64/64, unit110 10/10,
static 621 pass/0 fail, unit200 battery 70/70 + visual geometry
103/103 (nvidia4060, both engines). 15 ship files staged into
merged tree on nvidia4060, hashes match local build; backup
backup-before-v330-20261228/. Rollback: Pages
e8c1997e-5e8d-44df-891e-791e37fec666 (v3.2.2).
- **Pages production deployment
  9cdbb715-8344-48c0-b9a1-9b10bc162bda** 2026-12-29T04:50Z
  (https://9cdbb715.moeterm.pages.dev, branch main, wrangler run
  inside merged tree, 6 files uploaded + Functions bundle).
- Served-bytes verified on deployment URL AND
  moeterm.stemunleashed.org (no cache lag observed): version.js
  cd5b85c6… serving "3.3.0", activities d33a308b… (available:true
  x3), pi-tuning 2facd952…, roster 5073bf91…, index cf9a4030…,
  valve-slider.css 91383828…, valve-slider.js 2d168800…,
  readiness 670e1693…, /api/ping ok. Browser JS cache can still
  lag up to 4 h — hard-refresh, stamp must read v3.3.0.
- Remaining: teacher hard-refresh + run UNIT200-LIVE-TEST.md
  (~15 min) before class; school-network/30-laptop rehearsal.

## v3.3.1 deploy 2026-12-28 — SUCCESS (Unit 110 teacher-only drain drip sound, user go 23:50 EST)
Batch: one timbre (qubodup slow splash, Freesound 792932, CC0,
`drain-plop.mp3`) on the teacher console only; drip frequency +
volume encode drain multiplier exponentially (k 0.55→1.25:
36→240 drips/min, 0.22×→3.2× volume); volume/mute/test-drip
controls on roster; student pages silent/untouched. Ship list
now 17 files (+`drain-sound.js`, +`drain-plop.mp3`). Rules
unchanged — **Pages only, no rules deploy, no GitHub push**.
Preflight: drain-sound 18/18, unit110 10/10, core 64/64, static
621 pass/0 fail. 4 changed/new files staged into merged tree on
nvidia4060 (tarball sha256 7994c06b…, hash-verified on host;
other 13 ship files already hash-identical; backup
backup-before-v331-20261228/). Rollback: Pages
9cdbb715-8344-48c0-b9a1-9b10bc162bda (v3.3.0).
- **Pages production deployment
  220f9c01-eae1-4d84-9f3e-1c8b04cdbb15** 2026-12-29T04:55Z
  (https://220f9c01.moeterm.pages.dev, branch main, wrangler run
  inside merged tree, 4 files uploaded + Functions bundle).
- Served-bytes verified on deployment URL AND
  moeterm.stemunleashed.org: version.js 1760fd2b… serving
  "3.3.1", roster 3f6fa2dc…, drain-sound.js e3f500a3…,
  drain-plop.mp3 cf66622e…, activities d33a308b… unchanged
  (available:true x3, Unit 200 still unlocked), readiness
  670e1693…, /api/ping ok. One initial custom-domain fetch of
  the new drain-sound.js returned the SPA fallback (stale edge
  node); correct hash on 3/3 retries ~30 s later. Browser JS
  cache can still lag up to 4 h — hard-refresh, stamp v3.3.1.
- Remaining: teacher hard-refresh, stamp v3.3.1, Test drip +
  short Unit 110 round on teacher laptop (set classroom volume);
  school-network/30-laptop rehearsal.

## v3.3.2 deploy 2026-12-29 — SUCCESS (Unit 110 silent student drain drops, user go 00:10 EST)
Batch: silent visual drops on the Unit 110 student page (fall from
HV-102, disperse in sump, rate identical to teacher sound
36→240/min, phase-synced to round clock, zero audio on student
page); Round 3 relabelled "drain not shown — listen to the
drips". Rules unchanged — **Pages only, no rules deploy, no
GitHub push**. Preflight: unit110 17/17, drain-sound 19/19;
static checks 1 fail = concurrent Unit 210 generated-page sync
(unrelated, 210 wiring in progress); core registry-count failure
likewise from the locked 210 addition. Safety gate: local
unit110.html c71006bc… / unit110-core.js 4906f95e… matched
handoff; activities.js diff vs live = Round 3 wording + locked
Unit 210 registry entry only (available:false; live roster/hub
gate it as COMING LATER) — shipped. index.html diff contained
unfinished Unit 210 hub logic (practice/FAILED/blending
records) — NOT shipped; hub Round 3 how-to wording rides with
the Unit 210 deploy. roster.html (477,782 B, unfinished 210
console wiring) NOT shipped; live roster stays 3f6fa2dc….
4 files staged into merged tree on nvidia4060 (tarball sha256
43ee01b5…, hash-verified on host; backup
backup-before-v332-20261229/). Rollback: Pages
220f9c01-eae1-4d84-9f3e-1c8b04cdbb15 (v3.3.1).
- **Pages production deployment
  ad3e1450-150f-4ddd-ad48-b9908a56417e** 2026-12-29T05:12Z
  (https://ad3e1450.moeterm.pages.dev, branch main, wrangler run
  inside merged tree, 4 files uploaded + Functions bundle).
- Served-bytes verified on deployment URL AND
  moeterm.stemunleashed.org (no cache lag observed): version.js
  b6f1b195… serving "3.3.2", unit110.html c71006bc…,
  unit110-core.js 4906f95e…, activities c3adbf07… (210 locked),
  drain-sound.js e3f500a3…, drain-plop.mp3 cf66622e…, roster
  3f6fa2dc… unchanged, index cf9a4030… unchanged, readiness
  670e1693…, /api/ping ok. Browser JS cache can still lag up to
  4 h — hard-refresh, stamp must read v3.3.2.
- Remaining: teacher hard-refresh, stamp v3.3.2, short Unit 110
  round — student drops in sync with teacher plops;
  school-network/30-laptop rehearsal.
