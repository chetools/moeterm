# MoeTerm Firebase — precise setup and test

You need: the `moeterm-firebase.zip` package, a Google account, and
access to the existing Cloudflare Pages project for
`moeterm.stemunleashed.org`. Nothing runs on the desktop; it is only
where you do the console setup. The pages themselves will live on
Cloudflare Pages, so desktop, iPhone, iPad, and student laptops all
just open URLs.

## Part 1 — Firebase project (desktop browser, ~10 min)

1. Go to https://console.firebase.google.com and sign in with the
   account that owns **My Project 105**.
2. Do **not** create a new project: this account hit its project
   limit on 2026-12-27, and its Firebase home showed no Firebase
   projects. Instead reuse the dormant Google Cloud project
   **My Project 105** (project ID `shining-courage-479517-f3`;
   its Billing page confirmed on 2026-12-27 that no billing
   account is linked, so it lands on free **Spark**):
   **Get started by setting up a Firebase project** → scroll to
   the bottom → **Add Firebase to Google Cloud project** → type
   `My Project 105` → select the entry whose ID is
   `shining-courage-479517-f3` → **Open project** / **Continue** →
   accept the Firebase Terms if prompted → Google Analytics
   **off** / skip, AI assistance off → **Add Firebase**.
   Verify the project shows the **Spark** plan; if it shows
   Blaze or asks you to link billing, stop — do not link a
   billing account. Optional but recommended: gear icon →
   **Project settings** → rename the display name to `moeterm`
   (the project ID stays `shining-courage-479517-f3`, and the
   `firebaseConfig` in step 7 will show that ID — that is
   expected, copy it verbatim).
3. Left menu: **Security → Authentication → Get started** (or use **Search for products** and type `Authentication`).
   - **Sign-in method** tab → **Anonymous** → Enable → Save.
   - **Email/Password** → Enable (first toggle only; leave
     "Email link" off) → Save.
   - **Users** tab → **Add user** → your teacher email + a password
     you will type on the projector laptop → Add user.
   - In the users table, copy that user's **User UID**. You need it
     in step 5.
4. Left menu: **Databases & Storage → Realtime Database → Create database** (or search `Realtime Database`).
   - Location: **us-central1**.
   - Security rules: **Start in locked mode** → Enable.
**Copy-paste alternative for steps 5–7:** from the unzipped
`firebase/` folder in a terminal with Node.js, run
`bash setup-cli.sh`. It prompts for the teacher UID, sets
`/teachers/<UID> = true`, deploys `database.rules.json`, registers
the Web app, and prints the config (paste `apiKey`/`appId` into
`public/firebase-config.js`; the other fields are prefilled).
Step 8 (authorized domains) is console-only. The UI steps below
remain as the fallback.

5. **Data** tab: hover the root node, click **+**, name `teachers`,
   click **+** on that row, name = the teacher UID from step 3,
   value `true` (no quotes) → **Add**.
   Only UIDs listed under `teachers/` can read the room, export, or
   reset. Console edits bypass security rules, which is why this one
   grant is done by hand.
6. **Rules** tab: delete everything in the editor, paste the entire
   contents of `database.rules.json` from the package → **Publish**.
7. Gear icon (top left) → **Project settings** → scroll to
   **Your apps** → click the Web icon **`</>`** → nickname `moeterm`
   → **Register app** (do not check Firebase Hosting) → copy the
   `firebaseConfig` object shown. Keep that tab open.
8. **Authentication → Settings → Authorized domains → Add domain**:
   add `moeterm.stemunleashed.org`. Also add `localhost` if you want
   the local desktop test in Part 3, and your `*.pages.dev` preview
   domain if you test on a Pages preview URL.

## Part 2 — Put your config into the package

9. Unzip `moeterm-firebase.zip`. Open `public/firebase-config.js`
   and replace the five placeholder values with the ones from step 7,
   exactly as shown there (especially `databaseURL` — copy it
   verbatim; it differs by region). These values identify the
   project and are not secrets; the rules from step 6 are the
   security.

## Part 3 — Test locally on the desktop (optional but recommended)

10. In a terminal, from the unzipped folder:
    `cd public && python3 -m http.server 8000`
    (Windows: `py -m http.server 8000`.)
11. Open `http://localhost:8000/roster.html`, sign in with the teacher
    email/password, and click **Open joining**.
12. In a second browser or profile (so it gets its own anonymous
    identity), open `http://localhost:8000/index.html`, register a
    name, and confirm it appears in the Roster roll-call list. Try
    registering the same name from a third profile — it must be
    rejected as taken. Click **Lock roster**; a further registration
    attempt must be refused. Then open `demo.html` in the student
    browser: within a second the practice activity appears on the
    Roster board under the registered name, sparkline growing.
    Also verify **Admit one** allows exactly one late registration,
    and **Delete** on a name stops that student's reporting.

## Part 4 — Deploy to Cloudflare Pages (the other account)

13. Hand the other account the unzipped folder with
    `firebase-config.js` already filled in, plus this instruction:

    > First redeploy the database rules (the roster identity system
    > needs the new `database.rules.json`): from the unzipped
    > `firebase/` folder, `npx -y firebase-tools@latest deploy
    > --only database --project shining-courage-479517-f3` after
    > `firebase login`. Then deploy the contents of
    > `firebase/public/` (`index.html`, `roster.html`, `demo.html`,
    > `projector.html`, `moeterm.css`, `firebase-reporter.js`,
    > `firebase-config.js`) into the existing Cloudflare Pages
    > project serving `moeterm.stemunleashed.org`, at the site root.
    > `index.html` becomes the student registration page at the root;
    > preserve the existing readiness-check page under another name
    > (e.g. `readiness.html`) rather than deleting it. Verify these
    > return 200: `/`, `/roster.html`, `/demo.html`.

    No server, Worker, Durable Object, or tunnel is involved in the
    Firebase variant; Pages serves static files and the browsers
    talk directly to Firebase over HTTPS/WSS 443.

## Part 5 — Device test (desktop + iPhone + iPad)

14. **Desktop:** open `https://moeterm.stemunleashed.org/roster.html`,
    sign in as teacher, click **Open joining**.
15. **iPhone (Safari):** open `https://moeterm.stemunleashed.org/`,
    register a name; it appears in the Roster roll-call list. Open
    the practice activity; within ~1 s a card with that name appears
    on the board and its sparkline grows. Check the layout margins.
16. **iPad (Safari):** register a *different* name the same way; the
    board now ranks two students. Try the iPhone's name on the iPad —
    it must be rejected as taken. Then **Lock roster** on the desktop
    and confirm a new registration is refused; use **Admit one** for
    exactly one more. Check iPad and Chromebook-width layouts.
17. **History recovery:** let it run 35+ seconds, then refresh the
    projector tab. The cards return with the full 30-second
    sparkline already drawn — recovered from the Firebase history
    ring, not rebuilt live.
18. **Disconnect:** close the iPhone demo tab. Its card dims and
    shows "no signal" within a few seconds; the iPad card keeps
    updating.
19. **Reset:** close both demo tabs first (a running demo will
    re-report and reappear — that is correct behaviour), then click
    **Reset room** on the projector and confirm. Board empties.
20. **Console check (optional):** Firebase console → Realtime
    Database → Data: `rooms/moeterm/students` holds one small node
    per student and `rooms/moeterm/history` holds at most ~300
    points per student, however long the demos ran.

## If something fails

- `auth/operation-not-allowed` — a sign-in provider from step 3 is
  not enabled.
- `auth/unauthorized-domain` — add the domain you are testing from
  in step 8.
- `PERMISSION_DENIED` on the Roster — the signed-in user's UID is
  not under `teachers/` (step 5), or the rules in step 6 were not
  published.
- Registration refused with joining closed — open joining (or Admit
  one) on the Roster first; that gate is intentional.
- Demo says "Not registered" — register at `index.html` in the same
  browser first; activity pages require a roster identity.
- Pages load but registration always fails — the new
  `database.rules.json` has not been deployed yet (Part 4).
- Card appears but sparkline is empty — wait a few seconds; points
  arrive with the first reports. If it stays empty, check the
  browser console and send the error.
