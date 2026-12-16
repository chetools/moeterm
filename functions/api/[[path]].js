// Cloudflare Pages Function: MoeTerm Classroom Telemetry API (/api/*)
// Zero-PII anonymous room codes + 3-second active-shift heartbeats backed by D1 (MOETERM_DB).

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function cleanRoomCode(raw) {
  const s = String(raw || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 12);
  return s.length >= 2 ? s : "";
}

function cleanCallsign(raw) {
  const s = String(raw || "").toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 16);
  return s.length >= 2 ? s : "";
}

function randomRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const method = request.method.toUpperCase();
  const segments = Array.isArray(params.path) ? params.path : (params.path ? [params.path] : []);
  const route = segments.join("/");
  const db = env && env.MOETERM_DB;
  const now = new Date().toISOString();

  // 1. /api/ping (GET or POST) — used by readiness stub to verify HTTPS JSON + D1
  if (route === "ping" && (method === "GET" || method === "POST")) {
    let d1Ok = false;
    if (db) {
      try {
        const row = await db.prepare("SELECT 1 AS ok").first();
        d1Ok = Boolean(row && row.ok === 1);
      } catch {
        d1Ok = false;
      }
    }
    const body = method === "POST" ? await readJson(request) : null;
    return json({ ok: true, service: "moeterm-api", d1: d1Ok, ts: now, echo: body && body.check ? body.check : null });
  }

  if (!db) {
    return json({ ok: false, error: "MOETERM_DB binding not configured yet" }, 503);
  }

  // 2. POST /api/rooms — create a room (custom or random 4-char code)
  if (route === "rooms" && method === "POST") {
    const body = await readJson(request);
    const code = cleanRoomCode(body.code) || randomRoomCode();
    const unit = body.unit === "unit100" ? "unit100" : "unit200";
    const roundMode = ["MAN", "AUTO", "MIXED"].includes(body.round_mode) ? body.round_mode : "MAN";
    await db.prepare(
      `INSERT INTO rooms (code, unit, round_mode, disturbance_seq, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON CONFLICT(code) DO UPDATE SET unit = excluded.unit, round_mode = excluded.round_mode, updated_at = excluded.updated_at`
    ).bind(code, unit, roundMode, now, now).run();
    return json({ ok: true, code, unit, round_mode: roundMode, ts: now }, 201);
  }

  // 3. /api/rooms/:code[/heartbeat|/control]
  if (segments[0] === "rooms" && segments.length >= 2) {
    const code = cleanRoomCode(segments[1]);
    if (!code) return json({ ok: false, error: "Invalid room code" }, 400);

    if (segments.length === 2 && method === "GET") {
      const room = await db.prepare("SELECT * FROM rooms WHERE code = ?").bind(code).first();
      if (!room) return json({ ok: false, error: "Room not found" }, 404);
      const cutoff = new Date(Date.now() - 120_000).toISOString();
      const ops = await db.prepare(
        `SELECT callsign, mode, pv, sp, op_pct, margin, iae, tripped, updated_at
         FROM operators WHERE room_code = ? AND updated_at >= ?
         ORDER BY tripped ASC, margin DESC, iae ASC`
      ).bind(code, cutoff).all();
      return json({ ok: true, room, operators: ops.results || [], ts: now });
    }

    if (segments.length === 3 && segments[2] === "heartbeat" && method === "POST") {
      const body = await readJson(request);
      const callsign = cleanCallsign(body.callsign);
      if (!callsign) return json({ ok: false, error: "Invalid callsign" }, 400);
      await db.prepare(
        `INSERT OR IGNORE INTO rooms (code, unit, round_mode, disturbance_seq, created_at, updated_at)
         VALUES (?, 'unit200', 'MAN', 0, ?, ?)`
      ).bind(code, now, now).run();
      await db.prepare(
        `INSERT INTO operators (room_code, callsign, mode, pv, sp, op_pct, margin, iae, tripped, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_code, callsign) DO UPDATE SET
           mode = excluded.mode, pv = excluded.pv, sp = excluded.sp, op_pct = excluded.op_pct,
           margin = excluded.margin, iae = excluded.iae, tripped = excluded.tripped, updated_at = excluded.updated_at`
      ).bind(
        code,
        callsign,
        body.mode === "AUTO" ? "AUTO" : "MAN",
        Number.isFinite(Number(body.pv)) ? Number(body.pv) : null,
        Number.isFinite(Number(body.sp)) ? Number(body.sp) : null,
        Number.isFinite(Number(body.op_pct)) ? Number(body.op_pct) : null,
        Number.isFinite(Number(body.margin)) ? Number(body.margin) : null,
        Number.isFinite(Number(body.iae)) ? Number(body.iae) : null,
        body.tripped ? 1 : 0,
        now
      ).run();
      const room = await db.prepare("SELECT code, unit, round_mode, disturbance_seq, disturbance_kind, disturbance_at FROM rooms WHERE code = ?").bind(code).first();
      return json({ ok: true, room, ts: now });
    }

    if (segments.length === 3 && segments[2] === "control" && method === "POST") {
      const body = await readJson(request);
      const bumpDisturbance = Boolean(body.trigger_disturbance);
      const kind = body.disturbance_kind ? String(body.disturbance_kind).slice(0, 40) : null;
      await db.prepare(
        `INSERT OR IGNORE INTO rooms (code, unit, round_mode, disturbance_seq, created_at, updated_at)
         VALUES (?, 'unit200', 'MAN', 0, ?, ?)`
      ).bind(code, now, now).run();
      if (bumpDisturbance) {
        await db.prepare(
          `UPDATE rooms SET disturbance_seq = disturbance_seq + 1, disturbance_kind = COALESCE(?, disturbance_kind), disturbance_at = ?, updated_at = ? WHERE code = ?`
        ).bind(kind, now, now, code).run();
      } else {
        const unit = body.unit === "unit100" ? "unit100" : (body.unit === "unit200" ? "unit200" : null);
        const roundMode = ["MAN", "AUTO", "MIXED"].includes(body.round_mode) ? body.round_mode : null;
        await db.prepare(
          `UPDATE rooms SET unit = COALESCE(?, unit), round_mode = COALESCE(?, round_mode), updated_at = ? WHERE code = ?`
        ).bind(unit, roundMode, now, code).run();
      }
      const room = await db.prepare("SELECT * FROM rooms WHERE code = ?").bind(code).first();
      return json({ ok: true, room, ts: now });
    }
  }

  return json({ ok: false, error: "Not found" }, 404);
}
