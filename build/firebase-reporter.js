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
  getDatabase, ref, get, set, update, onValue, onDisconnect, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const CODE_KEY = "moeterm-student-code";
const NAME_KEY = "moeterm-student-name";
// Identity persistence is best-effort (round 27): on a shared
// Chromebook profile the localStorage quota can be exhausted by
// accumulated per-round saves, and an unguarded setItem then
// threw inside claimName/applyIdentity — the student WAS
// registered on the roster, but the page never marked them
// registered, controls stayed locked, and nothing reported.
// The roster entry is the identity of record; the local copy is
// only a convenience for the next page load, so a failed write
// must never break registration or identity application. Reads
// are guarded too (storage-blocked profiles throw on access).
const storageGet = (key) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const storageSet = (key, value) => {
  try { localStorage.setItem(key, value); } catch { /* quota/blocked */ }
};
const persistIdentity = (name, code) => {
  storageSet(CODE_KEY, code);
  storageSet(NAME_KEY, name);
};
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
// Student pages run under a named app instance: Firebase Auth sessions
// are stored per app, so a student page's anonymous sign-in can never
// adopt, replace, or sign out the teacher console's Email/Password
// session when both are used in the same browser.
let studentAppInstance = null;
export function studentApp() {
  studentAppInstance ??= initializeApp(firebaseConfig, "moeterm-student");
  return studentAppInstance;
}
// Projector wall runs under its own named app instance too (round
// 12): Firebase Auth sessions are stored per app, so the wall's
// sign-in/sign-out is confined to the projector session and can
// never adopt or end the instructor console's session when both
// windows share one browser profile. The console keeps the
// default app; the projector must sign in once per browser
// session (session persistence in roster.html).
let projectorAppInstance = null;
export function projectorApp() {
  projectorAppInstance ??= initializeApp(firebaseConfig, "moeterm-projector");
  return projectorAppInstance;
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
  const auth = getAuth(studentApp());
  const db = getDatabase(studentApp());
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
// "name-taken" | "joining-closed" | "invalid-name" |
// "registration-failed" (all claim attempts exhausted). A uid that is
// already registered gets its existing identity returned instead.
export async function claimName(db, room, uid, rawName) {
  const name = cleanName(rawName);
  if (!validName(name)) throw Object.assign(new Error("invalid name"), { code: "invalid-name" });
  const normalized = normalizeName(name);
  const existing = await loadIdentity(db, room, uid);
  if (existing) return existing;
  const joining0 = await loadJoining(db, room);
  if (joining0.mode !== "open" &&
      !(joining0.mode === "admit-one" && joining0.admitSlots > 0)) {
    throw Object.assign(new Error("joining closed"), { code: "joining-closed" });
  }
  const taken = await get(ref(db, `rooms/${room}/names/${normalized}`));
  if (taken.exists() && taken.val() !== uid) {
    throw Object.assign(new Error("name taken"), { code: "name-taken" });
  }
  let code = storageGet(CODE_KEY) || makeCode();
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
      persistIdentity(name, code);   // round 27: quota must not un-register
      return { name, normalized, code, status: "active" };
    } catch (err) {
      // A claim that committed server-side but whose acknowledgement was
      // lost (connection drop after commit) is a success, not a failure:
      // the roster entry for this uid is the proof.
      const now = await loadIdentity(db, room, uid).catch(() => null);
      if (now) {
        persistIdentity(now.name, now.code);
        return now;
      }
      const nowTaken = await get(ref(db, `rooms/${room}/names/${normalized}`)).catch(() => null);
      if (nowTaken?.exists() && nowTaken.val() !== uid) {
        throw Object.assign(new Error("name taken"), { code: "name-taken" });
      }
      code = makeCode(); // assume display-code collision; retry with a fresh code
    }
  }
  throw Object.assign(new Error("could not register; please try again"),
    { code: "registration-failed" });
}

// Payload hygiene. The rules reject a whole report if any data leaf is
// null, a non-scalar, a string over 128 chars, or nested deeper than two
// levels, and if any series point is not a [number, number] pair. The
// reporter advertises a schema-agnostic contract, so it enforces those
// bounds itself instead of letting one bad value silently kill every
// report from the page.
const ILLEGAL_KEY = /[.$#[\]/]/;
export const validKey = (k) =>
  typeof k === "string" && k.length > 0 && !ILLEGAL_KEY.test(k) && !k.includes("/");
const cleanScalar = (v) =>
  typeof v === "number" ? (Number.isFinite(v) ? v : undefined)
  : typeof v === "boolean" ? v
  : typeof v === "string" ? v.slice(0, 128)
  : undefined;
function cleanData(data) {
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (!validKey(k)) continue;
    const scalar = cleanScalar(v);
    if (scalar !== undefined) { out[k] = scalar; continue; }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sub = {};
      for (const [k2, v2] of Object.entries(v)) {
        if (!validKey(k2)) continue;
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
    this.code = storageGet(CODE_KEY) || makeCode();
    this.seq = 0;
    this.pending = {};       // series points sampled since last report
    this.historyKeys = {};   // series -> [{key, t}] present in the ring
    this._adopted = new Map();   // series -> Set(pointKey) adopted at init
    this._adoptedAt = 0;         // wall time of the adoption
    this.timer = null;
    this.startedAt = null;
    this.failures = 0;
    this._gen = 0;           // loop generation; stop() invalidates ticks
    this._getState = null;
    this._wantRun = false;   // page currently wants the loop; stop() clears it
    this._removed = false;   // roster entry deleted while page open
    this._down = false;      // onStatus(false) already delivered
    this._announced = false; // onStatus(true) delivered for first success
    this._hasIdentity = false;
    this._adoptPromise = null;
    this._disconnectArmed = false;
    this._reportInFlight = null;  // promise of the running report
    this._reportQueued = null;    // coalesced follow-up (latest wins)
    this._reportGen = 0;          // stop() cancels a queued follow-up
    this._connected = null;       // .info/connected: null = unknown yet
    this._adoptFailed = false;    // last ring adoption read failed
    this._lastAdoptTry = 0;       // wall time of last adoption attempt
    this._startedOnce = false;    // start() ran; a later start is a takeover/restart
  }

  get displayCode() {
    return `${this.code.slice(0, 3)}-${this.code.slice(3)}`;
  }

  async init() {
    // Sign-in is retried in place indefinitely (round 47: the old
    // 60 s deadline gave up during exactly the school-Wi-Fi outage
    // it existed for — AP reboot / captive-portal hiccups routinely
    // exceed a minute, and after the throw no listener existed to
    // rescue the page). It is the one step before the roster
    // listener exists, so retrying here is the only recovery path;
    // backoff grows 2 s -> 15 s cap so a long outage is not a
    // request storm. The page's own offline/recovery UI covers the
    // wait; a reload remains available but is never required.
    let session = null;
    let signInDelayMs = 2000;
    for (;;) {
      try { session = await signInStudent(); break; }
      catch (err) {
        await new Promise((r) => setTimeout(r, signInDelayMs));
        signInDelayMs = Math.min(15000, signInDelayMs * 1.5);
      }
    }
    const { auth, db, uid } = session;
    this.db = db;
    this.uid = uid;
    this.studentRef = ref(this.db, `rooms/${this.room}/students/${this.uid}`);
    // Offline gate (round 19): track the SDK's own connection
    // state. While KNOWN offline, report ticks skip their writes
    // entirely instead of queueing a fresh set()/update() in the
    // SDK every backoff cycle — an honest class on a dropped AP
    // used to replay ~100 queued reports per student on reconnect,
    // interleaved with live ones. Only the latest state matters:
    // getState() is read when a report actually sends, and pending
    // series points are age-filtered then, so nothing is lost by
    // not queueing. On reconnect, report immediately rather than
    // waiting out the failure backoff.
    onValue(ref(this.db, ".info/connected"), (snap) => {
      const nowConnected = snap.val() === true;
      const wasConnected = this._connected;
      this._connected = nowConnected;
      if (!nowConnected) {
        // The armed onDisconnect fires server-side on the drop;
        // it must be re-armed after the next successful report.
        this._disconnectArmed = false;
        return;
      }
      if (wasConnected === false && this._wantRun && !this._removed) {
        this.failures = 0;
        this.reportOnce().then((ok) => {
          if (ok && (this._down || !this._announced)) {
            this._down = false;
            this._announced = true;
            this._notifyStatus(true);
          }
        }).catch(() => {});
      }
    });
    // Follow teacher rename/delete live. The listener is attached
    // before the not-registered throw below, and it (not the one-shot
    // load) owns identity from here on: a page opened before the
    // student registered starts reporting when the registration lands
    // in another tab, with no reload.
    onValue(ref(this.db, `rooms/${this.room}/roster/${this.uid}`), (snap) => {
      const next = snap.val();
      if (!next) {
        if (this._hasIdentity) {
          this._removed = true;
          this.stop();
          this._notifyIdentity(null);
        }
        return;
      }
      const firstAppearance = !this._hasIdentity;
      this._hasIdentity = true;
      this.applyIdentity(next);
      if (firstAppearance) this._adoptRing();
      this._notifyIdentity(next);
      if (this._removed) {
        // Re-registered while this page stayed open: resume reporting
        // with fresh status latches, so the page re-announces its
        // state instead of inheriting the previous session's.
        this._removed = false;
        this._announced = false;
        this._down = false;
        if (this._wantRun) this.start();
      }
    });
    // If the student-app session is ever replaced under this page
    // (another tab completing a first sign-in), the captured uid goes
    // stale and every write is denied forever. Reload into the fresh
    // session. The teacher console uses a different app instance and
    // is never affected by this.
    onAuthStateChanged(auth, (user) => {
      if (user && user.uid !== this.uid) location.reload();
    });
    const identity = await loadIdentity(db, this.room, uid);
    if (!identity) {
      // The listener may have delivered the entry and then its
      // removal while this one-shot read was in flight (a delete
      // landing between the two reads): the student WAS registered
      // and was removed, which is a different fact from never having
      // registered, and the page has already rendered the removal
      // state. Report the removal so the caller leaves that state
      // standing instead of overwriting it with "not registered".
      if (this._removed || this._hasIdentity) {
        throw Object.assign(
          new Error("registration was removed while the page loaded"),
          { code: "removed" });
      }
      throw Object.assign(
        new Error("not registered — join from the MoeTerm start page first"),
        { code: "not-registered" });
    }
    this.applyIdentity(identity);
    this._hasIdentity = true;
    await this._adoptRing();
    // The roster listener may have processed a removal while the
    // adoption reads were in flight. Returning success here would
    // let the page start sampling and reporting into a deleted
    // registration, looping on rules-denied writes forever.
    if (this._removed) {
      throw Object.assign(
        new Error("registration was removed while the page loaded"),
        { code: "removed" });
    }
    return this;
  }

  // Adopt the existing history ring instead of wiping it: a second
  // tab of the same student may be actively maintaining it, and a
  // wipe destroyed its last 30 s. Adopted points merge into the prune
  // index (never skipped) and are pruned by wall age, since they
  // carry a previous session's activity clock; the teacher console
  // separately detects session restarts when drawing sparklines. The
  // same read seeds the sequence floor, so a fresh tab never writes
  // a lower seq than the node already has. Runs at init and again
  // on takeover/restart (start() after stop(), round 22).
  // Adoption is a single shared promise: whoever arrives first (the
  // roster listener's first-appearance branch, or init) starts it,
  // and every later caller awaits the SAME in-flight work. Returning
  // an already-resolved promise to init while the listener's adoption
  // was still running would let init return — and pass its removal
  // check — before the ring index and seq floor exist.
  _adoptRing(force = false) {
    if (force) {
      // Takeover/restart (round 22): another tab may have been
      // maintaining the ring while this one was spectator/stopped,
      // so the index adopted at init is stale and points written
      // meanwhile are unindexed and unprunable — the ring then
      // exceeds the rules cap and every history update is rejected
      // atomically, forever. Re-adopt (chained after any in-flight
      // adoption) to re-index and prune them.
      const prev = this._adoptPromise || Promise.resolve();
      this._adoptPromise = prev.then(() => this._doAdoptRing());
    } else if (!this._adoptPromise) {
      this._adoptPromise = this._doAdoptRing();
    }
    return this._adoptPromise;
  }

  async _doAdoptRing() {
    this._lastAdoptTry = Date.now();
    try {
      const [histSnap, nodeSnap] = await Promise.all([
        get(ref(this.db, `rooms/${this.room}/history/${this.uid}`)),
        get(this.studentRef),
      ]);
      this._adoptedAt = Date.now();
      for (const [key, points] of Object.entries(histSnap.val() || {})) {
        if (!validKey(key)) continue;
        const entries = Object.entries(points || {})
          .map(([pointKey, pt]) => ({
            key: pointKey,
            t: +(Array.isArray(pt) ? pt[0] : pt?.["0"]),
          }))
          .filter((e) => Number.isFinite(e.t));
        if (!entries.length) continue;
        // Merge into the index, never skip a series the live loop
        // already touched: a skipped series' points would sit in the
        // ring unindexed and unprunable by this instance forever.
        const existing = this.historyKeys[key] ??= [];
        const have = new Set(existing.map((e) => e.key));
        const fresh = entries.filter((e) => !have.has(e.key));
        if (!fresh.length) continue;
        existing.push(...fresh);
        existing.sort((a, b) => a.t - b.t);
        // Adopted points carry a previous session's activity clock,
        // which this session's age prune (t - 30) cannot judge. They
        // are tracked separately and pruned by wall age instead: 30 s
        // after adoption they are at least 30 s old by any clock.
        let adopted = this._adopted.get(key);
        if (!adopted) { adopted = new Set(); this._adopted.set(key, adopted); }
        for (const e of fresh) adopted.add(e.key);
      }
      const prevSeq = nodeSnap.val()?.seq;
      if (Number.isFinite(prevSeq)) this.seq = Math.max(this.seq, prevSeq);
      this._adoptFailed = false;
    } catch {
      // Adoption failure is not permanent (round 22): flag it so a
      // later start()/report retries the read instead of leaving
      // the ring unindexed for the life of the page.
      this._adoptFailed = true;
    }
  }

  // Page callbacks are the page's code, not the engine's: a throwing
  // callback must never kill the reporting loop or block a resume.
  _safe(fn) { try { fn?.(); } catch { /* page callback error */ } }
  _notifyIdentity(identity) { this._safe(() => this.onIdentity?.(identity)); }
  _notifyStatus(ok) { this._safe(() => this.onStatus?.(ok)); }

  // True when the roster listener has delivered this student's entry
  // and no removal followed. Pages use it to recover when init()'s
  // one-shot read failed transiently but the listener had already
  // delivered the identity: no further roster event will fire for an
  // unchanged entry, so waiting for one would wait forever.
  get registered() { return this._hasIdentity && !this._removed; }

  applyIdentity(identity) {
    this.name = identity.name;
    this.code = identity.code;
    persistIdentity(identity.name, identity.code);   // round 27 quota guard
    this._safe(() => this.onCode?.(this.displayCode));
  }

  // Call at sample rate (e.g. 10 Hz). Points are [t, value] with activity
  // time t in seconds; they ride along with the next report.
  sample(series, t) {
    if (!Number.isFinite(+t)) return;
    for (const [key, value] of Object.entries(series || {})) {
      if (!validKey(key) || !Number.isFinite(+value)) continue;
      (this.pending[key] ??= []).push([+t, +value]);
      if (this.pending[key].length > 600) this.pending[key].splice(0, 300);
    }
  }

  start(getState) {
    if (getState) this._getState = getState;
    this._wantRun = true;
    this.startedAt ??= performance.now();
    if (this.timer) return;
    // Restart/takeover: re-adopt the ring another tab may have
    // written meanwhile (round 22). First start relies on init's
    // adoption; a failed adoption is retried here too.
    if ((this._startedOnce || this._adoptFailed) && this.db && this.uid) {
      this._adoptRing(true);
    }
    this._startedOnce = true;
    const gen = ++this._gen;
    const tick = async () => {
      this.timer = null;   // the timer that fired is spent
      if (gen !== this._gen) return;   // stopped while a tick was pending
      let ok = false;
      try { ok = await this.reportOnce(); } catch { ok = false; }
      if (gen !== this._gen) return;   // stopped while a report was in flight
      if (ok && (this._down || !this._announced)) {
        this._down = false;
        this._announced = true;
        this._notifyStatus(true);
      }
      if (!ok && !this._down) {
        this._down = true;
        this._notifyStatus(false);
      }
      // A page callback above may itself call stop() (a legitimate
      // reaction to a status change); without this re-check the tick
      // would reschedule a stale-generation timer whose dead id then
      // wedges every later start() at the this.timer guard.
      if (gen !== this._gen) return;
      const delay = this.intervalMs * Math.min(2 ** this.failures, 8);
      this.timer = setTimeout(tick, delay);
    };
    // Random phase so 30 laptops don't all write in the same millisecond.
    this.timer = setTimeout(tick, Math.random() * this.intervalMs);
  }

  stop() {
    // Explicit suppression (round 24): reconnect and re-registration
    // must not resurrect a reporter the page stopped — spectator
    // tabs and aborted/voided heats rely on stop() holding until
    // the page itself calls start() again. The roster listener's
    // removal path also lands here; on re-registration it notifies
    // the page first, and the page decides whether to restart.
    this._wantRun = false;
    this._gen += 1;   // an in-flight tick must not reschedule itself
    // Cancel a coalesced follow-up queued behind the in-flight
    // report (round 12): without this, stop() during a slow report
    // still sent one more report afterwards — e.g. a removed
    // student reporting once more, or a page that stopped at heat
    // end overwriting its final state. The in-flight report itself
    // cannot be recalled; only the queued follow-up is cancelled.
    // A later start()/reportOnce() queues under the new generation.
    this._reportGen += 1;
    this._reportQueued = null;
    clearTimeout(this.timer);
    this.timer = null;
  }

  async reportOnce() {
    // Latest-wins coalescing (round 8): executions never interleave
    // their compute/commit phases (both would partition the same
    // pre-commit index, orphaning ring points from every later
    // prune), but requests made while a report is in flight do NOT
    // queue up one-for-one behind it. They coalesce into a single
    // follow-up that reads getState() when it runs — so the final
    // FINISHED/OVERFLOW report is never stuck behind a backlog of
    // stale RUNNING reports, and only the newest state is sent.
    if (this._reportInFlight) {
      if (!this._reportQueued) {
        const gen = this._reportGen;
        const queued = this._reportInFlight.then(() => {
          if (this._reportQueued === queued) this._reportQueued = null;
          // stop() since this follow-up was queued cancels it.
          if (gen !== this._reportGen) return false;
          return this.reportOnce();
        });
        this._reportQueued = queued;
      }
      return this._reportQueued;
    }
    const run = (async () => {
      try { return await this._reportOnceInner(); }
      catch { return false; }
    })();
    this._reportInFlight = run;
    try { return await run; }
    finally {
      if (this._reportInFlight === run) this._reportInFlight = null;
    }
  }

  // A write whose acknowledgement has not landed within the budget
  // is treated as not-yet-delivered (failure/backoff/status), but
  // it is NOT awaited indefinitely: Firebase queues it client-side
  // and applies queued writes in order, so a newer report queued
  // after it still wins on the server. Awaiting a hung ack used to
  // block every later report — including the final one — behind a
  // stale queued write on a flaky connection.
  _ackWithin(promise, ms = 2000) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(
        () => reject(Object.assign(new Error("report ack timeout"),
          { code: "ack-timeout" })), ms)),
    ]);
  }

  async _reportOnceInner() {
    if (!this.studentRef) { this.failures += 1; return false; }
    // Known-offline gate (round 19): do not hand the SDK another
    // write to queue. Pending points stay pending (capped in
    // sample(), age-filtered at send) and getState() is read
    // fresh on reconnect, so the resume report is the latest
    // state, not a replay. Unknown (null, listener not yet
    // delivered) still attempts — the first report must not wait
    // on a listener that may lag sign-in.
    if (this._connected === false) { this.failures += 1; return false; }
    // If ring adoption is still in flight, wait for it before
    // computing anything: adoption merges into the live index, and a
    // commit built from a pre-adoption snapshot would overwrite the
    // merged entries and drop them from the index unpruned. Adoption
    // is one-time and never rejects, so this costs one wait, once.
    if (this._adoptFailed && Date.now() - this._lastAdoptTry > 10000 &&
        this.db && this.uid) {
      this._adoptRing(true);
    }
    if (this._adoptPromise) await this._adoptPromise;
    // Index changes (new points, prunes) are computed against copies
    // and committed to this.historyKeys only after the writes land;
    // mutating the live index first orphaned server points whenever
    // the update failed.
    const sentNow = {};
    const prunes = {};   // key -> [pointKeys to delete]
    const keeps = new Map();   // key -> surviving index entries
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
        if (!validKey(key)) continue;
        const raw = Array.isArray(value) ? value : [[t, value]];
        for (const p of raw) {
          const point = cleanPoint(p);
          if (point) (this.pending[key] ??= []).push(point);
        }
      }
      series = this.pending;
      this.pending = {};
      // Points already older than the ring window (e.g. re-queued after
      // a long outage) are dropped, never written: the ring's contract
      // is the last 30 s only. Each series is also capped at the ring
      // size, newest first: the state.series ingress bypasses
      // sample()'s pending cap, so without this a single report could
      // write thousands of points.
      for (const [key, points] of Object.entries(series)) {
        series[key] = points
          .filter(([pt]) => pt >= t - 30)
          .sort((a, b) => a[0] - b[0])
          .slice(-400);
        if (!series[key].length) delete series[key];
      }
      this.seq = Math.max(this.seq + 1, Date.now());
      // The report node is written with set(), not update(): update()
      // merges, so a data field or series key the activity stopped
      // sending would linger in the stored node forever, presented as
      // current. set() makes each report the full snapshot the header
      // promises.
      await this._ackWithin(set(this.studentRef, {
        code: this.code, name: this.name, activity: this.activity,
        schema: this.schema, seq: this.seq, t, clientTs: Date.now(),
        serverTs: serverTimestamp(), connected: true, data, series,
      }));
      const paths = {};
      for (const [key, points] of Object.entries(series)) {
        const sent = (sentNow[key] ??= []);
        for (const [pt, v] of points) {
          const pointKey = String(Math.round(pt * 1000));
          paths[`rooms/${this.room}/history/${this.uid}/${key}/${pointKey}`] = [pt, v];
          sent.push({ key: pointKey, t: pt });
        }
      }
      // Prune every tracked series, including quiet ones, and remove
      // ALL expired entries rather than stopping at the first fresh
      // head: point order inside a series is not guaranteed.
      const adoptedExpired = this._adoptedAt > 0 &&
        Date.now() - this._adoptedAt > 30000;
      // A point key this very report is rewriting is never pruned in
      // the same update: the prune null would land after the append
      // in the paths object and delete the live point just written.
      const sentKeys = {};
      for (const [key, sent] of Object.entries(sentNow)) {
        sentKeys[key] = new Set(sent.map((e) => e.key));
      }
      for (const [key, sent] of Object.entries(this.historyKeys)) {
        const adopted = this._adopted.get(key);
        const keep = [];
        for (const e of sent) {
          if (!sentKeys[key]?.has(e.key) &&
              (e.t < t - 30 || (adoptedExpired && adopted?.has(e.key)))) {
            (prunes[key] ??= []).push(e.key);
          } else keep.push(e);
        }
        // Cap total ring size per series at 400, oldest first.
        const merged = [...keep].sort((a, b) => a.t - b.t);
        while (merged.length + (sentNow[key]?.length || 0) > 400 && merged.length) {
          // Cap eviction obeys the same rule as the expiry prune: a
          // key this report just wrote is never pruned by it (the
          // prune null would overwrite the append in paths). If only
          // just-written entries remain, the series exceeds the cap
          // for this cycle; the age prune resolves it next cycle.
          const i = merged.findIndex((e) => !sentKeys[key]?.has(e.key));
          if (i === -1) break;
          (prunes[key] ??= []).push(merged.splice(i, 1)[0].key);
        }
        keeps.set(key, merged);
      }
      for (const [key, keys] of Object.entries(prunes)) {
        for (const pointKey of keys) {
          paths[`rooms/${this.room}/history/${this.uid}/${key}/${pointKey}`] = null;
        }
      }
      let historyOk = true;
      if (Object.keys(paths).length) {
        try {
          // Connection dropped between the report set() and the
          // history update: do not queue the update in the SDK
          // (round 19 offline gate).
          if (this._connected === false) {
            throw Object.assign(new Error("offline before history update"),
              { code: "offline" });
          }
          await this._ackWithin(update(ref(this.db), paths));
        } catch {
          // History failure is decoupled from the report loop
          // (round 22): the report node above already landed, so
          // this tick counts as success — no failure backoff, no
          // false NOT REPORTING — while the points re-queue locally
          // and the ring is re-adopted before the next report, so
          // an unindexed over-cap ring gets pruned instead of
          // rejecting every history update forever.
          historyOk = false;
          for (const [key, points] of Object.entries(series)) {
            this.pending[key] =
              [...points, ...(this.pending[key] || [])].slice(-600);
          }
          this._adoptFailed = true;
          this._lastAdoptTry = 0;   // retry adoption next report
        }
      }
      if (!historyOk) {
        this.failures = 0;
        if (!this._disconnectArmed) {
          this._disconnectArmed = true;
          onDisconnect(this.studentRef).update({ connected: false }).catch(() => {});
        }
        return true;
      }
      // Writes landed: commit the index.
      for (const [key, keep] of keeps) this.historyKeys[key] = keep;
      for (const [key, sent] of Object.entries(sentNow)) {
        // Replace, never duplicate: an index entry whose key this
        // report just rewrote (e.g. an adopted entry kept by the
        // sentKeys prune guard) is superseded by the live entry.
        const keys = sentKeys[key];
        const arr = (this.historyKeys[key] ??= [])
          .filter((e) => !keys.has(e.key));
        arr.push(...sent);
        arr.sort((a, b) => a.t - b.t);
        this.historyKeys[key] = arr;
      }
      for (const [key, keys] of Object.entries(prunes)) {
        const adopted = this._adopted.get(key);
        if (adopted) for (const k of keys) adopted.delete(k);
      }
      // A live point written over an adopted point's key REPLACES it:
      // the value at that key is now this session's, governed by the
      // activity-age rule. Unmark the key, or the adopted wall-age
      // expiry would delete the live point early.
      for (const [key, sent] of Object.entries(sentNow)) {
        const adopted = this._adopted.get(key);
        if (adopted) for (const e of sent) adopted.delete(e.key);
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
      // Keep the points for the next report; only latest data
      // matters. On an ack timeout the writes may still land from
      // the SDK queue — re-sending the same points under the same
      // ring keys is idempotent, and the newer report node queued
      // after the stale one wins by write order.
      for (const [key, points] of Object.entries(series)) {
        this.pending[key] = [...points, ...(this.pending[key] || [])].slice(-600);
      }
      this.failures += 1;
      return false;
    }
  }

}
