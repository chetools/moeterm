# MoeTerm Activity Interface

The contract between a student activity (a web app running on student
laptops — a simulator, a game, a quiz, any page) and the teacher's
Live Board. An activity that follows this contract appears on the
board with no board-side code changes: the board renders whatever the
contract delivers, driven by the room configuration in §7.

This document describes the system **as it behaves today**, verified
against the code at the commit that introduced it. §11 is reserved
for planned extensions that are **not yet implemented**; nothing in
§11 is current behaviour. The implementing files are:

| Piece | File |
|---|---|
| Student-side library (the reporter) | `firebase-reporter.js` |
| Teacher console (Roll Call + Live Board) | `roster.html` |
| Database validation and access rules | `firebase/database.rules.json` |
| Reference activity (worked example, §9) | `demo.html` |
| Join / registration page | `index.html` |
| Project configuration and default room | `firebase-config.js` |

## 1. System shape

```
student laptop                     Firebase Realtime Database        teacher laptop
┌──────────────────┐   reports     ┌────────────────────────────┐     ┌──────────────────┐
│ activity page    │ ────────────► │ rooms/<room>/students/<uid> │     │ roster.html      │
│ + reporter       │   history     │ rooms/<room>/history/<uid>  │ ──► │ Roll Call        │
│                  │ ────────────► │ rooms/<room>/roster, names, │     │ Live Board       │
│ (anonymous auth) │               │ codes, config               │     │ (teacher auth)   │
└──────────────────┘               └────────────────────────────┘     └──────────────────┘
```

- Activities write **only** their own report node and their own
  history points. Everything else (roster, names, codes, config) is
  owned by the registration flow and the teacher.
- The board reads the roster, the config, and the report nodes live,
  and the history ring once on startup (§6). It never writes report
  data; the console's teacher actions do delete it — Delete removes
  the student's report node and history, and Reset removes both
  nodes for the whole room.
- A **room** is one class session. The room name comes from the
  `?room=` URL parameter, defaulting to `DEFAULT_ROOM` in
  `firebase-config.js` (currently `"moeterm"`). Every path below is
  under `rooms/<room>/`.

## 2. Identity and joining

An activity does not register students. Registration happens once, on
the join page (`index.html`), while the teacher has joining open:

- The student picks a display name. The claim first **cleans** it —
  trimmed, with every internal whitespace run collapsed to a single
  space — and the cleaned name is what is validated and stored:
  2–24 characters, matching `^[A-Za-z0-9][A-Za-z0-9 .'-]*$`, **and**
  with a normalised form (below) of at least 2 characters — a name
  like `A.` passes the pattern but is rejected, because its
  normalised form is a single character. (A name
  as typed may therefore differ from the name on the roster by
  whitespace alone.) The **normalised** name (lowercase,
  all non-`[a-z0-9]` characters removed, 2–24 characters) must be
  unique in the room; the claim binds normalised name → uid → display
  code in one atomic update.
- The **display code** is 6 characters from
  `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no `0/O/1/I/L` — codes are read
  aloud), displayed as `XXX-XXX`. It is the student's spoken identity
  at roll call, not a credential.
- The student signs in anonymously. The uid is the identity key
  everywhere; the roster entry at `rooms/<room>/roster/<uid>` is
  `{ name, normalized, code, status: "active", joinedAt }`.
- The teacher verifies names at roll call and locks the roster. After
  locking, only roster uids can write reports — an unregistered page
  cannot appear on the board.
- If the teacher renames a student, the reporter's identity follows
  live. If the teacher deletes the registration, the reporter stops
  and the page is told (see `onIdentity`, §3). If the student
  re-registers, the page is told again and resumes reporting by
  calling `start()` unless it is suppressing reports (spectator
  tab, dead heat) — the reporter never restarts itself past a
  `stop()` (round 24, §3).

`claimName(db, room, uid, rawName)` in `firebase-reporter.js` performs
the claim and throws an `Error` with `.code` one of `name-taken`,
`joining-closed`, `invalid-name`, `registration-failed`. Those are
the codes the claim raises itself; a failure in its preliminary
database reads propagates the underlying Firebase error instead.
Activities normally never call it — the join page does. The
local name/code copy in localStorage is best-effort (round 27):
quota exhaustion or blocked storage never fails a claim or an
identity application — the roster entry is the identity of
record.

## 3. The reporter API

Student pages use the reporter; they do not write to Firebase
directly. The reporter enforces the payload rules of §5 itself, so a
malformed value is dropped by the library instead of failing the
whole report at the database rules.

```js
import { MoeFirebaseReporter } from "./firebase-reporter.js";

const reporter = new MoeFirebaseReporter({
  room: "moeterm",          // default "moeterm"
  activity: "pid-duel",     // activity id, §4 — a convention (§12), not
                            // enforced: the default is "" and reports
                            // carrying "" are valid
  schema: 1,                // activity schema version, §10
  name: "",                 // initial display name; init() replaces it
                            // with the verified roster identity
  intervalMs: 500,          // report period; default 500 (2 Hz)
  onCode: (displayCode) => {},        // identity known / changed
  onIdentity: (identity) => {},       // null when registration removed
  onStatus: (ok) => {},               // reporting up / down transitions
});
await reporter.init();      // anonymous sign-in; requires registration
reporter.sample({ pv }, t); // at sample rate, e.g. 10 Hz
reporter.start(() => ({ data: { score, pv, sp, status }, t }));
reporter.stop();
```

- `init()` signs in anonymously (under a dedicated app instance, so a
  student page can never disturb the teacher's session in the same
  browser), loads the roster identity, and adopts the existing
  history ring (§6). It retries sign-in for up to 60 s. It throws an
  `Error` with `.code`:
  - `not-registered` — this uid has no roster entry. Send the student
    to the join page. The page's roster listener stays alive: if the
    student registers in another tab, `onIdentity` fires and the page
    can start then (the demo does exactly this).
  - `removed` — the registration was deleted while the page loaded.
  - If sign-in itself never succeeds within the retry minute, the
    underlying Firebase Auth error propagates with its own `auth/…`
    code — the two codes above are the reporter's, not the only ones
    `init()` can throw.
- `sample(series, t)` records trend points between reports.
  `series` maps a series key to a value (one point per key per call);
  `t` is activity time in seconds (§4). Values are coerced with
  unary plus before storage: anything that coerces to a finite
  number is recorded as that number (`"5"` becomes 5, `true` becomes
  1, `null` becomes 0); only values still non-finite after coercion
  (`"abc"`, `undefined`, `Infinity`) and invalid keys are ignored.
  The same coercion applies to points supplied through the report
  state's `series`. At most 600 pending points per series are held;
  beyond that the oldest are dropped.
- `start(getState)` begins the report loop. `getState()` is called
  once per report and returns `{ data, t, series? }` — or a bare
  data object. A bare object is told apart by its `data` property
  being absent, `null`, or `undefined` (the reporter computes
  `state.data ?? state`): its `t` property, if it has one, is taken
  as the report's `t` (and also remains in the data); with no `t`
  property, `t` defaults to seconds since `start()`. An activity
  with a data field literally named `t` must use the `{ data, t }`
  form.
  `series` in the returned state may map a key to an array of
  `[t, value]` points, or to a single number (taken as a point at the
  report's `t`). The first tick fires within one period (random
  phase, so 30 laptops do not write in the same millisecond); on
  failure the period backs off ×2 up to ×8.
- Reports are **latest-wins** (round 8): a report request made
  while one is in flight coalesces into a single follow-up that
  calls `getState()` when it runs, and each write's
  acknowledgement is awaited at most 2 s. On a flaky connection a
  hung ack therefore cannot block the final report behind stale
  queued writes — Firebase applies queued writes in order, so the
  newest report node wins; an ack timeout counts as a failure for
  backoff/`onStatus` and the points are re-sent idempotently.
- `stop()` is explicit suppression (round 24): it cancels a
  coalesced follow-up report and clears the reporter's run intent,
  so neither a reconnect nor a delete-then-re-register restarts
  reporting on its own. Only a later page-called `start()` resumes
  (the roster listener still notifies the page via `onIdentity` on
  re-registration, and the page decides). Spectator tabs and
  aborted/voided heats rely on this holding.
- `onStatus(ok)` fires on the first failed report (`false` — which
  can precede any success), on the first successful report, and on
  every up/down transition after that — not on every report.
- `reporter.registered` is true while the roster listener holds a
  live registration for this page.
- `reporter.name` / `reporter.displayCode` expose the verified
  identity for display.

## 4. The report contract

Each report **replaces** the student's whole node at
`rooms/<room>/students/<uid>` (a `set()`, never a merge — a field the
activity stops sending disappears from the node and from the board):

| Field | Type | Meaning |
|---|---|---|
| `code` | string, 6 chars | Display code from the roster. Must match the roster entry or the write is rejected. |
| `name` | string, 2–24 | Display name. Must match the roster entry. |
| `activity` | string, ≤ 64 chars | Activity id (e.g. `"firebase-demo"`). Set from the reporter's `activity` option. |
| `schema` | number | The activity's schema version (§10). |
| `seq` | number, ≥ 0 | Report sequence. The reporter sets `max(previous + 1, Date.now())`, so a reopened page never reuses a lower value. |
| `t` | number, 0 – 604800 | **Activity time**: seconds since the activity started, on the activity's own clock. The contract requires it to be monotonic within a session and to restart near 0 on reload, but nothing enforces that. The reporter coerces a supplied `t` with unary plus (`null` becomes 0, `"50"` becomes 50); a value still non-finite after coercion, or negative, is replaced with elapsed time since `start()`; the result is clamped to the range. The rules check only the range. The board's trend axis, history window, and restart detection are all measured in `t` and assume the contract holds. |
| `clientTs` | number | Student laptop wall-clock milliseconds at the report. Diagnostic only. |
| `serverTs` | server timestamp | Firebase server time of the write. The board's liveness test uses this (corrected for the teacher laptop's clock offset), never `clientTs`. |
| `connected` | boolean | `true` in every report. At the end of the first report execution that completes without error — its own write, plus the ring update when one is issued (only when there are points to append or prune) — the reporter registers a disconnect hook that sets it to `false` when the socket closes; if the ring update fails, arming waits for a later report. The registration is fire-and-forget — never confirmed or retried. A page closed before its first report lands has no hook (and no node). |
| `data` | object | The current values, §5. |
| `series` | object | The points sampled since the previous report, grouped by series key. This field is the board's **live** trend feed: the board merges each report's points into its trend store as reports arrive (§6). |

## 5. Payload rules for `data` and `series`

Two different mechanisms guard these bounds, and they are not the
same set. The **reporter** cleans every payload before sending —
dropping or truncating offending values silently (key validity,
scalar cleaning, string truncation, nesting depth, point validity,
and the count/age caps below). The **database rules** reject a
report **as a whole** when its shape is wrong: the five required
envelope fields (`code`, `name`, `seq`, `t`, `serverTs`) must be
present and in bounds, every other field present must satisfy its
§4 bounds (the reporter always writes all eleven fields; their
presence is its doing, not the rules'), `data` leaf types must be
number, boolean, or string ≤ 128 with one nested level, and series
points must be exactly pairs of numbers — the rules reject a point
carrying extra elements (through the reporter the case never
arises: it truncates a longer point array to its first two elements
before sending). The count and age caps (600 pending, 400 per report, the
`t − 30` drop, the 400-point ring) exist **only** in the reporter —
the rules impose no cap — so they are properties of using the
reporter, not of the database.

**Keys** (data fields and series names alike): non-empty strings
containing none of `. $ # [ ] /`.

**`data` values** — scalars, plus one level of grouping:

- number (finite), boolean, or string of at most 128 characters;
- or an object whose values are scalars as above (one level only —
  e.g. `data: { reactor: { temp: 81.2, pressure: 3.1 } }`);
- anything else (null, arrays, deeper nesting, non-finite numbers)
  is dropped by the reporter's cleaner. Strings over 128 characters
  are truncated to 128.

**Series points**: `[t, value]` pairs of finite numbers (after the
coercion described in §3). Per report and per series, the reporter
sends at most the newest 400 points and drops points older than
`t − 30` (they could not enter the history ring anyway).

**Rates and sizes an activity should design to:**

- Report period 500 ms (2 Hz) is the default and the design point.
  Faster is permitted by the contract but see the board cost note in
  §8.
- Sample rate is the activity's choice; 10 Hz is the demonstrated
  rate. Points cost storage only inside the 30-second ring (§6).
- There is no fixed cap on the number of data fields, but the card
  shows at most the big number plus the configured fields (§7, §8) —
  design the field set for the card, not for the database.

## 6. The history ring

Trend history lives at
`rooms/<room>/history/<uid>/<seriesKey>/<pointKey>`, where
`pointKey` is `String(Math.round(t * 1000))` and the value is the
`[t, value]` pair.

- The ring holds the **last 30 seconds** of activity time per series,
  capped at **400 points per series** by the reporter's pruning (in
  one corner — every surviving point written by the current report —
  a series can exceed the cap for a single cycle; the age prune
  resolves it on the next). The reporter appends new points and
  prunes expired ones in a single atomic update that follows each
  report's own write — two writes, not one: if the ring update fails
  after the report has landed, the points are re-queued and ride
  with the next report.
- On `init()` the reporter **adopts** the ring it finds (a second tab
  of the same student may be maintaining it) instead of wiping it,
  and adopts the stored `seq` as a floor. Adopted points are pruned
  two ways, whichever fires first: the ordinary activity-age prune
  applies to them like any point, and 30 s after adoption all
  remaining adopted points expire together — they carry a previous
  session's activity clock, so they cannot be aged individually.
- The board recovers trend history on startup from **two** sources,
  merged into one trend store through the same merge function.
  First, a localStorage cache on the teacher laptop (key
  `moeterm:history:<room>`): if the saved store is under 10 minutes
  old it is restored at page load, and the cache is re-saved as
  points merge and students depart (Reset clears it). Second, the
  ring is read **once** — that read restores students whose points
  are not in the cache and confirms which registrations still exist;
  restored points for a registration the ring no longer has are
  dropped. There is no live listener on the ring: live points reach
  the board through each report's `series` field (§4).
  It keeps a rolling window of `HISTORY_SECONDS` (default 30,
  overridable with the console URL parameter `?history=<seconds>`)
  per student per series, evicting by activity time, and detects a
  student-side restart from the data: a batch whose newest point is
  more than 2 s behind the newest stored point starts a new session
  and the old points are dropped rather than blended into the trend.
- Storage for a class is bounded by the ring: at most
  400 points × series count × students, and in practice the 30 s
  window binds first (at 10 Hz, 300 points per series per student).

## 7. Board configuration

The board is driven by `rooms/<room>/config`. Writes are the
teacher's (the console writes the joining keys; the display keys are
set by hand in the Firebase console, or by an activity's setup tool
running with teacher authority) — with one exception: a claiming
student's registration update decrements `admitSlots` by one while
joining is `admit-one`, and the rules authorise exactly that single
student write. The board reads the config live — a change takes
effect on the next render, no reload. Top-level values may be
strings (the rules set no length limit at that level), numbers,
booleans, or arrays/objects — whose items, one level down, must be
strings of at most 64 characters (a numeric or boolean array item
fails validation and the whole write is rejected).

| Key | Type | Default | Effect |
|---|---|---|---|
| `sortBy` | string | `"score"` | The `data` field used for the card's big number **and** the ranking. Missing values count as 0 in the sort and leave the big number blank. |
| `sortDir` | string | descending | `"asc"` sorts ascending; anything else (including absent) sorts descending. |
| `sparkKey` | string | — | The series the trend plot should draw. See the selection order below. |
| `sparkRefKey` | string | — | A `data` field whose current value is drawn as a dashed reference line on the trend plot (typically a setpoint), and the plot's scale expands to include it. The value is coerced to a number; if it does not coerce to a finite number, no line is drawn. |
| `fields` | array of string | auto | The `data` fields shown in the card's detail line, in order. See below. |
| `labels` | object (string → string) | — | Display label per field key, used in the detail line and as the big number's caption. See *Field presentation*. |
| `units` | object (string → string) | — | Unit per field key, appended after a numeric value in the detail line. |
| `precisions` | object (string → string) | — | Decimal count per field key, as a one-character string `"0"`–`"6"`. See *Field presentation* for why it is a string. |
| `plot` | string | `"trend"` | The card's visual: `"trend"`, `"trend-axis"`, `"dual"`, `"xy"`, or `"bar"` (§8). An absent or unknown value gives `"trend"`. |
| `sparkKey2` | string | — | The second series, for the `dual` and `xy` plots. |
| `barMin`, `barMax` | number | — | The bar plot's range. Both must be present, numeric, and `barMax` greater than `barMin`, or the card falls back to the trend. |
| `joining` | string | `"closed"` | `"open"` / `"closed"` / `"admit-one"` — registration state. Managed by the console, not by activities. |
| `admitSlots` | number 0–100 | 0 | Remaining single admissions while `joining` is `"admit-one"`. Console-managed. |

**Trend selection order.** For each student, the board draws the
first of these that has points in the student's stored history:
`config.sparkKey`; the series that student's card showed last time;
the keys of the latest report's `series`; the keys of the stored
history. The choice is remembered per student while the console stays
open. Practical consequence: an activity with one series needs no
`sparkKey` at all — its series is found automatically. Set `sparkKey`
when an activity samples several series and one of them is the story.

**Detail-line fields.** If `config.fields` is an array, those keys
are shown in that order (keys absent from a student's `data` are
skipped for that student). If `fields` is absent — or is not an
array — the board falls back to the student's own scalar `data` keys,
excluding `sortBy`, in data order, at most 6. A field whose value is
a nested object is never auto-shown (it is not a scalar). Naming one
in `fields` is a trap: the key is present, so it is shown — rendered
by the number formatter's fallback as the literal text
`[object Object]`. Nested values are not rendered on the card today.

**Field presentation.** Three flat maps — `labels`, `units`,
`precisions` — present each field properly in the detail line: the
label replaces the raw key, a numeric value is formatted to the
field's precision when one is set (exactly that many decimals,
replacing the global rule of §8 for that field), and the unit is
appended after the value. The label also captions the big number
when the field is `sortBy`; precisions and units apply only to the
detail line, and only to finite numeric values — strings and
booleans render as before. Malformed entries degrade per field to
the default presentation, never to an error. Two writing rules,
both forced by the validation above: the maps' values are
**strings** (a precision is written `"2"`, not `2` — a numeric
value inside a config map fails validation and the whole config
write is rejected), and presentation travels as these parallel maps
rather than as objects inside `fields`, because an object item in a
config array fails the same validation.

## 8. How the board renders a card

Every card is the same fixed size — **150 px tall**, in columns
340 px wide or wider in the normal projector regime (on narrow
viewports, and when the wall zoom shrinks the layout space, the
single column can be narrower: the floor is capped at the wall's own
width) — and never resizes. Its anatomy, top to bottom:

1. Rank (from the `sortBy` ordering, row-major: ranks read left to
   right across each row, so the front runners are always at the top
   of the screen), student name, and display code.
2. The plot, in the same 46 px slot in every mode. The default is
   the **trend**: a canvas with a 200 × 46 drawing buffer, displayed
   at the plot column's width when that is narrower than 200 px —
   as it usually is at the column floor — and at the full 200 px
   when the column is wider; always 46 px tall. It draws the
   selected series from the board's trend store (§6 — fed live by
   reports, recovered at startup), auto-scaled to the shown points'
   minimum and maximum (the scale pads by ±0.5 when the range is
   under 1, and expands to include the reference value). A gap in
   activity time over 3 s breaks the line instead of interpolating
   across it. No axes or numeric scale are drawn. `config.plot`
   selects the alternatives: **trend-axis** (the trend plus its
   scale-end values drawn at the plot's left edge), **dual** (the
   selected series and the `sparkKey2` series on one shared scale
   and the primary series' time window, the second series in blue),
   **xy** (the selected series' values against the `sparkKey2`
   series' values, paired by equal activity time, points joined and
   dotted; no reference line), and **bar** (the `sortBy` value as a
   horizontal bar over `barMin`–`barMax`, the ends labelled, the
   fill clamped to the range; the canvas is replaced by the bar).
   Any plot whose inputs are missing or invalid — no second series,
   fewer than two paired points, an absent, non-numeric, or reversed
   bar range, a non-numeric bar value — falls back to the trend for
   that card. Bar inputs pass a strict numeric test: a real number
   or a plain decimal string counts; an empty string, a boolean, or
   other text does not.
3. The detail line: `key **value**` pairs joined by ` · `, built from
   text nodes (field names are student-controlled and are never
   interpreted as markup). Numbers are formatted by one rule
   everywhere on the board: absolute value ≥ 100 → rounded, with
   thousands separators; otherwise rounded to one decimal place
   with a trailing `.0` dropped (50 renders as `50`, not `50.0`).
   Strings and booleans render as-is. The line is clamped to **two lines**;
   further fields are cut off, in order — put the fields that matter
   first.
4. The big number at the right: the `sortBy` value, formatted by the
   same rule, with the field's key as its caption.

**Liveness.** A student is *reporting* when their latest report has
`connected` not false and a `serverTs` within 5 s of now (server
clock). Otherwise the card dims, and the detail line gains
`· no signal` — except a terminal card (`OVERFLOW` or
`FINISHED` status), which never dims and never gains
`· no signal` however stale its last report is: the result is
final, and dimming it reads as the result not counting. The
board re-evaluates liveness every 2 s.

**Cost note.** The board re-renders on every report batch
(coalesced to animation frames), but a render is cheap unless data
actually changed: each card is built once and reused, and its
head, plot, detail line, and big number are each updated only
when a signature of everything they display changes (the plot's
signature covers the plot kind, the series keys, both series
serialised in full, the reference value, and the bar inputs; the
not-reporting dimming is reapplied on every render) — a render
over an idle room redraws no plots at all, and one student's new
report redraws only that student's plot (both measured
2026-12-27 on a 50-student board). Long series are thinned before
drawing: a series is split at its > 3 s gaps and each stretch is
reduced to its share of a ~400-point budget. The scales and the
time window are computed from the full data, so they never
shrink, and the line still breaks exactly at the original gaps. A
stretch reduced to a share of four or more keeps its ends and
each bucket's extremes, so its drawn envelope is unchanged; a
share of three keeps the ends and the interior point farthest in
value from the stretch's start, and a share of one or two keeps
only the ends or a single point, so a very short stretch can lose
an extreme point from the drawn line, though never from the
scale. XY pairs thin in a single pass over the whole list — no
gap splitting, since neither coordinate is time — keeping the
ends and each bucket's extremes on both coordinates, with the
scales again computed from the full pairs. Before this hardening,
a full 50-student render with 200-point trends cost roughly 9 ms
of script, about 72% of it trend drawing. Activities at the
default 2 Hz with a handful of fields are comfortably inside
budget.

**Previews.** Every plot type can be previewed before an activity
uses it: the console's test mode takes a plot parameter —
`?test=25&plot=dual` (also `trend`, `trend-axis`, `xy`, `bar`) —
which seeds the fake room with that plot type and a second series
on every card.

## 9. Worked example: the practice activity

`demo.html` (activity id `"firebase-demo"`) is the smallest complete
producer:

- It samples a process value at 10 Hz, together with the setpoint
  curve the value chases:
  `reporter.sample({ pv, sp: 50 + Math.sin(t / 4) * 8 }, t)`. The
  second series is what a dual plot (`plot: "dual"` with
  `sparkKey2: "sp"` in the room config) draws the value against.
- It reports at 2 Hz:
  `data: { score, pv, sp: 50, status: "running" }`, where `score`
  falls off with the distance of `pv` from the setpoint.
- It sets **no** room config. The board's defaults do the rest:
  `sortBy` defaults to `"score"` (the big number and ranking), the
  trend auto-selects `pv` (the first series with stored points),
  and the detail line auto-shows `pv · sp · status` (the remaining
  scalar fields).

To run your own activity the same way: pick field names, report a
numeric field you are willing to be ranked by (or set `sortBy` to
yours in the room config), sample the series you want plotted, and
you are on the board.

## 10. Versioning

- The reporter's `schema` option is the activity's own schema
  version, carried in every report. The board currently does not
  branch on it. Bump it when an activity changes the meaning of its
  fields or series, so a future board (or an export) can tell old
  data from new.
- This contract is version **1**. A change that alters the
  behaviour an activity relies on — the reporter API, the report
  shape, the config keys and their meanings, or the database
  rules — increments it and must be recorded here with the commit
  that made it. Board-internal changes and changes to the example
  activity (§9) do not increment it; they are recorded here all
  the same.
- Change record: 2026-12-27, commit `d93cc8c` — optional keys
  added, no existing behaviour changed (version stays 1): field
  presentation (`labels`, `units`, `precisions`, §7) and plot
  selection (`plot`, `sparkKey2`, `barMin`, `barMax`, §8). §11's
  sketched form for presentation — objects inside `fields` — was
  not buildable under the database rules and was implemented as
  parallel maps instead; §7 records the substitution.
- Change record: 2026-12-27, commit `955f46a` — board-internal
  hardening; nothing an activity relies on changed (version
  stays 1): per-card change detection and series thinning (§8's
  cost note), test-mode plot previews (§8), and the demo sampling
  its setpoint as a series (§9).
- Change record: 2026-12-27 — contract **version 2** (§13):
  teacher round control (flat config keys `activeActivity`,
  `roundId`, `roundState`, `heat`, `startAt`), the permanent
  results snapshot at `rooms/<room>/results/<roundId>` with its
  database-rules node, the activity registry, and the `tank-level`
  activity's report fields. Version 1 behaviour is unchanged;
  §13 is additive.
- Change record: 2026-12-27 — audit rounds 2–4 / Amendments
  A2–A3 corrections to §13 (version stays 2): `stepDelay`
  randomized **3–15 s**; reports carry `roundId` and the snapshot
  matches it when present; `recoveryPeak` −1 sentinel with rules
  bound −1–100 and heat-relative Best Recovery threshold
  `max(80%, final SP + 5)`; Least Overshoot is per-step, worst
  step counts; separate leftover/results banners; honest action
  errors (may or may not have landed); Reset/Sign out/Delete/
  Open-joining guarded during a live heat or pending snapshot;
  Projector mode button in the console toolbar; pending-snapshot
  indicator on board/projector; board cards neutral with red
  OVERFLOW status pill, projector auto-fit zoom, dual sparkline
  fixed 0–100 scale; awards cards/rows clickable to student
  detail; winner card labels soft (scored) vs raw error area.
- Change record: 2026-12-27 — audit round 5 / Amendment A4
  corrections to §13 (version stays 2): projector sign-in uses
  session persistence with a visible wall sign-out; Disarm clears
  `activeActivity` (class returns to hub) and every end path
  writes `config.endKind`
  (`finished`/`partial`/`aborted`/`voided`/`disarmed`); the
  projector returns to the Live Board on Arm/Start; the board
  filters to the current activity/heat/round while armed/live
  with per-status counts, and its error field shows `softIae`
  labelled "Error area"; snapshot rebuilds on retry and after
  the End confirm; stale `RUNNING` snapshots as `INCOMPLETE`
  (never finisher/award/standings); pending-snapshot finish/void
  check the roundId matches before touching config; voiding a
  latest run warns it resurrects the superseded run and
  identifies the run (date, roundId, winner); results selector
  and standings carry session dates; Best Recovery is core
  `recoveryPeak` only, threshold final SP + 5; settle awards
  require `|finalError| <= 2` (legacy rows: level in band);
  console first-seen latch per round backs `joinedElapsed`
  eligibility; missing `softIae`/`joinedElapsed` is ineligible;
  console Start is blocked until the server-time offset is known.
- Change record: 2026-12-27 — audit round 6 / Amendment A5
  corrections to §13 (version stays 2): ANY End with elapsed <
  duration (final second included) is a partial record — no
  awards, no standings; standings count only `FINISHED`/
  `OVERFLOW` rows with points normalized so the winner scores
  ~30 regardless of field size; Arm/Disarm/Abort/End (like Start)
  re-read config immediately before writing and abort on a state
  mismatch; round timers re-arm when the server-time offset
  arrives or changes; a retry rebuild that would record fewer
  students than the pending record requires an explicit confirm;
  promotion of a `RUNNING` row to finisher requires a fresh
  report (age <= 2 s) whose activity clock reached
  `t >= duration - 1`, and a report clock lagging the heat
  elapsed by > 5 s is stale however fresh `serverTs` looks;
  stale `RUNNING` rows are recorded `INCOMPLETE` however stale
  (> 15 s included); the console latches award-metric extremes
  per student per round (max valveTravel/peakLevel/overshoot/
  recoveryPeak, earliest settle) and the snapshot honours them;
  Best Recovery additionally requires the final level in the
  ±2% band; `finalError` sign is PV − SP (doc corrected — the
  core always computed `h - finalSp`); console test mode seeds
  `softIae`/`finalError`/`recoveryPeak` so the Awards preview
  has eligible students.
- Change record: 2026-12-27 — audit round 7 / Amendment A6
  corrections to §13 (version stays 2): board detail error field
  is `softIae` ("Error area"), superseding §6/§13.4 `iae` in
  `fields`; `overshoot` counted only within 20 s after each step
  instant (A5, doc row corrected); console score latch — max
  observed `softIae`/`iae` per student per round, snapshot scores
  from the latched maximum; auto-end defers up to 10 s while
  fresh `RUNNING` reports still arrive; End confirm states
  participant/`INCOMPLETE`/excluded counts; Roll Call is
  available in projector mode read-only (no rename/delete);
  `beforeunload` guard on the console during a live heat or with
  a pending snapshot; excluded names hidden in projector Awards
  (count only).
- Change record: 2026-12-27 — audit round 8 / Amendment A7
  corrections (version stays 2): voiding a pending snapshot
  clears `roundId`/`startAt`/`stepDelay` and writes
  `endKind: "voided"` (like Abort), so hub/tank never wait for a
  record that will not exist, and the config write lands before
  the pending record is cleared; reporter latest-wins — report
  requests coalesce behind an in-flight report into one follow-up
  reading the newest state, and a write acknowledgement is awaited
  at most 2 s (the SDK queue applies writes in order, so a newer
  final report queued after a stale one wins; it is never blocked
  indefinitely behind a hung ack); console history merge caps
  each student at 6 series / 1800 points cumulative; a leftover
  round is re-judged when the server-time offset arrives, and
  dismissing its banner adopts the round (hold cleared, auto-end
  re-armed); first-seen eligibility compares unrounded elapsed
  (10.04 s is late, not 10.0); a pending snapshot that cannot
  persist in localStorage shows a visible do-not-reload warning;
  board cards are not `role=button` (which suppressed card
  contents for screen readers) — a real Details button carries
  keyboard/SR access.
- Change record: 2026-12-27 — audit round 9 corrections
  (version stays 2): choosing a heat while armed is a guarded
  config write (re-read; aborts if the round started or the
  activity/armId changed), and Start verifies the fresh config
  heat and `armId` are the ones its confirm dialog named;
  End/countdown-cancel/retry confirms recompute elapsed/early at
  confirm time, so a dialog spanning the buzzer (or `startAt`)
  cannot record a partial heat that ran full duration or cancel
  a heat that has started; auto-end requires a confirm when
  `INCOMPLETE` rows are a majority of the snapshot, not only when
  the participant count is depleted; a snapshot that already
  exists for the `roundId` (recorded by another console) is
  success — the pending snapshot is discharged without touching
  config, never left blocking until voided; terminal
  (`FINISHED`/`OVERFLOW`) reports must carry a matching
  `roundId` to be latched (overflow/metric) or snapshotted — an
  absent `roundId` on a terminal report is treated as a stale
  previous-heat tail, while `RUNNING` without `roundId` is still
  recorded as presence/`INCOMPLETE`; the console shows an honest
  connectivity indicator from `.info/connected` (checking /
  connected / OFFLINE with duration, board status prefixed while
  offline) instead of rendering cached reports as live.
- Change record: 2026-12-27 — audit round 10 corrections
  (version stays 2): End failures after the double-End guard is
  set (notably the config re-read timing out) are caught, shown,
  and reset the guard in `finally` — previously the timeout
  escaped uncaught and End/Abort/retry stayed dead with auto-end
  never re-firing; an auto-end that fails before a pending
  snapshot exists re-arms itself in 10 s. Voiding a pending
  snapshot also **deletes any results record that already landed**
  for that round (including the config-mismatch case), and
  voiding a recorded heat whose `roundId` config still names
  clears `roundId`/`startAt`/`stepDelay` with
  `endKind: "voided"` — a deleted record must not strand the hub
  in "results pending", and a landed record must not survive its
  void in standings. The Awards rebuild preserves keyboard/SR
  focus by stable control key; the Live Board card detail scrolls
  into view, takes focus on its Close button, and returns focus
  to the opener on close. The first-seen latch ignores `STANDBY`
  reports (standby is not entry; only playing statuses are a
  sighting). Arm writes every board-config key — the new
  activity's value or `null` — so a previous activity's stale
  board keys cannot linger in the merged config.
- Change record: 2026-12-27 — audit round 11 corrections
  (version stays 2): **one mutating console action at a time** —
  Arm/Start/heat-change/Disarm/Abort/End/retry/void (pending and
  recorded)/Reset/joining/Delete/Rename/Export/sign-in/sign-out
  all take a single console-action lock for their whole duration
  (confirm dialogs included), so Void/Reset serialize with End
  and no pair of actions interleaves writes in one window;
  auto-end defers quietly while another action runs and retries.
  Reset additionally re-reads config after its confirm and aborts
  if the round signature changed under the dialog. Config naming
  an **unknown activity or unknown heat** gets an always-present
  recovery row (Abort for a live round; Disarm/clear-config in
  every state), Start is disabled for an unknown heat, and
  nothing else arms over an unknown round. The leftover-round
  banner is honest about what it can do: with a pending snapshot
  it offers only retry/void (End/Abort are blocked), and for an
  unknown round it states there is no auto-end to adopt. Every
  export (Awards and toolbar room export) includes a pending
  snapshot under `_pendingSnapshot`, marked `pending: true` with
  its `roundId`. A failed heat-change write reverts the console's
  local heat selection to the configured heat. Reports must carry
  a **matching `roundId`** to be latched (overflow/first-seen/
  metric), counted as in-round presence, or snapshotted —
  roundId-less `RUNNING` included. Latches rescan when the roster
  arrives, so a report that landed before its roster entry is
  still latched. Snapshot cross-field consistency additionally:
  `recoveryPeak <= peakLevel` (clamped), `finalError` recomputed
  as level − final SP when it disagrees beyond rounding, and
  `softIae`/`iae` floored at the late-entry charge implied by
  `joinedElapsed` (exact core charge for `tank-level`). Login
  inputs have visible labels; projector name tracks are wider
  and names may wrap to two lines instead of truncating.
- Change record: 2026-12-27 — audit round 12 corrections
  (version stays 2): auto-end **re-arms after leftover/pending
  recovery actions** — the round-timer key includes the
  leftover hold and pending-snapshot blockers, a blocked
  auto-end polls instead of dying, and retry/void/dismiss paths
  that clear a block force a re-arm, so a recovered live heat
  still ends itself. A failed early End retried after the heat
  clock ran full duration records a **full** result: partial is
  recomputed from elapsed at retry time, never sticky from the
  failed attempt (a declined shrink-rebuild likewise re-derives
  its partial flag and awards). The projector session is
  **confined** to a named Firebase app instance
  (`moeterm-projector`, session persistence): its sign-in/out
  never adopts or ends the console session in the same browser
  profile, and its Sign out confirm says so. Disabled console
  buttons render visibly disabled (flat grey, dashed border,
  readable label) at every local button style. Reporter
  `stop()` cancels a coalesced follow-up report queued behind
  an in-flight one. The first-seen latch floors
  `joinedElapsed` (and thus the late-entry charge) **inside**
  the 10 s eligibility window too, not only after it.
  Smoothest Valve has a quality floor: score >= 500 and
  `settleTime <= duration - 20`. A recovery excursion after
  the overshoot window (level at/above final SP + 5 past
  final-step + 20 s, console-latched as `recoveryAfterWindow`,
  or inferred when a qualifying `recoveryPeak` excess exceeds
  the recorded overshoot) forfeits Fastest Settle and Least
  Overshoot.
- Change record: 2026-12-27 — audit round 13 corrections
  (version stays 2): Smoothest Valve quality floor uses the
  settle instant on the heat clock — `finalStep + settleTime
  <= duration - 20` (A8; `settleTime` is seconds after the
  final step, so the round-12 `settleTime <= duration - 20`
  admitted crawls settling up to a final-step late). **Any**
  qualifying recovery excursion (`recoveryPeak >= final SP +
  5`, whenever it happened) forfeits Fastest Settle and Least
  Overshoot, not only excursions after the overshoot window.
  A countdown sighting records **presence** in the first-seen
  latch, and the latch floors `joinedElapsed` only when first
  seen after 10 s with no countdown presence — honest report
  delay inside 10 s, or after a countdown sighting, earns no
  late charge. The console latches observed **FINISHED**
  reports like OVERFLOW (first finish wins, overflow latch
  takes precedence), so a stale RUNNING tail cannot demote an
  honest finisher at snapshot. Test mode (`?test=N`) fake
  students carry `roundId`/status/heat-clock through Arm,
  Start, and snapshot, so a heat can be previewed end-to-end.
  Projector auto-fit uses the projector card width (440px,
  matching the CSS tracks) and fits Roll Call and Workshop
  Standings as well as the Live Board.
- Change record: 2026-12-27 — audit round 14 corrections
  (version stays 2): the console-latched `recoveryAfterWindow`
  records only a **qualifying** excursion — upward crossing of
  final SP + 5 after the final step and after the overshoot
  window (final-step + 20 s), followed by a return to the ±2%
  band; straddling a pre-final-step excursion or spiking without
  returning latches nothing. Declining a leftover banner action's
  confirm is a **no-op**: the leftover hold and banner clear only
  on the confirmed, successful snapshot/abort/disarm (recovery
  disarm now confirms too). Student rename is an **inline editor**
  holding no console-action lock and using no native prompt, so
  auto-end proceeds while a rename is open or saving. End with
  **unknown duration or unknown `startAt`** records a **partial**
  result (no awards/standings), including on snapshot retry; a
  countdown with unknown `startAt` is not a cancel. Terminal
  latches require **wall-clock coherence**: OVERFLOW/FINISHED
  latch only when the heat elapsed says the event could already
  have happened (5 s slack; unknown `startAt` never latches).
  First-seen eligibility uses the report's own heat clock `t`
  when present and coherent, so a queued early report is not a
  late entry. **Best Recovery requires score >= 300**;
  **Fastest Settle and Least Overshoot also require score >= 300**
  (A9, round 15). Snapshot `excludedCount` is capped at 1000 (the
  rules bound) so an oversized/flooded roster cannot make the
  snapshot write fail validation. Rules count caps on
  `roster`/`names`/`codes` were dropped 2026-12-28 (the
  `numChildren()` validates were invalid RTDB rules; a counter
  scheme is backlogged). The console refuses to open joining or
  admit at 500 registered (ROSTER_CAP, user 2026-12-28):
  reconnect-duplicate headroom and a circuit breaker against
  runaway accumulation, not a class-size limit; it gates only
  Open joining / Admit one, not joins while joining is open. Console mutations are refused immediately
  while `.info/connected` is false — nothing is queued to land
  stale on reconnect. Metric/first-seen latch persistence is
  batched (<=1 localStorage write per latch per 2 s, flushed on
  pagehide/hidden); terminal latches remain immediate.
  **Smoothest Valve** additionally requires the reported final
  valve within 5 points of the holding position for the
  recorded level (final-rate proxy, tightened from 10 in round 19 /
  A12; absent valve not penalised).
- Change record: 2026-12-27 — audit round 16 corrections
  (version stays 2): dismissing the leftover banner **only hides
  it** — it no longer adopts the round or clears the auto-end
  hold, so an overdue leftover heat is never auto-snapshotted by
  waving the banner away; the hold clears on manual End/Abort/
  Disarm or the banner's explicit **Adopt & auto-end** button,
  which confirms first (adopting an overdue round snapshots it
  immediately). The inline rename editor no longer clips inside
  the fixed-height roster row: the editing row spans two grid
  tracks, grows to its content, and hides the disabled Rename
  button so the input has a usable width. Rules bound config
  `startAt` to a freshness window (`now - 120000` ..
  `now + 60000`), so a queued/stale Start write cannot land with
  a long-past (or far-future) heat clock; Start mints
  `startAt = server now + 5 s`, well inside the window, and
  clearing it (`null`) is unaffected. An overflowed student's
  score is labelled **frozen (at overflow)** wherever the console
  shows it — board detail line and big-number label, card/award
  detail, winner card, top list, and results table — since it
  stopped accruing at the overflow instant and is not comparable
  with finishers' full-heat scores.
- Change record: 2026-12-27 — audit round 17 corrections
  (version stays 2): a **late-landing Start** no longer truncates
  the synchronized countdown — if the Start write's ack leaves
  under 3 s before `startAt`, the console reissues `startAt`
  five seconds out (guarded re-read: only while config still
  holds that round in `countdown`; bounded attempts), so
  students see the countdown restart instead of receiving a heat
  already running. **Auto-end defers after a modal dialog**: a
  native `confirm()` held across the buzzer froze timers and
  Firebase callbacks, leaving final reports queued at close;
  every console confirm is timestamped on close, and auto-end
  will not snapshot until 5 s after a dialog that closed at or
  after the buzzer, letting the queued reports land first.
  Manual End is never deferred.
- Change record: 2026-12-27 — audit round 18 corrections
  (version stays 2): **void dialogs act on fresh state** — a
  native `confirm()` freezes the console's listeners, so both
  void paths (pending snapshot, recorded heat) capture the config
  identity before the dialog and re-read config after it; if the
  round moved on meanwhile (another console ended/armed/started),
  the void is refused and nothing is written or deleted.
  **Abort past the buzzer is refused**: confirming Abort after the
  heat's full duration no longer discards a completed heat — the
  teacher is directed to End/snapshot instead (checked on local
  config and on the fresh re-read). **Award-ineligible rows are
  marked** `(award-ineligible)` in the projector/console top-5
  list and results table (first entry >10 s or missing
  `joinedElapsed`/`softIae`, the award gate), since rank-sorted
  display can otherwise put an ineligible student above the Heat
  Winner unexplained; partial records are unmarked (no awards).
- Change record: 2026-12-27 — audit round 19 corrections
  (version stays 2): **snapshot rebuild waits ~1.5 s after a
  confirm dialog closes** before reading the local report map
  (manual End and auto-end's empty/depleted/partial confirm
  alike), so final reports queued behind the native modal land
  instead of stale RUNNING rows recording INCOMPLETE; a normal
  auto-end with no recent dialog waits nothing. **Pending-
  snapshot retry guards status shrink as well as count shrink**:
  a FINISHED/OVERFLOW row in the pending record that rebuilds
  as a lesser status (or disappears) requires teacher confirm,
  declining retries the original record. **Reporter offline
  gate**: while `.info/connected` is known false, student
  report ticks skip their writes instead of queueing unbounded
  `set()`/`update()` replays in the SDK; pending series points
  stay local (capped, age-filtered at send) and `getState()` is
  read fresh, so reconnect sends only the latest state —
  immediately, without waiting out failure backoff, and the
  presence `onDisconnect` is re-armed after the next successful
  report. **Smoothest Valve** final-valve gate tightened to
  within **5** points of holding (A12).
- Change record: 2026-12-27 — audit round 20 corrections
  (version stays 2): **`finishEnd` re-reads config after the
  snapshot write** and flips `roundState:"ended"` only if config
  still names that round live — a second console's newer heat
  started during the slow write is never killed; the record stands
  and the pending snapshot discharges. **Metric latch time
  coherence**: settle/peak/recovery/overshoot latch only when the
  report's heat clock could already have produced them (report
  `t` within wall elapsed + 5 s and duration + 5 s; peak/recovery
  at most `h0 + 5t + 2`; qualifying recovery only after the final
  step; settle only once `finalStep + settle <= t + 5`; unknown
  `startAt`/`t` never latches). **Projector mode never persists
  latches** (overflow/finished/first-seen/metric): same-browser
  console+projector share localStorage keys and the projector's
  stale copy must not clobber the console's resurrection guard;
  in-memory display state still updates. **`startAt` freshness
  tightened** to `now - 120000` (was 1 h): a queued stale Start
  landing more than ~2 minutes late is rules-rejected instead of
  minting an already-finished heat.
- Change record: 2026-12-27 — audit round 21 corrections
  (version stays 2): **Abort confirm names what is discarded**
  (elapsed/remaining on the heat clock and the count of students
  reporting in the heat). **Pending-snapshot void confirm names
  the round** (activity/heat, roundId, student count, winner,
  partial flag, and whether a results record already landed and
  will be deleted). **Export Results reads fresh**
  (`rooms/<room>/results`) before serializing and heals the local
  records map from that read; offline or a failed read downloads
  nothing and errors explicitly instead of silently exporting an
  empty/stale local map, and an empty result set warns before
  downloading an empty file (test mode exports its local records,
  which are local by construction). The pending snapshot is still
  included, marked pending.
- Change record: 2026-12-27 — audit round 22 corrections
  (version stays 2): **reporter history ring re-adopted on
  takeover/restart** — `start()` after `stop()` (spectator-tab
  takeover, re-registration) re-reads and re-indexes the ring
  another tab may have written meanwhile, and a failed adoption
  read is retried (throttled) instead of leaving the ring
  unindexed/unprunable for the life of the page. **History
  failure decoupled from the report loop**: if the history
  update fails after the report node landed, the tick counts as
  success (no failure backoff, no false NOT REPORTING), points
  re-queue locally, and the ring is re-adopted before the next
  report so an over-cap ring is pruned rather than rejecting
  every history update atomically forever. **Reset room confirm
  names the counts** (roster size, recorded results, pending
  snapshot) being deleted.
- Change record: 2026-12-27 — audit round 23 corrections
  (version stays 2): **console load watchdog** — a classic script
  (mirroring the hub's join watchdog) fires after 10 s if the
  console module/auth check/test seeding has not completed, so a
  CDN/filter failure no longer leaves a dead sign-in page (test
  mode included, since it shares the static Firebase imports);
  it shows a diagnostic distinguishing load failure from a wrong
  password and a Reload button, and a late success clears it.
  The Activities subtitle now reads "Overflow ends that
  student's heat" (overflow ends only that student's heat;
  everyone else keeps playing).
- Change record: 2026-12-27 — audit round 24 corrections
  (version stays 2): **no ghost ranking on the Live Board** —
  after Abort/Void (`ended` with `endKind`
  `aborted`/`voided`) or Disarm (`locked` with `endKind`
  `disarmed`; PI abort is `locked`/`aborted`) the board shows an
  explicit empty state naming what happened instead of ranking
  the discarded heat's frozen reports, and an open card detail /
  dual-plot legend is hidden with it. A finished/partial End
  retains `activeActivity`+`roundId`, so its final cards still
  filter to that round. **Every recovery Disarm confirms**
  (leftover banner, unknown activity/heat row, and the
  registry-failure fallback alike), naming activity/heat/state/
  round and that a live round ends class-wide with no snapshot
  or results recorded; declining is a no-op. Reporter `stop()`
  clears run intent (§3), so reconnect/re-registration cannot
  bypass spectator or dead-heat suppression.
- Change record: 2026-12-27 — audit round 25 corrections
  (version stays 2): **declining an auto-end confirm no longer
  re-prompts** — the empty/depleted/partial/INCOMPLETE-majority
  auto-end dialog used to return as a native modal every 30 s
  indefinitely; the decline is now remembered for the round,
  auto-end never asks again for that heat, a banner says so with
  an End-heat-now button, and ending is manual End when ready.
  **All-terminal early End records a full result**: when every
  roster student is in the snapshot as `FINISHED`/`OVERFLOW`
  with nobody excluded (and duration/`startAt` are known), End
  before the clock runs out is not partial — awards/standings
  count; any `RUNNING`/`INCOMPLETE` row or excluded student
  keeps the early-End partial rule. **Admit one is disabled
  while joining is open** (and refused in the handler), so it
  can no longer silently downgrade open joining to one slot.
  **Console latches are gated on the server-time offset**:
  overflow/finished/first-seen (including `_early` arming)/
  metric latches take no evidence judged on the raw laptop
  clock before `.info/serverTimeOffset` lands, auto-end polls
  instead of firing uncorrected, and the offset listener
  rescans all latches on arrival (test mode exempt — its local
  clock is its clock).
- Change record: 2026-12-27 — audit round 26 corrections
  (version stays 2): **snapshot terminal coherence** — the
  snapshot itself refuses terminal events the heat clock says
  cannot have happened yet: a non-latched `FINISHED` needs a
  report clock that reached the end (`t >= duration - 1`) and
  is not ahead of elapsed (`t <= elapsed + 2`), else it demotes
  to `INCOMPLETE`; a non-latched `OVERFLOW` needs
  `survived <= elapsed + 2`, else the row is excluded as
  incoherent. A forged early `FINISHED`/`OVERFLOW` can no
  longer win the round-25 all-terminal full record. **Start
  reissue never moves `startAt` at/after the start**: the
  late-landing reissue fires only while more than 2 s (and
  under 3 s) of countdown remains, re-checked after the guarded
  re-read; a write landing inside that margin starts with a
  short countdown instead of restarting a heat students have
  begun. **Presence preserves eligibility, separate from the
  charge**: console-witnessed armed-standby (fresh `STANDBY`
  report under the current `armId`), countdown, or
  inside-10 s reporting records `presentEarly: 1` on the
  snapshot row (console-derived only, never accepted from
  report data; rules bound it 0–1 in results). A student so
  witnessed stays award/standings-eligible even if a crash,
  rejoin, or Wi-Fi delay makes `joinedElapsed > 10`; the
  late-entry charge in `softIae`/score still stands.
- Change record: 2026-12-27 — audit round 27 corrections
  (version stays 2): **console toolbar gated on loaded state**
  — joining (Open/Admit/Lock), Projector mode, Export, and
  Reset stay disabled, and their handlers refuse, until the
  roster, config, and results listeners have each delivered
  once (pill reads "Loading room state…"), so no guard or
  confirm count ever judges an empty local copy of a room that
  may hold a leftover live heat or a previous session's
  results; Sign out stays available as the escape hatch, and
  test mode (synchronously seeded) is exempt. **Presence is
  console-witnessed only**: `presentEarly` now comes solely
  from an explicit `_present` marking taken at the console's
  own sighting elapsed (armed standby, countdown, or reporting
  inside the first 10 s) — never from the report's client
  clock `t`, and the snapshot no longer derives presence from
  a first-seen value ≤ 10 s, so a behind-clock or reopened-save
  late entrant cannot manufacture eligibility. The round-14
  queued-report `t` still evidences first-seen for the
  `joinedElapsed` floor only. **Identity persistence is
  best-effort**: a full/blocked localStorage (shared-profile
  quota) can no longer throw inside `claimName`/
  `applyIdentity` and leave a roster-registered student
  unmarked and locked out; the roster entry is the identity
  of record and the local name/code copy is a convenience.
- Change record: 2026-12-27 — audit round 28 corrections
  (version stays 2): **Arm refuses over armed/unknown** — Arm
  is from `locked`/`ended` only (§13.1), enforced locally and
  on the fresh config re-read, and an unknown activity/heat
  config must be recovered (confirming Disarm) before anything
  arms over it; previously the fresh check refused only
  countdown/running/PI, so a pre-load console could overwrite
  an armed round (new `armId`, class re-navigated) or an
  unknown round with no recovery confirm, and arming another
  activity over an armed one was enabled. **First-seen floor
  is console-witnessed**: the sighting latched is the console's
  elapsed at sighting; client heat clock `t` counts as
  queued-report evidence only within 5 s coherence either way
  (round 14 accepted any `t <= elapsed+5`, so a first report
  at elapsed 50 claiming `t=0` latched first-seen 0 and disarmed
  the `joinedElapsed` floor, its charge, and ineligibility).
- Change record: 2026-12-27 — audit round 29 corrections
  (version stays 2): **leftover banner revalidated on every
  config delivery** — the banner is built for one
  round/activity/heat (and at most one pending snapshot); if
  another console ends that round and moves on, or the round
  stops being live, the banner hides and its
  snapshot/abort/disarm/adopt/dismiss buttons re-check the
  captured round at click time and do nothing on a moved-on
  round (previously Adopt/Dismiss marked the *current* round
  adopted/dismissed under the old round's text). Reset also
  clears the banner. **Award coherence**: a `FINISHED` row
  claiming `peakLevel`/`recoveryPeak >= 100` (touching 100% is
  overflow) wins no finisher award including Winner and Best
  Recovery, and settle-based awards require
  `finalStepT + settleTime <= duration` when the duration is
  known (a `settleTime` of 999 in an 85 s heat cannot win
  Fastest Settle); absent peak fields on legacy rows are not
  penalised.
- Change record: 2026-12-27 — audit round 30 / Amendment A22
  (version stays 2; no behaviour change): **`presentEarly`
  eligibility ratified** — console-witnessed presence (armed
  standby, countdown, or reporting inside the first 10 s)
  preserves award/standings eligibility despite
  `joinedElapsed > 10`, with the late-entry charge still
  applying, superseding Amendment A1's unqualified
  first-entry->10 s ineligibility. This ratifies the round-26
  build behaviour described in §13; the incentive is priced by
  the retained charge.
- Change record: 2026-12-27 — audit round 31 corrections
  (version stays 2): **standings coherence** — the round-29
  award-coherence check now also gates Workshop Standings: a
  `FINISHED` row claiming `peakLevel`/`recoveryPeak >= 100`
  earns no standings points (previously it took top place
  points while the honest finisher won the award).
  **Missing required scoring fields**: a snapshot row still
  missing `softIae` or `joinedElapsed` after the console
  latches demotes to `INCOMPLETE` rank 0 (score 0 when
  `softIae` is missing) instead of recording a claimed score
  at top rank. **Activities tab order**: the Unit 200 panel
  renders below the registry activity list so the Unit 100
  Arm/Start controls are above the fold at 1366×768.
- Change record: 2026-12-27 — audit round 32 corrections
  (version stays 2): **delete/rename disclosure** — recorded
  results are immutable snapshots (A17): the Delete confirm, and
  a Rename confirm shown when the student is in a recorded or
  pending snapshot, state that recorded heats keep the student /
  old name in results, awards, and standings, and that voiding
  the heat or superseding it with a scored re-run is the only
  remedy. The pending-snapshot wording no longer promises
  exclusion: a pending record may already have landed, and
  Retry then discharges the stored record unchanged.
- Change record: 2026-12-27 — audit round 33 corrections
  (version stays 2): **metric-latch error integrals are
  time-bounded** — `iae`/`softIae` latch only when within
  `100 * max(report t, joinedElapsed) + 5` %·s (error cannot
  exceed 100 points, so the integral cannot grow faster than
  100 %·s per second; the `joinedElapsed` term licences an
  honest late entrant's retroactive charge, including a
  provisional-entry correction that moves `joinedElapsed` past
  the played report clock). One glitched early report claiming
  a physically impossible integral no longer poisons the
  recorded score permanently. **Abort confirm counts fresh
  reports, countdown included** — the participant count in the
  Abort dialog uses the same freshness test as the connected
  count (`serverTs` within 5 s, not disconnected) and includes
  `COUNTDOWN` status, so it no longer reads "0 student(s)
  reporting" during countdown or counts tabs closed minutes
  ago while running.
- Change record: 2026-12-27 — audit round 34 corrections
  (version stays 2): **armed state is visible on Roll Call** —
  whenever config is `armed`, Roll Call shows a non-dismissible
  banner naming the activity/heat, warning that joining students
  are sent to its standby screen, and pointing to Activities to
  Start or Disarm; a leftover armed heat can no longer hijack
  the next class's join flow unseen (the leftover-round banner
  still covers countdown/running). **Activities tab fits phone
  width** — activity rows stack unit/state over title/subtitle
  at ≤560px instead of forcing a 444px row at a 390px viewport
  with Arm off-edge. **Stale terminal reports snapshot** — a
  `FINISHED`/`OVERFLOW` report naming this round and passing
  terminal coherence against the heat clock is recorded however
  old its `serverTs` is; age alone no longer excludes it, so a
  console absent at the buzzer and reopened after students
  closed their laptops still records the completed heat (a
  future-dated `serverTs` still excludes; stale `RUNNING` still
  records `INCOMPLETE`).
- Change record: 2026-12-27 — audit round 35 corrections
  (version stays 2): **terminal latches store whitelisted
  bounded fields only** — overflow/finished latch entries keep
  only the bounded numeric snapshot fields plus
  status/roundId/name/code/observedAt, sanitized on every save
  (shrinking latches stored by older builds); raw client report
  data is never spread into localStorage, so one crafted report
  cannot bloat the latch past the storage quota and silently
  kill latch persistence. **Projector wall hides identity
  codes** — roll call, Live Board cards/details, awards
  (winner, table, detail), and standings omit student codes in
  projector mode; codes are re-admission verification and a
  code readable on the wall verifies nobody (teacher console
  keeps them). **Late results delivery does not hijack the
  wall** — a fresh results record switches the projector to
  Awards only when no heat is armed/countdown/running (or in a
  live PI phase other than its own reveal/rematch); a projector
  reconnecting after the next heat started stays on the Live
  Board.
- Change record: 2026-12-27 — audit round 37 corrections
  (version stays 2): **terminal board cards never dim** — an
  `OVERFLOW`/`FINISHED` card stays bright and ranked with no
  `· no signal` suffix however stale its last report is (spec
  §5); freshness dimming applies only to non-terminal cards.
  (Round 36 was a tank-core emission clamp; no contract change.)
- Change record: 2026-12-27 — audit round 41 corrections
  (version stays 2): **console offset-known gate** — the
  pre-handshake `.info/serverTimeOffset` delivery (null/0) no
  longer counts as a known offset; the console accepts an
  offset only from a delivery while `.info/connected` is true
  or a fresh read issued on a connect transition, so the Start
  and latch clock gates cannot open on the raw laptop clock.
  (Rounds 38–40 touched no console/interface surface.)
- Change record: 2026-12-27 — audit round 42 corrections
  (version stays 2): **`startAt` freshness tightened** in the
  rules to `now - 15000` (was `now - 120000`, longer than the
  longest heat): a Start queued through an undetected
  disconnect and landing up to ~2 minutes late previously
  minted a heat whose clock had already elapsed, or overwrote
  another console's live round; legitimate writes mint
  `startAt` at server now (PI experiment) or 5 s ahead (tank
  Start/reissue), so the 15 s bound preserves every honest
  write. **Timing coherence vs claimed entry**: a settle
  instant `finalStep + settleTime` or an overflow `survived`
  preceding `joinedElapsed` (1 s slack) is impossible — the
  metric/overflow latches refuse to latch it, the snapshot
  records the settle as never settled and demotes the
  overflow to `INCOMPLETE` rank 0, a non-latched overflow
  whose report clock disagrees with `survived` is excluded
  (mirroring the latch bound), and `computeAwards` re-checks
  both so recomputation over recorded rows cannot crown
  either shape.
- Change record: 2026-12-27 — audit round 43 corrections
  (version stays 2): **projector Awards auto-switch** now
  completes on the config `ended` transition when fresh results
  arrived while config still said running (the normal
  snapshot-then-ended end sequence), still never during a live
  heat; **console offset acceptance** requires a finite number
  (null/placeholder never marks the offset known); a **FINISHED
  row with no `level`** demotes to `INCOMPLETE` at snapshot and
  cannot pass the settle-award final-band gate on a reported
  `finalError` alone (A4).
- Change record: 2026-12-27 — audit round 44 corrections
  (version stays 2): **terminal-latch integral coherence** —
  the overflow/finished latches now bound `iae`/`softIae` by
  elapsed heat time like the metric latch (round 33): a
  terminal report whose integrals exceed
  `100 * max(clock, joinedElapsed) + 5` (clock = `survived`
  for overflow, heat duration for finished) is refused the
  latch, so one transient impossible integral cannot
  permanently destroy an honest result and a corrected later
  terminal report can still latch; stored latch entries from
  older builds failing the bound are dropped on save.
- Change record: 2026-12-27 — audit round 1 / Amendment A1
  corrections to §13 (version stays 2; §13 clarified, no v1
  behaviour changed): participant-only snapshot with freshness and
  field whitelist, End-during-countdown cancels, abort/void paths,
  console heat clock and auto-end, unique `armId` per Arm, start
  guards, board big number shows `score` (sort still by `rank`),
  dual-plot colours PV dark / SP red with legend, projector mode
  (`?projector=1`), bounded report-data fields in the rules,
  award qualifications and place-points standings, late-entry
  `joinedElapsed` rule.

## 11. Planned extensions — not yet implemented

Recorded so a future change builds on a stated design instead of
improvising one. Nothing in this section is current behaviour.

None are currently recorded.

## 12. Conformance checklist for a new activity

- [ ] Uses `MoeFirebaseReporter` from this repo; no direct database
      writes from the activity page.
- [ ] Passes a unique `activity` id and a `schema` number.
- [ ] Handles `init()` errors `not-registered` and `removed`, and
      uses `onIdentity`/`onStatus` to show the student their state.
- [ ] Reports through `start(getState)` at 2 Hz (or justifies a
      different rate against §8's cost note).
- [ ] `data` values are scalars or one-level objects of scalars;
      strings ≤ 128 chars; keys contain none of `. $ # [ ] /`.
- [ ] Series points are `[t, value]` finite pairs on a monotonic
      activity clock `t` in seconds.
- [ ] The field named by `sortBy` (or the default, `score`) is
      numeric and present in every report.
- [ ] Room config for the activity (`sortBy`, `sparkKey`,
      `sparkRefKey`, `fields`, and as needed `labels`, `units`,
      `precisions`, `plot`, `sparkKey2`, `barMin`, `barMax`) is
      written down with the activity, so the room can be set up
      without reading the activity's code.
- [ ] Previewed on the teacher console at class scale before the
      session (the console's `?test=25` / `?test=50` URLs show the
      board layout with synthetic students; a live check with a few
      real laptops covers the rest).

## 13. Contract version 2 — round control, results, registry

Added 2026-12-27. Everything in §§1–12 is unchanged; this section
is additive. It exists because a synchronized class activity (every
student starting the same heat at the same moment, ranked fairly,
with results that survive the next heat) needs three things v1 did
not have: teacher round control, a permanent results record, and
one registry describing every activity.

### 13.1 Round control (config keys)

Round state lives in the room config as flat teacher-written keys,
alongside the §7 board keys. Config reads are authorized for any
signed-in student and writes are teacher-only, as before; no rules
change was needed for these keys because they are flat scalars.

| Key | Type | Meaning |
|---|---|---|
| `activeActivity` | string | Registry id of the armed activity; absent when none is armed. |
| `roundState` | string | `locked` \| `armed` \| `countdown` \| `running` \| `ended`; Unit 200 phases `experiment` \| `submit` \| `reveal` \| `rematch` (§14). Absent means `locked`. |
| `heat` | number | Heat number within the activity (registry-defined). |
| `roundId` | string | Unique id of the current round, minted at Start; absent before Start and after Disarm/Reset. |
| `startAt` | number | Server-epoch milliseconds at which the heat clock is t = 0. Rules bound writes to `now - 15000` .. `now + 60000` (freshness window, tightened round 42 from `now - 120000`: legitimate writes mint `startAt` at server now or 5 s ahead, so a queued Start landing more than ~15–20 s late is rules-rejected instead of minting a heat whose clock has already run); clearing with `null` is unaffected. |
| `armId` | string | Unique id minted on every Arm. Hubs key auto-navigation on it changing, so arming Heat 2 navigates students again even though `activeActivity`/`roundState` repeat. Cleared on Disarm/Reset. |
| `endKind` | string | How the last round ended: `finished` \| `partial` \| `aborted` \| `voided` \| `disarmed`. Written on every end path (End, early/partial End, Abort, pending-snapshot void, Disarm) so student pages can banner truthfully; cleared on Arm/Start/countdown-cancel/Reset. Rules enumerate the values. |
| `roomEpoch` | number | Round 50 destructive-write guard. Server-epoch-ms session token, advanced by Reset and by Open joining, never cleared. Rules validate it monotonic (`0 ≤ roomEpoch ≤ now + 60000` and never below the stored value). Delete-student, Rename, Reset, and the Reset sweep include `config/roomEpoch` in their multi-path update with the epoch captured from a fresh read at issue time (Reset/sweep carry the newly minted epoch); if the room has since moved on (reset or joining reopened) the stored epoch is higher, validation fails, and the whole queued update is rejected atomically — a stale queued destructive write cannot land on the new session. Residual: a move-on within the same epoch (no reset/reopen) is not distinguished. |
| `stepDelay` | number | Amendment A2: seconds from heat start to the first setpoint step, randomized 3–15 at Start and never disclosed to students (targets are disclosed, the instant is not), so anticipatory bang-bang cannot pre-position. Activity pages must schedule the first step at `stepDelay` (falling back to the registry schedule when absent). Cleared on Arm/Disarm/Abort/Reset. Rules bound it 0–60. |

State machine, driven from the console's Activities tab:

- **Arm** (from `locked` or `ended` only; round 28): refuses —
  locally and on the fresh config re-read — over an `armed`,
  live, or PI-phase round and over an unknown activity/heat
  config, which must be recovered (Disarm, confirming for
  unknown rounds) first; a console reloaded mid-standby with
  empty local state cannot overwrite the armed round. Writes
  the activity's board
  configuration (§7 keys, from the registry — every board key,
  with `null` clearing any the new activity does not set, so a
  previous activity's board keys never linger; round 10) plus
  `activeActivity`, `roundState: "armed"`, `heat`, a unique
  `armId`, and clears `roundId`/`startAt`. Students see the
  activity unlock and enter its standby screen.
- **Start** (only from `armed`): the confirm dialog always names
  the activity and heat; the console re-reads config immediately
  before writing and aborts if another window already started a
  round (`roundId` appeared or state left `armed`). It mints a
  unique `roundId`, a randomized `stepDelay` (3–15 s, A2/A3), and
  writes `roundState: "countdown"` with `startAt` five seconds
  ahead on the **server** clock. `startAt` is authoritative: an
  activity page computes elapsed time from `startAt` (correcting
  its own clock with the Firebase server-time offset) and runs the
  heat from that instant whether or not the console is still open.
  The console additionally flips `roundState` to `"running"` at
  `startAt` as a convenience signal; nothing may depend on that
  write arriving. If the Start write lands late and leaves under
  3 s but more than 2 s of countdown, the console reissues
  `startAt` five seconds out (round 17, gated round 26; guarded
  re-read, margin re-checked before writing, bounded attempts) —
  students see the countdown restart. It never reissues at or
  after `startAt` or inside the 2 s margin: a write landing that
  late starts with a short countdown rather than moving the
  start after students have begun.
  Start warns (confirm, not block) when no
  students are connected, joining is still open, or the heat
  already has recorded results. Completed heats are marked ✓ on
  their heat buttons.
- **End** (from `running`, or from `countdown` once the heat
  clock has started): snapshots results (§13.2) first, then
  writes `roundState: "ended"` with `endKind: "finished"` (or
  `"partial"` for an early End). The snapshot is **rebuilt after
  the End confirm and again on retry** (while the pending round
  is still live), so final reports landing during the dialog or
  after a failed attempt are recorded; a retry rebuild that
  would record **fewer** students than the pending record
  requires an explicit confirm (declining retries the original
  record). Arm, Disarm, Abort, and End — like Start — re-read
  config immediately before writing and abort on a state
  mismatch, so a second console window cannot be overwritten.
  Pending-snapshot
  finish/void first check the pending `roundId` still matches
  config: a mismatch never flips a different live round to
  `ended` — void then discards the pending record and deletes
  any results record that already landed for that round
  (round 10), touching no config. The pending snapshot is persisted
  in the console's localStorage before the write is attempted and
  cleared only after the `ended` write succeeds, so a reload
  mid-End still blocks re-arming and offers retry **or void**
  (discard the results, end the heat, unblock) — results are
  never silently overwritten by the next heat, and the console
  never deadlocks on a snapshot that can never succeed. If the
  pending record cannot be persisted (storage full/blocked), the
  console shows a visible do-not-reload warning instead of
  failing silently (round 8). A
  double-End (button racing auto-end) is guarded; only one
  snapshot is written, and a snapshot **never overwrites** an
  existing `results/<roundId>` record (console check plus a
  per-round rules guard). Ending **early** (any End with elapsed < registry
  duration, final second included) requires a confirm naming the consequence and records
  a **partial** record (`partial: true`): no awards, excluded
  from standings and completed-heat marks. Sole carve-out
  (round 25): an **all-terminal** snapshot — every roster
  student recorded `FINISHED`/`OVERFLOW`, nobody excluded,
  duration/`startAt` known — records a full result with
  awards/standings even though the clock has not run out. An empty or depleted
  snapshot (fewer than half the roster qualifying) likewise
  requires an explicit confirm, naming who was excluded and why.
  Every End confirm states the counts — participants,
  `INCOMPLETE`, excluded — before the teacher commits (round 7).
- **Abort** (from `countdown`/`running`): ends the heat
  **without** a snapshot (`endKind: "aborted"`) — the escape
  hatch for a heat that should never have started. Students
  return to the hub; nothing is recorded. Voiding a pending
  snapshot writes `roundState: "ended"` with `roundId`/`startAt`/
  `stepDelay` cleared and `endKind: "voided"` (round 8 — leaving
  `roundId` set made the hub wait forever for a results record
  that will never exist); the config write lands before the
  pending record is cleared, so a failed write keeps the
  retry/void block. Void also deletes any results record that
  already landed for the round (round 10), and voiding a
  **recorded** heat from Awards does the same config clearing
  when config still names that round.
- **End during `countdown` before `startAt` is a cancel**: back
  to `armed`, `roundId`/`startAt`/`stepDelay` cleared, **no
  snapshot** — a heat that never ran leaves no results record.
- **Auto-end**: the console shows a heat clock (countdown, then
  elapsed / registry duration) and ends the heat itself at
  `startAt + duration + 3 s` (grace for final reports),
  **deferred up to 10 s further while fresh `RUNNING` reports
  are still arriving** (round 7: final `FINISHED` reports in
  flight land before the snapshot instead of recording those
  students `INCOMPLETE`), **from
  countdown state too** — if the running flip never landed, the
  heat still ends on time. Timers are re-armed from config alone,
  so a console reload during countdown/running restores the
  clock, the running flip, and auto-end; timers also re-arm
  when the server-time offset arrives or changes, so they never
  fire on an uncorrected laptop clock. `startAt` remains
  authoritative for activity pages. A round already overdue when
  the console loads is a **leftover**: the console warns and does
  **not** auto-snapshot it without the teacher's explicit confirm
  (snapshot/end now, abort, or the confirmed Adopt & auto-end).
  The leftover judgement is re-made when the server-time offset
  arrives (the first config delivery can precede it), and the
  banner is revalidated on every later config delivery
  (round 29): it hides when its round/activity/heat or pending
  snapshot no longer matches config, and its buttons refuse to
  act on a round that has moved on. Dismissing
  the banner **only hides it** (round 16): the auto-end hold
  stays until manual End/Abort/Disarm or explicit adoption, so
  an overdue round is never snapshotted by dismissing a warning.
  The banner never offers a refused action (round 11): with a
  pending snapshot it offers only retry/void, and for an unknown
  activity/heat (no known duration, no auto-end) it says so and
  offers snapshot/abort/disarm recovery. Declining any leftover
  action's confirm is a no-op (round 14): the hold and banner
  clear only on the confirmed, successful action. Clearing either
  auto-end block — explicitly adopting a leftover round, or
  retrying/voiding a pending snapshot (including voiding a
  recorded heat that discharges one) — **re-arms auto-end**
  for a still-live round (round 12): the timer key includes
  both blockers and a blocked auto-end polls rather than
  dying, so a recovered heat never runs forever. A retry of a
  failed early End recomputes partial from elapsed at retry
  time (round 12): retried after full duration it records a
  full result with awards/standings, not a sticky partial.
  Declining the auto-end confirm (empty/depleted/partial/
  `INCOMPLETE`-majority) is final for the round (round 25):
  no repeated modal — a banner offers manual End instead.
- **Disarm** (from `armed` or `ended`): writes
  `roundState: "locked"`, clears `activeActivity` (sending the
  class back to the hub) and
  `roundId`/`startAt`/`armId`/`stepDelay`, and writes
  `endKind: "disarmed"`. **Recovery Disarm** — the leftover
  banner, the unknown activity/heat row, and the
  registry-failure fallback, which can clear config from any
  state including live — always confirms first (round 24),
  naming activity/heat/state/round and that a live round ends
  class-wide with no snapshot or results recorded; declining
  changes nothing, and if the round moved on under the dialog
  the confirmed disarm refuses instead of clearing the new round.
- **Projector mode** (`roster.html?projector=1`, opened by the
  console toolbar's **Projector mode** button in a new tab): the
  wall only —
  toolbar (including Reset/danger controls) and the Activities
  tab are hidden; Roll Call, Live Board, and Awards show with
  wall zoom (round 7: roll call belongs on the wall at class
  start). It is **read-only**, enforced in code, not just
  hidden: roll call shows no Rename/Delete (and the handlers
  refuse), and there is no auto-end, snapshot, void, or export
  from that window. Excluded students' names/reasons in Awards
  are likewise console-only: the projector shows the excluded
  count, never the names (round 7). When a heat ends, the projector switches itself to the
  Awards view for the just-ended heat; on Arm/Start it switches
  itself back to the Live Board. Projector sign-in uses
  **session persistence** (closing the wall browser ends the
  teacher session there) under a **confined named app instance**
  (`moeterm-projector`, round 12), separate from the console's
  session in the same browser profile: the wall signs in once
  per browser session, and its visible **Sign out** button ends
  only the projector session — the confirm says so — never the
  console's auto-end/snapshot session. Removing
  `?projector=1` on that browser is an accepted residual
  (Amendment A4). Disabled console buttons render visibly
  disabled (grey ground, dashed border, readable label) in
  every button style (round 12).
- **Console write timeouts**: every console write/read is bounded
  (8 s); a timeout surfaces a visible error noting the write may
  or may not have landed — action errors always say so and direct
  the teacher to check the visible state before retrying, never
  "nothing was changed".
- **Destructive-action guards**: closing/reloading the console
  during a live heat or with a pending snapshot triggers a
  `beforeunload` warning (round 7; projector windows exempt,
  intentional sign-out reload suppressed). Reset room, Sign out, Delete
  student, and Open joining / Admit one during a live
  (`countdown`/`running`) heat or with a pending snapshot require
  an explicit confirm naming the consequence (results discarded
  or unrecorded, auto-end/snapshot lost, student excluded from
  the snapshot, late-entry roster change). Before that, the
  toolbar itself is **gated on loaded state** (round 27):
  joining, Projector mode, Export, and Reset are disabled —
  and refuse if invoked — until roster, config, and results
  have each delivered once, so no confirm ever counts an
  empty local copy; Sign out remains available throughout.
- **Banners**: the leftover-round warning and the
  pre-existing-results warning are separate elements; neither
  overwrites the other. While config is `armed`, Roll Call
  additionally shows a non-dismissible armed banner naming the
  activity/heat (round 34), so a leftover armed heat is visible
  where class starts and cannot silently send joining students
  to its standby screen. A **pending-snapshot indicator** shows
  on the Live Board (hence the projector) while a snapshot is
  pending/failed in the console, or once the heat clock has run
  out with no results record for the round yet.
- **Board presentation**: after Abort/Void or Disarm the board
  shows an explicit empty state (round 24) — never a ghost
  ranking of the discarded heat's frozen reports; a
  finished/partial End keeps its final cards, filtered to that
  round. Cards and rank numbers are neutral;
  red is reserved for the `OVERFLOW` status pill (and card edge)
  so overflow is salient without colouring the wall. The dual
  PV/SP sparkline uses a fixed 0–100 scale on every card
  (config `sparkMin`/`sparkMax` may override), so trends are
  comparable across students. In projector mode the wall zoom
  auto-fits the visible wall into the viewport height (Live
  Board, Roll Call, and Workshop Standings; 440px projector
  card tracks, no scrolling); a manual zoom overrides until Reset
  re-arms auto-fit. **Every mutating console action is serialized
  by one lock** (round 11): Arm/Start/heat-change/Disarm/Abort/
  End/retry/void/Reset/joining/Delete/Rename/Export/sign-in/
  sign-out cannot interleave in one window, confirm dialogs
  included; auto-end defers while another action runs. If the
  registry fails to load, the Activities tab still offers
  fallback End / Abort / Disarm controls for whatever round
  config names, and config naming an unknown activity/heat gets
  an always-present recovery row (Abort live, Disarm/clear in
  every state), so a live round is never stranded.
- **Board header and connected count**: the Live Board header
  names activity, heat, round state, and heat clock. The
  Activities tab's connected count counts only fresh reports for
  the right activity **and** heat, and names roster students not
  yet in the heat. Cards are keyboard-operable (Enter/Space opens
  detail); stale cards use explicit muted colours, never opacity.

An activity page must enforce this state itself: opened directly
by URL while `locked` (or armed for a different activity), it
shows standby and cannot start early. Greyed-out hub rows are
presentation, not enforcement. A reload mid-heat resumes the
student's saved state for that `roundId`; a student admitted
mid-heat joins the schedule at the current elapsed time.

### 13.2 Results snapshot

At End, before `roundState` becomes `ended`, the console writes
one permanent record per round:

```
rooms/<room>/results/<roundId> = {
  activity: "<registry id>",
  heat: <number>,
  endedAt: <server-epoch ms>,
  students: {
    <uid>: { name, code, ...scalar report data fields }
  },
  partial: true,              // only for an early End (A2)
  excludedCount: <number>,    // only when excluded; capped at 1000
  excluded: "Name (reason); …",
  awards: {
    winner:         { uid, name, code, value },
    fastestSettle:  { uid, name, code, value },
    leastOvershoot: { uid, name, code, value },
    smoothestValve: { uid, name, code, value },
    bestRecovery:   { uid, name, code, value }
  }
}
```

- `students` is **participants only**: roster students whose
  latest report matches this activity and heat **and carries
  this round's `roundId`** (top-level or `data.roundId`; absent
  or mismatched — `RUNNING` included, round 11 — is excluded as
  a stale tail) — is fresh
  (`serverTs` < 15 s old), and carries status `RUNNING`,
  `FINISHED`, or `OVERFLOW` — except a stale `RUNNING` row,
  which is recorded `INCOMPLETE` however stale (> 15 s
  included), and except a stale `FINISHED`/`OVERFLOW` row
  naming this round and passing terminal coherence against
  the heat clock, which is recorded however old `serverTs`
  is (round 34: a console absent at the buzzer must not lose
  a completed heat to report age alone; a future-dated
  `serverTs` still excludes). A report whose activity clock `t` lags the heat
  elapsed by > 5 s is stale however fresh `serverTs` looks. Non-participants, other stale reports, and
  standby/countdown reports never enter the permanent record.
  `name`/`code` come from the roster record, never from report
  data. Report fields are a bounded whitelist (`rank`, `score`,
  `level`, `sp`, `valve`, `iae`, `softIae`, `survived`,
  `settleTime`, `overshoot`, `valveTravel`, `peakLevel`,
  `recoveryPeak`, `heat`, `joinedElapsed`, `finalError`,
  `status`), numbers
  clamped to the ranges the rules enforce; anything else a client
  sends is dropped. Excluded roster students are counted and
  listed with reasons, in the End confirm and in the record.
- **Award-metric extremes + score latch (rounds 6–7)**: the
  console also latches, per student per round (persisted), the
  extreme metrics it observes — max `valveTravel`/`peakLevel`/
  `overshoot`/`recoveryPeak`/`softIae`/`iae`, earliest
  `settleTime >= 0` — and the snapshot honours them over the
  final report, so a wiped tab cannot shrink its own metrics or
  restart its error integral near zero to buy back score:
  `score` is recomputed from the latched maximum `softIae`.
- **Overflow latch (A2)**: the console records the earliest
  `OVERFLOW` it observes per student per round (persisted in
  localStorage) and the snapshot honours it over any later
  report, however fresh — a wiped or parallel tab reporting
  `RUNNING`/`FINISHED` after an overflow cannot resurrect the
  student in the permanent record.
- **Cross-field consistency (A2)** is enforced at snapshot:
  `score` is recomputed from `softIae` when present, `iae` is at
  least `softIae`, `rank` is recomputed from status/score/
  survived, overflow rows are pinned to level/peak 100 and valve
  0 with survived clamped to the duration, finishers' survived
  is the duration, a `RUNNING` row past the duration becomes
  `FINISHED` only when its report is fresh (age <= 2 s) and
  its activity clock reached `t >= duration - 1` (a
  self-declared `FINISHED` whose clock never reached the end
  is likewise `INCOMPLETE`), and a **stale** `RUNNING` row
  (report gone silent, or report clock lagging the heat
  elapsed by > 5 s) becomes
  `INCOMPLETE` — recorded, ranked below finishers and
  overflowed students, never a finisher, award winner, or
  standings earner — and incoherent rows (e.g. `FINISHED` at
  level 100, overflow without a survival time) are excluded
  with the reason recorded. Round 11 adds: `recoveryPeak` is
  clamped to `peakLevel`; `finalError` is recomputed as
  level − final SP when it disagrees beyond rounding (a forged
  in-band value cannot pass the settle gate); and
  `softIae`/`iae` are floored at the late-entry charge implied
  by the recorded `joinedElapsed` (exact core charge for
  `tank-level`), so a claimed late entry cannot keep a perfect
  score. Latches (overflow/finished/first-seen/metric) likewise
  require a matching `roundId` and rescan when the roster
  arrives; the FINISHED latch (round 13) honours an observed
  buzzer finish over a later stale RUNNING tail, with the
  overflow latch taking precedence. Terminal latches also
  require wall-clock coherence (round 14): the heat elapsed
  must say the overflow/finish could already have happened
  (5 s slack), and an unknown `startAt` never latches. The
  snapshot enforces terminal coherence itself for non-latched
  rows (round 26): `FINISHED` requires `t >= duration - 1` and
  `t <= elapsed + 2`, else `INCOMPLETE`; `OVERFLOW` requires
  `survived <= elapsed + 2`, else excluded as incoherent — a
  forged terminal report cannot win an all-terminal early End
  before the heat could have produced it. Timing coherence vs
  the claimed entry (round 42): neither event can precede
  `joinedElapsed` (1 s slack) — a settle instant
  `finalStep + settleTime` before entry records as never
  settled (`settleTime: -1`, settle-based awards forfeited,
  score/rank stand), an `OVERFLOW` `survived` before entry
  demotes to `INCOMPLETE` rank 0, a non-latched `OVERFLOW`
  whose report clock disagrees with `survived` (outside
  `survived - 5 .. max(survived, duration) + 5`, mirroring the
  overflow latch) is excluded, and the overflow/metric latches
  refuse to latch either impossible shape in the first place.
  The entry check uses the claimed `joinedElapsed`, before the
  first-seen floor can raise it, so a delayed first sighting
  cannot retroactively incohere an honest row.
- Award entries are omitted when nobody qualifies (Realtime
  Database stores no empty objects; `students`/`awards` may
  likewise be absent for an empty heat, which is why the rules
  require only `activity`, `heat`, and `endedAt`).
- Awards are computed by the console from the snapshot fields, per
  the activity's definitions (§13.4 for `tank-level`): the winner
  is the highest board rank encoding (tie-break raw `iae`), so
  awards always agree with the board the class just watched; the
  winner's recorded `value` is their **score**, never the rank
  encoding. There is **no fallback winner**: if no eligible
  student qualifies, the record has no winner and the Awards view
  says so instead of crowning the top row. A student whose first
  entry was > 10 s after heat start (`joinedElapsed`, §13.4) is
  award-ineligible **and earns no standings points**, unless the
  console witnessed them present early (`presentEarly`, round
  26, ratified by Amendment A22 — below); missing `softIae` or
  `joinedElapsed` is likewise ineligible, never assumed clean. The console also latches
  **first-seen** elapsed per student per round: when it watched
  the round from before start+10 s, a first sighting after 10 s
  floors `joinedElapsed` (charging the late entry) **unless the
  student was witnessed present early**. Presence — a fresh
  armed-standby report under the current `armId`, a countdown
  sighting, or reporting inside the first 10 s — is recorded on
  the snapshot row as `presentEarly: 1` (console-derived only;
  a value in report `data` is ignored) and preserves award/
  standings eligibility **separately from the charge**: a
  crash/rejoin or Wi-Fi-delayed entry past 10 s keeps its
  late-entry charge in `softIae`/score but stays eligible. The
  first-seen sighting time is the **console's elapsed at
  sighting** (round 28); the report's own heat clock `t` counts
  as queued-report evidence only when coherent with the console
  clock within 5 s either way, so a report queued a few seconds
  is not floored for the delay, but a first report at console
  elapsed 50 claiming `t=0` latches first-seen 50 and the floor
  (charge + ineligibility) applies. **Presence**
  (`_present`/`presentEarly`) and
  `_early` arm only from the console's own sighting elapsed
  (round 27) — a client-claimed `t` can never manufacture
  eligibility, and the snapshot derives presence only from an
  explicit `_present` marking, never from a first-seen
  value ≤ 10 s. First
  sightings inside 10 s never floor: that is report arrival,
  not entry. `STANDBY` reports are not a first-seen sighting
  (round 10): sitting on the standby screen is not entry and
  never floors or erases `joinedElapsed` — armed standby counts
  as presence for eligibility only (round 26).
- Rules: `results` is readable only by the teacher and roster
  members of the room (students read their awards; a signed-in
  non-member cannot), and writable only by the teacher, per
  round: a write may create `results/<roundId>` or delete it,
  never overwrite an existing record. Validation bounds the
  shape: known top-level keys only (including `partial`,
  `excludedCount`, `excluded`), string/number bounds, student
  fields scalar and ≤ 128 chars, award entries exactly
  `{uid, name, code, value}`. Report `data` bounds include
  `softIae` (0–10000) and `recoveryPeak` (−1–100; −1 is the
  no-recovery sentinel), and `roundId` (string ≤ 64, top-level
  or in `data`); series and
  history rings are capped (≤ 8 series, ≤ 400 points each, point
  times 0–10000, values −10–110).
- The console's Awards view renders these records: winner, top
  five, award cards, a **full results table of every snapshotted
  student**, a per-heat selector, Workshop Standings, and JSON
  export (not on the projector); **every export includes a
  pending snapshot** under `_pendingSnapshot`, marked
  `pending: true` with its `roundId`, so an export taken before
  retry/void never silently omits the unrecorded heat. The
  per-heat selector shows
  each record's **session date and time**, and Workshop
  Standings notes which session date(s) its counted records span
  (warning when more than one). Voiding a recorded heat
  identifies the run (roundId, date/time, student count, winner)
  and warns that voiding the latest run **resurrects the
  superseded run** in standings/completed marks. Winner/award
  cards, top-five
  rows, results-table rows, and standings rows are clickable
  (and keyboard-operable) to that student's recorded detail.
  The winner card labels the scored soft error area and the raw
  IAE as what they are, never swapped. The view auto-advances to the
  just-ended heat. Standings are **normalized place points per heat** (1st
  of N scores 30, …, last scores 30/N; exact ties share;
  only `FINISHED`/`OVERFLOW` rows earn points), never raw
  score sums, so an overflowed student's frozen score cannot
  outscore finishers across heats. Re-running a heat keeps every
  record, but standings (and completed-heat marks) count only
  the **latest** non-partial record per activity+heat; older
  records are labelled **superseded** and partial records
  **PARTIAL** in the selector and record header. A recorded heat
  can be voided/deleted from the Awards view (never from the
  projector). If results already exist when the console loads, a
  banner warns they may be a previous session's, with
  export/reset reminder. Reset room deletes each results record
  along with the roster — export first to keep them.

### 13.3 Activity registry

`activities.js` is the single source of truth read by the student
hub, the teacher console, and board setup. It exports:

- `ACTIVITIES`: items `{id, unit, title, subtitle, page,
  available, heats: [{heat, label, target, duration}],
  board: {...§7 config...}, awardMetrics}`. Placeholder units
  carry `available: false`, `page: null`, `heats: []`, and
  `board: null`; consumers show them locked and never arm them.
- `activityById(id)`: the registry item or `null`.
- `boardConfigFor(id)`: the §7 board configuration Arm writes.

Consumers code defensively: a missing or malformed registry
degrades to "activities unavailable" in the console and must never
break Roll Call or the Live Board. Board config values are
sanitised to what the rules admit under `config` (scalars, string
arrays, one-level string maps; `precisions` values are strings)
before writing.

### 13.4 Worked example: `tank-level` (Unit 100)

Reporter activity id `tank-level`, schema 1, series `pv` and `sp`
sampled at 10 Hz, reports at 2 Hz. Board config written on Arm:
`sortBy: "rank"`, `plot: "dual"`, `sparkKey: "pv"`,
`sparkKey2: "sp"`, `fields: ["status", "level", "sp", "softIae"]` (Amendment A6:
the board detail error field is `softIae`, superseding `iae`)
with `labels`/`units`/`precisions` maps. The board sorts by
`rank` but the card's big number displays `score`, and the detail
line carries status (bare, first), score, level, SP, and error
area with short labels so nothing is clamped off. Dual-plot
colours match the student screen: PV dark, SP red, with a legend
above the wall. Report `data` fields:

| Field | Meaning |
|---|---|
| `rank` | Board sort encoding: running/finished `1000 + score`; overflowed = survival seconds + `score/100000` tiebreak (Amendment A1). |
| `score` | `max(0, 1000 − 1.7 * soft IAE)` (A39). |
| `status` | `STANDBY` \| `COUNTDOWN` \| `RUNNING` \| `FINISHED` \| `OVERFLOW` \| `ENDED` — uppercase (first detail field, so OVERFLOW is never clamped off the card). Only `RUNNING`/`FINISHED`/`OVERFLOW` count as snapshot participants. |
| `level`, `sp`, `valve` | Level %, setpoint %, **actual** valve % (stem position; lags the command, tau 2.0 s, Heats 2–3; equals command in Heat 1), 0–100 rules/snapshot-bounded (A39). |
| `valveCmd` | **Commanded** valve % (slider demand; actual `valve` chases it in Heats 2–3, equals it in Heat 1; 0 after overflow), 0–100 rules/snapshot-bounded (A39 seam fix). |
| `uAct` | Legacy actual-valve field from earlier v2 builds; no longer emitted (`valve` carries actual, core state keeps `uAct` internally). Retained 0–100 rules/snapshot bound so older reports/latches still validate and clamp. |
| `iae` | Integrated absolute error, %·s. |
| `softIae` | Scored error area beyond the ±2% deadband, %·s (`score = max(0, 1000 − 1.7 * softIae)`, A39). |
| `recoveryPeak` | Highest peak (%) that was followed by a return to the ±2% band; **−1 if none** (sentinel, rules bound −1–100). Best Recovery uses this core metric **only** (no `peakLevel` fallback), threshold `>= peak SP + 5` = 62/88/98 (Amendment A46; crossed upward from the peak step at 30 s, return to the then-current band). |
| `finalError` | Signed final error PV − SP (level − final setpoint, %) at heat end, −100–100 (rules-bounded). Settle-based awards require `\|finalError\| <= 2`; rows without it (legacy) are eligible only when the recorded level is within ±2% of the final SP. |
| `roundId` | Round this report belongs to (top-level or in `data`); reports with an absent or mismatched `roundId` — `RUNNING` included (round 11) — are neither latched, counted as in-round presence, nor snapshotted. |
| `survived` | Seconds survived (heat duration for finishers). |
| `settleTime` | Seconds from final step to entering ±2% and staying 5 s; **−1 if never settled** (~0 is a real, award-qualifying settle). |
| `overshoot` | Worst per-step DIRECTIONAL overshoot (excess past SP in the step's direction; draining below SP after the closing down-step counts, sitting above it does not), % (Amendments A3/A46), counted only within 20 s after each step instant while that SP is in force (A5). |
| `valveTravel` | Total valve movement, %. |
| `peakLevel` | Highest level reached, %. |
| `heat` | Heat number. |
| `joinedElapsed` | Heat-clock seconds at the student's first entry this round. Late entry charges retroactive error as if level had stayed at the heat-start level under the SP schedule; first entry > 10 s after start is award-ineligible (Amendment A1) unless the console witnessed early presence, recorded as `presentEarly: 1` on the snapshot row (armed standby / countdown / inside-10 s reporting; console-derived only, round 26, ratified by Amendment A22) — eligibility is preserved while the charge stands. The console first-seen latch floors this value only when first seen after 10 s with no early presence (round 13). |
| `recoveryAfterWindow` | Console-latched 1 only for a qualifying excursion (round 14): upward crossing of peak SP + 5 after the peak step and its overshoot window (peak-step + 20 s), followed by a return to the ±2% band around the closing target (A46); forfeits Fastest Settle / Least Overshoot. Absent otherwise. Any qualifying `recoveryPeak` also forfeits those awards whenever it occurred (A8, round 13). |

Ranking: finishers above overflowed students; finishers by score;
overflowed by survival time (earlier overflow ranks lower),
tie-break score (soft IAE) in the encoding, then raw IAE in
snapshot ordering. An overflowed score is frozen at the overflow
instant and is labelled as such wherever the console displays it
(board, detail, awards, results table; round 16). An overflowed activity keeps reporting its
frozen final state so its card stays bright and ranked instead of
dimming as no-signal. Awards (Amendment A1 qualifications): Heat
Winner (highest `rank` among `FINISHED`/`OVERFLOW`, tie-break
raw `iae`, value = score); Fastest Settle, Least Overshoot, and
Smoothest Valve require a **finisher who settled**
(`settleTime >= 0`; ~0 counts) **and finished in band**
(`|finalError| <= 2`, legacy level-in-band); Smoothest Valve
additionally requires **score >= 500 and
`finalStep + settleTime <= duration - 5`** (A46 re-based A8 quality floor,
settle origin on the heat clock) and, when the final `valve`
is reported, within 5 valve points of the holding position
for the recorded level (round-14 final-rate proxy), and **any** qualifying
recovery excursion (`recoveryPeak >= peak SP + 5`, or the
console-latched `recoveryAfterWindow`) **forfeits Fastest
Settle and Least Overshoot** (A8); Best Recovery
requires a finisher whose core `recoveryPeak >= peak SP + 5`
(peak followed by a return to the ±2% band), whose
final level is in the ±2% band (Amendments A4/A5), **and**
whose score is **>= 300** (round 14).
Award coherence (round 29): a `FINISHED` row with
`peakLevel`/`recoveryPeak >= 100` is face-incoherent (100% is
overflow) and wins no finisher award; settle-based awards
require `finalStepT + settleTime <= duration` when known and
(round 42) `finalStepT + settleTime >= joinedElapsed - 1` —
settling before entering forfeits settle-based awards only —
and an `OVERFLOW` row with `survived < joinedElapsed - 1`
cannot win Heat Winner on that survival.
The same coherence gates Workshop Standings points (round
31), and a snapshot row missing `softIae` or `joinedElapsed`
demotes to `INCOMPLETE` rank 0 rather than recording a
claimed score at top rank (round 31).
`INCOMPLETE` rows earn no award and no standings points. While
armed/live (and after a finished/partial End) the board filters
cards to the current
activity/heat/round and shows per-status counts; after
Abort/Void/Disarm it shows an explicit empty state instead of
the discarded heat's ranking (round 24). Its error
detail field displays `softIae` labelled "Error area". Console
Start is blocked until the Firebase server-time offset is known,
so `startAt` is never minted on an uncorrected laptop clock. Report `data` is bounded by the database rules:
at most 24 fields, named fields range-checked (`score` 0–1000,
`level`/`sp`/`valve`/`valveCmd`/`peakLevel` 0–100, `rank` 0–2000, `iae`
0–10000, `settleTime` −1–10000, `status` an enumerated string,
etc.).

Change record: 2026-12-28 — denser schedules (Amendment A46):
R1 30->45->57@30->49@54, R2 45->74->83@30->75@50, R3
62->88->93@30->85@50 (first step jittered 3-15 s, durations
75/65/65 s); directional overshoot; recovery peak SP + 5 =
62/88/98 from the peak step; Smoothest settle gate duration-5.
Earlier: 2026-12-27 v2 difficulty (A39): alpha 10.0 / beta 5.86,
score charge 1.7, valve lag tau 2.0 s Heats 2–3; award floors
300/500 unchanged. Round-45 issue
12: terminal latches refuse reports missing joinedElapsed/
softIae (and level for FINISHED); stored missing-field latch
entries are dropped on sanitize. Seam fix (same date):
`metrics()` emits `valve` = actual stem % and `valveCmd` =
commanded % (core state `uAct` is internal, no longer on the
wire); `valveCmd` added 0–100 to snapshot bounds (hence latch
whitelist/clamp) and database-rules validate; legacy `uAct`
bound retained.

Change record: 2026-12-27 — audit round 47 corrections
(version stays 2): metric-latch reachable-level bound uses
v2 alpha 10 %/s (was v1 alpha 5, refusing honest fast-rise
peaks); test-mode seeding refreshes the toolbar gate;
teacher action line: local refusals are `notSent` (verbatim,
no "may or may not have landed"), success notices are not
error-styled, and the line scrolls/focuses into view;
End/Retry discharging an already-landed record says the
record was kept; reporter sign-in retries indefinitely
(backoff 2 s to 15 s cap) instead of giving up at 60 s.

Change record: 2026-12-27 — audit round 48 corrections
(version stays 2): projector mode is JS-guarded (not only
CSS-hidden) for joining changes, toolbar Export, and Reset
room; a shrink-declined snapshot retry recording a full
result re-judges kept RUNNING rows against a fresh snapshot
— promoted FINISHED rows are adopted, stale RUNNING rows
demote to INCOMPLETE rank 0 before awards are computed.

## 14. Contract version 3 — PI tuning experiment competition (Unit 200)

Additive extension. Version 1/2 behaviour is unchanged: heat states
(`armed`/`countdown`/`running`), joining, roster lock, board config
and heat results snapshots behave exactly as §13 describes. The
`pi-tuning` activity never enters heat states.

### 14.1 Phases and legal transitions

`config.roundState` gains four values, valid only with
`config.activeActivity = "pi-tuning"` and `config.heat = 0`:

| From | Legal next | Meaning |
|---|---|---|
| `locked`, `ended` | `experiment` | Teacher opens the experiment window (new `roundId`/`armId`, board config written, competitor keys cleared). Blocked while a heat is live or a snapshot is pending. |
| `experiment` | `submit`, `locked` | Teacher ends the window (~10 min, teacher-judged; no auto-end, never a partial heat) or aborts. |
| `submit` | `reveal`, `experiment`, `locked` | Teacher closes submissions: results snapshot is written **before** the `reveal` flip; a failed snapshot leaves the phase at `submit` for retry (pending-snapshot banner). `experiment` reopens the window (teacher-mistake recovery, only before any snapshot). Abort discards. |
| `reveal` | `rematch`, `ended`, `locked` | Arm the rematch, finish, or clear. |
| `rematch` | `ended`, `locked` | Finish or clear. |

Every other transition is illegal and the console writes nothing.
Each transition re-reads config immediately before writing and aborts
on a state/round mismatch (the §13 multi-window guard). Reveal
before submissions close and rematch before reveal are therefore
impossible from the console; the database rules additionally bound
the values below, but phase *ordering* is console-enforced (teacher
is the only config writer).

### 14.2 Student report fields (field dictionary)

All fields are `data` scalars, reported with `activity: "pi-tuning"`,
the current `roundId`, and `heat: 0`. Rules bounds reject the whole
report outside these ranges — producers must clamp/validate first.

| Field | Type | Units | Range | Meaning |
|---|---|---|---|---|
| `kc` | number | %OP per %error | 0–30 | Current/submitted proportional gain. |
| `tauI` | number | s | 3–180 | Reset time (seconds per repeat). |
| `bestScore` | number | points | 0–2000 | Client-computed combined score (display only; never ranked on). |
| `scoreStep` | number | points | 0–1000 | Client score, setpoint-step test (display only). |
| `scoreDist` | number | points | 0–1000 | Client score, disturbance test (display only). |
| `submitted` | boolean | — | true/false | True once the student submits; resubmission (new kc/tauI, still true) is allowed until the teacher closes submissions. |
| `status` | string | — | `EXPERIMENT` \| `SUBMITTED` | Phase-appropriate status (first board detail field). |
| `pv`, `sp` | number | % | 0–100 | Optional live series values for the board trend. |

No sentinel values: absent means not yet reported. A submission is
the latest report with `submitted: true` naming the current round.

### 14.3 Evaluation and reveal integrity

One submitted `(kc, tauI)` is evaluated on **both** tests and ranked
by the combined score, so a tuning cannot overfit one scenario:

- Test 1 (step): SP 50% → 86% at t=10 s, down to 74% at t=52 s, 90 s (A46).
- Test 2 (disturbance): SP 60%, drain ×0.62 at t=14 s, ×1.0 at t=48 s, ×1.25 at t=68 s, 90 s (A46). Autotune benchmark 643 + 1000 = 1643; rematch same two-move shape, autotune 768.

Plant `dh/dt = 5.0*(u/100) − 2.93*drain*sqrt(max(h,0)/100)`;
controller `OP = bias + Kc*(e + (1/tauI)*∫e dt)`, `e = SP − PV`,
`bias = 58.6*sqrt(sp0/100)`, anti-windup by conditional integration
at OP 0/100 and under rate saturation. Valve: pure S distributed
lag (3 first-order lags, tau 0.55 s each; on screen "actuator lag")
+ 10 %/s slew, no true deadtime. Per-test score `max(0, 1000 − ∫max(0,|e|−2)dt)` from the
event instant; overflow (h ≥ 100) scores 0 for that test.
Implementation: `pi-tuning-core.js` (deterministic, dt=0.1).

The console **re-simulates** every submission from `(kc, tauI)` and
ranks/reveals/snapshots only re-simulated scores. Client-reported
`bestScore`/`scoreStep`/`scoreDist` are never trusted for ranking.
Out-of-range or unsubmitted rows are excluded with reasons shown.
Name/code in the snapshot come from the roster, never the report.

### 14.4 Results snapshot semantics

Closing submissions writes `results/<roundId>` in the existing §13
shape with `activity: "pi-tuning"`, `heat: 0`, `endedAt`, per-student
`{name, code, kc, tauI, submitted, status:"SUBMITTED", rank, score, place, scoreStep, scoreDist, bestScore}` (`rank`/`score` = combined, sort/label mirrors of the heat shape)
(re-simulated values), `excludedCount`/`excluded` when applicable,
and `awards.winner` = best combined re-simulated score (omitted when
there are no valid submissions; closing with zero submissions
requires teacher confirm and records an empty snapshot). It is
**never** `partial`: the teacher-ended experiment window is the
designed duration, not an early-ended heat. The §13 never-overwrite
rule applies unchanged.

### 14.5 Rematch competitor broadcast

Arming the rematch writes flat config keys `competitorKc` (number,
0–30) and `competitorTauI` (number, 3–180), rules-bounded, teacher-
written, auth-readable like all config. Student laptops simulate the
competitor trajectory locally from these two numbers (deterministic
plant) beside their own PV; no trajectory is streamed. Keys are
cleared on open/abort. Autotune benchmark tuning: Kc 8, tauI 8 s (S plant).

## 15. Unit 210 blending (`blending`, wired locked 2026-12-28)

Rounds: 1 MANUAL, 2 AUTO paired PI, 3 AUTO ratio-decoupled;
110 s each, identical targets/instants Rounds 2–3. Config additions:
`jitter210` string map `{j0..j3}` (±4 s step offsets; drawn at
Round 1/2 Start, Round 3 reuses the config value), `practiceRun`
boolean (teacher re-run choice at Arm; default practice when a
scored record exists). Student status adds `FAILED` with
`cause: overflow|trip-high|trip-low`; score =
max(0,500−0.50·softIaeL)+max(0,500−0.60·softIaeT)−0.05·travel
(stem travel, both valves), recomputed at snapshot from
softIaeL/softIaeT/travel. Rank scalar is sort-only
(finisher 1000+score, failure survived seconds), never displayed.
Sentinels: settleTime 9999 / overshoot 99 = not qualified, excluded
from awards. Series keys `pv,sp,temp,tempSp`; snapshot trace row
`[t, level, levelSp, temp, tempSp]`. Practice re-run snapshots carry
record-level `practice:true`, awards `{}`, and are excluded from
latest/standings/hub counting results; scored re-run supersedes,
never best-of-N. Rules additions required before unlock: `FAILED`
status enum + record `practice` boolean (exact-payload checker
`verify/unit210_rules_check.py`). Core: `unit210-core.js`; page
generated by `verify/build_unit210_classroom.py` from the practice
shell + `moeterm-unit210/build/unit210-classroom-ui.js.part`.
