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
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getDatabase, ref, get, update, onValue, onDisconnect, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const CODE_KEY = "moeterm-student-code";
const NAME_KEY = "moeterm-student-name";
const SEQ_KEY = "moeterm-seq";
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
  if (taken.exists()) throw Object.assign(new Error("name taken"), { code: "name-taken" });
  const { mode, admitSlots } = await loadJoining(db, room);
  if (mode !== "open" && !(mode === "admit-one" && admitSlots > 0)) {
    throw Object.assign(new Error("joining closed"), { code: "joining-closed" });
  }
  let code = localStorage.getItem(CODE_KEY) || makeCode();
  for (let attempt = 0; attempt < 8; attempt++) {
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
      // Diagnose: name grabbed in the race, joining closed, or code clash.
      const nowTaken = await get(ref(db, `rooms/${room}/names/${normalized}`)).catch(() => null);
      if (nowTaken?.exists() && nowTaken.val() !== uid) {
        throw Object.assign(new Error("name taken"), { code: "name-taken" });
      }
      const joining = await loadJoining(db, room).catch(() => ({ mode: "closed", admitSlots: 0 }));
      if (joining.mode !== "open" && !(joining.mode === "admit-one" && joining.admitSlots > 0)) {
        throw Object.assign(new Error("joining closed"), { code: "joining-closed" });
      }
      code = makeCode(); // assume display-code collision; retry with a fresh code
    }
  }
  throw new Error("could not register; please try again");
}

export class MoeFirebaseReporter {
  constructor({ room = "moeterm", activity = "", schema = 1, name = "",
                intervalMs = 500, onCode = null, onIdentity = null } = {}) {
    Object.assign(this, { room, activity, schema, name, intervalMs, onCode, onIdentity });
    this.code = localStorage.getItem(CODE_KEY) || makeCode();
    this.seq = +(localStorage.getItem(SEQ_KEY) || 0);
    this.pending = {};       // series points sampled since last report
    this.historyKeys = {};   // series -> [{key, t}] sent to the history ring
    this.timer = null;
    this.startedAt = null;
    this.failures = 0;
  }

  get displayCode() {
    return `${this.code.slice(0, 3)}-${this.code.slice(3)}`;
  }

  async init() {
    const { db, uid } = await signInStudent();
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
    // Presence: mark disconnected server-side if the tab dies.
    onDisconnect(this.studentRef).update({ connected: false });
    // Follow teacher rename/delete live.
    onValue(ref(this.db, `rooms/${this.room}/roster/${this.uid}`), (snap) => {
      const next = snap.val();
      if (!next) {
        this.stop();
        this.onIdentity?.(null);
        return;
      }
      this.applyIdentity(next);
      this.onIdentity?.(next);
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
    for (const [key, value] of Object.entries(series || {})) {
      if (!Number.isFinite(+value)) continue;
      (this.pending[key] ??= []).push([+t, +value]);
      if (this.pending[key].length > 600) this.pending[key].splice(0, 300);
    }
  }

  start(getState) {
    this.getState = getState;
    this.startedAt ??= performance.now();
    if (this.timer) return;
    const tick = async () => {
      await this.reportOnce();
      const delay = this.intervalMs * Math.min(2 ** this.failures, 8);
      this.timer = setTimeout(tick, delay);
    };
    // Random phase so 30 laptops don't all write in the same millisecond.
    this.timer = setTimeout(tick, Math.random() * this.intervalMs);
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  async reportOnce() {
    if (!this.studentRef) throw new Error("call init() first");
    const state = this.getState?.() || {};
    const data = state.data ?? state;
    const t = Number.isFinite(+state.t) ? +state.t
      : (performance.now() - (this.startedAt ?? performance.now())) / 1000;
    // Activities may also hand points directly in the report.
    for (const [key, value] of Object.entries(state.series || {})) {
      const points = Array.isArray(value) ? value : [[t, value]];
      (this.pending[key] ??= []).push(...points);
    }
    const series = this.pending;
    this.pending = {};
    // One atomic multi-path update: latest snapshot + new history points
    // appended + history points older than 30 s deleted.
    const paths = {
      [`rooms/${this.room}/students/${this.uid}`]: {
        code: this.code, name: this.name, activity: this.activity,
        schema: this.schema, seq: ++this.seq, t, clientTs: Date.now(),
        serverTs: serverTimestamp(), connected: true, data, series,
      },
    };
    for (const [key, points] of Object.entries(series)) {
      const sent = this.historyKeys[key] ??= [];
      for (const [pt, v] of points) {
        const pointKey = String(Math.round(pt * 1000));
        paths[`rooms/${this.room}/history/${this.uid}/${key}/${pointKey}`] = [pt, v];
        sent.push({ key: pointKey, t: pt });
      }
      while (sent.length && sent[0].t < t - 30) {
        const old = sent.shift();
        paths[`rooms/${this.room}/history/${this.uid}/${key}/${old.key}`] = null;
      }
    }
    try {
      await update(ref(this.db), paths);
      localStorage.setItem(SEQ_KEY, String(this.seq));
      this.failures = 0;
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
