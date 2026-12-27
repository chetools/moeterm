// MoeTerm score server — zero dependencies, runs on the home desktop
// behind a named Cloudflare Tunnel:
//   moeterm-api.stemunleashed.org -> http://localhost:8788
// The game itself is static on Cloudflare Pages (moeterm.stemunleashed.org);
// this server only aggregates scores for the projector. If it is down, the
// game still runs — only the multiplayer leaderboard is unavailable.
//
//   node local/server.mjs                 # PORT=8788 by default
//   TEACHER_KEY=... node local/server.mjs # enables round reset
//
// Bind stays on 127.0.0.1: the tunnel is the only way in.
// State snapshots to local/state.json (<=1 write / 5 s) so a server
// restart mid-round recovers the leaderboard. MOETERM_STATE_FILE="" disables.

import { createServer } from "node:http";
import { readFile, writeFile, rename } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { RoomState, validRoom, corsHeaders } from "./room-core.js";
import { handleUpgrade } from "./ws.mjs";

const PORT = +(process.env.PORT || 8788);
const HOST = process.env.HOST || "127.0.0.1"; // LAN mode: HOST=0.0.0.0 (see README)
const MIN_INTERVAL_MS = +(process.env.MOETERM_MIN_INTERVAL_MS ?? 50); // allows 10 Hz reporting
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "*").split(",").map(s => s.trim());
const startedAt = Date.now();
const STATE_FILE = process.env.MOETERM_STATE_FILE ??
  fileURLToPath(new URL("./state.json", import.meta.url));
const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

const rooms = new Map();
if (STATE_FILE && existsSync(STATE_FILE)) {
  try {
    for (const [name, snapshot] of Object.entries(JSON.parse(readFileSync(STATE_FILE, "utf8")))) {
      if (validRoom(name)) rooms.set(name, new RoomState(snapshot));
    }
    console.log(`Recovered ${rooms.size} room(s) from ${STATE_FILE}`);
  } catch (e) {
    console.warn(`Ignoring unreadable state file: ${e.message}`);
  }
}
const room = (name) => {
  if (!rooms.has(name)) rooms.set(name, new RoomState());
  return rooms.get(name);
};

let lastSave = 0, saveTimer = null;
function saveSoon(force = false) {
  if (!STATE_FILE) return;
  const write = async () => {
    lastSave = Date.now();
    const data = JSON.stringify(Object.fromEntries(
      [...rooms].map(([name, s]) => [name, s.serialize()])));
    await writeFile(`${STATE_FILE}.tmp`, data);
    await rename(`${STATE_FILE}.tmp`, STATE_FILE);
  };
  if (force || Date.now() - lastSave >= 5000) { clearTimeout(saveTimer); write().catch(() => {}); }
  else if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; write().catch(() => {}); }, 5000);
}

// Projector WebSocket subscribers per room; pushes are throttled to 10 Hz.
const subscribers = new Map();
const broadcastTimers = new Map();
function broadcast(roomName) {
  if (broadcastTimers.has(roomName)) return;
  broadcastTimers.set(roomName, setTimeout(() => {
    broadcastTimers.delete(roomName);
    const subs = subscribers.get(roomName);
    if (!subs?.size) return;
    const payload = JSON.stringify({ type: "leaderboard", ...room(roomName).leaderboard(Date.now()) });
    for (const conn of subs) conn.send(payload);
  }, 100));
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

function send(req, res, status, data, type = "application/json") {
  const headers = { "Content-Type": type, ...corsHeaders() };
  const origin = req.headers.origin;
  if (!ALLOWED_ORIGINS.includes("*")) {
    headers["Access-Control-Allow-Origin"] =
      origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  }
  res.writeHead(status, headers);
  res.end(type === "application/json" ? JSON.stringify(data) : data);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);

  if (req.method === "OPTIONS") return send(req, res, 204, "");
  if (url.pathname === "/api/health") {
    const students = [...rooms.values()].reduce((n, r) => n + r.students.size, 0);
    return send(req, res, 200, { ok: true, service: "moeterm-home", time: Date.now(),
      uptimeS: Math.round((Date.now() - startedAt) / 1000), rooms: rooms.size, students });
  }

  if (parts[0] === "api" && parts[1] === "rooms" && validRoom(parts[2])) {
    const state = room(parts[2]);
    const now = Date.now();
    if (req.method === "GET" && parts[3] === "leaderboard") {
      return send(req, res, 200, { ok: true, ...state.leaderboard(now) });
    }
    if (req.method === "GET" && parts[3] === "export") {
      if (!process.env.TEACHER_KEY || req.headers["x-teacher-key"] !== process.env.TEACHER_KEY) {
        return send(req, res, 403, { ok: false, error: "forbidden" });
      }
      return send(req, res, 200, { ok: true, room: parts[2], exportedAt: now, ...state.serialize() });
    }
    if (req.method === "POST" && (parts[3] === "report" || parts[3] === "reset" || parts[3] === "config")) {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 65_536) return send(req, res, 413, { ok: false, error: "too large" });
      }
      if (parts[3] === "config") {
        if (!process.env.TEACHER_KEY || req.headers["x-teacher-key"] !== process.env.TEACHER_KEY) {
          return send(req, res, 403, { ok: false, error: "forbidden" });
        }
        let cfg;
        try { cfg = JSON.parse(raw); } catch { return send(req, res, 400, { ok: false, error: "bad json" }); }
        if (!state.setConfig(cfg)) return send(req, res, 400, { ok: false, error: "bad config" });
        saveSoon(true);
        return send(req, res, 200, { ok: true, config: state.config });
      }
      if (parts[3] === "reset") {
        if (!process.env.TEACHER_KEY || req.headers["x-teacher-key"] !== process.env.TEACHER_KEY) {
          return send(req, res, 403, { ok: false, error: "forbidden" });
        }
        state.reset();
        saveSoon(true);
        return send(req, res, 200, { ok: true });
      }
      let body;
      try { body = JSON.parse(raw); } catch { return send(req, res, 400, { ok: false, error: "bad json" }); }
      const result = state.report(body, now, { minIntervalMs: MIN_INTERVAL_MS });
      if (result.ok && !result.duplicate) { saveSoon(); broadcast(parts[2]); }
      return send(req, res, result.ok ? 200 : result.status, { ...result, serverTime: now });
    }
    return send(req, res, 404, { ok: false, error: "not found" });
  }

  // Static files, for laptop rehearsal only — in production Pages serves these.
  const name = normalize(url.pathname === "/" ? "projector.html" : url.pathname.slice(1));
  if (name.startsWith("..")) return send(req, res, 403, { ok: false });
  try {
    const data = await readFile(join(PUBLIC, name));
    send(req, res, 200, data, MIME[extname(name)] || "application/octet-stream");
  } catch {
    send(req, res, 404, { ok: false, error: "not found" });
  }
});
server.on("upgrade", (req, socket) => {
  const url = new URL(req.url, "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);
  const origin = req.headers.origin;
  if (parts[0] !== "api" || parts[1] !== "rooms" || !validRoom(parts[2]) || parts[3] !== "ws" ||
      (!ALLOWED_ORIGINS.includes("*") && origin && !ALLOWED_ORIGINS.includes(origin))) {
    socket.destroy();
    return;
  }
  const roomName = parts[2];
  const role = url.searchParams.get("role") === "projector" ? "projector" : "student";
  handleUpgrade(req, socket, (conn) => {
    if (role === "projector") {
      if (!subscribers.has(roomName)) subscribers.set(roomName, new Set());
      subscribers.get(roomName).add(conn);
      conn.send(JSON.stringify({ type: "leaderboard", ...room(roomName).leaderboard(Date.now()) }));
      conn.onClose = () => subscribers.get(roomName)?.delete(conn);
    } else {
      conn.onMessage = (text) => {
        if (text.length > 65_536) return conn.send(JSON.stringify({ ok: false, error: "too large" }));
        let body;
        try { body = JSON.parse(text); } catch {
          return conn.send(JSON.stringify({ ok: false, error: "bad json" }));
        }
        const now = Date.now();
        const result = room(roomName).report(body, now, { minIntervalMs: MIN_INTERVAL_MS });
        if (result.ok && !result.duplicate) { saveSoon(); broadcast(roomName); }
        conn.send(JSON.stringify({ type: "ack", ...result, serverTime: now }));
      };
    }
  });
});
server.headersTimeout = 10_000;
server.requestTimeout = 15_000;

server.listen(PORT, HOST, () =>
  console.log(`MoeTerm score server on http://${HOST}:${PORT}  (health: /api/health)`));
