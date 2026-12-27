// MoeTerm room logic — deliberately schema-agnostic.
//
// A student report is:
//   { id, code, seq, activity, schema,
//     data:   { ...any JSON object the activity wants... },
//     series: { pv: 51.2, temp: [..batched points..] } }   // numeric, ring-buffered
//
// The server stores each student's latest `data` verbatim, appends `series`
// points to per-key ring buffers, and hands the whole room to the projector,
// which renders whatever fields are present. New activities need no server
// change — only a new `data` shape and, optionally, a room config:
//   { title, sortBy, sortDir, sparkKey, sparkRefKey, fields }

export const LIMITS = {
  maxStudents: 200,
  maxDataBytes: 8192,
  maxDataKeys: 128,
  maxDepth: 4,
  maxString: 200,
  maxSeriesKeys: 8,
  seriesPoints: 3600, // stored: 6 min at 10 Hz, 1 h at 1 Hz
  seriesReturnPoints: 240, // projector gets at most this many, downsampled
  staleAfterMs: 5_000,
  dropAfterMs: 30 * 60_000,
};

const num = (v, fallback = 0) => (Number.isFinite(+v) ? +v : fallback);
export const validRoom = (room) => /^[a-z0-9][a-z0-9-]{2,31}$/.test(room || "");
const cleanText = (v, max = 40) =>
  String(v ?? "").replace(/[<>&"']/g, "").trim().slice(0, max);
const cleanCode = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);

function validateData(data) {
  if (data == null) return {};
  if (typeof data !== "object" || Array.isArray(data)) return null;
  let keys = 0;
  const walk = (v, depth) => {
    if (depth > LIMITS.maxDepth) return false;
    if (typeof v === "string") return v.length <= LIMITS.maxString;
    if (typeof v === "number") return Number.isFinite(v);
    if (v === null || typeof v === "boolean") return true;
    if (Array.isArray(v)) return v.length <= 256 && v.every((x) => walk(x, depth + 1));
    if (typeof v === "object") {
      const entries = Object.entries(v);
      keys += entries.length;
      return keys <= LIMITS.maxDataKeys &&
        entries.every(([k, x]) => k.length <= 40 && walk(x, depth + 1));
    }
    return false;
  };
  if (!walk(data, 0)) return null;
  if (JSON.stringify(data).length > LIMITS.maxDataBytes) return null;
  return data;
}

// Series points are [t, v] pairs. t is activity time in seconds when the
// client supplies it (preferred: immune to network jitter and clock skew),
// otherwise server receive time. Accepted input per key: a number, a
// [t, v] pair, {t, v}, or an array of any of those (batched/backfilled).
function validateSeries(series, fallbackT) {
  if (series == null) return {};
  if (typeof series !== "object" || Array.isArray(series)) return null;
  const entries = Object.entries(series);
  if (entries.length > LIMITS.maxSeriesKeys) return null;
  const out = {};
  for (const [key, value] of entries) {
    if (key.length > 40) return null;
    const raw = Array.isArray(value) && !(value.length === 2 && value.every(Number.isFinite))
      ? value.slice(-LIMITS.seriesPoints) : [value];
    const points = [];
    for (const p of raw) {
      let t = fallbackT, v;
      if (Array.isArray(p)) [t, v] = p;
      else if (p && typeof p === "object") ({ t = fallbackT, v } = p);
      else v = p;
      if (!Number.isFinite(+t) || !Number.isFinite(+v) || Math.abs(+v) > 1e9) return null;
      points.push([+t, +v]);
    }
    out[key] = points;
  }
  return out;
}

function downsample(points, max) {
  if (points.length <= max) return points;
  const stride = Math.ceil(points.length / max);
  const out = points.filter((_, i) => i % stride === 0);
  if (out.at(-1) !== points.at(-1)) out.push(points.at(-1));
  return out;
}

export class RoomState {
  constructor(snapshot = null) {
    this.students = new Map();
    this.config = snapshot?.config || {};
    if (snapshot?.students) {
      for (const s of snapshot.students) this.students.set(s.id, s);
    }
  }

  serialize() {
    return { config: this.config, students: [...this.students.values()] };
  }

  reset() {
    this.students.clear();
  }

  setConfig(config) {
    if (typeof config !== "object" || config === null || Array.isArray(config)) return false;
    const fields = Array.isArray(config.fields)
      ? config.fields.filter((f) => typeof f === "string" && f.length <= 40).slice(0, 12)
      : null;
    this.config = {
      title: cleanText(config.title, 80) || undefined,
      sortBy: cleanText(config.sortBy, 40) || undefined,
      sortDir: config.sortDir === "asc" ? "asc" : "desc",
      sparkKey: cleanText(config.sparkKey, 40) || undefined,
      sparkRefKey: cleanText(config.sparkRefKey, 40) || undefined,
      fields: fields?.length ? fields : undefined,
    };
    return true;
  }

  assignCode(id, requested) {
    let code = cleanCode(requested) || "OPERATOR";
    const taken = (c) => [...this.students.values()].some((s) => s.id !== id && s.code === c);
    if (!taken(code)) return code;
    for (let i = 2; i < 100; i++) {
      const candidate = `${code.slice(0, 6)}${i}`;
      if (!taken(candidate)) return candidate;
    }
    return code;
  }

  report(body, now, { minIntervalMs = 50 } = {}) {
    const id = String(body?.id || "");
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return { ok: false, status: 400, error: "bad id" };
    const seq = Math.floor(num(body.seq, -1));
    const prev = this.students.get(id);
    if (prev && seq >= 0 && seq <= prev.seq) {
      return { ok: true, duplicate: true, code: prev.code };
    }
    if (prev && now - prev.lastSeen < minIntervalMs) {
      return { ok: false, status: 429, error: "too fast", retryAfterMs: minIntervalMs - (now - prev.lastSeen) };
    }
    if (!prev && this.students.size >= LIMITS.maxStudents) {
      return { ok: false, status: 403, error: "room full" };
    }

    const legacy = {};
    for (const k of ["score", "pidScore", "pv", "sp", "mode", "status"]) {
      if (body[k] !== undefined) legacy[k] = body[k];
    }
    const data = validateData({ ...legacy, ...(body.data || {}) });
    if (data === null) return { ok: false, status: 400, error: "bad data" };
    const t = Number.isFinite(+body.t) ? +body.t : now / 1000;
    const seriesIn = validateSeries(
      body.series || (Array.isArray(body.samples) ? { pv: body.samples } : null), t);
    if (seriesIn === null) return { ok: false, status: 400, error: "bad series" };

    const series = { ...(prev?.series || {}) };
    for (const [key, points] of Object.entries(seriesIn)) {
      series[key] = [...(series[key] || []), ...points].slice(-LIMITS.seriesPoints);
    }

    const code = prev?.code || this.assignCode(id, body.code);
    this.students.set(id, {
      id,
      code,
      name: cleanText(body.name, 24) || prev?.name || "",
      activity: cleanText(body.activity, 40) || prev?.activity || "",
      schema: Math.floor(num(body.schema, 1)),
      seq: seq >= 0 ? seq : (prev?.seq ?? 0) + 1,
      data,
      series,
      t,
      clientTs: Number.isFinite(+body.clientTs) ? +body.clientTs : null,
      serverTs: now,
      lastSeen: now,
      joinedAt: prev?.joinedAt ?? now,
      reports: (prev?.reports ?? 0) + 1,
    });
    return { ok: true, code };
  }

  leaderboard(now) {
    for (const [id, s] of this.students) {
      if (now - s.lastSeen > LIMITS.dropAfterMs) this.students.delete(id);
    }
    const sortBy = this.config.sortBy || "score";
    const dir = this.config.sortDir === "asc" ? 1 : -1;
    const students = [...this.students.values()]
      .sort((a, b) => {
        const av = a.data?.[sortBy], bv = b.data?.[sortBy];
        if (Number.isFinite(+av) && Number.isFinite(+bv) && +av !== +bv) return dir * (+av - +bv);
        return a.joinedAt - b.joinedAt;
      })
      .map((s, i) => ({
        rank: i + 1,
        id: s.id,
        code: s.code,
        name: s.name,
        activity: s.activity,
        data: s.data,
        series: Object.fromEntries(Object.entries(s.series || {})
          .map(([k, pts]) => [k, downsample(pts, LIMITS.seriesReturnPoints)])),
        t: s.t ?? null,
        serverTs: s.serverTs ?? s.lastSeen,
        stale: now - s.lastSeen > LIMITS.staleAfterMs,
        lastSeenAgoMs: now - s.lastSeen,
      }));
    const pid = students.map((s) => s.data?.pidScore)
      .filter((v) => Number.isFinite(+v)).map(Number).sort((a, b) => a - b);
    return {
      updatedAt: now,
      count: students.length,
      config: this.config,
      pidBenchmark: pid.length ? pid[Math.floor(pid.length / 2)] : null,
      students,
    };
  }
}

export function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Teacher-Key",
    "Cache-Control": "no-store",
  };
}
