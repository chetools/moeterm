# MoeTerm Firebase — handoff to the account with Cloudflare credentials

Written 2026-12-27. Carlos is moving this work to a separate Muse
account that holds his Cloudflare credentials. This file is the
complete state; nothing else from the originating account is needed.

## What MoeTerm is

A 4-hour Grade 12 chemical-engineering workshop (Moeller High
School, AP Chem / AP Calc): ~30 student laptops run a browser DCS
simulator, Carlos's laptop drives a projector leaderboard with mini
sparklines. This Firebase variant is the score-aggregation backend:
students report anonymously to Firebase Realtime Database, the
teacher-signed-in projector reads the room live. No server, Worker,
Durable Object, or tunnel is involved; browsers talk directly to
Firebase over HTTPS/WSS 443, which is the point (school port
limitations). A home-desktop aggregator design also exists as a
fallback; do not disturb it.

Carlos's working preferences: he hates navigating web UIs — default
to copy-paste CLI/scripts and prepared files, reserving console
clicks for steps with no CLI/API equivalent, and say explicitly
which those are. Prefer no-telemetry options where equivalent.
Give precise, bounded reports; follow stated limits literally.

## State as of 2026-12-27 (all verified, do not redo)

- Firebase project: display name **My Project 105**, project ID
  `shining-courage-479517-f3`, on free **Spark** No-cost
  ($0/month), no billing account linked. It is a reused dormant
  Google Cloud project because Carlos's account hit its Firebase
  project-creation limit. **Never click Upgrade or link billing.**
- Authentication: **Anonymous** and **Email/Password** enabled.
  A teacher Email/Password user exists; Carlos knows the email and
  password. Do not ask him to send the password in chat — he types
  it into the projector page himself.
- Realtime Database created in **us-central1**:
  `https://shining-courage-479517-f3-default-rtdb.firebaseio.com`
- `setup-cli.sh` in this package was run successfully on
  2026-12-27: teacher grant `/teachers/<teacher UID> = true` set
  and verified, `database.rules.json` deployed, Web app `moeterm`
  registered. (The teacher UID is an identifier, not a credential;
  it is recoverable from Authentication → Users or
  `database:get /teachers` if ever needed.)
- `public/firebase-config.js` is complete with the real
  apiKey/appId. These values identify the project and are not
  secrets; security comes from the database rules.
- Local test passed end to end on 2026-12-27: demo claimed a
  student code and reported score/pv/sp; teacher projector showed
  the card with sparkline; card dimmed with "no signal" when the
  demo stopped reporting, as designed.
- **Roster identity system implemented in this package on
  2026-12-27 (Carlos's design), not yet deployed or live-tested:**
  students register a unique chosen name at `index.html` while the
  teacher has joining open on `roster.html` (the MoeTerm Roster
  instructor console, replacing `projector.html`, which now
  redirects there); duplicates are rejected as taken (normalized
  comparison, so "Nova" / "nova" / "N o v a" collide); the teacher
  reads the roll call aloud, deletes names with no hand raised, and
  locks the roster — after locking, rules accept student writes
  only from roster identities under their registered name/code.
  **Admit one** allows exactly one late registration (atomic slot
  decrement enforced in rules), then joining closes again. Teacher
  rename/delete act live; deletion stops that student's reporting
  immediately. The name persists across activities. Styling:
  UC red/black palette and Gotham-style headings, no UC logo,
  process-flow motif, responsive for iPhone/iPad/Chromebook/wide
  monitors with capped content width. Syntax and name-helper unit
  checks pass; the new rules have **not** been run against the
  live database or an emulator yet, so the device test below is
  also the rules test. **The new `database.rules.json` must be
  redeployed before the new pages can register anyone** (step 2).

## Remaining work, in order

1. **Authorized domain (console-only, Carlos clicks).**
   Firebase console → project My Project 105 → Security →
   Authentication → Settings → Authorized domains → Add domain:
   `moeterm.stemunleashed.org`. (localhost is authorized by
   default; add a `*.pages.dev` preview domain only if testing on
   a Pages preview URL.) Without this, sign-in on the deployed
   site fails with `auth/unauthorized-domain`. This is the one
   remaining step with no CLI equivalent — walk Carlos through it
   in as few clicks as possible, or confirm he has done it.

2. **Redeploy rules, then deploy to Cloudflare Pages.**
   First the rules (copy-paste, from the unzipped `firebase/`
   folder, after `firebase login`):
   `npx -y firebase-tools@latest deploy --only database --project shining-courage-479517-f3`
   Then deploy the contents of `firebase/public/` (`index.html`,
   `roster.html`, `demo.html`, `projector.html`, `moeterm.css`,
   `firebase-reporter.js`, `firebase-config.js`) into the existing
   Cloudflare Pages project serving `moeterm.stemunleashed.org`, at
   the site root. `index.html` is the student registration page and
   becomes the root page; preserve the existing readiness-check
   page under another name (e.g. `readiness.html`) rather than
   deleting it. Inspect how that Pages project is currently
   deployed (git-connected vs direct upload) before changing
   anything. Then verify HTTP 200 for:
   - `https://moeterm.stemunleashed.org/` (registration)
   - `https://moeterm.stemunleashed.org/roster.html`
   - `https://moeterm.stemunleashed.org/demo.html`

3. **Automated roster test (run first, right after deploying
   rules).** `tests/roster-e2e.mjs` in this package exercises the
   live rules in a throwaway room and cleans up: registration
   rejected while closed, duplicate-name rejection, reporting only
   for roster identities, lock, admit-one exactly once, delete
   stops reporting, rename. Carlos runs it in his own terminal so
   the teacher password never enters chat:
   `TEACHER_EMAIL=... TEACHER_PASSWORD='...' node tests/roster-e2e.mjs`
   (Node 18+, no dependencies; prints PASS/FAIL per check).
   Prof can also drive the deployed pages in a browser as a
   student while Carlos works the Roster controls, and check
   layouts at phone/tablet/Chromebook/wide widths.

4. **Device + roster test with Carlos (desktop + iPhone + iPad,
   Chromebook-width window).** This also validates the new rules.
   - Desktop: open `https://moeterm.stemunleashed.org/roster.html`,
     Carlos signs in as teacher, clicks **Reset room** (clears the
     local-test student), then **Open joining**.
   - iPhone Safari: open `https://moeterm.stemunleashed.org/`,
     register a name; it appears in the roll-call list. Open the
     practice activity; a card with that name appears on the board
     within ~1 s, sparkline growing. Check phone layout/margins.
   - iPad Safari: register a *different* name; board ranks two.
     Try the iPhone's name (and a spacing variant) — must be
     rejected as taken. Check tablet layout.
   - **Lock roster** on desktop: a new registration is refused.
     **Admit one**: exactly one more registration succeeds, the
     next is refused. **Delete** a name: that student's reporting
     stops and their card disappears. **Rename** updates their
     screen and the board.
   - History recovery: run 35+ s, refresh the Roster tab. Cards
     return with the full 30-second sparkline already drawn.
   - Disconnect: close the iPhone demo; its card dims with
     "no signal" within a few seconds; iPad keeps updating.
   - Reset: close both demos first, then **Reset room**. Roster
     and board empty, joining closed.

## Design facts (so you don't have to re-derive them)

- Students sign in anonymously and register a unique chosen name
  (plus an auto display code, e.g. `K7P-3QX`) over a hidden
  persistent UUID, only while joining is open or via admit-one;
  the teacher verifies the roster by roll call and locks it.
  Rules then accept writes only from roster identities.
- Sampling 10 Hz, reports every 0.5 s (5 points batched), each
  student overwriting only their own latest-state node; append-only
  history point nodes form a 30-second ring (~300 points/student
  max). Projector uses live child-event listeners plus
  `localStorage` sparkline history.
- Rules enforce teacher-only room reads/config/export/reset.
  Rules cannot provide true rate limiting — accepted.
- Capacity estimate: ~31 connections vs Spark's 100 cap; projector
  downloads ~0.9 GB/4 h at 4 Hz, ~2.2 GB at 10 Hz vs 10 GB/month.
- Failure decoder is at the end of `SETUP-AND-TEST.md` in this
  package.

## Paste-ready prompt for Carlos to give the other account

> Attached is `moeterm-firebase.zip`. Read `firebase/HANDOFF.md`
> inside it first — it is the complete state of the MoeTerm
> Firebase backend as of 2026-12-27, including what is already
> verified done and the new roster identity system. Do the
> remaining work in order: (1) confirm with me that
> `moeterm.stemunleashed.org` is added under Firebase
> Authentication authorized domains (console-only step; walk me
> through the fewest clicks), (2) redeploy `database.rules.json`
> with the Firebase CLI, then deploy the contents of
> `firebase/public/` into the existing Cloudflare Pages project
> serving `moeterm.stemunleashed.org` at the site root
> (`index.html` becomes the student registration page; preserve
> the readiness-check page under another name), and verify `/`,
> `roster.html`, and `demo.html` return 200, (3) walk me through
> the desktop/iPhone/iPad roster and device test in the handoff,
> including duplicate-name rejection, lock, admit-one, delete,
> and layout checks on phone/tablet/Chromebook widths. Before
> the device test, have me run tests/roster-e2e.mjs in my own
> terminal (teacher credentials stay out of chat) and report
> the PASS/FAIL lines.
> Do not link billing or upgrade the Firebase project from Spark.
> I prefer copy-paste CLI/scripts over web-UI navigation.
