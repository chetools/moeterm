// MoeTerm student reporter — generic, schema-agnostic. Drop into any activity.
//
//   import { MoeReporter } from "./reporter.js";
//   const reporter = new MoeReporter({ room: "moeterm", activity: "pid-duel",
//                                      apiBase: API_BASE, onCode: showCode });
//   codeEl.textContent = reporter.displayCode;      // e.g. "K7P-3QX", show it big
//   reporter.start(() => ({
//     data:   { score, pv, sp, valve, status },     // any JSON object
//     series: { pv },                               // numeric points for sparklines
//   }));
//   reporter.stop();                                // between activities
//
// - Identity: hidden persistent UUID (primary key) + short human code the
//   student can read off their screen and the teacher can call out. The
//   server guarantees code uniqueness in the room and may adjust it once;
//   onCode fires if that happens.
// - Reports every second by default; intervalMs: 100 gives 10 Hz. Either way
//   every point is timestamped with activity time `t` (seconds, supplied by
//   the activity or measured from start), so jitter, network cut-offs and
//   clock skew never distort the timeline. Series points generated while
//   offline are buffered and backfilled on reconnect; only the latest
//   `data` snapshot is sent. The server stamps its own receive time too.

const ID_KEY = "moeterm-student-id";
const CODE_KEY = "moeterm-student-code";
const SEQ_KEY = "moeterm-seq";
// No 0/O/1/I/L — codes get read aloud across a classroom.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

export class MoeReporter {
  constructor({ room = "moeterm", activity = "", schema = 1, name = "",
                apiBase = "", intervalMs = 1000, onCode = null,
                transport = "auto" } = {}) { // "auto" | "ws" | "poll"
    this.transport = transport;
    this.room = room;
    this.activity = activity;
    this.schema = schema;
    this.name = name;
    this.apiBase = apiBase.replace(/\/$/, "");
    this.intervalMs = intervalMs;
    this.onCode = onCode;
    this.id = localStorage.getItem(ID_KEY) ||
      (crypto.randomUUID ? crypto.randomUUID() : `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    localStorage.setItem(ID_KEY, this.id);
    this.code = localStorage.getItem(CODE_KEY) || makeCode();
    localStorage.setItem(CODE_KEY, this.code);
    this.seq = +(localStorage.getItem(SEQ_KEY) || 0);
    this.timer = null;
    this.failures = 0;
    this.pending = {}; // series points not yet acknowledged by the server
    this.ws = null;
    this.wsWaiters = [];
    this.wsRetryAt = 0;
    this.startedAt = null;
  }

  get displayCode() {
    return this.code.length === 6 ? `${this.code.slice(0, 3)}-${this.code.slice(3)}` : this.code;
  }

  start(getState) {
    this.getState = getState;
    this.startedAt ??= performance.now();
    if (this.timer) return;
    const tick = async () => {
      await this.postOnce();
      const delay = this.intervalMs * Math.min(2 ** this.failures, 8);
      this.timer = setTimeout(tick, delay);
    };
    // Random phase so 30 laptops don't all POST in the same millisecond.
    this.timer = setTimeout(tick, Math.random() * this.intervalMs);
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.ws?.close();
    this.ws = null;
  }

  wsUrl() {
    const base = this.apiBase || location.origin;
    return base.replace(/^http/, "ws") + `/api/rooms/${this.room}/ws?role=student`;
  }

  ensureWs() {
    if (this.transport === "poll" || typeof WebSocket === "undefined") return;
    if (this.ws && this.ws.readyState <= 1) return;
    if (Date.now() < this.wsRetryAt) return;
    try {
      const ws = new WebSocket(this.wsUrl());
      this.ws = ws;
      ws.onmessage = (event) => {
        let reply;
        try { reply = JSON.parse(event.data); } catch { return; }
        if (reply.type === "ack") this.wsWaiters.shift()?.(reply);
      };
      ws.onclose = ws.onerror = () => {
        if (this.ws === ws) this.ws = null;
        this.wsRetryAt = Date.now() + 10_000; // polling covers the gap
        while (this.wsWaiters.length) this.wsWaiters.shift()?.(null);
      };
    } catch { this.wsRetryAt = Date.now() + 10_000; }
  }

  sendViaWs(payload) {
    return new Promise((resolve) => {
      const waiter = (reply) => { clearTimeout(timer); resolve(reply); };
      const timer = setTimeout(() => {
        this.wsWaiters = this.wsWaiters.filter((w) => w !== waiter);
        resolve(null);
      }, 2000);
      this.wsWaiters.push(waiter);
      try { this.ws.send(JSON.stringify(payload)); }
      catch { clearTimeout(timer); resolve(null); }
    });
  }

  async postOnce() {
    const state = this.getState?.() || {};
    // Accept either {data, series, t} or a flat object treated as data.
    const data = state.data ?? state;
    const t = Number.isFinite(+state.t) ? +state.t
      : (performance.now() - (this.startedAt ?? performance.now())) / 1000;
    for (const [key, value] of Object.entries(state.series || {})) {
      const points = Array.isArray(value) && !(value.length === 2 && value.every(Number.isFinite))
        ? value : [value];
      const stamped = points.map((pt) =>
        Array.isArray(pt) ? pt : [t, typeof pt === "object" ? pt.v : pt]);
      this.pending[key] = [...(this.pending[key] || []), ...stamped].slice(-3600);
    }
    const series = this.pending;
    const payload = {
      id: this.id, code: this.code, name: this.name, seq: ++this.seq,
      activity: this.activity, schema: this.schema, data, series,
      t, clientTs: Date.now(),
    };
    localStorage.setItem(SEQ_KEY, String(this.seq));
    try {
      this.ensureWs();
      let reply = null;
      if (this.ws?.readyState === 1) reply = await this.sendViaWs(payload);
      if (!reply?.ok) {
        if (this.transport === "ws") throw new Error("websocket unavailable");
        const res = await fetch(`${this.apiBase}/api/rooms/${this.room}/report`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        reply = await res.json().catch(() => ({}));
      }
      if (reply.code && reply.code !== this.code) {
        this.code = reply.code;
        localStorage.setItem(CODE_KEY, this.code);
        this.onCode?.(this.displayCode);
      }
      this.pending = {}; // acknowledged: buffered points are on the server
      this.failures = 0;
      return true;
    } catch {
      this.failures += 1;
      return false;
    }
  }
}
