# MoeTerm — flexible classroom activity platform

Build practically any interactive activity for ~30 students: the activity
runs in the browser on each laptop, reports arbitrary JSON to the home
server once a second, and the teacher laptop renders the whole class live
on the projector. **New activities need no server change.**

## Architecture

```
Student laptops ──HTTPS 443──> moeterm.stemunleashed.org      (Cloudflare Pages: activities, static)
Student laptops ──HTTPS 443──> moeterm-api.stemunleashed.org  (Cloudflare edge)
                                      │ named tunnel (outbound from home, port 7844)
Teacher laptop  ──HTTPS 443──>        ▼
   (projector)                 Home desktop: node local/server.mjs on 127.0.0.1:8788
```

Classroom traffic is only outbound HTTPS to `*.stemunleashed.org` (one
allowlist entry for Moeller IT). No inbound ports at home, home IP hidden,
no WebSockets, no request caps. If the desktop dies, activities still run
solo on student laptops; only the shared board is gone (accepted).

## The contract (all an activity author needs)

Each student gets a persistent hidden UUID plus a short human code
(`K7P-3QX`, unambiguous alphabet, server-guaranteed unique in the room)
to display big on their screen. Every second the reporter POSTs:

```json
{ "id": "<uuid>", "code": "K7P3QX", "seq": 42, "activity": "cstr-runaway", "schema": 1,
  "data":   { "margin": 17, "temp": 193.4, "trip": 220, "coolant": 55, "status": "running" },
  "series": { "temp": 193.4 } }
```

- `data` — any JSON object (≤8 KB). Stored verbatim, rendered generically.
- `series` — numeric points per key, stored as `[t, v]` pairs (3600 pts/key),
  downsampled to ≤240 for the projector. Values may be arrays to batch.
- Client code: `public/reporter.js` (identity, 1 s cadence with random
  phase so 30 laptops don't burst together, retry with backoff).

The teacher optionally sets a room config so the projector knows what
matters for this activity — no redeploy:

```bash
curl -X POST https://moeterm-api.stemunleashed.org/api/rooms/moeterm/config \
  -H "X-Teacher-Key: $TEACHER_KEY" -H "Content-Type: application/json" \
  -d '{"title":"CSTR Runaway","sortBy":"margin","sparkKey":"temp",
       "sparkRefKey":"trip","fields":["temp","coolant","status"]}'
```

Without a config the projector auto-renders: sort by `data.score`, first
series key as sparkline, scalar fields as the card meta line.

API: `POST /api/rooms/:room/report` · `GET /api/rooms/:room/leaderboard`
(1 s projector poll) · `POST .../config` and `POST .../reset` and
`GET .../export` (teacher key) · `GET /api/health` (uptime, rooms, students).

Guardrails built in: payload/data/series caps, per-student rate limit
(1 report / 400 ms), room cap 200, name/code sanitisation, idempotent
retries by `seq`, stale marking after 5 s, state snapshot to
`local/state.json` (restart mid-round recovers the board).

## Home setup for reliability

The server is one zero-dependency Node file; reliability comes from how
it's hosted:

1. **Wired ethernet**, not Wi-Fi, for the desktop if at all possible.
2. **Supervised, auto-restart, start on boot** — `deploy/moeterm.service`
   (Linux/systemd) or `deploy/start-moeterm.bat` under Task Scheduler /
   NSSM (Windows). Same for `cloudflared` (install it as a service).
3. **No sleep, no surprise reboots**: disable sleep/hibernate; pause OS
   updates or set active hours covering the workshop; BIOS/UEFI
   "restore on AC power loss" on.
4. **Small UPS** if available — covers blips, the most common home outage.
5. **Secrets/origins via environment**: `TEACHER_KEY` set (enables
   config/reset/export), `ALLOWED_ORIGINS=https://moeterm.stemunleashed.org,...`
   so only your Pages site can call the API from a browser.
6. **Tunnel ingress only to the API**: public hostname
   `moeterm-api.stemunleashed.org` → `http://localhost:8788`. Server binds
   127.0.0.1; nothing else on the desktop is exposed.
7. **Tailscale** on desktop + teacher laptop: check/restart the server
   from the classroom without the public path.
8. **Health check before class**: `GET /api/health` from the teacher
   laptop and from a phone on cellular; then one demo student end-to-end.
9. **Same code on the teacher laptop** as a manual spare (LAN mode below).
10. **Room code per session** (e.g. `moeterm-am`), reset between groups,
    export JSON after if you want the data.

## Transport: WebSocket when it passes, polling when it doesn't

Both transports carry the identical report schema; clients choose per
connection, not per deployment (`transport: "auto" | "ws" | "poll"`):

- **WebSocket** (`wss://moeterm-api.…/api/rooms/:room/ws`): one persistent
  connection per laptop, tiny frames, server pushes the leaderboard to the
  projector within ~100 ms of any report. This removes the polling delay —
  freshness becomes one network round trip instead of up to a poll interval.
  Cloudflare Tunnel proxies the upgrade unchanged, still port 443 in the
  classroom. Risk: some K-12 filters kill persistent connections.
- **HTTPS polling** (POST/GET): the fallback. If the WebSocket fails or
  drops, the reporter posts over HTTPS and retries the socket every 10 s;
  the projector does the same. A filter that blocks WebSockets therefore
  degrades freshness, never function.
- **WebRTC DataChannel**: theoretically lowest latency (UDP, optional
  unreliable/unordered delivery), wrong tool here. It needs ICE/STUN/TURN
  to cross NATs, school firewalls commonly block the UDP it wants, it
  cannot ride the Cloudflare Tunnel, and a TURN relay on 443 ends up
  TCP-like anyway — all complexity for milliseconds nobody can see on a
  leaderboard. Revisit only for a future activity needing true peer-to-peer
  or sub-50 ms interaction.
- **SSE / WebTransport / MQTT-over-WSS**: SSE is projector-only push with
  the same filter risk as WebSocket and no student uplink; WebTransport
  needs UDP/443 end-to-end (not through the tunnel); MQTT adds a broker
  for pub/sub semantics the room model already provides.

## Timing: jitter, cut-offs, and cadence

Reports never land at exact intervals — browser timers, Wi-Fi and the tunnel
all add jitter, and a laptop can drop off entirely for a while. So time is
carried in the data, not inferred from arrival:

- Every report carries `t` (activity time in seconds, from the simulation
  clock), `clientTs` (laptop wall clock) and `seq`; the server stamps its
  own receive time (`serverTs`). Three clocks, three jobs: `t` for the
  timeline and scoring, `serverTs` for freshness/staleness, `seq` for
  detecting gaps.
- Series points are `[t, v]` pairs. The projector scales sparkline x by
  `t`, not point index, and breaks the line across >3 s gaps — irregular
  sampling shows honestly instead of distorting.
- Points generated while offline are buffered on the laptop and backfilled
  on reconnect, so a cut-off costs live-ness, not history. Only the latest
  `data` snapshot is sent after a gap.
- The 30-second sparkline window lives on the **teacher laptop**: the
  projector merges each read into a local rolling history persisted in
  `localStorage` (throttled saves, dedupe by `t`, discarded if >10 min old
  or activity time resets), so the server only needs latest state plus a
  few seconds of buffer, and a projector tab refresh recovers the full
  window from local storage plus the server's recent buffer.
- Cadence is a free parameter (`intervalMs` on the reporter, `?poll=` on
  the projector). Measured locally: 30 students at 10 Hz + projector at
  10 Hz = 300 POST/s, p50 ≈ 2 ms — the home server does not care. The cost
  is bandwidth and Wi-Fi airtime: the leaderboard payload grows to ~40 KB,
  so 10 Hz projector polling is ~3.4 Mbps of home upload. Sweet spot:
  sample at 10 Hz locally, report at 2–4 Hz with batched timestamped
  points, projector polls at 2 Hz. Reserve true 10 Hz reporting for short
  competitive rounds on a tested network.

## Files

- `public/config.js` — the two hostnames.
- `public/reporter.js` — student reporter (identity/code, 1 Hz generic reports).
- `public/projector.html` — generic live board (`?demo=1` previews with no server).
- `public/demo.html` — manual-vs-PID example activity using the contract.
- `local/server.mjs`, `local/room-core.js`, `local/ws.mjs` — the home server (HTTP + WebSocket).
- `deploy/` — systemd unit + Windows starter.
- `test/simulate.mjs` — generic-schema integration test.
- `test/load.mjs` — 30×1 Hz load test (`node test/load.mjs 30` for 30 s).

## LAN mode: server on the teacher laptop, no home desktop

WebSocket is client–server, not peer-to-peer: someone must run the server,
but it can be the classroom laptop instead of the home desktop. Conditions,
all testable at Moeller in advance:

- **No Wi-Fi client isolation**: many school networks block laptop-to-laptop
  traffic entirely. Test: from a student laptop, open
  `http://<teacher-laptop-ip>:8788/api/health`.
- **Serve the activity from the laptop too**: a page loaded over HTTPS from
  Pages cannot call `http://`/`ws://` LAN addresses (mixed content), and
  `wss://` to a LAN IP has no valid certificate. So LAN mode means students
  open `http://<teacher-laptop-ip>:8788/demo.html?api=http://<teacher-laptop-ip>:8788`
  (QR code on the projector), accepting plain HTTP on the classroom LAN.
- Run with `HOST=0.0.0.0 node local/server.mjs` and allow Node through the
  laptop firewall; the laptop's LAN IP may change between visits.

That makes LAN mode a good spare/rehearsal, but a weaker primary than the
home server: it depends on school Wi-Fi policy you don't control, whereas
the tunnel path only needs outbound 443 to an allowlisted hostname.
(Peer-to-peer with no server at all is the WebRTC design — rejected above;
even it needs a signaling server to set up.)

## Rehearsal (no tunnel needed)

```bash
node local/server.mjs
# activity:  http://127.0.0.1:8788/demo.html?api=http://127.0.0.1:8788
# projector: http://127.0.0.1:8788/projector.html?api=http://127.0.0.1:8788
node test/simulate.mjs && node test/load.mjs 12
```
