# MoeTerm on Firebase — generic classroom telemetry, no server to run

Students sample at 10 Hz and report batched points every 0.5 s to Firebase
Realtime Database. Firebase holds the **latest report per student** plus a
rolling **30-second history ring** of appended points (pruned in the same
atomic write). The projector reads that ring once on startup, then live
child events deliver only new reports — it never re-downloads the window —
and merges everything into its own `localStorage` history. At 30 students that is 60 writes/second and roughly
0.5 GB of projector downloads per 4-hour workshop — inside the free Spark
plan (100 simultaneous connections, 1 GB stored, 10 GB/month downloads).
Classroom traffic is outbound HTTPS/WSS 443 to Google only.

## One-time setup (~10 minutes, in your Google account)

I cannot create the Firebase project for you — it has to live in your
Google account. Everything else is in this folder.

1. **Create the project.** [Firebase console](https://console.firebase.google.com)
   → Add project → name it (e.g. `moeterm`) → Google Analytics **off** →
   Create. Stay on the free **Spark** plan; do not add a billing account.
2. **Authentication.** Build → Authentication → Get started → Sign-in method:
   enable **Anonymous** (students) and **Email/Password** (teacher).
   Then Users → Add user: your teacher email + a password. Copy that
   user's **UID**.
3. **Realtime Database.** Build → Realtime Database → Create database →
   location `us-central1` → **Locked mode**.
4. **Mark yourself teacher.** In the database Data tab, add a node:
   `teachers` → child named your UID → value `true`.
   (Console edits bypass security rules; this is the one manual grant.
   Only UIDs listed under `teachers/` can read the whole room, set room
   config, export, or reset.)
5. **Paste the rules.** Realtime Database → Rules tab → replace everything
   with the contents of `database.rules.json` → Publish.
6. **Register the web app.** Project settings (gear) → Your apps → Web
   (`</>`) → nickname `moeterm` → copy the `firebaseConfig` object into
   `public/firebase-config.js`, replacing the placeholders. These values
   identify the project and are not secrets; the rules are the security.
7. **Authorized domain.** Authentication → Settings → Authorized domains →
   add `moeterm.stemunleashed.org` (and any domain you test from).

Then put `public/` on Cloudflare Pages with the rest of the site (or use
Firebase Hosting: `npx firebase-tools deploy --only hosting,database`
from this folder after `firebase login` and `firebase use <project-id>`).

**Test:** open `roster.html` (sign in with the teacher account), click
**Open joining**, then open `index.html` in a second browser/profile and
register a name. The name appears in the roll-call list; click **Lock
roster**, then open `demo.html` in the student browser — the practice
activity reports under that name and appears on the Roster board.

## Using it in an activity

```js
import { MoeFirebaseReporter } from "./firebase-reporter.js";

const reporter = new MoeFirebaseReporter({ room: "moeterm", activity: "pid-duel" });
await reporter.init();   // anonymous auth; requires a registered roster name
nameEl.textContent = reporter.name;    // chosen at registration, persistent
codeEl.textContent = reporter.displayCode;
setInterval(() => reporter.sample({ pv }, t), 100);        // sample 10 Hz
reporter.start(() => ({ data: { score, pv, sp, status }, t })); // report 2 Hz
```

- `data` is any flat JSON object (one level of nesting allowed); the
  projector auto-renders it, sorted by `data.score`.
- Room config at `rooms/<room>/config` (teacher-writable only):
  `{ title, sortBy, sortDir, sparkKey, sparkRefKey, fields }` — set it in
  the console Data tab or from a teacher page; new activities need no
  rule changes.
- URL parameters: `?room=<room>` on all pages; `&history=30` on the Roster.
- Student identity: at session start the teacher opens joining on the
  Roster page; each student registers a unique chosen name at
  `index.html` (duplicates are rejected with "has been taken"). The
  teacher reads the roll call aloud, deletes any name with no hand
  raised, and locks the roster. After locking, rules accept student
  writes only from roster identities. Latecomers use **Admit one**
  (exactly one new registration, then joining closes again); the
  teacher can rename or delete any identity at any time, which stops
  that student's reporting immediately. The name persists across
  activities and appears on the student's screen and the board.

## Security model

- Students sign in anonymously; each can write **only their own node**
  (`rooms/<room>/students/<their-uid>`), only while their uid is on the
  teacher-verified roster, and only under their registered name/code.
  Registration is possible only while the teacher has joining open (or
  for exactly one admission in admit-one mode, enforced by an atomic
  slot decrement in the claim update). They cannot read other students.
- Only UIDs under `teachers/` can read the room, write config, export,
  or reset. The projector requires the teacher email/password sign-in.
- Rules validate shape: required fields, code length, numeric series
  points, server timestamp freshness, no extra top-level fields.
- Known limits of rules-only security: no true rate limiting (a student
  could write faster than 2 Hz and burn download quota — the whole
  workshop is ~0.5 GB of a 10 GB allowance, so abuse has to be sustained
  and obvious), and scores are self-reported, as with the home server.
- Data at rest is chosen display names + codes + scores on Google
  infrastructure. Students pick their own workshop name; no real names
  are required.

## Files

- `database.rules.json` — paste into the console Rules tab (step 5).
- `public/firebase-config.js` — your project's config (step 6).
- `public/index.html` — student registration (choose a unique name).
- `public/roster.html` — MoeTerm Roster, the instructor console:
  open/lock joining, admit-one, roll call with rename/delete, live
  board with 30 s localStorage history, export, reset.
- `public/projector.html` — redirect to `roster.html` (old links).
- `public/moeterm.css` — shared styling (UC red/black palette, no UC
  logo; responsive for phone, tablet, Chromebook, wide monitors).
- `public/firebase-reporter.js` — student identity + reporter.
- `public/demo.html` — practice activity for smoke-testing.
- `tests/roster-e2e.mjs` — automated live-rules test in a throwaway
  room (teacher credentials via environment, never in chat):
  `TEACHER_EMAIL=... TEACHER_PASSWORD='...' node tests/roster-e2e.mjs`
- `firebase.json` — only needed for the optional CLI deploy path.
