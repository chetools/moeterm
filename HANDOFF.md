# MoeTerm — handoff (2026-12-27)

Complete state for continuing MoeTerm work in another account/tool.
Read this first, then `firebase/HANDOFF.md` for Firebase detail.

## What MoeTerm is

A 4-hour Grade 12 chemical-engineering workshop (Moeller High School,
AP Chem / AP Calc), ~30 student laptops running a browser DCS/process
control simulator, instructor laptop driving a projector leaderboard
with mini sparklines. Site: https://moeterm.stemunleashed.org
(Cloudflare Pages, repo `chetools/moeterm`). Classroom constraint:
outbound HTTPS 443 only; `*.stemunleashed.org` to be allowlisted with
school IT ahead of time. No tunnel from the classroom laptop (school
Wi-Fi often blocks port 7844).

Carlos's working preferences: hates navigating web UIs — copy-paste
CLI/scripts and prepared files first, console clicks only where no
CLI/API equivalent exists, and say explicitly which those are.
Precise, bounded reports; follow stated limits literally. Prefer
no-telemetry options where equivalent. Never ask him to send
passwords in chat.

## Repository layout (this repo)

- `index.html` — student registration ("Join the Workshop"): choose a
  unique workshop name while joining is open.
- `roster.html` — **MoeTerm Roster**, instructor console: teacher
  sign-in, Open joining / Admit one / Lock roster, roll-call list
  with rename/delete, live leaderboard with 30 s sparklines, export,
  reset.
- `demo.html` — practice activity (simulated pv/score) reporting
  under the registered name.
- `projector.html` — redirect to `roster.html` (old links).
- `readiness.html` — original readiness-check page, preserved.
- `moeterm.css`, `firebase-reporter.js`, `firebase-config.js` —
  shared styling (UC red/black palette, no UC logo, responsive for
  iPhone/iPad/Chromebook/wide monitors), student identity+reporter,
  Firebase web config (identifiers, not secrets).
- `functions/api/[[path]].js`, `migrations/` — earlier Cloudflare
  Pages Function + D1 telemetry API (`/api/ping`, rooms, heartbeat,
  control). Still deployed; keep `/api/ping` working.
- `firebase/` — Firebase backend package: `database.rules.json`,
  `setup-cli.sh`, `README.md`, `SETUP-AND-TEST.md`, `HANDOFF.md`,
  `tests/roster-e2e.mjs` (automated live-rules test).
- `home-server/` — fallback aggregator prototype (zero-dependency
  Node server, WebSocket + HTTPS polling, generic activity schema,
  load-tested locally, not deployed). See its README.

## Identity design (Carlos's, implemented 2026-12-27)

Students register a unique self-chosen name at session start while
the instructor has joining open; duplicates rejected as taken
(normalized comparison: "Nova" / "nova" / "N o v a" collide). The
instructor reads names aloud for roll call, deletes any name with no
hand raised, then locks the roster. After locking, Firebase rules
accept student writes only from roster identities, only under their
registered name/code. Latecomers: **Admit one** allows exactly one
registration (atomic slot decrement enforced in rules), then joining
closes again. Instructor rename/delete act live; deletion stops that
student's reporting immediately and they cannot rejoin unless
admitted. The name persists across activities and appears on the
student's screen and the board. Threat model: an outside attacker
with the link can only claim a name during the open window, where it
appears on the roll call with no hand raised and gets deleted; after
lock, misbehaviour is attributable to a verified name. Scores remain
self-reported (client-computed) — fine for a workshop leaderboard,
not for graded assessment. App Check was discussed and not adopted;
identity friction + roll call is the chosen control.

## Firebase state (verified 2026-12-27, do not redo)

- Project display name **My Project 105**, ID
  `shining-courage-479517-f3`, free **Spark** No-cost, no billing
  linked (reused dormant Google Cloud project; account hit its
  project-creation limit). **Never click Upgrade / link billing.**
  Do not touch the separate active Gemini project with charges.
- Auth: **Anonymous** (students) + **Email/Password** (teacher)
  enabled; teacher user exists (Carlos knows email/password; UID is
  an identifier recoverable from Authentication → Users).
- Realtime Database us-central1:
  `https://shining-courage-479517-f3-default-rtdb.firebaseio.com`
- `setup-cli.sh` ran successfully: `/teachers/<UID> = true` set and
  verified, original rules deployed, Web app `moeterm` registered,
  `firebase-config.js` completed.
- Local test passed end to end (pre-roster version): demo reported,
  projector showed card + sparkline + no-signal dimming.

## Deployment state (as of 2026-12-27 ~09:35 EST)

- Pre-roster pages deployed to Cloudflare Pages (deployment
  `6ee4e17d`, 09:11 EST, verified by served bytes). Roster pages
  staged in a merged tree by the deploying account, **not yet
  deployed**, held pending the rules redeploy.
- **Blocking steps, Carlos only** (need his Google account):
  1. Redeploy rules from the unzipped `firebase/` folder:
     `npx -y firebase-tools@latest deploy --only database --project shining-courage-479517-f3`
     (run `firebase login` first if needed; answer No to
     Gemini/telemetry prompts).
  2. Confirm `moeterm.stemunleashed.org` under Firebase console →
     Security → Authentication → Settings → Authorized domains
     (console-only; without it sign-in fails
     `auth/unauthorized-domain`).
- Then deploy roster pages (root `index.html` = registration,
  `readiness.html` preserved, `/api` worker unchanged) and verify
  by served bytes: `/`, `/roster.html`, `/demo.html`,
  `/readiness.html`, `/api/ping` all 200 with correct content.
- Then Carlos runs the automated test in his terminal:
  `TEACHER_EMAIL=... TEACHER_PASSWORD='...' node firebase/tests/roster-e2e.mjs`
  (14 PASS/FAIL checks in a throwaway room, self-cleaning).
- Then device test: desktop Roster + iPhone/iPad registration,
  duplicate rejection, lock, admit-one, delete, rename, history
  recovery after refresh, layout checks at phone/tablet/
  Chromebook/wide widths. Detail in `firebase/SETUP-AND-TEST.md`.

## Architecture notes

- Students sample 10 Hz, report batched every 0.5 s; latest-state
  node per student plus append-only 30 s history ring in Firebase;
  Roster merges live child events with `localStorage` history.
  ~31 connections vs Spark's 100 cap; ~0.9–2.2 GB/4 h projector
  download vs 10 GB/month. Live store, not archive: export JSON
  for session records.
- Generic activity contract: new student page imports
  `firebase-reporter.js`, requires roster registration, reports
  `{ data, series }`; teacher sets room config (title/sortBy/
  sparkKey/fields). No backend change per activity within rule
  bounds (strings ≤128 chars, one nesting level).
- Alternatives considered and set aside: home-desktop aggregator
  behind named tunnel `moeterm-api.stemunleashed.org` (kept as
  fallback in `home-server/`), Cloudflare Durable Object, printed
  join codes, App Check/reCAPTCHA, server-authoritative scoring.
- MCP: Cloudflare official remote MCP `https://mcp.cloudflare.com/mcp`
  (OAuth); Firebase MCP via `npx -y firebase-tools@latest mcp`
  (uses `firebase login` credentials).

## Paste-ready prompt for the next account

> Repo `chetools/moeterm`. Read `HANDOFF.md` first, then
> `firebase/HANDOFF.md` — complete state as of 2026-12-27.
> Continue in order: (1) confirm with me that the Firebase rules
> redeploy and authorized-domain steps are done (both need my
> Google account; walk me through the fewest clicks for the
> console step), (2) deploy the roster pages to the Cloudflare
> Pages project serving moeterm.stemunleashed.org preserving
> `readiness.html` and the `/api` worker, verify `/`,
> `/roster.html`, `/demo.html`, `/readiness.html`, `/api/ping`
> by served bytes, (3) have me run `firebase/tests/roster-e2e.mjs`
> in my terminal and interpret the PASS/FAIL lines, (4) walk me
> through the device/layout test. Commit and push all changes to
> GitHub. Do not link billing or upgrade Firebase from Spark.
> I prefer copy-paste CLI/scripts over web-UI navigation, and
> teacher credentials never enter chat.
