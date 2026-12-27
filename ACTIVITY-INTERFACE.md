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
  re-registers, an open activity page resumes on its own.

`claimName(db, room, uid, rawName)` in `firebase-reporter.js` performs
the claim and throws an `Error` with `.code` one of `name-taken`,
`joining-closed`, `invalid-name`, `registration-failed`. Those are
the codes the claim raises itself; a failure in its preliminary
database reads propagates the underlying Firebase error instead.
Activities normally never call it — the join page does.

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
`· no signal`. The board re-evaluates liveness every 2 s.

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
