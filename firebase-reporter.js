// MoeTerm Firebase reporter — generic, schema-agnostic.
//
//   import { MoeFirebaseReporter } from "./firebase-reporter.js";
//   const reporter = new MoeFirebaseReporter({ room: "moeterm", activity: "pid-duel" });
//   await reporter.init();   // anonymous auth; requires a registered roster name
//   nameEl.textContent = reporter.name;       // chosen at registration, persistent
//   codeEl.textContent = reporter.displayCode;
//   setInterval(() => reporter.sample({ pv }, t), 100);   // sample 10 Hz locally
//   reporter.start(() => ({ data: { score, pv, sp, status }, t })); // report 2 Hz
//
// Each report overwrites rooms/<room>/students/<uid> with the latest data
// snapshot plus only the points sampled since the previous report, and
// appends those points to a rolling 30 s history ring at
// rooms/<room>/history/<uid>/<series>/<t-ms>, pruning points older than
// 30 s in the same atomic update. The projector downloads only new points
// live, and reads the history ring once on startup to recover the full
// 30 s window after a refresh. Storage stays ~9,000 points for a class.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getAuth, signInAnonymously, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getDatabase, ref, get, update, onValue, onDisconnect, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const CODE_KEY = "moeterm-student-code";
const NAME_KEY = "moeterm-student-name";
// No 0/O/1/I/L — codes get read aloud across a classroom.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const makeCode = () =>
  [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => ALPHABET[b % ALPHABET.length]).join("");

let app = null;
export function firebaseApp() {
  app ??= initializeApp(firebaseConfig);
  return app;
}

// --- Student identity: chosen name, claimed once, teacher-verified -----
// Registration happens on the join page (index.html) while the teacher
// has joining open. The claim binds name -> anonymous uid -> display
// code in one atomic update; rules reject student writes from any uid
// that is not on the roster, so after the teacher locks the roster the
// only identities that can write are the ones verified at roll call.
export const normalizeName = (name) =>
  String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
export const validName = (name) => {
  const trimmed = String(name || "").trim().replace(/\s+/g, " ");
  return trimmed.length >= 2 && trimmed.length <= 24 &&
    /^[A-Za-z0-9][A-Za-z0-9 .'-]*$/.test(trimmed) &&
    normalizeName(trimmed).length >= 2;
};
export const cleanName = (name) => String(name || "").trim().replace(/\s+/g, " ");

export async function signInStudent() {
  const auth = getAuth(firebaseApp());
  const db = getDatabase(firebaseApp());
  // Wait until the persisted session has been restored before deciding
  // there is no user. Reading currentUser immediately on page load races
  // the restore and can mint a fresh anonymous uid, orphaning the roster
  // identity bound to the previous uid ("not registered" after joining).
  await auth.authStateReady();
  // A student page must hold an anonymous session. If this browser is
  // signed in with an Email/Password account (e.g. the teacher testing
  // the student view on their own laptop), that session is NOT a student
  // identity: its roster writes would run under teacher rules and its
  // registration would be orphaned at sign-out. Replace it.
  if (auth.currentUser && !auth.currentUser.isAnonymous) {
    await signOut(auth);
  }
  const user = auth.currentUser || (await signInAnonymously(auth)).user;
  return { auth, db, uid: user.uid };
}

export async function loadIdentity(db, room, uid) {
  const snap = await get(ref(db, `rooms/${room}/roster/${uid}`));
  return snap.val();
}

export async function loadJoining(db, room) {
  const snap = await get(ref(db, `rooms/${room}/config`));
  const config = snap.val() || {};
  return { mode: config.joining || "closed", admitSlots: config.admitSlots || 0 };
}

// Claim a unique name. Throws Error with .code one of:
// "name-taken" | "joining-closed" | "invalid-name" | "already-registered".
export async function claimName(db, room, uid, rawName) {
  const name = cleanName(rawName);
  if (!validName(name)) throw Object.assign(new Error("invalid name"), { code: "invalid-name" });
  const normalized = normalizeName(name);
  const existing = await loadIdentity(db, room, uid);
  if (existing) return existing;
  const taken = await get(ref(db, `rooms/${room}/names/${normalized}`));
  if (taken.exists() && taken.val() !== uid) {
    throw Object.assign(new Error("name taken"), { code: "name-taken" });
  }
  let code = localStorage.getItem(CODE_KEY) || makeCode();
  for (let attempt = 0; attempt < 8; attempt++) {
    // Joining state is re-read on every attempt: the rules couple an
    // admit-one claim to the CURRENT stored admitSlots minus one, so a
    // snapshot taken before the loop can never satisfy them after any
    // concurrent change, and retrying it eight times cannot recover.
    const { mode, admitSlots } = await loadJoining(db, room);
    if (mode !== "open" && !(mode === "admit-one" && admitSlots > 0)) {
      throw Object.assign(new Error("joining closed"), { code: "joining-closed" });
    }
    const paths = {
      [`rooms/${room}/names/${normalized}`]: uid,
      [`rooms/${room}/codes/${code}`]: uid,
      [`rooms/${room}/roster/${uid}`]: {
        name, normalized, code, status: "active", joinedAt: serverTimestamp(),
      },
    };
    if (mode === "admit-one") {
      paths[`rooms/${room}/config/admitSlots`] = admitSlots - 1;
    }
    try {
      await update(ref(db), paths);
      localStorage.setItem(CODE_KEY, code);
      localStorage.setItem(NAME_KEY, name);
      return { name, normalized, code, status: "active" };
    } catch (err) {
      // A claim that committed server-side but whose acknowledgement was
      // lost (connection drop after commit) is a success, not a failure:
      // the roster entry for this uid is the proof.
      const now = await loadIdentity(db, room, uid).catch(() => null);
      if (now) {
        localStorage.setItem(CODE_KEY, now.code);
        localStorage.setItem(NAME_KEY, now.name);
        return now;
      }
      const nowTaken = await get(ref(db, `rooms/${room}/names/${normalized}`)).catch(() => null);
      if (nowTaken?.exists() && nowTaken.val() !== uid) {
        throw Object.assign(new Error("name taken"), { code: "name-taken" });
      }
      code = makeCode(); // assume display-code collision; retry with a fresh code
    }
  }
  throw new Error("could not register; please try again");
}

// Payload hygiene. The rules reject a whole report if any data leaf is
// null, a non-scalar, a string over 128 chars, or nested deeper than two
// levels, and if any series point is not a [number, number] pair. The
// reporter advertises a schema-agnostic contract, so it enforces those
// bounds itself instead of letting one bad value silently kill every
// report from the page.
const cleanScalar = (v) =>
  typeof v === "number" ? (Number.isFinite(v) ? v : undefined)
  : typeof v === "boolean" ? v
  : typeof v === "string" ? v.slice(0, 128)
  : undefined;
function cleanData(data) {
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    const scalar = cleanScalar(v);
    if (scalar !== undefined) { out[k] = scalar; continue; }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sub = {};
      for (const [k2, v2] of Object.entries(v)) {
        const s2 = cleanScalar(v2);
        if (s2 !== undefined) sub[k2] = s2;
      }
      if (Object.keys(sub).length) out[k] = sub;
    }
  }
  return out;
}
const cleanPoint = (p) => {
  if (!Array.isArray(p) || p.length < 2) return null;
  const t = +p[0], v = +p[1];
  return Number.isFinite(t) && Number.isFinite(v) ? [t, v] : null;
};

export class MoeFirebaseReporter {
  constructor({ room = "moeterm", activity = "", schema = 1, name = "",
                intervalMs = 500, onCode = null, onIdentity = null,
                onStatus = null } = {}) {
    Object.assign(this, { room, activity, schema, name, intervalMs,
                          onCode, onIdentity, onStatus });
    this.code = localStorage.getItem(CODE_KEY) || makeCode();
    this.seq = 0;
    this.pending = {};       // series points sampled since last report
    this.historyKeys = {};   // series -> [{key, t}] present in the ring
    this.timer = null;
    this.startedAt = null;
    this.failures = 0;
    this._gen = 0;           // loop generation; stop() invalidates ticks
    this._getState = null;
    this._wantRun = false;   // start() was called at least once
    this._removed = false;   // roster entry deleted while page open
    this._down = false;      // onStatus(false) already delivered
    this._disconnectArmed = false;
  }

  get displayCode() {
    return `${this.code.slice(0, 3)}-${this.code.slice(3)}`;
  }

  async init() {
    const { auth, db, uid } = await signInStudent();
    this.db = db;
    this.uid = uid;
    const identity = await loadIdentity(db, this.room, uid);
    if (!identity) {
      throw Object.assign(
        new Error("not registered — join from the MoeTerm start page first"),
        { code: "not-registered" });
    }
    this.applyIdentity(identity);
    this.studentRef = ref(this.db, `rooms/${this.room}/students/${this.uid}`);
    // The history ring is keyed by activity time, which restarts on
    // every page load; points from a previous session of this page
    // would interleave with the new session's at identical keys. Start
    // each session with an empty ring (the teacher console separately
    // prunes by age on load).
    await update(ref(this.db),
      { [`rooms/${this.room}/history/${this.uid}`]: null }).catch(() => {});
    this.historyKeys = {};
    // If the session is ever replaced under this page (another tab
    // completing a first sign-in), the captured uid goes stale and
    // every write is denied forever. Reload into the fresh session.
    onAuthStateChanged(auth, (user) => {
      if (user && user.uid !== this.uid) location.reload();
    });
    // Follow teacher rename/delete live.
    onValue(ref(this.db, `rooms/${this.room}/roster/${this.uid}`), (snap) => {
      const next = snap.val();
      if (!next) {
        this._removed = true;
        this.stop();
        this.onIdentity?.(null);
        return;
      }
      this.applyIdentity(next);
      this.onIdentity?.(next);
      if (this._removed) {
        // Re-registered while this page stayed open: resume reporting.
        this._removed = false;
        if (this._wantRun && this._getState) this.start();
      }
    });
    return this;
  }

  applyIdentity(identity) {
    this.name = identity.name;
    this.code = identity.code;
    localStorage.setItem(NAME_KEY, identity.name);
    localStorage.setItem(CODE_KEY, identity.code);
    this.onCode?.(this.displayCode);
  }

  // Call at sample rate (e.g. 10 Hz). Points are [t, value] with activity
  // time t in seconds; they ride along with the next report.
  sample(series, t) {
    if (!Number.isFinite(+t)) return;
    for (const [key, value] of Object.entries(series || {})) {
      if (!Number.isFinite(+value)) continue;
      (this.pending[key] ??= []).push([+t, +value]);
      if (this.pending[key].length > 600) this.pending[key].splice(0, 300);
    }
  }

  start(getState) {
    if (getState) this._getState = getState;
    this._wantRun = true;
    this.startedAt ??= performance.now();
    if (this.timer) return;
    const gen = ++this._gen;
    const tick = async () => {
      if (gen !== this._gen) return;   // stopped while a tick was pending
      let ok = false;
      try { ok = await this.reportOnce(); } catch { ok = false; }
      if (gen !== this._gen) return;   // stopped while a report was in flight
      if (ok && this._down) { this._down = false; this.onStatus?.(true); }
      if (!ok && !this._down && this.failures >= 2) {
        this._down = true;
        this.onStatus?.(false);
      }
      const delay = this.intervalMs * Math.min(2 ** this.failures, 8);
      this.timer = setTimeout(tick, delay);
    };
    // Random phase so 30 laptops don't all write in the same millisecond.
    this.timer = setTimeout(tick, Math.random() * this.intervalMs);
  }

  stop() {
    this._gen += 1;   // an in-flight tick must not reschedule itself
    clearTimeout(this.timer);
    this.timer = null;
  }

  async reportOnce() {
    if (!this.studentRef) throw new Error("call init() first");
    // Points taken in this report, recorded in historyKeys only if the
    // update lands; recording them before the write corrupted the ring
    // index with duplicates on every retried report.
    const sentNow = {};
    let series = {};
    try {
      const state = this._getState?.() || {};
      const data = cleanData(state.data ?? state);
      let t = Number.isFinite(+state.t) ? +state.t
        : (performance.now() - (this.startedAt ?? performance.now())) / 1000;
      if (!Number.isFinite(t) || t < 0) {
        t = (performance.now() - (this.startedAt ?? performance.now())) / 1000;
      }
      t = Math.min(t, 604800);   // rules cap; a tab older than 7 days clamps
      // Activities may also hand points directly in the report.
      for (const [key, value] of Object.entries(state.series || {})) {
        const raw = Array.isArray(value) ? value : [[t, value]];
        for (const p of raw) {
          const point = cleanPoint(p);
          if (point) (this.pending[key] ??= []).push(point);
        }
      }
      series = this.pending;
      this.pending = {};
      this.seq = Math.max(this.seq + 1, Date.now());
      const paths = {
        [`rooms/${this.room}/students/${this.uid}`]: {
          code: this.code, name: this.name, activity: this.activity,
          schema: this.schema, seq: this.seq, t, clientTs: Date.now(),
          serverTs: serverTimestamp(), connected: true, data, series,
        },
      };
      for (const [key, points] of Object.entries(series)) {
        const sent = (sentNow[key] ??= []);
        for (const [pt, v] of points) {
          const pointKey = String(Math.round(pt * 1000));
          paths[`rooms/${this.room}/history/${this.uid}/${key}/${pointKey}`] = [pt, v];
          sent.push({ key: pointKey, t: pt });
        }
      }
      // Prune every tracked series, including ones that went quiet: the
      // old loop only pruned series present in the current report.
      for (const [key, sent] of Object.entries(this.historyKeys)) {
        while (sent.length && sent[0].t < t - 30) {
          const old = sent.shift();
          paths[`rooms/${this.room}/history/${this.uid}/${key}/${old.key}`] = null;
        }
        while (sent.length > 400) {
          const old = sent.shift();
          paths[`rooms/${this.room}/history/${this.uid}/${key}/${old.key}`] = null;
        }
      }
      await update(ref(this.db), paths);
      for (const [key, sent] of Object.entries(sentNow)) {
        (this.historyKeys[key] ??= []).push(...sent);
      }
      this.failures = 0;
      if (!this._disconnectArmed) {
        // Arm presence disconnect only once a report node exists: the
        // disconnect write is evaluated against the post-merge node and
        // is denied (silently dropped) before the first report lands.
        this._disconnectArmed = true;
        onDisconnect(this.studentRef).update({ connected: false }).catch(() => {});
      }
      return true;
    } catch {
      // Keep the points for the next report; only latest data matters.
      for (const [key, points] of Object.entries(series)) {
        this.pending[key] = [...points, ...(this.pending[key] || [])].slice(-600);
      }
      this.failures += 1;
      return false;
    }
  }
}
