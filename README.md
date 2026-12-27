# MoeTerm

Browser-based chemical-engineering workshop for Grade 12 students
(Moeller High School): ~30 student laptops run a DCS/process-control
simulator, the instructor drives a projector leaderboard with live
sparklines. Hosted on Cloudflare Pages at
[moeterm.stemunleashed.org](https://moeterm.stemunleashed.org);
classroom traffic is outbound HTTPS 443 only.

**Start here:** [`HANDOFF.md`](HANDOFF.md) — complete current state,
deployment sequence, and paste-ready prompt for continuing the work.

## Pages

| Path | Who | What |
| --- | --- | --- |
| `/` (`index.html`) | Students | Register a unique workshop name |
| `/roster.html` | Instructor | MoeTerm Roster console: open/lock joining, admit-one, roll call, live board |
| `/demo.html` | Students | Practice activity reporting under the registered name |
| `/readiness.html` | Anyone | Original readiness check |
| `/api/*` | — | Cloudflare Pages Function + D1 telemetry API |

## How a session runs

1. Instructor opens joining on the Roster page.
2. Students choose a name at the site root; duplicates are rejected.
3. Instructor reads the roll call aloud, deletes any name with no
   hand raised, and locks the roster. From then on, only verified
   roster identities can report.
4. Latecomers are admitted one at a time (**Admit one**); the
   instructor can rename or delete any identity live.

## Backends

- **Firebase** (current): anonymous student auth + teacher
  email/password, Realtime Database latest-state + 30 s history
  ring, rules-enforced roster identity. Package, rules, setup, and
  automated test in [`firebase/`](firebase/).
- **Home server** (fallback): zero-dependency Node aggregator with
  WebSocket/HTTPS polling in [`home-server/`](home-server/).
- **Cloudflare D1 API**: earlier rooms/heartbeat telemetry under
  `functions/api/` + `migrations/`, still deployed.

Styling follows the University of Cincinnati red/black palette
without the UC logo; layouts are responsive for phone, tablet,
Chromebook, and wide monitors.
