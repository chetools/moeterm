
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
         setPersistence, browserLocalPersistence, browserSessionPersistence }
  from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getDatabase, ref, onChildAdded, onChildChanged, onChildRemoved,
         onValue, get, update }
  from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { firebaseApp, projectorApp, normalizeName, validName, cleanName } from "../firebase-reporter.js";
import { DEFAULT_ROOM } from "../firebase-config.js";
// PI core loaded defensively (audit M3): a partial deploy must not
// kill the whole console; the PI panel disables itself on failure.
const PI_PHASES = ["experiment", "submit", "reveal", "rematch"];
let piCore = null;
try { piCore = await import("../pi-tuning-core.js"); } catch { piCore = null; }
const piTransitionLegal = piCore?.piTransitionLegal ?? (() => false);
const evaluateTuning = piCore?.evaluateTuning ?? (() => null);
const rankSubmissions = piCore?.rankSubmissions ??
  (() => ({ ranked: [], excluded: [] }));
const buildPiSnapshot = piCore?.buildPiSnapshot ?? null;
const validTuning = piCore?.validTuning ?? (() => false);
const AUTOTUNE = piCore?.AUTOTUNE ?? { kc: 1.9, tauI: 9 };

const params = new URLSearchParams(location.search);
const room = params.get("room") || DEFAULT_ROOM;
// Test mode (?test=10|25|50, any count 1-60): the same page, same
// rendering code, seeded with fake students and NO database access,
// so the teacher can preview the walls at class size before the
// workshop. Inert unless the parameter is present and valid.
const testCount = (() => {
  const raw = (params.get("test") || "").trim();
  if (!/^\d+$/.test(raw)) return 0;   // whole-string: "10abc" is not 10
  const n = parseInt(raw, 10);
  return n >= 1 && n <= 60 ? n : 0;
})();
const TEST = testCount > 0;
// Projector mode (?projector=1): lands on the Live Board (below);
// toolbar and danger controls hidden (CSS), Activities unreachable,
// Roll Call/Awards tabs still work.
const PROJECTOR = params.get("projector") === "1";
// Projector VIEW (user 2026-12-28): the teacher's own laptop drives
// the projector, so the console is the single home — WALL is an
// in-session presentation toggle (same tab, same sign-in), NOT the
// confined ?projector=1 mode. wallView() is the DISPLAY predicate
// (hidden controls/codes, wall typography, auto-fit, auto-switch
// to Awards). Every action-blocking guard stays keyed on PROJECTOR
// alone, so in WALL auto-end, snapshot, and latches keep running.
let WALL = false;
const wallView = () => PROJECTOR || WALL;
if (PROJECTOR) {
  document.body.classList.add("projector");
  // F09: wall framing, not instructor-console framing, and no
  // Teacher console / Sign out buttons on the wall (CSS above
  // also hides them; hidden keeps them out of tab order).
  document.getElementById("mastheadTagline").textContent =
    "Projector — Live Board · Chemical Engineering Workshop";
  document.title = "MoeTerm Roster — Projector Live Board";
  document.getElementById("projectorSignOut").hidden = true;
  document.getElementById("teacherConsoleBtn").hidden = true;
  // Roll call on the wall is read-only (round 7): no rename/delete.
  const hint = document.getElementById("rollcallHint");
  if (hint) hint.textContent =
    "Registered students (read-only on the projector).";
}
document.getElementById("roomChip").textContent = `Room · ${room}`;
// Console load watchdog (round 23): retire the classic-script timer
// once the console is known to work — auth state delivered and any
// grant check settled, or test mode seeded — and clear a timeout
// diagnostic it already showed, so a slow-but-successful load
// recovers instead of staying alarmed.
function clearConsoleLoadWatchdog() {
  window.__moetermConsoleReady = true;
  clearTimeout(window.__moetermConsoleTimer);
  const reloadBtn = document.getElementById("consoleReloadBtn");
  if (reloadBtn) reloadBtn.hidden = true;
  const error = document.getElementById("loginError");
  if (error && error.dataset.keep === "load-timeout") {
    delete error.dataset.keep;
    error.textContent = "";
  }
}
// Projector session is CONFINED (round 12): the wall runs under a
// named Firebase app instance (projectorApp), whose Auth session
// is stored separately from the console's default app. Signing in
// or out on the projector therefore never adopts or ends the
// instructor console's session when both windows share one
// browser profile — previously the wall inherited the console
// session and its Sign out signed the console out too, killing
// auto-end/snapshot mid-heat. The price: the projector signs in
// once per browser session (session persistence below).
const appInstance = PROJECTOR ? projectorApp() : firebaseApp();
const db = getDatabase(appInstance);
const students = new Map();  // uid -> latest report
const roster = new Map();    // uid -> { name, normalized, code, joinedAt }
let config = {};
// One mutating console action at a time (round 11). The per-action
// flags below only stopped double-clicks of the SAME button; End
// could race Void/Reset, Arm could race a heat write, Delete could
// race a snapshot, and so on — each pair a different stale-state
// bug. Every mutating handler now takes this lock for its whole
// duration (staged actions included, so auto-end cannot fire
// under an open dialog) and releases it in a finally. Read-only
// view/zoom changes are not actions and stay available. Rename is
// exempt (round 14): its inline editor holds no lock, so auto-end
// proceeds while a rename is open or saving.
let consoleActionInFlight = null;   // action name, or null
let consoleActionSince = 0;         // Date.now() the lock was taken
let consoleListenSince = 0;         // Date.now() listen() started
// MT-003 FORK-5 [5B] true zero-blocking-dialog: no two-step bar, no reset
// panel, no backdrop/inert, no native dialog anywhere. Actions
// execute immediately and offer in-place Undo in this bar
// (snapshot restore, Firebase writes included where feasible);
// actions that are pending/staged (Reset, sign-out, a depleted
// auto-end) show Cancel here while they wait, then execute.
// One bar at a time: a new offer replaces the old one, whose
// Undo/Cancel then expires. The bar never steals focus and
// never blocks timers or Firebase callbacks. Undo offers are
// hidden while the wall/projector view is up (the class must
// not see teacher controls) but stay live until their timeout;
// returning to the console re-shows a still-live offer. Staged
// Cancel bars stay visible on the wall: the teacher driving the
// projector is the one who must be able to cancel.
let undoBarState = null;
function hideUndoBar() {
  if (undoBarState?.timer) clearInterval(undoBarState.timer);
  const replaced = undoBarState;
  undoBarState = null;
  if (replaced?.kind === "staged" && replaced.onReplace)
    replaced.onReplace();
  const bar = document.getElementById("undoBar");
  if (bar) bar.hidden = true;
}
function renderUndoBar() {
  const bar = document.getElementById("undoBar");
  if (!bar || !undoBarState) return;
  bar.hidden = undoBarState.kind === "undo" && wallView();
}
function showUndoBar(message, onUndo, opts = {}) {
  hideUndoBar();
  const timeoutMs = opts.timeoutMs ?? 30000;
  const deadline = Date.now() + timeoutMs;
  const state = { kind: "undo", timer: null,
    onAction: onUndo, onCancel: null };
  undoBarState = state;
  const msg = document.getElementById("undoBarMsg");
  const actionBtn = document.getElementById("undoBarAction");
  const cancelBtn = document.getElementById("undoBarCancel");
  actionBtn.textContent = opts.actionLabel || "Undo";
  actionBtn.hidden = !onUndo;
  cancelBtn.textContent = "Dismiss";
  const tick = () => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    msg.textContent = onUndo
      ? `${message} Undo is available for ${left} s.`
      : message;
    if (left <= 0) hideUndoBar();
  };
  tick();
  if (onUndo) state.timer = setInterval(tick, 500);
  renderUndoBar();
  return state;
}
function showStagedBar(message, delayMs, onExecute, opts = {}) {
  hideUndoBar();
  const deadline = Date.now() + delayMs;
  const state = { kind: "staged", timer: null,
    onAction: null, onCancel: opts.onCancel || null,
    onReplace: opts.onReplace || null };
  undoBarState = state;
  const msg = document.getElementById("undoBarMsg");
  const actionBtn = document.getElementById("undoBarAction");
  const cancelBtn = document.getElementById("undoBarCancel");
  actionBtn.textContent = opts.actionLabel || "Do it now";
  actionBtn.hidden = false;
  cancelBtn.textContent = "Cancel";
  let done = false;
  const finish = (execute) => {
    if (done) return;
    done = true;
    const onCancel = state.onCancel;
    state.onReplace = null;
    hideUndoBar();
    if (execute) onExecute();
    else if (onCancel) onCancel();
  };
  state.onAction = () => finish(true);
  state.onCancel = () => finish(false);
  const tick = () => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    msg.textContent = `${message} (${left} s — Cancel stops it.)`;
    if (left <= 0) finish(true);
  };
  tick();
  state.timer = setInterval(tick, 250);
  renderUndoBar();
  return state;
}
document.getElementById("undoBarAction").onclick = async () => {
  const state = undoBarState;
  if (!state?.onAction) return;
  const fn = state.onAction;
  if (state.kind === "undo") hideUndoBar();
  try { await fn(); }
  catch (err) { showActionError(err); }
};
document.getElementById("undoBarCancel").onclick = () => {
  const state = undoBarState;
  if (!state) return;
  if (state.kind === "staged" && state.onCancel) state.onCancel();
  else hideUndoBar();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && undoBarState &&
      !document.getElementById("undoBar").hidden) {
    document.getElementById("undoBarCancel").click();
  }
});
document.addEventListener("pointerdown", (e) => {
  const bar = document.getElementById("undoBar");
  if (undoBarState && undoBarState.kind === "undo" && bar &&
      !bar.hidden && !bar.contains(e.target)) {
    hideUndoBar();
  }
});
const CONFIG_UNDO_FIELDS = ["roundState", "activeActivity", "heat",
  "roundId", "startAt", "armId", "stepDelay", "disturbances",
  "finalBoss", "competitorKc", "competitorTauI", "competitorName",
  "endKind", "joining", "admitSlots"];
const captureConfigSnapshot = () => Object.fromEntries(
  CONFIG_UNDO_FIELDS.map((k) => [k, config[k] ?? null]));
async function restoreConfigSnapshot(snap) {
  await writeConfig({ ...snap });
  updateActivityStates();
  render();
}
const armedUndoPatch = (snap) => ({
  roundState: "armed", activeActivity: snap.activeActivity,
  heat: snap.heat, roundId: null, startAt: null, armId: null,
  stepDelay: null, disturbances: null, finalBoss: false,
  competitorKc: null, competitorTauI: null, competitorName: null,
  endKind: null });
// Final-report settle before a snapshot rebuild (round 19).
// MT-003: no dialog ever froze callbacks, so there is no queued
// backlog to drain; a short settle still lets final reports
// already in flight land before a snapshot rebuild reads them.
async function waitForQueuedReports() {
  await new Promise((r) => setTimeout(r, 300));
}
const renameEditing = new Set();    // uids with the inline editor open
const renameSaving = new Set();     // uids with a rename write in flight
const consoleBusy = () => consoleActionInFlight !== null;
// Toolbar state gate (round 27): listen() unhides the console
// before the roster/config/results listeners deliver, and every
// toolbar guard reads those local maps — pre-load, Open joining
// saw an empty config (no live-heat prompt during a leftover
// heat) and Reset counts counted "0 students, 0 results"
// before fresh-reading and deleting the real previous session.
// Joining/reset/toolbar actions therefore stay disabled (and
// their handlers refuse) until all three listeners have
// delivered once. Test mode seeds its state synchronously, so
// it is loaded by construction. Sign out is deliberately NOT
// gated: it is the escape hatch if state never loads.
const consoleStateLoaded = () => TEST ||
  (rosterLoaded && configLoadedOnce && resultsLoadedOnce);
// Local refusal (round 47): nothing was sent, so showActionError
// must print the message verbatim, never the "may or may not have
// landed" suffix reserved for writes that actually went out.
const localRefusal = (msg) => Object.assign(new Error(msg),
  { notSent: true });
const consoleStateGateError = (what) => Object.assign(new Error(
  `${what} NOT applied: the console is still loading the room ` +
  `state (roster, config, and results must all arrive first, ` +
  `so guards and counts judge the real room, not an empty ` +
  `local copy). Wait for "Loading room state…" to clear, then ` +
  `try again.`), { notSent: true });
// No dead buttons (2026-12-28, user: Reset room click did
// NOTHING — no dialog). Root cause reproduced: a gated button
// was `disabled`, and a disabled button fires no click, so the
// explanatory handler behind it could never run. Two states do
// this: (1) the round-27 loading gate — if one of roster/config/
// results never delivers (listener stall/denied), Reset/Open/
// Export stay disabled forever with only a hover tooltip; (2)
// the console-action lock — while any action runs (auto-end
// snapshot, a slow export read), every other button is disabled
// and clicks vanish. Fix: gated console buttons are
// aria-disabled + .gate-disabled (same geometry/colours as
// :disabled), never `disabled`, and a capture-phase interceptor
// turns a click into the exact reason on the action line —
// which action is holding the lock and for how long, or which
// room-state pieces have not loaded and for how long. The action
// itself still cannot run: handlers re-check every guard, and
// the interceptor stops the click before any handler.
// verify/button_clickthrough_check.py clicks every console
// button through the UI and asserts a visible effect or a
// visible reason, never silence.
function gateButton(btn, reason, kind = null) {
  if (!btn) return;
  btn.disabled = false;
  if (reason) {
    if (btn.dataset.gateTitle === undefined)
      btn.dataset.gateTitle = btn.title || "";
    btn.classList.add("gate-disabled");
    btn.setAttribute("aria-disabled", "true");
    btn.dataset.gateReason = reason;
    if (kind) btn.dataset.gateKind = kind;
    else delete btn.dataset.gateKind;
    btn.title = reason === "busy" || reason === "loading"
      ? "Unavailable right now — click for why" : reason;
  } else {
    btn.classList.remove("gate-disabled");
    btn.removeAttribute("aria-disabled");
    delete btn.dataset.gateReason;
    delete btn.dataset.gateKind;
    if (btn.dataset.gateTitle !== undefined) {
      btn.title = btn.dataset.gateTitle;
      delete btn.dataset.gateTitle;
    }
  }
}
const gateLabel = (btn) =>
  ((btn.textContent || btn.id || "That button").trim()
    .replace(/\s+/g, " ").split("·")[0].trim().slice(0, 42)) ||
  "That button";
function gateReasonNow(btn) {
  const label = gateLabel(btn);
  if (btn.dataset.gateKind === "busy" && consoleBusy()) {
    const secs = Math.max(0,
      Math.round((Date.now() - consoleActionSince) / 1000));
    return `${label} NOT applied: "${consoleActionInFlight}" is ` +
      `still in progress (${secs}s) — one console action at a ` +
      `time, so nothing was sent. Wait for it to finish, then ` +
      `press ${label} again.` +
      (secs >= 20
        ? " If it never finishes, reload this page — the room " +
          "state itself is in the database, not this tab."
        : "");
  }
  if (btn.dataset.gateKind === "loading" && !consoleStateLoaded()) {
    const missing = [
      rosterLoaded ? null : "roster",
      configLoadedOnce ? null : "config",
      resultsLoadedOnce ? null : "results",
    ].filter(Boolean).join(", ");
    const secs = consoleListenSince
      ? Math.round((Date.now() - consoleListenSince) / 1000) : 0;
    return `${label} NOT applied: the console is still loading ` +
      `the room state — ${missing} has not arrived yet` +
      (secs ? ` (${secs}s)` : "") +
      `, so guards and counts would judge an empty local copy ` +
      `instead of the real room. Nothing was sent.` +
      (secs >= 10
        ? " It should have loaded by now: check the connection " +
          "pill, then reload this page. Sign out stays available."
        : " Wait for \"Loading room state…\" to clear, then " +
          `press ${label} again.`);
  }
  return btn.dataset.gateReason ||
    `${label} is unavailable in the current state.`;
}
document.addEventListener("click", (e) => {
  const btn = e.target.closest?.("button.gate-disabled");
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  // MT-002: a repeat click on an action already in its intended
  // state (already armed, countdown running, or the same Arm/Start
  // still in flight from the first click) is an idempotent no-op,
  // not a failure — neutral notice, never a "NOT applied" banner
  // claiming the thing that just worked did not happen.
  const label = gateLabel(btn);
  const sameAction = consoleBusy() &&
    ((label === "Arm" || label === "Armed") &&
      consoleActionInFlight === "Arm" ||
     label === "Start round" && consoleActionInFlight === "Start");
  if (btn.dataset.gateKind === "idempotent" || sameAction) {
    showActionNotice(sameAction
      ? `${consoleActionInFlight} is already in progress — ` +
        `nothing else was sent.`
      : btn.dataset.gateReason);
    return;
  }
  showActionError(localRefusal(gateReasonNow(btn)));
}, true);
// Projector/Export/Reset have no mode-specific disabling of
// their own; renderJoinState owns the joining three.
function refreshToolbarGate() {
  const loaded = consoleStateLoaded();
  for (const id of ["projectorBtn", "exportBtn", "resetBtn"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    // Reset exempt from the busy gate: opening its panel takes no
    // lock (only "Reset everything" does, and that click explains
    // the holder). Gating the opener raced refresh timing and
    // could leave the reset button unreachable (2026-12-28).
    const busyGate = id !== "resetBtn" && consoleBusy();
    gateButton(el,
      !loaded ? "loading" : busyGate ? "busy" : null,
      !loaded ? "loading" : busyGate ? "busy" : null);
  }
}
function refreshConsoleActionControls() {
  const busy = consoleBusy();
  // Sign out is gated only by the lock (never by loading — it is
  // the escape hatch), and even then a click explains itself.
  gateButton(document.getElementById("signOutBtn"),
    busy ? "busy" : null, busy ? "busy" : null);
  const loginBtn = document.getElementById("loginBtn");
  if (loginBtn) gateButton(loginBtn, busy ? "busy" : null, busy ? "busy" : null);
  refreshToolbarGate();
  for (const btn of document.querySelectorAll(
      ".roster-row button, #snapshotError button, #leftoverBanner button, " +
      "#testBar button")) {
    // Rename editor buttons stay live under the lock (round 14):
    // a rename in progress must not be frozen by auto-end, and
    // auto-end must not wait on a rename.
    if (btn.closest(".rename-editor")) continue;
    if (btn.dataset.act === "rename" &&
        renameEditing.has(btn.closest(".roster-row")?.dataset.uid)) {
      gateButton(btn,
        "Rename NOT applied: the rename editor for this student " +
        "is already open — save or cancel it first.");
      continue;
    }
    gateButton(btn, busy ? "busy" : null, busy ? "busy" : null);
  }
  renderJoinState();   // joining buttons gate on busy/loading/mode
  updateActivityStates();
  renderAwards();   // void/export buttons follow the lock too
}
function beginConsoleAction(name, { quiet = false } = {}) {
  if (consoleActionInFlight) {
    if (!quiet) showActionError(localRefusal(
      `${consoleActionInFlight} is still in progress — wait for it ` +
      `to finish before starting ${name}`));
    return false;
  }
  consoleActionInFlight = name;
  consoleActionSince = Date.now();
  try {
    refreshConsoleActionControls();
  } catch (err) {
    // A render throw here used to strand the lock forever: every
    // button stayed disabled and every click did nothing, with
    // the error only in the dev console. Release and say so.
    consoleActionInFlight = null;
    showActionError(localRefusal(
      `${name} NOT applied: refreshing the console controls ` +
      `failed (${err?.message || err}). Nothing was sent — ` +
      `reload this page, then try again.`));
    return false;
  }
  return true;
}
function endConsoleAction(name) {
  if (consoleActionInFlight !== name) return;
  consoleActionInFlight = null;
  try { refreshConsoleActionControls(); }
  catch (err) {
    showActionError(localRefusal(
      `Console controls failed to refresh after ${name} ` +
      `(${err?.message || err}) — reload this page before the ` +
      `next action so button states judge current state.`));
  }
}
// Wrapper for the async action functions: lock, run, always unlock.
// An uncaught throw inside an action surfaces on the action line:
// a click must never end in silence (dev-console pageerror only).
async function withConsoleAction(name, fn) {
  if (!beginConsoleAction(name)) return undefined;
  try { return await fn(); }
  catch (err) {
    if (!err?.notSent) {
      showActionError(localRefusal(
        `${name} failed (${err?.code || err?.message || err}). ` +
        `Check the current state before retrying — part of it ` +
        `may have landed.`));
    } else showActionError(err);
    return undefined;
  }
  finally { endConsoleAction(name); }
}

const historyParam = parseFloat(params.get("history"));
const HISTORY_SECONDS =
  Number.isFinite(historyParam) && historyParam > 0 ? historyParam : 30;
const HISTORY_KEY = `moeterm:history:${room}`;
let history = {};
// Seeded to now, not 0: the restore below merges through
// mergePoints, whose throttled save would otherwise fire on the
// FIRST restored student and overwrite the saved entry with a
// first-student-only snapshot before the loop finishes.
let lastSave = Date.now();
const restoredUids = new Set();  // uids whose points came from the cache restore
let rosterLoaded = false;        // the roster listener has delivered at least once
let recoveryDone = false;        // the startup history recovery has resolved
const recoveryUids = new Set();  // uids present in the recovery snapshot
function saveHistoryCache() {
  lastSave = Date.now();
  try {
    localStorage.setItem(HISTORY_KEY,
      JSON.stringify({ savedAt: Date.now(), students: history }));
  } catch {}
}
try {
  const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || "null");
  if (saved && Date.now() - saved.savedAt < 10 * 60_000) {
    // Restore THROUGH mergePoints, never by direct assignment: the
    // saved entry is stored data like any other, and mergePoints is
    // the one ingress that normalises every point to a [number,
    // number] pair and drops anything else. A malformed saved series
    // (corrupt write, hand-edited cache, a shape from another build)
    // assigned verbatim would throw inside the render path on every
    // render until the cache was cleared.
    for (const [uid, series] of Object.entries(saved.students || {})) {
      restoredUids.add(uid);
      mergePoints(uid, series);
    }
  }
} catch {}
const sparkChoice = new Map();
// Replay traces: full-round accumulation from reported series
// (pv/sp/cmd/stem), keyed uid -> Map(t10 -> [t,pv,sp,cmd,stem]).
// The sparkline history above is a 30 s ring; replay needs the
// whole round, so traces accumulate separately, bounded at
// 900 points/student (75 s at 10 Hz = 750) and downsampled to
// 2 Hz at snapshot (~150 points, ~4 KB/student-round).
const traceStore = new Map();
function accumulateTrace(uid, batches, restart) {
  if (restart) traceStore.delete(uid);
  const cols = { pv: 1, sp: 2, cmd: 3, stem: 4, temp: 3, tempSp: 4,
    pvTop: 1, spTop: 2, pvBot: 3, spBot: 4 }; // Unit 300: [t,top,spTop,bot,spBot]
  let touched = false;
  for (const [key, pts] of batches) {
    const col = cols[key]; if (!col) continue;
    let m = traceStore.get(uid);
    if (!m) { m = new Map(); traceStore.set(uid, m); }
    for (const [t, v] of pts) {
      if (t < 0 || t > 400) continue; // 360 s step test included
      const k = Math.round(t * 10);
      const row = m.get(k) || [k / 10, null, null, null, null];
      row[col] = +v.toFixed(1); m.set(k, row); touched = true;
    }
    while (m.size > 1400) m.delete(m.keys().next().value); // 130 s @10 Hz
  }
  return touched;
}
function downsampleTrace(uid) {
  const m = traceStore.get(uid);
  const src = m ? [...m.values()].sort((a, b) => a[0] - b[0])
    : (history[uid]?.pv || []).map(([t, pv]) => [t, pv, null, null, null]);
  const out = []; let lastT = -Infinity;
  for (const row of src) {
    if (row[1] === null || row[1] === undefined) continue;
    if (row[0] - lastT < 0.45 && out.length) continue;
    out.push([+row[0].toFixed(1), row[1], row[2] ?? row[1],
              row[3] ?? row[4] ?? 0, row[4] ?? row[3] ?? 0]);
    lastT = row[0];
    if (out.length >= 300) break; // 130 s @2 Hz = 260 pts
  }
  return out.length >= 2 ? out : null;
}   // uid -> series the card is showing
// A departed student's local history dies with their roster entry
// (mirroring the database delete): retained points would otherwise
// be re-persisted to the cache by the next save and could surface as
// a stale sparkline if the same laptop (same uid) re-registers
// before any new series point is sampled. Called from the roster
// listener AND at the end of the startup history recovery, because
// the two race: whichever runs last must leave local history
// consistent with the roster.
function purgeDepartedHistory() {
  let removed = false;
  for (const uid of Object.keys(history)) {
    if (!roster.has(uid)) { delete history[uid]; sparkChoice.delete(uid); traceStore.delete(uid); removed = true; }
  }
  // The purge must be durable: the cache is the only other copy, and
  // leaving it stale lets a reload resurrect the departed points.
  if (removed) saveHistoryCache();
}
// Points imported by the cache restore trace to the registration
// that was live when they were saved. If the startup recovery's
// database snapshot has no ring for such a uid, that registration is
// gone (deleted or reset while this console was closed) and the
// restored points are a previous session's: drop them. Runs once
// both the roster and the recovery have landed, from whichever of
// the two arrives second.
function reconcileRestored() {
  if (!rosterLoaded || !recoveryDone || !restoredUids.size) return;
  let removed = false;
  for (const uid of restoredUids) {
    if (!recoveryUids.has(uid) && history[uid]) {
      delete history[uid]; sparkChoice.delete(uid); removed = true;
    }
  }
  restoredUids.clear();
  if (removed) saveHistoryCache();
}
function mergePoints(uid, series) {
  const stored = history[uid] ??= Object.create(null);
  const batches = [];
  for (const [key, raw] of Object.entries(series || {})) {
    const points = (Array.isArray(raw) ? raw : Object.values(raw || {}))
      .map((p) => Array.isArray(p) ? p : [p?.[0] ?? p?.["0"], p?.[1] ?? p?.["1"]])
      // Numbers only, no coercion: +null, +"" and +true are all
      // finite, so a unary-plus test would fabricate points (a null
      // time becoming t = 0) out of malformed saved data instead of
      // dropping it as this ingress promises.
      .filter(([t, v]) => typeof t === "number" && typeof v === "number" &&
        Number.isFinite(t) && Number.isFinite(v));
    // Bound ingress per series before any merging: a forged or
    // runaway batch cannot make the console sort/store unbounded
    // points (30 s at 10 Hz is 300; 600 is generous headroom).
    if (points.length) {
      points.sort((a, b) => a[0] - b[0]);
      batches.push([key, points.slice(-600)]);
    }
  }
  if (!batches.length) return;
  let maxT = -Infinity;
  for (const [, pts] of batches) for (const [t] of pts) if (t > maxT) maxT = t;
  // Restart detection from the data itself, no clocks involved:
  // activity time restarts at 0 on every page load and only grows
  // within a session, so a batch whose newest point is well behind
  // the newest stored point belongs to a new session. The old
  // session's points are dropped instead of blended into the new
  // sparkline. This holds for live batches, the startup history
  // recovery, and the localStorage restore alike, in any arrival
  // order: whichever batch carries the smaller clock loses.
  let storedMax = -Infinity;
  for (const points of Object.values(stored)) {
    for (const [t] of points || []) if (t > storedMax) storedMax = t;
  }
  const traceRestart = Number.isFinite(storedMax) && maxT < storedMax - 2;
  if (traceRestart) {
    for (const key of Object.keys(stored)) delete stored[key];
  }
  accumulateTrace(uid, batches, traceRestart);
  for (const [key, points] of batches) {
    const byT = new Map(stored[key] || []);
    for (const [t, v] of points) byT.set(t, v);
    stored[key] = [...byT.entries()].sort((a, b) => a[0] - b[0]);
  }
  // Evict by the batch's clock, across every stored series: a series
  // the student stopped sending must age out too, not linger as a
  // selectable stale sparkline.
  for (const key of Object.keys(stored)) {
    stored[key] = stored[key].filter(([t]) => t >= maxT - HISTORY_SECONDS)
      .slice(-600);
    if (!stored[key].length) delete stored[key];
  }
  // Cumulative cap per student (round 8): the window eviction above
  // bounds age, not count — dense timestamps or many series keys
  // could still accumulate without limit in memory and in the
  // localStorage cache. Keep at most 6 series (newest activity
  // first) and 1800 points total, dropping the oldest points.
  const keysByNewest = Object.keys(stored).sort((a, b) =>
    (stored[b].at(-1)?.[0] ?? -Infinity) - (stored[a].at(-1)?.[0] ?? -Infinity));
  for (const key of keysByNewest.slice(6)) delete stored[key];
  let total = Object.values(stored).reduce((n, pts) => n + pts.length, 0);
  while (total > 1800) {
    let oldestKey = null, oldestT = Infinity;
    for (const [key, pts] of Object.entries(stored)) {
      if (pts.length && pts[0][0] < oldestT) { oldestT = pts[0][0]; oldestKey = key; }
    }
    if (!oldestKey) break;
    stored[oldestKey].shift();
    if (!stored[oldestKey].length) delete stored[oldestKey];
    total -= 1;
  }
  if (Date.now() - lastSave > 1000) saveHistoryCache();
}

const fmt = (v) => typeof v === "number"
  ? (Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : (+v.toFixed(1)).toString())
  : String(v);
const displayCode = (code) =>
  code?.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : (code || "—");
// Projector wall never shows identity codes (round 35): students
// prove identity for re-admission by showing name + code, so a
// code readable on the wall verifies nobody. Every wall surface
// (roll call, board cards/details, awards, standings) omits it;
// the teacher console keeps it.
const codePrefix = (code) => wallView() ? "" : `${displayCode(code)} · `;
// Strict numeric test for config and report values that must be
// numbers: unary plus would fabricate 0 from "" and 1 from true
// (the same trap mergePoints documents for point ingress), so only
// a real number or a plain decimal string counts.
const strictNum = (x) => typeof x === "number" ? x
  : (typeof x === "string" && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(x.trim()) ? Number(x) : NaN);
// serverTs is stamped by Firebase's server; Date.now() is this laptop's
// clock. The offset between them is published at .info/serverTimeOffset;
// without it, a laptop clock a few seconds off makes every student read
// as not reporting (or keeps dead students green).
let serverOffset = 0;
let serverOffsetKnown = false;  // Start is blocked until this is true
// Latch clock gate (round 25): every console latch (overflow,
// finished, first-seen incl. _early arming, metric extremes) is
// permanent evidence judged against heatElapsedNow(), which is
// the raw laptop clock until the server offset lands. A takeover
// console loading mid-heat on a skewed laptop could arm _early
// and floor the whole class late/ineligible, or latch terminal/
// metric evidence on a clock that says the event could not have
// happened yet. So no latch is taken before the offset is known;
// the offset listener rescans everything on arrival, when the
// elapsed judgement is honest (a console that truly loaded after
// start+10 s then never arms _early). Test mode's local clock IS
// its clock, so it is exempt, like Start.
const latchClockReady = () => TEST || serverOffsetKnown;
// Console connectivity (round 9): .info/connected is the ONLY honest
// source for whether THIS console is talking to Firebase. Without
// it the board kept rendering cached reports with a fresh-looking
// "updated <now>" while the console was offline and every write
// was queueing. null = not yet known (never claim connected).
let consoleConnected = null;
// Roster cap 500 (user 2026-12-28, was 60): reconnect-duplicate
// headroom — a student who loses their browser profile returns as
// a new anonymous identity, so duplicates accumulate over a
// workshop. This is a circuit breaker against runaway
// accumulation/flooding, not a class-size limit. It only gates
// Open joining / Admit one; it does not stop joins while joining
// is already open. Firebase rules count caps were dropped
// 2026-12-28 (invalid numChildren); counter scheme backlogged.
const ROSTER_CAP = 500;
let consoleDisconnectedSince = null;
function renderConnectivity() {
  const pill = document.getElementById("connStatus");
  if (pill) {
    if (TEST) {
      pill.className = "status-pill admit";
      pill.textContent = "Connection: test mode";
    } else if (consoleConnected === null) {
      pill.className = "status-pill admit";
      pill.textContent = "Connection: checking…";
    } else if (consoleConnected) {
      pill.className = "status-pill open";
      pill.textContent = "Connection: connected";
    } else {
      const secs = consoleDisconnectedSince
        ? Math.max(0, Math.round((Date.now() - consoleDisconnectedSince) / 1000))
        : 0;
      pill.className = "status-pill closed";
      pill.textContent = `Connection: OFFLINE ${secs}s — may be stale`;
    }
  }
}
const connectivityPrefix = () => TEST ? ""
  : consoleConnected === false
    ? "OFFLINE — console disconnected, showing last known reports · "
    : consoleConnected === null ? "Connection checking… · " : "";
const isLive = (s) => s && s.connected !== false &&
  Date.now() + serverOffset - (s.serverTs || 0) <= 5000;

// Drawing cost grows with the point count, but the canvas is
// 190 px wide: beyond about two points per pixel column nothing
// more can be seen. A series is therefore split at its > 3 s gaps
// (the trend's break rule) and each stretch is thinned to its
// share of a ~400-point budget, keeping the stretch's first and
// last points and each bucket's extremes on the value coordinate,
// so the envelope and the value scale are unchanged and the line
// still breaks exactly where the original series gaps — never at
// a place thinning created. Every stretch keeps at least one
// point, and the shares and their rounding add at most one point
// per stretch, so the drawn total stays within the budget plus
// one point per stretch. XY pairs thin the same way but keep each
// bucket's extremes on both coordinates, since neither is time.
function thinSegments(points, limit = 400) {
  if (!points?.length) return [];
  const segments = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    if (points[i][0] - points[i - 1][0] > 3) segments.push([]);
    segments.at(-1).push(points[i]);
  }
  if (points.length <= limit) return segments;
  return segments.map((seg) => thinRun(seg,
    Math.max(1, Math.round(limit * seg.length / points.length))));
}
function thinRun(points, limit) {
  if (points.length <= limit) return points;
  if (limit <= 1) return [points[0]];
  if (limit === 2) return [points[0], points.at(-1)];
  if (limit === 3) {
    let far = 1;
    for (let i = 2; i < points.length - 1; i++) {
      if (Math.abs(points[i][1] - points[0][1]) >
          Math.abs(points[far][1] - points[0][1])) far = i;
    }
    return [points[0], points[far], points.at(-1)];
  }
  const keep = new Set([0, points.length - 1]);
  const buckets = Math.max(1, Math.floor((limit - 2) / 2));
  const size = Math.ceil(points.length / buckets);
  for (let b = 0; b < points.length; b += size) {
    let mn = b, mx = b;
    for (let i = b; i < Math.min(b + size, points.length); i++) {
      if (points[i][1] < points[mn][1]) mn = i;
      if (points[i][1] > points[mx][1]) mx = i;
    }
    keep.add(mn); keep.add(mx);
  }
  return [...keep].sort((a, b) => a - b).map((i) => points[i]);
}
function thinPairs(pairs, limit = 400) {
  if (!pairs || pairs.length <= limit) return pairs;
  const keep = new Set([0, pairs.length - 1]);
  const buckets = Math.max(1, Math.floor((limit - 2) / 4));
  const size = Math.ceil(pairs.length / buckets);
  for (let b = 0; b < pairs.length; b += size) {
    let mnX = b, mxX = b, mnY = b, mxY = b;
    for (let i = b; i < Math.min(b + size, pairs.length); i++) {
      if (pairs[i][0] < pairs[mnX][0]) mnX = i;
      if (pairs[i][0] > pairs[mxX][0]) mxX = i;
      if (pairs[i][1] < pairs[mnY][1]) mnY = i;
      if (pairs[i][1] > pairs[mxY][1]) mxY = i;
    }
    keep.add(mnX); keep.add(mxX); keep.add(mnY); keep.add(mxY);
  }
  return [...keep].sort((a, b) => a - b).map((i) => pairs[i]);
}

function sparkline(canvas, points, refValue, opts = {}) {
  const ctx = canvas.getContext("2d"), W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if (!points || points.length < 2) return;
  const values = points.map((p) => p[1]);
  const all = [...values, ...(opts.points2 || []).map((p) => p[1])];
  if (refValue != null) all.push(refValue);
  let lo = Math.min(...all), hi = Math.max(...all);
  if (hi - lo < 1) { hi += .5; lo -= .5; }
  // Fixed scale when configured (dual PV/SP: 0-100%): every card's
  // trend is comparable at wall distance; autoscaling made a 2%
  // wobble and a 40% excursion look identical.
  if (Array.isArray(opts.range) && opts.range[1] > opts.range[0]) {
    [lo, hi] = opts.range;
  }
  const t0 = points[0][0], t1 = points.at(-1)[0] || t0 + 1;
  const x = (t) => 1 + (t - t0) / Math.max(t1 - t0, .001) * (W - 2);
  const y = (v) => H - 5 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * (H - 10);
  if (refValue != null) {
    ctx.strokeStyle = "#333"; ctx.setLineDash([4, 3]); ctx.beginPath();
    ctx.moveTo(0, y(refValue)); ctx.lineTo(W, y(refValue)); ctx.stroke(); ctx.setLineDash([]);
  }
  // Both series share the primary series' time window and one value
  // scale, so a value and its target curve stay comparable.
  const draw = (pts, style, width) => {
    ctx.strokeStyle = style; ctx.lineWidth = width; ctx.beginPath();
    // One path per gap-free stretch: the line breaks exactly at
    // the original series' gaps, and thinning inside a stretch
    // never introduces a break of its own.
    for (const seg of thinSegments(pts)) {
      seg.forEach(([t, v], i) => {
        if (i === 0) ctx.moveTo(x(t), y(v)); else ctx.lineTo(x(t), y(v));
      });
    }
    ctx.stroke();
  };
  // Dual plot colours match the student screen: PV (primary series)
  // dark, SP (second series) red. Single-series plots keep the red
  // trace they have always had.
  draw(points, opts.points2 ? "#333333" : "#e00122", 2.5);
  if (opts.points2) draw(opts.points2, "#e00122", 2);
  if (opts.axis) {
    // Scale labels at the left edge, each on a translucent backdrop
    // so the line passing behind stays readable against the text.
    ctx.font = "8px sans-serif";
    const label = (txt, y) => {
      const w = ctx.measureText(txt).width;
      ctx.fillStyle = "rgba(255,255,255,.78)";
      ctx.fillRect(0, y - 7, w + 4, 9);
      ctx.fillStyle = "#666";
      ctx.fillText(txt, 2, y);
    };
    label(fmt(hi), 8);
    label(fmt(lo), H - 2);
  }
}

// XY plot: the primary series' values (y) against the second series'
// values (x), paired by equal activity time. No reference line: the
// reference belongs to the trend's value scale, not to this plane.
function xyPlot(canvas, pairs) {
  const ctx = canvas.getContext("2d"), W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if (!pairs || pairs.length < 2) return;
  const xs = pairs.map((p) => p[0]), ys = pairs.map((p) => p[1]);
  let xlo = Math.min(...xs), xhi = Math.max(...xs);
  let ylo = Math.min(...ys), yhi = Math.max(...ys);
  if (xhi - xlo < 1) { xhi += .5; xlo -= .5; }
  if (yhi - ylo < 1) { yhi += .5; ylo -= .5; }
  const x = (v) => 2 + (v - xlo) / (xhi - xlo) * (W - 4);
  const y = (v) => H - 3 - (v - ylo) / (yhi - ylo) * (H - 6);
  // The scales above come from the full pair set; only the
  // stroking and the dots use the thinned set.
  const drawn = thinPairs(pairs);
  ctx.strokeStyle = "#e00122"; ctx.lineWidth = 2; ctx.beginPath();
  drawn.forEach(([xv, yv], i) => {
    if (i === 0) ctx.moveTo(x(xv), y(yv)); else ctx.lineTo(x(xv), y(yv));
  });
  ctx.stroke();
  ctx.fillStyle = "#e00122";
  drawn.forEach(([xv, yv]) => {
    ctx.beginPath(); ctx.arc(x(xv), y(yv), 2, 0, Math.PI * 2); ctx.fill();
  });
}

function renderJoinState() {
  const mode = config.joining || "closed";
  const loaded = consoleStateLoaded();   // round 27 toolbar gate
  const pill = document.getElementById("joinStatus");
  pill.className = "status-pill " +
    (!loaded ? "closed" : mode === "open" ? "open" :
     mode === "admit-one" ? "admit" : "closed");
  pill.textContent = !loaded ? "Loading room state…"
    : mode === "open" ? "Joining open"
    : mode === "admit-one" ? `Admitting one (${config.admitSlots || 0} slot)`
    : "Roster locked";
  const rosterFull = roster.size >= ROSTER_CAP;
  // Gated, never disabled (no-dead-buttons): every state that
  // blocks a joining button names itself on click.
  const fullReason = `Joining NOT opened: roster is at the ` +
    `${ROSTER_CAP}-student cap. Delete stale registrations first.`;
  const openBtn = document.getElementById("openBtn");
  gateButton(openBtn,
    !loaded ? "loading" : consoleBusy() ? "busy"
    : mode === "open" ? "Open joining NOT applied: joining is " +
        "already open — students can register now. Lock roster " +
        "closes it."
    : rosterFull ? fullReason : null,
    !loaded ? "loading" : consoleBusy() ? "busy" : null);
  // Gated only while a slot is actually available; once the slot
  // is consumed the button re-arms a fresh admission.
  // Admit one is meaningless while joining is open — and clicking
  // it silently DOWNGRADED open joining to a single slot, closing
  // registration on students mid-claim (round 25). Gated in
  // open mode; setJoiningInner refuses it too (stale button state
  // or a second console must not downgrade either).
  const admitBtn = document.getElementById("admitBtn");
  gateButton(admitBtn,
    !loaded ? "loading" : consoleBusy() ? "busy"
    : mode === "open" ? "Admit one NOT applied: joining is " +
        "already open, and admitting one would close it to a " +
        "single slot. Lock the roster first if that is really " +
        "intended."
    : rosterFull ? fullReason
    : (mode === "admit-one" && (config.admitSlots || 0) > 0)
      ? "Admit one NOT applied: one admission slot is already " +
        "open and waiting to be used. It re-arms once a student " +
        "takes it."
      : null,
    !loaded ? "loading" : consoleBusy() ? "busy" : null);
  const lockBtn = document.getElementById("lockBtn");
  gateButton(lockBtn,
    !loaded ? "loading" : consoleBusy() ? "busy"
    : mode === "closed" ? "Lock roster NOT applied: the roster " +
        "is already locked — joining is closed."
    : null,
    !loaded ? "loading" : consoleBusy() ? "busy" : null);
}

function renderRoster() {
  const list = [...roster.entries()]
    .map(([uid, r]) => ({ uid, ...r }))
    .sort((a, b) => a.name.localeCompare(b.name));
  document.getElementById("rosterCount").textContent = list.length;
  const el = document.getElementById("rosterList");
  if (!list.length) {
    el.innerHTML =
      `<div class="empty">No students registered yet. Open joining and have the class
       choose their names at the MoeTerm start page.</div>`;
    return;
  }
  // Rows are reused by uid and only re-ordered (appendChild moves a row
  // without recreating it). Rebuilding rows on data events destroyed
  // Rename/Delete buttons between mousedown and mouseup and ate the
  // click; with reuse, a row's buttons survive every event except the
  // removal of that row's own student.
  const existing = new Map(
    [...el.querySelectorAll(".roster-row")].map((row) => [row.dataset.uid, row]));
  const ordered = [];
  el.querySelector(".empty")?.remove();
  for (const r of list) {
    let row = existing.get(r.uid);
    if (row) {
      existing.delete(r.uid);
    } else {
      row = document.createElement("div");
      row.className = "roster-row";
      row.dataset.uid = r.uid;
      row.innerHTML = `<span class="presence"></span>
        <div class="who"><div class="name"></div><div class="meta"></div>
          <div class="rename-editor" hidden>
            <input data-act="rename-input" maxlength="24"
              aria-label="New student name">
            <button type="button" data-act="rename-save">Save</button>
            <button type="button" data-act="rename-cancel">Cancel</button>
          </div></div>
        <button type="button" data-act="rename">Rename</button>
        <button type="button" class="danger" data-act="delete">Delete</button>`;
    }
    const live = isLive(students.get(r.uid));
    row.querySelector(".presence").classList.toggle("live", !!live);
    row.querySelector(".name").textContent = r.name;
    row.querySelector(".meta").textContent =
      `${codePrefix(r.code)}${live ? "reporting" : "not reporting"}` +
      (r.joinedAt ? ` · joined ${new Date(r.joinedAt).toLocaleTimeString()}` : "");
    row.querySelector('[data-act="rename"]').onclick = () => openRenameEditor(r.uid);
    row.querySelector('[data-act="delete"]').onclick = () => deleteStudent(r.uid);
    row.querySelector('[data-act="rename-save"]').onclick = () => saveRename(r.uid);
    row.querySelector('[data-act="rename-cancel"]').onclick = () => closeRenameEditor(r.uid);
    row.querySelector('[data-act="rename-input"]').onkeydown = (ev) => {
      if (ev.key === "Enter") saveRename(r.uid);
      else if (ev.key === "Escape") closeRenameEditor(r.uid);
    };
    const editing = renameEditing.has(r.uid);
    row.classList.toggle("editing", editing);
    row.querySelector(".rename-editor").hidden = !editing;
    gateButton(row.querySelector('[data-act="rename"]'),
      editing ? "Rename NOT applied: the rename editor for this " +
          "student is already open — save or cancel it first."
        : consoleBusy() ? "busy" : null,
      !editing && consoleBusy() ? "busy" : null);
    gateButton(row.querySelector('[data-act="delete"]'),
      consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
    ordered.push(row);
  }
  for (const row of existing.values()) row.remove();
  // Move only rows whose position actually changed: re-appending every
  // row on every event could still shift a row between the teacher's
  // mousedown and mouseup when the sort order changed.
  ordered.forEach((row, i) => {
    if (el.children[i] !== row) el.insertBefore(row, el.children[i] || null);
  });
  queueMicrotask(() => autoFitZoom());
}

// Cards are reused by uid across renders, as the roster rows are:
// a render updates only what changed. The plot is the expensive
// part (about 72% of a full render's script time, measured
// 2026-12-27), so it is redrawn only when a signature of everything
// it draws from changes; the detail line and the big number rebuild
// only on a changed signature too. A render in which nothing
// changed — the 2 s presence tick over an idle room — touches no
// canvas and rebuilds no card.
const boardCards = new Map();   // uid -> card record

function buildCard() {
  const el = document.createElement("div");
  el.className = "card";
  el.innerHTML = `<div class="rank"></div><div class="who">
    <div class="name"></div><div class="code"></div>
    <div class="trace"><canvas width="190" height="30"></canvas>
    <div class="barplot"><div class="track"><div class="fill"></div></div>
    <div class="ends"><span class="bmin"></span><span class="bmax"></span></div></div>
    <span class="trace-legend" hidden><span class="pv">— PV</span> ·
    <span class="sp">— SP</span></span></div>
    <div class="meta"></div></div>
    <div class="scorewrap"><div class="score"></div></div>`;
  // The card itself is NOT a button: role=button + aria-label on the
  // whole card suppresses its contents for screen readers (name,
  // status, score, detail line all hidden behind "X details").
  // Keyboard/SR access is a real Details button under the score
  // (2026-12-28: out of the name row, so the name gets the full
  // column width and wraps instead of ellipsising); mouse click
  // anywhere on the card still opens the detail.
  el.querySelector("canvas").setAttribute("aria-hidden", "true");
  el.querySelector(".barplot").setAttribute("aria-hidden", "true");
  el.querySelector(".trace-legend").setAttribute("aria-hidden", "true");
  const detailBtn = document.createElement("button");
  detailBtn.type = "button";
  detailBtn.type = "button";
  detailBtn.className = "card-detail";
  detailBtn.textContent = "Details";
  const nameEl = el.querySelector(".name");
  const nameSpan = document.createElement("span");
  nameSpan.className = "nm";
  nameEl.appendChild(nameSpan);
  const codeEl = el.querySelector(".code");
  el.querySelector(".scorewrap").appendChild(detailBtn);
  return { el, rankEl: el.querySelector(".rank"), nameEl, nameSpan, codeEl,
    canvas: el.querySelector("canvas"), bar: el.querySelector(".barplot"),
    legend: el.querySelector(".trace-legend"),
    fill: el.querySelector(".fill"), bmin: el.querySelector(".bmin"),
    bmax: el.querySelector(".bmax"), meta: el.querySelector(".meta"),
    scoreEl: el.querySelector(".score"), detailBtn,
    headSig: null, plotSig: null, metaSig: null, scoreSig: null };
}

// A series' signature is the series itself, serialised: the plot
// is redrawn exactly when the points change. Any shorter summary
// (length, ends, coordinate sums) aliases — an interior value swap
// under existing timestamps, which mergePoints performs when a
// batch re-sends a timestamp with a corrected value, preserves
// every such summary while changing the line, and a time
// redistribution preserving the sums moves the gap breaks. The
// serialisation is linear in the point count, the same order as
// the render's other per-series work, and stored series are
// window-bounded.
function seriesSig(points) {
  return points?.length ? JSON.stringify(points) : "";
}

// Plot selection (config.plot): an unknown or absent value, and
// any plot whose inputs are missing, falls back to the trend.
function drawCardPlot(rec, plotType, pts, pts2, ref, lo, hi, v, range = null) {
  const { canvas, bar, fill, bmin, bmax, legend } = rec;
  // Tiny PV/SP legend beside the trace, dual plot only (2026-12-28:
  // unlabelled traces read as stray rules on the live board).
  if (legend) legend.hidden = plotType !== "dual";
  let drewBar = false;
  if (plotType === "bar" && Number.isFinite(lo) && Number.isFinite(hi) &&
      hi > lo && Number.isFinite(v)) {
    bar.style.display = "flex";
    canvas.style.display = "none";
    fill.style.width =
      `${Math.min(100, Math.max(0, (v - lo) / (hi - lo) * 100))}%`;
    bmin.textContent = fmt(lo);
    bmax.textContent = fmt(hi);
    drewBar = true;
  }
  if (!drewBar) {
    bar.style.display = "none";
    canvas.style.display = "";
    if (plotType === "xy" && pts && pts2?.length) {
      const byT = new Map();
      pts2.forEach(([t, val]) => byT.set(t, val));
      const pairs = pts.filter(([t]) => byT.has(t))
        .map(([t, val]) => [byT.get(t), val]);
      if (pairs.length >= 2) xyPlot(canvas, pairs);
      else sparkline(canvas, pts, ref);
    } else if (plotType === "dual") {
      sparkline(canvas, pts, ref, { points2: pts2?.length >= 2 ? pts2 : null,
        range: range || [0, 100] });
    } else if (plotType === "trend-axis") {
      sparkline(canvas, pts, ref, { axis: true, range });
    } else {
      sparkline(canvas, pts, ref, { range });
    }
  }
}

function renderBoard() {
  const sortBy = config.sortBy || "score";
  const dir = config.sortDir === "asc" ? 1 : -1;
  // Discarded-round board (round 24): after Abort/Void the heat's
  // reports stop, and after Disarm no activity is armed — the wall
  // must not keep ranking the discarded heat's frozen cards as a
  // ghost leaderboard. Show an explicit empty state instead. A
  // finished/partial End retains activeActivity+roundId, so its
  // final cards still filter to that round below; Abort/Void clear
  // roundId and Disarm clears activeActivity, which is also how a
  // legacy ended config without endKind is recognised.
  const boardState = roundState();
  const endKind = typeof config.endKind === "string" ? config.endKind : "";
  const discardedKind =
    (["aborted", "voided", "disarmed"].includes(endKind) &&
      ["ended", "locked"].includes(boardState)) ? endKind
    : (boardState === "ended" &&
        (!config.activeActivity || !config.roundId)) ? (endKind || "ended")
    : null;
  // While an activity is armed/live (or ended finished/partial)
  // the wall shows ONLY the current activity+heat (+round, when
  // reports carry one): stale cards from the previous heat/activity
  // must not rank alongside the live class. Students filtered out
  // are counted in the status line, never silently vanished.
  const filterRound = !discardedKind &&
    ["armed", "countdown", "running", "ended", ...PI_PHASES]
      .includes(boardState) &&
    !!config.activeActivity;
  const inCurrentRound = (s) => {
    if (discardedKind) return false;
    if (!filterRound) return true;
    if (!s || s.activity !== config.activeActivity) return false;
    if (+config.heat > 0 && +s.data?.heat !== +config.heat) {
      return false;
    }
    const rr = reportRoundId(s);
    // Round 11: a roundId-less report is not evidence of presence
    // in THIS round (it may be a previous heat's tail), so it is
    // neither shown as in-round, latched, nor snapshotted.
    if (config.roundId) return rr === config.roundId;
    return !rr;   // armed, no round yet: a roundId report is stale
  };
  const rosterReports = [...students.entries()]
    .filter(([uid]) => roster.has(uid));
  const list = rosterReports
    .filter(([, s]) => inCurrentRound(s))
    .map(([uid, s]) => ({ uid, ...s, name: roster.get(uid).name, code: roster.get(uid).code }))
    .sort((a, b) => dir * ((+a.data?.[sortBy] || 0) - (+b.data?.[sortBy] || 0)));
  const grid = document.getElementById("grid");
  // Field presentation: config.labels / config.units /
  // config.precisions are flat maps from field key to string. The
  // database rules admit only string values one level under
  // config, so presentation travels as parallel maps, not as
  // objects inside config.fields.
  const asMap = (o) => (o && typeof o === "object" && !Array.isArray(o)) ? o : {};
  const labels = asMap(config.labels), units = asMap(config.units),
    precisions = asMap(config.precisions);
  const labelFor = (f) =>
    typeof labels[f] === "string" && labels[f] ? labels[f] : f;
  const fmtField = (data, f) => {
    const v = data[f];
    // Unit 300 tripCause enum reads plainly on the wall.
    if (f === "tripCause") return ({
      TOP_HIGH: "TOP TRIP", BOTTOM_LOW: "BOTTOM LOW TRIP",
      BOTTOM_HIGH: "BOTTOM HIGH TRIP", FLOODING: "FLOODING",
      WEEPING: "WEEPING", none: "—" })[v] || fmt(v);
    // F05: never render a raw boolean ("true / SUBMITTED") on a card.
    if (typeof v === "boolean")
      return f === "submitted"
        ? (v ? "Submitted" : "Not submitted") : (v ? "Yes" : "No");
    if (typeof v !== "number" || !Number.isFinite(v)) return fmt(v);
    // A precision is one digit, 0–6, as a string. Anything else —
    // including "" (which Number() would coerce to 0) — degrades
    // to the default formatting.
    const rawP = precisions[f];
    const p = typeof rawP === "string" && /^[0-6]$/.test(rawP) ? Number(rawP) : NaN;
    const base = Number.isInteger(p) ? v.toFixed(p) : fmt(v);
    const u = typeof units[f] === "string" ? units[f] : "";
    return u ? `${base} ${u}` : base;
  };
  const plotType = ["trend", "trend-axis", "dual", "xy", "bar"].includes(config.plot)
    ? config.plot : "trend";
  const legendEl = document.getElementById("boardLegend");
  legendEl.hidden = plotType !== "dual" || !!discardedKind;
  if (config.activeActivity === "blending")
    legendEl.innerHTML = '<span class="pv">— Level %</span> · ' +
      '<span class="sp">— Temp °C (trip 35 / 70)</span>';
  else if (config.activeActivity === "distillation")
    legendEl.innerHTML = '<span class="pv">— Top °C (trip &gt;82)</span> · ' +
      '<span class="sp">— Bottom °C (trip &lt;98 / &gt;112)</span>';
  else legendEl.innerHTML = '<span class="pv">— PV (level)</span> · ' +
      '<span class="sp">— SP (target)</span>';
  if (discardedKind) {
    // An open card detail is part of the ghost ranking too.
    const detail = document.getElementById("cardDetail");
    if (detail) detail.hidden = true;
  }
  const key2 = typeof config.sparkKey2 === "string" ? config.sparkKey2 : null;
  const barLo = strictNum(config.barMin), barHi = strictNum(config.barMax);
  const sparkLo = strictNum(config.sparkMin), sparkHi = strictNum(config.sparkMax);
  const sparkRange = Number.isFinite(sparkLo) && Number.isFinite(sparkHi) &&
    sparkHi > sparkLo ? [sparkLo, sparkHi] : null;
  const seen = new Set();
  list.forEach((s, i) => {
    seen.add(s.uid);
    const data = s.data || {};
    const stored = history[s.uid] || {};
    const candidates = [config.sparkKey, sparkChoice.get(s.uid),
      ...Object.keys(s.series || {}), ...Object.keys(stored)];
    const sparkKey = candidates.find((k) => k && stored[k]?.length);
    if (sparkKey) sparkChoice.set(s.uid, sparkKey);
    const refValue = config.sparkRefKey ? +data[config.sparkRefKey] : null;
    // config.fields is hand-settable room state and Realtime Database
    // returns list-shaped data as a plain object when keys are not a
    // dense array; a non-array here used to throw and freeze the board.
    const fields = Array.isArray(config.fields) ? config.fields
      : Object.keys(data)
        .filter((k) => k !== sortBy && ["number", "string", "boolean"].includes(typeof data[k]))
        .slice(0, 6);
    // Terminal cards never dim (round 37, spec §5): an OVERFLOW
    // (or FINISHED) result is final, so a student who then closes
    // the tab or loses connection keeps a bright, ranked card —
    // never stale-greyed with "no signal", which reads as the
    // result not counting. Freshness dims only non-terminal cards.
    const terminal = ["OVERFLOW", "FINISHED", "FAILED"]
      .includes(data.status);
    // F05: once config is ended, the card is final like a terminal
    // card — no stale greying / "no signal" for a student whose
    // last report predates the end (e.g. PI Tuning STANDBY tail).
    const endedRound = boardState === "ended";
    const stale = !terminal && !endedRound && !isLive(s);
    let rec = boardCards.get(s.uid);
    if (!rec) { rec = buildCard(); boardCards.set(s.uid, rec); }
    rec.el.onclick = () => showCardDetail(s.uid);
    rec.detailBtn.setAttribute("aria-label", `${s.name} details`);
    rec.detailBtn.onclick = (e) => {
      e.stopPropagation();
      showCardDetail(s.uid);
    };
    rec.el.classList.toggle("stale", stale);
    rec.el.classList.toggle("overflow",
      data.status === "OVERFLOW" || data.status === "FAILED");
    const headSig = `${i + 1}|${s.name}|${s.code}|${wallView()}`;
    if (rec.headSig !== headSig) {
      rec.rankEl.textContent = i + 1;
      rec.nameSpan.textContent = s.name;
      rec.nameEl.classList.toggle("long", s.name.length > 16);
      rec.nameEl.classList.toggle("xlong", s.name.length > 26);
      rec.codeEl.textContent = wallView() ? "" : displayCode(s.code);
      rec.headSig = headSig;
    }
    // The plot is redrawn only when everything it draws from has
    // changed: the plot kind and keys, both series' signatures, the
    // reference value, and the bar inputs.
    const pts = sparkKey ? history[s.uid]?.[sparkKey] : null;
    const pts2 = key2 ? history[s.uid]?.[key2] : null;
    const ref = Number.isFinite(refValue) ? refValue : null;
    const barV = strictNum(data[sortBy]);
    const plotSig = [plotType, sparkKey, key2, seriesSig(pts), seriesSig(pts2),
      ref, barLo, barHi, barV, sparkRange].join("|");
    if (rec.plotSig !== plotSig) {
      drawCardPlot(rec, plotType, pts, pts2, ref, barLo, barHi, barV, sparkRange);
      rec.plotSig = plotSig;
    }
    // Card meta (2026-12-28 hierarchy): name + big score are the
    // card, so score and the error integrals never repeat here —
    // score = max(0, 1000 - 1.7*softIae), so "Error area" on the
    // card was the same number in other units (it stays in
    // Details and on the student screen). Status stays first so
    // OVERFLOW is unclampable; other configured fields render as
    // before.
    const shown = fields.filter((f) => data[f] !== undefined &&
        !(wallView() && f === "code") &&
        !(f === "tripCause" && data[f] === "none") &&
        !(f === "cause" && data[f] === "none") &&
        !["score", "iae", "softIae", "rank", "pv", "total"].includes(f))
      .filter((f, i, a) => a.indexOf(f) === i);
    // Short detail labels: fields must fit the 2-line clamp.
    // Status shows its value bare (OVERFLOW needs no label).
    const shortLabel = { status: "", level: "Level", sp: "SP",
      valve: "Valve", cause: "", temp: "Temp", survived: "Survived",
      tripCause: "", pvTop: "Top", pvBot: "Bot", loadPct: "Load",
      survivedS: "Survived", total: "Score" };
    const overflowed = data.status === "OVERFLOW" || data.status === "FAILED";
    const detailLabel = (f) =>
      // "Submitted"/"Not submitted" is the whole phrase (F05);
      // prefixing the label would read "Submitted Submitted".
      f === "submitted" && typeof data[f] === "boolean" ? ""
      : Object.hasOwn(shortLabel, f) ? shortLabel[f] : labelFor(f);
    const detailValue = (f) =>
      // F05: after the round ends, a non-terminal status tail
      // (STANDBY/EXPERIMENT/SUBMITTED/RUNNING) reads ENDED.
      f === "status" && endedRound && !terminal ? "ENDED"
      : fmtField(data, f);
    // Field names are student-controlled keys of the report's data
    // object and may contain markup characters; build the line with
    // text nodes only, never innerHTML.
    // The signature is the (label, value) pair list, not the
    // rendered text: a value containing " · " could otherwise alias
    // a different field split with different bold placement.
    const metaSig = JSON.stringify(shown.map((f) => [detailLabel(f), detailValue(f)]))
      + (stale ? "|stale" : "");
    if (rec.metaSig !== metaSig) {
      rec.meta.textContent = "";
      shown.forEach((f, j) => {
        if (j) rec.meta.append(" · ");
        if (detailLabel(f)) rec.meta.append(`${detailLabel(f)} `);
        const b = document.createElement("b");
        b.textContent = detailValue(f);
        if (f === "status" && (data[f] === "OVERFLOW" || data[f] === "FAILED")) {
          b.className = "status-overflow";
        }
        rec.meta.appendChild(b);
      });
      if (stale) rec.meta.append(" · no signal");
      rec.metaSig = metaSig;
    }
    // JSON, not a joined string: a value and a label that both
    // contain the separator could otherwise alias a different
    // value/label split (the detail line's signature, above, is
    // built the same way for the same reason).
    // The big number is the SCORE, never the rank encoding: sorting
    // uses sortBy (rank = 1000 + score / survival), but 1864 on the
    // wall means nothing to the class. When the sort field is the
    // rank encoding and a score is reported, display the score.
    const displayBy = (sortBy === "rank" && data.total !== undefined)
      ? "total"
      : (sortBy === "rank" && data.score !== undefined)
      ? "score" : sortBy;
    // Overflowed score is frozen at the overflow instant (round
    // 16): label it so under the big number, or the wall reads it
    // as still accruing / comparable with finishers' scores.
    const bigLabel = displayBy === "score" && overflowed
      ? "Score (frozen)"
      // F05: big "Submitted"/"Not submitted" needs no small label.
      : displayBy === "submitted" &&
        typeof data[displayBy] === "boolean" ? ""
      : labelFor(displayBy);
    const preStartCard = ["COUNTDOWN", "STANDBY"].includes(data.status);
    const scoreSig = preStartCard
      ? JSON.stringify(["—", bigLabel])
      : data[displayBy] !== undefined
      ? JSON.stringify([fmtField(data, displayBy), bigLabel]) : "";
    if (rec.scoreSig !== scoreSig) {
      rec.scoreEl.textContent = "";
      if (scoreSig) {
        rec.scoreEl.append(preStartCard ? "—" : fmtField(data, displayBy));
        if (bigLabel) {
          const label = document.createElement("small");
          label.textContent = bigLabel;
          rec.scoreEl.appendChild(label);
        }
      }
      rec.scoreSig = scoreSig;
    }
    if (grid.children[i] !== rec.el) {
      grid.insertBefore(rec.el, grid.children[i] || null);
    }
  });
  for (const [uid, rec] of boardCards) {
    if (!seen.has(uid)) { rec.el.remove(); boardCards.delete(uid); }
  }
  autoFitZoom();
  const liveCount = list.filter((s) => isLive(s)).length;
  const byStatus = {};
  for (const s of list) {
    let st = String(s.data?.status || "—").toUpperCase();
    if (boardState === "ended" &&
        !["OVERFLOW", "FINISHED", "FAILED"].includes(st)) st = "ENDED";
    byStatus[st] = (byStatus[st] || 0) + 1;
  }
  const statusCounts = Object.entries(byStatus)
    .sort((a, b) => b[1] - a[1])
    .map(([st, n]) => `${n} ${st}`).join(" · ");
  const notInRound = roster.size - list.length;
  const discardedText = discardedKind === "aborted"
      ? "Round aborted — no ranking is shown for the discarded round. " +
        "Arm an activity to start again."
    : discardedKind === "voided"
      ? "Round voided — no ranking is shown for the discarded round. " +
        "Arm an activity to start again."
    : discardedKind === "disarmed"
      ? "Disarmed — no activity is armed, so previous reports are " +
        "not ranked. Arm an activity to start."
    : discardedKind
      ? "Round ended — no ranking is shown. Arm an activity to start again."
    : "";
  document.getElementById("status").textContent = discardedKind
    ? discardedText
    : connectivityPrefix() +
      (list.length || filterRound
      ? `${liveCount} reporting` +
        (statusCounts ? ` · ${statusCounts}` : "") +
        (filterRound && notInRound > 0
          ? ` · ${notInRound} not in this round` : "") +
        ` · rendered ${new Date().toLocaleTimeString()}`
      : "Waiting for student reports…");
}

// The board part goes through the same coalescing gate as every
// other path: a synchronous renderBoard() here would rebuild the
// board once per roster event (and again in the pending frame),
// defeating the dirty-flag batching the report path relies on.
const render = () => {
  renderJoinState(); renderRoster(); renderBoardOnly(); updateActivityStates();
};

// Student reports arrive about twice a second. Rebuilding the roll-call
// rows on every report (and on the old 2 s full render) replaced the
// Delete/Rename buttons mid-click, so clicks were lost and deletes
// appeared to do nothing. Board renders therefore never rebuild roster
// rows; they only refresh each row's presence marker in place.
function refreshPresence() {
  for (const row of document.querySelectorAll(".roster-row")) {
    const r = roster.get(row.dataset.uid);
    if (!r) continue;
    const live = isLive(students.get(row.dataset.uid));
    row.querySelector(".presence")?.classList.toggle("live", live);
    const meta = row.querySelector(".meta");
    if (meta) meta.textContent =
      `${codePrefix(r.code)}${live ? "reporting" : "not reporting"}` +
      (r.joinedAt ? ` · joined ${new Date(r.joinedAt).toLocaleTimeString()}` : "");
  }
}
let boardDirty = false;
const renderBoardOnly = () => {
  if (boardDirty) return;
  boardDirty = true;
  requestAnimationFrame(() => {
    boardDirty = false;
    renderBoard();
    refreshPresence();
  });
};

// ------------------------------------------------------------------
// Activities tab + Awards view (contract v2, ACTIVITY-INTERFACE §13).
//
// Round control lives in flat teacher-written config keys:
// activeActivity, roundId, roundState
// (locked|armed|countdown|running|ended), heat, startAt (server-epoch
// ms). Start writes roundState "countdown" with startAt five seconds
// ahead on the SERVER clock (Date.now() + serverOffset); startAt is
// authoritative — activity pages run the heat from startAt whether or
// not this console is still open — and this console additionally
// flips roundState to "running" at startAt as a convenience signal.
// Ending a heat snapshots results to rooms/<room>/results/<roundId>
// BEFORE roundState becomes "ended"; if the snapshot write fails the
// heat is not ended, re-arming is blocked, and a retry is offered, so
// results are never silently overwritten by the next heat.
let registry = [];            // normalised ACTIVITIES from activities.js
let registryError = null;
let registryLoaded = false;   // loadRegistry has settled (ok or not)
let lateChargeFn = null;      // tank-core lateEntryCharge, if loadable
let blendCore = null;         // unit210-core module, if loadable
let distCore = null;          // unit300-core module, if loadable
const practiceRerun = new Map(); // activity id -> bool (teacher choice)
let lateCharge110Fn = null;
let validEvents110Fn = null;  // unit110-core validEvents, if loadable
let drainPlayer = null;       // Unit 110 teacher-only drip player
let drainSyncKey = null;      // round the drip scheduler serves
let uSteadyFn = null;         // tank-core uSteady, if loadable (r14)
let boardConfigForFn = null;
const activityRows = new Map();  // activity id -> row record (reused)
const selectedHeat = new Map();  // activity id -> heat number chosen here
const configHeatSeen = new Map(); // activity id -> last config.heat adopted
const resultsRecords = new Map(); // roundId -> results record
let awardsSelection = null;   // roundId, or "standings"
let pendingSnapshot = null;   // { roundId, record } awaiting a retry
let startInFlight = false;
let endInFlight = false;      // double-End guard
let armInFlight = false, disarmInFlight = false, heatInFlight = false;
let configLoadedOnce = false; // first config delivery (leftover check)
let leftoverHold = null;      // roundId: overdue on load, no auto-snapshot
let leftoverChecked = false;  // with registry durations available
let leftoverOffsetChecked = false; // leftover judged on corrected clock
let leftoverDismissed = null; // roundId whose banner was dismissed
let leftoverAdopted = null;   // roundId explicitly adopted (hold released)
let leftoverBannerRoundId = null; // round the visible banner was built for
let leftoverBannerPendingId = null; // pending snapshot it was built for
let leftoverBannerSig = null; // roundId|activity|heat it was built for
const seenResultIds = new Set(); // for projector auto-advance
let projectorAwardsPending = null; // fresh results roundId awaiting config ended (round 43)

// Every console write is time-bounded: a hung write on school Wi-Fi
// must surface as a visible error, not a silently dead button. A
// timeout does not cancel the write — it may still land — so the
// error says so and state guards (snapshot no-overwrite, Start
// re-read) make a retry safe.
const WRITE_TIMEOUT_MS = 8000;
function withTimeout(promise, what = "Write") {
  return Promise.race([promise, new Promise((_, reject) =>
    setTimeout(() => reject(new Error(
      `${what} timed out after ${WRITE_TIMEOUT_MS / 1000}s — it may ` +
      `or may not have landed; check the state before retrying`)),
      WRITE_TIMEOUT_MS))]);
}
// Offline write gate (round 15): Firebase queues writes while
// disconnected and lands them minutes later, stale — a queued
// Start/Abort/End/rename is worse than a refused one. Every
// console mutation goes through timedUpdate/timedRootUpdate, so
// gating here covers config, results, joining, rename, delete,
// and reset. Refusal is immediate and explicit; nothing queues.
const offlineWriteError = (what) => Object.assign(new Error(
  `${what} NOT sent: this console is OFFLINE. Nothing was queued — ` +
  `reconnect, check the current state, then try again.`),
  { notSent: true });
const assertConsoleOnline = (what) => {
  if (!TEST && consoleConnected === false) throw offlineWriteError(what);
};
const timedUpdate = (path, patch, what) => {
  assertConsoleOnline(what);
  return withTimeout(update(ref(db, path), patch), what);
};
const timedRootUpdate = (patch, what) => {
  assertConsoleOnline(what);
  return withTimeout(update(ref(db), patch), what);
};
const timedGet = (path, what = "Read") =>
  withTimeout(get(ref(db, path)), what);

// Room-epoch guard for destructive writes (round 50). The offline
// gate above refuses writes ISSUED while disconnected, but a write
// issued while connected can still be queued by Firebase if the
// socket drops before the ack, then land minutes later on a room
// that has moved on (reset + next class registered): a stale
// Delete/Rename/Reset deleting the new class. Guard: every
// destructive multi-path update also writes config/roomEpoch with
// the epoch captured from a fresh read at issue time, and Reset
// (and Open joining, the other session boundary) advances the
// epoch to a fresh server-time value. Rules validate roomEpoch as
// monotonic (never decreases), so a queued update carrying an old
// epoch is rejected ATOMICALLY — the whole multi-path update
// fails, nothing in it lands. Residual: a move-on that neither
// resets nor reopens joining (same session, same epoch) is not
// distinguished; and a rejection arriving after the 8 s timeout
// is surfaced by the late-rejection notice below, not the
// original error line.
const epochOf = (cfg) => {
  const e = Number(cfg?.roomEpoch);
  return Number.isFinite(e) && e > 0 ? e : 0;
};
const nextEpoch = (cfg) =>
  Math.max(Date.now() + serverOffset, epochOf(cfg) + 1);
async function freshRoomEpoch() {
  const cfg = (await timedGet(`rooms/${room}/config`,
    "Config re-read")).val() || {};
  return epochOf(cfg);
}
// Destructive root update with late-rejection surfacing: if the
// write outlives the timeout (queued) and is then rejected —
// epoch guard or rules — say so, instead of leaving the timeout's
// "may or may not have landed" as the last word.
function timedGuardedRootUpdate(patch, what) {
  assertConsoleOnline(what);
  const write = update(ref(db), patch);
  let timedOut = false;
  write.catch((err) => {
    if (timedOut) showActionError(Object.assign(new Error(
      `${what} was REJECTED when it finally reached the server ` +
      `(${err?.code || err?.message || err}) — the room had moved ` +
      `on (reset or joining reopened) since it was issued, so ` +
      `nothing from that stale write was applied. Check the ` +
      `current state and re-issue it if still intended.`),
      { notSent: true }));
  });
  return Promise.race([write, new Promise((_, reject) =>
    setTimeout(() => { timedOut = true; reject(new Error(
      `${what} timed out after ${WRITE_TIMEOUT_MS / 1000}s — it may ` +
      `or may not have landed; check the state before retrying`)); },
      WRITE_TIMEOUT_MS))]);
}

// Overflow latch (A2): the earliest OVERFLOW this console observes
// per student per round, persisted in localStorage. A wiped or
// parallel tab that later reports RUNNING/FINISHED cannot resurrect
// the student: the snapshot honours the latch over later reports.
const LATCH_KEY = `moeterm:overflow-latch:${room}`;
let overflowLatch = {};       // roundId -> { uid -> latched fields }
try { overflowLatch = JSON.parse(localStorage.getItem(LATCH_KEY) || "{}") || {}; }
catch { overflowLatch = {}; }
// Terminal-latch field whitelist (round 35): latches persist to
// localStorage, so they store ONLY the bounded numeric snapshot
// fields (SNAPSHOT_BOUNDS, defined below — read at call time,
// after module init) plus status/roundId/name/code/observedAt.
// Spreading raw client `data` let one rules-legal report with
// long keys/strings/nested objects bloat a latch entry to
// ~200 KB; 20 retained rounds then exhausted the storage quota
// and saveLatch silently stopped persisting the resurrection
// guard. Sanitizing on every save also shrinks latches stored
// by older builds.
function whitelistedLatchData(data) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(SNAPSHOT_BOUNDS)) {
    const v = data?.[k];
    if (typeof v === "number" && Number.isFinite(v)) {
      out[k] = Math.min(hi, Math.max(lo, v));
    }
  }
  return out;
}
// Terminal-latch integral coherence (round 44): the metric latch
// bounds iae/softIae by elapsed heat time (round 33 — neither
// integral can grow faster than 100 %·s per second, late-entry
// charge clocked by joinedElapsed), but the overflow/finished
// latches copied both fields through the whitelist with only the
// generic 10,000 rules cap. One transient glitched terminal
// report (FINISHED t=85, softIae=9000 in an 85 s heat, max
// possible 8,500) latched permanently, snapshot recomputed
// score 0 from it, and no later honest report could displace
// the latch. A terminal report whose integrals exceed what its
// own clock could have produced is refused the latch entirely
// (like the metric latch refusing the field), so a corrected
// later terminal report can still latch; the snapshot's
// ordinary checks still judge the refused report itself.
function latchIntegralsCoherent(data, clockT, duration) {
  const joined = Number.isFinite(+data?.joinedElapsed)
    ? Math.max(0, Math.min(+data.joinedElapsed, duration ?? Infinity))
    : 0;
  if (!Number.isFinite(+clockT)) return true;   // no clock evidence
  const clock = Math.max(0, +clockT);
  const maxIntegral = 100 * Math.max(clock, joined) + 5;
  for (const k of ["iae", "softIae"]) {
    const v = data?.[k];
    if (typeof v === "number" && Number.isFinite(v) &&
        (v < 0 || v > maxIntegral)) return false;
  }
  return true;
}
function sanitizeTerminalLatch(store) {
  if (!store || typeof store !== "object" || Array.isArray(store)) return {};
  for (const [roundId, round] of Object.entries(store)) {
    if (!round || typeof round !== "object" || Array.isArray(round)) {
      delete store[roundId];
      continue;
    }
    for (const [uid, entry] of Object.entries(round)) {
      if (uid === "_at") {
        if (!Number.isFinite(+entry)) delete round._at;
        continue;
      }
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        delete round[uid];
        continue;
      }
      const clean = whitelistedLatchData(entry);
      // Round 45 issue 12: drop stored terminal entries missing
      // required fields (older builds latched them permanently).
      if (["OVERFLOW", "FINISHED", "FAILED"].includes(entry.status) &&
          !(Number.isFinite(clean.joinedElapsed) &&
            (Number.isFinite(clean.softIae) ||
             (Number.isFinite(clean.softIaeTop) &&
              Number.isFinite(clean.softIaeBot))) &&
            (entry.status !== "FINISHED" ||
             Number.isFinite(clean.level) ||
             (Number.isFinite(clean.pvTop) &&
              Number.isFinite(clean.pvBot))))) {
        delete round[uid];
        continue;
      }
      // Round 44: drop terminal entries stored by older builds
      // whose integrals are impossible for their own clock, so
      // the snapshot falls back to the latest report instead of
      // honouring a permanently poisoned latch.
      if ((entry.status === "OVERFLOW" || entry.status === "FAILED") &&
          !latchIntegralsCoherent(clean, clean.survived, null)) {
        delete round[uid];
        continue;
      }
      if (entry.status === "FINISHED") {
        const dur = typeof heatDuration === "function" &&
          typeof config !== "undefined"
          ? heatDuration(config.activeActivity, clean.heat) : null;
        if (dur !== null && !latchIntegralsCoherent(clean, dur, dur)) {
          delete round[uid];
          continue;
        }
      }
      if (["OVERFLOW", "FINISHED", "FAILED"].includes(entry.status)) {
        clean.status = entry.status;
      }
      if (typeof entry.cause === "string" &&
          ["overflow", "trip-high", "trip-low", "TOP_HIGH",
           "BOTTOM_LOW", "BOTTOM_HIGH", "FLOODING", "WEEPING"]
            .includes(entry.cause)) {
        clean.cause = entry.cause;
        if (entry.cause === entry.cause.toUpperCase())
          clean.tripCause = entry.cause;
      }
      if (typeof entry.tripCause === "string" &&
          ["TOP_HIGH", "BOTTOM_LOW", "BOTTOM_HIGH", "FLOODING",
           "WEEPING"].includes(entry.tripCause)) {
        clean.tripCause = entry.tripCause;
        clean.cause = entry.tripCause;
      }
      if (["MEASURED", "PARTIAL", "FALLBACK"]
            .includes(entry.matrixSource))
        clean.matrixSource = entry.matrixSource;
      if (typeof entry.roundId === "string") {
        clean.roundId = entry.roundId.slice(0, 128);
      }
      if (typeof entry.name === "string") clean.name = entry.name.slice(0, 64);
      if (typeof entry.code === "string") clean.code = entry.code.slice(0, 16);
      if (Number.isFinite(+entry.observedAt)) {
        clean.observedAt = +entry.observedAt;
      }
      round[uid] = clean;
    }
  }
  return store;
}
function saveLatch() {
  // Projector never persists latches (round 20): same-browser
  // console+projector share localStorage keys, and the projector's
  // stale in-memory copy overwriting the console's latch would lose
  // the resurrection guard across a console reload. In-memory state
  // still updates for display; only persistence is console-only.
  if (PROJECTOR) return;
  overflowLatch = sanitizeTerminalLatch(overflowLatch);
  // Keep the newest 20 rounds; older latches can never be snapshotted.
  const ids = Object.keys(overflowLatch)
    .sort((a, b) => (overflowLatch[b]._at || 0) - (overflowLatch[a]._at || 0));
  for (const id of ids.slice(20)) delete overflowLatch[id];
  try { localStorage.setItem(LATCH_KEY, JSON.stringify(overflowLatch)); } catch {}
}
// A3: reports carry roundId (top-level or in data). It must match
// the current round exactly: an absent roundId — RUNNING included
// (round 11; terminal reports since round 9) — is indistinguishable
// from a stale previous-heat tail, so it is never latched, never
// counted as in-round presence, and never snapshotted. Current
// activity pages always send roundId.
const reportRoundId = (s) => {
  const v = s?.roundId ?? s?.data?.roundId;
  return typeof v === "string" && v ? v : null;
};
// Wall-clock coherence for terminal latches (round 14): a latch is
// permanent evidence that overrides every later report, so it may
// only be taken when the heat clock says the terminal event could
// already have happened. An OVERFLOW claiming survived=80 observed
// at elapsed=5, or a FINISHED (t=duration) observed at elapsed=10,
// is incoherent — forged, replayed, or from a skewed client — and
// must not latch; the ordinary snapshot freshness/consistency
// checks still judge the report itself. The bound is one-sided
// (not-before): a leftover round observed long after the buzzer
// still latches, which is what the latch is for. 5 s of slack
// covers clock/report jitter, matching the snapshot t-staleness
// tolerance. Unknown startAt = no coherence evidence = no latch.
const heatElapsedNow = () => Number.isFinite(+config.startAt)
  ? (Date.now() + serverOffset - +config.startAt) / 1000 : null;
// Plant-seconds elapsed for the live heat (MT-003): the clock the
// student report fields (t, survived, joinedElapsed) are on.
const heatPlantElapsedNow = () => {
  const e = heatElapsedNow();
  return e === null ? null
    : e * heatTimeScale(config.activeActivity, config.heat);
};

// Round-45 issue 12: a terminal report missing required fields
// must not latch — first/earliest latch wins permanently and the
// snapshot demotes missing-field rows to INCOMPLETE, so one
// glitched report would poison an honest result irreparably.
// Refusing the latch lets a corrected later report latch instead.
const terminalFieldsPresent = (data, needLevel) => {
  const num = (k) => typeof data[k] === "number" && Number.isFinite(data[k]);
  if (!num("joinedElapsed")) return false;
  if (!num("softIae") && !(num("softIaeTop") && num("softIaeBot")))
    return false;
  if (needLevel && !num("level") && !(num("pvTop") && num("pvBot")))
    return false;
  return true;
};
function observeOverflow(uid, s) {
  if (!latchClockReady()) return;   // round 25: see latchClockReady
  const roundId = config.roundId;
  if (!roundId || !s || s.activity !== config.activeActivity) return;
  const rr = reportRoundId(s);
  if (rr !== roundId) return;   // terminal latch: absent != matching
  const data = (s.data && typeof s.data === "object") ? s.data : {};
  const isFail = data.status === "FAILED" &&
    ((config.activeActivity === "blending" &&
      ["overflow", "trip-high", "trip-low"].includes(data.cause)) ||
     (config.activeActivity === "distillation" &&
      ["TOP_HIGH", "BOTTOM_LOW", "BOTTOM_HIGH", "FLOODING",
       "WEEPING"].includes(data.tripCause || data.cause)));
  if ((data.status !== "OVERFLOW" && !isFail) ||
      +data.heat !== +config.heat) return;
  if (!terminalFieldsPresent(data, false)) return;   // round 45 issue 12
  const survived = Number.isFinite(+(data.survivedS ?? data.survived))
    ? +(data.survivedS ?? data.survived) : Infinity;
  const elapsed = heatPlantElapsedNow(); // MT-003 plant s
  if (elapsed === null || !Number.isFinite(survived) || survived < 0 ||
      elapsed < survived - 5) return;
  const duration = heatDuration(config.activeActivity, config.heat);
  if (duration !== null && survived > duration + 1) return;
  const reportT = Number.isFinite(+s.t) ? +s.t : null;
  if (reportT !== null &&
      (reportT < survived - 5 ||
       reportT > Math.max(survived, duration ?? survived) + 5)) return;
  // Entry coherence (round 42): a student cannot overflow before
  // they entered — survived must not precede the claimed
  // joinedElapsed (1 s slack for entry-clock/rounding). A row
  // claiming joinedElapsed=50, survived=40 is corrupted or
  // version-skewed; latching it would rank a survival that never
  // happened over honest overflowed students.
  const joined = typeof data.joinedElapsed === "number" &&
    Number.isFinite(data.joinedElapsed) ? data.joinedElapsed : null;
  if (joined !== null && survived < joined - 1) return;
  // Integral coherence (round 44): see latchIntegralsCoherent.
  if (!latchIntegralsCoherent(data, survived, duration)) return;
  const round = overflowLatch[roundId] ??= { _at: Date.now() };
  const prev = round[uid];
  if (prev && prev.survived <= survived) return;   // earliest wins
  const r = roster.get(uid);
  round[uid] = { ...whitelistedLatchData(data),
    status: isFail ? "FAILED" : "OVERFLOW",
    ...(isFail
      ? (config.activeActivity === "distillation"
          ? { tripCause: data.tripCause || data.cause,
              cause: data.tripCause || data.cause,
              ...( ["MEASURED", "PARTIAL", "FALLBACK"]
                    .includes(data.matrixSource)
                  ? { matrixSource: data.matrixSource } : {}) }
          : { cause: data.cause })
      : { level: 100, valve: 0 }),
    survived, survivedS: survived, roundId, name: r?.name, code: r?.code,
    observedAt: Date.now() };
  saveLatch();
}
const scanOverflowLatch = () => {
  for (const [uid, s] of students) if (roster.has(uid)) observeOverflow(uid, s);
};

// FINISHED latch (round 13): the mirror of the overflow latch. A
// FINISHED report this console observes for the current round is
// persisted, so a later stale/frozen RUNNING tail (tab closed,
// Wi-Fi drop after the buzzer, wiped tab re-reporting) cannot
// demote an honest finisher to INCOMPLETE/excluded at snapshot.
// First observed finish wins; the overflow latch still takes
// precedence in the snapshot (an overflowed student reporting
// FINISHED later is the resurrection A2 exists to stop).
const FINISHED_LATCH_KEY = `moeterm:finished-latch:${room}`;
let finishedLatch = {};       // roundId -> { uid -> latched fields }
try { finishedLatch = JSON.parse(localStorage.getItem(FINISHED_LATCH_KEY) || "{}") || {}; }
catch { finishedLatch = {}; }
function saveFinishedLatch() {
  if (PROJECTOR) return;   // round 20: see saveLatch
  finishedLatch = sanitizeTerminalLatch(finishedLatch);
  const ids = Object.keys(finishedLatch)
    .sort((a, b) => (finishedLatch[b]._at || 0) - (finishedLatch[a]._at || 0));
  for (const id of ids.slice(20)) delete finishedLatch[id];
  try { localStorage.setItem(FINISHED_LATCH_KEY, JSON.stringify(finishedLatch)); } catch {}
}
function observeFinished(uid, s) {
  if (!latchClockReady()) return;   // round 25: see latchClockReady
  const roundId = config.roundId;
  if (!roundId || !s || s.activity !== config.activeActivity) return;
  if (reportRoundId(s) !== roundId) return;
  const data = (s.data && typeof s.data === "object") ? s.data : {};
  if (data.status !== "FINISHED" || +data.heat !== +config.heat) return;
  if (!terminalFieldsPresent(data, true)) return;   // round 45 issue 12
  if (Number.isFinite(+data.level) && +data.level >= 100) return;
  if (config.activeActivity === "distillation" &&
      +config.heat !== 2.5 &&
      ((+data.pvTop > 82) || (+data.pvBot < 98) || (+data.pvBot > 112)))
    return;
  // Only a finish whose activity clock reached the end latches:
  // an early self-declared FINISHED is not evidence of finishing.
  const duration = heatDuration(config.activeActivity, config.heat);
  const reportT = Number.isFinite(+s.t) ? +s.t : null;
  const stepTest = config.activeActivity === "distillation" &&
    +config.heat === 2.5;
  if (!stepTest && duration !== null &&
      (reportT === null || reportT < duration - 1)) return;
  // Wall-clock coherence (round 14): the heat clock must actually
  // have reached (near) the end when the finish is observed. A
  // FINISHED report landing mid-heat — however well-formed its
  // t — does not latch.
  const elapsed = heatPlantElapsedNow(); // MT-003 plant s
  if (elapsed === null) return;
  if (!stepTest && duration !== null && elapsed < duration - 5) return;
  if (reportT !== null && reportT > elapsed + 5 &&
      (duration === null || reportT > duration + 5)) return;
  // Integral coherence (round 44): see latchIntegralsCoherent.
  // The integral clock is the heat duration (integrals stop at
  // the buzzer), falling back to the report clock.
  if (!latchIntegralsCoherent(data, duration ?? reportT, duration)) return;
  const round = finishedLatch[roundId] ??= { _at: Date.now() };
  if (round[uid]) return;   // first observed finish wins
  const r = roster.get(uid);
  round[uid] = { ...whitelistedLatchData(data), status: "FINISHED", roundId,
    ...( ["MEASURED", "PARTIAL", "FALLBACK"].includes(data.matrixSource)
        ? { matrixSource: data.matrixSource } : {}),
    name: r?.name, code: r?.code, observedAt: Date.now() };
  saveFinishedLatch();
}
const scanFinishedLatch = () => {
  for (const [uid, s] of students) if (roster.has(uid)) observeFinished(uid, s);
};

// First-seen latch (A4): earliest heat-clock elapsed at which this
// console observed each student reporting in the current round,
// persisted per round. Eligibility uses it when the console watched
// the round from before start+10 s (_early): a wiped/rejoined tab
// claiming a small joinedElapsed cannot erase a first sighting at
// t=50. A console that loads mid-heat never marks _early, so its
// late first sightings cannot disqualify the whole class.
const FIRSTSEEN_KEY = `moeterm:first-seen:${room}`;
let firstSeenLatch = {};      // roundId -> { _at, _early, _present:{uid:1}, uid: elapsed }
try { firstSeenLatch = JSON.parse(localStorage.getItem(FIRSTSEEN_KEY) || "{}") || {}; }
catch { firstSeenLatch = {}; }
// Batched latch persistence (round 15): metric/first-seen latches
// change at report rate (softIae grows every report), so writing
// localStorage on every observation churned JSON.stringify +
// setItem ~60x/s in a full class. In-memory state is authoritative
// for the snapshot; persistence is crash recovery, so it batches:
// at most one write per latch per 2 s, flushed on pagehide /
// visibility-hidden. Terminal (overflow/finished) latches stay
// immediate — they are rare and load-bearing.
const latchSaveTimers = {};
function batchedLatchSave(name, writeNow) {
  if (latchSaveTimers[name]) return;
  latchSaveTimers[name] = setTimeout(() => {
    delete latchSaveTimers[name];
    writeNow();
  }, 2000);
}
const latchFlushers = [];
function flushLatchSaves() {
  for (const name of Object.keys(latchSaveTimers)) {
    clearTimeout(latchSaveTimers[name]);
    delete latchSaveTimers[name];
  }
  for (const f of latchFlushers) f();
}
addEventListener("pagehide", flushLatchSaves);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushLatchSaves();
});
function writeFirstSeenNow() {
  if (PROJECTOR) return;   // round 20: see saveLatch
  const ids = Object.keys(firstSeenLatch)
    .sort((a, b) => (firstSeenLatch[b]._at || 0) - (firstSeenLatch[a]._at || 0));
  for (const id of ids.slice(20)) delete firstSeenLatch[id];
  try { localStorage.setItem(FIRSTSEEN_KEY, JSON.stringify(firstSeenLatch)); } catch {}
}
latchFlushers.push(writeFirstSeenNow);
const saveFirstSeen = () => batchedLatchSave("firstSeen", writeFirstSeenNow);
function observeFirstSeen(uid, s) {
  if (!latchClockReady()) return;   // round 25: see latchClockReady
  if (!s || s.activity !== config.activeActivity) return;
  if (+s.data?.heat !== +config.heat) return;
  // STANDBY (round 10) is not entry and never a first-seen
  // sighting: it must not floor or erase joinedElapsed. But a
  // FRESH standby report while this arm is armed (round 26) is
  // console-witnessed PRESENCE for that arm: the student was on
  // the activity screen before Start, so a Wi-Fi drop that delays
  // their actual entry past 10 s must not also strip award
  // eligibility. Presence is recorded per armId (the roundId does
  // not exist yet) and merged into the round latch by
  // scanFirstSeen once Start mints it. It preserves eligibility
  // only — the late-entry charge still follows joinedElapsed.
  if (s.data?.status === "STANDBY") {
    if (roundState() !== "armed" || !config.armId ||
        reportRoundId(s)) return;
    const age = Date.now() + serverOffset - (+s.serverTs || 0);
    if (!(age >= -5000 && age < 15000)) return;
    const arm = firstSeenLatch[`arm:${config.armId}`] ??=
      { _at: Date.now(), _present: {} };
    arm._present ??= {};
    if (!arm._present[uid]) {
      arm._present[uid] = 1;
      saveFirstSeen();
    }
    return;
  }
  const roundId = config.roundId;
  if (!roundId) return;
  if (!["COUNTDOWN", "RUNNING", "FINISHED", "OVERFLOW",
        ...(config.activeActivity === "distillation" ? ["FAILED"] : [])]
      .includes(s.data?.status)) return;
  const rr = reportRoundId(s);
  if (rr !== roundId) return;
  if (!Number.isFinite(+config.startAt)) return;
  const elapsed = (Date.now() + serverOffset - +config.startAt) / 1000;
  // First-seen sighting is the CONSOLE's elapsed at sighting
  // (round 28). The report's own heat clock t counts as queued-
  // report evidence only when coherent with the console clock
  // within 5 s either way: a report composed a few seconds ago
  // behind a Wi-Fi hiccup is not floored for the queue delay,
  // but a claimed t far behind elapsed is not evidence at all.
  // Round 14 accepted any t <= elapsed+5, so a first report at
  // console elapsed 50 claiming t=0 (behind-clock laptop,
  // reopened save, or forged) latched first-seen 0: the snapshot
  // floor (first-seen > 10) never fired, and joinedElapsed, its
  // late-entry charge, and award eligibility all survived a
  // genuinely late entry. PRESENCE is stricter still (round 27):
  // presentEarly and _early arm only from the console's own
  // sighting elapsed, never the client's clock.
  const reportT = Number.isFinite(+s.t) ? +s.t : null;
  // MT-003: first-seen/presence judged on the PLANT clock, the
  // clock joinedElapsed and the 10 s eligibility line live on
  // (U210/U300: 10 plant-s is ~4/~3.3 wall-s).
  const plantElapsed = elapsed *
    heatTimeScale(config.activeActivity, config.heat);
  const sighting = (reportT !== null &&
      Math.abs(reportT - plantElapsed) <= 5)
    ? reportT : plantElapsed;
  const round = firstSeenLatch[roundId] ??= { _at: Date.now(), _early: false };
  const wasEarly = round._early;
  if (plantElapsed < 10) round._early = true;
  if (plantElapsed < 10) {
    // Countdown / early sighting (round 13, widened round 26):
    // record PRESENCE, not just _early. A student seen on the
    // countdown screen or reporting inside the first 10 s was in
    // the heat from the start; if their tab then crashes and they
    // rejoin after 10 s with no save, presence preserves award
    // eligibility even though the rejoin's joinedElapsed (and its
    // late-entry charge) stands. Eligibility and charge are
    // separate facts from round 26 on.
    round._present ??= {};
    const wasPresent = !!round._present[uid];
    round._present[uid] = 1;
    if (!wasPresent || (round._early && !wasEarly)) saveFirstSeen();
    if (elapsed < 0) return;   // countdown: presence only, no floor
  }
  if (round[uid] === undefined || sighting < round[uid]) {
    // Unrounded (round 8): 10.04 s stored as 10.0 would read as
    // eligible at the <=10 s gate. Eligibility compares raw values.
    round[uid] = sighting;
    saveFirstSeen();
  } else if (round._early && !wasEarly) saveFirstSeen();
}
const scanFirstSeen = () => {
  if (!latchClockReady()) return;   // round 25: _early is a latch too
  // Arm _early from config alone too: a console present during
  // countdown/early running is a reliable witness even before the
  // first report lands.
  if (config.roundId && Number.isFinite(+config.startAt) &&
      ["countdown", "running"].includes(roundState())) {
    const elapsed = (Date.now() + serverOffset - +config.startAt) / 1000 *
      heatTimeScale(config.activeActivity, config.heat); // plant s
    if (elapsed < 10) {
      const round = firstSeenLatch[config.roundId] ??=
        { _at: Date.now(), _early: false };
      if (!round._early) { round._early = true; saveFirstSeen(); }
    }
  }
  // Merge armed-standby presence (round 26) into the round latch
  // once Start has minted the roundId, so it survives disarm /
  // pending-snapshot rebuilds that no longer see the armId.
  if (config.roundId && config.armId) {
    const arm = firstSeenLatch[`arm:${config.armId}`];
    if (arm?._present) {
      const round = firstSeenLatch[config.roundId] ??=
        { _at: Date.now(), _early: false };
      round._present ??= {};
      let changed = false;
      for (const uid of Object.keys(arm._present)) {
        if (!round._present[uid]) {
          round._present[uid] = 1;
          changed = true;
        }
      }
      if (changed) saveFirstSeen();
    }
  }
  for (const [uid, s] of students) if (roster.has(uid)) observeFirstSeen(uid, s);
};

// A46 schedule anchors from the registry heat def (explicit
// fields; schedule-string parse only as a legacy fallback, taking
// the LAST "at NN s" as the final step — the first is the peak).
const scheduleAtTimes = (hd) =>
  [...String(hd?.schedule || "").matchAll(/at\s+(\d+(?:\.\d+)?)\s*s/g)]
    .map((m) => +m[1]);
const stepDelayClamped = () => Number.isFinite(+config.stepDelay)
  ? Math.min(6, Math.max(3, +config.stepDelay)) : 4;
const heatFinalStepT = (hd) => Number.isFinite(hd?.finalStepT)
  ? hd.finalStepT
  : (scheduleAtTimes(hd).at(-1) ?? stepDelayClamped());
const heatPeakStepT = (hd) => Number.isFinite(hd?.peakStepT)
  ? hd.peakStepT : heatFinalStepT(hd);
const heatPeakTarget = (hd) => Number.isFinite(hd?.peakTarget)
  ? hd.peakTarget : (Number.isFinite(hd?.target) ? hd.target : null);

// Award-metric extremes latch (round 6) + score latch (round 7):
// the most extreme metrics this console observes per student per
// round, persisted. A wiped/rejoined tab reporting smaller
// valveTravel/peakLevel/overshoot/recoveryPeak (or no settle)
// cannot erase what the console already saw: the snapshot honours
// the extremes (max travel/peak/overshoot/recovery, earliest
// settle >= 0). softIae/iae are monotonic in an honest client, so
// the max observed softIae is latched too: a wiped tab restarting
// its error integral near zero cannot buy back score — the
// snapshot scores from the latched maximum.
const METRIC_LATCH_KEY = `moeterm:metric-latch:${room}`;
let metricLatch = {};         // roundId -> { _at, uid: {field: value} }
try { metricLatch = JSON.parse(localStorage.getItem(METRIC_LATCH_KEY) || "{}") || {}; }
catch { metricLatch = {}; }
function writeMetricLatchNow() {
  if (PROJECTOR) return;   // round 20: see saveLatch
  const ids = Object.keys(metricLatch)
    .sort((a, b) => (metricLatch[b]._at || 0) - (metricLatch[a]._at || 0));
  for (const id of ids.slice(20)) delete metricLatch[id];
  try { localStorage.setItem(METRIC_LATCH_KEY, JSON.stringify(metricLatch)); } catch {}
}
latchFlushers.push(writeMetricLatchNow);
const saveMetricLatch = () => batchedLatchSave("metric", writeMetricLatchNow);
function observeMetrics(uid, s) {
  if (!latchClockReady()) return;   // round 25: see latchClockReady
  const roundId = config.roundId;
  if (!roundId || !s || s.activity !== config.activeActivity) return;
  if (+s.data?.heat !== +config.heat) return;
  const rr = reportRoundId(s);
  if (rr !== roundId) return;
  const data = (s.data && typeof s.data === "object") ? s.data : {};
  if (!["RUNNING", "FINISHED", "OVERFLOW", "FAILED"].includes(data.status)) return;
  // Time coherence (round 20, mirroring the terminal latches): the
  // metric latch is permanent evidence honoured at snapshot, so a
  // report may only latch metrics its own heat clock could already
  // have produced. One t~1 s report claiming settleTime 0 or
  // peak/recovery 99 must not steal Fastest Settle / Best Recovery
  // from an honest finish. Unknown startAt or report t = no
  // coherence evidence = no latch. Bounds are generous (5 s slack,
  // max plant rise 10 %/s from h0) so honest reports always pass,
  // including queued reports observed long after they were composed
  // (reportT <= elapsed + 5 is the only wall-clock bound).
  const reportT0 = Number.isFinite(+s.t) ? +s.t : null;
  const elapsed0 = heatPlantElapsedNow(); // MT-003 plant s
  if (reportT0 === null || elapsed0 === null || reportT0 < 0 ||
      reportT0 > elapsed0 + 5) return;
  const heatDef0 = registry.find((x) => x.id === config.activeActivity)
    ?.heats.find((h) => h.n === +config.heat);
  const duration0 = heatDef0?.duration ?? null;
  if (duration0 !== null && reportT0 > duration0 + 5) return;
  const finalStepT0 = heatFinalStepT(heatDef0);
  const peakStepT0 = heatPeakStepT(heatDef0);
  const peakTarget0 = heatPeakTarget(heatDef0);
  // Highest level reachable by reportT: full valve from h0 rises at
  // most alpha=10 %/s under v2 dynamics (A39; drain only
  // subtracts), +2 slack. (Round 47: the bound still used the v1
  // alpha=5, refusing honest fast-rise peaks from the latch.)
  const maxLevelByNow = heatDef0 && Number.isFinite(heatDef0.h0)
    ? Math.min(100, heatDef0.h0 + 10 * reportT0 + 2) : 100;
  // Error integrals are time-bounded too (round 33): iae/softIae
  // integrate |SP - h| (soft: beyond the ±2% deadband), and both
  // SP and h live in [0, 100], so neither integral can grow
  // faster than 100 %·s per second of heat clock. The integral
  // clock is the later of the report clock and joinedElapsed:
  // an honest late entrant's retroactive charge integrates over
  // [0, joinedElapsed] (A1), and a provisional-entry correction
  // can move joinedElapsed past the already-played report clock
  // (round 24), so bounding by reportT alone would reject that
  // honest charge. A claimed joinedElapsed large enough to
  // licence a big integral already floors softIae to its late
  // charge at snapshot and forfeits eligibility, so the
  // allowance opens no new poison. +5 slack for 2-dp rounding
  // and clock jitter, matching the other bounds here. Without
  // this, one glitched t=1 report claiming softIae=900 latched
  // permanently and an honest finish at 120 recorded score 100.
  const joined0 = Number.isFinite(+data.joinedElapsed)
    ? Math.max(0, Math.min(+data.joinedElapsed, duration0 ?? Infinity))
    : 0;
  const maxIntegral = 100 * Math.max(reportT0, joined0) + 5;
  const round = metricLatch[roundId] ??= { _at: Date.now() };
  const prev = round[uid] || {};
  const next = { ...prev };
  for (const k of ["valveTravel", "peakLevel", "overshoot", "recoveryPeak",
                   "softIae", "iae", "softIaeL", "softIaeT", "rawIaeL",
                   "rawIaeT", "peakTemp", "amberEntered", "softIaeTop",
                   "softIaeBot", "rawIaeSum", "peakTop", "peakBot",
                   "peakLoadPct", "travelPct", "recovered"]) {
    const v = +data[k];
    if (!Number.isFinite(v)) continue;
    // peak/recovery cannot exceed the level reachable by reportT;
    // recoveryPeak is a peak-segment excursion peak (A46), so a
    // qualifying value before the peak step is impossible, and
    // the -1 sentinel never latches. Overshoot is directional
    // (A46): past SP in the step's direction, so its magnitude is
    // bounded only by the 0-100 level range.
    if ((k === "peakLevel" || k === "recoveryPeak") &&
        (v < 0 || v > maxLevelByNow)) continue;
    if (k === "recoveryPeak" && heatDef0 &&
        Number.isFinite(peakTarget0) &&
        v >= peakTarget0 + 5 && reportT0 < peakStepT0) continue;
    if (k === "overshoot" && (v < 0 || v > 100)) continue;
    if ((k === "softIae" || k === "iae" || k === "softIaeL" ||
         k === "softIaeT" || k === "rawIaeL" || k === "rawIaeT" ||
         k === "softIaeTop" || k === "softIaeBot" ||
         k === "rawIaeSum") &&
        (v < 0 || v > maxIntegral)) continue;
    if (k === "peakTop" && (v < 0 || v > 140)) continue;
    if (k === "peakBot" && (v < 0 || v > 140)) continue;
    if (k === "peakLoadPct" && (v < 0 || v > 200)) continue;
    if ((k === "travelPct") && (v < 0 || v > 100000)) continue;
    if (k === "recovered" && v !== 1) continue;
    // Unit 210 overshoot sentinel 99 = did-not-qualify, never latch.
    if (k === "overshoot" && config.activeActivity === "blending" &&
        v >= 99) continue;
    if (k === "peakTemp" && (v < 0 || v > 100)) continue;
    if (k === "amberEntered" && v !== 1) continue;
    if (next[k] === undefined || v > next[k]) next[k] = v;
  }
  { // lowTemp is a minimum extreme (Unit 210 trip-low evidence)
    const v = +data.lowTemp;
    if (Number.isFinite(v) && v >= 0 && v <= 100 &&
        (next.lowTemp === undefined || v < next.lowTemp))
      next.lowTemp = v;
  }
  for (const [k, hi] of [["minBot", 140], ["minLoadPct", 200]]) {
    const v = +data[k];
    if (Number.isFinite(v) && v >= 0 && v <= hi &&
        (next[k] === undefined || v < next[k]))
      next[k] = v;
  }
  { // Unit 300 settleS: seconds after the purity step (~10 s) to
    // settle-and-hold both bands; cannot be known before
    // step+settle, nor settle before entry (jitter slack).
    const v = +data.settleS;
    if (Number.isFinite(v) && v >= 0 && v < 9999 &&
        6 + v <= reportT0 + 5 && 14 + v >= joined0 - 1 &&
        (next.settleS === undefined || v < next.settleS))
      next.settleS = v;
  }
  const st = +data.settleTime;
  // Settle is seconds after the final step to enter the band and
  // stay 5 s: it cannot be known before finalStep + settle (+5
  // stay, absorbed by the 5 s slack), so settle 0 at t=1 latches
  // nothing; an honest pre-rise settle 0 reported after the final
  // step still latches. Entry coherence (round 42): the settle
  // instant finalStep + settle also cannot precede the claimed
  // entry joinedElapsed (1 s slack) — joinedElapsed=50 with
  // settleTime=0 in Heat 1 (final step 54 s) claims settling 5 s
  // before entering, and latching it permanently stole Fastest
  // Settle / Least Overshoot from honest finishers.
  if (Number.isFinite(st) && st >= 0 &&
      finalStepT0 + st <= reportT0 + 5 &&
      finalStepT0 + st >= joined0 - 1 &&
      (next.settleTime === undefined || st < next.settleTime)) {
    next.settleTime = st;
  }
  // Recovery excursion after the overshoot window (round 12,
  // narrowed round 14; re-based A46): latch ONLY a qualifying
  // excursion — the level crosses upward through the recovery
  // threshold (peak SP + 5) after the peak step AND after its
  // overshoot window (peak-step + 20 s), and later returns to the
  // ±2% band around the closing target.
  // Farming Best Recovery with a deliberate late spike used to
  // keep Fastest Settle / Least Overshoot eligibility (the spike
  // sits outside the overshoot window, so overshoot stayed ~0);
  // the snapshot records the excursion timing and computeAwards
  // forfeits those two awards for it. Round 14 narrows the latch
  // to the same qualifying shape the core credits: merely sitting
  // above the threshold past the window — an excursion that began
  // before the final step and straddled it, or a spike that never
  // came back (overflow, finish high) — is not a recovery and
  // must not forfeit anything. Crossing is proven from observed
  // reports: previous level below the threshold at/after the
  // window, current level at/above it. Excursion state persists
  // in the latch entry (_recPrevLevel/_recPrevT/_recActive) so a
  // console reload mid-excursion keeps the crossing evidence.
  {
    const heatDef = registry.find((x) => x.id === config.activeActivity)
      ?.heats.find((h) => h.n === +config.heat);
    const reportT = Number.isFinite(+s.t) ? +s.t : null;
    const level = Number.isFinite(+data.level) ? +data.level : null;
    if (heatDef && Number.isFinite(heatDef.target) &&
        Number.isFinite(heatPeakTarget(heatDef)) &&
        reportT !== null && level !== null) {
      const finalStepT = heatPeakStepT(heatDef);
      const thr = heatPeakTarget(heatDef) + 5;
      if (!next.recoveryAfterWindow) {
        if (next._recActive) {
          if (data.status === "OVERFLOW" ||
              (data.status === "FINISHED" &&
               Math.abs(level - heatDef.target) > 2)) {
            delete next._recActive;   // never returned: no recovery
          } else if (Math.abs(level - heatDef.target) <= 2) {
            next.recoveryAfterWindow = 1;
            delete next._recActive;
          }
        } else if (Number.isFinite(+next._recPrevLevel) &&
                   Number.isFinite(+next._recPrevT) &&
                   next._recPrevLevel < thr && level >= thr &&
                   next._recPrevT >= finalStepT + 20 &&
                   reportT > finalStepT + 20 &&
                   reportT >= next._recPrevT) {
          next._recActive = reportT;
        }
      }
      // Previous-observation evidence for the next crossing check.
      // Only forward-moving report clocks update it, so a queued
      // stale report cannot rewrite the crossing history. Updates
      // are sparse (no localStorage churn at report rate): record
      // the first observation, a drop back below the threshold,
      // and the first below-threshold observation at/after the
      // window — that trio proves or refutes a post-window
      // crossing without storing every report.
      const prevT = +next._recPrevT, prevLevel = +next._recPrevLevel;
      if ((!Number.isFinite(prevT) || reportT >= prevT) &&
          (!Number.isFinite(prevT) ||
           (level < thr && prevLevel >= thr) ||
           (level < thr && prevT < finalStepT + 20 &&
            reportT >= finalStepT + 20))) {
        next._recPrevLevel = level;
        next._recPrevT = reportT;
      }
    }
  }
  if (JSON.stringify(next) !== JSON.stringify(prev)) {
    round[uid] = next;
    saveMetricLatch();
  }
}
const scanMetricLatch = () => {
  for (const [uid, s] of students) if (roster.has(uid)) observeMetrics(uid, s);
};

// Pending snapshot persistence (A2): set before the snapshot write
// is attempted, cleared only after the "ended" write succeeds, so
// a console reload mid-End still offers retry/void and re-arming
// stays blocked. Projector windows never restore it (read-only).
const PENDING_KEY = `moeterm:pending-snapshot:${room}`;
let pendingPersistError = null;   // visible in the snapshot banner
function setPendingSnapshot(p) {
  pendingSnapshot = p;
  try {
    if (TEST) return;
    if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p));
    else localStorage.removeItem(PENDING_KEY);
    pendingPersistError = null;
  } catch (err) {
    // Never silent (round 8): if the pending record cannot persist,
    // a console reload loses the retry/void block and the heat can
    // be re-armed over unrecorded results. Say so in the banner
    // (updateActivityStates renders it) and in the action error.
    pendingPersistError = p
      ? "WARNING: the pending snapshot could NOT be saved in this " +
        "browser (" + (err?.name || err?.message || err) + ") — do " +
        "not reload or close this console until the snapshot is " +
        "recorded or voided, or the results may be lost."
      : "WARNING: the saved pending snapshot could not be cleared " +
        "in this browser (" + (err?.name || err?.message || err) +
        ") — after a reload it may reappear; void it then if the " +
        "round was already recorded.";
    showActionError(localRefusal(pendingPersistError));
  }
}
if (!PROJECTOR && !TEST) {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY) || "null");
    if (p && typeof p.roundId === "string" && p.record) pendingSnapshot = p;
  } catch {}
}
let runningTimer = null;
let autoEndTimer = null;
// Declined auto-end (round 25): declining the empty/depleted/
// partial/INCOMPLETE-majority auto-end prompt used to reschedule
// the same native blocking dialog every 30 s indefinitely, freezing the
// console while the teacher diagnosed e.g. a Wi-Fi drop. Now the
// decline is remembered for the round: auto-end never asks again
// for that heat, a banner says so, and ending is the teacher's
// manual End (banner button or Activities tab) when ready.
let autoEndDeclinedRound = null;
let autoEndDeclinedActivity = null;
// Persisted so a console reload does not resurrect the blocking dialog the
// teacher already declined for this round.
const AUTOEND_DECLINED_KEY = `moeterm:autoend-declined:${room}`;
if (!PROJECTOR && !TEST) {
  try {
    const d = JSON.parse(
      localStorage.getItem(AUTOEND_DECLINED_KEY) || "null");
    if (d && typeof d.roundId === "string") {
      autoEndDeclinedRound = d.roundId;
      autoEndDeclinedActivity = d.activity || null;
    }
  } catch {}
}
const persistAutoEndDeclined = () => {
  if (PROJECTOR || TEST) return;
  try {
    if (autoEndDeclinedRound) {
      localStorage.setItem(AUTOEND_DECLINED_KEY, JSON.stringify(
        { roundId: autoEndDeclinedRound,
          activity: autoEndDeclinedActivity }));
    } else localStorage.removeItem(AUTOEND_DECLINED_KEY);
  } catch {}
};
let autoEndBannerShownFor = null;
function showAutoEndDeclinedBanner(id, detail) {
  const banner = document.getElementById("autoEndBanner");
  if (!banner) return;
  autoEndBannerShownFor = config.roundId;
  banner.textContent =
    `Auto-end paused for ${activityLabel(id)} Round ${config.heat}: ` +
    `you declined the auto-end snapshot${detail ? ` (${detail})` : ""}. ` +
    "It will not ask again for this round — use End round when you " +
    "are ready to snapshot the results.";
  const endBtn = document.createElement("button");
  endBtn.type = "button";
  endBtn.textContent = "End round now";
  endBtn.onclick = () => endHeat(id);
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = "Dismiss";
  dismiss.onclick = () => { banner.hidden = true; };
  banner.append(endBtn, dismiss);
  banner.hidden = false;
}
function syncAutoEndDeclinedBanner() {
  if (!autoEndDeclinedRound) return;
  // Config not delivered yet: do not clear a persisted decline
  // (or judge liveness) on an empty config.
  if (!TEST && !configLoadedOnce) return;
  if (config.roundId === autoEndDeclinedRound &&
      isLiveRound(autoEndDeclinedActivity)) {
    // Restored decline after a reload: surface the banner once
    // so the paused auto-end is never silent.
    if (autoEndBannerShownFor !== autoEndDeclinedRound) {
      showAutoEndDeclinedBanner(autoEndDeclinedActivity, "");
    }
    return;
  }
  // Round ended/aborted/replaced: the pause is spent.
  autoEndDeclinedRound = null;
  autoEndDeclinedActivity = null;
  persistAutoEndDeclined();
  const banner = document.getElementById("autoEndBanner");
  if (banner) banner.hidden = true;
}
let timersKey = null;         // roundId|state|startAt the timers serve
// Force the next scheduleRoundTimers() to re-arm (round 12).
// Recovery actions that clear an auto-end block (leftover hold,
// pending snapshot) call this so a live heat's auto-end is
// re-armed immediately, not left to the next config change.
const rearmRoundTimers = () => { timersKey = null; };
let resultsLoadedOnce = false; // for the pre-existing-results banner

const ALL_ROUND_STATES = ["locked", "armed", "countdown", "running", "ended",
  ...PI_PHASES];
const roundState = () =>
  ALL_ROUND_STATES.includes(config.roundState) ? config.roundState : "locked";
const isPiPhase = () => config.activeActivity === "pi-tuning" &&
  PI_PHASES.includes(roundState());
const isArmedActivity = (id) =>
  config.activeActivity === id && roundState() === "armed";
const isLiveRound = (id) =>
  config.activeActivity === id &&
  ["countdown", "running"].includes(roundState());

// The registry is written by another track against a stated seam
// (ACTIVITIES items {id, unit, title, subtitle, page,
// heats:[{n,label,duration}], board:{...}}, plus activityById and
// boardConfigFor). Load it dynamically and normalise defensively: a
// missing or malformed registry must degrade to an Activities tab
// that says so, never to a dead console.
async function loadRegistry() {
  try {
    const mod = await import("../activities.js");
    const list = Array.isArray(mod.ACTIVITIES) ? mod.ACTIVITIES : [];
    if (typeof mod.boardConfigFor === "function") boardConfigForFn = mod.boardConfigFor;
    registry = list.filter((a) => a && typeof a.id === "string" && a.id)
      .map((a) => ({
        id: a.id,
        unit: typeof a.unit === "string" || typeof a.unit === "number" ? String(a.unit) : "",
        title: typeof a.title === "string" && a.title ? a.title : a.id,
        // Overflow ends only that student's heat; everyone else
        // keeps playing (spec §3). The registry subtitle said
        // "Overflow ends the round" — correct it at render so the
        // console never teaches the wrong rule (round 23).
        subtitle: typeof a.subtitle === "string"
          ? a.subtitle.replace("Overflow ends the round",
              "Overflow ends that student's round")
          : "",
        page: typeof a.page === "string" ? a.page : "",
        available: a.available !== false,
        // Heat number travels as `n` in the stated seam and as
        // `heat` in the registry as written; accept either.
        heats: (Array.isArray(a.heats) ? a.heats : [])
          .map((h) => ({ raw: h, n: +(h?.n ?? h?.heat) }))
          .filter(({ n }) => Number.isFinite(n))
          .map(({ raw: h, n }) => ({ n,
            label: typeof h.label === "string" && h.label ? h.label : `Round ${n}`,
            shortLabel: typeof h.shortLabel === "string" && h.shortLabel
              ? h.shortLabel : null,
            mode: typeof h.mode === "string" ? h.mode : null,
            valve: typeof h.valve === "string" ? h.valve : null,
            duration: Number.isFinite(+h.duration) ? +h.duration : null,
            timeScale: Number.isFinite(+h.timeScale) && +h.timeScale > 0 ? +h.timeScale : 1,
            wallDuration: Number.isFinite(+h.wallDuration) && +h.wallDuration > 0 ? +h.wallDuration : null,
            target: Number.isFinite(+h.target) ? +h.target : null,
            peakTarget: Number.isFinite(+h.peakTarget) ? +h.peakTarget : null,
            finalStepT: Number.isFinite(+h.finalStepT) ? +h.finalStepT : null,
            peakStepT: Number.isFinite(+h.peakStepT) ? +h.peakStepT : null,
            h0: Number.isFinite(+h.h0) ? +h.h0 : null,
            schedule: typeof h.schedule === "string" ? h.schedule : "",
            finalK: Number.isFinite(+h.finalK) ? +h.finalK : null,
            measured: h.measured !== false,
            scored: h.scored !== false,
            stage: typeof h.stage === "string" ? h.stage : null,
            events: Array.isArray(h.events) ? h.events : null })),
        board: (a.board && typeof a.board === "object") ? a.board : {},
        scoreCharge: Number.isFinite(+a.scoreCharge) ? +a.scoreCharge : 1.7,
        travelCharge: Number.isFinite(+a.travelCharge) ? +a.travelCharge : 0,
        settleSlack: Number.isFinite(+a.settleSlack) ? +a.settleSlack : 0,
      }));
    if (!registry.length) registryError = "the registry lists no activities";
  } catch (err) {
    registry = [];
    registryError = err?.message || String(err);
  }
  registryLoaded = true;
  registry = registry.filter((a) => a.id !== "disturbance-rejection");
  // Exact late-entry charge for snapshot cross-field checks. The
  // core is the authority on the SP schedule; if it cannot load,
  // buildSnapshot falls back to a conservative final-segment floor.
  try {
    const core = await import("../tank-core.js");
    if (typeof core.lateEntryCharge === "function") {
      lateChargeFn = core.lateEntryCharge;
    }
    if (typeof core.uSteady === "function") uSteadyFn = core.uSteady;
  } catch { lateChargeFn = null; uSteadyFn = null; }
  try {
    const core110 = await import("../unit110-core.js");
    if (typeof core110.lateEntryCharge === "function")
      lateCharge110Fn = core110.lateEntryCharge;
    if (typeof core110.validEvents === "function")
      validEvents110Fn = core110.validEvents;
  } catch { lateCharge110Fn = null; }
  try { blendCore = await import("../unit210-core.js"); }
  catch { blendCore = null; }
  try { distCore = await import("../unit300-core.js"); }
  catch { distCore = null; }
  buildActivityRows();
  scanMetricLatch();  // recovery-window timing needs registry targets
  timersKey = null;   // durations known now: re-arm round timers
  if (configLoadedOnce) checkLeftoverRound();
  updateActivityStates();
}

// Board config from the registry, sanitised to what the database
// rules admit under config: scalar values, string arrays (fields),
// and one-level string maps (labels/units/precisions — precisions are
// strings by contract §7). Unknown keys are dropped rather than
// written, so a registry typo cannot fail the whole Arm write.
// Every config key Arm may write for the board. Arm writes ALL of
// them — the new activity's value, or null to clear — so a previous
// activity's sortBy/plot/spark keys/labels cannot linger in config
// (update() merges) and silently shape the next activity's board
// (round 10).
const BOARD_CONFIG_KEYS = ["sortBy", "sortDir", "plot", "sparkKey",
  "sparkKey2", "sparkRefKey", "barMin", "barMax", "sparkMin",
  "sparkMax", "fields", "labels", "units", "precisions"];
function boardConfigForActivity(activity) {
  let raw = null;
  if (boardConfigForFn) {
    for (const arg of [activity.id, activity]) {
      try { raw = boardConfigForFn(arg); } catch { raw = null; }
      if (raw && typeof raw === "object") break;
    }
  }
  if (!raw || typeof raw !== "object") raw = activity.board || {};
  const out = {};
  for (const k of ["sortBy", "sortDir", "plot", "sparkKey", "sparkKey2", "sparkRefKey"]) {
    if (typeof raw[k] === "string" && raw[k] && raw[k].length <= 64) out[k] = raw[k];
  }
  for (const k of ["barMin", "barMax", "sparkMin", "sparkMax"]) {
    if (Number.isFinite(+raw[k]) && raw[k] !== "" && raw[k] != null) out[k] = +raw[k];
  }
  if (Array.isArray(raw.fields)) {
    const fields = raw.fields.filter((f) => typeof f === "string" && f && f.length <= 64);
    if (fields.length) out.fields = fields;
  }
  for (const k of ["labels", "units", "precisions"]) {
    const m = raw[k];
    if (m && typeof m === "object" && !Array.isArray(m)) {
      const clean = {};
      for (const [key, v] of Object.entries(m)) {
        if (key.length <= 64 && (typeof v === "string" || typeof v === "number")) {
          clean[key] = String(v).slice(0, 64);
        }
      }
      if (Object.keys(clean).length) out[k] = clean;
    }
  }
  return out;
}

function buildActivityRows() {
  const el = document.getElementById("activityList");
  el.textContent = "";
  activityRows.clear();
  if (!registry.length) {
    const d = document.createElement("div");
    d.className = "empty";
    d.textContent = `Activities unavailable (${registryError || "registry not loaded"}). ` +
      `Roll Call and the Live Board are unaffected.`;
    el.appendChild(d);
    // Fallback round controls: a registry failure must never strand
    // a live round with no way to end, abort, or disarm it. These
    // act on whatever config currently names.
    const row = document.createElement("div");
    row.className = "activity-row";
    const head = document.createElement("div");
    head.className = "activity-head";
    const unit = document.createElement("div");
    unit.className = "activity-unit"; unit.textContent = "FALLBACK";
    const mid = document.createElement("div");
    const title = document.createElement("div");
    title.className = "activity-title"; title.textContent = "Round control (no registry)";
    const sub = document.createElement("div");
    sub.className = "activity-sub"; sub.id = "fallbackSub";
    mid.append(title, sub);
    const state = document.createElement("span");
    state.className = "activity-state"; state.id = "fallbackState";
    head.append(unit, mid, state);
    const controls = document.createElement("div");
    controls.className = "activity-controls";
    const endBtn = document.createElement("button");
    endBtn.type = "button";
    endBtn.className = "btn-end";
    endBtn.textContent = "End round (snapshot)";
    endBtn.onclick = () => config.activeActivity && endHeat(config.activeActivity);
    const abortBtn = document.createElement("button");
    abortBtn.type = "button";
    abortBtn.className = "btn-abort";
    abortBtn.textContent = "Abort round (no snapshot)";
    abortBtn.onclick = () => abortHeat(config.activeActivity);
    const disarmBtn = document.createElement("button");
    disarmBtn.type = "button";
    disarmBtn.className = "btn-disarm";
    disarmBtn.textContent = "Disarm";
    disarmBtn.onclick = () => disarmActivity(config.activeActivity,
      { recovery: true });
    controls.append(endBtn, abortBtn, disarmBtn);
    row.append(head, controls);
    el.appendChild(row);
    activityRows.set("__fallback", { row, state, sub, heatBtns: new Map(),
      connected: document.createElement("span"),
      clock: document.createElement("span"),
      armBtn: Object.assign(document.createElement("button"), { type: "button" }),
      startBtn: Object.assign(document.createElement("button"), { type: "button" }),
      endBtn, abortBtn, disarmBtn,
      submitted: document.createElement("span"),
      missing: document.createElement("div") });
    return;
  }
  for (const a of registry) {
    // Unit 200 has its own panel (#piPanel) with phase controls;
    // a generic Arm/Start row for it would read COMING LATER even
    // after unlock (heats[] is empty by design) and duplicate it.
    if (a.id === "pi-tuning") continue;
    if (!selectedHeat.has(a.id)) {
      selectedHeat.set(a.id, a.heats[0]?.n ?? 1);
    }
    const row = document.createElement("div");
    row.className = "activity-row";
    const head = document.createElement("div");
    head.className = "activity-head";
    const unit = document.createElement("div");
    unit.className = "activity-unit";
    unit.textContent = a.unit ? `UNIT ${a.unit}` : "";
    const mid = document.createElement("div");
    const title = document.createElement("div");
    title.className = "activity-title";
    title.textContent = a.title;
    const sub = document.createElement("div");
    sub.className = "activity-sub";
    sub.textContent = a.subtitle;
    mid.append(title, sub);
    const state = document.createElement("span");
    state.className = "activity-state";
    state.textContent = "LOCKED";
    head.append(unit, mid, state);
    const controls = document.createElement("div");
    controls.className = "activity-controls";
    const heatLbl = document.createElement("span");
    heatLbl.className = "lbl";
    heatLbl.textContent = "Round";
    controls.appendChild(heatLbl);
    const heatBtns = new Map();
    for (const h of a.heats) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "heat-btn";
      b.textContent = h.shortLabel || h.label;
      b.title = h.schedule ? `${h.label} — ${h.schedule}` : h.label;
      b.setAttribute("aria-pressed", "false");
      b.onclick = () => chooseHeat(a.id, h.n);
      heatBtns.set(h.n, b);
      controls.appendChild(b);
    }
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    const connected = document.createElement("span");
    connected.className = "connected-count";
    const clock = document.createElement("span");
    clock.className = "heat-clock";
    const armBtn = document.createElement("button");
    armBtn.type = "button";
    armBtn.className = "btn-arm";
    armBtn.textContent = "Arm";
    armBtn.onclick = () => armActivity(a.id);
    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "primary btn-start";
    startBtn.textContent = "Start round";
    startBtn.onclick = () => {
      // AudioContext must be created/resumed in the Start gesture.
      if (a.id === "disturbance-rejection") drainPlayer?.unlock();
      startHeat(a.id);
    };
    const endBtn = document.createElement("button");
    endBtn.type = "button";
    endBtn.className = "btn-end";
    endBtn.textContent = "End round";
    endBtn.onclick = () => endHeat(a.id);
    const abortBtn = document.createElement("button");
    abortBtn.type = "button";
    abortBtn.className = "btn-abort";
    abortBtn.textContent = "Abort (no snapshot)";
    abortBtn.onclick = () => abortHeat(a.id);
    const disarmBtn = document.createElement("button");
    disarmBtn.type = "button";
    disarmBtn.className = "btn-disarm";
    disarmBtn.textContent = "Disarm";
    disarmBtn.onclick = () => disarmActivity(a.id);
    const missing = document.createElement("div");
    missing.className = "missing-names";
    // Live X/N submitted counter for the set-and-run tuning
    // rounds (Unit 100 R2/R3); fixed slot after Disarm.
    const submitted = document.createElement("span");
    submitted.className = "submitted-count";
    submitted.setAttribute("aria-live", "polite");
    let practiceToggle = null;
    if (a.id === "blending" || a.id === "distillation") {
      const lbl = document.createElement("label");
      lbl.className = "practice-toggle";
      const practiceInput = document.createElement("input");
      practiceInput.type = "checkbox";
      practiceInput.dataset.focusKey = `${a.id}-practice`;
      // Capture the input itself: practiceToggle is reassigned to
      // the label below, and a closure over it would read
      // label.checked (undefined) and always arm scored.
      practiceInput.onchange = () =>
        practiceRerun.set(a.id, practiceInput.checked);
      practiceToggle = practiceInput;
      lbl.append(practiceToggle,
        document.createTextNode(
          " Practice re-run (not counted; default when results exist)"));
      practiceToggle = lbl;  // row record holds the label wrapper
      practiceToggle.input = lbl.querySelector("input");
    }
    // Deterministic row break (layout stability): actions always
    // start row 2; Abort is always present (gated when not live),
    // never hidden, so Start cannot shove Disarm to a new line.
    const controlsBreak = document.createElement("span");
    controlsBreak.className = "controls-break";
    controlsBreak.setAttribute("aria-hidden", "true");
    controls.append(spacer, clock, connected, controlsBreak, armBtn,
      startBtn, endBtn, abortBtn, disarmBtn, submitted,
      ...(practiceToggle ? [practiceToggle] : []), missing);
    row.append(head, controls);
    el.appendChild(row);
    activityRows.set(a.id, { row, state, heatBtns, connected, clock,
      armBtn, startBtn, endBtn, abortBtn, disarmBtn, missing,
      submitted, practiceToggle });
  }
  // 7-step sequence order top-to-bottom: U100 R1-R4, U110 R1-R2
  // (+ teacher drain panel), U200 Stages 1-4 (+ Enable), then
  // Units 210/300. The PI and drain panels are static HTML after
  // the list; move them into sequence position once rows exist.
  const piPanel = document.getElementById("piPanel");
  const drainPanel = document.getElementById("drainSoundPanel");
  const u110Row = activityRows.get("disturbance-rejection")?.row;
  const u210Row = activityRows.get("blending")?.row;
  if (u110Row && drainPanel) u110Row.after(drainPanel);
  if (piPanel) {
    if (u210Row) u210Row.before(piPanel);
    else if (drainPanel) drainPanel.after(piPanel);
  }
}

// Heat duration from the registry (seconds), or null if unknown.
function heatDuration(id, heat) {
  const a = registry.find((x) => x.id === id);
  const h = a?.heats.find((x) => x.n === +heat);
  return Number.isFinite(h?.duration) && h.duration > 0 ? h.duration : null;
}
// MT-003 plant vs wall: heat duration is PLANT seconds (report
// clock t, survived, joinedElapsed, schedules). U210 runs 2.5x
// (110 plant = 44 wall), U300 scored 3x (130 plant = 43.3 wall);
// step-test 360 is already a wall timeout (timeScale 1). Wall
// timers/clocks use heatWallDuration; report-coherence compares
// plant elapsed (wall elapsed x timeScale) with plant fields.
function heatTimeScale(id, heat) {
  const a = registry.find((x) => x.id === id);
  const h = a?.heats.find((x) => x.n === +heat);
  return Number.isFinite(h?.timeScale) && h.timeScale > 0 ? h.timeScale : 1;
}
function heatWallDuration(id, heat) {
  const a = registry.find((x) => x.id === id);
  const h = a?.heats.find((x) => x.n === +heat);
  if (Number.isFinite(h?.wallDuration) && h.wallDuration > 0)
    return h.wallDuration;
  const d = heatDuration(id, heat);
  return d === null ? null : d / heatTimeScale(id, heat);
}
// Latest results record per activity+heat: re-running a heat keeps
// every record, but standings and completed marks count only the
// latest run of each heat.
function latestRecords() {
  const byKey = new Map();
  for (const rec of sortedResults()) {
    if (rec.partial || rec.practice) continue; // partials/practice never count
    const key = `${rec.activity}|${rec.heat}`;
    if (!byKey.has(key)) byKey.set(key, rec);   // sortedResults: newest first
  }
  return [...byKey.values()];
}
const completedHeatKeys = () =>
  new Set(latestRecords().map((r) => `${r.activity}|${r.heat}`));
const fmtClock = (sec) => {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
// Fresh RUNNING reports still arriving for this round? At auto-end
// time that means final FINISHED reports are in flight (slow Wi-Fi,
// throttled tab): snapshotting now would record those students
// INCOMPLETE through no fault of theirs.
function freshRunningReports(id) {
  const nowServer = Date.now() + serverOffset;
  for (const uid of roster.keys()) {
    const s = students.get(uid);
    if (!s || s.activity !== id) continue;
    if (+s.data?.heat !== +config.heat) continue;
    const rr = reportRoundId(s);
    if (rr !== config.roundId) continue;
    if (s.data?.status !== "RUNNING") continue;
    const age = nowServer - (+s.serverTs || 0);
    if (age >= -5000 && age < 2500) return true;
  }
  return false;
}
// Round timers, (re-)armed from config alone so a console reload
// during countdown/running restores the running flip, the heat
// clock, and auto-end. Auto-end fires at startAt + wallDuration + 3 s (MT-003)
// (3 s of grace for final reports to land before the snapshot),
// deferred up to 10 s further while fresh RUNNING reports are
// still arriving (round 7) — final reports in flight land first.
function scheduleRoundTimers() {
  if (PROJECTOR) return;   // read-only wall: never ends a heat
  const st = roundState();
  // serverOffset is part of the key: timers computed before the
  // offset landed (or before it changed) are re-armed with the
  // corrected clock instead of firing on the laptop's raw clock.
  // The auto-end BLOCKERS are part of the key too (round 12):
  // leftoverHold and a pending snapshot suppress auto-end, and
  // clearing either (explicit adopt, retry/void of the pending
  // snapshot, voiding a recorded heat that discharges it) must
  // re-arm the timer. Without them in the key, a tryAutoEnd that
  // fired while blocked returned without rescheduling and the
  // unchanged key meant scheduleRoundTimers never re-armed it —
  // the recovered heat then ran forever with no auto-end.
  const key = `${config.roundId || ""}|${st}|${config.startAt || ""}` +
    `|${serverOffsetKnown ? serverOffset : "?"}` +
    `|hold:${leftoverHold || ""}|pending:${pendingSnapshot?.roundId || ""}`;
  if (key === timersKey) return;
  timersKey = key;
  clearTimeout(runningTimer);
  clearTimeout(autoEndTimer);
  if (!["countdown", "running"].includes(st) ||
      !Number.isFinite(+config.startAt)) return;
  const id = config.activeActivity;
  const roundId = config.roundId;
  const startAt = +config.startAt;
  const nowServer = () => Date.now() + serverOffset;
  if (st === "countdown") {
    runningTimer = setTimeout(async () => {
      if (config.roundId === roundId && roundState() === "countdown") {
        try { await writeConfig({ roundState: "running" }); }
        catch { /* startAt still governs the heat */ }
        updateActivityStates();
      }
    }, Math.max(0, startAt - nowServer()));
  }
  const duration = heatWallDuration(id, config.heat); // MT-003 wall s
  if (duration !== null) {
    // Fires from countdown too: if the running flip never landed
    // (console closed at startAt), the heat still ends on time
    // instead of running forever in countdown state.
    const deferDeadline = startAt + (duration + 3 + 10) * 1000;
    const tryAutoEnd = () => {
      if (config.roundId !== roundId || !isLiveRound(id)) return;
      if (!latchClockReady()) {
        // Round 25: never auto-end on the raw laptop clock — a
        // skewed takeover console could end (and snapshot) a heat
        // still running. Poll; the offset listener re-arms timers
        // on arrival, and manual End remains available meanwhile.
        autoEndTimer = setTimeout(tryAutoEnd, 1000);
        return;
      }
      if (autoEndDeclinedRound === roundId) return;  // round 25 banner
      if (leftoverHold === roundId || pendingSnapshot) {
        // Blocked, not cancelled (round 12): poll until the
        // leftover/pending recovery action clears the block, then
        // auto-end fires. The key change above also re-arms via
        // scheduleRoundTimers; this covers a block cleared without
        // an intervening updateActivityStates tick.
        autoEndTimer = setTimeout(tryAutoEnd, 1000);
        return;
      }
      if (nowServer() < deferDeadline && freshRunningReports(id)) {
        autoEndTimer = setTimeout(tryAutoEnd, 1000);
        return;
      }
      endHeat(id, { auto: true });
    };
    autoEndTimer = setTimeout(tryAutoEnd,
      Math.max(0, startAt + (duration + 3) * 1000 - nowServer()));
  }
}
// Persistent active unit/stage header chip (P2-4): named on
// every tab, not only the Live Board header.
function updateActiveUnitChip() {
  const el = document.getElementById("activeUnitChip");
  if (!el) return;
  const id = config.activeActivity;
  const st = roundState();
  let text = "No active unit";
  let live = false;
  if (id && st !== "locked") {
    const a = registry.find((x) => x.id === id);
    const label = a
      ? `${a.unit ? `Unit ${a.unit} — ` : ""}${a.title}` : id;
    const stage = id === "pi-tuning"
      ? `Stage ${config.heat ?? "—"}`
      : config.heat != null ? roundLabel(config.heat) : "—";
    text = `${label} · ${stage} · ${st.toUpperCase()}`;
    live = ["countdown", "running", ...PI_PHASES].includes(st);
  }
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle("live", live);
}
function updateBoardHeader() {
  updateActiveUnitChip();
  const el = document.getElementById("boardHeader");
  if (!el) return;
  const st = roundState();
  const id = config.activeActivity;
  if (!id || st === "locked") { el.hidden = true; return; }
  const a = registry.find((x) => x.id === id);
  const label = a ? `${a.unit ? `Unit ${a.unit} — ` : ""}${a.title}` : id;
  let clock = "";
  if (["countdown", "running"].includes(st) &&
      Number.isFinite(+config.startAt)) {
    const elapsed = (Date.now() + serverOffset - +config.startAt) / 1000;
    const duration = heatWallDuration(id, config.heat);
    clock = elapsed < 0 ? ` · starting in ${fmtClock(-elapsed)}`
      : duration !== null
        ? ` · ${fmtClock(elapsed)} / ${fmtClock(duration)}`
        : ` · ${fmtClock(elapsed)}`;
  }
  const stateLabel = st === "ended" &&
      ["aborted", "voided", "partial"].includes(config.endKind)
    ? `ENDED (${config.endKind.toUpperCase()})` : st.toUpperCase();
  const text = `${label} · ${config.heat != null ? roundLabel(config.heat) : "—"} · ${stateLabel}${clock}`;
  if (el.textContent !== text) el.textContent = text;
  el.hidden = false;
}
// Pending-snapshot indicator, visible on the board (hence on the
// projector wall): either this console holds a failed/pending
// snapshot, or the heat clock has run out and no results record
// exists for the round yet — the class can see results are coming,
// not lost. The second form works on any projector machine.
function updatePendingIndicator() {
  let text = "";
  if (pendingSnapshot) {
    text = "Results snapshot pending — not yet recorded. " +
      "Retry or void it from the Activities tab.";
  } else if (["countdown", "running"].includes(roundState()) &&
      config.roundId && !resultsRecords.has(config.roundId) &&
      Number.isFinite(+config.startAt)) {
    const duration = heatWallDuration(config.activeActivity, config.heat);
    const elapsed = (Date.now() + serverOffset - +config.startAt) / 1000;
    if (duration !== null && elapsed > duration + 3) {
      text = "Round finished — results snapshot pending from the " +
        "instructor console.";
    }
  }
  for (const id of ["pendingBanner", "pendingBannerAwards"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !text;
  }
}
function updateHeatClocks() {
  updateBoardHeader();
  updatePendingIndicator();
  const st = roundState();
  for (const a of registry) {
    const rec = activityRows.get(a.id);
    if (!rec?.clock) continue;
    let text = "";
    if (config.activeActivity === a.id &&
        ["countdown", "running"].includes(st) &&
        Number.isFinite(+config.startAt)) {
      const elapsed = (Date.now() + serverOffset - +config.startAt) / 1000;
      const duration = heatWallDuration(a.id, config.heat);
      text = elapsed < 0
        ? `Starting in ${fmtClock(-elapsed)}`
        : duration !== null
          ? `${fmtClock(elapsed)} / ${fmtClock(duration)}`
          : fmtClock(elapsed);
    }
    if (rec.clock.textContent !== text) rec.clock.textContent = text;
  }
}

// Unknown activity/heat recovery (round 11): config can name an
// activity the registry does not know (renamed id, older console,
// hand-edited config) or a heat the activity does not define. No
// registry row then matches, so without this row the teacher had
// NO Disarm/Abort for the round config actually names — a live
// unknown round could only be Reset. The recovery row is always
// present in that state: Abort for a live round, Disarm (clearing
// config to locked/no activity) in every state.
// Unknown-round test against an arbitrary config object (round 28):
// Arm's fresh re-read judges the FRESH config with this, not the
// possibly-empty local copy a pre-load console holds.
function unknownRoundIn(cfg, st) {
  const id = cfg.activeActivity;
  if (!id || !registryLoaded || !registry.length) return null;
  const a = registry.find((x) => x.id === id);
  if (!a) return { id, heat: cfg.heat, why: "unknown activity" };
  // F02: PI Tuning has heats[] empty by design; config.heat is
  // the instructor stage 1-4 (legacy competitions ran heat 0).
  // Its ENDED config (End/abort from reveal/rematch) is a known,
  // cleanly-finished state, not an unknown round — otherwise the
  // RECOVERY row blocked arming the next unit (200 -> 210) until a
  // manual Disarm. A pi-tuning config in any other non-PI state
  // (armed/countdown/running) or with heat outside 0-4 stays
  // unknown.
  if (st !== "locked" &&
      !(id === "pi-tuning" && Number.isInteger(+cfg.heat) &&
        +cfg.heat >= 0 && +cfg.heat <= 4 &&
        (PI_PHASES.includes(st) || st === "ended")) &&
      !a.heats.some((h) => h.n === +cfg.heat)) {
    return { id, heat: cfg.heat, why: "unknown round" };
  }
  return null;
}
function configUnknownRound() {
  return unknownRoundIn(config, roundState());
}
function updateUnknownRecovery() {
  const el = document.getElementById("unknownRecovery");
  if (!el) return;
  const unknown = configUnknownRound();
  if (!unknown) { el.hidden = true; el.textContent = ""; return; }
  const st = roundState();
  const live = ["countdown", "running"].includes(st);
  const sig = `${unknown.id}|${unknown.heat}|${st}|${config.roundId || ""}` +
    `|${consoleBusy()}|${!!pendingSnapshot}`;
  if (el.dataset.sig === sig && !el.hidden) return;
  el.dataset.sig = sig;
  el.hidden = false;
  el.textContent = "";
  const head = document.createElement("div");
  head.className = "activity-head";
  const unit = document.createElement("div");
  unit.className = "activity-unit"; unit.textContent = "RECOVERY";
  const mid = document.createElement("div");
  const title = document.createElement("div");
  title.className = "activity-title";
  title.textContent = `Config names ${unknown.id} · Round ${unknown.heat ?? "—"}`;
  const sub = document.createElement("div");
  sub.className = "activity-sub";
  sub.textContent = `${unknown.why} — no registry row controls this ` +
    `round (${st}${config.roundId ? `, round ${config.roundId}` : ""}). ` +
    `Abort ends it without a snapshot; Disarm clears config back ` +
    `to locked with no active activity.` +
    (pendingSnapshot
      ? ` Both wait until the pending snapshot for round ` +
        `${pendingSnapshot.roundId} is retried or voided.` : "");
  mid.append(title, sub);
  const state = document.createElement("span");
  state.className = "activity-state running";
  state.textContent = st.toUpperCase();
  head.append(unit, mid, state);
  const controls = document.createElement("div");
  controls.className = "activity-controls";
  const abortBtn = document.createElement("button");
  abortBtn.type = "button";
  abortBtn.className = "btn-abort";
  abortBtn.textContent = "Abort (no snapshot)";
  gateButton(abortBtn,
    consoleBusy() ? "busy"
    : pendingSnapshot ? "Abort NOT applied: a results snapshot " +
        "is pending — retry or void it first (Activities tab)."
    : !live ? "Abort NOT applied: this round is not live."
    : null, consoleBusy() ? "busy" : null);
  abortBtn.onclick = () => abortHeat(unknown.id);
  const disarmBtn = document.createElement("button");
  disarmBtn.type = "button";
  disarmBtn.className = "btn-disarm";
  disarmBtn.textContent = "Disarm / clear config";
  gateButton(disarmBtn,
    consoleBusy() ? "busy"
    : pendingSnapshot ? "Disarm NOT applied: a results snapshot " +
        "is pending — retry or void it first (Activities tab)."
    : null, consoleBusy() ? "busy" : null);
  disarmBtn.onclick = () =>
    disarmActivity(unknown.id, { recovery: true });
  controls.append(abortBtn, disarmBtn);
  el.append(head, controls);
}

// Armed-state banner on Roll Call (round 34): an armed heat was
// invisible from Roll Call — the leftover check covers only
// countdown/running, so a teacher who armed then closed (or
// switched back to Roll Call) saw no ARMED text anywhere, and
// the next class could be auto-navigated into the old standby
// on joining before anyone noticed. The banner shows whenever
// config is armed (leftover or just armed), naming the activity
// and heat and the way out; it is not dismissible while armed,
// so it cannot be waved away and forgotten. Projector windows
// hide .console-banner in CSS and never show it.
function syncArmedBanner() {
  const badge = document.getElementById("phaseBadge");
  if (!badge) return;
  const rs = typeof roundState === "function" ? roundState() : (config ? config.roundState : null);
  const label = config && config.activeActivity ? activityLabel(config.activeActivity) : "";
  let phase = "IDLE";
  if (config && config.paused) phase = "PAUSED";
  else if (rs === "ended") phase = "ENDED";
  else if (rs === "armed" || rs === "countdown") phase = label ? "ARMED: " + label : "ARMED";
  else if (config && (config.disturbanceActive === true || (Array.isArray(config.disturbances) && config.disturbances.some((d) => d && d.active === true)))) phase = "DISTURBANCE";
  else if (rs === "running" || rs === "submit" || rs === "reveal" || rs === "rematch") phase = "SYNCED";
  if (badge.dataset.sig === phase) return;
  badge.dataset.sig = phase;
  badge.textContent = phase;
}

// Unit 110 drain drip (teacher computer only): follow the live
// round from config alone, like scheduleRoundTimers, so a console
// reload mid-round rejoins at the current drain multiplier. The
// confined ?projector=1 tab never plays (the console tab, incl.
// its wall view, is the one sound source — no doubling). Dripping
// starts at startAt, never during the countdown, and stops when
// the round leaves countdown/running (end/abort/disarm/activity
// change) or at the round duration.
// Hard stop, called directly by every end/abort/disarm/arm
// (activity-switch) handler so no drip can linger past game
// over waiting for the next config tick. Clearing the sync key
// lets a still-live round (declined prompt) re-sync phase-
// anchored on the next updateActivityStates, with no burst.
function stopDrainSound() {
  drainSyncKey = null;
  drainPlayer?.stop();
  const stateEl = document.getElementById("drainSoundState");
  if (stateEl && stateEl.textContent !== "READY")
    stateEl.textContent = "READY";
}
function syncDrainSound() {
  if (!drainPlayer) return;
  // Teacher-only: the confined ?projector=1 tab never plays.
  const heat = +config.heat;
  const duration = heatDuration("disturbance-rejection", heat);
  const live = !PROJECTOR &&
    config.activeActivity === "disturbance-rejection" &&
    ["countdown", "running"].includes(roundState()) &&
    Number.isFinite(+config.startAt) &&
    // No stale duration fallback and no heat clamp: the round
    // must name a registry heat with a known duration. Until
    // the registry/core load, stay silent; readiness is in the
    // sync key below, so loading re-syncs a live round.
    duration !== null;
  const stateEl = document.getElementById("drainSoundState");
  if (!live) {
    if (drainSyncKey !== null) stopDrainSound();
    if (stateEl && stateEl.textContent !== "READY")
      stateEl.textContent = "READY";
    return;
  }
  const key = `${config.roundId || ""}|${config.startAt}|${heat}|` +
    `${JSON.stringify(config.disturbances || null)}|` +
    `${serverOffsetKnown ? serverOffset : "?"}|` +
    `registry:${registryLoaded ? 1 : 0}|` +
    `core110:${validEvents110Fn ? 1 : 0}|dur:${duration}`;
  if (key === drainSyncKey) return;
  drainSyncKey = key;
  const events = validEvents110Fn
    ? validEvents110Fn(heat, config.disturbances)
    : (registry.find((x) => x.id === "disturbance-rejection")
        ?.heats.find((h) => h.n === heat)?.events || []);
  const startAtMs = +config.startAt - serverOffset;
  // Phase-anchored q_ref(t) scheduler (drain-sound.js): impacts
  // on the deterministic t=0 schedule, hard stop at endAtMs.
  drainPlayer.syncRound({ startAtMs,
    endAtMs: startAtMs + duration * 1000, events });
  if (stateEl) stateEl.textContent = "DRIPPING";
}
async function initDrainSoundControls() {
  // Teacher-only: never even load the player on ?projector=1.
  if (PROJECTOR) {
    const panel = document.getElementById("drainSoundPanel");
    if (panel) panel.hidden = true;
    return;
  }
  const statusEl = document.getElementById("drainSoundStatus");
  try {
    const mod = await import("../drain-sound.js");
    drainPlayer = mod.createDrainSoundPlayer({
      storage: localStorage,
      onStatus: (msg) => {
        if (msg !== "ready" && statusEl) statusEl.textContent = msg;
      },
    });
  } catch {
    if (statusEl) statusEl.textContent =
      "Drain drip sound unavailable (module failed to load); " +
      "the round itself is unaffected.";
    return;
  }
  const volEl = document.getElementById("drainSoundVolume");
  const muteBtn = document.getElementById("drainSoundMute");
  const testBtn = document.getElementById("drainSoundTest");
  if (volEl) {
    volEl.value = String(Math.round(drainPlayer.volume * 100));
    volEl.addEventListener("input", () =>
      drainPlayer.setVolume(+volEl.value / 100));
  }
  const showMute = () => {
    if (!muteBtn) return;
    muteBtn.textContent = drainPlayer.muted ? "Unmute" : "Mute";
    muteBtn.setAttribute("aria-pressed", String(drainPlayer.muted));
  };
  if (muteBtn) muteBtn.onclick = () => {
    drainPlayer.setMuted(!drainPlayer.muted); showMute();
  };
  showMute();
  if (testBtn) testBtn.onclick = () => { if (!PROJECTOR) drainPlayer.testDrip(); };
  drainSyncKey = null;   // force sync if a round is already live
  syncDrainSound();
}

// In-place state refresh only — rows and buttons are never rebuilt
// here, so a click can never be eaten by a re-render (the roster-row
// lesson). Called on config changes and the 2 s presence tick.
function updateActivityStates() {
  syncArmedBanner();
  syncAutoEndDeclinedBanner();
  scheduleRoundTimers();
  syncDrainSound();
  updatePiPanel();
  updateHeatClocks();
  updateUnknownRecovery();
  const busy = consoleBusy();
  const st = roundState();
  const completed = completedHeatKeys();
  // Connected for THIS activity+heat: fresh report naming both.
  // Anyone else on the roster is named as missing, so the teacher
  // can see who has not arrived before pressing Start.
  const connectedUids = (id, heat) => new Set([...roster.keys()].filter((uid) => {
    const s = students.get(uid);
    if (!isLive(s) || s.activity !== id || +s.data?.heat !== +heat) return false;
    // In a live round only reports naming that round count as
    // present; while armed (no round yet) only roundId-less
    // standby reports do.
    return config.roundId ? reportRoundId(s) === config.roundId
      : !reportRoundId(s);
  }));
  for (const a of registry) {
    const rec = activityRows.get(a.id);
    if (!rec) continue;
    const armed = isArmedActivity(a.id);
    const live = isLiveRound(a.id);
    const ended = config.activeActivity === a.id && st === "ended";
    rec.row.classList.toggle("armed", armed);
    rec.row.classList.toggle("running", live);
    rec.state.className = "activity-state" +
      (armed ? " armed" : live ? " running" : "");
    rec.state.textContent = armed ? "ARMED"
      : live ? (st === "countdown" ? "COUNTDOWN" : "RUNNING")
      : ended ? "ENDED"
      : ((!a.available && !TEST) || !a.heats.length) ? "COMING LATER" : "LOCKED";
    // While this activity is the configured one, the console's heat
    // choice follows config CHANGES (another window may have armed
    // it) — but only changes, so a heat button pressed here is not
    // reverted by the tick before its own config write lands.
    if ((armed || live) && Number.isFinite(+config.heat) &&
        configHeatSeen.get(a.id) !== +config.heat) {
      configHeatSeen.set(a.id, +config.heat);
      selectedHeat.set(a.id, +config.heat);
    }
    for (const [n, b] of rec.heatBtns) {
      b.setAttribute("aria-pressed", String(selectedHeat.get(a.id) === n));
      // Completed heats are marked; re-running one is allowed and
      // replaces it in the standings (latest record counts).
      const hd = a.heats.find((h) => h.n === n);
      const label = hd?.shortLabel || hd?.label || `Round ${n}`;
      const marked = completed.has(`${a.id}|${n}`) ? `${label} ✓` : label;
      if (b.textContent !== marked) b.textContent = marked;
      if (!b.classList.contains("gate-disabled"))
        b.title = (hd?.schedule ? `${hd.label} — ${hd.schedule}` : hd?.label || "") +
          (completed.has(`${a.id}|${n}`)
            ? " · Already run — re-running replaces it in the standings" : "");
      gateButton(b,
        busy ? "busy"
        : pendingSnapshot ? `Round change NOT applied: a results ` +
            `snapshot for round ${pendingSnapshot.roundId} is ` +
            `pending — retry or void it first, so its results ` +
            `cannot be overwritten.`
        : live ? "Round change NOT applied: a round is live — " +
            "end or abort it before choosing another round."
        : heatInFlight ? "Round change is already in progress — " +
            "wait for it to finish."
        : null, busy ? "busy" : null);
    }
    if (rec.practiceToggle?.input) {
      const want = practiceChoiceFor(a.id);
      if (rec.practiceToggle.input.checked !== want &&
          document.activeElement !== rec.practiceToggle.input)
        rec.practiceToggle.input.checked = want;
      rec.practiceToggle.input.disabled = busy || live;
    }
    const heatNow = (armed || live) ? +config.heat : selectedHeat.get(a.id);
    const conn = (armed || live) ? connectedUids(a.id, heatNow) : new Set();
    rec.connected.textContent = (armed || live)
      ? `${conn.size} / ${roster.size} connected` : "";
    // Set-and-run tuning rounds (U100 R2 P-only / R3 PI): live
    // X/N submitted from reports naming this round (standby
    // reports carry no roundId and submitted=false until the
    // running window, so they never inflate the count).
    if (rec.submitted) {
      const tuning = a.id === "tank-level" && [2, 3].includes(+heatNow) &&
        config.activeActivity === a.id && (armed || live || ended);
      if (!tuning) {
        if (rec.submitted.textContent) rec.submitted.textContent = "";
      } else {
        let x = 0;
        for (const uid of roster.keys()) {
          const s = students.get(uid);
          if (s && s.activity === a.id && +s.data?.heat === +heatNow &&
              s.data?.submitted === true &&
              (!config.roundId || reportRoundId(s) === config.roundId)) x++;
        }
        const text = `${x}/${roster.size} submitted`;
        if (rec.submitted.textContent !== text)
          rec.submitted.textContent = text;
      }
    }
    if (rec.missing) {
      const missing = (armed || live)
        ? [...roster.entries()].filter(([uid]) => !conn.has(uid))
            .map(([, r]) => r.name) : [];
      const text = missing.length
        ? `Not in this round yet: ${missing.join(", ")}` : "";
      if (rec.missing.textContent !== text) rec.missing.textContent = text;
    }
    const anotherLive = ["countdown", "running", ...PI_PHASES].includes(st) &&
      config.activeActivity !== a.id;
    // Arm is from locked/ended only (§13.1, round 28): another
    // activity sitting ARMED blocks Arm here too — previously only
    // a live round did, so arming B over armed A silently
    // re-navigated the class to a new armId.
    const anotherArmed = st === "armed" && config.activeActivity !== a.id;
    // An unknown round config names must be recovered (disarm/abort)
    // before anything arms over it — including this activity's own
    // row when the unknown is its heat.
    const unknownBlocks = !!configUnknownRound();
    rec.armBtn.textContent = armed ? "Armed" : "Arm";
    const pendingReason = (what) => pendingSnapshot
      ? `${what} NOT applied: a results snapshot for round ` +
        `${pendingSnapshot.roundId} is pending — retry or void ` +
        `it first (banner above), so its results cannot be ` +
        `overwritten.` : null;
    // MT-002: re-clicking Arm on the round already armed (the
    // selected round is the armed one) is an idempotent no-op —
    // neutral notice via gate kind, not a "NOT applied" error.
    // A different selected round still explains itself as an error.
    const armIdempotent = !busy && !pendingSnapshot &&
      ((armed && selectedHeat.get(a.id) === +config.heat) ||
       armInFlight);
    gateButton(rec.armBtn,
      busy ? "busy"
      : pendingReason("Arm")
      || ((!a.available && !TEST) || !a.heats.length
        ? `Arm NOT applied: ${a.title} is coming later in the ` +
          `workshop — it cannot be armed today.`
        : armed ? (selectedHeat.get(a.id) === +config.heat
            ? `${a.title} Round ${config.heat ?? "—"} is already ` +
              `armed — Start it when the class is ready.`
            : `Arm NOT applied: ${a.title} Round ` +
              `${config.heat ?? "—"} is already armed — Start it, ` +
              `or Disarm it first.`)
        : live ? "Arm NOT applied: this round is live — end or " +
            "abort it before arming again."
        : anotherLive ? "Arm NOT applied: another activity's " +
            "round is live — end or abort it first."
        : anotherArmed ? "Arm NOT applied: another activity is " +
            "already armed — disarm it first, so the class is " +
            "not re-navigated underfoot."
        : unknownBlocks ? "Arm NOT applied: the room config " +
            "names a round this console does not know — recover " +
            "it with the RECOVERY row above first."
        : armInFlight ? "Arm is already in progress — wait for " +
            "it to finish."
        : null),
      busy ? "busy" : armIdempotent ? "idempotent" : null);
    if (!rec.startBtn.classList.contains("gate-disabled"))
      rec.startBtn.title = !(TEST || serverOffsetKnown)
        ? "Waiting for the server clock offset — Start unlocks when it lands"
        : "";
    // MT-002: Start stays gate-disabled (never truly disabled —
    // a click must still explain itself) once the countdown is
    // running, and that click is an idempotent no-op with a
    // neutral notice, not "nothing is armed" (the old lie: the
    // round was already counting down). Same for startInFlight.
    const startIdempotent = !busy && (live || startInFlight);
    gateButton(rec.startBtn,
      busy ? "busy"
      : live ? (st === "countdown"
          ? "Countdown already running — Start was already applied."
          : "Round already running — Start was already applied.")
      : pendingReason("Start")
      || (!armed ? "Start NOT applied: nothing is armed — press " +
            "Arm first, wait for students to reach standby, " +
            "then Start."
        : startInFlight ? "Start is already in progress — the " +
            "countdown is being issued."
        : !a.heats.some((h) => h.n === +config.heat)
          ? "Start NOT applied: the armed round is not one this " +
            "activity defines — disarm and arm a listed round."
        : !(TEST || serverOffsetKnown)
          ? "Start NOT applied yet: waiting for the server " +
            "clock offset — Start unlocks when it lands, so " +
            "the countdown is synchronized."
          : null),
      busy ? "busy" : startIdempotent ? "idempotent" : null);
    rec.endBtn.textContent = live && st === "countdown" &&
      !(Number.isFinite(+config.startAt) &&
        Date.now() + serverOffset >= +config.startAt)
      ? "Cancel countdown" : "End round";
    const liveReason = (what) =>
      pendingReason(what)
      || (!live ? `${what} NOT applied: no round of ${a.title} ` +
            `is live right now (state: ${st}).`
        : endInFlight ? `${what} NOT applied: ending this round ` +
            `is already in progress.`
        : null);
    gateButton(rec.endBtn, busy ? "busy" : liveReason("End round"),
      busy ? "busy" : null);
    if (rec.abortBtn) {
      // Always present in its fixed slot (layout stability);
      // gated with a reason when no round is live.
      rec.abortBtn.hidden = false;
      gateButton(rec.abortBtn, busy ? "busy" : liveReason("Abort"),
        busy ? "busy" : null);
    }
    gateButton(rec.disarmBtn,
      busy ? "busy"
      : pendingReason("Disarm")
      || (!(armed || ended)
        ? live ? "Disarm NOT applied: the round is live — End " +
            "or Abort it first, then Disarm."
          : `Disarm NOT applied: ${a.title} is not armed ` +
            `(state: ${st}) — there is nothing to disarm.`
        : disarmInFlight ? "Disarm is already in progress — " +
            "wait for it to finish."
        : null),
      busy ? "busy" : null);
  }
  // Registry-failure fallback row state.
  const fb = activityRows.get("__fallback");
  if (fb && !registry.length) {
    const live = ["countdown", "running"].includes(st);
    fb.state.textContent = st.toUpperCase();
    fb.sub.textContent = config.activeActivity
      ? `${config.activeActivity} · Round ${config.heat ?? "—"}` +
        (config.roundId ? ` · round ${config.roundId}` : "")
      : "No activity is armed.";
    const fbReason = (what) => busy ? "busy"
      : pendingSnapshot ? `${what} NOT applied: a results ` +
          `snapshot is pending — retry or void it first.`
      : !live ? `${what} NOT applied: no round is live.`
      : endInFlight ? `${what} NOT applied: ending is already ` +
          `in progress.`
      : null;
    gateButton(fb.endBtn, fbReason("End round"), busy ? "busy" : null);
    gateButton(fb.abortBtn, fbReason("Abort"), busy ? "busy" : null);
    // Recovery disarm is available in EVERY state config names an
    // activity in — including a live unknown round.
    gateButton(fb.disarmBtn,
      busy ? "busy"
      : pendingSnapshot ? "Disarm NOT applied: a results " +
          "snapshot is pending — retry or void it first."
      : !config.activeActivity ? "Disarm NOT applied: no " +
          "activity is armed — nothing to clear."
      : disarmInFlight ? "Disarm is already in progress."
      : null, busy ? "busy" : null);
  }
  const errBox = document.getElementById("snapshotError");
  if (pendingSnapshot) {
    errBox.hidden = false;
    const bannerKey = pendingSnapshot.roundId + "|" +
      (pendingPersistError ? "persist-failed" : "persist-ok") +
      (busy ? "|busy" : "");
    if (errBox.dataset.roundId !== bannerKey) {
      errBox.dataset.roundId = bannerKey;
      errBox.textContent =
        "Results snapshot failed — the round has NOT been ended and " +
        "re-arming is blocked so the results cannot be overwritten." +
        (pendingPersistError ? " " + pendingPersistError : "");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Retry snapshot";
      gateButton(retry, busy ? "busy" : null, busy ? "busy" : null);
      retry.onclick = () => retrySnapshot();
      const abort = document.createElement("button");
      abort.type = "button";
      abort.textContent = "Void round (discard results)";
      gateButton(abort, busy ? "busy" : null, busy ? "busy" : null);
      abort.onclick = () => abortSnapshot();
      errBox.append(retry, abort);
    }
  } else {
    errBox.hidden = true;
    errBox.dataset.roundId = "";
  }
}

async function writeConfig(patch) {
  if (TEST) {   // local only: mutate the fake room's config
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete config[k]; else config[k] = v;
    }
    syncTestRound();   // fake students follow arm/start (round 13)
    renderJoinState();
    updateActivityStates();
    renderBoardOnly();
    return;
  }
  if (PROJECTOR) throw localRefusal("projector mode is read-only — nothing was sent");
  await timedUpdate(`rooms/${room}/config`, patch, "Config write");
}

const chooseHeat = (id, n) => withConsoleAction("Round change", () => chooseHeatInner(id, n));
async function chooseHeatInner(id, n) {
  if (PROJECTOR || heatInFlight) return;
  selectedHeat.set(id, n);
  updateActivityStates();
  if (isArmedActivity(id)) {
    // Guarded re-read (round 9): heat is a config write like any
    // other. Another console may have started the heat (or armed a
    // different activity/armId) since this window rendered; writing
    // heat then would change the live round under the class.
    const expectedArmId = config.armId || null;
    heatInFlight = true;
    updateActivityStates();
    clearActionError();
    try {
      if (!await configStillMatches("Round change", (fresh) =>
          fresh.activeActivity === id &&
          freshState(fresh) === "armed" && !fresh.roundId &&
          (fresh.armId || null) === expectedArmId)) {
        // Revert the local selection to the configured heat so the
        // buttons do not claim a heat config never accepted.
        if (Number.isFinite(+config.heat)) selectedHeat.set(id, +config.heat);
        heatInFlight = false;
        updateActivityStates();
        return;
      }
      await writeConfig({ heat: n });
    } catch (err) {
      // Revert the local selection (round 11): the buttons must not
      // claim a heat config never accepted. If the timed-out write
      // did land, the config listener adopts it as a change.
      if (Number.isFinite(+config.heat)) selectedHeat.set(id, +config.heat);
      showActionError(err);
    }
    heatInFlight = false;
    updateActivityStates();
  }
}

// Multi-window guard for Arm/Disarm/Abort/End (round 6, same as
// Start's): re-read config immediately before writing and abort on
// a state mismatch — another console window may have started,
// ended, or disarmed the round since this window last rendered.
// Returns true when the write may proceed. Test mode is local-only.
async function configStillMatches(action, check) {
  if (TEST) return {};   // fresh config (epoch binding), truthy
  const fresh = (await timedGet(`rooms/${room}/config`,
    "Config re-read")).val() || {};
  if (check(fresh)) return fresh;
  showActionError(localRefusal(
    `another console window changed the round state ` +
    `(${fresh.activeActivity || "no activity"}, ` +
    `${fresh.roundState || "locked"}` +
    `${fresh.roundId ? `, round ${fresh.roundId}` : ""}) — ${action} aborted`));
  return null;
}
const freshState = (fresh) =>
  ALL_ROUND_STATES.includes(fresh.roundState) ? fresh.roundState : "locked";

// Round 18: a native blocking dialog freezes this console's listeners, so
// the config a dialog was decided from can be stale by the time OK
// is clicked — another console may have ended/armed/started a new
// round meanwhile. Capture config identity before the dialog and
// re-read it after; if the round moved on, refuse and change
// nothing (the teacher re-decides against current state). Returns
// the fresh config, or null after showing the refusal. Test mode
// is local-only: config cannot move under the dialog.
const captureConfigIdentity = () => ({
  activeActivity: config.activeActivity || null,
  roundState: roundState(),
  roundId: config.roundId || null,
});
async function freshConfigAfterDialog(action, captured) {
  if (TEST) return config;
  const fresh = (await timedGet(`rooms/${room}/config`,
    "Config re-read")).val() || {};
  if ((fresh.activeActivity || null) === captured.activeActivity &&
      freshState(fresh) === captured.roundState &&
      (fresh.roundId || null) === captured.roundId) return fresh;
  const err = new Error(
    `${action} refused — nothing was sent: the round moved on ` +
    `while the dialog was open (now ` +
    `${fresh.activeActivity || "no activity"}, ${freshState(fresh)}` +
    `${fresh.roundId ? `, round ${fresh.roundId}` : ""}). ` +
    `Check the current state and retry only if still intended.`);
  err.notSent = true;
  showActionError(err);
  return null;
}


// ---- Unit 200 experiment competition (contract §14) ----
// Phases experiment -> submit -> reveal -> rematch -> ended, with
// abort to locked from any phase. Every transition is guarded by a
// config re-read (configStillMatches) and the core transition table;
// illegal transitions write nothing. Ranking/reveal scores are
// re-simulated from submitted Kc/tauI, never client-reported.
function piSubmissionRows() {
  const rows = [];
  for (const [uid, person] of roster) {
    const s = students.get(uid);
    const ok = s && s.activity === "pi-tuning" &&
      (!config.roundId || reportRoundId(s) === config.roundId) &&
      +s.data?.heat === 0 &&
      ["EXPERIMENT", "SUBMITTED"].includes(s.data?.status);
    if (!ok) {  // absent/wrong-round students are named, not vanished
      rows.push({ uid, name: person.name, code: person.code,
        submitted: false, missing: true });
      continue;
    }
    rows.push({ uid, name: person.name, code: person.code,
      kc: s.data?.kc, tauI: s.data?.tauI,
      submitted: s.data?.submitted === true, bestScore: s.data?.bestScore });
  }
  return rows;
}
let piCompetitorPrefillRound = null;
function updatePiPanel() {
  // Unit 200 lock (user decision 2026-12-28): panel exists only
  // when the registry marks pi-tuning available. Locked deploy
  // ships Unit 100 only; flipping activities.js re-enables it.
  const piAct = registry.find((x) => x.id === "pi-tuning");
  const panel = document.getElementById("piPanel");
  // TEST preview shows the panel so the flow can be rehearsed
  // before the unlock deploy flips available:true.
  const piAvailable = !!(piAct && (piAct.available || TEST));
  if (panel) panel.hidden = !piAvailable;
  const st = roundState();
  const mine = config.activeActivity === "pi-tuning";
  const stage = mine && Number.isInteger(+config.heat) &&
    +config.heat >= 1 && +config.heat <= 4 ? +config.heat : null;
  const stateEl = document.getElementById("piState");
  if (!stateEl) return;
  stateEl.textContent = mine
    ? `${stage ? `STAGE ${stage} · ` : ""}${st}`.toUpperCase()
    : "LOCKED";
  const busy = PROJECTOR || consoleBusy() || !!pendingSnapshot ||
    !piAvailable ||
    !piCore || !registryLoaded || (!TEST && !serverOffsetKnown);
  const set = (id, on) => { const el = document.getElementById(id);
    if (el) gateButton(el,
      consoleBusy() ? "busy"
      : busy || !on ? `${gateLabel(el)} NOT applied: the PI ` +
          `competition is not in a phase where this step is ` +
          `available (state: ${st}).`
      : null, consoleBusy() ? "busy" : null); };
  // Stage arm buttons + MPC Benchmark enable: gated with a visible
  // reason (aria-disabled + title), never silently disabled.
  for (let n = 1; n <= 4; n++) {
    const btn = document.getElementById(`piStage${n}Btn`);
    if (!btn) continue;
    btn.setAttribute("aria-pressed", String(stage === n &&
      PI_PHASES.includes(st)));
    const reason = piStageGateReason(n);
    gateButton(btn,
      consoleBusy() ? "busy"
      : busy ? `${gateLabel(btn)} NOT applied: the console is not ` +
          `ready (projector, pending snapshot, or clock).`
      : reason, consoleBusy() ? "busy" : null);
  }
  const unleashBtn = document.getElementById("piUnleashBtn");
  if (unleashBtn) {
    unleashBtn.textContent = config.finalBoss === true && stage === 4
      ? "MPC Benchmark MPC enabled ✓" : "Enable MPC Benchmark: MPC";
    gateButton(unleashBtn,
      consoleBusy() ? "busy"
      : busy ? "Enable NOT applied: the console is not ready " +
          "(projector, pending snapshot, or clock)."
      : piUnleashGateReason(), consoleBusy() ? "busy" : null);
  }
  set("piSubmitBtn", mine && st === "experiment" && stage !== 1);
  { const b = document.getElementById("piSubmitBtn");
    if (b && stage === 1 && st === "experiment") b.disabled = true; }
  { const b = document.getElementById("piStage4Btn");
    if (b && (!mine || stage === 1)) b.disabled = true; }
  set("piRevealBtn", mine && st === "submit");
  set("piReopenBtn", mine && st === "submit");
  set("piRematchBtn", mine && st === "reveal");
  set("piEndBtn", mine && PI_PHASES.includes(st));
  // Reveal reconstruction after reload: from the recorded snapshot,
  // never live rows (audit B1/M2).
  const revealEl = document.getElementById("piReveal");
  if (revealEl && mine && ["reveal", "rematch"].includes(st) &&
      !revealEl.textContent && config.roundId &&
      resultsRecords.has(config.roundId)) {
    const rec = resultsRecords.get(config.roundId);
    const rows = Object.values(rec.students || {})
      .sort((a, b) => (+b.bestScore || 0) - (+a.bestScore || 0));
    const auto = evaluateTuning(AUTOTUNE.kc, AUTOTUNE.tauI);
    if (rows.length && piCompetitorPrefillRound !== config.roundId) {
      piCompetitorPrefillRound = config.roundId;
      document.getElementById("piCompKc").value = rows[0].kc;
      document.getElementById("piCompTauI").value = rows[0].tauI;
    }
    revealEl.textContent = rows.map((r, i) =>
      `${i + 1}. ${r.name} — K_c ${r.kc}, τ_I ${r.tauI} s — ` +
      `step ${Math.round(r.scoreStep)} + disturbance ${Math.round(r.scoreDist)} ` +
      `= ${Math.round(r.bestScore)} (re-simulated)`).concat(auto ?
      [`Autotune benchmark — K_c ${AUTOTUNE.kc}, τ_I ${AUTOTUNE.tauI} s — ` +
       `step ${Math.round(auto.scoreStep)} + disturbance ${Math.round(auto.scoreDist)} ` +
       `= ${Math.round(auto.combined)}`] : []).join("\n");
  }
  const status = document.getElementById("piStatus");
  const counter = document.getElementById("piSubmittedCount");
  const compInfo = document.getElementById("piCompetitorInfo");
  if (mine && PI_PHASES.includes(st)) {
    const rows = piSubmissionRows();
    const { ranked } = rankSubmissions(rows);
    const submittedX = rows.filter((r) => r.submitted).length;
    if (counter) counter.textContent =
      `${submittedX}/${rows.length || roster.size} submitted`;
    // Competitor fields always mirror the armed config (unless the
    // teacher is typing in them right now).
    if (config.competitorK_c != null &&
        document.activeElement?.id !== "piCompKc")
      document.getElementById("piCompKc").value = config.competitorKc;
    if (config.competitorTauI != null &&
        document.activeElement?.id !== "piCompTauI")
      document.getElementById("piCompTauI").value = config.competitorTauI;
    if (status) status.textContent = stage === 4
      ? (config.finalBoss === true
          ? "Stage 4 Comparison Run · Act 2 — MPC Benchmark MPC is enabled: top student vs autotune vs MPC."
          : "Stage 4 Comparison Run · Act 1 — top student vs Autotuned PI. Enable the MPC Benchmark when the class is ready.")
      : {
        experiment: `Stage ${stage ?? "—"} experiment open — unlimited trials. ` +
          (stage === 1
            ? "P-only: find Ku, nothing to submit yet. Arm Stage 2 when ready."
            : "Close the experiment when the class is ready to submit."),
        submit: `Submissions open — ${ranked.length} valid submitted. Resubmission allowed until you close.`,
        reveal: "Submissions closed and snapshotted. Arm Stage 4 Comparison Run to race the top student.",
        rematch: `Second Run armed — competitor K_c ${config.competitorKc}, τ_I ${config.competitorTauI} s sent to student laptops.`,
      }[st];
    if (compInfo) compInfo.textContent = stage !== 4
      ? (config.competitorName
          ? `Competitor: ${config.competitorName} (K_c ${config.competitorKc}, τ_I ${config.competitorTauI} s).`
          : "")
      : config.competitorName
        ? `Top student: ${config.competitorName} ` +
          `(K_c ${config.competitorKc}, τ_I ${config.competitorTauI} s) ` +
          `vs Autotuned PI${config.finalBoss === true ? " vs MPC Benchmark MPC" : ""}.`
        : submittedX > 0
          ? `${submittedX} submitted — top student is set from the ` +
            `recorded submissions; autotune races them` +
            `${config.finalBoss === true ? " vs MPC Benchmark MPC" : ""}.`
          : "No submitted tuning yet — competitor unset. The Comparison Run " +
            "has no top student until a submission exists; autotune " +
            "still races, and the MPC Benchmark can still be enabled.";
  } else {
    if (counter) counter.textContent = "";
    if (compInfo) compInfo.textContent = "";
  }
  // UX-015R: native disabled mirrors aria-disabled on every
  // out-of-sequence Unit 200 button; Stage 4 locked in S2/S3.
  for (const id of ["piStage1Btn","piStage2Btn","piStage3Btn",
      "piStage4Btn","piUnleashBtn","piSubmitBtn","piRevealBtn",
      "piReopenBtn","piRematchBtn","piEndBtn"]) {
    const b = document.getElementById(id);
    if (!b) continue;
    if (b.getAttribute("aria-disabled") === "true") b.disabled = true;
    if (id === "piStage4Btn" && mine && [2, 3].includes(stage) &&
        st === "experiment") b.disabled = true;
  }
  // UX-015R: stale action-lock text clears once the lock is free.
  if (!consoleBusy()) {
    const ae = document.getElementById("actionError");
    if (ae && ae.textContent.includes("still in progress"))
      ae.textContent = "";
  }
  // UX-016/LOCK-004: live Students-currently-see strip.
  const see = document.getElementById("piStudentsSee");
  if (see) {
    const label = !mine
      ? "Standby — waiting for the instructor to open Unit 200."
      : stage === 1 ? "Stage 1 · Lagged P-Only — find Ku, record it, no score race."
      : stage === 2 ? "Stage 2 · Lagged Manual PI — tune K_c and τ_I, then submit."
      : stage === 3 ? "Stage 3 · IMC Starter — load model-based values, fine-tune."
      : stage === 4 && st === "rematch"
        ? "Second Run — retuning locally against the competitor tuning."
      : stage === 4 && config.finalBoss === true
        ? "Stage 4 Act 2 — Watch MPC: MPC Benchmark enabled vs top student vs autotune."
      : stage === 4
        ? "Stage 4 Act 1 · Reveal — top student vs Autotuned PI."
      : `Unit 200 ${st}.`;
    see.textContent = "Students currently see: " + label;
  }
  // UX-016: subtitle never stale under the stage badge.
  if (status && mine && st === "rematch")
    status.textContent = "Stage 4 · Second Run armed — competitor " +
      `K_c ${config.competitorKc}, tauI ${config.competitorTauI} s ` +
      "sent to student laptops.";
}
// Why a stage arm is unavailable right now (null = available).
// Stage arms are the 7-step sequence controls: Stages 1-3 switch
// freely inside experiment/submit; Stage 4 needs the snapshot
// first when submissions exist (arming from submit snapshots via
// the reveal flow; from experiment with submissions, close the
// experiment first so nothing is skipped silently).
function piStageGateReason(n) {
  const st = roundState();
  const mine = config.activeActivity === "pi-tuning";
  if (configUnknownRound())
    return `Arm Stage ${n} NOT applied: the room config names a ` +
      `round this console does not know — recover it with the ` +
      `RECOVERY row above first.`;
  if (!mine && ["armed", "countdown", "running"].includes(st))
    return `Arm Stage ${n} NOT applied: ` +
      `${config.activeActivity || "another activity"} is ${st} — ` +
      `end, abort, or disarm it first.`;
  if (mine && PI_PHASES.includes(st)) {
    if (n < 4 && ["reveal", "rematch"].includes(st))
      return `Arm Stage ${n} NOT applied: this competition is ` +
        `already revealed — End it, then arm Stage ${n} fresh.`;
    if (n === 4 && st === "experiment" &&
        piSubmissionRows().some((r) => r.submitted))
      return "Arm Stage 4 NOT applied yet: submissions exist but " +
        "are not snapshotted — Close experiment → submissions, " +
        "then arm Stage 4 (it snapshots, then races the top " +
        "student).";
  }
  return null;
}
function piUnleashGateReason() {
  const st = roundState();
  if (config.activeActivity !== "pi-tuning" || +config.heat !== 4)
    return "Enable NOT applied: arm Stage 4 · Comparison Run first — " +
      "the MPC Benchmark only enters in Stage 4.";
  if (!["reveal", "rematch"].includes(st))
    return `Enable NOT applied: Stage 4 is in ${st}, not the ` +
      `Comparison Run reveal.`;
  if (config.finalBoss === true)
    return "MPC Benchmark MPC is already enabled.";
  return null;
}
async function piTransition(to, patch = {}, opts = {}) {
  const from = roundState();
  if (to !== "experiment" && config.activeActivity !== "pi-tuning") return false;
  if (!piTransitionLegal(from, to)) {
    showActionError(localRefusal(
      `PI competition: ${from} -> ${to} is not a legal transition`));
    return false;
  }
  const expectedRoundId = config.roundId || null;
  if (!await configStillMatches(`PI ${to}`, (fresh) =>
      freshState(fresh) === from &&
      ((to === "experiment" && from !== "submit") ||
        (fresh.activeActivity === "pi-tuning" &&
         (fresh.roundId || null) === expectedRoundId)) &&
      !["countdown", "running"].includes(freshState(fresh)))) return false;
  await writeConfig({ ...patch, roundState: to });
  updateActivityStates();
  return true;
}
// Stage arming (piArmStage, below piEnd) replaces the legacy
// single "Open experiment" arm: every arm writes heat = stage
// 1-4 (absent/0 heat = solo fallback, students self-select — a
// defect), finalBoss=false, and competitor fields (Stage 4: the
// room #1 submitted tuning; otherwise cleared).
const piToSubmit = () => withConsoleAction("Close experiment", async () => {
  const { ranked } = rankSubmissions(piSubmissionRows());
  const snap = captureConfigSnapshot();
  clearActionError();
  try {
    if (await piTransition("submit")) {
      showUndoBar(
        `Experiment window closed: ${ranked.length} of ${roster.size} ` +
        `students have submitted so far. Students can still submit ` +
        `and resubmit until you close submissions.`,
        async () => { await restoreConfigSnapshot(snap);
          showActionNotice("Experiment window reopened (Undo)."); });
    }
  } catch (err) { showActionError(err); }
});
const piReopen = () => withConsoleAction("Reopen experiment", async () => {
  if (config.roundId && resultsRecords.has(config.roundId)) {
    showActionError(localRefusal(
      "Reopen NOT applied: this competition already has a recorded " +
      "snapshot \u2014 reopening would collect submissions that can never " +
      "replace it. Void the recorded round from Awards first."));
    return;
  }
  const snap = captureConfigSnapshot();
  clearActionError();
  try {
    if (await piTransition("experiment")) {
      showUndoBar(
        "Experiment window reopened. Submissions stay recorded " +
        "and can be resubmitted; nothing is snapshotted yet.",
        async () => { await restoreConfigSnapshot(snap);
          showActionNotice("Experiment window closed again (Undo)."); });
    }
  } catch (err) { showActionError(err); }
});
const piReveal = () => withConsoleAction("Close submissions",
  () => piRevealInner());
async function piRevealInner() {
  if (PROJECTOR || config.activeActivity !== "pi-tuning" ||
      roundState() !== "submit" || !config.roundId) return false;
  const roundId = config.roundId;
  if (!buildPiSnapshot) return false;
  let { payload, ranked, excluded } = buildPiSnapshot({
    roundId, endedAt: Date.now() + serverOffset, rows: piSubmissionRows() });
  const snap = captureConfigSnapshot();
  // Drain: a Submit clicked just before the close may still be in
  // flight (2 Hz reporter); let it land before snapshotting.
  await waitForQueuedReports();
  await new Promise((r) => setTimeout(r, 600));
  // Rebuild after the drain: submissions landing during it count
  // (audit M4), then guard config BEFORE any snapshot write so a
  // stale console cannot record over an abort (audit B1).
  ({ payload, ranked, excluded } = buildPiSnapshot({
    roundId, endedAt: Date.now() + serverOffset, rows: piSubmissionRows() }));
  clearActionError();
  try {
    const piFresh = await configStillMatches("Close submissions",
      (fresh) => fresh.activeActivity === "pi-tuning" &&
        freshState(fresh) === "submit" && fresh.roundId === roundId);
    if (!piFresh) return false;
    // Snapshot BEFORE the reveal flip; pending-snapshot persistence
    // (same as heat End) blocks re-arm/abort and survives a console
    // reload until the reveal flip lands. Retry = banner button.
    setPendingSnapshot({ roundId, record: payload,
      roomEpoch: epochOf(piFresh) });
    await writeSnapshot(roundId, payload, epochOf(piFresh));
    if (!await piTransition("reveal")) return false;
    setPendingSnapshot(null);
    const auto = evaluateTuning(AUTOTUNE.kc, AUTOTUNE.tauI);
    const lines = ranked.map((r, i) =>
      `${i + 1}. ${r.name} — K_c ${r.kc}, τ_I ${r.tauI} s — ` +
      `step ${Math.round(r.scoreStep)} + disturbance ${Math.round(r.scoreDist)} ` +
      `= ${Math.round(r.combined)} (re-simulated)`);
    lines.push(`Autotune benchmark — K_c ${AUTOTUNE.kc}, τ_I ${AUTOTUNE.tauI} s — ` +
      `step ${Math.round(auto.scoreStep)} + disturbance ${Math.round(auto.scoreDist)} ` +
      `= ${Math.round(auto.combined)}`);
    if (excluded.length)
      lines.push(`Excluded: ${excluded.map((x) => `${x.name || x.uid} (${x.why})`).join(", ")}`);
    document.getElementById("piReveal").textContent = lines.join("\n");
    if (ranked.length) {
      piCompetitorPrefillRound = roundId;
      document.getElementById("piCompKc").value = ranked[0].kc;
      document.getElementById("piCompTauI").value = ranked[0].tauI;
    }
    awardsSelection = roundId; renderAwards();
    showUndoBar(
      `Submissions closed and revealed: ${ranked.length} of ` +
      `${roster.size} roster students had a valid submission; ` +
      `re-simulated scores are snapshotted.` +
      (excluded.length
        ? ` Missing/invalid: ${excluded.map((x) => `${x.name || x.uid} (${x.why})`).join(", ")}.`
        : ""),
      async () => {
        await deleteResultsRecord(roundId);
        await restoreConfigSnapshot(snap);
        if (awardsSelection === roundId) awardsSelection = null;
        renderAwards();
        showActionNotice(
          "Reveal undone: snapshot record deleted, submissions " +
          "are open again.");
      });
    return true;
  } catch (err) { showActionError(err); return false; }
}
const piRematch = () => withConsoleAction("Arm second run", async () => {
  const kc = Number(document.getElementById("piCompKc").value);
  const tauI = Number(document.getElementById("piCompTauI").value);
  if (!validTuning(kc, tauI) || tauI < 3) { // rules: competitorTauI>=3
    showActionError(localRefusal(
      "Competitor tuning out of range: K_c 0-30, τ_I 3-180 s"));
    return;
  }
  clearActionError();
  try {
    const { ranked } = rankSubmissions(piSubmissionRows());
    const top = ranked[0];
    await piTransition("rematch", { heat: 4,
      competitorKc: kc, competitorTauI: tauI,
      competitorName: top && +top.kc === kc && +top.tauI === tauI
        ? top.name : null,
      // Second Run follows the Comparison Run; it does not re-lock a boss
      // the instructor already enabled.
      finalBoss: config.finalBoss === true });
  } catch (err) { showActionError(err); }
});
const piEnd = () => withConsoleAction("End PI competition", async () => {
  const st = roundState();
  if (!PI_PHASES.includes(st)) return;
  const to = ["reveal", "rematch"].includes(st) ? "ended" : "locked";
  if (to === "locked" && config.roundId &&
      resultsRecords.has(config.roundId)) {
    showActionError(localRefusal(
      "A results snapshot already exists for this round — abort " +
      "cannot discard it; void the record from Awards instead."));
    return;
  }
  const snap = captureConfigSnapshot();
  clearActionError();
  try {
    const ok = await piTransition(to, to === "locked"
      ? { activeActivity: null, roundId: null, startAt: null, armId: null,
          competitorKc: null, competitorTauI: null, competitorName: null,
          finalBoss: false, endKind: "aborted" }
      : { competitorKc: null, competitorTauI: null,
          competitorName: null, finalBoss: false,
          endKind: "finished" });
    if (ok) {
      showUndoBar(
        to === "locked"
          ? "PI competition aborted without recording submissions."
          : "PI competition ended.",
        async () => { await restoreConfigSnapshot(snap);
          showActionNotice("PI competition restored (Undo)."); });
    }
  } catch (err) { showActionError(err); }
});
// Arm one instructor stage. Fresh (locked/ended/other activity
// idle): new roundId + board config. Inside a live competition:
// switch stage in place, keeping roundId and submissions.
// Stage 4 from submit snapshots first (piRevealInner), then
// writes competitor = room #1 by re-simulated bestScore among
// submitted reports; with no submissions the competitor stays
// unset and the console says so. finalBoss=false on EVERY arm;
// only piUnleash writes true.
const piArmStage = (n) => withConsoleAction(`Arm Stage ${n}`, async () => {
  if (PROJECTOR || pendingSnapshot) return;
  if (n === 4 && config.activeActivity === "pi-tuning" &&
      +config.heat === 4 &&
      ["reveal", "rematch"].includes(roundState())) {
    showActionNotice(config.finalBoss === true
      ? "Stage 4 Comparison Run already armed — Act 2 MPC Benchmark stays enabled."
      : "Stage 4 Comparison Run already armed — nothing changed.");
    return;
  }
  const a = registry.find((x) => x.id === "pi-tuning");
  if (!a || !(a.available || TEST)) return;
  const reason = piStageGateReason(n);
  if (reason) { showActionError(localRefusal(reason)); return; }
  clearActionError();
  try {
    let revealed = false;
    if (n === 4 && config.activeActivity === "pi-tuning" &&
        roundState() === "submit") {
      if (!await piRevealInner()) return;  // snapshot, then arm
      revealed = true;
    }
    const st = revealed ? "reveal" : roundState();
    const mine = config.activeActivity === "pi-tuning";
    const fresh = !mine || st === "ended";
    const captured = captureConfigIdentity();
    // piRevealInner just wrote roundState submit -> reveal; the
    // local config listener may not have delivered our own write
    // yet, so capture the EXPECTED post-reveal identity. Capturing
    // the stale "submit" made configStillMatches abort the first
    // Stage 4 arm click against the fresh "reveal" (audit P1).
    if (revealed) captured.roundState = "reveal";
    if (!await configStillMatches(`Arm Stage ${n}`, (freshCfg) =>
        (freshCfg.activeActivity || null) ===
          captured.activeActivity &&
        freshState(freshCfg) === captured.roundState &&
        (freshCfg.roundId || null) === captured.roundId)) return;
    let top = null;
    if (n === 4) {
      const { ranked } = rankSubmissions(piSubmissionRows());
      top = ranked[0] || null;
    }
    const boardPatch = {};
    if (fresh) {
      const boardCfg = boardConfigForActivity(a);
      for (const k of BOARD_CONFIG_KEYS)
        boardPatch[k] = k in boardCfg ? boardCfg[k] : null;
    }
    await writeConfig({ ...boardPatch,
      activeActivity: "pi-tuning",
      heat: n,
      roundState: n === 4 ? "reveal"
        : (mine && st === "submit" && n > 1 ? "submit" : "experiment"),
      roundId: fresh
        ? `r${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        : config.roundId,
      armId: `a${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      ...(fresh ? { startAt: Date.now() + serverOffset } : {}),
      stepDelay: null, disturbances: null, endKind: null,
      competitorKc: top ? +top.kc : null,
      competitorTauI: top ? +top.tauI : null,
      competitorName: top ? top.name : null,
      finalBoss: false });
    if (top) {
      piCompetitorPrefillRound = config.roundId;
      document.getElementById("piCompKc").value = top.kc;
      document.getElementById("piCompTauI").value = top.tauI;
      showActionNotice(`Stage 4 Comparison Run armed — top student ` +
        `${top.name} (K_c ${top.kc}, τ_I ${top.tauI} s) vs ` +
        `Autotuned PI. Enable the MPC Benchmark when ready.`);
    } else if (n === 4) {
      showActionNotice("Stage 4 Comparison Run armed — no submitted " +
        "tuning yet, so the competitor is unset (no top student " +
        "in Act 1). Autotune still races; the MPC Benchmark can " +
        "still be enabled.");
    }
  } catch (err) { showActionError(err); }
  updateActivityStates();
});
const piUnleash = () => withConsoleAction("Enable MPC Benchmark", async () => {
  if (PROJECTOR || pendingSnapshot) return;
  const reason = piUnleashGateReason();
  if (reason) { showActionError(localRefusal(reason)); return; }
  clearActionError();
  try {
    const captured = captureConfigIdentity();
    if (!await configStillMatches("Enable MPC Benchmark", (freshCfg) =>
        freshCfg.activeActivity === "pi-tuning" &&
        +freshCfg.heat === 4 &&
        ["reveal", "rematch"].includes(freshState(freshCfg)) &&
        freshCfg.finalBoss !== true &&
        (freshCfg.roundId || null) === captured.roundId)) return;
    await writeConfig({ finalBoss: true });
    showActionNotice("MPC Benchmark enabled — MPC joins the " +
      "Comparison Run on every student screen.");
  } catch (err) { showActionError(err); }
  updateActivityStates();
});
for (let n = 1; n <= 4; n++)
  document.getElementById(`piStage${n}Btn`).onclick = () => piArmStage(n);
document.getElementById("piUnleashBtn").onclick = piUnleash;
document.getElementById("piSubmitBtn").onclick = piToSubmit;
document.getElementById("piRevealBtn").onclick = piReveal;
document.getElementById("piReopenBtn").onclick = piReopen;
document.getElementById("piRematchBtn").onclick = piRematch;
document.getElementById("piEndBtn").onclick = piEnd;

// Test-only Unit 200 harness hook (?test=1 exactly; inert in
// production and in ?test=N preview counts other than 1): lets
// Playwright arm teacher stages 0-5 deterministically against the
// local fake room, with no Firebase login or database write.
// Stage 0 = locked/standby, 1-4 = piArmStage, 5 = rematch config.
if (params.get("test") === "1") {
  window.__piArmStage = async (n) => {
    n = +n;
    if (n === 0) {
      await writeConfig({ activeActivity: null, heat: null,
        roundState: "locked", roundId: null, armId: null,
        competitorKc: null, competitorTauI: null,
        competitorName: null, finalBoss: false, endKind: null });
    } else if (n >= 1 && n <= 4) {
      await piArmStage(n);
    } else if (n === 5) {
      await writeConfig({ activeActivity: "pi-tuning", heat: 4,
        roundState: "rematch",
        roundId: config.roundId || "test-u200-rematch",
        competitorKc: Number(document.getElementById("piCompKc").value) || 3,
        competitorTauI: Number(document.getElementById("piCompTauI").value) || 8,
        competitorName: config.competitorName || null,
        finalBoss: config.finalBoss === true });
      updateActivityStates();
    }
    return { ...config };
  };
  window.__piUnleash = async () => { await piUnleash(); return { ...config }; };
  window.__piTestConfig = () => ({ ...config });
  // E2E: inject a real student report payload (from pi-tuning
  // __PI.report()) into the real roster counting path.
  window.__piInjectStudent = (uid, name, data) => {
    roster.set(uid, { name, normalized: name.toLowerCase(),
      code: "TEST01", status: "active" });
    students.set(uid, { code: "TEST01", name, activity: "pi-tuning",
      schema: 1, seq: Date.now(), t: 0, connected: true, data });
    updatePiPanel();
    return document.getElementById("piSubmittedCount")?.textContent;
  };
}

const armActivity = (id) => withConsoleAction("Arm", () => armActivityInner(id));
// Unit 210 practice/scored re-run (spec S7): default practice when
// the selected round already has a scored record, scored otherwise;
// the row toggle overrides. Never best-of-N: a scored re-run's
// snapshot supersedes via latestRecords, practice never counts.
function practiceChoiceFor(id) {
  if (practiceRerun.has(id)) return !!practiceRerun.get(id);
  const heat = selectedHeat.get(id) ?? 1;
  return completedHeatKeys().has(`${id}|${heat}`);
}
async function armActivityInner(id) {
  stopDrainSound();   // activity switch: zero lingering drip
  const a = registry.find((x) => x.id === id);
  if (PROJECTOR || armInFlight || !a || (!a.available && !TEST) || !a.heats.length ||
      pendingSnapshot) return;
  // Arm is from locked/ended only (§13.1, round 28). Refuse over
  // an armed/live round or an unknown activity/heat config: the
  // old fresh check refused only countdown/running/PI, so a
  // console reloaded mid-standby (local config still empty, Arm
  // enabled) overwrote the armed round with a new armId and
  // re-navigated the class, and an unknown-activity config was
  // overwritten with no recovery prompt. Local state refuses
  // immediately; the fresh re-read below is authoritative when
  // local state is empty/stale. Recovery is Disarm (naming
  // for unknown rounds), then Arm.
  const localUnknown = configUnknownRound();
  if (["armed", "countdown", "running", ...PI_PHASES].includes(roundState()) ||
      localUnknown) {
    showActionError(localRefusal(
      `Arm refused — nothing was sent: ${config.activeActivity || "an activity"}` +
      ` is ${roundState()}` +
      (localUnknown ? ` (${localUnknown.why})` : "") +
      `. Disarm/recover that round first, then Arm.`));
    return;
  }
  armInFlight = true;
  updateActivityStates();
  clearActionError();
  try {
    if (!await configStillMatches("Arm", (fresh) =>
        ["locked", "ended"].includes(freshState(fresh)) &&
        !unknownRoundIn(fresh, freshState(fresh)))) {
      armInFlight = false;
      updateActivityStates();
      return;
    }
    const boardCfg = boardConfigForActivity(a);
    const boardPatch = {};
    for (const k of BOARD_CONFIG_KEYS) {
      boardPatch[k] = k in boardCfg ? boardCfg[k] : null;
    }
    await writeConfig({
      ...boardPatch,
      activeActivity: id,
      roundState: "armed",
      heat: selectedHeat.get(id) ?? a.heats[0]?.n ?? 1,
      roundId: null,
      startAt: null,
      // Unique per Arm: student hubs key their auto-navigation on
      // armId changing, so arming Heat 2 navigates again even though
      // activeActivity/roundState look the same as Heat 1's arm.
      armId: `a${Date.now().toString(36)}-${
        Math.random().toString(36).slice(2, 8)}`,
      stepDelay: null, disturbances: null,
      // Unit 210 re-run choice (spec S7): practice by default when
      // a scored record exists; scored supersedes. jitter210 is
      // deliberately NOT cleared: Round 3 reuses Round 2's drawn
      // step instants for the identical-targets comparison.
      practiceRun: (id === "blending" || id === "distillation")
        ? practiceChoiceFor(id) : null,
      // Every arm resets the Unit 200 boss/competitor scalars so
      // a stale finalBoss=true can never leak into a later stage.
      finalBoss: false,
      competitorKc: null, competitorTauI: null, competitorName: null,
      endKind: null,
    });
  } catch (err) { showActionError(err); }
  armInFlight = false;
  updateActivityStates();
}

const startHeat = (id) => withConsoleAction("Start", () => startHeatInner(id));
async function startHeatInner(id) {
  if (PROJECTOR || !isArmedActivity(id) || startInFlight || pendingSnapshot) return;
  if (!TEST && !serverOffsetKnown) {
    showActionError(localRefusal(
      "server clock offset not known yet — Start is blocked until " +
      "it lands, so startAt is on the server clock, not this laptop's"));
    return;
  }
  const a = registry.find((x) => x.id === id);
  const heat = selectedHeat.get(id) ?? 1;
  const expectedArmId = config.armId || null;
  const heatLabel = a?.heats.find((h) => h.n === heat)?.label || `Round ${heat}`;
  // Start warnings (user 2026-12-28): no two-step prompt — Start
  // starts. Warnings are collected and shown as a non-blocking
  // notice once the start is under way; hard guards above and the
  // multi-window fresh-config re-read below still apply.
  const warnings = [];
  const connected = [...roster.keys()].filter((uid) => {
    const s = students.get(uid);
    return isLive(s) && s.activity === id && +s.data?.heat === +heat &&
      !reportRoundId(s);   // armed standby, not a stale round tail
  }).length;
  if (connected === 0) {
    warnings.push("No students are connected to this activity/round right now.");
  } else if (connected < roster.size) {
    warnings.push(`Only ${connected} of ${roster.size} roster students ` +
      "are connected to this activity/round.");
  }
  if ((config.joining || "closed") !== "closed") {
    warnings.push(`Joining is still ${config.joining === "admit-one"
      ? "admitting one" : "open"} — the roster is not locked.`);
  }
  if (completedHeatKeys().has(`${id}|${heat}`)) {
    warnings.push((id === "blending" || id === "distillation") &&
      config.practiceRun
      ? `Round ${heat} already has recorded results; this PRACTICE ` +
        "re-run is shown live but does not count in standings/awards."
      : `Round ${heat} already has recorded results; ` +
        "re-running replaces it in the standings (the old record is " +
        "kept and labelled superseded).");
  }
  if (id === "distillation" && heat === 2.5 && !config.practiceRun &&
      completedHeatKeys().has("distillation|3")) {
    warnings.push("Round 3 already ran: a scored step-test re-run " +
      "now would supersede the matrix record Round 3 used. " +
      "Practice re-run is the safe choice.");
  }
  if (id === "distillation" && heat === 3 &&
      !completedHeatKeys().has("distillation|2.5")) {
    warnings.push("No step-test record yet — Round 3 will run on " +
      "labelled fallback matrices for students who did not measure.");
  }
  startInFlight = true;
  updateActivityStates();
  clearActionError();
  try {
    // Multi-window guard: re-read config immediately before writing.
    // If another console window already started a round (roundId
    // appeared / state left armed), abort instead of double-starting.
    if (!TEST) {
      const fresh = (await timedGet(`rooms/${room}/config`,
        "Config re-read")).val() || {};
      // Fresh heat/armId must be the ones this Start was pressed
      // for (round 9): a heat change or re-arm from another window
      // aborts Start rather than starting a different heat than
      // the teacher pressed Start on.
      if (fresh.roundId || ["countdown", "running"].includes(fresh.roundState) ||
          fresh.activeActivity !== id || fresh.roundState !== "armed" ||
          (+fresh.heat || 1) !== +heat ||
          (fresh.armId || null) !== expectedArmId) {
        showActionError(localRefusal(
          "another console window changed the round state " +
          `(${fresh.roundState || "locked"}, Round ${fresh.heat ?? "—"}` +
          `${fresh.roundId ? `, round ${fresh.roundId}` : ""}) — Start aborted; ` +
          `check the armed round and press Start again`));
        startInFlight = false;
        updateActivityStates();
        return;
      }
    }
    const roundId = `r${Date.now().toString(36)}-${
      Math.random().toString(36).slice(2, 8)}`;
    let startAt = Date.now() + serverOffset + 5000;
    await writeConfig({
      roundId, roundState: "countdown", startAt, heat,
      // The first setpoint step instant is randomized per round
      // (3-6 s window on the 45 s schedules) and never disclosed,
      // so anticipatory bang-bang cannot pre-position for a known
      // step time.
      stepDelay: +(3 + Math.random() * 3).toFixed(1),
      // Unit 110: actual disturbance instants jittered +-2 s at
      // Start (map of "t,k" strings fits config rules; no rules
      // change). This identical jittered event list drives the
      // teacher drain sound (syncDrainSound reads
      // config.disturbances) with endAtMs = startAtMs + 45000.
      // Cleared with stepDelay on end/abort/disarm paths.
      disturbances: id === "disturbance-rejection"
        ? Object.fromEntries((registry.find((x) => x.id === id)
            ?.heats.find((h) => h.n === heat)?.events || [])
            .map(([t, k], i) => [`e${i}`,
              `${(t + (Math.random() * 4 - 2)).toFixed(1)},${k}`]))
        : null,
      // Unit 210: 4 step-instant jitters +-4 s as string map
      // (config rules). Round 3 reuses the jitter already in
      // config (drawn at Round 2 Start) so targets AND instants
      // are identical; Rounds 1/2 draw fresh.
      jitter210: id === "blending"
        ? (heat === 3 && config.jitter210
            ? config.jitter210
            : Object.fromEntries([0, 1, 2, 3].map((i) =>
                ["j" + i, (Math.random() * 8 - 4).toFixed(3)])))
        : (config.jitter210 ?? null),
      // Unit 300: 3 step-instant jitters +-4 s (purity/reverse/
      // extra), redrawn EVERY scored heat (spec S2: Round 3 does
      // not reuse Round 2 instants); step test has no jitter.
      jitter300: id === "distillation"
        ? (heat === 2.5 ? null
            : Object.fromEntries([0, 1, 2].map((i) =>
                ["j" + i, (Math.random() * 8 - 4).toFixed(3)])))
        : (config.jitter300 ?? null),
      practiceRun: (id === "blending" || id === "distillation")
        ? !!config.practiceRun : null,
      endKind: null,
    });
    if (warnings.length) showActionNotice(
      `Started ${activityLabel(id)} — ${heatLabel}. ` +
      warnings.join(" "));
    // Late-landing Start (round 17, gated round 26): startAt was
    // fixed before the write, so a slow write eats the
    // synchronized countdown. If the ack leaves under 3 s of
    // countdown BUT still more than 2 s before startAt, reissue
    // startAt 5 s out (students see the countdown restart) rather
    // than starting the class late. Round 26: NEVER reissue at or
    // after startAt, or inside the 2 s margin — the old condition
    // also fired with startAt already past, moving the start
    // after students had begun integrating (phase flipped back to
    // COUNTDOWN with level/error preserved and a free pre-rise).
    // A write that lands inside the margin simply starts with a
    // short countdown; that is the safe failure. Guarded re-read
    // first: only move startAt if config still holds THIS round
    // in countdown — another window may have cancelled/ended it
    // while the write was in flight — and re-check the margin
    // after the re-read, before writing. Bounded attempts.
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = startAt - (Date.now() + serverOffset);
      if (!(remaining < 3000 && remaining > 2000)) break;
      if (!await configStillMatches("Start countdown reissue", (fresh) =>
          fresh.activeActivity === id &&
          freshState(fresh) === "countdown" &&
          fresh.roundId === roundId &&
          (+fresh.startAt || null) === startAt)) break;
      if (startAt - (Date.now() + serverOffset) <= 2000) break;
      startAt = Date.now() + serverOffset + 5000;
      await writeConfig({ startAt });
      showActionNotice(
        "the Start write landed late, so the 5-second countdown " +
        "was reissued — students see it restart; the round has " +
        "not started yet");
    }
    // Timers (running flip, clock, auto-end) arm from config in
    // scheduleRoundTimers, so a reload mid-countdown re-arms them.
    updateActivityStates();
  } catch (err) { showActionError(err); }
  startInFlight = false;
  updateActivityStates();
}

const disarmActivity = (id, opts) => withConsoleAction("Disarm", () => disarmActivityInner(id, opts));
async function disarmActivityInner(id, opts = {}) {
  if (PROJECTOR || disarmInFlight || !id || config.activeActivity !== id ||
      pendingSnapshot) return;
  stopDrainSound();
  // MT-003: disarm executes immediately (recovery disarm too: it
  // can clear a LIVE round from any state) and offers Undo. The
  // snapshot is captured first; Undo of a live round returns the
  // activity to ARMED (see armedUndoPatch), Undo of an armed or
  // ended round restores the exact prior config.
  const captured = opts.recovery ? captureConfigIdentity() : null;
  const capturedHeat = config.heat ?? null;
  const snap = captureConfigSnapshot();
  const wasLive = ["countdown", "running", ...PI_PHASES]
    .includes(roundState());
  const disarmRoundId = config.roundId;
  disarmInFlight = true;
  clearTimeout(runningTimer);
  clearTimeout(autoEndTimer);
  timersKey = null;
  clearActionError();
  try {
    if (!await configStillMatches("Disarm", (fresh) =>
        fresh.activeActivity === id &&
        // Recovery disarm (unknown activity/heat, registry failure)
        // clears config from ANY state at decision time; the
        // ordinary row disarm stays armed/ended only. It still
        // refuses if the round moved on since the click — the
        // state it named must be the one it clears.
        (opts.recovery
          ? freshState(fresh) === captured.roundState &&
            (fresh.roundId || null) === captured.roundId &&
            (fresh.heat ?? null) === capturedHeat
          : opts.recovery ||
            ["armed", "ended"].includes(freshState(fresh))))) {
      disarmInFlight = false;
      updateActivityStates();
      return;
    }
    // Disarm sends the class back to the hub: locked AND no active
    // activity, with endKind saying why the activity vanished.
    await writeConfig({ roundState: "locked", activeActivity: null,
      roundId: null, startAt: null, armId: null, stepDelay: null, disturbances: null,
      finalBoss: false,
      competitorKc: null, competitorTauI: null, competitorName: null,
      endKind: "disarmed" });
    if (leftoverHold === disarmRoundId) leftoverHold = null;
    hideLeftoverBanner();
    showUndoBar(
      `Disarmed ${activityLabel(id)} Round ${snap.heat ?? "—"} ` +
      `(${snap.roundState}). Students return to the hub; config ` +
      `is locked with no active activity. Already-recorded ` +
      `results are not deleted.` +
      (wasLive
        ? " Undo returns the activity to ARMED so it can be " +
          "started again; it cannot resume the live round."
        : ""),
      async () => {
        if (wasLive && !PI_PHASES.includes(snap.roundState)) {
          await writeConfig(armedUndoPatch(snap));
          updateActivityStates(); render();
        } else {
          await restoreConfigSnapshot(snap);
        }
        showActionNotice("Disarm undone.");
      });
  } catch (err) { showActionError(err); }
  disarmInFlight = false;
  updateActivityStates();
}

// Abort a live heat WITHOUT a snapshot: the escape hatch for a
// heat that should never have started (wrong heat, fire drill).
// Students return to the hub; nothing is recorded.
const abortHeat = (id) => withConsoleAction("Abort", () => abortHeatInner(id));
async function abortHeatInner(id) {
  if (PROJECTOR || !id || !isLiveRound(id) || pendingSnapshot || endInFlight) return;
  stopDrainSound();
  // Round 21: name what is being discarded — elapsed/remaining and
  // how many students are in the heat — so a misclick beside End
  // at 84 s of an 85 s heat cannot be reflexively approved blind.
  const duration = heatWallDuration(id, config.heat); // wall s
  const elapsed = Number.isFinite(+config.startAt)
    ? (Date.now() + serverOffset - +config.startAt) / 1000 : null;
  const clockText = elapsed === null
    ? "elapsed time unknown"
    : elapsed < 0
      ? `countdown, starts in ${Math.ceil(-elapsed)} s`
      : `${Math.floor(elapsed)} s elapsed` +
        (duration !== null
          ? ` of ${Math.round(duration)} real s (${Math.max(0, Math.ceil(duration - elapsed))} s remaining)`
          : "");
  // Round 33: count FRESH reports (isLive: serverTs within 5 s,
  // not disconnected), countdown included — countdown reports
  // carry status COUNTDOWN, so the old RUNNING/FINISHED/OVERFLOW
  // filter read "0 student(s) reporting" in the exact wrong-start
  // abort this dialog exists for, while a tab closed minutes ago
  // still counted during running. Same freshness the connected
  // count and Start warning use.
  const participants = [...roster.keys()].filter((uid) => {
    const s = students.get(uid);
    return s && isLive(s) && s.activity === id &&
      +s.data?.heat === +config.heat &&
      reportRoundId(s) === config.roundId &&
      ["COUNTDOWN", "RUNNING", "FINISHED", "OVERFLOW"]
        .includes(s.data?.status);
  }).length;
  const snap = captureConfigSnapshot();
  const abortRoundId = config.roundId;
  // Round 18: an abort at/after the buzzer must not discard a
  // completed heat. Past duration, Abort is refused — End (or the
  // auto-end) snapshots the finished heat instead. Checked here on
  // local config (covers test mode) and again on the fresh re-read
  // below, in case this console's clock/config was stale.
  const pastBuzzer = (cfg) => {
    const duration = heatWallDuration(id, cfg.heat); // wall s
    return duration !== null && Number.isFinite(+cfg.startAt) &&
      (Date.now() + serverOffset - +cfg.startAt) / 1000 >= duration;
  };
  const refusePastBuzzer = () => {
    const err = new Error(
      "Abort refused — nothing was sent: this round has already " +
      "reached its full duration, so aborting would discard a " +
      "completed round with no record. Use End round to snapshot " +
      "the results instead.");
    err.notSent = true;
    showActionError(err);
  };
  if (pastBuzzer(config)) { refusePastBuzzer(); return; }
  endInFlight = true;
  updateActivityStates();
  clearActionError();
  try {
    let freshPastBuzzer = false;
    if (!await configStillMatches("Abort", (fresh) => {
        freshPastBuzzer = pastBuzzer(fresh);
        return fresh.activeActivity === id &&
        ["countdown", "running"].includes(freshState(fresh)) &&
        (!abortRoundId || fresh.roundId === abortRoundId) &&
        !freshPastBuzzer;
      })) {
      if (freshPastBuzzer) refusePastBuzzer();
      endInFlight = false;
      updateActivityStates();
      return;
    }
    clearTimeout(runningTimer);
    clearTimeout(autoEndTimer);
    timersKey = null;
    const heldRoundId = config.roundId;
    await writeConfig({ roundState: "ended", roundId: null,
      startAt: null, stepDelay: null, disturbances: null,
      finalBoss: false,
      competitorKc: null, competitorTauI: null, competitorName: null,
      endKind: "aborted" });
    // Hold/banner clear only on the successful action (round
    // 14): a failed write leaves both for a retry.
    if (leftoverHold === heldRoundId) leftoverHold = null;
    hideLeftoverBanner();
    showUndoBar(
      `Aborted ${activityLabel(id)} Round ${snap.heat} ` +
      `(${clockText}; ${participants} student(s) were reporting) ` +
      `WITHOUT recording results. Students return to the hub ` +
      `and this round leaves no record. Undo returns the ` +
      `activity to ARMED so it can be started again; it cannot ` +
      `resume the live round.`,
      async () => {
        await writeConfig(armedUndoPatch(snap));
        updateActivityStates(); render();
        showActionNotice("Abort undone: activity is armed again.");
      });
  } catch (err) { showActionError(err); }
  endInFlight = false;
  updateActivityStates();
}

// Award computation (TANK-SPEC §7 + Amendment A1) from one heat's
// snapshot rows. Qualifications: Fastest Settle / Least Overshoot /
// Smoothest Valve require a FINISHER who settled (settleTime >= 0;
// ~0 counts — settleTime -1 means never settled) AND finished in
// the ±2% band (|finalError| <= 2; legacy rows without finalError
// only when level is in band). Smoothest Valve additionally has a
// quality floor (A8; gate re-based A46): score >= 500 and settle
// instant finalStepT + settleTime <= duration - 5 (the closing
// down-step leaves only 15-21 s, so the old duration-20 gate was
// impossible; duration-5 is the 5 s hold proof), so crawling to
// the band at the buzzer cannot win it by barely moving the
// valve. ANY qualifying recovery excursion (A8/A46: recoveryPeak
// >= peak SP + 5, whenever it happened) forfeits Fastest Settle
// and Least Overshoot (not Winner,
// Smoothest, or Best Recovery itself). Best Recovery: finisher,
// core recoveryPeak >= peak SP + 5 (no peakLevel fallback) and
// score >= 300 (round 14: a floored-score spike-and-return bought
// the award at zero marginal cost; the floor prices it). Winner:
// highest rank encoding among FINISHED/OVERFLOW, tie-break raw
// IAE; the recorded value is the winner's SCORE, never the rank
// encoding. First entry >10 s after heat start (joinedElapsed, or
// the console first-seen latch) is award-ineligible UNLESS the
// console witnessed the student present before/at the start
// (presentEarly, round 26: armed standby, countdown, or reporting
// inside 10 s) — presence preserves eligibility while the
// late-entry charge in softIae stands. Missing
// softIae/joinedElapsed is ineligible, never assumed clean.
function computeAwards(rows, finalSp = null, duration = null,
    finalStepT = 0, peakSp = null, opts = {}) {
  // Unit 110: score 1000-4.5*soft-0.20*travel (registry charges);
  // settleTime is recovery after the ACTUAL last disturbance
  // (jitter +-2 vs nominal finalStepT, hence settleSlack);
  // Smoothest holding = 45.4*finalK.
  const charge = Number.isFinite(opts.scoreCharge) ? opts.scoreCharge : 1.7;
  const travelCharge = Number.isFinite(opts.travelCharge) ? opts.travelCharge : 0;
  const settleSlack = Number.isFinite(opts.settleSlack) ? opts.settleSlack : 0;
  // A46: recovery threshold rides the PEAK target; finalSp is the
  // closing target (settle/final band). Legacy callers without a
  // peak fall back to finalSp (pre-A46 schedules peaked at final).
  const recoveryThr = (Number.isFinite(peakSp) ? peakSp
    : Number.isFinite(finalSp) ? finalSp : 93) + 5;
  const num = (r, k) => Number.isFinite(+r[k]) && r[k] !== "" && r[k] != null
    ? +r[k] : null;
  const eligible = (r) => {
    // Missing softIae or joinedElapsed is INELIGIBLE (A4), never
    // assumed clean: both are required report fields, and absence
    // means the row cannot be verified against the scoring rules.
    const j = num(r, "joinedElapsed");
    return j !== null && (j <= 10 || (num(r, "presentEarly") ?? 0) >= 1) &&
      num(r, "softIae") !== null;
  };
  const pick = (candidates, key, dir, transform = (v) => v) => {
    let best = null;
    for (const r of candidates) {
      const raw = num(r, key);
      if (raw === null) continue;
      const v = transform(raw);
      if (!best || (dir > 0 ? v > best.value : v < best.value) ||
          (v === best.value && (num(r, "iae") ?? Infinity) <
            (num(best.row, "iae") ?? Infinity))) {
        best = { row: r, value: v };
      }
    }
    return best ? { uid: best.row.uid, name: best.row.name,
      code: best.row.code, value: best.value } : null;
  };
  const pool = rows.filter(eligible);
  // Settle-based awards additionally require the FINAL level in
  // the ±2% band (A4): |finalError| <= 2 when the report carries
  // finalError; absent finalError (legacy) is eligible only when
  // the recorded level is in band around the final SP.
  const finalInBand = (r) => {
    // Round 43 (A4): final LEVEL in band is required; a reported
    // finalError alone, with no level, cannot pass the settle gate.
    const lvl = num(r, "level");
    if (lvl === null) return false;
    const fe = num(r, "finalError");
    if (fe !== null) return Math.abs(fe) <= 2;
    const sp = Number.isFinite(finalSp) ? finalSp : num(r, "sp");
    return lvl !== null && sp !== null && Math.abs(lvl - sp) <= 2;
  };
  // Award coherence (round 29): touching 100% is overflow (§3),
  // so a FINISHED row claiming peakLevel/recoveryPeak >= 100 is
  // face-incoherent and wins no finisher award (absent fields on
  // legacy rows are not penalised). Likewise settleTime is
  // seconds after the final step, so the settle instant
  // finalStepT + settleTime must fall inside the heat — a
  // settleTime of 999 in an 85 s heat cannot win Fastest Settle.
  // Entry coherence (round 42): the settle instant also cannot
  // precede the claimed entry joinedElapsed (1 s slack) — a
  // presentEarly row with joinedElapsed=50, settleTime=0 in
  // Heat 1 (final step 45 s) settled 5 s before entering and
  // won Fastest Settle / Least Overshoot over honest finishers.
  // Settle-incoherent rows keep Winner eligibility (their
  // score/rank stand); only settle-based awards are forfeited.
  const coherentFinisher = (r) => {
    if (r.status !== "FINISHED") return false;
    const peak = num(r, "peakLevel");
    const rp = num(r, "recoveryPeak");
    return (peak === null || peak < 100) && (rp === null || rp < 100);
  };
  const settleInstant = (r) =>
    (Number.isFinite(finalStepT) ? finalStepT : 0) +
    (num(r, "settleTime") ?? -1);
  const settledFinishers = pool.filter((r) =>
    coherentFinisher(r) && (num(r, "settleTime") ?? -1) >= 0 &&
    (!Number.isFinite(duration) || settleInstant(r) <= duration + settleSlack) &&
    settleInstant(r) >= (num(r, "joinedElapsed") ?? 0) - 1 &&
    finalInBand(r));
  // Recovery forfeit (A8, widened round 13; threshold A46): ANY
  // qualifying recovery excursion (core recoveryPeak >= peak
  // SP + 5) forfeits Fastest Settle and Least Overshoot, whenever
  // it happened. The console-latched recoveryAfterWindow
  // (crossing past peak-step + 20 s) also forfeits, covering an
  // excursion the core metric did not credit.
  const recoveryForfeit = (r) => {
    if ((num(r, "recoveryAfterWindow") ?? 0) >= 1) return true;
    const rp = num(r, "recoveryPeak");
    return rp !== null && rp >= recoveryThr;
  };
  // Score floor (A9, round 15): Fastest Settle / Least Overshoot
  // also require score >= 300, like Best Recovery — a floored-score
  // run must not collect settle/overshoot awards at zero cost.
  const scoreOf = (r) => num(r, "score") ??
    (num(r, "softIae") !== null ? 1000 - charge * num(r, "softIae") - travelCharge * (num(r, "valveTravel") ?? 0) : null);
  const settleAwardPool = settledFinishers.filter(
    (r) => !recoveryForfeit(r) && (scoreOf(r) ?? -1) >= 300);
  // Smoothest Valve quality floor (round 12) + final-rate proxy
  // (round 14): settled finishers already finish in band
  // (|finalError| <= 2) with score >= 500, but a student can cross
  // the band at the buzzer with the valve wide open or shut —
  // level in band, rate of change anything but smooth. When the
  // final valve position is reported, it must sit near the
  // holding position for the recorded level (within 5 valve
  // points since round 19 / A12, ~0.25 %/s of level rate at the
  // frozen gain — 10 points let a slow fly-through above the
  // overflow threshold win Heat 3), so the
  // finish is a held level, not a fly-through. Absent valve
  // (legacy rows) is not penalised.
  const smoothestPool = settledFinishers.filter((r) => {
    const score = num(r, "score") ??
      (num(r, "softIae") !== null ? 1000 - charge * num(r, "softIae") - travelCharge * (num(r, "valveTravel") ?? 0) : null);
    if (score === null || score < 500) return false;
    if (Number.isFinite(duration) &&
        (Number.isFinite(finalStepT) ? finalStepT : 0) +
          (num(r, "settleTime") ?? Infinity) > duration - 5 + settleSlack) return false;
    const valve = num(r, "valve");
    if (valve !== null) {
      const lvl = num(r, "level") ??
        (Number.isFinite(finalSp) ? finalSp : num(r, "sp"));
      if (lvl !== null) {
        const holding = Number.isFinite(opts.finalK)
          ? 45.4 * opts.finalK
          : (typeof uSteadyFn !== "undefined" && uSteadyFn)
            ? uSteadyFn(lvl)
            : 100 * (2.93 / 5.0) * Math.sqrt(Math.max(lvl, 0) / 100);
        if (Math.abs(valve - holding) > 5) return false;
      }
    }
    return true;
  });
  // No fallback winner: if nobody eligible has a rank, there is no
  // winner — never crown the top row or an ineligible student.
  // INCOMPLETE/RUNNING rows are never finishers and never win.
  // Entry coherence (round 42): an OVERFLOW row whose survived
  // precedes its claimed joinedElapsed (1 s slack) overflowed
  // before entering and cannot win on that survival; the
  // snapshot demotes such rows to INCOMPLETE, and this gate
  // covers recomputation over recorded/legacy rows. Absent
  // survived/joinedElapsed on legacy rows is not penalised here
  // (eligibility already requires joinedElapsed).
  const coherentOverflow = (r) => {
    if (r.status !== "OVERFLOW") return false;
    const survived = num(r, "survived");
    const joined = num(r, "joinedElapsed");
    return survived === null || joined === null ||
      survived >= joined - 1;
  };
  let winner = pick(pool.filter((r) =>
    coherentFinisher(r) || coherentOverflow(r)), "rank", +1);
  if (winner) {
    const wRow = rows.find((r) => r.uid === winner.uid);
    const wScore = num(wRow || {}, "score");
    if (wScore !== null) winner = { ...winner, value: wScore };
  }
  return {
    winner,
    fastestSettle: pick(settleAwardPool, "settleTime", -1),
    // Clamped at 0: a peak below the final setpoint is not negative
    // overshoot to be rewarded. Ties at 0 break by lower IAE.
    leastOvershoot: pick(settleAwardPool, "overshoot", -1,
      (v) => Math.max(0, v)),
    smoothestValve: pick(smoothestPool, "valveTravel", -1),
    // A46: Best Recovery threshold is peak SP + 5 and the final
    // level must be in the closing band, from the core
    // recoveryPeak metric ONLY (-1 = none).
    bestRecovery: (() => {
      const thr = recoveryThr;
      let best = null;
      for (const r of pool) {
        // A5: recovery also requires finishing in the ±2% band —
        // peaking, returning, then wandering off is not a recovery.
        if (!coherentFinisher(r) || !finalInBand(r)) continue;
        // Score floor (round 14): recovery bought from a floored
        // score costs nothing and inverts the brake-early lesson.
        const rScore = num(r, "score") ??
          (num(r, "softIae") !== null ? 1000 - charge * num(r, "softIae") - travelCharge * (num(r, "valveTravel") ?? 0) : null);
        if (rScore === null || rScore < 300) continue;
        const rp = num(r, "recoveryPeak");
        const v = rp !== null && rp >= thr ? rp : -1;
        if (v < thr) continue;
        if (!best || v > best.value ||
            (v === best.value && (num(r, "iae") ?? Infinity) <
              (num(best.row, "iae") ?? Infinity))) best = { row: r, value: v };
      }
      return best ? { uid: best.row.uid, name: best.row.name,
        code: best.row.code, value: best.value } : null;
    })(),
  };
}

// Unit 210 awards (spec S6): finisher-only except Winner (tuple:
// finishers above failures, failures by survival), late-entry
// ineligible, metrics unrounded, sentinels excluded, no fallback.
function computeAwards210(rows) {
  const num = (r, k) => Number.isFinite(+r[k]) && r[k] !== "" &&
    r[k] != null ? +r[k] : null;
  const eligible = (r) => {
    const j = num(r, "joinedElapsed");
    return j !== null && (j <= 10 || (num(r, "presentEarly") ?? 0) >= 1) &&
      num(r, "softIaeL") !== null && num(r, "softIaeT") !== null;
  };
  const pool = rows.filter(eligible);
  const fin = pool.filter((r) => r.status === "FINISHED" &&
    (num(r, "peakLevel") ?? 0) < 100 &&
    (num(r, "peakTemp") ?? 0) < 70 && (num(r, "lowTemp") ?? 99) > 35);
  const fail = pool.filter((r) => r.status === "FAILED");
  const pick = (cands, key, dir) => {
    let best = null;
    for (const r of cands) {
      const v = num(r, key);
      if (v === null) continue;
      if (!best || (dir > 0 ? v > best.value : v < best.value) ||
          (v === best.value &&
           (num(r, "iae") ?? Infinity) < (num(best.row, "iae") ?? Infinity)))
        best = { row: r, value: v };
    }
    return best ? { uid: best.row.uid, name: best.row.name,
      code: best.row.code, value: best.value } : null;
  };
  let winner = pick(fin, "score", +1);
  if (!winner) {
    const w = pick(fail, "survived", +1);
    if (w) winner = { ...w, value: num(rows.find((r) => r.uid === w.uid),
      "score") ?? w.value };
  }
  const settled = fin.filter((r) => (num(r, "settledAtEnd") ?? 0) >= 1);
  const recovery = fin.filter((r) => (num(r, "amberEntered") ?? 0) >= 1 &&
    (num(r, "settledAtEnd") ?? 0) >= 1);
  const excursion = (r) => Math.max(
    ((num(r, "peakLevel") ?? 50) - 95) / 5,
    ((num(r, "peakTemp") ?? 50) - 67) / 3,
    (38 - (num(r, "lowTemp") ?? 50)) / 3);
  let bestRecovery = null;
  for (const r of recovery) {
    const v = excursion(r);
    if (!bestRecovery || v > bestRecovery.value ||
        (v === bestRecovery.value &&
         (num(r, "iae") ?? Infinity) <
           (num(bestRecovery.row, "iae") ?? Infinity)))
      bestRecovery = { row: r, value: v };
  }
  return {
    winner,
    bothLoops: pick(fin, "bothLoops", +1),
    smoothestValves: pick(settled, "valveTravel", -1),
    fastestSettle: pick(fin.filter((r) =>
      (num(r, "settleTime") ?? 9999) < 9999), "settleTime", -1),
    leastOvershoot: pick(fin.filter((r) =>
      (num(r, "overshoot") ?? 99) < 99), "overshoot", -1),
    bestRecovery: bestRecovery ? { uid: bestRecovery.row.uid,
      name: bestRecovery.row.name, code: bestRecovery.row.code,
      value: bestRecovery.value } : null,
  };
}

// Unit 300 awards (spec S6): finisher-only except Winner and
// Closest Matrix; late-entry ineligible; metrics unrounded; no
// fallback. heat selects the award set (2.5 = step test).
const MATRIX_TRUE300 = [-0.20, 0.18, -0.15, 0.22]; // RT,ST,RB,SB
function matrixError300(r) {
  const entered = [r.matrixEntered00 ?? r.matrixRT,
    r.matrixEntered01 ?? r.matrixST, r.matrixEntered10 ?? r.matrixRB,
    r.matrixEntered11 ?? r.matrixSB]
    .map((v) => Number.isFinite(+v) && v != null && v !== "" ? +v : null);
  if (entered.every((v) => v !== null)) {
    // Valid signs required (more reflux cools both, steam heats).
    if (!(entered[0] < 0 && entered[1] > 0 &&
          entered[2] < 0 && entered[3] > 0)) return null;
    const numE = Math.hypot(...entered.map((v, i) => v - MATRIX_TRUE300[i]));
    return numE / Math.hypot(...MATRIX_TRUE300);
  }
  // No entered values in the record: use the reported derived
  // field (client-trusted residual, bounded at snapshot).
  const reported = Number.isFinite(+r.matrixError) && r.matrixError != null
    ? +r.matrixError : null;
  return reported !== null && reported >= 0 ? reported : null;
}
function computeAwards300(rows, heat) {
  const num = (r, k) => Number.isFinite(+r[k]) && r[k] !== "" &&
    r[k] != null ? +r[k] : null;
  const eligible = (r) => {
    const j = num(r, "joinedElapsed");
    return j !== null && (j <= 10 || (num(r, "presentEarly") ?? 0) >= 1);
  };
  const pool = rows.filter(eligible);
  const softSum = (r) => (num(r, "softIaeTop") ?? Infinity) +
    (num(r, "softIaeBot") ?? Infinity);
  const pick = (cands, valueOf, dir) => {
    let best = null;
    for (const r of cands) {
      const v = valueOf(r);
      if (v === null || !Number.isFinite(v)) continue;
      if (!best || (dir > 0 ? v > best.value : v < best.value) ||
          (v === best.value &&
           (num(r, "rawIaeSum") ?? num(r, "iae") ?? Infinity) <
           (num(best.row, "rawIaeSum") ?? num(best.row, "iae") ?? Infinity)))
        best = { row: r, value: v };
    }
    return best ? { uid: best.row.uid, name: best.row.name,
      code: best.row.code, value: best.value } : null;
  };
  // Closest Matrix: MEASURED rows only (PARTIAL/FALLBACK ineligible).
  const closestMatrix = pick(pool.filter((r) =>
    r.matrixSource === "MEASURED"),
    (r) => matrixError300(r), -1);
  if (+heat === 2.5) return { closestMatrix };
  const fin = pool.filter((r) => r.status === "FINISHED" &&
    num(r, "softIaeTop") !== null && num(r, "softIaeBot") !== null &&
    (num(r, "peakTop") ?? 0) <= 82 && (num(r, "peakBot") ?? 0) <= 112 &&
    (num(r, "minBot") ?? 104) >= 98);
  const fail = pool.filter((r) => r.status === "FAILED" &&
    num(r, "softIaeTop") !== null && num(r, "softIaeBot") !== null);
  // Winner tuple: finishers total desc / raw IAE asc; else failures
  // survival desc / soft IAE sum asc. Value = total (finisher) or
  // survival (failure; displays say "no total" for FAILED rows).
  let winner = pick(fin, (r) => num(r, "total") ?? num(r, "score"), +1);
  if (!winner && fail.length) {
    const sorted = [...fail].sort((a, b) =>
      ((num(b, "survivedS") ?? num(b, "survived") ?? 0) -
       (num(a, "survivedS") ?? num(a, "survived") ?? 0)) ||
      (softSum(a) - softSum(b)));
    const w = sorted[0];
    winner = { uid: w.uid, name: w.name, code: w.code,
      value: num(w, "survivedS") ?? num(w, "survived") ?? 0 };
  }
  const sub = (r, k) => num(r, k);
  const bothEndsOf = (r) => sub(r, "subTop") !== null &&
    sub(r, "subBot") !== null
    ? Math.min(sub(r, "subTop"), sub(r, "subBot")) : num(r, "bothEnds");
  const settled = fin.filter((r) => (num(r, "settledAtEnd") ?? 0) >= 1);
  const excursion = (r) => {
    const parts = [];
    if (num(r, "peakTop") !== null) parts.push((num(r, "peakTop") - 79) / 3);
    if (num(r, "minBot") !== null) parts.push((101 - num(r, "minBot")) / 3);
    if (num(r, "peakBot") !== null) parts.push((num(r, "peakBot") - 109) / 3);
    if (num(r, "peakLoadPct") !== null)
      parts.push((num(r, "peakLoadPct") - 95) / 5);
    if (num(r, "minLoadPct") !== null)
      parts.push((35 - num(r, "minLoadPct")) / 5);
    if (parts.length) return Math.min(1, Math.max(...parts));
    const reported = num(r, "bestRecovery");
    return reported !== null ? Math.min(1, reported) : null;
  };
  const recoveryPool = fin.filter((r) => {
    const amber = num(r, "amberEntered"), rec = num(r, "recovered");
    if (amber !== null || rec !== null)
      return (amber ?? 0) >= 1 && (rec ?? 0) >= 1;
    return (num(r, "bestRecovery") ?? 0) > 0;
  });
  return {
    winner,
    bothEnds: pick(fin, bothEndsOf, +1),
    // Smoothest Valves: Round 1 only, settled at 75/105, floors.
    smoothestValves: +heat === 1 ? pick(settled.filter((r) =>
      (num(r, "total") ?? num(r, "score") ?? 0) >= 700 &&
      (bothEndsOf(r) ?? 0) >= 320),
      (r) => num(r, "travelPct") ?? num(r, "valveTravel"), -1) : null,
    fastestSettle: pick(fin.filter((r) =>
      num(r, "settleS") !== null && num(r, "settleS") < 9999),
      (r) => num(r, "settleS"), -1),
    bestRecovery: pick(recoveryPool.filter((r) =>
      (excursion(r) ?? 0) > 0), excursion, +1),
    closestMatrix,
    // Best Decoupler: own MEASURED matrix only (page states
    // PARTIAL/FALLBACK ineligible).
    bestDecoupler: +heat === 3 ? pick(fin.filter((r) =>
      r.matrixSource === "MEASURED"),
      (r) => num(r, "total") ?? num(r, "score"), +1) : null,
  };
}

// Snapshot participants ONLY (A1): roster students whose latest
// report is for this activity and heat, is fresh (serverTs < 15 s
// old), and carries a participant status. Name/code come from the
// roster record, never from report data (a forged report cannot
// rename its author in the permanent record). Fields are a bounded
// whitelist — anything else a client sends is dropped, and numbers
// are clamped to the same ranges the database rules enforce.
const SNAPSHOT_BOUNDS = {
  rank: [0, 2000], score: [0, 1000], level: [0, 100], sp: [0, 100],
  valve: [0, 100], valveCmd: [0, 100], uAct: [0, 100],
  iae: [0, 10000], softIae: [0, 10000],
  recoveryPeak: [-1, 100], survived: [0, 10000],  // -1 = no recovery (sentinel)
  settleTime: [-1, 10000], overshoot: [0, 100],
  valveTravel: [0, 100000], peakLevel: [0, 100], heat: [0, 100],
  joinedElapsed: [0, 10000], finalError: [-100, 100],
  recoveryAfterWindow: [0, 1],   // console-latched excursion timing (r12)
  // Unit 210 blending fields (bounded; cause is string, handled apart)
  scoreL: [0, 500], scoreT: [0, 500], temp: [0, 100], tempSp: [0, 100],
  valveHot: [0, 100], valveCold: [0, 100],
  valveHotCmd: [0, 100], valveColdCmd: [0, 100],
  softIaeL: [0, 10000], softIaeT: [0, 10000],
  rawIaeL: [0, 10000], rawIaeT: [0, 10000],
  travel: [0, 100000], bothLoops: [0, 500],
  peakTemp: [0, 100], lowTemp: [0, 100],
  amberEntered: [0, 1], settledAtEnd: [0, 1],
  finalTempError: [-100, 100],
  kcT: [0, 30], tauIT: [0, 300], kcL: [0, 30], tauIL: [0, 300],
  feedS: [0, 200], hotFrac: [0, 100],
  // Unit 300 distillation fields (spec S7 dictionary; pvBot bound
  // is its own — bottom runs 104-112 C, trip >112 — never widened
  // generic temp/level). Generic aliases (score/softIae/iae/
  // survived/settleTime/valveTravel) are derived in buildSnapshot.
  pvTop: [40, 140], pvBot: [40, 140], spTop: [60, 90], spBot: [90, 120],
  loadPct: [0, 200], demR: [0, 100], demS: [0, 100],
  stemR: [0, 100], stemS: [0, 100],
  survivedS: [0, 10000], softIaeTop: [0, 10000], softIaeBot: [0, 10000],
  rawIaeSum: [0, 10000], subTop: [0, 500], subBot: [0, 500],
  total: [0, 1000], travelPct: [0, 100000], settleS: [0, 10000],
  peakTop: [40, 140], peakBot: [40, 140], minBot: [40, 140],
  peakLoadPct: [0, 200], minLoadPct: [0, 200],
  kc301: [0, 15], ti301: [0, 60], kc302: [0, 15], ti302: [0, 60],
  bothEnds: [0, 500], bestRecovery: [0, 1], matrixError: [0, 10],
  recovered: [0, 1],
  matrixRT: [-0.45, 0.45], matrixST: [-0.45, 0.45],
  matrixRB: [-0.45, 0.45], matrixSB: [-0.45, 0.45],
  usedRT: [-0.45, 0.45], usedST: [-0.45, 0.45],
  usedRB: [-0.45, 0.45], usedSB: [-0.45, 0.45],
  matrixEntered00: [-0.45, 0.45], matrixEntered01: [-0.45, 0.45],
  matrixEntered10: [-0.45, 0.45], matrixEntered11: [-0.45, 0.45],
  matrixUsed00: [-0.45, 0.45], matrixUsed01: [-0.45, 0.45],
  matrixUsed10: [-0.45, 0.45], matrixUsed11: [-0.45, 0.45],
  stepBaseTop: [40, 140], stepBaseBot: [40, 140],
  stepFinalTop: [40, 140], stepFinalBot: [40, 140],
  stepDeltaU: [0, 100], stepTest: [0, 2], practiceRun: [0, 1],
};
const PARTICIPANT_STATUS = ["RUNNING", "FINISHED", "OVERFLOW", "FAILED"];
// All-terminal snapshot (round 25): every roster student is in
// the record and every row is FINISHED or OVERFLOW — nobody is
// still playing and nobody is excluded. Ending then, even before
// the full duration elapsed (whole class overflowed by t=45 s of
// 85 s), records a FULL result with awards/standings, not a
// partial: the heat is over in every way that matters, and the
// alternative was dead time or forfeiting the record. Any
// RUNNING/INCOMPLETE row or any excluded student keeps the
// early-End partial rule exactly as before.
const snapshotAllTerminal = (snap) => snap.participants > 0 &&
  snap.excluded.length === 0 &&
  Object.values(snap.record.students || {}).every((r) =>
    ["FINISHED", "OVERFLOW", "FAILED"].includes(r.status));
function buildSnapshot(id, opts = {}) {
  const heat = Number.isFinite(+config.heat) ? +config.heat
    : (selectedHeat.get(id) ?? 1);
  const duration = heatDuration(id, heat); // plant s
  const nowServer = Date.now() + serverOffset;
  // MT-003: elapsed here is PLANT seconds -- every comparison in
  // buildSnapshot is against plant-clock report fields (t,
  // survived, joinedElapsed, duration). Wall elapsed x timeScale.
  const elapsed = Number.isFinite(+config.startAt)
    ? (nowServer - +config.startAt) / 1000 * heatTimeScale(id, heat)
    : null;
  const rows = [];
  const studentsOut = {};
  const excluded = [];   // { name, reason } — shown to the teacher
  const latch = overflowLatch[config.roundId] || {};
  const fLatch = (typeof finishedLatch !== "undefined"
    ? finishedLatch : {})[config.roundId] || {};
  for (const [uid, r] of roster) {
    const s = students.get(uid);
    // Overflow latch first (resurrection guard), then the
    // FINISHED latch (round 13): either terminal observation
    // honoured over whatever the latest report now says.
    const latched = latch[uid] || fLatch[uid];
    let data = (s && s.data && typeof s.data === "object") ? s.data : null;
    if (latched) {
      // Earliest observed overflow wins over any later report,
      // however fresh or well-formed the later report looks.
      data = { ...latched };
    } else {
      if (!s || s.activity !== id) {
        excluded.push({ name: r.name, reason: "no report for this activity" });
        continue;
      }
      if (!data || +data.heat !== heat) {
        excluded.push({ name: r.name, reason: "report is for another round" });
        continue;
      }
      const rr = reportRoundId(s);
      // Every participant report must NAME this round (round 11,
      // RUNNING included): a roundId-less report is a stale
      // previous-heat tail until proven otherwise, and recording
      // it — even as INCOMPLETE — fabricates presence in a heat
      // the student may never have entered.
      if (rr !== config.roundId) {
        excluded.push({ name: r.name,
          reason: rr ? "report is for another round"
                     : "report without roundId" });
        continue;
      }
      const age = nowServer - (+s.serverTs || 0);
      const reportT = Number.isFinite(+s.t) ? +s.t : null;
      // Terminal coherence vs the heat clock (round 26): the
      // snapshot itself — not only the terminal latches — must
      // refuse a terminal event that cannot have happened yet.
      // Previously report-clock staleness compared FINISHED t
      // against max(elapsed, duration), so at elapsed 10 s a
      // forged FINISHED t=85 softIae=0 (or OVERFLOW survived=85)
      // recorded as a finisher/longest survivor and, with the
      // round-25 all-terminal carve-out, won a full record 75 s
      // before the heat could finish. Now: FINISHED requires a
      // report clock that reached the end (t >= duration-1 when
      // duration is known) and is not ahead of the heat clock
      // (t <= elapsed+2), else it demotes to INCOMPLETE;
      // OVERFLOW requires survived <= elapsed+2, else the row is
      // excluded as incoherent. Latched rows skip this: the
      // latches already gated coherence when observed (round 14).
      // Unknown elapsed (no startAt) cannot judge — that snapshot
      // is partial with no awards/standings (round 14).
      // Round 42 mirrors the overflow latch's report-clock bound
      // on this direct path: the report clock freezes at the
      // overflow instant (t ~= survived), so survived=80 with
      // t=0 — which recorded rank 80 and beat honest survivors
      // when the console had not latched it — is excluded, as
      // is a report clock far past the survival it claims.
      if (elapsed !== null && data.status === "FINISHED" &&
          !(id === "distillation" && heat === 2.5) &&
          (reportT === null || reportT > elapsed + 2 ||
           (duration !== null && reportT < duration - 1))) {
        data = { ...data, status: "INCOMPLETE" };
      } else if (elapsed !== null &&
          (data.status === "OVERFLOW" || data.status === "FAILED") &&
          !(Number.isFinite(+data.survived) &&
            +data.survived <= elapsed + 2)) {
        excluded.push({ name: r.name,
          reason: "failure survival ahead of round clock" });
        continue;
      } else if ((data.status === "OVERFLOW" || data.status === "FAILED") &&
          reportT !== null &&
          Number.isFinite(+data.survived) &&
          (reportT < +data.survived - 5 ||
           reportT > Math.max(+data.survived,
             duration ?? +data.survived) + 5)) {
        excluded.push({ name: r.name,
          reason: "failure survival disagrees with report clock" });
        continue;
      }
      // Report-clock staleness: a report whose activity clock t lags
      // the heat elapsed by >5 s is stale however fresh serverTs
      // looks (frozen tab re-reporting, replayed state); a t ahead
      // of elapsed by >5 s is incoherent. FINISHED reports carry
      // t ~= duration, so they are checked against the duration.
      const tStale = reportT !== null && elapsed !== null &&
        ((data.status === "RUNNING" && elapsed - reportT > 5) ||
         reportT - Math.max(elapsed, duration ?? elapsed) > 5);
      if (tStale && data.status === "RUNNING") {
        data = { ...data, status: "INCOMPLETE" };
      } else if (tStale) {
        excluded.push({ name: r.name,
          reason: "report clock disagrees with round clock" });
        continue;
      }
      // Stale TERMINAL report (round 34): age alone no longer
      // excludes a FINISHED/OVERFLOW report that names this
      // round (checked above) and passed terminal coherence
      // against the heat clock (FINISHED t reached the end and
      // is not ahead of elapsed; OVERFLOW survived not ahead
      // of elapsed; report clock not ahead of the heat). A
      // console absent at the buzzer — crashed, closed, reopened
      // a minute later after students shut their laptops —
      // previously excluded every such report as "stale" and
      // snapshotted an empty/depleted record of a heat that
      // demonstrably completed; the roundId match already
      // defeats the previous-heat tail freshness guarded.
      // A future-dated serverTs (age < -5 s) is not staleness
      // and still excludes/demotes as before.
      const terminalCoherent = elapsed !== null &&
        ((data.status === "FINISHED" && duration !== null) ||
         data.status === "OVERFLOW" || data.status === "FAILED");
      if (!(age >= -5000 && age < 15000)) {
        // A stale RUNNING report for this activity/heat/round is
        // recorded as INCOMPLETE however
        // stale — even >15 s: the student was in the heat and went
        // silent. Never dropped, never promoted to finisher.
        if (data.status === "RUNNING") {
          data = { ...data, status: "INCOMPLETE" };
        } else if (data.status !== "INCOMPLETE" &&
            !(terminalCoherent && age >= 15000)) {
          excluded.push({ name: r.name, reason: "stale report" });
          continue;
        }
      }
      if (!PARTICIPANT_STATUS.includes(data.status) &&
          data.status !== "INCOMPLETE") {
        excluded.push({ name: r.name, reason: `status ${data.status || "—"}` });
        continue;
      }
    }
    const clean = { status: data.status };
    if (id === "blending" &&
        ["overflow", "trip-high", "trip-low", "none"].includes(data.cause))
      clean.cause = data.cause;
    for (const [k, [lo, hi]] of Object.entries(SNAPSHOT_BOUNDS)) {
      const v = data[k];
      if (typeof v === "number" && Number.isFinite(v)) {
        clean[k] = Math.min(hi, Math.max(lo, v));
      }
    }
    if (id === "distillation") {
      // tripCause enum (spec S7); lowercase aliases accepted and
      // normalised. `cause` alias kept for generic displays.
      const causeMap = { TOP_HIGH: "TOP_HIGH", "top-high": "TOP_HIGH",
        BOTTOM_LOW: "BOTTOM_LOW", "bottom-low": "BOTTOM_LOW",
        BOTTOM_HIGH: "BOTTOM_HIGH", "bottom-high": "BOTTOM_HIGH",
        FLOODING: "FLOODING", flooding: "FLOODING",
        WEEPING: "WEEPING", weeping: "WEEPING", none: "none" };
      const tc = causeMap[data.tripCause] || causeMap[data.cause];
      if (tc) { clean.tripCause = tc; clean.cause = tc; }
      if (["MEASURED", "PARTIAL", "FALLBACK"].includes(data.matrixSource))
        clean.matrixSource = data.matrixSource;
      // Matrix entered/used: array/object [RT,ST,RB,SB] flattened
      // to scalar snapshot fields (results rules admit scalars).
      const flatten = (src, keys) => {
        const arr = Array.isArray(src) ? src
          : (src && typeof src === "object"
              ? [src[0], src[1], src[2], src[3]] : null);
        if (!arr) return;
        keys.forEach((k, i) => {
          if (typeof arr[i] === "number" && Number.isFinite(arr[i]) &&
              clean[k] === undefined)
            clean[k] = Math.min(0.45, Math.max(-0.45, arr[i]));
        });
      };
      flatten(data.matrixEntered,
        ["matrixEntered00", "matrixEntered01",
         "matrixEntered10", "matrixEntered11"]);
      flatten(data.matrixUsed,
        ["matrixUsed00", "matrixUsed01", "matrixUsed10", "matrixUsed11"]);
      if (typeof data.stepPhase === "string" && data.stepPhase.length <= 32)
        clean.stepPhase = data.stepPhase;
      else if (typeof data.stepPhase === "number" &&
          Number.isFinite(data.stepPhase))
        clean.stepPhase = data.stepPhase;
      // Generic aliases derived from spec fields (standings/export/
      // hub code written against score/softIae/survived/...).
      if (clean.softIae === undefined &&
          clean.softIaeTop !== undefined && clean.softIaeBot !== undefined)
        clean.softIae = clean.softIaeTop + clean.softIaeBot;
      if (clean.iae === undefined && clean.rawIaeSum !== undefined)
        clean.iae = clean.rawIaeSum;
      if (clean.survived === undefined && clean.survivedS !== undefined)
        clean.survived = clean.survivedS;
      if (clean.settleTime === undefined)
        clean.settleTime = clean.settleS !== undefined ? clean.settleS : 9999;
      if (clean.valveTravel === undefined && clean.travelPct !== undefined)
        clean.valveTravel = clean.travelPct;
      if (clean.travel === undefined && clean.travelPct !== undefined)
        clean.travel = clean.travelPct;
      if (clean.score === undefined && clean.total !== undefined)
        clean.score = clean.total;
      const me = matrixError300(clean);
      if (me !== null) clean.matrixError = me;
    }
    // Award-metric extremes + score latch (rounds 6-7): honoured
    // over the final report — max travel/peak/overshoot/recovery
    // and max softIae/iae, earliest settle — so a wiped tab cannot
    // shrink its own metrics or restart its error integral. Score
    // is recomputed from the latched softIae below.
    const ml = (metricLatch[config.roundId] || {})[uid];
    if (ml) {
      for (const k of ["valveTravel", "peakLevel", "overshoot",
                       "recoveryPeak", "softIae", "iae", "softIaeL",
                       "softIaeT", "rawIaeL", "rawIaeT", "peakTemp",
                       "amberEntered", "softIaeTop", "softIaeBot",
                       "rawIaeSum", "peakTop", "peakBot", "peakLoadPct",
                       "travelPct", "recovered"]) {
        if (Number.isFinite(+ml[k]) &&
            (clean[k] === undefined || ml[k] > clean[k])) {
          const [lo, hi] = SNAPSHOT_BOUNDS[k];
          clean[k] = Math.min(hi, Math.max(lo, ml[k]));
        }
      }
      if (Number.isFinite(+ml.settleTime) && ml.settleTime >= 0 &&
          (clean.settleTime === undefined || clean.settleTime < 0 ||
           ml.settleTime < clean.settleTime)) {
        clean.settleTime = ml.settleTime;
      }
      if (ml.recoveryAfterWindow) clean.recoveryAfterWindow = 1;
      if (Number.isFinite(+ml.lowTemp) &&
          (clean.lowTemp === undefined || ml.lowTemp < clean.lowTemp))
        clean.lowTemp = Math.min(100, Math.max(0, ml.lowTemp));
      for (const k of ["minBot", "minLoadPct"]) {
        if (Number.isFinite(+ml[k]) &&
            (clean[k] === undefined || ml[k] < clean[k])) {
          const [lo, hi] = SNAPSHOT_BOUNDS[k];
          clean[k] = Math.min(hi, Math.max(lo, ml[k]));
        }
      }
      if (Number.isFinite(+ml.settleS) && ml.settleS >= 0 &&
          (clean.settleS === undefined || ml.settleS < clean.settleS)) {
        clean.settleS = ml.settleS;
        clean.settleTime = ml.settleS;
      }
    }
    // Cross-field consistency (A2, extended round 11): recompute
    // what is derivable, clamp what is merely out of range,
    // exclude what is incoherent. Order matters: joinedElapsed is
    // settled first because it floors the error integrals.
    if (clean.joinedElapsed !== undefined && elapsed !== null) {
      clean.joinedElapsed = Math.min(clean.joinedElapsed,
        Math.max(0, elapsed));
    }
    // A demoted/incomplete row cannot have survived past the heat
    // clock either (round 26: forged FINISHED survived=85 demoted
    // at elapsed 10 must not record survival from the future).
    if (clean.status === "INCOMPLETE" && clean.survived !== undefined &&
        elapsed !== null) {
      clean.survived = Math.min(clean.survived, Math.max(0, elapsed));
    }
    // Timing coherence vs the CLAIMED entry (round 42), checked
    // before the first-seen floor below can raise joinedElapsed
    // (a delayed first sighting must not retroactively make an
    // honest overflow/settle incoherent). Neither event can
    // precede entry (1 s slack for entry-clock/rounding):
    // - a settle instant finalStep + settleTime before
    //   joinedElapsed records as never settled (-1), forfeiting
    //   settle-based awards while score/rank stand;
    // - an OVERFLOW survived before joinedElapsed demotes to
    //   INCOMPLETE rank 0 — recorded as present, but the
    //   impossible survival earns no rank, award, or standings.
    // This catches direct reports and latches stored by older
    // builds alike; observeOverflow/observeMetrics now refuse
    // to latch either shape, and computeAwards re-checks both.
    if (clean.joinedElapsed !== undefined) {
      const heatDefT = (typeof registry !== "undefined" ? registry : [])
        .find((x) => x.id === id)?.heats.find((h) => h.n === heat);
      const finalStepT = heatFinalStepT(heatDefT);
      if (clean.settleTime !== undefined && clean.settleTime >= 0 &&
          clean.settleTime < 9999 &&
          finalStepT + clean.settleTime < clean.joinedElapsed - 1) {
        clean.settleTime = -1;
      }
      if ((clean.status === "OVERFLOW" || clean.status === "FAILED") &&
          clean.survived !== undefined &&
          clean.survived < clean.joinedElapsed - 1) {
        clean.status = "INCOMPLETE";
        if (elapsed !== null) {
          clean.survived = Math.min(clean.survived,
            Math.max(0, elapsed));
        }
      }
    }
    if (id === "distillation" && clean.settleS !== undefined &&
        clean.joinedElapsed !== undefined &&
        14 + clean.settleS < clean.joinedElapsed - 1) {
      delete clean.settleS; clean.settleTime = 9999;
    }
    // First-seen latch (A4, narrowed round 13): the sighting
    // floors joinedElapsed ONLY when the student was first seen
    // after the 10 s eligibility window AND was not witnessed
    // present early. Inside 10 s, first-seen is report arrival,
    // not entry — flooring it (round 12) charged honest students
    // for Wi-Fi/report delay. A missing joinedElapsed is supplied
    // from the latch the same way, under the same gate.
    const fsRound = (typeof firstSeenLatch !== "undefined"
      ? firstSeenLatch : {})[config.roundId];
    // Presence (round 26): console-witnessed armed-standby,
    // countdown, or inside-10 s reporting preserves award/
    // standings eligibility as its own recorded fact
    // (presentEarly), separate from joinedElapsed and its
    // late-entry charge: a crash/rejoin at t=12 or a Wi-Fi-delayed
    // entry at t=30 keeps the charge in softIae/score but stays
    // eligible. presentEarly is console-derived only — it is not
    // in SNAPSHOT_BOUNDS, so a client cannot forge it in report
    // data, and (round 27) only an explicit _present marking
    // counts — deriving presence from a first-seen value <= 10
    // let a genuinely late entrant manufacture eligibility.
    // The first-seen value itself is console elapsed at sighting
    // (round 28; client t only within 5 s coherence), so the
    // floor below cannot be disarmed by a claimed early clock.
    const armRound = config.armId
      ? (typeof firstSeenLatch !== "undefined"
          ? firstSeenLatch : {})[`arm:${config.armId}`]
      : null;
    const presentEarly = !!(fsRound?._present?.[uid] ||
      armRound?._present?.[uid]);
    if (presentEarly) clean.presentEarly = 1;
    if (fsRound?._early && typeof fsRound[uid] === "number" &&
        fsRound[uid] > 10 && !presentEarly) {
      clean.joinedElapsed = Math.max(clean.joinedElapsed ?? 0, fsRound[uid]);
    }
    // Late-entry charge floor: entering at joinedElapsed charges
    // retroactive error as if the level had stayed at the heat
    // start (A1), so softIae/iae can never be below that charge.
    // A forged joinedElapsed=30 with softIae=0 previously kept a
    // perfect score/rank (ineligible for awards, but top of the
    // record); now the integrals — and the recomputed score —
    // honour the minimum the claimed entry time implies.
    if (clean.joinedElapsed > 0 && clean.softIae !== undefined) {
      const heatDef = (typeof registry !== "undefined" ? registry : [])
        .find((x) => x.id === id)?.heats.find((h) => h.n === heat);
      let charge = null;
      if (id === "blending" && blendCore?.lateEntryCharge) {
        try {
          const c = blendCore.lateEntryCharge(heat,
            clean.joinedElapsed, config.jitter210);
          charge = { softIae: c.softL + c.softT,
                     iae: c.rawL + c.rawT,
                     softL: c.softL, softT: c.softT };
        } catch { charge = null; }
      }
      if (id === "distillation" && heat !== 2.5) {
        if (distCore?.lateEntryCharge) {
          try {
            const c = distCore.lateEntryCharge(heat,
              clean.joinedElapsed, config.jitter300);
            const softTop = c.softTop ?? c.softIaeTop ?? c.softT;
            const softBot = c.softBot ?? c.softIaeBot ?? c.softB;
            const rawTop = c.rawTop ?? c.rawIaeTop ?? 0;
            const rawBot = c.rawBot ?? c.rawIaeBot ?? 0;
            if (Number.isFinite(softTop) && Number.isFinite(softBot))
              charge = { softIae: softTop + softBot,
                iae: (c.rawIaeSum ?? rawTop + rawBot),
                softTop, softBot };
          } catch { charge = null; }
        }
        if (!charge) {
          // Analytic floor from the frozen schedule (spec S2/S4):
          // PVs held at 76/104, SPs 74/106 @10+j0, 76/104 @68+j1,
          // 75/105 @98+j2, band +-0.5. Exact, no core needed.
          const jit = (k) => {
            const v = Number(config.jitter300?.[k]);
            return Number.isFinite(v) ? Math.min(4, Math.max(-4, v)) : 0;
          };
          const segs = [[0, 76, 104], [10 + jit("j0"), 74, 106],
            [68 + jit("j1"), 76, 104], [98 + jit("j2"), 75, 105]];
          let softTop = 0, softBot = 0, raw = 0;
          for (let i = 0; i < segs.length; i++) {
            const a = segs[i][0];
            const b = i + 1 < segs.length ? segs[i + 1][0] : Infinity;
            const dt = Math.max(0, Math.min(clean.joinedElapsed, b) - a);
            const eTop = Math.abs(76 - segs[i][1]);
            const eBot = Math.abs(104 - segs[i][2]);
            softTop += Math.max(0, eTop - 0.5) * dt;
            softBot += Math.max(0, eBot - 0.5) * dt;
            raw += (eTop + eBot) * dt;
          }
          charge = { softIae: softTop + softBot, iae: raw,
            softTop, softBot };
        }
      }
      if (id === "disturbance-rejection" &&
          typeof lateCharge110Fn !== "undefined" && lateCharge110Fn) {
        try {
          charge = lateCharge110Fn(heat, clean.joinedElapsed,
            config.disturbances);
        } catch { charge = null; }
      }
      if (!charge && typeof lateChargeFn !== "undefined" && lateChargeFn &&
          id === "tank-level") {
        try {
          charge = lateChargeFn(heat, clean.joinedElapsed,
            Number.isFinite(+config.stepDelay) ? +config.stepDelay : 5);
        } catch { charge = null; }
      }
      if (!charge && id === "disturbance-rejection" && heatDef) {
        // Core failed to load: NEVER floor at 0 (late-join-wins).
        // Conservative lower bound on the uncontrolled deviation:
        // 25% of the initial drift rate, decaying — below
        // the true charge honest clients self-apply.
        // Actual jittered events from config when present (the
        // nominal schedule can understate an early-jittered
        // event); nominal only as last resort.
        let evts = [];
        const dist = (typeof config !== "undefined" &&
          config.disturbances) || null;
        if (dist && typeof dist === "object") {
          evts = Object.values(dist).map((v) => {
            const [t, k] = String(v).split(",").map(Number);
            return [t, k];
          }).filter(([t, k]) => Number.isFinite(t) &&
            Number.isFinite(k)).sort((x, y) => x[0] - y[0]);
        }
        if (!evts.length)
          evts = (heatDef.events || []).map(([t, k]) => [t, k]);
        let d = 0, soft = 0, iae = 0;
        for (let t = 0; t < clean.joinedElapsed; t += 0.1) {
          let k = 1;
          for (const [et, ek] of evts) if (t >= et) k = ek;
          d += (0.98 * (1 - k) - 0.02 * d) * 0.1;  // 25% drift
          iae += Math.abs(d) * 0.1;
          soft += Math.max(0, Math.abs(d) - 2) * 0.1;
        }
        charge = { iae, softIae: soft };
        if (typeof showActionNotice === "function")
          showActionNotice("Unit 110 core unavailable in this " +
            "console — late-entry floor applied from the " +
            "conservative fallback. Hard-refresh the console.");
      }
      if (!charge && heatDef && Number.isFinite(heatDef.h0) &&
          Number.isFinite(heatDef.target)) {
        // Conservative floor without the core (A46): certain
        // segments only — first step has landed by 15 s, then the
        // peak segment, then the closing segment. Schedule values
        // parse from the disclosure string as a fallback.
        const vals = [...String(heatDef.schedule || "")
          .matchAll(/(\d+(?:\.\d+)?)%/g)].map((m) => +m[1]);
        const segs = [];
        if (vals.length >= 4) segs.push([15, heatPeakStepT(heatDef), vals[1]]);
        if (Number.isFinite(heatPeakTarget(heatDef)))
          segs.push([heatPeakStepT(heatDef), heatFinalStepT(heatDef),
            heatPeakTarget(heatDef)]);
        segs.push([heatFinalStepT(heatDef), Infinity, heatDef.target]);
        charge = { iae: 0, softIae: 0 };
        for (const [a, b, sp] of segs) {
          const seg = Math.max(0,
            Math.min(clean.joinedElapsed, b) - a);
          const err = Math.abs(sp - heatDef.h0);
          charge.iae += err * seg;
          charge.softIae += Math.max(0, err - 2) * seg;
        }
      }
      if (charge) {
        if (Number.isFinite(charge.softTop) &&
            clean.softIaeTop !== undefined)
          clean.softIaeTop = Math.max(clean.softIaeTop, charge.softTop);
        if (Number.isFinite(charge.softBot) &&
            clean.softIaeBot !== undefined)
          clean.softIaeBot = Math.max(clean.softIaeBot, charge.softBot);
        if (Number.isFinite(charge.softL) &&
            clean.softIaeL !== undefined)
          clean.softIaeL = Math.max(clean.softIaeL, charge.softL);
        if (Number.isFinite(charge.softT) &&
            clean.softIaeT !== undefined)
          clean.softIaeT = Math.max(clean.softIaeT, charge.softT);
        if (Number.isFinite(charge.softIae)) {
          clean.softIae = Math.max(clean.softIae, charge.softIae);
        }
        if (Number.isFinite(charge.iae)) {
          clean.iae = Math.max(clean.iae ?? 0, charge.iae);
          if (clean.rawIaeSum !== undefined)
            clean.rawIaeSum = Math.max(clean.rawIaeSum, charge.iae);
        }
      }
    }
    if (id === "blending" && clean.softIaeL !== undefined &&
        clean.softIaeT !== undefined) {
      // Recompute subscores/total/Both Loops from primitives;
      // claimed score fields never trusted (trust boundary).
      const rec2 = blendCore?.recomputeScore
        ? blendCore.recomputeScore(clean)
        : { scoreL: Math.max(0, 500 - 0.5 * clean.softIaeL),
            scoreT: Math.max(0, 500 - 0.6 * clean.softIaeT),
            score: 0, bothLoops: 0 };
      if (!blendCore?.recomputeScore)
        rec2.score = Math.max(0, rec2.scoreL + rec2.scoreT -
          0.05 * (clean.travel ?? clean.valveTravel ?? 0));
      clean.scoreL = rec2.scoreL; clean.scoreT = rec2.scoreT;
      clean.score = rec2.score;
      clean.bothLoops = Math.min(rec2.scoreL, rec2.scoreT);
      clean.softIae = clean.softIaeL + clean.softIaeT;
      if (clean.rawIaeL !== undefined && clean.rawIaeT !== undefined)
        clean.iae = clean.rawIaeL + clean.rawIaeT;
      else if (clean.iae === undefined || clean.iae < clean.softIae)
        clean.iae = clean.softIae;
      clean.travel = clean.travel ?? clean.valveTravel ?? 0;
      clean.valveTravel = clean.travel;
    } else if (id === "distillation" && heat !== 2.5 &&
        clean.softIaeTop !== undefined &&
        clean.softIaeBot !== undefined) {
      // Recompute subscores/total/Both Ends from primitives
      // (spec S4: 500 - 3.2*softIAE per end, no travel charge);
      // claimed total/sub fields never trusted.
      let rec3 = null;
      try { rec3 = distCore?.recomputeScore?.(clean) ?? null; }
      catch { rec3 = null; }
      clean.subTop = rec3?.subTop ??
        Math.max(0, 500 - 3.2 * clean.softIaeTop);
      clean.subBot = rec3?.subBot ??
        Math.max(0, 500 - 3.2 * clean.softIaeBot);
      clean.total = clean.subTop + clean.subBot;
      clean.score = clean.total;
      clean.bothEnds = Math.min(clean.subTop, clean.subBot);
      clean.bothLoops = clean.bothEnds;
      clean.softIae = clean.softIaeTop + clean.softIaeBot;
      if (clean.rawIaeSum !== undefined) clean.iae = clean.rawIaeSum;
      else if (clean.iae === undefined || clean.iae < clean.softIae) {
        clean.iae = clean.softIae; clean.rawIaeSum = clean.iae;
      }
      clean.travelPct = clean.travelPct ?? clean.valveTravel ?? 0;
      clean.valveTravel = clean.travelPct;
      clean.travel = clean.travelPct;
      const me2 = matrixError300(clean);
      if (me2 !== null) clean.matrixError = me2;
    } else if (clean.softIae !== undefined &&
        !(id === "distillation" && heat === 2.5)) {
      const actScore = (typeof registry !== "undefined" ? registry : [])
        .find((x) => x.id === id);
      clean.score = Math.min(1000, Math.max(0, 1000 -
        (actScore?.scoreCharge ?? 1.7) * clean.softIae -
        (actScore?.travelCharge ?? 0) * (clean.valveTravel ?? 0)));
      if (clean.iae === undefined || clean.iae < clean.softIae) {
        clean.iae = clean.softIae;
      }
    }
    // recoveryPeak can never exceed the peak level actually
    // reached: clamp a forged/inconsistent recovery to peakLevel
    // (and supply peakLevel from a lone recoveryPeak, which is
    // itself a peak, so the recorded pair is always coherent).
    if (clean.recoveryPeak !== undefined && clean.recoveryPeak >= 0) {
      if (clean.peakLevel === undefined) {
        clean.peakLevel = clean.recoveryPeak;
      } else if (clean.recoveryPeak > clean.peakLevel) {
        clean.recoveryPeak = clean.peakLevel;
      }
    }
    // finalError is DEFINED as level − final SP: recompute it from
    // the recorded level and the registry target (falling back to
    // the reported sp) whenever they disagree beyond rounding, so
    // a forged in-band finalError cannot pass the settle gate
    // while the level sits outside the band.
    {
      const target = (typeof registry !== "undefined" ? registry : [])
        .find((x) => x.id === id)?.heats
        .find((h) => h.n === heat)?.target;
      const spRef = Number.isFinite(target) ? target : clean.sp;
      if (clean.level !== undefined && Number.isFinite(spRef)) {
        const derived = Math.min(100, Math.max(-100,
          clean.level - spRef));
        if (clean.finalError === undefined ||
            Math.abs(clean.finalError - derived) > 0.11) {
          clean.finalError = derived;
        }
      }
    }
    // Missing required scoring fields (round 31): softIae and
    // joinedElapsed are required report fields (A4). Without
    // softIae the score cannot be recomputed (a claimed score
    // 1000 recorded rank 2000, above every honest finisher);
    // without joinedElapsed the late-entry charge cannot be
    // floored. Either absence demotes the row to INCOMPLETE
    // rank 0 — recorded, but no awards, no standings, never top
    // of the record. Latches above may already have supplied
    // the missing field; only a still-missing field demotes.
    const isStepTest = id === "distillation" && heat === 2.5;
    if ((!isStepTest && clean.softIae === undefined) ||
        (id === "blending" && (clean.softIaeL === undefined ||
          clean.softIaeT === undefined)) ||
        (id === "distillation" && !isStepTest &&
          (clean.softIaeTop === undefined ||
           clean.softIaeBot === undefined)) ||
        clean.joinedElapsed === undefined ||
        // Round 43: a FINISHED row with no level never reported
        // where it finished; demote like other missing required
        // fields (overflow supplies level=100 below, so only
        // finisher-shaped rows are affected). Unit 300 has no
        // level PV: pvTop/pvBot are its finisher evidence.
        (id !== "distillation" && clean.level === undefined &&
          !["OVERFLOW", "FAILED"].includes(clean.status)) ||
        (id === "blending" && clean.temp === undefined &&
          clean.status === "FINISHED") ||
        (id === "distillation" && !isStepTest &&
          clean.status === "FINISHED" &&
          (clean.pvTop === undefined || clean.pvBot === undefined))) {
      clean.status = "INCOMPLETE";
      if (clean.softIae === undefined && !isStepTest) clean.score = 0;
      if (clean.survived !== undefined && elapsed !== null) {
        clean.survived = Math.min(clean.survived, Math.max(0, elapsed));
      }
    }
    if (clean.status === "FAILED" && id === "distillation") {
      // Cause/PV coherence (spec S3 trips; 0.1-1.0 slack for
      // rounding/frozen load): top >82, bottom <98 / >112, load
      // >100 sustained (flooding) or <30 sustained (weeping) —
      // current loadPct or its peak/min extreme is evidence.
      const coherent =
        (clean.tripCause === "TOP_HIGH" && (clean.pvTop ?? 0) >= 81.9) ||
        (clean.tripCause === "BOTTOM_LOW" && (clean.pvBot ?? 999) <= 98.1) ||
        (clean.tripCause === "BOTTOM_HIGH" && (clean.pvBot ?? 0) >= 111.9) ||
        (clean.tripCause === "FLOODING" &&
          Math.max(clean.loadPct ?? 0, clean.peakLoadPct ?? 0) > 99) ||
        (clean.tripCause === "WEEPING" &&
          Math.min(clean.loadPct ?? 999, clean.minLoadPct ?? 999) < 31);
      if (!coherent || clean.survived === undefined) {
        clean.status = "INCOMPLETE"; clean.rank = 0;
        if (elapsed !== null && clean.survived !== undefined)
          clean.survived = Math.min(clean.survived, Math.max(0, elapsed));
      } else {
        if (duration !== null)
          clean.survived = Math.min(clean.survived, duration);
        clean.rank = clean.survived; // failures by survival (S4)
      }
      // No total for a tripped round (spec S7); score alias keeps
      // the frozen subscore sum for labelled-frozen displays.
      if (clean.subTop !== undefined && clean.subBot !== undefined)
        clean.score = clean.subTop + clean.subBot;
      delete clean.total;
      if (clean.score === undefined) clean.score = 0;
    } else if (clean.status === "FAILED" && id === "blending") {
      // Cause/PV coherence: overflow needs level 100, trip-high
      // temp >= 70, trip-low temp <= 35 (0.1 rounding slack).
      const coherent =
        (clean.cause === "overflow" && (clean.level ?? 0) >= 99.9) ||
        (clean.cause === "trip-high" && (clean.temp ?? 0) >= 69.9) ||
        (clean.cause === "trip-low" && (clean.temp ?? 99) <= 35.1);
      if (!coherent || clean.survived === undefined) {
        clean.status = "INCOMPLETE"; clean.rank = 0;
        if (elapsed !== null && clean.survived !== undefined)
          clean.survived = Math.min(clean.survived, Math.max(0, elapsed));
      } else {
        if (duration !== null)
          clean.survived = Math.min(clean.survived, duration);
        if (clean.cause === "overflow") {
          clean.level = 100; clean.peakLevel = 100;
        }
        // Failure standings by survival only (spec S4).
        clean.rank = clean.survived;
      }
      if (clean.score === undefined) clean.score = 0;
    } else if (clean.status === "OVERFLOW") {
      clean.level = 100; clean.valve = 0; clean.peakLevel = 100;
      if (clean.survived === undefined) {
        excluded.push({ name: r.name, reason: "overflow without survival time" });
        continue;
      }
      if (duration !== null) {
        clean.survived = Math.min(clean.survived, duration);
      }
      clean.rank = clean.survived + (clean.score || 0) / 100000;
    } else {
      if (id === "blending" && clean.status === "FINISHED" &&
          ((clean.temp ?? 50) >= 70 || (clean.temp ?? 50) <= 35)) {
        excluded.push({ name: r.name,
          reason: "FINISHED inside trip window (incoherent)" });
        continue;
      }
      if (id === "distillation" && !isStepTest &&
          clean.status === "FINISHED" &&
          ((clean.pvTop ?? 76) > 82 || (clean.pvBot ?? 104) < 98 ||
           (clean.pvBot ?? 104) > 112)) {
        excluded.push({ name: r.name,
          reason: "FINISHED inside trip window (incoherent)" });
        continue;
      }
      if (clean.status !== "INCOMPLETE" && (clean.level ?? 0) >= 100) {
        excluded.push({ name: r.name,
          reason: `${clean.status} at level 100 (incoherent)` });
        continue;
      }
      if (clean.status === "RUNNING" && duration !== null &&
          elapsed !== null && elapsed >= duration) {
        // Promotion to FINISHER is strict (round 6): the report
        // must be fresh (age <= 2 s) AND its activity clock must
        // have reached the end (t >= duration - 1). Anything else
        // — silent tab, frozen clock — is INCOMPLETE, not a
        // finisher (A4).
        const rep = students.get(uid);
        const ageMs = latched ? Infinity
          : nowServer - (+rep?.serverTs || 0);
        const reportT = Number.isFinite(+rep?.t) ? +rep.t : null;
        clean.status = (ageMs <= 2000 && reportT !== null &&
          reportT >= duration - 1) ? "FINISHED" : "INCOMPLETE";
      }
      if (clean.status === "FINISHED" && duration !== null &&
          elapsed !== null && elapsed >= duration && !isStepTest) {
        // A self-declared FINISHED whose clock never reached the
        // end is INCOMPLETE, not a finisher.
        const rep = students.get(uid);
        const reportT = Number.isFinite(+rep?.t) ? +rep.t : null;
        if (!latched && reportT !== null && reportT < duration - 1) {
          clean.status = "INCOMPLETE";
        }
      }
      if (clean.status === "FINISHED" && duration !== null &&
          !isStepTest) {
        clean.survived = duration;
      }
      if (isStepTest) {
        // Unscored stage: no score/total; rank orders the record
        // by matrix error (closest first) for display only —
        // standings exclude scored:false heats entirely.
        if (clean.status === "RUNNING") clean.status = "INCOMPLETE";
        const me3 = matrixError300(clean);
        if (me3 !== null) clean.matrixError = me3;
        clean.rank = me3 !== null
          ? Math.max(0, 1000 - 100 * Math.min(me3, 10)) : 0;
        delete clean.total; delete clean.score;
      } else {
        if (clean.score === undefined) {
          excluded.push({ name: r.name, reason: "no score reported" });
          continue;
        }
        // INCOMPLETE ranks below every finisher and overflowed
        // student (survival encodings are > 0) and earns nothing.
        clean.rank = clean.status === "INCOMPLETE" ? 0 : 1000 + clean.score;
      }
    }
    if (id === "distillation" && clean.survived !== undefined)
      clean.survivedS = clean.survived;
    clean.heat = heat;
    const row = { uid, name: r.name, code: r.code, ...clean };
    rows.push(row);
    studentsOut[uid] = { name: r.name, code: r.code, ...clean };
  }
  const partial = !!opts.partial;
  const finalSp = (typeof registry !== "undefined" ? registry : [])
    .find((x) => x.id === id)?.heats
    .find((h) => h.n === heat)?.target ?? null;
  const heatDefAwards = (typeof registry !== "undefined" ? registry : [])
    .find((x) => x.id === id)?.heats.find((h) => h.n === heat);
  const finalStepT = heatFinalStepT(heatDefAwards);
  const actAwards = (typeof registry !== "undefined" ? registry : [])
    .find((x) => x.id === id);
  const practice = (id === "blending" || id === "distillation") &&
    !!config.practiceRun;
  const awards = (partial || practice) ? {}
    : id === "distillation" ? computeAwards300(rows, heat)
    : id === "blending" ? computeAwards210(rows)
    : computeAwards(rows, finalSp, duration, finalStepT,
        heatPeakTarget(heatDefAwards),
        { scoreCharge: actAwards?.scoreCharge,
          travelCharge: actAwards?.travelCharge,
          settleSlack: actAwards?.settleSlack,
          finalK: heatDefAwards?.finalK });
  for (const k of Object.keys(awards)) if (!awards[k]) delete awards[k];
  const traces = {};
  for (const uid of Object.keys(studentsOut)) {
    const tr = downsampleTrace(uid);
    if (tr) traces[uid] = tr;
  }
  const record = {
    activity: id,
    heat,
    endedAt: nowServer,
    students: studentsOut,
    awards,
    ...(Object.keys(traces).length ? { traces } : {}),
  };
  if (partial) record.partial = true;
  if (practice) record.practice = true;
  if (excluded.length) {
    // Capped at the rules bound (round 15, B1): an uncapped count
    // >1000 (flooded/oversized roster) made the whole snapshot
    // write fail validation forever.
    record.excludedCount = Math.min(1000, excluded.length);
    record.excluded = excluded.slice(0, 60)
      .map((e) => `${e.name} (${e.reason})`).join("; ").slice(0, 2000);
  }
  return { record, participants: rows.length, excluded,
    incomplete: rows.filter((r) => r.status === "INCOMPLETE").length };
}

// Is there already a recorded snapshot for this roundId? Populates
// the local results map from the server copy when found. An
// existing record is SUCCESS, not a pending failure (round 9): if
// a second console recorded the heat (and may already have ended
// or re-armed), this console's pending snapshot for the same round
// is discharged — never left blocking re-arm until voided, which
// would discard a record that in fact exists.
async function snapshotAlreadyRecorded(roundId) {
  if (resultsRecords.has(roundId)) return true;
  if (TEST) return false;
  const existing = await timedGet(`rooms/${room}/results/${roundId}`,
    "Results check");
  if (!existing.exists()) return false;
  const rec = existing.val();
  if (rec && typeof rec === "object") resultsRecords.set(roundId, rec);
  return true;
}
// A pending snapshot from before a Reset (or joining reopening —
// both advance the room epoch) must never resurrect results into
// the new session. Epoch mismatch, or a legacy pending snapshot
// facing a locked room with no round, is stale: discharge it
// LOUDLY instead of writing or throwing a dead-end refusal.
async function stalePendingFreshConfig() {
  if (TEST || !pendingSnapshot) return null;
  const fresh = (await timedGet(`rooms/${room}/config`,
    "Config re-read")).val() || {};
  const pe = pendingSnapshot.roomEpoch;
  if (pe != null && Number.isFinite(+pe) && epochOf(fresh) !== +pe)
    return fresh;
  // Legacy pending (no epoch): stale unless config still names
  // THIS round live — a re-armed new session must not inherit it.
  if (pe == null && !(fresh.roundId === pendingSnapshot.roundId &&
      ["countdown", "running"].includes(freshState(fresh))))
    return fresh;
  return null;
}
function dischargeStalePending() {
  const roundId = pendingSnapshot.roundId;
  showActionNotice(
    `Pending snapshot for round ${roundId} DISCARDED — the room ` +
    "was reset (or joining reopened) after it was taken, so " +
    "writing it now would resurrect old results into the new " +
    "session. Nothing was written; re-arming is unblocked.");
  setPendingSnapshot(null);
  if (leftoverHold === roundId) leftoverHold = null;
  rearmRoundTimers();
  updateActivityStates();
  renderAwards();
}
async function writeSnapshot(roundId, record, explicitEpoch = null) {
  if (TEST) {   // local only: keep the fake room's results in memory
    if (!resultsRecords.has(roundId)) resultsRecords.set(roundId, record);
    awardsSelection = roundId;
    renderAwards();
    return;
  }
  // Never overwrite an existing record for this roundId: a retry
  // after the snapshot landed but the ended flip failed, or a
  // second console, must leave the first record standing. The
  // rules enforce the same guard per roundId.
  if (await snapshotAlreadyRecorded(roundId)) return;
  // Epoch-guarded (like destructive writes): the update carries
  // the current room epoch, so if a Reset advances the epoch
  // while this write is queued, rules reject it atomically
  // instead of resurrecting the record into the reset room.
  // Epoch captured when the snapshot was taken is authoritative:
  // minting a fresh epoch here (the old code) let a stale tab's
  // pending retry pass the rules guard and resurrect results
  // after Reset. Mismatch = refuse loudly, write nothing.
  const pe = pendingSnapshot?.roundId === roundId
    ? pendingSnapshot.roomEpoch : explicitEpoch;
  const freshCfg = (await timedGet(`rooms/${room}/config`,
    "Config re-read")).val() || {};
  if (pe == null || !Number.isFinite(+pe)) {
    // No bound epoch: only a legacy pending snapshot whose round
    // is STILL live in fresh config may proceed (epoch then is
    // that live round's). Anything else refuses — never mint.
    const legacyLive = pendingSnapshot?.roundId === roundId &&
      freshCfg.roundId === roundId &&
      ["countdown", "running"].includes(freshState(freshCfg));
    if (!legacyLive) throw localRefusal(
      `snapshot for round ${roundId} has no room epoch bound to ` +
      "it — refusing to write it. Void the pending snapshot to " +
      "discard it.");
  } else if (epochOf(freshCfg) !== +pe) {
    throw localRefusal(
      `snapshot for round ${roundId} was taken before the room ` +
      "was reset — refusing to write it into the new session. " +
      "Void the pending snapshot to discard it.");
  }
  const epoch = pe != null && Number.isFinite(+pe) ? +pe
    : epochOf(freshCfg);   // legacy-live only, guarded above
  await timedGuardedRootUpdate({
    [`rooms/${room}/results/${roundId}`]: record,
    [`rooms/${room}/config/roomEpoch`]: epoch,
  }, "Results snapshot");
}

async function finishEnd(roundId, record) {
  if (pendingSnapshot?.roundId === roundId &&
      await stalePendingFreshConfig()) {
    dischargeStalePending();
    return;
  }
  // Already recorded (by this console's earlier attempt or another
  // console) = success (round 9): discharge the pending snapshot
  // without touching config, even if config has since moved on to
  // ended/re-armed. Only when config still shows THIS round live
  // do we fall through and flip it to ended ourselves.
  const isPiRecord = record?.activity === "pi-tuning";
  if (await snapshotAlreadyRecorded(roundId) &&
      !(config.roundId === roundId &&
        (["countdown", "running"].includes(roundState()) ||
         (isPiRecord && roundState() === "submit")))) {
    // Round 47: say the landed record was kept, not silently
    // discharged — End/Retry looking like a no-op read as failure.
    showActionNotice(
      `Results for round ${roundId} had already landed — the ` +
      `recorded record was kept unchanged and the pending ` +
      `snapshot discharged.`);
    setPendingSnapshot(null);
    if (leftoverHold === roundId) leftoverHold = null;
    awardsSelection = roundId;
    rearmRoundTimers();   // pending cleared: re-arm auto-end (r12)
    updateActivityStates();
    renderAwards();
    return;
  }
  // Pending/finish roundId check: never flip a DIFFERENT live round
  // to ended while finishing an older pending snapshot.
  const live = ["countdown", "running"].includes(roundState()) ||
    (isPiRecord && roundState() === "submit");
  if ((config.roundId && config.roundId !== roundId) ||
      (!config.roundId && !live)) {
    throw localRefusal(
      `pending snapshot is for round ${roundId} but config is ` +
      `${roundState()}${config.roundId ? ` on round ${config.roundId}` : ""} — ` +
      `refusing to end the wrong round; void the pending snapshot ` +
      `to discard it`);
  }
  await writeSnapshot(roundId, record);
  // Round-identity re-check (round 20): the snapshot write can take
  // seconds, during which another console may have ended this round
  // and armed/started the next heat. The local config check above
  // is stale by now, so re-read config and flip to ended ONLY if it
  // still names THIS round live. If it moved on, the record is
  // recorded and the pending snapshot discharges below — but the
  // newer live round is left strictly alone (no ended flip, no
  // timer clear).
  let flipEnded = true;
  let freshCfg = null;
  if (!TEST) {
    const fresh = (await timedGet(`rooms/${room}/config`,
      "Config re-read")).val() || {};
    freshCfg = fresh;
    flipEnded = fresh.roundId === roundId &&
      (["countdown", "running"].includes(freshState(fresh)) ||
       (isPiRecord && freshState(fresh) === "submit"));
    if (!flipEnded && fresh.roundId && fresh.roundId !== roundId &&
        ["countdown", "running"].includes(freshState(fresh))) {
      showActionNotice(
        `results for round ${roundId} are recorded, but config ` +
        `has moved on to live round ${fresh.roundId} — it was ` +
        `NOT ended by this console.`);
    }
  }
  if (flipEnded) {
    clearTimeout(runningTimer);
    clearTimeout(autoEndTimer);
    timersKey = null;
    if (TEST) {
      await writeConfig(isPiRecord
        ? { roundState: "reveal" }
        : { roundState: "ended",
            endKind: record.partial ? "partial" : "finished" });
    } else if (isPiRecord) {
      // PI pending retry flips submit -> reveal, never ended.
      await timedGuardedRootUpdate({
        [`rooms/${room}/config/roundState`]: "reveal",
        [`rooms/${room}/config/roomEpoch`]: epochOf(freshCfg),
      }, "Reveal PI results");
    } else {
      // Epoch-guarded flip: a queued flip from before a Reset is
      // rejected whole instead of ending the new session's round.
      await timedGuardedRootUpdate({
        [`rooms/${room}/config/roundState`]: "ended",
        [`rooms/${room}/config/endKind`]:
          record.partial ? "partial" : "finished",
        [`rooms/${room}/config/roomEpoch`]: epochOf(freshCfg),
      }, "End round");
    }
  }
  // Cleared only now: until the ended write succeeds, the pending
  // snapshot (persisted) blocks re-arming across reloads.
  setPendingSnapshot(null);
  if (leftoverHold === roundId) leftoverHold = null;
  hideLeftoverBanner();
  // F12: a valid (auto-)end supersedes any stale action error
  // (e.g. an End click that raced the auto-end). The moved-on
  // notice above is kept: it is only set when flipEnded is false.
  if (flipEnded) clearActionError();
  awardsSelection = roundId;   // awards advance to the just-ended heat
  updateActivityStates();
  renderAwards();
}

function hideLeftoverBanner() {
  const banner = document.getElementById("leftoverBanner");
  if (banner) banner.hidden = true;
  leftoverBannerRoundId = null;
  leftoverBannerPendingId = null;
  leftoverBannerSig = null;
}

// Round 29: the leftover banner is revalidated on every config
// delivery. It was built for ONE round (and at most one pending
// snapshot); if another console ended that round and moved on —
// or the round simply stopped being live — the banner hides and
// its buttons can never act on whatever round is current now.
// A round that begins after this console loaded is not a leftover
// and gets no banner here.
function syncLeftoverBanner() {
  const banner = document.getElementById("leftoverBanner");
  if (!banner || banner.hidden) return;
  const st = roundState();
  const pendingId = pendingSnapshot ? pendingSnapshot.roundId : null;
  if (leftoverBannerRoundId !== (config.roundId || null) ||
      leftoverBannerSig !==
        `${config.roundId || ""}|${config.activeActivity || ""}|${config.heat ?? ""}` ||
      leftoverBannerPendingId !== pendingId ||
      !["countdown", "running"].includes(st)) {
    if (leftoverHold && leftoverHold !== config.roundId)
      leftoverHold = null;
    hideLeftoverBanner();
  }
}

async function endHeat(id, opts = {}) {
  // Serialized with every other console action (round 11): a manual
  // End racing a Void/Reset, or auto-end firing while the teacher
  // is mid-Abort, must not interleave writes. Auto-end waits
  // quietly and retries; a manual End says why it refused.
  if (!beginConsoleAction("End round", { quiet: !!opts.auto })) {
    if (opts.auto) {
      clearTimeout(autoEndTimer);
      autoEndTimer = setTimeout(() => {
        if (isLiveRound(id) && !pendingSnapshot) endHeat(id, { auto: true });
      }, 2000);
    }
    return;
  }
  try { return await endHeatInner(id, opts); }
  catch (err) {
    showActionError(err?.notSent ? err : localRefusal(
      `End round failed (${err?.code || err?.message || err}). ` +
      `Check the round state before retrying — part of it may ` +
      `have landed.`));
    return undefined;
  }
  finally { endConsoleAction("End round"); }
}
async function endHeatInner(id, opts = {}) {
  if (PROJECTOR || !isLiveRound(id) || pendingSnapshot || endInFlight) return;
  stopDrainSound();   // game over: cut drips now, not next tick
  // Round 25: a cancelled staged auto-end is final for the round
  // (banner + manual End instead of repeating prompts).
  const snap = captureConfigSnapshot();
  if (opts.auto && autoEndDeclinedRound === config.roundId) return;
  const duration = heatWallDuration(id, config.heat); // MT-003 wall s
  const elapsed = Number.isFinite(+config.startAt)
    ? (Date.now() + serverOffset - +config.startAt) / 1000 : null;
  // End during countdown BEFORE the heat clock starts is a CANCEL:
  // back to armed, no snapshot. But a countdown state that has run
  // past the heat duration (running flip never landed) is a real
  // end with a snapshot, not a cancel.
  // Unknown startAt is NOT a cancel (round 14): with no heat
  // clock there is no evidence the heat never started, so End
  // falls through to a partial snapshot below.
  if (roundState() === "countdown" && elapsed !== null && elapsed < 0) {
      const elapsedNow = Number.isFinite(+config.startAt)
        ? (Date.now() + serverOffset - +config.startAt) / 1000 : null;
      if (elapsedNow !== null && elapsedNow >= 0) {
        showActionError(localRefusal(
          "the round clock has already started — countdown NOT " +
          "cancelled; use End round or Abort"));
        updateActivityStates();
        return;
      }
      endInFlight = true;
      clearActionError();
      try {
        if (!await configStillMatches("Cancel countdown", (fresh) =>
            fresh.activeActivity === id &&
            freshState(fresh) === "countdown" &&
            (!config.roundId || fresh.roundId === config.roundId))) {
          endInFlight = false;
          updateActivityStates();
          return;
        }
        clearTimeout(runningTimer);
        clearTimeout(autoEndTimer);
        timersKey = null;
        await writeConfig({ roundState: "armed", roundId: null,
          startAt: null, stepDelay: null, disturbances: null,
          finalBoss: false, endKind: null });
        showUndoBar(
          "Countdown cancelled. The round had not started; no " +
          "results are recorded and the activity stays armed. " +
          "Undo restarts a fresh 5-second countdown.",
          async () => {
            await writeConfig({ ...snap, roundState: "countdown",
              startAt: Date.now() + serverOffset + 5000 });
            updateActivityStates(); render();
            showActionNotice("Countdown restarted (Undo).");
          });
      } catch (err) { showActionError(err); }
      endInFlight = false;
      updateActivityStates();
      return;
    }
  // ANY End before the full duration elapsed is early/partial —
  // including the final second (round 6): a heat cut short is not
  // a finished heat, however close it was. Unknown duration or
  // unknown startAt is partial too (round 14): a heat whose full
  // length cannot be verified never records full awards/standings.
  // Sole carve-out (round 25): an all-terminal snapshot (below).
  let early = duration === null || elapsed === null ||
    elapsed < duration;
  // Unit 300 step test (heat 2.5, scored:false): 360 s is the
  // activity timeout, teacher-paced ending when matrices are in
  // is normal completion — a full (unscored) record with the
  // Closest Matrix award, never a partial. Standings exclude it.
  const isStepTestEnd = id === "distillation" && +config.heat === 2.5;
  if (isStepTestEnd && elapsed !== null && elapsed >= 0) early = false;
  let { record, participants, excluded, incomplete } =
    buildSnapshot(id, { partial: early });
  // All-terminal carve-out (round 25): everyone finished or
  // overflowed and nobody is excluded, so the heat is over even
  // though the clock has not run out — a FULL record, not a
  // partial. Only when duration/startAt are known (round 14's
  // unknown-clock partial rule stands).
  const allTerminalFull = early && duration !== null &&
    elapsed !== null && snapshotAllTerminal(
      { record, participants, excluded });
  if (allTerminalFull) {
    early = false;
    ({ record, participants, excluded, incomplete } =
      buildSnapshot(id, { partial: false }));
  }
  let endHeatNotes = [];
  if (!opts.stagedApproved) {
    const notes = [];
    if (isStepTestEnd) {
      notes.push("Step test is unscored: ending records the " +
        "measured matrices and the Closest Matrix award; it earns " +
        "no standings points. Students without a measured matrix " +
        "run Round 3 on the labelled fallback.");
    } else if (allTerminalFull) {
      notes.push("Every student has finished or overflowed, so " +
        "ending now records a FULL result with awards and " +
        "standings even though the round clock has not run out.");
    } else if (early && duration !== null && elapsed !== null) {
      notes.push(`This round still has ${fmtClock(duration - elapsed)} ` +
        "to run. Ending now records a PARTIAL result: no awards are " +
        "given and it does not count in the standings.");
    } else if (early) {
      notes.push("The round duration or start time is unknown to " +
        "this console, so ending now records a PARTIAL result: " +
        "no awards are given and it does not count in the standings.");
    }
    if (participants === 0) {
      notes.push("No students qualify for the snapshot — the record " +
        "will be empty.");
    } else if (roster.size >= 4 && participants * 2 < roster.size) {
      notes.push(`Only ${participants} of ${roster.size} roster ` +
        "students qualify for the snapshot (depleted record).");
    }
    // INCOMPLETE majority (round 9): most of the record earning no
    // awards/standings is a depleted record even when the
    // participant count looks healthy (Wi-Fi drop at the buzzer).
    const incompleteMajority = participants > 0 &&
      incomplete * 2 > participants;
    if (incompleteMajority) {
      notes.push(`${incomplete} of ${participants} recorded ` +
        "students are INCOMPLETE (majority) — they earn no awards " +
        "or standings points. Waiting may let final reports land.");
    }
    // Counts first (round 7): how many rows will be INCOMPLETE
    // (in the record, no awards/standings) and how many are
    // excluded entirely.
    notes.push(`Snapshot: ${participants} student(s), ` +
      `${incomplete} INCOMPLETE, ${excluded.length} excluded.`);
    if (excluded.length) {
      notes.push(`Excluded (${excluded.length}): ` +
        excluded.map((e) => `${e.name} (${e.reason})`).join(", "));
    }
    const verb = opts.auto ? "Auto-end" : "End";
    // MT-003: a manual End executes immediately and offers Undo
    // (below, after the snapshot lands). A depleted/partial/
    // empty/INCOMPLETE-majority AUTO-end is staged instead: it
    // waits in the bar with Cancel, because nobody clicked it.
    // Cancelling is final for the round (round 25 banner +
    // manual End); letting it run snapshots exactly as before.
    const needsStaging = opts.auto && (early || participants === 0 ||
      incompleteMajority ||
      (roster.size >= 4 && participants * 2 < roster.size));
    if (needsStaging) {
      const decline = () => {
        autoEndDeclinedRound = snap.roundId;
        autoEndDeclinedActivity = id;
        persistAutoEndDeclined();
        clearTimeout(autoEndTimer);
        showAutoEndDeclinedBanner(id, notes[0] || "");
      };
      showStagedBar(
        `Auto-end ${activityLabel(id)} Round ${config.heat} now? ` +
        `Results${early ? " (partial)" : " and awards"} will be ` +
        `snapshotted for ${participants} student(s) and students ` +
        `return to the hub.` +
        (notes.length ? `\n\n${notes.join("\n\n")}` : ""),
        20000,
        () => { endHeat(id, { auto: true, stagedApproved: true }); },
        { actionLabel: "End now", onCancel: decline,
          onReplace: decline });
      return;
    }
    endHeatNotes = notes;
  }
  endInFlight = true;   // double-End guard (button + auto-end race)
  updateActivityStates();
  clearActionError();
  try {
  // Short settle so final reports already in flight land before
  // the rebuild (round 19). endInFlight is already set, so the
  // wait cannot double-End.
  await waitForQueuedReports();
  // Recompute elapsed/early now (round 9): a heat that ran full
  // duration during the settle must not record PARTIAL (and vice
  // versa if startAt moved). Reports landing during the settle
  // (final FINISHED states, late overflow) belong in the record.
  const elapsedAfter = Number.isFinite(+config.startAt)
    ? (Date.now() + serverOffset - +config.startAt) / 1000 : null;
  let earlyAfter = duration === null || elapsedAfter === null ||
    elapsedAfter < duration;
  let snapAfter = buildSnapshot(id, { partial: earlyAfter });
  if (earlyAfter && duration !== null && elapsedAfter !== null &&
      snapshotAllTerminal(snapAfter)) {
    earlyAfter = false;   // round 25 all-terminal carve-out
    snapAfter = buildSnapshot(id, { partial: false });
  }
  record = snapAfter.record;
  // Re-read guard (round 6): if another window ended/aborted/
  // replaced this round meanwhile, abort instead of snapshotting
  // over its state.
  const endRoundId = config.roundId;
  const endFresh = await configStillMatches("End", (fresh) =>
      fresh.activeActivity === id &&
      ["countdown", "running"].includes(freshState(fresh)) &&
      (fresh.startAt ?? null) === (config.startAt ?? null) &&
      (!endRoundId || fresh.roundId === endRoundId));
  if (!endFresh) return;   // finally resets endInFlight
  const roundId = typeof config.roundId === "string" && config.roundId
    ? config.roundId : `r${Date.now().toString(36)}-ended`;
  // Persist BEFORE attempting: a reload from here on still blocks
  // re-arming and offers retry/void (cleared in finishEnd only
  // after the ended write succeeds).
  // Epoch bound to the SAME fresh read that validated the round:
  // a separate re-read could stamp the post-Reset epoch and
  // resurrect this record into the reset room (audit 2026-12-28).
  const pendingEpoch = TEST ? 0 : epochOf(endFresh);
  setPendingSnapshot({ roundId, record, roomEpoch: pendingEpoch });
  updateActivityStates();
  await finishEnd(roundId, record);
  if (!pendingSnapshot) {
    showUndoBar(
      `Ended ${activityLabel(id)} Round ${snap.heat}: results` +
      `${record.partial ? " (partial)" : " and awards"} ` +
      `snapshotted; students return to the hub.` +
      (endHeatNotes.length
        ? `\n\n${endHeatNotes.join("\n\n")}` : "") +
      ` Undo deletes the snapshot record and returns the ` +
      `activity to ARMED so it can be started again; it cannot ` +
      `resume the live round.`,
      async () => {
        await deleteResultsRecord(roundId);
        await writeConfig(armedUndoPatch(snap));
        if (awardsSelection === roundId) awardsSelection = null;
        updateActivityStates(); renderAwards(); render();
        showActionNotice(
          "End undone: snapshot record deleted, activity armed.");
      });
  }
  } catch (err) {
    // Round 10: the config re-read (timedGet) sits between setting
    // endInFlight and persisting the pending snapshot; its timeout
    // used to escape uncaught, leaving endInFlight stuck true —
    // End/Abort/retry dead and auto-end never re-firing. Now every
    // failure here surfaces, the guard resets in finally, and an
    // auto-end that failed BEFORE a pending snapshot existed
    // re-arms itself (a pending snapshot instead stays for the
    // teacher's retry/void, which rebuilds deliberately).
    showActionError(err);
    if (opts.auto && !pendingSnapshot && isLiveRound(id)) {
      clearTimeout(autoEndTimer);
      autoEndTimer = setTimeout(() => {
        if (isLiveRound(id) && !pendingSnapshot) {
          endHeat(id, { auto: true });
        }
      }, 10000);
    }
  } finally {
    endInFlight = false;
    updateActivityStates();
  }
}

// Round 48: a shrink-declined retry that records FULL must
// re-judge RUNNING rows kept from the pending record: the heat
// clock has run out, so a row still RUNNING is stale unless a
// fresh snapshot promotes it to FINISHED (fresh report, clock at
// duration). Stale rows demote to INCOMPLETE rank 0 (A4) instead
// of entering a full record as RUNNING with finisher rank.
function rejudgeKeptRunning(kept, freshStudents, duration) {
  const out = { ...kept, students: { ...(kept.students || {}) } };
  for (const [uid, r] of Object.entries(out.students)) {
    if (!r || r.status !== "RUNNING") continue;
    const fresh = freshStudents?.[uid];
    if (fresh && fresh.status === "FINISHED") {
      out.students[uid] = { ...fresh };
    } else {
      const row = { ...r, status: "INCOMPLETE", rank: 0 };
      if (row.survived !== undefined && duration !== null &&
          duration !== undefined) {
        row.survived = Math.min(row.survived, Math.max(0, duration));
      }
      out.students[uid] = row;
    }
  }
  return out;
}
const retrySnapshot = () => withConsoleAction("Retry snapshot", retrySnapshotInner);
async function retrySnapshotInner() {
  if (PROJECTOR || !pendingSnapshot || endInFlight) return;
  let retryShrinkUndo = null;
  endInFlight = true;
  clearActionError();
  try {
    if (await stalePendingFreshConfig()) {
      dischargeStalePending();
      endInFlight = false;
      updateActivityStates();
      return;
    }
    // Already recorded by another console = success (round 9):
    // discharge pending without rebuilding or asking shrink
    // asks about a record that already stands.
    if (await snapshotAlreadyRecorded(pendingSnapshot.roundId) &&
        !(config.roundId === pendingSnapshot.roundId &&
          (["countdown", "running"].includes(roundState()) ||
           (pendingSnapshot.record?.activity === "pi-tuning" &&
            roundState() === "submit")))) {
      const doneId = pendingSnapshot.roundId;
      showActionNotice(
        `Results for round ${doneId} had already landed — the ` +
        `recorded record was kept unchanged and the pending ` +
        `snapshot discharged.`);
      setPendingSnapshot(null);
      if (leftoverHold === doneId) leftoverHold = null;
      awardsSelection = doneId;
      rearmRoundTimers();   // pending cleared: re-arm auto-end (r12)
      endInFlight = false;
      updateActivityStates();
      renderAwards();
      return;
    }
    // Rebuild on retry when the pending round is still the live
    // round: final reports that landed after the failed attempt
    // belong in the record. A pending round that is no longer
    // config's round keeps its stored record (finishEnd guards
    // against ending a different live round).
    if (config.roundId === pendingSnapshot.roundId &&
        config.activeActivity && isLiveRound(config.activeActivity) &&
        pendingSnapshot.record?.activity !== "pi-tuning") {
      const duration = heatWallDuration(config.activeActivity, config.heat); // wall s
      const elapsedNow = () => Number.isFinite(+config.startAt)
        ? (Date.now() + serverOffset - +config.startAt) / 1000 : null;
      // Partial is recomputed from elapsed NOW (round 12), never
      // sticky from the failed attempt: an early End whose
      // snapshot write failed, retried after the heat clock ran
      // full duration, records a FULL result with awards and
      // standings — the heat did run to completion on student
      // screens while the console was retrying. (Previously
      // `early || pending.record.partial` kept it partial
      // forever.) While elapsed is still < duration it stays
      // partial, exactly as a fresh early End would.
      const isEarly = () => {
        const e = elapsedNow();
        // Unknown duration/startAt stays partial (round 14), same
        // as a fresh End: full awards need a verified full heat.
        return duration === null || e === null || e < duration;
      };
      let early = isEarly();
      let snapRetry = buildSnapshot(config.activeActivity,
        { partial: early });
      if (early && duration !== null && elapsedNow() !== null &&
          snapshotAllTerminal(snapRetry)) {
        early = false;   // round 25 all-terminal carve-out
        snapRetry = buildSnapshot(config.activeActivity,
          { partial: false });
      }
      const { record } = snapRetry;
      // Shrink guard (round 6): a rebuild with FEWER students than
      // the pending record (reports aged out, roster changed) must
      // never silently replace it — recording a depleted heat
      // loses students the first attempt had. MT-003: the
      // original pending record is kept and retried immediately;
      // Undo afterwards swaps in the rebuilt record instead.
      // Status-shrink guard (round 19): count alone missed a
      // finisher demoting to INCOMPLETE on retry (promoted fresh
      // RUNNING is not latch-protected; tab closed, report aged
      // out) while another row kept the count unchanged — awards
      // and standings vanished silently. Any FINISHED/OVERFLOW
      // row in the pending record that rebuilds as a lesser
      // status (or disappears) needs the same guard.
      const beforeStudents = pendingSnapshot.record.students || {};
      const afterStudents = record.students || {};
      const before = Object.keys(beforeStudents).length;
      const after = Object.keys(afterStudents).length;
      const statusRank = (s) => s === "FINISHED" ? 2
        : s === "OVERFLOW" ? 1 : 0;
      const demoted = Object.entries(beforeStudents)
        .filter(([uid, r]) => statusRank(r.status) > 0 &&
          statusRank(afterStudents[uid]?.status) < statusRank(r.status))
        .map(([uid, r]) => `${r.name || uid} (${r.status} → ` +
          `${afterStudents[uid]?.status || "excluded"})`);
      const shrinkNotes = [];
      if (after < before) {
        shrinkNotes.push(`only ${after} student(s), down from ` +
          `${before} in the pending record (reports may have ` +
          `aged out)`);
      }
      if (demoted.length) {
        shrinkNotes.push(`these students demoted from the pending ` +
          `record: ${demoted.join(", ")} (their final reports ` +
          `may have aged out; demoted students lose awards and ` +
          `standings points)`);
      }
      const shrinkDeclined = shrinkNotes.length > 0;
      if (shrinkDeclined) {
        retryShrinkUndo = {
          roundId: pendingSnapshot.roundId, rebuilt: record,
          notes: shrinkNotes, before };
      }
      // Recompute elapsed/early now (rounds 9/12): a record built
      // as partial before the heat clock ran out is no longer
      // partial. early2 honours the all-terminal carve-out too
      // (round 25), judged on a fresh snapshot.
      const early2 = (() => {
        if (!isEarly()) return false;
        if (duration === null || elapsedNow() === null) return true;
        return !snapshotAllTerminal(
          buildSnapshot(config.activeActivity, { partial: true }));
      })();
      if (shrinkDeclined) {
        // Keep the original students, but its partial flag (and
        // awards) still follow elapsed now: a declined shrink
        // must not resurrect the sticky-partial bug. Recording
        // FULL also re-judges kept RUNNING rows (round 48) even
        // when the partial flag did not flip.
        if (!!pendingSnapshot.record.partial !== early2 || !early2) {
          let kept = { ...pendingSnapshot.record };
          if (early2) {
            kept.partial = true;
            kept.awards = {};
          } else {
            delete kept.partial;
            kept = rejudgeKeptRunning(kept,
              buildSnapshot(config.activeActivity,
                { partial: false }).record.students, duration);
            const rows = Object.entries(kept.students || {})
              .map(([uid, r]) => ({ uid, ...r }));
            const finalSp = registry
              .find((x) => x.id === config.activeActivity)?.heats
              .find((h) => h.n === +config.heat)?.target ?? null;
            const heatDefRetry = registry
              .find((x) => x.id === config.activeActivity)?.heats
              .find((h) => h.n === +config.heat);
            const actRetry = registry
              .find((x) => x.id === config.activeActivity);
            kept.awards = computeAwards(rows, finalSp, duration,
              heatFinalStepT(heatDefRetry),
              heatPeakTarget(heatDefRetry),
              { scoreCharge: actRetry?.scoreCharge,
                travelCharge: actRetry?.travelCharge,
                settleSlack: actRetry?.settleSlack,
                finalK: heatDefRetry?.finalK });
            for (const k of Object.keys(kept.awards)) {
              if (!kept.awards[k]) delete kept.awards[k];
            }
          }
          setPendingSnapshot({ roundId: pendingSnapshot.roundId,
            record: kept, roomEpoch: pendingSnapshot.roomEpoch });
        }
      } else {
        const rebuilt = (early2 === early) ? record
          : buildSnapshot(config.activeActivity,
              { partial: early2 }).record;
        setPendingSnapshot({ roundId: pendingSnapshot.roundId,
          record: rebuilt, roomEpoch: pendingSnapshot.roomEpoch });
      }
      updateActivityStates();
    }
    await finishEnd(pendingSnapshot.roundId, pendingSnapshot.record);
    if (retryShrinkUndo && !pendingSnapshot) {
      const swap = retryShrinkUndo;
      showUndoBar(
        `Snapshot recorded from the original ${swap.before}-` +
        `student pending record, because rebuilding now would ` +
        `record ${swap.notes.join("; ")}. Undo replaces it ` +
        `with the rebuilt record instead.`,
        async () => {
          await deleteResultsRecord(swap.roundId);
          await writeResultsRecord(swap.roundId, swap.rebuilt);
          awardsSelection = swap.roundId;
          renderAwards(); updateActivityStates();
          showActionNotice("Rebuilt snapshot record swapped in (Undo).");
        });
    }
  } catch (err) {
    showActionError(err);
  }
  endInFlight = false;
  updateActivityStates();
}

// Delete a landed results record (round 10). Voiding must remove
// the record itself, not just the pending copy: a snapshot that
// landed before its ended-flip failed (or was recorded by another
// console) otherwise survives the void and keeps counting in
// standings/awards. Rules allow teacher delete of a results record
// (newData absent) while forbidding overwrite.
async function writeResultsRecord(roundId, rec) {
  const { roundId: _drop, ...payload } = rec || {};
  if (TEST) {
    resultsRecords.set(roundId, { ...payload });
    return;
  }
  await timedUpdate(`rooms/${room}/results`,
    { [roundId]: payload }, "Restore round");
  resultsRecords.set(roundId, { ...payload });
}
async function deleteResultsRecord(roundId) {
  if (TEST) {
    resultsRecords.delete(roundId);
    return;
  }
  await timedUpdate(`rooms/${room}/results`, { [roundId]: null },
    "Void round");
  resultsRecords.delete(roundId);   // listener verifies
}

// Abort/void a pending snapshot: discard the results, end the heat,
// unblock the console. The escape hatch for a snapshot that can
// never succeed (rules change, poisoned record) — never a deadlock.
const abortSnapshot = () => withConsoleAction("Void pending snapshot", abortSnapshotInner);
async function abortSnapshotInner() {
  if (PROJECTOR || !pendingSnapshot || endInFlight) return;
  const pendingId = pendingSnapshot.roundId;
  const captured = captureConfigIdentity();
  const mismatch = !(config.roundId === pendingId ||
    (!config.roundId &&
     ["countdown", "running"].includes(roundState())));
  // Round 21: name the round and what it holds — activity/heat,
  // student count, winner, whether a record already landed — in
  // the Undo bar, so Void beside Retry is never blind.
  const pendingRec = pendingSnapshot.record || {};
  const pendingCount = Object.keys(pendingRec.students || {}).length;
  const pendingWinner = pendingRec.awards?.winner?.name;
  const pendingWhat =
    `${activityLabel(pendingRec.activity)} Round ${pendingRec.heat}, ` +
    `round ${pendingId}, ${pendingCount} student(s)` +
    `${pendingWinner ? `, winner ${pendingWinner}` : ""}` +
    `${pendingRec.partial ? ", PARTIAL" : ""}` +
    (resultsRecords.has(pendingId)
      ? "; a results record for this round HAS already landed " +
        "and was deleted"
      : "; no results record for this round had landed");
  const savedPending = pendingSnapshot;
  const savedRecord = resultsRecords.get(pendingId) || null;
  const snap = captureConfigSnapshot();
  endInFlight = true;
  clearActionError();
  try {
    // Round 18: re-read config first. If another console moved
    // the round on (e.g. snapshot landed, next heat started),
    // refuse entirely — neither overwrite the live config nor
    // delete the recorded results on a stale decision.
    if (!await freshConfigAfterDialog("Void pending snapshot", captured)) {
      endInFlight = false;
      updateActivityStates();
      return;
    }
    if (!mismatch) {
      clearTimeout(runningTimer);
      clearTimeout(autoEndTimer);
      timersKey = null;
      if (leftoverHold === pendingId) leftoverHold = null;
      // Clear roundId/startAt/stepDelay with endKind voided (round
      // 8, like Abort): leaving roundId set made the hub wait
      // forever for a results record that will never exist
      // ("results pending") and the tank banner claim awards.
      // Write BEFORE clearing the pending record: if the write
      // fails, the pending snapshot (and its retry/void block)
      // must survive.
      await writeConfig({ roundState: "ended", roundId: null,
        startAt: null, stepDelay: null, disturbances: null,
        finalBoss: false,
        competitorKc: null, competitorTauI: null, competitorName: null,
        endKind: "voided" });
    }
    // Delete any landed record for this round (round 10), in the
    // mismatch case too: the pending round is being discarded, so
    // its record must not keep counting. After the config write
    // and before clearing pending: if the delete fails, the
    // pending snapshot survives and void can be retried (config
    // then reads mismatch, and this delete runs again).
    await deleteResultsRecord(pendingId);
    if (awardsSelection === pendingId) awardsSelection = null;
    setPendingSnapshot(null);
    // Pending cleared (round 12): if a DIFFERENT round is live
    // (mismatch void), its auto-end was blocked by this pending
    // snapshot and must re-arm now.
    rearmRoundTimers();
    showUndoBar(
      mismatch
        ? `Discarded the pending snapshot (${pendingWhat}). It ` +
          `did not match the current round state, so config was ` +
          `untouched.`
        : `Voided this round (${pendingWhat}). Its results are ` +
          `discarded, the round ended, and re-arming unblocks.`,
      async () => {
        if (savedRecord)
          await writeResultsRecord(pendingId, savedRecord);
        if (!mismatch) await restoreConfigSnapshot(snap);
        setPendingSnapshot(savedPending);
        rearmRoundTimers();
        updateActivityStates(); renderAwards();
        showActionNotice("Void undone: pending snapshot restored.");
      });
  } catch (err) { showActionError(err); }
  endInFlight = false;
  updateActivityStates();
}

// Void/delete one recorded heat from the Awards view.
const voidRecord = (roundId) => withConsoleAction("Void recorded round", () => voidRecordInner(roundId));
async function voidRecordInner(roundId) {
  if (PROJECTOR) return;   // read-only wall
  const rec = resultsRecords.get(roundId);
  if (!rec) return;
  const captured = captureConfigIdentity();
  const when = rec.endedAt
    ? new Date(rec.endedAt).toLocaleString([], { dateStyle: "medium",
        timeStyle: "short" }) : "unknown time";
  const nStudents = Object.keys(rec.students || {}).length;
  const winnerName = rec.awards?.winner?.name;
  const isLatest = latestRecords().some((r) => r.roundId === roundId);
  const superseded = sortedResults().filter((r) =>
    r.activity === rec.activity && +r.heat === +rec.heat &&
    r.roundId !== roundId && !r.partial);
  const warn = rec.partial
    ? "It is a partial record and already excluded from standings."
    : isLatest && superseded.length
      ? `WARNING: voiding this latest run RESURRECTS the superseded ` +
        `run of the same round (${superseded.length} older record(s)) ` +
        `in the standings and completed marks. Void those too if ` +
        `the round should not count at all.`
      : !isLatest
        ? "It is superseded by a later run; voiding it does not " +
          "change standings unless that later run is also voided."
        : "Standings recompute without it.";
  const savedRec = { ...rec };
  const savedPending = pendingSnapshot?.roundId === roundId
    ? pendingSnapshot : null;
  const snap = captureConfigSnapshot();
  clearActionError();
  try {
    // Round 18: re-read config first; if the round moved on,
    // refuse — the winner/superseded warning may no longer
    // describe the record, and clearing config could kill a
    // live heat.
    const fresh = await freshConfigAfterDialog("Void recorded round",
      captured);
    if (!fresh) return;
    // If config still names this round (round 10), clear it like
    // the pending-void path: leaving roundId set with the record
    // deleted strands the hub in "results pending" for a record
    // that will never exist. Config first, then the delete: if
    // the delete fails the record remains listed and void can be
    // retried; the reverse order would leave no way back in.
    if (fresh.roundId === roundId) {
      clearTimeout(runningTimer);
      clearTimeout(autoEndTimer);
      timersKey = null;
      if (leftoverHold === roundId) leftoverHold = null;
      await writeConfig({ roundState: "ended", roundId: null,
        startAt: null, stepDelay: null, disturbances: null,
        finalBoss: false,
        competitorKc: null, competitorTauI: null, competitorName: null,
        endKind: "voided" });
    }
    await deleteResultsRecord(roundId);
    // A pending snapshot for the same round is discharged too:
    // its record is gone and config no longer names the round.
    if (pendingSnapshot?.roundId === roundId) {
      setPendingSnapshot(null);
      rearmRoundTimers();   // pending cleared: re-arm auto-end (r12)
    }
    if (awardsSelection === roundId) awardsSelection = null;
    renderAwards();
    updateActivityStates();   // completed-heat marks
    showUndoBar(
      `Voided ${activityLabel(rec.activity)} ` +
      `${rec.activity === "pi-tuning" ? "experiment competition" : `Round ${rec.heat}`} — ` +
      `run ${roundId}, ended ${when}, ${nStudents} student(s)` +
      `${winnerName ? `, winner ${winnerName}` : ""}` +
      `${rec.partial ? ", PARTIAL" : ""}. The record is ` +
      `deleted. ${warn}`,
      async () => {
        await writeResultsRecord(roundId, savedRec);
        if (snap.roundId === roundId)
          await restoreConfigSnapshot(snap);
        if (savedPending) setPendingSnapshot(savedPending);
        awardsSelection = roundId;
        renderAwards(); updateActivityStates();
        showActionNotice("Void undone: record restored.");
      });
  } catch (err) { showActionError(err); }
}

// Awards view selector (2026-12-28): latest-per-round chips +
// Standings, History dropdown for superseded/older records,
// caption line, replay/export right-aligned on the same row.
// Wall view: chips only (no history/export/replay-file). Default
// selection is still the newest record. Rendered from
// resultsRecords, which the results listener (or test mode) fills.
function activityLabel(id) {
  const a = registry.find((x) => x.id === id);
  return a ? `${a.unit ? `Unit ${a.unit} — ` : ""}${a.title}` : id;
}
// Unit 300 heat 2.5 is the unscored step test, never "Round 2.5".
const roundLabel = (heat) => +heat === 2.5 ? "Step test" : `Round ${heat}`;
const recordScored = (rec) => {
  const h = registry.find((x) => x.id === rec.activity)
    ?.heats.find((x) => x.n === +rec.heat);
  if (h) return h.scored !== false;
  return !(rec.activity === "distillation" && +rec.heat === 2.5);
};
function sortedResults() {
  return [...resultsRecords.entries()]
    .map(([roundId, rec]) => ({ roundId, ...rec }))
    .sort((a, b) => (+b.endedAt || 0) - (+a.endedAt || 0));
}

// Open-replay-file button + hidden input. Present in Awards in
// EVERY state incl. empty (2026-12-28: after Reset room the empty
// state hid it — exactly when loading an exported JSON is needed).
function makeReplayImportBtn() {
  const importBtn = document.createElement("button");
  importBtn.type = "button";
  importBtn.className = "awards-import-btn";
  importBtn.textContent = "Open replay file";
  importBtn.dataset.focusKey = "awards-replay-import";
  const fileIn = document.createElement("input");
  fileIn.type = "file"; fileIn.accept = ".json,application/json";
  fileIn.hidden = true; fileIn.id = "replayFileInput";
  importBtn.onclick = () => fileIn.click();
  fileIn.onchange = async () => {
    const f = fileIn.files?.[0]; if (!f) return;
    try {
      openReplayImport(JSON.parse(await f.text()), f.name);
    } catch (err) {
      showReplayMessage("Replay",
        `Could not open that replay file: ${err?.message || err}`);
    }
    fileIn.value = "";
  };
  return [importBtn, fileIn];
}
function renderAwards() {
  const tools = document.getElementById("awardsTools");
  const body = document.getElementById("awardsBody");
  if (!tools || !body) return;
  // Focus preservation (round 10): the rebuild below replaces every
  // awards control, so a keyboard/SR user tabbing the selector or
  // a Details button lost focus to <body> on every results update.
  // Capture the focused control's stable key (+ occurrence index —
  // the same student's Details appears in top-5 and table) and
  // refocus its replacement after the rebuild.
  const focusables = () =>
    [...tools.querySelectorAll("[data-focus-key]"),
     ...body.querySelectorAll("[data-focus-key]")];
  const active = document.activeElement;
  let focusKey = null, focusIndex = 0;
  if (active?.dataset?.focusKey &&
      (tools.contains(active) || body.contains(active))) {
    focusKey = active.dataset.focusKey;
    focusIndex = focusables()
      .filter((el) => el.dataset.focusKey === focusKey)
      .indexOf(active);
  }
  const restoreFocus = () => {
    if (!focusKey) return;
    const matches = focusables()
      .filter((el) => el.dataset.focusKey === focusKey);
    const target = matches[Math.min(Math.max(focusIndex, 0),
      matches.length - 1)];
    if (target) target.focus({ preventScroll: true });
  };
  const records = sortedResults();
  if (!records.length) {
    tools.textContent = "";
    body.innerHTML = "";
    const d = document.createElement("div");
    d.className = "empty";
    d.textContent = pendingSnapshot
      ? "No recorded results yet — a snapshot is pending (not yet " +
        "recorded). Export includes it, marked pending."
      : "No results yet. Finish a round from the Activities tab " +
        "and its winner and awards appear here.";
    body.appendChild(d);
    if (!wallView()) tools.append(...makeReplayImportBtn());
    if (!wallView() && pendingSnapshot) {
      const exportBtn = document.createElement("button");
      exportBtn.type = "button";
      exportBtn.className = "awards-export-btn";
      exportBtn.textContent = "Export Results (incl. pending)";
      exportBtn.dataset.focusKey = "awards-export";
      gateButton(exportBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
      exportBtn.onclick = () => exportResults("json");
      const csvBtn = document.createElement("button");
      csvBtn.type = "button";
      csvBtn.textContent = "Export CSV";
      csvBtn.dataset.focusKey = "awards-export-csv";
      gateButton(csvBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
      csvBtn.onclick = () => exportResults("csv");
      tools.append(exportBtn, csvBtn);
    }
    if (wallView()) {   // wall: say where Activities/Export live
      const note = document.createElement("span");
      note.className = "muted";
      note.textContent = "Activities and Export are on the teacher console.";
      tools.appendChild(note);
    }
    restoreFocus();
    queueMicrotask(() => autoFitZoom());
    return;
  }
  if (awardsSelection !== "standings" &&
      !resultsRecords.has(awardsSelection)) {
    awardsSelection = records[0].roundId;
  }
  const latest = latestRecords();
  const latestIds = new Set(latest.map((r) => r.roundId));
  const history = records.filter((r) => !latestIds.has(r.roundId));
  const unitOf = (rec) =>
    registry.find((x) => x.id === rec.activity)?.unit || rec.activity;
  const endedText = (rec) => rec.endedAt
    ? `${new Date(rec.endedAt).toLocaleDateString([], { month: "short", day: "numeric" })} ${new Date(rec.endedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "";
  tools.textContent = "";
  // Chips: LATEST record per round only, stable unit/round order
  // (a new record replaces its chip in place, never shifts others).
  const chips = [...latest].sort((a, b) =>
    String(unitOf(a)).localeCompare(String(unitOf(b)), undefined,
      { numeric: true }) || (+a.heat || 0) - (+b.heat || 0));
  for (const rec of chips) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "awards-chip";
    b.textContent = rec.activity === "pi-tuning"
      ? `${unitOf(rec)}\u00b7PI`
      : +rec.heat === 2.5 ? `${unitOf(rec)}\u00b7STEP`
      : `${unitOf(rec)}\u00b7R${rec.heat}`;
    b.title = (rec.activity === "pi-tuning"
      ? `${activityLabel(rec.activity)} · experiment competition`
      : `${activityLabel(rec.activity)} · ${roundLabel(rec.heat)}`) +
      (rec.endedAt ? ` · ended ${endedText(rec)}` : "");
    b.dataset.focusKey = `awards-select:${rec.roundId}`;
    b.setAttribute("aria-pressed", String(awardsSelection === rec.roundId));
    b.onclick = () => { awardsSelection = rec.roundId; renderAwards(); };
    tools.appendChild(b);
  }
  const sep = document.createElement("span");
  sep.className = "awards-sep"; sep.textContent = "|";
  sep.setAttribute("aria-hidden", "true");
  const standingsBtn = document.createElement("button");
  standingsBtn.type = "button";
  standingsBtn.className = "awards-chip";
  standingsBtn.textContent = "Standings";
  standingsBtn.title = "Workshop Standings";
  standingsBtn.dataset.focusKey = "awards-select:standings";
  standingsBtn.setAttribute("aria-pressed", String(awardsSelection === "standings"));
  standingsBtn.onclick = () => { awardsSelection = "standings"; renderAwards(); };
  tools.append(sep, standingsBtn);
  if (!wallView() && history.length) {
    // History: superseded/older (and partial) records, grouped by
    // round, each labelled with ended time + superseded/partial.
    const sel = document.createElement("select");
    sel.className = "awards-history";
    sel.dataset.focusKey = "awards-history";
    sel.setAttribute("aria-label", "History: older and superseded records");
    const head = document.createElement("option");
    head.value = ""; head.textContent = "History \u25be";
    sel.appendChild(head);
    const groups = new Map();
    for (const rec of history) {
      const key = `${rec.activity}|${rec.heat}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(rec);
    }
    for (const recs of groups.values()) {
      const g = document.createElement("optgroup");
      g.label = recs[0].activity === "pi-tuning"
        ? `${unitOf(recs[0])}\u00b7PI — ${activityLabel(recs[0].activity)} competition`
        : `${unitOf(recs[0])}\u00b7R${recs[0].heat} — ` +
          `${activityLabel(recs[0].activity)} ${roundLabel(recs[0].heat)}`;
      for (const rec of recs) {
        const o = document.createElement("option");
        o.value = rec.roundId;
        o.textContent = `${endedText(rec) || "no time"} · ` +
          (rec.partial ? "partial" : "superseded");
        g.appendChild(o);
      }
      sel.appendChild(g);
    }
    sel.value = history.some((r) => r.roundId === awardsSelection)
      ? awardsSelection : "";
    sel.onchange = () => {
      if (sel.value) { awardsSelection = sel.value; renderAwards(); }
    };
    tools.appendChild(sel);
  }
  const spacer = document.createElement("span");
  spacer.className = "spacer";
  tools.appendChild(spacer);
  if (!wallView()) {
    tools.append(...makeReplayImportBtn());
    // Always present in its slot (layout stability): standings
    // view gates it with a reason instead of removing it and
    // shifting Export/CSV left.
    const replayRoundBtn = document.createElement("button");
    replayRoundBtn.type = "button";
    replayRoundBtn.className = "awards-replay-btn";
    replayRoundBtn.textContent = "Replay round";
    replayRoundBtn.dataset.focusKey = "awards-replay-round";
    replayRoundBtn.onclick = () => {
      const rec = records.find((r) => r.roundId === awardsSelection);
      if (rec) openReplayRecord(rec);
    };
    gateButton(replayRoundBtn,
      awardsSelection === "standings"
        ? "Replay NOT applied: Workshop Standings has no single " +
          "round to replay — choose a round above first."
        : null);
    tools.appendChild(replayRoundBtn);
    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "awards-export-btn";
    exportBtn.textContent = pendingSnapshot
      ? "Export Results (incl. pending)" : "Export Results";
    exportBtn.dataset.focusKey = "awards-export";
    gateButton(exportBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
    exportBtn.onclick = () => exportResults("json");
    const csvBtn = document.createElement("button");
    csvBtn.type = "button";
    csvBtn.className = "awards-csv-btn";
    csvBtn.textContent = "Export CSV";
    csvBtn.dataset.focusKey = "awards-export-csv";
    gateButton(csvBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
    csvBtn.onclick = () => exportResults("csv");
    tools.append(exportBtn, csvBtn);
  }
  // Caption: full title + ended time of the selected record (the
  // chips/history labels are deliberately terse).
  const caption = document.createElement("div");
  caption.className = "awards-caption";
  if (awardsSelection === "standings") {
    caption.textContent =
      "Workshop Standings · latest record per round counts";
  } else {
    const selRec = records.find((r) => r.roundId === awardsSelection);
    caption.textContent = selRec
      ? (selRec.activity === "pi-tuning"
          ? `${activityLabel(selRec.activity)} · experiment competition`
          : `${activityLabel(selRec.activity)} · ${roundLabel(selRec.heat)}`) +
        (selRec.partial ? " · PARTIAL"
          : !latestIds.has(selRec.roundId) ? " · superseded" : "") +
        (selRec.endedAt
          ? ` · ended ${new Date(selRec.endedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`
          : "")
      : "";
  }
  tools.appendChild(caption);

  body.textContent = "";
  if (awardsSelection === "standings") {
    body.appendChild(standingsEl(records));
    restoreFocus();
    queueMicrotask(() => autoFitZoom());
    return;
  }
  const rec = records.find((r) => r.roundId === awardsSelection);
  body.appendChild(awardsEl(rec));
  restoreFocus();
  queueMicrotask(() => autoFitZoom());
}

// Make an awards card/row open that student's detail (all recorded
// fields) above the awards view. Like board cards (round 8), the
// element itself is NOT role=button — that suppresses its contents
// for screen readers. Mouse click anywhere opens; keyboard/SR use
// a real Details button (in the last cell for table rows).
function makeClickable(el, label, open) {
  el.classList.add("clickable");
  el.onclick = (e) => { e.stopPropagation(); open(); };
  const btn = document.createElement("button");
  btn.type = "button";
  btn.type = "button";
  btn.className = "detail-btn";
  btn.textContent = "Details";
  btn.setAttribute("aria-label", label);
  btn.dataset.focusKey = `detail:${label}`;
  btn.onclick = (e) => { e.stopPropagation(); open(); };
  if (el.tagName === "TR") {
    const cell = el.lastElementChild || el;
    cell.appendChild(btn);
  } else {
    el.appendChild(btn);
  }
  return el;
}
function showAwardDetail(row) {
  const box = document.getElementById("awardDetail");
  if (!box || !row) return;
  box.textContent = "";
  const h = document.createElement("h3");
  h.textContent = wallView() ? (row.name || "—")
    : `${row.name || "—"} · ${displayCode(row.code)}`;
  const fields = document.createElement("div");
  fields.className = "fields";
  const entries = Object.entries(row)
    .filter(([k, v]) => !["uid", "name", "code"].includes(k) &&
      ["number", "string", "boolean"].includes(typeof v));
  if (!entries.length) fields.append("No recorded fields.");
  for (const [k, v] of entries) {
    const item = document.createElement("span");
    item.append(k === "score" && /overflow/i.test(String(row.status || ""))
      ? "score (frozen at overflow) " : `${k} `);
    const b = document.createElement("b");
    b.textContent = k === "recoveryPeak" && +v < 0 ? "none" : fmt(v);
    item.appendChild(b);
    fields.appendChild(item);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  close.onclick = () => { box.hidden = true; };
  box.append(h, fields, close);
  box.hidden = false;
}

function awardCard(kicker, award, valueText, rows = []) {
  const card = document.createElement("div");
  card.className = "award-card";
  const k = document.createElement("div");
  k.className = "kicker";
  k.textContent = kicker;
  const name = document.createElement("div");
  name.className = "award-name";
  name.textContent = award?.name || "—";
  const val = document.createElement("div");
  val.className = "award-value";
  val.textContent = award ? valueText(award.value) : "No qualifier this round";
  card.append(k, name, val);
  const row = award ? rows.find((r) => r.uid === award.uid) : null;
  if (row) makeClickable(card, `${kicker}: ${row.name} details`,
    () => showAwardDetail(row));
  return card;
}

function awardsEl(rec) {
  const wrap = document.createElement("div");
  // No title line here: the selector caption above already names
  // the record + ended time (duplicated line removed 2026-12-28).
  const isLatest = latestRecords().some((r) => r.roundId === rec.roundId);
  if (rec.partial || rec.practice || !isLatest || rec.excludedCount) {
    const flag = document.createElement("p");
    flag.className = "record-flag";
    flag.style.marginTop = "0";
    flag.textContent = [
      rec.partial ? "PARTIAL RECORD — ended early; no awards, " +
        "excluded from standings." : "",
      rec.practice ? "PRACTICE RE-RUN — shown live, not counted " +
        "in standings or awards." : "",
      !rec.partial && !rec.practice && !isLatest ? "SUPERSEDED — a later run of this " +
        "round replaces this record in the standings." : "",
      // Projector wall shows the count only (round 7): excluded
      // students' names/reasons are teacher information, not wall
      // material. The console keeps the full list.
      rec.excludedCount ? (wallView()
        ? `Excluded from snapshot: ${rec.excludedCount} student(s).`
        : `Excluded from snapshot (${rec.excludedCount}): ` +
          `${rec.excluded || ""}`) : "",
    ].filter(Boolean).join(" ");
    wrap.appendChild(flag);
  }
  const voidBtn = document.createElement("button");
  voidBtn.type = "button";
  voidBtn.textContent = "Void this round";
  voidBtn.style.cssText =
    "background:var(--white);color:var(--ink);padding:.35rem .8rem;margin-bottom:1rem";
  voidBtn.dataset.focusKey = `awards-void:${rec.roundId}`;
  gateButton(voidBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
  voidBtn.onclick = () => voidRecord(rec.roundId);
  if (!wallView()) wrap.appendChild(voidBtn);   // no danger controls on the wall
  const grid = document.createElement("div");
  grid.className = "awards-grid";
  const isPi = rec.activity === "pi-tuning";
  const rows = Object.entries(rec.students || {})
    .map(([uid, s]) => ({ uid, ...s }))
    .sort((a, b) => isPi
      ? ((+b.bestScore || 0) - (+a.bestScore || 0)) ||
        ((+b.scoreStep || 0) - (+a.scoreStep || 0))
      : rec.activity === "distillation" && +rec.heat === 2.5
      ? ((Number.isFinite(+a.matrixError) ? +a.matrixError : Infinity) -
         (Number.isFinite(+b.matrixError) ? +b.matrixError : Infinity))
      : rec.activity === "distillation"
      ? (((a.status === "FINISHED" ? 0 : a.status === "FAILED" ? 1 : 2) -
          (b.status === "FINISHED" ? 0 : b.status === "FAILED" ? 1 : 2)) ||
         ((+b.rank || 0) - (+a.rank || 0)) ||
         ((+a.rawIaeSum || +a.iae || 0) - (+b.rawIaeSum || +b.iae || 0)))
      : ((+b.rank || 0) - (+a.rank || 0)) ||
        ((+a.iae || 0) - (+b.iae || 0)));
  const isStepTestRec = rec.activity === "distillation" &&
    +rec.heat === 2.5;
  const winner = (rec.partial || rec.practice) ? null
    : isStepTestRec ? rec.awards?.closestMatrix : rec.awards?.winner;
  // Round 18: an award-ineligible student (first entry >10 s, or
  // missing joinedElapsed/softIae — the computeAwards gate) can
  // still top the rank-sorted display; mark them wherever the
  // ranking is shown so the Heat Winner card naming someone else
  // does not read as a scoring error. Partial records have no
  // awards, so eligibility is not marked there.
  const ineligibleMark = (r) => !rec.partial &&
    ["FINISHED", "OVERFLOW", "FAILED"].includes(r.status) &&
    !(Number.isFinite(+r.joinedElapsed) &&
      (+r.joinedElapsed <= 10 || +r.presentEarly >= 1) &&
      Number.isFinite(+r.softIae))
    ? " (award-ineligible)" : "";
  // No fallback winner: without a recorded eligible winner, the
  // card says so instead of crowning the top row.
  const winnerRow = winner
    ? rows.find((r) => r.uid === winner.uid) || null : null;
  const card = document.createElement("div");
  card.className = "winner-card";
  const kicker = document.createElement("div");
  kicker.className = "kicker";
  kicker.textContent = isPi ? "Competition Winner"
    : isStepTestRec ? "Closest Matrix (step test, unscored)"
    : "Round Winner";
  const name = document.createElement("div");
  name.className = "winner-name";
  name.textContent = winnerRow?.name ||
    (rec.partial ? "No awards (partial)"
      : rec.practice ? "Practice re-run (not counted)"
      : isStepTestRec ? "No measured matrix"
      : "No eligible winner");
  const meta = document.createElement("div");
  meta.className = "winner-meta";
  meta.textContent = (winnerRow
    ? (wallView() ? "" : `${displayCode(winnerRow.code)}`) +
      (isPi && Number.isFinite(+winnerRow.bestScore)
        ? `${wallView() ? "" : " · "}Combined ${fmt(+winnerRow.bestScore)}` +
          ` · K_c ${winnerRow.kc}, τ_I ${winnerRow.tauI} s` +
          ` · Test 1 ${fmt(+winnerRow.scoreStep)} + Test 2 ${fmt(+winnerRow.scoreDist)}`
        : isStepTestRec
        ? `${wallView() ? "" : " · "}Matrix error ${(100 * (+winnerRow.matrixError || 0)).toFixed(1)}% · measured`
        : Number.isFinite(+winnerRow.score)
        ? `${wallView() ? "" : " · "}Score ${fmt(+winnerRow.score)}` +
          (winnerRow.status === "FAILED" ||
           /overflow/i.test(String(winnerRow.status || ""))
            ? " (frozen at failure)" : "") +
          (Number.isFinite(+winnerRow.scoreL)
            ? ` · Level ${fmt(+winnerRow.scoreL)}/500 · Temp ${fmt(+winnerRow.scoreT)}/500`
            : Number.isFinite(+winnerRow.subTop)
            ? ` · Top ${fmt(+winnerRow.subTop)}/500 · Bottom ${fmt(+winnerRow.subBot)}/500`
            : "") : "") +
      // "Error area" is the scored soft integral (beyond ±2%);
      // iae is raw. Label each as what it is, never swap them.
      // F12: Blending softIae/iae are level (%·s) + temp (°C·s)
      // combined — never label the sum as plain %·s.
      (winnerRow.softIae !== undefined && Number.isFinite(+winnerRow.softIae)
        ? rec.activity === "distillation"
          ? ` · Error area ${fmt(+winnerRow.softIae)} °C·s (both ends, scored beyond ±0.5 °C)`
          : rec.activity === "blending"
          ? ` · Error area ${fmt(+winnerRow.softIae)} (combined level %·s + temp °C·s, scored beyond bands)`
          : ` · Error area ${fmt(+winnerRow.softIae)} %·s (scored, beyond ±2%)` : "") +
      (winnerRow.iae !== undefined && Number.isFinite(+winnerRow.iae)
        ? rec.activity === "distillation"
          ? ` · Raw IAE ${fmt(+winnerRow.iae)} °C·s (both ends)`
          : rec.activity === "blending"
          ? ` · Raw IAE ${fmt(+winnerRow.iae)} (combined level %·s + temp °C·s)`
          : ` · Raw IAE ${fmt(+winnerRow.iae)} %·s` : "") +
      (isPi ? "" : winnerRow.status === "FAILED"
        ? ` · ${winnerRow.tripCause || winnerRow.cause || "failed"} ${fmt(+(winnerRow.survivedS ?? winnerRow.survived) || 0)} s · no total`
        : /overflow/i.test(String(winnerRow.status || ""))
        ? ` · Overflow ${fmt(+winnerRow.survived || 0)} s` : " · Finished")
    : rows.length ? "No student was award-eligible this round"
    : "No students in this round").replace(/^ · /, "");
  card.append(kicker, name, meta);
  if (winnerRow) makeClickable(card, `Round Winner: ${winnerRow.name} details`,
    () => showAwardDetail(winnerRow));
  const top = document.createElement("div");
  top.className = "top-list";
  rows.slice(0, 5).forEach((r, i) => {
    const line = document.createElement("div");
    line.className = "row";
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = `${i + 1} · ${r.name}${ineligibleMark(r)}`;
    const val = document.createElement("b");
    val.textContent = isPi
      ? (Number.isFinite(+r.bestScore) ? fmt(+r.bestScore) : "—")
      : rec.activity === "distillation" && +rec.heat === 2.5
      ? (Number.isFinite(+r.matrixError)
          ? `matrix error ${(100 * +r.matrixError).toFixed(1)}%` +
            (r.matrixSource ? ` · ${String(r.matrixSource).toLowerCase()}` : "")
          : (r.matrixSource ? String(r.matrixSource).toLowerCase() : "—"))
      : r.status === "FAILED"
      ? `${r.tripCause || r.cause || "failed"} ${fmt(+(r.survivedS ?? r.survived) || 0)} s` +
        (rec.activity === "distillation" ? " · no total"
          : Number.isFinite(+r.score)
          ? ` · score ${fmt(+r.score)} (frozen)` : "")
      : /overflow/i.test(String(r.status || ""))
      ? `Overflow ${fmt(+r.survived || 0)} s` +
        (Number.isFinite(+r.score)
          ? ` · score ${fmt(+r.score)} (frozen)` : "")
      : (Number.isFinite(+r.score) ? fmt(+r.score) : "—");
    line.append(who, val);
    makeClickable(line, `${r.name} details`, () => showAwardDetail(r));
    top.appendChild(line);
  });
  card.appendChild(top);
  const cards = document.createElement("div");
  cards.className = "award-cards";
  const is110 = rec.activity === "disturbance-rejection";
  if (isPi) {
    const bestOf = (key) => rows.length
      ? rows.reduce((m, r) => (+r[key] || 0) > (+m[key] || 0) ? r : m, rows[0])
      : null;
    const b1 = bestOf("scoreStep"), b2 = bestOf("scoreDist");
    const auto = evaluateTuning(AUTOTUNE.kc, AUTOTUNE.tauI);
    cards.append(
      awardCard("Best Test 1 (setpoint step)",
        b1 ? { uid: b1.uid, name: b1.name, value: +b1.scoreStep } : null,
        (v) => `Score ${fmt(v)} / 1000`, rows),
      awardCard("Best Test 2 (disturbance)",
        b2 ? { uid: b2.uid, name: b2.name, value: +b2.scoreDist } : null,
        (v) => `Score ${fmt(v)} / 1000`, rows),
      awardCard("Autotune Benchmark (not ranked)",
        auto ? { uid: null, name: `K_c ${AUTOTUNE.kc}, τ_I ${AUTOTUNE.tauI} s`,
                 value: auto.combined } : null,
        (v) => `Combined ${fmt(v)} / 2000 · tuned offline on the exact model`, rows),
    );
  } else if (rec.activity === "distillation" && +rec.heat === 2.5)
    cards.append(
    awardCard("Closest Matrix", rec.awards?.closestMatrix,
      (v) => `Matrix error ${(100 * +v).toFixed(1)}%`, rows),
  ); else if (rec.activity === "distillation") cards.append(
    awardCard("Both Ends", rec.awards?.bothEnds,
      (v) => `Weaker end ${fmt(v)} / 500`, rows),
    awardCard("Fastest Settle", rec.awards?.fastestSettle,
      (v) => `Both bands in ${fmt(v)} s after the purity step`, rows),
    ...( +rec.heat === 1 ? [awardCard("Smoothest Valves",
      rec.awards?.smoothestValves,
      (v) => `Total valve travel ${fmt(v)}%`, rows)] : []),
    awardCard("Best Recovery", rec.awards?.bestRecovery,
      (v) => `Amber excursion ${fmt(v)}`, rows),
    ...( +rec.heat === 3 ? [awardCard("Best Decoupler",
      rec.awards?.bestDecoupler,
      (v) => `Score ${fmt(v)} / 1000`, rows)] : []),
    ...(rec.awards?.closestMatrix ? [awardCard("Closest Matrix",
      rec.awards.closestMatrix,
      (v) => `Matrix error ${(100 * +v).toFixed(1)}%`, rows)] : []),
  ); else if (rec.activity === "blending") cards.append(
    awardCard("Both Loops", rec.awards?.bothLoops,
      (v) => `Weaker loop ${fmt(v)} / 500`, rows),
    awardCard("Fastest Settle", rec.awards?.fastestSettle,
      (v) => `Both bands in ${fmt(v)} s after rebound`, rows),
    awardCard("Least Overshoot", rec.awards?.leastOvershoot,
      (v) => `Overshoot ${fmt(v)}`, rows),
    awardCard("Smoothest Valves", rec.awards?.smoothestValves,
      (v) => `Total valve travel ${fmt(v)}%`, rows),
    awardCard("Best Recovery", rec.awards?.bestRecovery,
      (v) => `Amber excursion ${fmt(v)}`, rows),
  ); else cards.append(
    awardCard(is110 ? "Fastest Recovery" : "Fastest Settle",
      rec.awards?.fastestSettle,
      (v) => is110 ? `Back within ±2% in ${fmt(v)} s after the last drain change`
        : `Within ±2% in ${fmt(v)} s`, rows),
    awardCard("Least Overshoot", rec.awards?.leastOvershoot,
      (v) => `Overshoot ${fmt(v)}%`, rows),
    awardCard("Smoothest Valve", rec.awards?.smoothestValve,
      (v) => `Total valve travel ${fmt(v)}%`, rows),
    ...(is110 ? [] : [awardCard("Best Recovery", rec.awards?.bestRecovery,
      (v) => `Survived a peak of ${fmt(v)}%`, rows)]),
  );
  grid.append(card, cards);
  wrap.appendChild(grid);
  // Full results table: every snapshotted student, not just top 5.
  const scroll = document.createElement("div");
  scroll.className = "results-scroll";
  const table = document.createElement("table");
  table.className = "results-table";
  const cols = isPi
    ? [["#", null], ["Student", "who"],
       ...(wallView() ? [] : [["Code", null]]),
       ["Status", null], ["K_c", "kc"], ["τ_I s", "tauI"],
       ["Test 1", "scoreStep"], ["Test 2", "scoreDist"],
       ["Combined", "bestScore"]]
    : rec.activity === "distillation" && +rec.heat === 2.5
    ? [["#", null], ["Student", "who"],
       ...(wallView() ? [] : [["Code", null]]),
       ["Status", null], ["Matrix", "matrixSource"],
       ["Matrix error", "matrixError"], ["Joined s", "joinedElapsed"]]
    : rec.activity === "distillation"
    ? [["#", null], ["Student", "who"],
       ...(wallView() ? [] : [["Code", null]]),
       ["Status", null], ["Score", "total"], ["Top", "subTop"],
       ["Bottom", "subBot"], ["Trip cause", "tripCause"],
       ["Survived s", "survivedS"], ["Settle s", "settleS"],
       ["Valve travel %", "travelPct"], ["Peak top °C", "peakTop"],
       ["Peak bot °C", "peakBot"], ["Low bot °C", "minBot"],
       ["Matrix", "matrixSource"], ["Joined s", "joinedElapsed"]]
    : rec.activity === "blending"
    ? [["#", null], ["Student", "who"],
       ...(wallView() ? [] : [["Code", null]]),
       ["Status", null], ["Score", "score"], ["Level", "scoreL"],
       ["Temp", "scoreT"], ["Cause", "cause"], ["Survived s", "survived"],
       ["Settle s", "settleTime"], ["Overshoot", "overshoot"],
       ["Valve travel %", "valveTravel"], ["Peak %", "peakLevel"],
       ["Peak °C", "peakTemp"], ["Low °C", "lowTemp"],
       ["Joined s", "joinedElapsed"]]
    : [["#", null], ["Student", "who"],
    ...(wallView() ? [] : [["Code", null]]),
    ["Status", null], ["Score", "score"], ["Err area (soft)", "softIae"],
    ["Raw IAE", "iae"], ["Survived s", "survived"],
    [rec.activity === "disturbance-rejection" ? "Recovery s" : "Settle s", "settleTime"], ["Overshoot %", "overshoot"],
    ["Valve travel %", "valveTravel"], ["Peak %", "peakLevel"],
    ["Joined s", "joinedElapsed"]];
  const thead = document.createElement("tr");
  for (const [label, key] of cols) {
    const th = document.createElement("th");
    if (key === "who") th.className = "who";
    th.textContent = label;
    thead.appendChild(th);
  }
  table.appendChild(thead);
  rows.forEach((r, i) => {
    const tr = document.createElement("tr");
    const cells = [String(i + 1), r.name || "—",
      ...(wallView() ? [] : [displayCode(r.code)]),
      (r.status || "—") + ineligibleMark(r),
      ...cols.slice(wallView() ? 3 : 4).map(([, k]) =>
        k === "cause" || k === "tripCause"
          ? ((r.tripCause || r.cause) && (r.tripCause || r.cause) !== "none"
              ? (r.tripCause || r.cause) : "—")
        : k === "matrixSource" ? (r.matrixSource || "—")
        : k === "matrixError" && Number.isFinite(+r[k]) && r[k] !== undefined
          ? `${(100 * +r[k]).toFixed(1)}%`
        : Number.isFinite(+r[k]) && r[k] !== undefined
          ? fmt(+r[k]) + (k === "score" &&
              (r.status === "FAILED" ||
               /overflow/i.test(String(r.status || "")))
              ? " (frozen)" : "")
          : "—")];
    cells.forEach((text, j) => {
      const td = document.createElement("td");
      if (j === 1) td.className = "who";
      td.textContent = text;
      tr.appendChild(td);
    });
    if (isPi) { table.appendChild(tr); return; }
    const tdR = document.createElement("td");
    const rb = document.createElement("button");
    rb.type = "button";
    rb.type = "button"; rb.className = "detail-btn";
    rb.textContent = "Replay";
    rb.dataset.focusKey = `awards-replay:${r.uid}`;
    rb.onclick = (e) => { e.stopPropagation();
      openReplayRecord(rec, { focusUid: r.uid }); };
    tdR.appendChild(rb); tr.appendChild(tdR);
    makeClickable(tr, `${r.name || "Student"} details`,
      () => showAwardDetail(r));
    table.appendChild(tr);
  });
  scroll.appendChild(table);
  wrap.appendChild(scroll);
  return wrap;
}

function standingsEl(records) {
  // Normalized place points per heat (A1/A5), never raw score
  // sums: an overflowed
  // student's frozen score must not outscore finishers across heats.
  // Only the latest record per activity+heat counts (re-runs replace).
  const totals = new Map();   // uid -> { name, code, points, heats, wins }
  for (const rec of latestRecords()) {
    if (!recordScored(rec)) continue; // step test: no standings
    const rows = Object.entries(rec.students || {})
      .map(([uid, s]) => ({ uid, ...s }))
      // Only FINISHED/OVERFLOW rows earn standings points (round
      // 6): INCOMPLETE/RUNNING/partial rows never do. Award-
      // ineligible rows (late entrants without witnessed early
      // presence, missing softIae/joinedElapsed) likewise earn
      // nothing. presentEarly (round 26) preserves eligibility;
      // the late-entry charge already sits in the row's score.
      // Coherence (round 31, mirroring computeAwards'
      // coherentFinisher): a FINISHED row claiming
      // peakLevel/recoveryPeak >= 100 touched the rim, which is
      // overflow (§3) — it earns no standings points either, not
      // just no award. Absent peak fields (legacy) not penalised;
      // OVERFLOW rows legitimately peak at 100.
      .filter((r) => rec.activity === "pi-tuning"
        ? r.submitted === true && Number.isFinite(+r.bestScore)
        : ["FINISHED", "OVERFLOW", "FAILED"].includes(r.status) &&
        Number.isFinite(+r.joinedElapsed) &&
        (+r.joinedElapsed <= 10 || +r.presentEarly >= 1) &&
        Number.isFinite(+r.softIae) &&
        (r.status !== "FINISHED" ||
          ((r.peakLevel == null || +r.peakLevel < 100) &&
           (r.recoveryPeak == null || +r.recoveryPeak < 100) &&
           (rec.activity !== "distillation" ||
            ((r.peakTop == null || +r.peakTop <= 82) &&
             (r.peakBot == null || +r.peakBot <= 112) &&
             (r.minBot == null || +r.minBot >= 98))))))
      .sort((a, b) => rec.activity === "pi-tuning"
        ? ((+b.bestScore || 0) - (+a.bestScore || 0)) ||
          ((+b.scoreStep || 0) - (+a.scoreStep || 0))
        : rec.activity === "distillation"
        ? (((a.status === "FINISHED" ? 0 : 1) -
            (b.status === "FINISHED" ? 0 : 1)) ||
           ((+b.rank || 0) - (+a.rank || 0)) ||
           (a.status === "FINISHED"
             ? ((+a.rawIaeSum || +a.iae || 0) - (+b.rawIaeSum || +b.iae || 0))
             : (((+a.softIaeTop || 0) + (+a.softIaeBot || 0)) -
                ((+b.softIaeTop || 0) + (+b.softIaeBot || 0)))))
        : ((+b.rank || 0) - (+a.rank || 0)) ||
          ((+a.iae || 0) - (+b.iae || 0)));
    let prevKey = null, prevPoints = 0;
    rows.forEach((r, i) => {
      const key = rec.activity === "pi-tuning"
        ? `${+r.bestScore || 0}|${+r.scoreStep || 0}`
        : `${+r.rank || 0}|${+r.iae || 0}`;
      // Points normalized (A5): winner ~30 regardless of field
      // size, last place 30/N. Exact ties share the better
      // place's points.
      const points = key === prevKey ? prevPoints
        : +(30 * (rows.length - i) / rows.length).toFixed(1);
      prevKey = key; prevPoints = points;
      const t = totals.get(r.uid) ||
        { uid: r.uid, name: r.name, code: r.code, points: 0, heats: 0, wins: 0,
          last: r };
      t.last = r;
      t.name = r.name || t.name;
      t.code = r.code || t.code;
      t.points += points;
      t.heats += 1;
      if (rec.awards?.winner?.uid === r.uid) t.wins += 1;
      totals.set(r.uid, t);
    });
  }
  const rows = [...totals.values()]
    .sort((a, b) => b.points - a.points || b.wins - a.wins);
  const card = document.createElement("div");
  card.className = "winner-card standings-card";
  const kicker = document.createElement("div");
  kicker.className = "kicker";
  kicker.textContent =
    "Workshop Standings · normalized place points per round (winner 30)";
  card.appendChild(kicker);
  // Session note: which session dates the counted records span.
  const counted = latestRecords();
  const dates = [...new Set(counted.filter((r) => r.endedAt)
    .map((r) => new Date(r.endedAt).toLocaleDateString([],
      { dateStyle: "medium" })))];
  if (dates.length) {
    const note = document.createElement("div");
    note.className = "muted";
    note.textContent = `Counting ${counted.length} round record(s) from ` +
      `${dates.join(", ")}` +
      (dates.length > 1
        ? " — more than one session date: previous-session records " +
          "are included unless voided or the room is reset." : ".");
    card.appendChild(note);
  }
  const top = document.createElement("div");
  top.className = "top-list";
  rows.forEach((r, i) => {
    const line = document.createElement("div");
    line.className = "row";
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = `${i + 1} · ${r.name}` +
      (wallView() ? "" : ` (${displayCode(r.code)})`) +
      ` · ${r.heats} round${r.heats === 1 ? "" : "s"}` +
      (r.wins ? ` · ${r.wins} win${r.wins === 1 ? "" : "s"}` : "");
    const val = document.createElement("b");
    val.textContent = `${fmt(r.points)} pts`;
    line.append(who, val);
    makeClickable(line, `${r.name} details`,
      () => showAwardDetail(r.last || r));
    top.appendChild(line);
  });
  card.appendChild(top);
  return card;
}

// A pending snapshot is part of the results story: every export
// includes it, explicitly marked pending with its roundId, so an
// export taken before retry/void never silently omits the heat
// whose record has not landed yet (round 11).
const pendingExportEntry = () => pendingSnapshot ? {
  pending: true,
  roundId: pendingSnapshot.roundId,
  record: { ...pendingSnapshot.record, pending: true,
            roundId: pendingSnapshot.roundId },
} : null;

// --- Replay: debrief a recorded round from its traces -------------
// Trace rows are [t, pv, sp, valveCmd, valveStem] at 2 Hz, captured
// at snapshot (record.traces[uid]) and carried in JSON export.
// Import replays an exported file offline; old exports without
// traces say so plainly instead of failing. Up to five students
// overlay on one shared clock; identity codes never appear here
// (names only, on the console and the wall alike).
const REPLAY_MAX = 5;
// Colourblind-ish palette (Okabe-Ito family, darkened amber/purple
// for contrast on white); red is reserved for the SP target.
const REPLAY_COLOURS = ["#0072B2", "#D55E00", "#009E73", "#7B3294",
  "#B7791F"];
let replay = null; // {rec, students, selected:Set, colours:Map, t,
//   playing, speed, raf, lastWall, source, fileHasTraces, notice,
//   chipEls:Map, valveEls:Map, boxEls:Map}
let importedRecords = null;
function cleanTrace(trace) {
  const clean = (Array.isArray(trace) ? trace : [])
    .filter((p) => Array.isArray(p) && p.length >= 5 &&
      p.slice(0, 5).every((v) => Number.isFinite(+v)))
    .map((p) => p.slice(0, 5).map(Number))
    .sort((a, b) => a[0] - b[0]);
  return clean.length >= 2 ? clean : null;
}
function replayInterp(trace, t) {
  if (!trace.length) return null;
  if (t <= trace[0][0]) return trace[0].slice();
  for (let i = 1; i < trace.length; i++) {
    if (trace[i][0] >= t) {
      const a = trace[i - 1], b = trace[i];
      const f = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
      return a.map((v, j) => j === 0 ? t : v + (b[j] - v) * f);
    }
  }
  return trace.at(-1).slice();
}
// Score so far, recomputed from the trace: 1000 - 1.7 times the
// scored error area beyond the ±2% band (trapezoid over the 2 Hz
// samples plus the interpolated point at t). Frozen once the
// trace ends, so an overflowed student's score stops there.
function replayScoreSoFar(trace, t, activity) {
  if (activity === "distillation") {
    // Trace cols [t, pvTop, spTop, pvBot, spBot]; band +-0.5 C,
    // 3.2 pts per C.s beyond band per end (spec S4).
    const end = Math.min(t, trace.at(-1)[0]);
    if (end <= trace[0][0]) return 1000;
    const pts = trace.filter((p) => p[0] <= end);
    if (pts.at(-1)[0] < end) pts.push(replayInterp(trace, end));
    let softTop = 0, softBot = 0;
    for (let i = 1; i < pts.length; i++) {
      const dt = pts[i][0] - pts[i - 1][0];
      softTop += (Math.max(0, Math.abs(pts[i-1][2]-pts[i-1][1])-0.5) +
                  Math.max(0, Math.abs(pts[i][2]-pts[i][1])-0.5)) / 2 * dt;
      softBot += (Math.max(0, Math.abs(pts[i-1][4]-pts[i-1][3])-0.5) +
                  Math.max(0, Math.abs(pts[i][4]-pts[i][3])-0.5)) / 2 * dt;
    }
    return Math.max(0, 500 - 3.2 * softTop) +
      Math.max(0, 500 - 3.2 * softBot);
  }
  if (activity === "blending") {
    // Trace cols [t, level, levelSp, temp, tempSp]; travel unknown
    // from trace, so this is subscores only (labelled approx in UI
    // by the recorded score standing beside it).
    const end = Math.min(t, trace.at(-1)[0]);
    if (end <= trace[0][0]) return 1000;
    const pts = trace.filter((p) => p[0] <= end);
    if (pts.at(-1)[0] < end) pts.push(replayInterp(trace, end));
    let softL = 0, softT = 0;
    for (let i = 1; i < pts.length; i++) {
      const dt = pts[i][0] - pts[i - 1][0];
      softL += (Math.max(0, Math.abs(pts[i-1][2]-pts[i-1][1])-2) +
                Math.max(0, Math.abs(pts[i][2]-pts[i][1])-2)) / 2 * dt;
      softT += (Math.max(0, Math.abs(pts[i-1][4]-pts[i-1][3])-1) +
                Math.max(0, Math.abs(pts[i][4]-pts[i][3])-1)) / 2 * dt;
    }
    return Math.max(0, 500 - 0.5 * softL) + Math.max(0, 500 - 0.6 * softT);
  }
  const end = Math.min(t, trace.at(-1)[0]);
  if (end <= trace[0][0]) return 1000;
  const pts = trace.filter((p) => p[0] <= end);
  if (pts.at(-1)[0] < end) pts.push(replayInterp(trace, end));
  let soft = 0;
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i][0] - pts[i - 1][0];
    const e0 = Math.max(0, Math.abs(pts[i - 1][2] - pts[i - 1][1]) - 2);
    const e1 = Math.max(0, Math.abs(pts[i][2] - pts[i][1]) - 2);
    soft += (e0 + e1) / 2 * dt;
  }
  return Math.max(0, 1000 - 1.7 * soft);
}
// Students of one record in replay order: finishers first, then
// overflowed (later survival / higher rank first), then the rest.
// rank already encodes that order (finisher 1000+score, overflow
// survived+..., incomplete 0); status is the first key so legacy
// rows without a rank still sort finishers first.
function replayStudents(rec) {
  const awardVals = Object.values(rec.awards || {})
    .filter((a) => a && typeof a === "object");
  const rows = Object.entries(rec.students || {})
    .map(([uid, s]) => ({ uid, ...s }));
  const isAward = (r) => awardVals.some((a) => a.uid === r.uid ||
    (a.uid == null && a.name === r.name && a.code === r.code));
  const pri = (r) => r.status === "FINISHED" ? 0
    : (r.status === "OVERFLOW" || r.status === "FAILED") ? 1 : 2;
  const num = (v) => Number.isFinite(+v) && v != null ? +v : -Infinity;
  rows.sort((a, b) => (pri(a) - pri(b)) ||
    (num(b.rank) - num(a.rank)) || (num(b.score) - num(a.score)) ||
    (num(b.survived) - num(a.survived)) ||
    String(a.name || "").localeCompare(String(b.name || "")));
  return rows.map((r) => {
    const trace = cleanTrace(rec.traces?.[r.uid]);
    return { uid: r.uid, name: r.name || "—", score: r.score,
      status: r.status || "", survived: r.survived,
      award: isAward(r), trace,
      startT: trace ? trace[0][0] : null,
      endT: trace ? trace.at(-1)[0] : null,
      cause: r.tripCause || r.cause || "",
      overflowed: r.status === "OVERFLOW" || r.status === "FAILED" ||
        (trace !== null && trace.at(-1)[1] >= 99.9 &&
         r.status !== "FINISHED") };
  });
}
const replayAvailable = () =>
  replay ? replay.students.filter((s) => s.trace) : [];
const replaySelected = () =>
  replay ? replay.students.filter((s) => replay.selected.has(s.uid)) : [];
function replayDur() {
  const ends = replaySelected().map((s) => s.endT);
  return Math.max(10, ...ends);
}
function replayStatusText(s) {
  if (s.status === "FINISHED") return "Finished";
  if (s.status === "FAILED")
    return `${s.cause || "Failed"}${Number.isFinite(+s.survived) &&
      s.survived != null ? ` ${fmt(+s.survived)} s` : ""}`;
  if (s.status === "OVERFLOW")
    return `Overflow${Number.isFinite(+s.survived) && s.survived != null
      ? ` ${fmt(+s.survived)} s` : ""}`;
  if (s.status === "INCOMPLETE") return "Incomplete";
  return s.status || "—";
}
function replayRoundTitle(rec) {
  return `${activityLabel(rec.activity)} · ${roundLabel(rec.heat)}`;
}
// Compact message-only panel (no canvas, controls, or picker):
// used for unreadable files; the no-trace states below hide the
// stage the same way so the panel stays small.
function showReplayMessage(title, msg) {
  if (replay?.raf) cancelAnimationFrame(replay.raf);
  replay = null;
  const panel = document.getElementById("replayPanel");
  panel.hidden = false;
  document.getElementById("replayTitle").textContent = title;
  document.getElementById("replayMsg").textContent = msg;
  document.getElementById("replayRoundRow").hidden = true;
  document.getElementById("replayPreview").hidden = true;
  document.getElementById("replayPicker").hidden = true;
  document.getElementById("replayStage").hidden = true;
}
function updateReplayPanel() {
  const avail = replayAvailable();
  const sel = replaySelected();
  const msg = document.getElementById("replayMsg");
  document.getElementById("replayPicker").hidden = !avail.length;
  document.getElementById("replayStage").hidden = !sel.length;
  const single = sel.length === 1 ? sel[0] : null;
  document.getElementById("replayTitle").textContent =
    `Replay — ${replayRoundTitle(replay.rec)}` +
    (single ? ` · ${single.name}` : "") +
    (replay.source === "import" ? " (from file)" : "");
  if (!avail.length) {
    // Nothing to play back in this round. Distinguish a file with
    // no traces anywhere (rounds recorded before trace capture)
    // from one round/student missing a trace others have.
    msg.textContent = replay.source === "import" && !replay.fileHasTraces
      ? "No trace recorded in this file — these rounds were recorded " +
        "before replay traces were switched on, so there's nothing " +
        "to play back. Rounds recorded from now on include traces."
      : replay.source === "import"
      ? "No trace recorded for this round — other rounds in this " +
        "file have traces; pick another round above."
      : "No trace recorded for this round. This round was recorded " +
        "before replay traces were switched on, so there's nothing " +
        "to play back. Rounds recorded from now on include traces.";
  } else if (!sel.length) {
    msg.textContent = replay.notice ||
      "No students selected — tick students below to overlay " +
      "their traces.";
  } else {
    msg.textContent = (replay.rec?.activity === "distillation"
      ? "Coloured lines = top temperature · dashed same colour = " +
        "bottom temperature · red dashed = top SP · shaded band = " +
        "±0.5 °C (no score lost inside). "
      : replay.rec?.activity === "blending"
      ? "Coloured lines = level · dashed same colour = temperature · " +
        "red dashed = level SP. "
      : "Coloured lines = PV (tank level) · red dashed " +
        "= SP (target) · shaded band = ±2% (no score lost inside). " +
        "Valve bars: solid = stem, hatched = gap to demand, " +
        "dark tick = demand. ") +
      (replay.notice ? ` ${replay.notice}` : "");
  }
}
// Checkbox list: every student in the round, names only (codes
// never appear in replay, wall or console). No-trace students are
// disabled and labelled; at the cap, unticked boxes disable too.
function buildReplayPicker() {
  const list = document.getElementById("replayStudentList");
  list.textContent = "";
  replay.boxEls = new Map();
  replay.students.forEach((s, i) => {
    const label = document.createElement("label");
    label.className = "replay-student" + (s.trace ? "" : " no-trace");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.dataset.uid = s.uid;
    box.disabled = !s.trace;
    box.setAttribute("aria-label",
      `Overlay ${s.name} in replay` + (s.trace ? "" : " (no trace)"));
    box.onchange = () => {
      const next = new Set(replay.selected);
      if (box.checked) {
        if (next.size >= REPLAY_MAX) { box.checked = false; return; }
        next.add(s.uid);
      } else next.delete(s.uid);
      setReplaySelection([...next]);
    };
    const dot = document.createElement("span");
    dot.className = "dot";
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = `${i + 1} · ${s.name}${s.award ? " ★" : ""}`;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = [
      Number.isFinite(+s.score) && s.score != null
        ? `score ${fmt(+s.score)}` : null,
      replayStatusText(s),
      s.trace ? null : "no trace",
    ].filter(Boolean).join(" · ");
    label.append(box, dot, who, meta);
    list.appendChild(label);
    replay.boxEls.set(s.uid, { box, label, dot });
  });
}
function syncReplayPicker() {
  const full = replay.selected.size >= REPLAY_MAX;
  for (const s of replay.students) {
    const els = replay.boxEls.get(s.uid);
    if (!els) continue;
    const on = replay.selected.has(s.uid);
    els.box.checked = on;
    els.box.disabled = !s.trace || (full && !on);
    els.label.classList.toggle("selected", on);
    if (on) els.dot.style.background =
      REPLAY_COLOURS[replay.colours.get(s.uid)];
  }
}
// Legend chips + valve mini-bars, rebuilt on selection change and
// updated in place while playing/scrubbing (no focus loss).
function buildReplayStage() {
  const legend = document.getElementById("replayLegend");
  const valves = document.getElementById("replayValves");
  legend.textContent = ""; valves.textContent = "";
  replay.chipEls = new Map(); replay.valveEls = new Map();
  for (const s of replaySelected()) {
    const colour = REPLAY_COLOURS[replay.colours.get(s.uid)];
    const chip = document.createElement("span");
    chip.className = "replay-chip";
    chip.style.borderLeftColor = colour;
    const nm = document.createElement("span");
    nm.textContent = `${s.name}${s.award ? " ★" : ""}`;
    const pv = document.createElement("span");
    const sc = document.createElement("span");
    const st = document.createElement("span");
    st.className = "chip-state";
    chip.append(nm, pv, sc, st);
    legend.appendChild(chip);
    replay.chipEls.set(s.uid, { pv, sc, st });
    const row = document.createElement("div");
    row.className = "replay-valve-row";
    const vname = document.createElement("span");
    vname.className = "vname";
    vname.textContent = s.name;
    vname.style.color = colour;
    const bar = document.createElement("div");
    bar.className = "mt-bar";
    bar.style.setProperty("--fill", colour);
    const stem = document.createElement("div");
    stem.className = "stem-fill";
    const gap = document.createElement("div");
    gap.className = "stem-gap";
    const cmd = document.createElement("div");
    cmd.className = "cmd-edge";
    bar.append(stem, gap, cmd);
    const vnums = document.createElement("span");
    vnums.className = "vnums";
    row.append(vname, bar, vnums);
    valves.appendChild(row);
    replay.valveEls.set(s.uid, { bar, cmd, vnums });
  }
}
// Selection change: redraw immediately, keep the clock position
// (clamped only if the longest trace was just removed). Colours
// stick to a student while they stay selected.
function setReplaySelection(uids, notice = null) {
  const avail = new Set(replayAvailable().map((s) => s.uid));
  const ordered = replay.students.map((s) => s.uid)
    .filter((uid) => uids.includes(uid) && avail.has(uid))
    .slice(0, REPLAY_MAX);
  replay.selected = new Set(ordered);
  for (const uid of [...replay.colours.keys()])
    if (!replay.selected.has(uid)) replay.colours.delete(uid);
  for (const uid of ordered) {
    if (replay.colours.has(uid)) continue;
    const used = new Set(replay.colours.values());
    replay.colours.set(uid,
      REPLAY_COLOURS.findIndex((_, i) => !used.has(i)));
  }
  replay.notice = notice;
  replay.t = Math.min(replay.t, replayDur());
  syncReplayPicker();
  buildReplayStage();
  updateReplayPanel();
  drawReplay();
}
function drawReplay() {
  if (!replay || !replay.selected.size) return;
  const cv = document.getElementById("replayCanvas");
  const g = cv.getContext("2d");
  const W = cv.width, H = cv.height, L = 46, R = 14, T = 14, B = 30;
  const pw = W - L - R, ph = H - T - B;
  const dur = replayDur();
  const t = Math.min(replay.t, dur);
  const yMax = replay.rec?.activity === "distillation" ? 120 : 100;
  const yMin = replay.rec?.activity === "distillation" ? 60 : 0;
  const X = (v) => L + pw * v / dur,
    Y = (v) => T + ph * (1 - (v - yMin) / (yMax - yMin));
  const sel = replaySelected();
  g.clearRect(0, 0, W, H); g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  g.strokeStyle = "#ddd"; g.fillStyle = "#4d4d4d"; g.font = "12px sans-serif";
  g.lineWidth = 1; g.setLineDash([]);
  for (const v of (yMin ? [60, 75, 90, 105, 120] : [0, 25, 50, 75, 100])) {
    g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke();
    g.fillText(String(v), 14, Y(v) + 4);
  }
  g.fillText("0 s", X(0), H - 8);
  g.fillText(`${Math.round(dur / 2)} s`, X(dur / 2) - 12, H - 8);
  g.fillText(`${Math.round(dur)} s`, X(dur) - 24, H - 8);
  // Common SP (longest selected trace carries the schedule) as a
  // red dashed step, with the ±2% no-charge band shaded.
  const spSrc = sel.reduce((a, s) => s.endT > a.endT ? s : a, sel[0]);
  const spPts = spSrc.trace.filter((p) => p[0] <= t + 1e-9);
  const spCur = replayInterp(spSrc.trace, Math.min(t, spSrc.endT));
  if (spPts.length && spPts.at(-1)[0] < Math.min(t, spSrc.endT))
    spPts.push(spCur);
  if (spPts.length > 1) {
    const stepPath = (val) => {
      g.beginPath();
      spPts.forEach((p, i) => {
        if (!i) g.moveTo(X(p[0]), Y(val(p)));
        else { g.lineTo(X(p[0]), Y(val(spPts[i - 1])));
               g.lineTo(X(p[0]), Y(val(p))); }
      });
    };
    // Band polygon: step along sp+2, back along sp-2 (clipped).
    const bandW = replay.rec?.activity === "distillation" ? 0.5 : 2;
    const bandTop = (p) => Math.min(yMax, p[2] + bandW);
    const bandBot = (p) => Math.max(yMin, p[2] - bandW);
    stepPath(bandTop);
    [...spPts].reverse().forEach((p, i, arr) => {
      g.lineTo(X(p[0]), Y(bandBot(p)));
      const nxt = arr[i + 1];
      if (nxt) g.lineTo(X(nxt[0]), Y(bandBot(p)));
    });
    g.closePath(); g.fillStyle = "rgba(224,1,34,.10)"; g.fill();
    stepPath((p) => p[2]);
    g.strokeStyle = "#e00122"; g.lineWidth = 2; g.setLineDash([7, 5]);
    g.stroke(); g.setLineDash([]);
  }
  // PV traces: each stops at its own end (overflow/finish).
  for (const s of sel) {
    const colour = REPLAY_COLOURS[replay.colours.get(s.uid)];
    const upto = Math.min(t, s.endT);
    const pts = s.trace.filter((p) => p[0] <= upto + 1e-9);
    if (pts.length && pts.at(-1)[0] < upto)
      pts.push(replayInterp(s.trace, upto));
    if (pts.length > 1) {
      g.beginPath();
      pts.forEach((p, i) =>
        i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])));
      g.strokeStyle = colour; g.lineWidth = 2.5; g.lineJoin = "round";
      g.stroke();
    }
    if ((replay.rec?.activity === "blending" ||
         replay.rec?.activity === "distillation") && pts.length > 1) {
      // Second PV dashed in the same colour (cols 3/4).
      g.beginPath();
      pts.forEach((p, i) =>
        i ? g.lineTo(X(p[0]), Y(p[3])) : g.moveTo(X(p[0]), Y(p[3])));
      g.strokeStyle = colour; g.lineWidth = 1.6; g.setLineDash([5, 4]);
      g.stroke(); g.setLineDash([]);
    }
    const cur = t >= s.startT ? replayInterp(s.trace, upto) : null;
    if (cur && t < s.endT) {   // live point
      g.beginPath(); g.arc(X(upto), Y(cur[1]), 4.5, 0, 2 * Math.PI);
      g.fillStyle = colour; g.fill();
      g.strokeStyle = "#fff"; g.lineWidth = 2; g.stroke();
    }
    if (t >= s.endT - 1e-9) {  // end marker at the trace's last point
      const ex = X(s.endT), ey = Y(s.trace.at(-1)[1]);
      if (s.overflowed) {
        for (const [col, w] of [["#fff", 6], [colour, 3]]) {
          g.beginPath();
          g.moveTo(ex - 7, ey - 7); g.lineTo(ex + 7, ey + 7);
          g.moveTo(ex + 7, ey - 7); g.lineTo(ex - 7, ey + 7);
          g.strokeStyle = col; g.lineWidth = w; g.stroke();
        }
      } else if (s.status === "FINISHED") {
        g.beginPath(); g.arc(ex, ey, 5.5, 0, 2 * Math.PI);
        g.fillStyle = colour; g.fill();
        g.strokeStyle = "#fff"; g.lineWidth = 2; g.stroke();
      } else {
        g.beginPath(); g.arc(ex, ey, 5, 0, 2 * Math.PI);
        g.strokeStyle = colour; g.lineWidth = 2.5; g.stroke();
      }
    }
    // Legend chip + valve bar for this student.
    const chip = replay.chipEls.get(s.uid);
    if (chip) {
      chip.pv.textContent = cur
        ? (replay.rec?.activity === "distillation"
            ? `Top ${cur[1].toFixed(1)} °C · Bot ${cur[3].toFixed(1)} °C`
            : replay.rec?.activity === "blending"
            ? `Level ${cur[1].toFixed(1)}% · Temp ${cur[3].toFixed(1)} °C`
            : `PV ${cur[1].toFixed(1)}%`) : "PV —";
      chip.sc.textContent = cur
        ? `score so far ${Math.round(replayScoreSoFar(s.trace, t, replay.rec?.activity))}`
        : "score so far —";
      chip.st.textContent = t >= s.endT - 1e-9
        ? (s.overflowed ? `✕ overflow ${Math.round(s.endT)} s`
           : s.status === "FINISHED" ? "finished" : "trace ended")
        : cur ? "" : "not joined yet";
    }
    const v = replay.valveEls.get(s.uid);
    if (v) {
      if (cur) {
        const stem = Math.max(0, Math.min(100, cur[4]));
        const cmd = Math.max(0, Math.min(100, cur[3]));
        // Cols 3/4 are temperatures for blending/distillation,
        // not valve demand/stem: no valve bar to draw.
        v.bar.style.display = (replay.rec?.activity === "blending" ||
          replay.rec?.activity === "distillation") ? "none" : "";
        MtValve.bar(v.bar, cmd, stem);
        v.cmd.style.display = "";
        v.vnums.textContent = replay.rec?.activity === "distillation"
          ? `Bot ${cur[3].toFixed(0)} °C`
          : replay.rec?.activity === "blending"
          ? `Temp ${cur[3].toFixed(0)} °C` : `OP ${stem.toFixed(0)}%`;
      } else {
        MtValve.bar(v.bar, 0, 0);
        v.cmd.style.display = "none";
        v.vnums.textContent = "OP —";
      }
    }
  }
  // Shared clock cursor.
  g.beginPath(); g.moveTo(X(t), T); g.lineTo(X(t), T + ph);
  g.strokeStyle = "rgba(26,26,26,.35)"; g.lineWidth = 1;
  g.setLineDash([3, 4]); g.stroke(); g.setLineDash([]);
  // Readouts: full detail for one student (as before); a summary
  // line when overlaid, with per-student numbers in the chips.
  const read = document.getElementById("replayReadouts");
  if (sel.length === 1) {
    const s = sel[0];
    const cur = replayInterp(s.trace, Math.min(t, s.endT));
    read.textContent = replay.rec?.activity === "distillation"
      ? `Top ${cur[1].toFixed(1)} °C (SP ${cur[2].toFixed(1)} °C) · ` +
        `Bottom ${cur[3].toFixed(1)} °C (SP ${cur[4].toFixed(1)} °C) · ` +
        `Score so far ${Math.round(replayScoreSoFar(s.trace, t, "distillation"))}`
      : replay.rec?.activity === "blending"
      ? `Level ${cur[1].toFixed(1)}% (SP ${cur[2].toFixed(1)}%) · ` +
        `Temp ${cur[3].toFixed(1)} °C (SP ${cur[4].toFixed(1)} °C) · ` +
        `Score so far ${Math.round(replayScoreSoFar(s.trace, t, "blending"))} (before travel)`
      : `PV ${cur[1].toFixed(1)}% · SP ${cur[2].toFixed(1)}% · ` +
        `Error ${(cur[2] - cur[1]).toFixed(1)}% · ` +
        `OP ${cur[4].toFixed(0)}% · ` +
        `Score so far ${Math.round(replayScoreSoFar(s.trace, t))}`;
  } else {
    read.textContent =
      `SP ${spCur[2].toFixed(1)}% · ${sel.length} PV traces overlaid · ` +
      "live PV and score so far in the chips above";
  }
  document.getElementById("replayClock").textContent =
    `${t.toFixed(1)} / ${dur.toFixed(0)} s`;
  const scrub = document.getElementById("replayScrub");
  if (document.activeElement !== scrub)
    scrub.value = String(Math.round(1000 * t / dur));
  document.getElementById("replayPlay").textContent =
    replay.playing ? "Pause" : "Play";
}
function replayTick(wall) {
  if (!replay?.playing) return;
  const dt = Math.min(0.25, (wall - replay.lastWall) / 1000) * replay.speed;
  replay.lastWall = wall;
  replay.t += dt;
  const dur = replayDur();
  if (replay.t >= dur) { replay.t = dur; replay.playing = false; }
  drawReplay();
  if (replay.playing) replay.raf = requestAnimationFrame(replayTick);
}
// Open one record for replay. Default selection is the top 3 by
// rank among students with traces; focusUid (per-student Replay
// button) opens just that student — or, if they have no trace,
// the picker with a plain note while others remain selectable.
function openReplayRecord(rec, opts = {}) {
  if (replay?.raf) cancelAnimationFrame(replay.raf);
  const students = replayStudents(rec);
  const avail = students.filter((s) => s.trace);
  let selected, notice = null;
  if (opts.focusUid) {
    const focus = students.find((s) => s.uid === opts.focusUid);
    if (focus?.trace) selected = [focus.uid];
    else {
      selected = [];
      if (avail.length && focus)
        notice = `No trace recorded for ${focus.name} in this round — ` +
          "tick a student below to replay them.";
    }
  } else {
    selected = avail.slice(0, 3).map((s) => s.uid);
  }
  replay = { rec, students, selected: new Set(), colours: new Map(),
    t: 0, playing: false, speed: 1, raf: null, lastWall: 0,
    source: opts.source || "round",
    fileHasTraces: !!opts.fileHasTraces, notice: null,
    chipEls: new Map(), valveEls: new Map(), boxEls: new Map() };
  const ends = avail.filter((s) => selected.includes(s.uid))
    .map((s) => s.endT);
  replay.t = ends.length ? Math.max(...ends) : 0;
  const panel = document.getElementById("replayPanel");
  panel.hidden = false;
  document.getElementById("replayPreview").hidden = true;
  document.getElementById("replayRoundRow").hidden =
    !(replay.source === "import" && (importedRecords?.length || 0) > 1);
  for (const b of document.querySelectorAll(".replay-speed"))
    b.setAttribute("aria-pressed", String(+b.dataset.speed === 1));
  buildReplayPicker();
  setReplaySelection(selected, notice ?? opts.notice ?? null);
}
function closeReplay() {
  if (replay?.raf) cancelAnimationFrame(replay.raf);
  replay = null;
  document.getElementById("replayPanel").hidden = true;
}
document.getElementById("replayPlay")?.addEventListener("click", () => {
  if (!replay || !replay.selected.size) return;
  if (!replay.playing && replay.t >= replayDur() - 1e-9)
    replay.t = Math.min(...replaySelected().map((s) => s.startT));
  replay.playing = !replay.playing;
  replay.lastWall = performance.now();
  if (replay.playing) replay.raf = requestAnimationFrame(replayTick);
  drawReplay();
});
document.getElementById("replayRestart")?.addEventListener("click", () => {
  if (!replay || !replay.selected.size) return;
  replay.t = Math.min(...replaySelected().map((s) => s.startT));
  drawReplay();
});
document.getElementById("replayClose")?.addEventListener("click", closeReplay);
document.getElementById("replayScrub")?.addEventListener("input", (e) => {
  if (!replay || !replay.selected.size) return;
  replay.t = replayDur() * (+e.target.value) / 1000;
  drawReplay();
});
for (const b of document.querySelectorAll?.(".replay-speed") || [])
  b.onclick = () => {
    if (!replay) return;
    replay.speed = +b.dataset.speed;
    for (const x of document.querySelectorAll(".replay-speed"))
      x.setAttribute("aria-pressed", String(x === b));
  };
document.getElementById("replayTop3")?.addEventListener("click", () => {
  if (replay) setReplaySelection(
    replayAvailable().slice(0, 3).map((s) => s.uid));
});
document.getElementById("replayAwardWinners")?.addEventListener("click",
  () => {
    if (!replay) return;
    const winners = replayAvailable().filter((s) => s.award)
      .slice(0, REPLAY_MAX).map((s) => s.uid);
    if (winners.length) setReplaySelection(winners);
    else setReplaySelection([...replay.selected],
      "No award winners with traces in this round.");
  });
document.getElementById("replayClear")?.addEventListener("click", () => {
  if (replay) setReplaySelection([]);
});
// Import an exported JSON for offline replay: the round picker
// chooses among the file's records, the student picker then works
// exactly as for a live round (default top 3).
function openReplayImport(payload, fileName) {
  const records = Object.entries(payload || {})
    .filter(([k, r]) => k !== "_pendingSnapshot" && r &&
      typeof r === "object" && r.students)
    .map(([roundId, r]) => ({ roundId, ...r }));
  if (payload?._pendingSnapshot?.record)
    records.push({ ...payload._pendingSnapshot.record,
      roundId: payload._pendingSnapshot.roundId, pending: true });
  if (!records.length)
    throw new Error("No results records in that file — export " +
      "Results (JSON) from Awards and open that file.");
  records.sort((a, b) => (+b.endedAt || 0) - (+a.endedAt || 0));
  importedRecords = records;
  const fileHasTraces = records.some((rec) =>
    Object.values(rec.traces || {}).some((tr) => cleanTrace(tr)));
  const sel = document.getElementById("replayRound");
  sel.textContent = "";
  for (const rec of records) {
    const o = document.createElement("option");
    o.value = rec.roundId;
    o.textContent = replayRoundTitle(rec) +
      (rec.pending ? " (pending)" : "") +
      (Object.values(rec.traces || {}).some((tr) => cleanTrace(tr))
        ? "" : " · no traces");
    sel.appendChild(o);
  }
  sel.onchange = () => {
    const rec = importedRecords.find((r) => r.roundId === sel.value);
    if (rec) openReplayRecord(rec, { source: "import", fileHasTraces });
  };
  // Preview before playing (2026-12-28 user request): file name,
  // rounds found with students + traces yes/no per round; teacher
  // picks a round, then Replay (top-3 default + picker as usual).
  if (replay?.raf) cancelAnimationFrame(replay.raf);
  replay = null;
  const panel = document.getElementById("replayPanel");
  panel.hidden = false;
  document.getElementById("replayTitle").textContent =
    "Replay file preview";
  document.getElementById("replayRoundRow").hidden = true;
  document.getElementById("replayPicker").hidden = true;
  document.getElementById("replayStage").hidden = true;
  const traced = records.filter((rec) =>
    Object.values(rec.traces || {}).some((tr) => cleanTrace(tr)));
  document.getElementById("replayMsg").textContent =
    `${fileName || "Exported results file"} — ${records.length} ` +
    `round${records.length === 1 ? "" : "s"} found, ` +
    `${traced.length} with replay traces.` +
    (fileHasTraces ? " Pick a round to replay."
      : " No trace recorded in this file — these rounds were " +
        "recorded before replay traces were switched on, so " +
        "there's nothing to play back. Rounds recorded from " +
        "now on include traces.");
  const prev = document.getElementById("replayPreview");
  prev.textContent = "";
  prev.hidden = false;
  for (const rec of records) {
    const nStudents = Object.keys(rec.students || {}).length;
    const nTraces = Object.values(rec.traces || {})
      .filter((tr) => cleanTrace(tr)).length;
    const row = document.createElement("div");
    row.className = "replay-preview-row";
    const label = document.createElement("span");
    label.className = "grow";
    label.textContent = `${replayRoundTitle(rec)}` +
      (rec.pending ? " (pending)" : "") +
      (rec.endedAt ? ` · ended ${new Date(rec.endedAt)
        .toLocaleString([], { dateStyle: "medium",
          timeStyle: "short" })}` : "") +
      ` · ${nStudents} student${nStudents === 1 ? "" : "s"}` +
      (nTraces ? ` · traces: yes (${nTraces})` : " · traces: no");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.type = "button";
    btn.textContent = "Replay";
    btn.dataset.roundId = rec.roundId;
    if (!nTraces) {
      btn.disabled = true;
      btn.title = "No traces recorded for this round";
    }
    btn.onclick = () => {
      sel.value = rec.roundId;
      openReplayRecord(rec, { source: "import", fileHasTraces });
    };
    row.append(label, btn);
    prev.appendChild(row);
  }
}

// CSV export: one row per student per recorded round, for
// Excel/Sheets standings checks and class analysis. Quoting is
// RFC 4180: quote when the cell contains comma/quote/newline,
// double embedded quotes.
const csvCell = (v) => {
  const t = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
};
const CSV_HEADER = ["student","code","unit","round","status","score",
  "error_area_pct_s","raw_iae_pct_s","survived_s","settle_s",
  "overshoot_pct","peak_pct","valve_travel_pct","awards",
  "superseded","partial","pending","ended_at",
  "sub_top","sub_bot","trip_cause","matrix_source","matrix_error"];
function buildResultsCsv(records, latestIds) {
  const awardNamesFor = (rec) => ({ winner: "Round Winner",
    fastestSettle: rec.activity === "disturbance-rejection"
      ? "Fastest Recovery" : "Fastest Settle",
    leastOvershoot: "Least Overshoot",
    smoothestValve: "Smoothest Valve", bestRecovery: "Best Recovery",
    bothLoops: "Both Loops", smoothestValves: "Smoothest Valves",
    bothEnds: "Both Ends", closestMatrix: "Closest Matrix",
    bestDecoupler: "Best Decoupler" });
  const lines = [CSV_HEADER.join(",")];
  for (const rec of records) {
    for (const [uid, r] of Object.entries(rec.students || {})) {
      const won = Object.entries(awardNamesFor(rec))
        .filter(([k]) => rec.awards?.[k] &&
          (rec.awards[k].uid === uid ||
           (rec.awards[k].name === r.name && rec.awards[k].code === r.code)))
        .map(([, label]) => label).join("; ");
      const is300 = rec.activity === "distillation";
      lines.push([r.name, r.code, activityLabel(rec.activity), rec.heat,
        r.status, is300 ? (r.total ?? "") : r.score, r.softIae,
        is300 ? r.rawIaeSum : r.iae, is300 ? r.survivedS : r.survived,
        is300 ? (r.settleS ?? "") : r.settleTime, r.overshoot,
        is300 ? r.peakBot : r.peakLevel,
        is300 ? r.travelPct : r.valveTravel, won,
        latestIds.has(rec.roundId) ? "" : "superseded",
        rec.partial ? "partial" : rec.practice ? "practice" : "",
        rec.pending ? "pending" : "",
        rec.endedAt ? new Date(rec.endedAt).toISOString() : "",
        r.subTop ?? "", r.subBot ?? "", r.tripCause ?? "",
        r.matrixSource ?? "", r.matrixError ?? "",
      ].map(csvCell).join(","));
    }
  }
  return lines.join("\r\n") + "\r\n";
}
async function exportResults(format = "json") {
  if (PROJECTOR) return;   // read-only wall
  if (!beginConsoleAction("Export")) return;
  try {
  clearActionError();
  // Round 21: fresh read before serializing. The local
  // resultsRecords map can be empty/stale (listener not yet
  // delivered, offline), and an export that looks successful but
  // omits heats is worse than an error — a Reset trusting that
  // file would delete the omitted records. Test mode has no
  // database; its records are local by construction.
  let payload;
  if (TEST) {
    payload = Object.fromEntries(resultsRecords);
  } else {
    if (consoleConnected === false) throw Object.assign(new Error(
      "Export NOT done: this console is OFFLINE, so the results " +
      "cannot be read fresh. Nothing was downloaded — reconnect " +
      "and export again."), { notSent: true });
    const snap = await timedGet(`rooms/${room}/results`,
      "Export results read");
    payload = snap.val() || {};
    // Heal the local map from the fresh read so the Awards view
    // and this export cannot disagree.
    resultsRecords.clear();
    for (const [roundId, rec] of Object.entries(payload)) {
      if (rec && typeof rec === "object") {
        resultsRecords.set(roundId, { ...rec, roundId });
      }
    }
    renderAwards();
  }
  const pending = pendingExportEntry();
  const recordCount = Object.keys(payload).length;
  const emptyExport = !recordCount && !pending;
  if (pending) payload._pendingSnapshot = pending;
  let blob, filename;
  if (format === "csv") {
    const records = Object.entries(payload)
      .filter(([k, rec]) => k !== "_pendingSnapshot" && rec &&
        typeof rec === "object")
      .map(([roundId, rec]) => ({ roundId, ...rec }))
      .sort((a, b) => (+a.endedAt || 0) - (+b.endedAt || 0));
    if (pending) records.push({ ...pending.record,
      roundId: pending.roundId, pending: true });
    const latestIds = new Set(latestRecords().map((r) => r.roundId));
    blob = new Blob(["\ufeff" + buildResultsCsv(records, latestIds)],
      { type: "text/csv;charset=utf-8" });
    filename = `moeterm-${room}-results.csv`;
  } else {
    blob = new Blob([JSON.stringify(payload, null, 2)],
      { type: "application/json" });
    filename = `moeterm-${room}-results.json`;
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), {
    href: url, download: filename,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  if (emptyExport) {
    showUndoBar(
      "Exported an empty file: no results records were found " +
      "for this room.", null);
  }
  } catch (err) {
    // A failed fresh read downloads nothing and says so; never
    // fall back to serializing the possibly-stale local map.
    showActionError(err?.notSent ? err : Object.assign(new Error(
      `Export failed (${err?.code || err?.message || err}): the ` +
      "results could not be read fresh, so nothing was " +
      "downloaded. Check the connection and export again."),
      { notSent: true }));
  } finally { endConsoleAction("Export"); }
}

// Clicking a Live Board card opens that student's detail above
// the wall; Close dismisses it. Plain language throughout
// (2026-12-28): every shown field gets an English label and a
// one-line explanation, the score calculation is spelled out
// with the student's own numbers, and internal fields (ids,
// round ids, timestamps, join timing) are hidden rather than
// shown cryptically.
const DETAIL_FIELDS = [
  ["status", "Status", "",
    "Where this student is in the round right now."],
  ["score", "Score", "points",
    "Points left out of 1000 — see “How the score works” above."],
  ["softIae", "Error area", "%·s",
    "How far outside the ±2% band the level was, added up over time. This is what the score charges for."],
  ["iae", "Raw error area", "%·s",
    "Total distance from target over time, counting even inside the ±2% band. Shown for interest — the score does not charge for this one."],
  ["level", "Level now (PV)", "%",
    "PV means “process value”: the tank level right now. 100% is the rim — touching it overflows."],
  ["pv", "Level now (PV)", "%",
    "PV means “process value”: the tank level right now. 100% is the rim — touching it overflows."],
  ["sp", "Target level (SP)", "%",
    "SP means “setpoint”: the level you are being asked to hold."],
  ["valveCmd", "Valve asked for (demand)", "% open",
    "Where the slider/controller told the feed valve to go. A real valve takes a few seconds to get there."],
  ["valve", "Valve actually at (stem)", "% open",
    "Where the feed valve really is right now. It chases the demand — that delay is actuator lag."],
  ["peakLevel", "Highest level reached", "%",
    "The closest this tank came to the rim (100%) during the round."],
  ["overshoot", "Overshoot", "%",
    "How far past the target the level went after a target change."],
  ["settleTime", "Settle time", "s",
    "Seconds after the last target change to get inside the ±2% band and stay there."],
  ["survived", "Time survived", "s",
    "How long the tank lasted before overflowing (the full round if it never did)."],
  ["valveTravel", "Valve travel", "%",
    "Total valve movement added up. Lots of travel means lots of fiddling; smooth hands move it less."],
  ["recoveryPeak", "Best recovery peak", "%",
    "The highest level this student climbed to and still brought back under control."],
  ["finalError", "Final error", "%",
    "Level minus target at the end: positive means finishing above target, negative below."],
  ["heat", "Round", "",
    "Which round of the activity this report is from."],
  ["kc", "K_c (proportional gain)", "",
    "How hard the PI controller pushes for each % of error. Bigger K_c = stronger push, but too big oscillates."],
  ["tauI", "τ_I (seconds per repeat)", "s",
    "How fast the PI controller's integral action repeats its push. Smaller = faster repeat."],
  ["bestScore", "Best combined score", "points",
    "Best total across the setpoint and disturbance tests so far."],
  ["scoreStep", "Setpoint-test score", "points",
    "Score on the test where the target level changes."],
  ["scoreDist", "Disturbance-test score", "points",
    "Score on the test where the drain changes and the target stays put."],
  ["submitted", "Submitted", "",
    "Whether this student has submitted their best tuning."],
  ["total", "Score (both ends)", "points",
    "Top subscore + bottom subscore, 500 points per end."],
  ["subTop", "Top subscore", "/ 500",
    "500 minus 3.2 per °C·s the top temperature sat beyond ±0.5 °C of target."],
  ["subBot", "Bottom subscore", "/ 500",
    "500 minus 3.2 per °C·s the bottom temperature sat beyond ±0.5 °C of target."],
  ["pvTop", "Top temperature", "°C",
    "Trip if it goes over 82 °C."],
  ["pvBot", "Bottom temperature", "°C",
    "Trip if it falls under 98 °C or goes over 112 °C."],
  ["spTop", "Top target (SP)", "°C", "Where the top temperature is asked to sit."],
  ["spBot", "Bottom target (SP)", "°C", "Where the bottom temperature is asked to sit."],
  ["loadPct", "Column load", "% of flood",
    "Outside 30–100% for 5 s trips the column (weeping / flooding)."],
  ["demR", "Reflux demand", "% open", "Where the reflux valve was told to go."],
  ["stemR", "Reflux valve (actual)", "% open", "Where the reflux valve really is."],
  ["demS", "Steam demand", "% open", "Where the steam valve was told to go."],
  ["stemS", "Steam valve (actual)", "% open", "Where the steam valve really is."],
  ["tripCause", "Trip cause", "", "Why this student's round ended."],
  ["matrixSource", "Matrix source", "",
    "MEASURED = their own step test; PARTIAL = one test measured; FALLBACK = did not measure."],
  ["matrixError", "Matrix error", "",
    "Relative error of the entered gain matrix; lower is closer."],
];
const DETAIL_STATUS = {
  STANDBY: "Waiting to start", COUNTDOWN: "Countdown — about to start",
  RUNNING: "Playing now", FINISHED: "Finished the round",
  OVERFLOW: "Overflowed — round over for this student",
  FAILED: "Tripped — round over for this student",
  ENDED: "Round ended",
};
function showCardDetail(uid) {
  const box = document.getElementById("cardDetail");
  const r = roster.get(uid);
  const s = students.get(uid);
  if (!r || !box) return;
  // Remember the opener so Close can return focus to the card's
  // Details button instead of dropping it on <body> (round 10).
  const opener = document.activeElement;
  box.textContent = "";
  const h = document.createElement("h3");
  h.textContent = wallView() ? r.name
    : `${r.name} · ${displayCode(r.code)}`;
  const data = (s && s.data && typeof s.data === "object") ? s.data : {};
  // Score explanation box, with this student's numbers plugged in.
  const scorebox = document.createElement("div");
  scorebox.className = "scorebox";
  const sh = document.createElement("h4");
  sh.textContent = "How the score works";
  scorebox.appendChild(sh);
  const para = (text, cls) => {
    const p = document.createElement("p");
    if (cls) p.className = cls;
    p.textContent = text;
    scorebox.appendChild(p);
  };
  if (s.activity === "distillation") {
    para("500 points per end. While a temperature is inside " +
      "±0.5 °C of its target (SP), that end loses nothing.");
    para("Outside the band, that end loses 3.2 points for each " +
      "°C beyond the band, per second. Top + bottom = total.");
    if (Number.isFinite(+data.subTop) && Number.isFinite(+data.subBot))
      para(`This student: top ${(+data.subTop).toFixed(0)}/500 + ` +
        `bottom ${(+data.subBot).toFixed(0)}/500` +
        (data.status === "FAILED" ? " at trip — no total."
          : ` = ${((+data.subTop) + (+data.subBot)).toFixed(0)} points.`),
        "worked");
  } else {
  para("You start with 1000 points. While the level is inside the " +
    "band ±2% of the target (SP), you lose nothing.");
  para("Every second outside the band, you lose 1.7 points for " +
    "each % you are beyond the band. Example: 12% from target is " +
    "10% beyond the band, so that second costs 17 points.");
  para("Error area is the total of (distance beyond the band × " +
    "seconds) over the whole round, in %·s. " +
    "Score = 1000 − 1.7 × error area, never below 0.");
  const soft = +data.softIae;
  if (Number.isFinite(soft)) {
    const calc = Math.max(0, 1000 - 1.7 * soft);
    para(`This student: error area ${soft.toFixed(1)} %·s → ` +
      `1000 − 1.7 × ${soft.toFixed(1)} = ${calc.toFixed(1)} points.`, "worked");
  }
  if (data.status === "OVERFLOW") {
    para("This tank overflowed, so the score froze at that moment " +
      "and stopped changing. Overflowed students rank below " +
      "everyone who finished, ordered by how long they survived.", "worked");
  }
  }
  const fields = document.createElement("div");
  fields.className = "fields";
  let shownCount = 0;
  for (const [k, label, unit, explain] of DETAIL_FIELDS) {
    if (data[k] === undefined ||
        !["number", "string", "boolean"].includes(typeof data[k])) continue;
    if (k === "pv" && data.level !== undefined) continue; // same thing
    shownCount++;
    const item = document.createElement("div");
    item.className = "field";
    const lab = document.createElement("span");
    lab.className = "flabel";
    lab.textContent = k === "score" && data.status === "OVERFLOW"
      ? "Score (frozen at overflow): " : `${label}: `;
    const val = document.createElement("span");
    val.className = "fvalue";
    let v = data[k];
    if (k === "status") v = DETAIL_STATUS[v] || v;
    else if (k === "settleTime" && +v < 0) v = "never settled";
    else if (k === "recoveryPeak" && +v < 0) v = "none yet";
    else if (typeof v === "boolean") v = v ? "yes" : "no";
    else v = fmt(v) + (unit ? ` ${unit}` : "");
    val.textContent = v;
    const ex = document.createElement("span");
    ex.className = "fexplain";
    ex.textContent = explain;
    item.append(lab, val, ex);
    fields.appendChild(item);
  }
  if (Number.isFinite(+s?.t)) {
    shownCount++;
    const item = document.createElement("div");
    item.className = "field";
    const lab = document.createElement("span");
    lab.className = "flabel"; lab.textContent = "Time into round: ";
    const val = document.createElement("span");
    val.className = "fvalue"; val.textContent = `${fmt(+s.t)} s`;
    const ex = document.createElement("span");
    ex.className = "fexplain";
    ex.textContent = "Seconds since this round started when the last report came in.";
    item.append(lab, val, ex);
    fields.appendChild(item);
  }
  if (!shownCount) {
    const d = document.createElement("span");
    d.textContent = "No report data yet.";
    fields.appendChild(d);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  close.onclick = () => {
    box.hidden = true;
    if (opener && document.contains(opener)) {
      opener.focus({ preventScroll: true });
    }
  };
  box.append(h, scorebox, fields, close);
  box.hidden = false;
  // The detail sits above the wall; opened from a card far down
  // the grid it was off-screen with focus left on the card, so a
  // keyboard/SR user got no sign anything happened (round 10).
  close.focus({ preventScroll: true });
}

function revealActionLine(el) {
  // Round 47: the line sits above the view tabs; an action taken
  // from Activities/Awards far down the page failed silently
  // off-screen. Scroll it into view and focus it (tabindex=-1)
  // so keyboard/SR users land on the message too.
  el.focus({ preventScroll: true });
}
function showListenerError(err) {
  const el = document.getElementById("actionError");
  el.classList.add("error");
  el.textContent =
    `Live updates interrupted (${err?.code || err?.message || err}). Reload this page to reconnect.`;
  revealActionLine(el);
}
function showActionError(err) {
  // Honest: a timed-out/failed write may or may not have landed.
  // Never claim "nothing was changed" — the teacher must check the
  // visible state (joining pill, round state, roster) before retrying.
  // Local refusals carry notSent (localRefusal) and print verbatim.
  const el = document.getElementById("actionError");
  el.classList.add("error");
  el.textContent = err?.notSent
    ? err.message
    : `Action failed (${err?.code || err?.message || err}). It may or ` +
      `may not have landed — check the current state before retrying.`;
  revealActionLine(el);
}
// Success/information on the same line, NOT styled as an error
// (round 47: countdown reissued, record kept, room reset read as
// failures in red bold).
function showActionNotice(msg) {
  const el = document.getElementById("actionError");
  el.classList.remove("error");
  el.textContent = msg;
  revealActionLine(el);
}
function clearActionError() {
  const el = document.getElementById("actionError");
  el.classList.add("error");
  el.textContent = "";
}

// MT-003: actions during a live heat or with a pending snapshot
// execute immediately; this names the context and consequence in
// the Undo/staged bar instead of gating on a two-step prompt.
function heatContextNote(action, consequence) {
  const live = ["countdown", "running", ...PI_PHASES]
    .includes(roundState());
  if (!live && !pendingSnapshot) return "";
  const what = pendingSnapshot
    ? "a results snapshot is pending (not yet recorded)"
    : `a round is ${roundState()} ` +
      `(${activityLabel(config.activeActivity)} ` +
      `Round ${config.heat ?? "—"})`;
  return ` ${action} while ${what}: ${consequence}`;
}

const setJoining = (mode, admitSlots) => withConsoleAction("Joining change", () => setJoiningInner(mode, admitSlots));
async function setJoiningInner(mode, admitSlots = 0) {
  if (PROJECTOR) return;   // round 48: read-only wall, JS guard
  if (!consoleStateLoaded()) {   // round 27: guards need real state
    showActionError(consoleStateGateError("Joining change"));
    renderJoinState();
    return;
  }
  if (mode === "admit-one" && (config.joining || "closed") === "open") {
    // Round 25: never downgrade open joining to one slot. The
    // button is disabled in open mode; this guards a stale click
    // or a second console racing the mode change.
    const err = new Error(
      "Admit one NOT applied: joining is already open, and " +
      "admitting one would close it to a single slot. Lock the " +
      "roster first if that is really intended.");
    err.notSent = true;
    showActionError(err);
    renderJoinState();
    return;
  }
  if (mode !== "closed" && roster.size >= ROSTER_CAP) {
    showActionError(localRefusal(
      `Joining NOT opened: roster is at the ${ROSTER_CAP}-student cap. ` +
      `Delete stale registrations first.`));
    return;
  }
  const priorJoining = config.joining || "closed";
  const priorSlots = config.admitSlots || 0;
  const heatNote = mode !== "closed"
    ? heatContextNote(
        mode === "open" ? "Opened joining" : "Admitted one student",
        "new registrations during a round join the schedule late " +
        "(retroactive error charge, award-ineligible after 10 s) " +
        "and change the roster the snapshot will use.")
    : "";
  const offerJoiningUndo = () => {
    if (mode === priorJoining && admitSlots === priorSlots) return;
    showUndoBar(
      `Joining is now ${mode === "open" ? "open" :
        mode === "admit-one" ? "admitting one student" : "closed"}.` +
      heatNote +
      (mode === "open"
        ? " Undo restores the prior joining state; the room " +
          "epoch advance is not undone."
        : ""),
      async () => {
        if (TEST) {
          config.joining = priorJoining;
          config.admitSlots = priorSlots;
          renderJoinState();
        } else {
          await timedUpdate(`rooms/${room}/config`,
            { joining: priorJoining, admitSlots: priorSlots },
            "Joining undo");
        }
        showActionNotice("Joining change undone.");
      });
  };
  if (TEST) {   // local only: move the pill, touch nothing else
    config.joining = mode; config.admitSlots = admitSlots;
    renderJoinState();
    offerJoiningUndo();
    return;
  }
  clearActionError();
  try {
    // Open joining is a session boundary (round 50): advance the
    // room epoch so any destructive write queued from before the
    // reopening is epoch-rejected instead of landing on the new
    // registrations. Fresh read so the bump is above the stored
    // epoch even if this window's config is stale.
    const patch = { joining: mode, admitSlots };
    if (mode === "open") {
      const cfg = (await timedGet(`rooms/${room}/config`,
        "Config re-read")).val() || {};
      patch.roomEpoch = nextEpoch(cfg);
    }
    await timedUpdate(`rooms/${room}/config`, patch, "Joining write");
    offerJoiningUndo();
  } catch (err) { showActionError(err); }
}
document.getElementById("openBtn").onclick = () => setJoining("open");
document.getElementById("admitBtn").onclick = () => setJoining("admit-one", 1);
document.getElementById("lockBtn").onclick = () => setJoining("closed", 0);

// Round 32: recorded results are immutable snapshots (A17) —
// deleting or renaming a roster entry never rewrites them, and a
// pending snapshot may already have landed (Retry then discharges
// the stored record unchanged). Both Undo bars must say so, with
// the only remedies named: void the heat, or supersede it with a
// scored re-run. Returns "" when nothing is recorded/pending for
// this student, so ordinary roll-call edits stay one-click.
function recordedResultsNote(uid, action) {
  const recorded = [...resultsRecords.values()]
    .filter((rec) => rec && rec.students && rec.students[uid]).length;
  const pendingIn = !!(pendingSnapshot?.record?.students?.[uid]);
  const parts = [];
  if (recorded) {
    parts.push(
      `${recorded} recorded round(s) already include this student. ` +
      `${action} does NOT change those recorded results, awards, ` +
      `or standings — they keep ` +
      (action === "Renaming" ? "the old name" : "this student") +
      `. To ` + (action === "Renaming" ? "correct" : "remove") +
      ` them there, void that round or re-run it as a scored round ` +
      `that supersedes it.`);
  }
  if (pendingIn) {
    parts.push(
      `A results snapshot is pending (round ` +
      `${pendingSnapshot.roundId}) and includes this student. ` +
      `${action} does NOT by itself ` +
      (action === "Renaming"
        ? "change the name in that pending snapshot"
        : "remove them from that pending snapshot") +
      ` — if the record already landed, or Retry records the ` +
      `stored snapshot, it stands as built. Void the pending ` +
      `snapshot/round (or supersede it with a scored re-run) to ` +
      (action === "Renaming" ? "correct it." : "remove them."));
  }
  return parts.length ? "\n\n" + parts.join("\n\n") : "";
}

const deleteStudent = (uid) => withConsoleAction("Delete student", () => deleteStudentInner(uid));
async function deleteStudentInner(uid) {
  if (PROJECTOR) return;   // roll call on the wall is read-only
  if (renameSaving.has(uid)) {
    showActionError(localRefusal(
      "a rename for this student is still saving — wait for it " +
      "to finish before deleting"));
    return;
  }
  const heatNote = heatContextNote("Deleted a student",
    "their reporting stops immediately and they cannot rejoin " +
    "unless admitted. " +
    (pendingSnapshot
      ? "Deleting does NOT by itself remove them from the " +
        "pending snapshot or any recorded results."
      : "They will be excluded from the snapshot of this round."));
  if (TEST) {   // local only: remove the fake student and re-render
    const r = roster.get(uid);
    if (!r) return;
    const saved = { roster: { ...r },
      student: students.get(uid) || null,
      history: history[uid] || null,
      spark: sparkChoice.get(uid) || null,
      note: recordedResultsNote(uid, "Deleting") };
    roster.delete(uid); students.delete(uid);
    delete history[uid]; sparkChoice.delete(uid);
    render();
    showUndoBar(
      `Deleted “${r.name}” (${displayCode(r.code)}) from the ` +
      `roster. Their reporting stops immediately and they ` +
      `cannot rejoin unless you admit them.` + heatNote +
      saved.note,
      async () => {
        roster.set(uid, saved.roster);
        if (saved.student) students.set(uid, saved.student);
        if (saved.history) history[uid] = saved.history;
        if (saved.spark) sparkChoice.set(uid, saved.spark);
        render();
        showActionNotice(`Delete undone: ${r.name} is back.`);
      });
    return;
  }
  // Fresh server reads, not the local map: the map is only as
  // fresh as the last roster event in THIS window, and a rename
  // committed from another window changes the binding paths.
  // Deleting by a stale normalized name would orphan the live
  // binding permanently. The same reads snapshot everything Undo
  // must restore (entry, bindings, report, history).
  let entry = null, savedStudent = null, savedHistory = null;
  try {
    const [rosterSnap, studentSnap, historySnap] = await Promise.all([
      timedGet(`rooms/${room}/roster/${uid}`, "Roster read"),
      timedGet(`rooms/${room}/students/${uid}`, "Report read"),
      timedGet(`rooms/${room}/history/${uid}`, "History read")]);
    entry = rosterSnap.val();
    savedStudent = studentSnap.val();
    savedHistory = historySnap.val();
  } catch (err) { showActionError(err); return; }
  if (!entry) { roster.delete(uid); render(); return; }
  const r = { uid, ...entry };
  const note = recordedResultsNote(uid, "Deleting");
  let epoch = 0;
  try {
    epoch = await freshRoomEpoch();   // round 50 epoch guard
  } catch (err) { showActionError(err); return; }
  clearActionError();
  try {
    await timedGuardedRootUpdate({
      [`rooms/${room}/config/roomEpoch`]: epoch,
      [`rooms/${room}/roster/${r.uid}`]: null,
      [`rooms/${room}/names/${r.normalized}`]: null,
      [`rooms/${room}/codes/${r.code}`]: null,
      [`rooms/${room}/students/${r.uid}`]: null,
      [`rooms/${room}/history/${r.uid}`]: null,
    }, "Delete student");
    roster.delete(r.uid); students.delete(r.uid);
    delete history[r.uid]; sparkChoice.delete(r.uid);
    saveHistoryCache();
    render();
    showUndoBar(
      `Deleted “${r.name}” (${displayCode(r.code)}) from the ` +
      `roster. Their reporting stops immediately and they ` +
      `cannot rejoin unless you admit them.` + heatNote + note,
      async () => {
        const restoreEpoch = await freshRoomEpoch();
        const paths = {
          [`rooms/${room}/config/roomEpoch`]: restoreEpoch,
          [`rooms/${room}/roster/${r.uid}`]: entry,
          [`rooms/${room}/names/${r.normalized}`]: r.uid,
          [`rooms/${room}/codes/${r.code}`]: r.uid,
        };
        if (savedStudent)
          paths[`rooms/${room}/students/${r.uid}`] = savedStudent;
        if (savedHistory)
          paths[`rooms/${room}/history/${r.uid}`] = savedHistory;
        await timedGuardedRootUpdate(paths, "Undo delete student");
        roster.set(r.uid, entry);
        if (savedStudent) students.set(r.uid, savedStudent);
        render();
        showActionNotice(`Delete undone: ${r.name} is back.`);
      });
  } catch (err) { showActionError(err); }
}

// Rename (round 14): inline editor, NO console-action lock and no
// native blocking dialogs. A prompt blocked the whole page — the
// auto-end timer included — for as long as the teacher left it
// open, and the lock then kept auto-end retrying behind the rename
// write. Now the editor is ordinary DOM: auto-end proceeds while
// it is open, and a rename save proceeds while auto-end runs (the
// snapshot reads name/code from the roster map at build time, so
// either ordering records a coherent name). Validation errors go
// to the action-error line, never a blocking dialog.
function renameRow(uid) {
  return document.querySelector(`.roster-row[data-uid="${uid}"]`);
}
function openRenameEditor(uid) {
  if (PROJECTOR) return;   // roll call on the wall is read-only
  const r = roster.get(uid);
  if (!r) return;
  renameEditing.add(uid);
  renderRoster();
  const input = renameRow(uid)?.querySelector('[data-act="rename-input"]');
  if (input) { input.value = r.name; input.focus(); input.select(); }
}
function closeRenameEditor(uid) {
  renameEditing.delete(uid);
  renderRoster();
}
async function saveRename(uid) {
  if (PROJECTOR || renameSaving.has(uid)) return;
  const input = renameRow(uid)?.querySelector('[data-act="rename-input"]');
  const next = cleanName(input?.value || "");
  const current = roster.get(uid);
  if (!next || next === current?.name) { closeRenameEditor(uid); return; }
  if (!validName(next)) {
    showActionError(localRefusal(
      "Rename not saved: use 2–24 characters — letters, numbers, " +
      "spaces, periods, hyphens, or apostrophes."));
    input?.focus();
    return;
  }
  const resultsNote = recordedResultsNote(uid, "Renaming");
  const priorName = current.name;
  renameSaving.add(uid);
  try {
    if (await renameStudentInner(uid, next)) {
      closeRenameEditor(uid);
      showUndoBar(
        `Renamed “${priorName}” to “${next}”.` + resultsNote,
        async () => {
          renameSaving.add(uid);
          try {
            if (await renameStudentInner(uid, priorName))
              showActionNotice("Rename undone.");
          } finally { renameSaving.delete(uid); }
        });
    }
  } finally {
    renameSaving.delete(uid);
  }
}
async function renameStudentInner(uid, next) {
  if (TEST) {   // local only: rename the fake student in place
    const r = roster.get(uid);
    if (!r) return false;
    const normalized = normalizeName(next);
    if ([...roster.values()].some((x) => x.normalized === normalized && x !== r)) {
      showActionError(localRefusal(`Rename not saved: “${next}” has been taken. Choose another name.`));
      return false;
    }
    roster.set(uid, { ...r, name: next, normalized });
    const s = students.get(uid);
    if (s) s.name = next;
    render();
    return true;
  }
  // Fresh server read, for the same reason as deleteStudent: the
  // update below is built from the entry's CURRENT normalized name,
  // and a stale one orphans the live binding.
  let entry = null;
  try {
    const snap = await timedGet(`rooms/${room}/roster/${uid}`, "Roster read");
    entry = snap.val();
  } catch (err) { showActionError(err); return false; }
  if (!entry) { roster.delete(uid); render(); return false; }
  const r = { uid, ...entry };
  const normalized = normalizeName(next);
  clearActionError();
  try {
    if (normalized !== r.normalized) {
      const taken = await timedGet(`rooms/${room}/names/${normalized}`, "Name check");
      if (taken.exists() && taken.val() !== r.uid) {
        showActionError(localRefusal(`Rename not saved: “${next}” has been taken. Choose another name.`));
        return false;
      }
    }
    // Re-read once more immediately before the update: the awaits
    // above reopen the staleness window this function exists to
    // close. If the entry moved meanwhile, rebuild from the fresh
    // values (or stop if the name was changed to the same target).
    const again = (await timedGet(`rooms/${room}/roster/${r.uid}`, "Roster read")).val();
    if (!again) { roster.delete(r.uid); render(); return false; }
    if (again.normalized !== r.normalized) {
      if (again.normalized === normalized) return true;   // already renamed there
      r.name = again.name; r.normalized = again.normalized; r.code = again.code;
    }
    if (["Delete student", "Reset room"].includes(consoleActionInFlight)) {
      showActionError(localRefusal(
        `Rename not saved: ${consoleActionInFlight} is in progress — ` +
        `save the rename again when it finishes`));
      return false;
    }
    const epoch = await freshRoomEpoch();   // round 50 epoch guard
    await timedGuardedRootUpdate({
      [`rooms/${room}/config/roomEpoch`]: epoch,
      [`rooms/${room}/names/${r.normalized}`]: null,
      [`rooms/${room}/names/${normalized}`]: r.uid,
      [`rooms/${room}/roster/${r.uid}/name`]: next,
      [`rooms/${room}/roster/${r.uid}/normalized`]: normalized,
    }, "Rename student");
    // Reflect the rename locally at once; the roster event verifies it.
    roster.set(r.uid, { ...entry, name: next, normalized });
    render();
    return true;
  } catch (err) { showActionError(err); return false; }
}

// Leftover live round on console load (A2): warn, and never
// auto-snapshot an already-overdue round without the teacher's
// explicit adoption — the class that ran it may be gone.
function checkLeftoverRound() {
  if (PROJECTOR || !registryLoaded) return;
  // Re-evaluate once the server offset lands (round 8): the first
  // config delivery can precede the offset, and judging "overdue"
  // on the raw laptop clock can hold (or fail to hold) a round
  // wrongly. A banner the teacher already dismissed for this round
  // is not resurrected.
  if (leftoverChecked && leftoverOffsetChecked) return;
  if (leftoverChecked && !serverOffsetKnown) return;
  leftoverChecked = true;
  if (serverOffsetKnown) leftoverOffsetChecked = true;
  const banner = document.getElementById("leftoverBanner");
  // Round 29: capture the round this banner is built for. Every
  // button re-checks it at click time — if config has moved on
  // to another round (another console ended this one and started
  // a new heat), the click hides the stale banner and does
  // nothing, instead of snapshot/abort/adopt/dismiss acting on
  // the new round under the old round's text.
  const bannerRoundId = config.roundId || null;
  const bannerPendingId = pendingSnapshot ? pendingSnapshot.roundId : null;
  const bannerSig =
    `${config.roundId || ""}|${config.activeActivity || ""}|${config.heat ?? ""}`;
  const bannerStillCurrent = () => {
    const pendingId = pendingSnapshot ? pendingSnapshot.roundId : null;
    if ((config.roundId || null) === bannerRoundId &&
        `${config.roundId || ""}|${config.activeActivity || ""}|${config.heat ?? ""}` ===
          bannerSig &&
        pendingId === bannerPendingId &&
        ["countdown", "running"].includes(roundState())) return true;
    syncLeftoverBanner();
    return false;
  };
  const st = roundState();
  if (!["countdown", "running"].includes(st)) {
    leftoverHold = null;
    hideLeftoverBanner();
    return;
  }
  const id = config.activeActivity;
  const duration = heatWallDuration(id, config.heat); // wall s
  const elapsed = Number.isFinite(+config.startAt)
    ? (Date.now() + serverOffset - +config.startAt) / 1000 : null;
  const overdue = duration !== null && elapsed !== null &&
    elapsed > duration + 3;
  const unknownRound = duration === null;
  if (leftoverDismissed === config.roundId && config.roundId) {
    // Banner already dismissed/adopted for this round: do not
    // resurrect it on the offset re-check. Dismissal alone did
    // NOT clear the hold (round 16) — if this round is overdue
    // the hold must be (re)asserted here, since the first check
    // may have run on the uncorrected clock and not held it.
    if ((overdue || pendingSnapshot) &&
        leftoverAdopted !== config.roundId)
      leftoverHold = config.roundId;
    hideLeftoverBanner();
    return;
  }
  if (overdue || pendingSnapshot) leftoverHold = config.roundId;
  else if (leftoverHold === config.roundId) leftoverHold = null;
  // Honesty (round 11): the banner must never offer an action the
  // console will refuse, nor claim adoption/auto-end that cannot
  // happen. A pending snapshot blocks End/Abort outright — the
  // only honest actions are retry/void of that snapshot. An
  // unknown activity/heat has no known duration, so there is no
  // auto-end to adopt; recovery is Abort/Disarm.
  if (pendingSnapshot) {
    banner.textContent =
      `A round is ${st}: ${activityLabel(id)} Round ${config.heat}` +
      `${config.roundId ? ` (round ${config.roundId})` : ""}, and a ` +
      `results snapshot for round ${pendingSnapshot.roundId} is ` +
      `PENDING (not yet recorded). End/Abort/re-arm are blocked ` +
      `until it is retried or voided — nothing will auto-snapshot ` +
      `or auto-end meanwhile.`;
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.textContent = "Retry pending snapshot";
    gateButton(retryBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
    retryBtn.onclick = () => { if (bannerStillCurrent()) retrySnapshot(); };
    const voidBtn = document.createElement("button");
    voidBtn.type = "button";
    voidBtn.textContent = "Void pending snapshot";
    gateButton(voidBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
    voidBtn.onclick = () => { if (bannerStillCurrent()) abortSnapshot(); };
    banner.append(retryBtn, voidBtn);
  } else if (unknownRound) {
    banner.textContent =
      `A round is ${st}: ${id} Round ${config.heat ?? "—"}, which ` +
      `this console's registry does not know, so its duration is ` +
      `unknown and it will NOT auto-end. Snapshot & end it now, ` +
      `abort it without a record, or disarm/clear config from ` +
      `the Activities recovery row.`;
    const snapBtn = document.createElement("button");
    snapBtn.type = "button";
    snapBtn.textContent = "Snapshot & end now";
    gateButton(snapBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
    snapBtn.onclick = () => {
      if (bannerStillCurrent()) endHeat(id, { stagedApproved: false });
    };
    const abortBtn = document.createElement("button");
    abortBtn.type = "button";
    abortBtn.textContent = "Abort (no snapshot)";
    gateButton(abortBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
    abortBtn.onclick = () => { if (bannerStillCurrent()) abortHeat(id); };
    const disarmBtn = document.createElement("button");
    disarmBtn.type = "button";
    disarmBtn.textContent = "Disarm / clear config";
    gateButton(disarmBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
    disarmBtn.onclick = () => {
      if (bannerStillCurrent())
        disarmActivity(id, { recovery: true });
    };
    banner.append(snapBtn, abortBtn, disarmBtn);
  } else {
    banner.textContent = overdue
      ? `A leftover round is still ${st}: ${activityLabel(id)} Round ` +
        `${config.heat}, started ${fmtClock(elapsed)} ago (round is ` +
        `${fmtClock(duration)}). It will NOT be auto-snapshotted: ` +
        `auto-end stays held until you snapshot/end or abort it ` +
        `manually, or explicitly adopt it. Dismissing this banner ` +
        `only hides it — the hold stays.`
      : `A round is already ${st}: ${activityLabel(id)} Round ` +
        `${config.heat}. This console has adopted its clock and ` +
        `auto-end.`;
    if (overdue) {
      const snapBtn = document.createElement("button");
      snapBtn.type = "button";
      snapBtn.textContent = "Snapshot & end now";
      gateButton(snapBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
      snapBtn.onclick = () => {
      if (bannerStillCurrent()) endHeat(id, { stagedApproved: false });
    };
      const abortBtn = document.createElement("button");
      abortBtn.type = "button";
      abortBtn.textContent = "Abort (no snapshot)";
      gateButton(abortBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
      abortBtn.onclick = () => { if (bannerStillCurrent()) abortHeat(id); };
      // Explicit adopt (round 16): the ONLY banner path that
      // releases the hold into auto-end. MT-003: it executes
      // immediately and offers Undo; adopting an overdue round
      // snapshots it at once, so Undo also voids that record if
      // it already landed.
      const adoptBtn = document.createElement("button");
      adoptBtn.type = "button";
      adoptBtn.textContent = "Adopt & auto-end";
      gateButton(adoptBtn, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
      adoptBtn.onclick = () => {
        if (!bannerStillCurrent()) return;
        const priorDismissed = leftoverDismissed;
        const priorAdopted = leftoverAdopted;
        const priorHold = leftoverHold;
        hideLeftoverBanner();
        leftoverDismissed = bannerRoundId;
        leftoverAdopted = bannerRoundId;
        if (leftoverHold === bannerRoundId) leftoverHold = null;
        rearmRoundTimers();
        updateActivityStates();
        showUndoBar(
          `Adopted this overdue round; auto-end will snapshot ` +
          `it now. ${activityLabel(id)} Round ${config.heat}, ` +
          `started ${fmtClock(elapsed)} ago. The snapshot ` +
          `records whatever reports are currently stored.`,
          async () => {
            if (bannerRoundId && resultsRecords.has(bannerRoundId))
              await deleteResultsRecord(bannerRoundId);
            if (pendingSnapshot?.roundId === bannerRoundId)
              setPendingSnapshot(null);
            leftoverDismissed = priorDismissed;
            leftoverAdopted = priorAdopted;
            leftoverHold = priorHold;
            clearTimeout(autoEndTimer);
            timersKey = null;
            checkLeftoverRound();
            updateActivityStates(); renderAwards();
            showActionNotice(
              "Adopt undone: auto-end hold restored" +
              (bannerRoundId
                ? "; any snapshot record for the round was deleted."
                : "."));
          });
      };
      banner.append(snapBtn, abortBtn, adoptBtn);
    }
  }
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = "Dismiss";
  gateButton(dismiss, consoleBusy() ? "busy" : null, consoleBusy() ? "busy" : null);
  dismiss.onclick = () => {
    // Dismiss ONLY hides the banner (round 16). It must never
    // release the leftover hold: clearing it here let the overdue
    // auto-end fire at once and snapshot a round the teacher had
    // merely waved away. The hold clears on manual End/Abort/
    // Disarm, on the explicit Adopt & auto-end above, or
    // when the round stops being live. A non-overdue known round
    // has no hold, so dismissing its adoption notice is harmless.
    if (!bannerStillCurrent()) return;
    hideLeftoverBanner();
    leftoverDismissed = bannerRoundId;
    updateActivityStates();
  };
  banner.appendChild(dismiss);
  leftoverBannerRoundId = bannerRoundId;
  leftoverBannerPendingId = bannerPendingId;
  leftoverBannerSig = bannerSig;
  banner.hidden = false;
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  consoleListenSince = Date.now();
  document.getElementById("loginPanel").hidden = true;
  document.getElementById("console").hidden = false;
  // Round 27: toolbar stays gated until roster+config+results
  // have each delivered once (see consoleStateLoaded).
  renderJoinState();
  refreshToolbarGate();
  const upsertStudent = (snap) => {
    const s = snap.val();
    if (!s) return;
    students.set(snap.key, s);
    if (roster.has(snap.key)) {
      observeOverflow(snap.key, s);
      observeFinished(snap.key, s);
      observeFirstSeen(snap.key, s);
      observeMetrics(snap.key, s);
    }
    mergePoints(snap.key, s.series);
    renderBoardOnly();
  };
  timedGet(`rooms/${room}/history`, "History recovery").then((snap) => {
    for (const uid of Object.keys(snap.val() || {})) recoveryUids.add(uid);
    recoveryDone = true;
    for (const [uid, series] of Object.entries(snap.val() || {})) {
      // The database ring can hold a previous session's tail at large
      // activity times. When the student's current report is already
      // known, admit only recovered points at or behind its activity
      // clock: points ahead of it belong to the older session. When
      // no report is known yet, admit all; the first live batch's
      // backwards-jump check in mergePoints clears them if they turn
      // out to be a dead session's.
      const cur = students.get(uid);
      if (cur && Number.isFinite(+cur.t)) {
        const filtered = Object.create(null);
        for (const [key, raw] of Object.entries(series || {})) {
          const pts = (Array.isArray(raw) ? raw : Object.values(raw || {}))
            .filter((pt) => {
              const t = +(Array.isArray(pt) ? pt[0] : pt?.["0"]);
              return Number.isFinite(t) && t <= +cur.t + 1;
            });
          if (pts.length) filtered[key] = pts;
        }
        mergePoints(uid, filtered);
      } else {
        mergePoints(uid, series);
      }
    }
    // The snapshot may predate a delete the roster listener already
    // processed: purge after merging so this path cannot resurrect
    // a departed student's points. But the purge is only meaningful
    // once the roster has delivered at least once — before that,
    // "not in the roster" means "not loaded yet", and purging would
    // wipe every recovered student. When the roster has not loaded,
    // its own first delivery purges, and reconcileRestored runs from
    // whichever of the two lands second.
    if (rosterLoaded) purgeDepartedHistory();
    reconcileRestored();
    render();
  }).catch(showListenerError);
  // Offset-known gate (round 41): the SDK delivers
  // .info/serverTimeOffset once BEFORE the handshake (null/0),
  // indistinguishable from a genuinely synced ~0 offset. Taking
  // that delivery as "known" opened the Start and latch gates on
  // the raw laptop clock, and nothing corrected it afterwards.
  // An offset counts only from a delivery while connected, or
  // from a fresh read issued on a connect transition (which also
  // covers a legit ~0 offset that never re-delivers because its
  // value does not change). Pre-connect deliveries are remembered
  // only as a last-resort fallback if that read fails.
  let pendingServerOffset = null;
  let offsetEpoch = 0;
  const acceptServerOffset = (raw) => {
    // Round 43: only a finite number counts (mirrors tank.html).
    // A null/placeholder delivery racing connected-true must not
    // mark the raw laptop clock "known" and open Start/latches.
    if (typeof raw !== "number" || !Number.isFinite(raw)) return;
    serverOffset = raw;
    serverOffsetKnown = true;
    timersKey = null;         // re-arm round timers on corrected clock
    // Latches were gated until the offset was known (round 25):
    // rescan everything now the elapsed judgement is honest, so
    // reports that landed before the offset are latched (or, for
    // a console that loaded after start+10 s, correctly NOT
    // _early-armed) on the corrected clock.
    scanOverflowLatch();
    scanFinishedLatch();
    scanFirstSeen();
    scanMetricLatch();
    if (configLoadedOnce) checkLeftoverRound();  // re-judge overdue
    updateActivityStates();   // unblock Start once the offset lands
  };
  onValue(ref(db, ".info/connected"), (snap) => {
    const was = consoleConnected;
    consoleConnected = snap.val() === true;
    if (!consoleConnected && was !== false) {
      consoleDisconnectedSince = Date.now();
    }
    if (consoleConnected) consoleDisconnectedSince = null;
    renderConnectivity();
    renderBoardOnly();   // board status prefix follows connectivity
    if (consoleConnected && was !== true) {
      const epoch = ++offsetEpoch;
      const stillCurrent = () =>
        epoch === offsetEpoch && consoleConnected === true;
      get(ref(db, ".info/serverTimeOffset")).then((s) => {
        if (stillCurrent() && s.val() !== null) acceptServerOffset(s.val());
        else if (stillCurrent()) throw new Error("offset not ready");
      }).catch(() => {
        // Read failed/empty: by now the handshake is long done, so
        // a remembered delivery is the real offset, not the
        // pre-sync placeholder. Accept it rather than block Start
        // forever; a later live delivery still corrects it.
        setTimeout(() => {
          if (stillCurrent() && pendingServerOffset !== null) {
            acceptServerOffset(pendingServerOffset);
          }
        }, 3000);
      });
    }
  });
  onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
    pendingServerOffset = snap.val();
    if (consoleConnected !== true) return;  // pre-sync placeholder
    acceptServerOffset(snap.val());
  });
  onChildAdded(ref(db, `rooms/${room}/students`), upsertStudent, showListenerError);
  onChildChanged(ref(db, `rooms/${room}/students`), upsertStudent, showListenerError);
  onChildRemoved(ref(db, `rooms/${room}/students`), (snap) => {
    students.delete(snap.key); renderBoardOnly();
  }, showListenerError);
  onValue(ref(db, `rooms/${room}/roster`), (snap) => {
    roster.clear();
    for (const [uid, r] of Object.entries(snap.val() || {})) roster.set(uid, r);
    rosterLoaded = true;
    refreshToolbarGate();   // round 27: one of three gate inputs
    // Latch rescan on roster arrival (round 11): a report that
    // landed before its roster entry was skipped by upsertStudent,
    // so an overflow/first-sighting/metric extreme in it was never
    // latched. Rescan everything now the roster is known.
    scanOverflowLatch();
    scanFinishedLatch();
    scanFirstSeen();
    scanMetricLatch();
    purgeDepartedHistory();
    reconcileRestored();
    render();
  }, showListenerError);
  let prevRoundSig = null;
  onValue(ref(db, `rooms/${room}/config`), (snap) => {
    config = snap.val() || {};
    scanOverflowLatch();
    scanFinishedLatch();
    scanFirstSeen();
    scanMetricLatch();
    // Projector returns to the Live Board on Arm/Start: the wall
    // must never sit on last heat's Awards while a new heat runs.
    const sig = `${config.armId || ""}|${config.roundId || ""}|${roundState()}`;
    if (wallView() && sig !== prevRoundSig &&
        ["armed", "countdown", "running", ...PI_PHASES].includes(roundState())) {
      consoleView = "board";
      applyView();
    }
    if (wallView() && roundState() === "ended" &&
        projectorAwardsPending &&
        resultsRecords.has(projectorAwardsPending)) {
      awardsSelection = projectorAwardsPending;
      projectorAwardsPending = null;
      consoleView = "awards"; applyView();
    }
    prevRoundSig = sig;
    if (!configLoadedOnce) {
      configLoadedOnce = true;
      checkLeftoverRound();
    }
    syncLeftoverBanner();  // round 29: hide if the round moved on
    // Config changes do not touch roster rows; rebuilding them here
    // served nothing and could eat a Rename/Delete click.
    renderJoinState();
    refreshToolbarGate();   // round 27: config delivered
    renderBoardOnly();
    updateActivityStates();
  }, showListenerError);
  onValue(ref(db, `rooms/${room}/results`), (snap) => {
    const before = new Set(resultsRecords.keys());
    resultsRecords.clear();
    for (const [roundId, rec] of Object.entries(snap.val() || {})) {
      if (rec && typeof rec === "object") resultsRecords.set(roundId, rec);
    }
    const fresh = [...resultsRecords.keys()]
      .filter((id) => !before.has(id) && !seenResultIds.has(id));
    for (const id of resultsRecords.keys()) seenResultIds.add(id);
    if (fresh.length && resultsLoadedOnce) {
      // A heat just ended: awards advance to it; the projector
      // wall switches to the Awards view by itself.
      const newest = sortedResults()
        .find((r) => fresh.includes(r.roundId));
      if (newest) {
        awardsSelection = newest.roundId;
        const piPending = newest.activity === "pi-tuning" &&
          !["reveal", "rematch", "ended"].includes(roundState());
        // Round 35: a late results delivery (projector offline at
        // Heat 1's end, reconnecting after Heat 2 armed/started)
        // must not pull the wall off the live heat onto last
        // heat's Awards. The config listener already returns the
        // wall to the Live Board on Arm/Start; this guard stops
        // the results listener undoing that. PI reveal/rematch
        // results still switch (piPending above).
        const st = roundState();
        const heatLive = ["armed", "countdown", "running"].includes(st) ||
          (PI_PHASES.includes(st) &&
            !(newest.activity === "pi-tuning" &&
              ["reveal", "rematch"].includes(st)));
        if (wallView() && !piPending && !heatLive) {
          projectorAwardsPending = null;
          consoleView = "awards"; applyView();
        } else if (wallView() && !piPending && heatLive) {
          // Round 43: normal end sequence writes results BEFORE
          // config flips to ended, so fresh results arrive while
          // config still says running. Remember them; the config
          // listener switches to Awards on the ended transition.
          // (A genuinely late delivery during the NEXT live heat
          // also lands here, but switching only happens when a
          // heat ends, by which time its own results supersede.)
          projectorAwardsPending = newest.roundId;
        }
      }
    }
    // Results already present when the console loads are probably a
    // previous session's: warn once, with export/reset reminder, so
    // they are not silently mixed into today's standings.
    if (!resultsLoadedOnce) {
      resultsLoadedOnce = true;
      if (resultsRecords.size) {
        const banner = document.getElementById("resultsBanner");
        banner.textContent =
          `${resultsRecords.size} recorded round result(s) already exist ` +
          "in this room — possibly from a previous session. Export them " +
          "if you want to keep them, or Reset room (toolbar) to start " +
          "clean; otherwise they count in today's standings.";
        const exp = document.createElement("button");
        exp.type = "button";
        exp.textContent = "Export Results";
        exp.onclick = exportResults;
        const dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.textContent = "Keep & dismiss";
        dismiss.onclick = () => { banner.hidden = true; };
        banner.append(exp, dismiss);
        banner.hidden = false;
      }
    }
    if (!resultsRecords.size)
      document.getElementById("resultsBanner").hidden = true;
    else if (!document.getElementById("resultsBanner").hidden &&
        resultsLoadedOnce) {
      // Revalidate count on every delivery: a banner left over
      // from load must never quote a stale count after Reset or
      // new rounds land.
      const banner = document.getElementById("resultsBanner");
      const first = banner.firstChild;
      if (first && first.nodeType === 3)
        first.textContent =
          `${resultsRecords.size} recorded round result(s) already exist ` +
          "in this room — possibly from a previous session. Export them " +
          "if you want to keep them, or Reset room (toolbar) to start " +
          "clean; otherwise they count in today's standings.";
    }
    renderAwards();
    renderJoinState();      // round 27: results delivered, gate may lift
    refreshToolbarGate();
    updateActivityStates();   // completed-heat marks
  }, showListenerError);
}

const auth = getAuth(appInstance);
onAuthStateChanged(auth, async (user) => {
  if (TEST) return;   // test mode never opens the real room
  if (!user || user.isAnonymous) {
    clearConsoleLoadWatchdog();   // sign-in form is functional
    return;
  }
  // Any Email/Password account satisfies Auth; only the granted teacher
  // account may open the console. Without this check, signing in with a
  // wrong account showed an empty room with every read silently denied.
  try {
    const grant = await get(ref(db, `teachers/${user.uid}`));
    clearConsoleLoadWatchdog();
    if (grant.val() === true) { listen(); return; }
    document.getElementById("loginError").textContent =
      "That account is not the instructor account for this room.";
  } catch (err) {
    clearConsoleLoadWatchdog();
    document.getElementById("loginError").textContent =
      `Could not verify the instructor account (${err.code || err.message}).`;
  }
  await signOut(auth).catch(() => {});
});
// Sign-out has no Undo (the password would be needed again), so
// it is staged with Cancel instead of executing on the click.
document.getElementById("projectorSignOut").onclick = () => {
  showStagedBar(
    "Signing out of the projector: the wall goes back to the " +
    "sign-in screen; the round (if any) keeps running. This " +
    "ends ONLY the projector session, separate from the " +
    "instructor console, so a console in this same browser " +
    "stays signed in and keeps auto-ending/snapshotting rounds.",
    5000,
    () => withConsoleAction("Sign out", async () => {
      await signOut(auth).catch(() => {});
      suppressUnloadGuard = true;
      location.reload();
    }),
    { actionLabel: "Sign out now",
      onCancel: () => showActionNotice(
        "Sign out cancelled — nothing was changed."),
      onReplace: () => showActionNotice(
        "Sign out cancelled — nothing was changed.") });
};
document.getElementById("signOutBtn").onclick = () => {
  const heatNote = heatContextNote("Signing out",
    "this console will no longer auto-end the round or " +
    "snapshot its results; the round keeps running on " +
    "student screens. " +
    (pendingSnapshot
      ? "The pending snapshot stays saved in this browser " +
        "and must be retried or voided after signing back in."
      : "Another signed-in console would have to end it."));
  showStagedBar(
    "Signing out of the instructor console." + heatNote,
    5000,
    () => withConsoleAction("Sign out", async () => {
      if (TEST) { location.search = ""; return; }
      await signOut(auth).catch(() => {});
      suppressUnloadGuard = true;
      location.reload();
    }),
    { actionLabel: "Sign out now",
      onCancel: () => showActionNotice(
        "Sign out cancelled — nothing was changed."),
      onReplace: () => showActionNotice(
        "Sign out cancelled — nothing was changed.") });
};
document.getElementById("login").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!beginConsoleAction("Sign in")) return;
  try {
    // Projector sign-in is SESSION persistence (A4): closing the
    // wall browser ends the teacher session on that machine. The
    // console keeps local persistence for mid-class reloads.
    await setPersistence(auth, PROJECTOR
      ? browserSessionPersistence : browserLocalPersistence);
    await signInWithEmailAndPassword(auth,
      document.getElementById("email").value,
      document.getElementById("password").value);
  } catch (err) {
    document.getElementById("loginError").textContent =
      `Sign-in failed (${err.code || err.message}).`;
  } finally { endConsoleAction("Sign in"); }
});
document.getElementById("projectorBtn").onclick = () => {
  if (!consoleStateLoaded()) {   // round 27 toolbar gate
    showActionError(consoleStateGateError("Projector view"));
    return;
  }
  // In-session wall presentation (user 2026-12-28): same tab, same
  // sign-in, console duties keep running. The confined
  // ?projector=1 mode remains for a separate wall machine.
  setWall(true);
};
document.getElementById("teacherConsoleBtn").onclick = () => {
  if (WALL) { setWall(false); return; }
  if (!PROJECTOR) return;
  // Confined wall machine: open the full console (no ?projector=1,
  // room/test params preserved) in a new tab, where the console's
  // own confined sign-in applies; the wall tab is untouched.
  const url = new URL(location.href);
  url.searchParams.delete("projector");
  window.open(url.href, "_blank", "noopener");
};
document.getElementById("exportBtn").addEventListener("click", () =>
  withConsoleAction("Export", async () => {
  if (PROJECTOR) return;   // round 48: read-only wall, JS guard
  if (!consoleStateLoaded()) {   // round 27 toolbar gate
    showActionError(consoleStateGateError("Export"));
    return;
  }
  if (TEST) {   // local only: download the fake room as JSON
    const payload = { test: true, students: [...roster.values()] };
    const pending = pendingExportEntry();
    if (pending) payload._pendingSnapshot = pending;
    const blob = new Blob([JSON.stringify(payload, null, 2)],
      { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), {
      href: url, download: "moeterm-test-export.json",
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return;
  }
  clearActionError();
  try {
    const snap = await timedGet(`rooms/${room}`, "Export read");
    const payload = snap.val() || {};
    // The pending snapshot lives only in this browser until it
    // lands; a room export without it would silently omit the
    // unrecorded heat. Include it, marked pending (round 11).
    const pending = pendingExportEntry();
    if (pending) payload._pendingSnapshot = pending;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), {
      href: url, download: `moeterm-${room}-export.json`,
    });
    a.click();
    // Revoking in the same tick as the click can abort the download in
    // some browsers; give it time to start.
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) { showActionError(err); }
  }));
// MT-003 Reset: staged with Cancel (8 s), then executes, then
// offers Undo from a full room snapshot taken before the delete.
// Reset is the one action whose Undo restore can be refused in
// part by database rules (student report/history nodes are
// student-owned), so the staged Cancel is the primary guard and
// the Undo bar says exactly that. No panel, no backdrop, no
// inert background, no focus trap.
function resetStagedText() {
  const warn = (["countdown", "running", ...PI_PHASES]
      .includes(roundState()) || pendingSnapshot)
    ? ` WARNING: ${pendingSnapshot
        ? "a results snapshot is pending and will be DISCARDED"
        : `a round is ${roundState()} and will be ended with NO results recorded`}.`
    : "";
  return `Resetting room “${room}”: ${roster.size} student(s) ` +
    `on the roster and ${resultsRecords.size} recorded ` +
    `result(s)${pendingSnapshot ? " plus a pending snapshot" : ""} ` +
    `will be deleted. Clear the roster, names, codes, reports, ` +
    `history, and results; joining closes and activities lock; ` +
    `students must register again. Export first if you want to ` +
    `keep the results.` + warn;
}
document.getElementById("resetBtn").onclick = () => {
  if (PROJECTOR) return;   // round 48: read-only wall, JS guard
  if (!consoleStateLoaded()) {   // round 27: counts need real state
    showActionError(consoleStateGateError("Reset room"));
    return;
  }
  if (renameSaving.size) {
    showActionError(localRefusal(
      "Reset NOT applied: a student rename is still saving — " +
      "wait for it to finish, then press Reset room again."));
    return;
  }
  showStagedBar(resetStagedText(), 8000,
    () => withConsoleAction("Reset room", resetRoomInner),
    { actionLabel: "Reset now",
      onCancel: () => showActionNotice(
        "Reset cancelled — nothing was changed."),
      onReplace: () => showActionNotice(
        "Reset cancelled — nothing was changed.") });
};
async function resetRoomInner() {
  if (PROJECTOR) return;   // round 48: read-only wall, JS guard
  if (!consoleStateLoaded()) {   // round 27: counts need real state
    showActionError(consoleStateGateError("Reset room"));
    return;
  }
  if (renameSaving.size) {
    showActionError(localRefusal(
      "Reset NOT applied: a student rename is still saving — " +
      "wait for it to finish, then press Reset room again."));
    return;
  }
  // Serialized with End/Void by the console-action lock (round
  // 11). Everything currently in the room is deleted from fresh
  // reads below, then fresh-read verified. The pre-delete
  // snapshot powers Undo.
  if (TEST) {   // local only: empty the fake room
    const saved = {
      students: new Map(students), roster: new Map(roster),
      history: { ...history }, spark: new Map(sparkChoice),
      results: new Map(resultsRecords),
      pending: pendingSnapshot, config: { ...config } };
    students.clear(); roster.clear(); history = {}; sparkChoice.clear();
    resultsRecords.clear(); setPendingSnapshot(null); awardsSelection = null;
    config.joining = "closed"; config.admitSlots = 0;
    config.roundState = "locked"; delete config.activeActivity;
    delete config.roundId; delete config.startAt; delete config.armId;
    delete config.endKind;
    document.getElementById("resultsBanner").hidden = true;
    renderAwards();
    render();
    showUndoBar(
      "Test room cleared — pick a student count in the TEST " +
      "bar to refill it, or Undo to restore the fake room.",
      async () => {
        students.clear();
        for (const [k, v] of saved.students) students.set(k, v);
        roster.clear();
        for (const [k, v] of saved.roster) roster.set(k, v);
        history = saved.history;
        sparkChoice.clear();
        for (const [k, v] of saved.spark) sparkChoice.set(k, v);
        resultsRecords.clear();
        for (const [k, v] of saved.results) resultsRecords.set(k, v);
        setPendingSnapshot(saved.pending);
        config = saved.config;
        renderAwards(); render(); renderJoinState();
        updateActivityStates();
        showActionNotice("Reset undone: test room restored.");
      });
    return;
  }
  clearActionError();
  let phase = "reading the room before deleting";
  try {
  const freshConfig = (await timedGet(`rooms/${room}/config`,
    "Config re-read")).val() || {};
  // Names and codes are deleted per key, from a fresh roster read:
  // the rules deliberately grant no whole-node write there, so that
  // the per-key guard (a teacher write may not overwrite a binding
  // owned by another student) cannot be bypassed by an ancestor
  // grant. Reset advances the room epoch (monotonic in rules),
  // which epoch-rejects every destructive or snapshot write queued
  // from before this reset — including a second tab's pending
  // snapshot retry and a stale second Reset.
  const newEpoch = nextEpoch(freshConfig);
  const paths = {
    [`rooms/${room}/config/roomEpoch`]: newEpoch,
    [`rooms/${room}/students`]: null,
    [`rooms/${room}/history`]: null,
    [`rooms/${room}/roster`]: null,
    [`rooms/${room}/config/joining`]: "closed",
    [`rooms/${room}/config/admitSlots`]: 0,
    [`rooms/${room}/config/roundState`]: "locked",
    [`rooms/${room}/config/activeActivity`]: null,
    [`rooms/${room}/config/roundId`]: null,
    [`rooms/${room}/config/startAt`]: null,
    [`rooms/${room}/config/armId`]: null,
    [`rooms/${room}/config/stepDelay`]: null,
    [`rooms/${room}/config/endKind`]: null,
    [`rooms/${room}/config/round`]: null,
    [`rooms/${room}/config/competitorKc`]: null,
    [`rooms/${room}/config/competitorTauI`]: null,
    [`rooms/${room}/config/competitorName`]: null,
    [`rooms/${room}/config/finalBoss`]: false,
    [`rooms/${room}/config/disturbances`]: null,
  };
  const oldResults = (await timedGet(`rooms/${room}/results`,
    "Results read")).val() || {};
  for (const roundId of Object.keys(oldResults)) {
    paths[`rooms/${room}/results/${roundId}`] = null;
  }
  // Fresh read, not the local map: a registration that landed a
  // moment ago might not have reached the listener yet, and a
  // binding missed here would be orphaned with no roster row left
  // to delete.
  const freshRoster = (await timedGet(`rooms/${room}/roster`,
    "Roster read")).val() || {};
  for (const r of Object.values(freshRoster)) {
    if (r?.normalized) paths[`rooms/${room}/names/${r.normalized}`] = null;
    if (r?.code) paths[`rooms/${room}/codes/${r.code}`] = null;
  }
  // Undo snapshot: everything the delete below removes, from
  // fresh reads (bindings included, incl. orphans the sweep
  // would catch).
  const [savedStudents, savedHistory, savedNames, savedCodes] =
    await Promise.all([
      timedGet(`rooms/${room}/students`, "Reset snapshot read")
        .then((snap) => snap.val() || {}),
      timedGet(`rooms/${room}/history`, "Reset snapshot read")
        .then((snap) => snap.val() || {}),
      timedGet(`rooms/${room}/names`, "Reset snapshot read")
        .then((snap) => snap.val() || {}),
      timedGet(`rooms/${room}/codes`, "Reset snapshot read")
        .then((snap) => snap.val() || {}),
    ]);
  const savedPending = pendingSnapshot;
  const deletedRoster = Object.keys(freshRoster).length;
  const deletedResults = Object.keys(oldResults).length;
  phase = "deleting the room data";
  await timedGuardedRootUpdate(paths, "Reset room");
  phase = "sweeping leftover name/code bindings";
  const [namesSnap, codesSnap] = await Promise.all([
    timedGet(`rooms/${room}/names`, "Reset read"),
    timedGet(`rooms/${room}/codes`, "Reset read"),
  ]);
  const sweep = {};
  for (const k of Object.keys(namesSnap.val() || {})) {
    sweep[`rooms/${room}/names/${k}`] = null;
  }
  for (const k of Object.keys(codesSnap.val() || {})) {
    sweep[`rooms/${room}/codes/${k}`] = null;
  }
  if (Object.keys(sweep).length) {
    // Sweep carries the epoch minted by the reset above: if the
    // room moved on again meanwhile, the sweep is rejected whole
    // instead of deleting the new session's bindings.
    sweep[`rooms/${room}/config/roomEpoch`] = newEpoch;
    await timedGuardedRootUpdate(sweep, "Reset sweep");
  }
  // Verify with a fresh read, never trust the write ack alone:
  // Reset either verifiably clears or fails loudly with what is
  // left and what to do next — never a silent no-op.
  phase = "verifying the room is empty";
  const [vResults, vRoster, vStudents, vNames, vCodes, vConfig] =
    await Promise.all([
      timedGet(`rooms/${room}/results`, "Reset verify"),
      timedGet(`rooms/${room}/roster`, "Reset verify"),
      timedGet(`rooms/${room}/students`, "Reset verify"),
      timedGet(`rooms/${room}/names`, "Reset verify"),
      timedGet(`rooms/${room}/codes`, "Reset verify"),
      timedGet(`rooms/${room}/config`, "Reset verify"),
    ]);
  const left = [];
  const countOf = (snap) => Object.keys(snap.val() || {}).length;
  if (countOf(vResults)) left.push(`${countOf(vResults)} recorded result(s)`);
  if (countOf(vRoster)) left.push(`${countOf(vRoster)} roster student(s)`);
  if (countOf(vStudents)) left.push(`${countOf(vStudents)} student report(s)`);
  if (countOf(vNames)) left.push(`${countOf(vNames)} name binding(s)`);
  if (countOf(vCodes)) left.push(`${countOf(vCodes)} code binding(s)`);
  const vc = vConfig.val() || {};
  if (vc.joining !== "closed" || freshState(vc) !== "locked" ||
      vc.roundId || vc.activeActivity)
    left.push(`config still ${freshState(vc)}/joining ${vc.joining || "?"}`);
  if (left.length) {
    throw localRefusal(
      `Reset did NOT clear the room — still present after the ` +
      `delete: ${left.join(", ")}. Something is rewriting the ` +
      "room (check for a second console tab retrying a snapshot " +
      "or a student device re-registering), or the delete was " +
      "rejected. Close other console tabs, then press Reset " +
      "room again.");
  }
  clearTimeout(runningTimer);
  clearTimeout(autoEndTimer);
  timersKey = null;
  students.clear(); roster.clear(); history = {}; sparkChoice.clear();
  resultsRecords.clear(); setPendingSnapshot(null); awardsSelection = null;
  overflowLatch = {}; saveLatch(); leftoverHold = null;
  hideLeftoverBanner();  // reset leaves no stale banner
  document.getElementById("resultsBanner").hidden = true;
  autoEndDeclinedRound = null; autoEndDeclinedActivity = null;
  persistAutoEndDeclined();
  document.getElementById("autoEndBanner").hidden = true;
  finishedLatch = {}; saveFinishedLatch();
  firstSeenLatch = {}; saveFirstSeen();
  metricLatch = {}; saveMetricLatch();
  // Sync local config now; do not wait for the listener, or a
  // queued auto-end timer could still see the old live round.
  config = { ...vc };
  renderAwards();
  localStorage.removeItem(HISTORY_KEY);
  render();
  renderJoinState();
  updateActivityStates();
  showUndoBar(
    `Room reset verified at ${new Date().toLocaleTimeString()} — ` +
    `deleted ${deletedRoster} roster student(s) and ` +
    `${deletedResults} recorded result(s); roster, reports, ` +
    `results, names and codes are empty, joining closed, ` +
    `activities locked. Undo restores the snapshot taken ` +
    `before the reset; database rules may refuse the student ` +
    `report/history part, so check the roster and results ` +
    `after Undo.`,
    async () => {
      const restoreEpoch = await freshRoomEpoch();
      const restore = {
        [`rooms/${room}/config/roomEpoch`]: restoreEpoch };
      for (const [uid, entry] of Object.entries(freshRoster))
        restore[`rooms/${room}/roster/${uid}`] = entry;
      for (const [k, v] of Object.entries(savedNames))
        restore[`rooms/${room}/names/${k}`] = v;
      for (const [k, v] of Object.entries(savedCodes))
        restore[`rooms/${room}/codes/${k}`] = v;
      for (const [roundId, rec] of Object.entries(oldResults))
        restore[`rooms/${room}/results/${roundId}`] = rec;
      for (const k of CONFIG_UNDO_FIELDS) {
        if (freshConfig[k] !== undefined)
          restore[`rooms/${room}/config/${k}`] = freshConfig[k];
      }
      await timedGuardedRootUpdate(restore, "Undo reset room");
      let partial = "";
      try {
        const reports = {};
        for (const [uid, v] of Object.entries(savedStudents))
          reports[`rooms/${room}/students/${uid}`] = v;
        for (const [uid, v] of Object.entries(savedHistory))
          reports[`rooms/${room}/history/${uid}`] = v;
        if (Object.keys(reports).length) {
          reports[`rooms/${room}/config/roomEpoch`] =
            await freshRoomEpoch();
          await timedGuardedRootUpdate(reports,
            "Undo reset reports");
        }
      } catch (err) {
        partial = ` Student reports/history could NOT be ` +
          `restored (${err?.code || err?.message || err}) — ` +
          `roster, bindings, results, and config were.`;
      }
      if (savedPending) setPendingSnapshot(savedPending);
      renderAwards(); render(); renderJoinState();
      updateActivityStates();
      showActionNotice("Reset undone." + partial);
    },
    { timeoutMs: 60000 });
  } catch (err) {
    // Loud, with reason and next action. A local refusal already
    // says exactly what happened; anything else names the phase
    // so "may or may not have landed" is never the last word.
    if (err?.notSent) { showActionError(err); return; }
    const landed = phase.startsWith("verifying") ||
      phase.startsWith("sweeping");
    showActionError(localRefusal(
      `Reset FAILED while ${phase} ` +
      `(${err?.code || err?.message || err}). ` +
      (landed
        ? "The delete itself may have landed — check the roster " +
          "and results banner, then press Reset room again; a " +
          "second Reset on an empty room is harmless and " +
          "re-verifies."
        : "The room was NOT cleared. Check the connection " +
          "pill and that no second console tab is mid-action, " +
          "then press Reset room again. Export first if you " +
          "want to keep the results.")));
  }
}
// Console views: Roll Call for the start of class, Live Board once
// the class is running. Only one shows at a time, so the visible
// wall gets the full width. The choice is remembered per browser,
// so a mid-class reload returns to the board.
const VIEW_KEY = "moeterm-console-view";
let consoleView = "rollcall";
try {
  const saved = localStorage.getItem(VIEW_KEY);
  if (["board", "activities", "awards"].includes(saved)) consoleView = saved;
} catch { /* storage unavailable: start on Roll Call */ }
// MT-002: projector mode lands on the Live Board, not Roll Call
// (its title/tagline already say Live Board); tabs still switch.
if (PROJECTOR) consoleView = "board";
let appliedView = null;
function applyView() {
  if (wallView() && !["rollcall", "board", "awards"].includes(consoleView)) {
    consoleView = "board";
  }
  // F12: navigating to another tab (or auto-advancing to Awards
  // after an end) drops a stale action-error banner instead of
  // carrying it onto the new view. Same-view re-applies keep a
  // fresh error visible.
  if (appliedView !== null && appliedView !== consoleView)
    clearActionError();
  appliedView = consoleView;
  const views = { rollcall: "rollcallView", board: "boardView",
    activities: "activitiesView", awards: "awardsView" };
  const tabs = { rollcall: "tabRollcall", board: "tabBoard",
    activities: "tabActivities", awards: "tabAwards" };
  for (const [view, id] of Object.entries(views)) {
    document.getElementById(id).hidden = consoleView !== view;
  }
  for (const [view, id] of Object.entries(tabs)) {
    document.getElementById(id)
      .setAttribute("aria-selected", String(consoleView === view));
  }
  if (consoleView === "activities") updateActivityStates();
  if (consoleView === "awards") renderAwards();
  // The confined projector must not overwrite the console's
  // remembered view in a shared browser profile.
  if (!PROJECTOR) {
    try { localStorage.setItem(VIEW_KEY, consoleView); } catch { /* ignore */ }
  }
}
for (const [view, id] of Object.entries({
  rollcall: "tabRollcall", board: "tabBoard",
  activities: "tabActivities", awards: "tabAwards",
})) {
  document.getElementById(id).onclick = () => {
    consoleView = view; applyView();
    queueMicrotask(() => autoFitZoom());
  };
}
applyView();
loadRegistry();

// beforeunload guard (round 7): closing/reloading the console
// during a live heat loses auto-end and the snapshot; with a
// pending snapshot it strands the record in this browser. Warn
// first. Projector windows are read-only — no guard. Intentional
// reloads (sign-out) set suppressUnloadGuard.
let suppressUnloadGuard = false;
window.addEventListener("beforeunload", (e) => {
  if (PROJECTOR || TEST || suppressUnloadGuard) return;
  const live = ["countdown", "running", ...PI_PHASES].includes(roundState());
  if (!live && !pendingSnapshot) return;
  e.preventDefault();
  e.returnValue = pendingSnapshot
    ? "A results snapshot is pending in this console."
    : "A round is live; this console auto-ends it and snapshots results.";
});

// Board zoom: scales ONLY the student walls (#grid, #rosterList,
// and #awardsBody for the standings wall) — never the masthead,
// toolbar, tabs, or status line — so the class fits the screen
// in front of the teacher. MT-003: console and wall/projector
// zooms are separate persisted settings (a fitted projector
// zoom must not shrink the teacher console, and vice versa),
// each with its own manual-override flag. The label always
// shows the zoom actually applied in the current mode, with
// "auto" when auto-fit chose it — no label drift between the
// fitted value, the persisted value, and the displayed value.
const WALL_ZOOM_KEY = "moeterm-board-zoom";
const CONSOLE_ZOOM_KEY = "moeterm-console-zoom";
const ZOOM_MIN = 40, ZOOM_MAX = 150, ZOOM_STEP = 10;
function loadZoomStore(key) {
  const store = { zoom: 100, manual: false, key };
  try {
    const saved = parseInt(localStorage.getItem(key), 10);
    if (Number.isFinite(saved)) {
      store.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, saved));
    }
    store.manual = localStorage.getItem(key + "-manual") === "1";
  } catch { /* storage unavailable: stay at 100% auto */ }
  return store;
}
const zoomStores = {
  wall: loadZoomStore(WALL_ZOOM_KEY),
  console: loadZoomStore(CONSOLE_ZOOM_KEY),
};
const zoomMode = () => wallView() ? "wall" : "console";
let boardZoom = zoomStores[zoomMode()].zoom;
let manualZoom = zoomStores[zoomMode()].manual;
function syncZoomFromStore() {
  boardZoom = zoomStores[zoomMode()].zoom;
  manualZoom = zoomStores[zoomMode()].manual;
}
const gridEl = document.getElementById("grid");
const rosterListEl = document.getElementById("rosterList");
function applyBoardZoom(persist = true) {
  gridEl.style.zoom = `${boardZoom}%`;
  rosterListEl.style.zoom = `${boardZoom}%`;
  const awardsBodyEl = document.getElementById("awardsBody");
  if (awardsBodyEl) awardsBodyEl.style.zoom = `${boardZoom}%`;
  document.getElementById("zoomLevel").textContent =
    `${boardZoom}%${manualZoom ? "" : " auto"}`;
  document.getElementById("zoomModeLbl").textContent =
    wallView() ? "Wall size" : "Console size";
  gateButton(document.getElementById("zoomOut"),
    boardZoom <= ZOOM_MIN
      ? `Size is already at its smallest (${ZOOM_MIN}%).` : null);
  gateButton(document.getElementById("zoomIn"),
    boardZoom >= ZOOM_MAX
      ? `Size is already at its largest (${ZOOM_MAX}%).` : null);
  const store = zoomStores[zoomMode()];
  store.zoom = boardZoom;
  store.manual = manualZoom;
  if (persist) {
    try {
      localStorage.setItem(store.key, String(boardZoom));
      localStorage.setItem(store.key + "-manual",
        manualZoom ? "1" : "0");
    } catch { /* ignore */ }
  }
}
// Projector auto-fit (round 13): largest zoom (40-100%, 5% steps)
// at which the visible wall fits the viewport height with no
// scrolling — Live Board cards, Roll Call rows, and (round 50,
// measured) the Awards winner/cards and Workshop Standings card. Card geometry must match the projector CSS:
// body.projector tracks are minmax(min(440px,100%),1fr), NOT the
// console's 340px floor (round 12 fitted with 340, over-counted
// columns, and the wall overflowed). Rows: board 168px, roll
// call 88px, .8rem gap; CSS zoom scales layout space by 1/z.
// Standings is a single-column list: fitted by row count.
// MT-003: auto-fit runs on the console too (30 students at
// 1920x1080, zero vertical scroll), with console card geometry
// (340px floor) and the measured below-wall height (status +
// footer) in the fit; Awards auto-fit stays wall-only, since
// the console results table may scroll by design. A manual
// zoom click overrides until Auto-fit re-arms the fit.
function autoFitZoom() {
  if (manualZoom) return;
  if (consoleView === "awards" && !wallView()) return;
  if (consoleView === "activities") return;
  const GAP = 12.8, CARD_W = wallView() ? 440 : 340;
  let wall = null, el = null, count = 0, cardH = 168, singleColH = null;
  if (consoleView === "board") {
    wall = document.getElementById("boardView");
    el = gridEl; count = boardCards.size; cardH = 168;
  } else if (consoleView === "rollcall") {
    wall = document.getElementById("rollcallView");
    el = rosterListEl; count = roster.size; cardH = 88;
  } else if (consoleView === "awards") {
    // Round 50: heat Awards and Standings are fitted by MEASURED
    // content, like the board — previously heat awards reset to
    // 100% (winner + award cards ran below a 768px wall) and
    // standings used a single-column height estimate that bottomed
    // out at the 40% floor with 30 students. Fit target: the
    // winner/standings card + award cards (.awards-grid) for a
    // heat, the whole standings card for standings; the full
    // results table below may scroll. Zooming out widens the
    // layout space, so rows can unwrap — re-measure after applying
    // and step down until the target bottom is on screen.
    //
    // Scroll-invariance (live defect 2026-12-28): every top/bottom
    // here is in DOCUMENT coordinates (rect + window.scrollY).
    // getBoundingClientRect() alone is viewport-relative, so the
    // periodic renderAwards() refit while the teacher was scrolled
    // to the bottom read a smaller body top, computed a larger
    // zoom, and the page visibly reformatted ~0.5 s later. In
    // document coordinates the same content + viewport always
    // yields the same zoom wherever the page is scrolled, and a
    // genuine resize still refits. The re-measure loop runs
    // synchronously to a fixed point (no rAF step-down a frame
    // later), and a wrap-driven cycle between two zooms settles
    // on the smaller, so repeated calls are idempotent.
    const bodyEl = document.getElementById("awardsBody");
    const target = awardsSelection === "standings"
      ? bodyEl?.querySelector(".standings-card")
      : bodyEl?.querySelector(".awards-grid");
    if (!bodyEl || !target) return;
    const avail = window.innerHeight - 40;   // status line + margin
    // Body top in document coordinates: where the wall starts
    // when scrolled to the top, regardless of current scroll.
    const bodyDocTop =
      bodyEl.getBoundingClientRect().top + window.scrollY;
    if (!(avail > bodyDocTop)) return;
    const visited = new Set();
    for (let iter = 0; iter < 8; iter++) {
      const f = boardZoom / 100;
      const tRect = target.getBoundingClientRect();
      // Unzoomed distance from body top to target bottom; the
      // scroll offset cancels in the difference of two rects.
      const need =
        (tRect.bottom - bodyEl.getBoundingClientRect().top) / f;
      if (!(need > 0)) return;
      let best = Math.floor(((avail - bodyDocTop) / need) * 100 / 5) * 5;
      best = Math.min(100, Math.max(ZOOM_MIN, best));
      // Wrap correction: if the target bottom (document coords)
      // still runs past the fit line at the current zoom, never
      // settle above the current zoom — step down instead.
      const targetDocBottom = tRect.bottom + window.scrollY;
      if (targetDocBottom > avail && best >= boardZoom &&
          boardZoom > ZOOM_MIN) {
        best = boardZoom - 5;
      }
      if (best === boardZoom) return;   // fixed point: idempotent
      if (visited.has(best)) {
        // Cycle (layout rewraps between two zooms): settle on the
        // smaller, which fits, and stay there on every refit.
        const settle = Math.min(best, boardZoom);
        if (settle !== boardZoom) {
          boardZoom = settle; applyBoardZoom(false);
        }
        return;
      }
      visited.add(boardZoom);
      boardZoom = best; applyBoardZoom(false);
      // Loop re-measures at the new zoom (rect read forces layout)
      // before any paint, so intermediate zooms are never seen.
    }
    return;
  } else return;
  if (!wall || wall.hidden || !el || !count) return;
  // Wall width, not el.clientWidth: under CSS zoom the wall's
  // layout width is already divided by the zoom factor. Panel
  // padding (~2rem total) comes off the roll-call/awards walls.
  const width = wall.clientWidth -
    (consoleView === "board" ? 0 : 32);
  // Document coordinates, like the awards branch: a viewport-
  // relative top made the fitted zoom depend on scroll position,
  // so a periodic refit while scrolled down resized the wall.
  const top = el.getBoundingClientRect().top + window.scrollY;
  // Measured below-wall height (status line, footer, margins):
  // zero vertical scroll means the whole document fits, not
  // just the wall. At the current zoom this is zoom-invariant.
  const elDocBottom = el.getBoundingClientRect().bottom +
    window.scrollY;
  // MT-004: measure below-wall height from the footer's actual
  // bottom, not scrollHeight — body min-height made scrollHeight
  // the full viewport, so the blank under the footer was counted
  // as content and auto-fit undersized the cards (~55% where
  // 65% fits). The measured step-down loop below still guards
  // the true zero-scroll condition.
  const footEl = document.querySelector("footer");
  const contentBottom = footEl && getComputedStyle(footEl).display !== "none"
    ? footEl.getBoundingClientRect().bottom + window.scrollY
    : document.documentElement.scrollHeight;
  const below = Math.max(16, contentBottom - elDocBottom);
  const availH = window.innerHeight - top - below;
  if (width <= 0 || availH <= 0) return;
  let best = ZOOM_MIN;
  for (let z = 100; z >= ZOOM_MIN; z -= 5) {
    const f = z / 100;
    let height;
    if (singleColH !== null) {
      height = singleColH * f;
    } else {
      const cols = Math.max(1,
        Math.floor((width / f + GAP) / (CARD_W + GAP)));
      const rows = Math.ceil(count / cols);
      height = (rows * cardH + (rows - 1) * GAP) * f;
    }
    if (height <= availH) { best = z; break; }
  }
  if (best !== boardZoom) { boardZoom = best; applyBoardZoom(false); }
  // Measured correction: the formula is geometry, the document
  // is truth. Step down until the whole page fits the viewport
  // height, then probe one step up so the fit is the largest
  // that still fits. Bounded and idempotent at the fixed point.
  for (let i = 0; i < 14 &&
       document.documentElement.scrollHeight > window.innerHeight &&
       boardZoom > ZOOM_MIN; i++) {
    boardZoom = Math.max(ZOOM_MIN, boardZoom - 5);
    applyBoardZoom(false);
  }
  if (boardZoom < 100 &&
      document.documentElement.scrollHeight <= window.innerHeight) {
    const probe = boardZoom + 5;
    boardZoom = probe; applyBoardZoom(false);
    if (document.documentElement.scrollHeight > window.innerHeight) {
      boardZoom = probe - 5; applyBoardZoom(false);
    }
  }
}
// Projector view toggle (user 2026-12-28): wall presentation in
// THIS tab/session. Entering hides toolbar/Activities/Export/
// danger controls and identity codes (body.wall CSS + wallView()
// display paths) and arms auto-fit; "Teacher console" returns,
// restoring the exact pre-wall view and zoom. Console duties are
// untouched: no action guard reads WALL, so auto-end, snapshot,
// and latches keep running while the wall is up. Confined
// ?projector=1 (separate wall machine) never enters here.
let preWallView = null;
const rollcallHintDefault =
  document.getElementById("rollcallHint")?.textContent || "";
function setWall(on) {
  if (PROJECTOR || WALL === on) return;
  if (on) {
    preWallView = consoleView;
    WALL = true;
    // MT-002: projector view lands on the Live Board (pre-wall
    // view is restored on return; Roll Call tab still works).
    consoleView = "board";
    // A detail box opened on the console can carry an identity
    // code in its heading; close it rather than carry it to the wall.
    for (const id of ["cardDetail", "awardDetail"]) {
      const el = document.getElementById(id);
      if (el) { el.hidden = true; el.textContent = ""; }
    }
  } else {
    WALL = false;
    if (preWallView) consoleView = preWallView;
  }
  syncZoomFromStore();   // console/wall zooms are separate
  document.body.classList.toggle("wall", WALL);
  const tcBtn = document.getElementById("teacherConsoleBtn");
  tcBtn.hidden = !WALL;
  tcBtn.textContent = "Teacher console";
  tcBtn.title = "Back to the full teacher console (Activities, Export)";
  const hint = document.getElementById("rollcallHint");
  if (hint) hint.textContent = WALL
    ? "Registered students (read-only on the projector)."
    : rollcallHintDefault;
  applyView();   // awards re-renders: Export/void out, note in (and back)
  render();      // board/roll call re-render: codes out (and back)
  applyBoardZoom(false);
  autoFitZoom();   // each mode fits by its own store/manual flag
  renderUndoBar(); // a live Undo offer reappears on the console
}
window.addEventListener("resize", () => autoFitZoom());
document.getElementById("zoomOut").onclick = () => {
  manualZoom = true;
  boardZoom = Math.max(ZOOM_MIN, boardZoom - ZOOM_STEP); applyBoardZoom();
};
document.getElementById("zoomIn").onclick = () => {
  manualZoom = true;
  boardZoom = Math.min(ZOOM_MAX, boardZoom + ZOOM_STEP); applyBoardZoom();
};
document.getElementById("zoomReset").onclick = () => {
  manualZoom = false;   // back to auto-fit in the current mode
  boardZoom = 100; applyBoardZoom();
  autoFitZoom();
};
applyBoardZoom();

// ------------------------------------------------------------------
// Test mode (?test=N): seed fake students through the same Maps and
// render functions the live listeners feed, with no database access
// (the auth listener returns immediately when TEST, and every
// teacher action has a local branch above). A slow ticker jitters
// scores and refreshes presence so the walls behave as they will in
// class. Nothing is written to the database or to localStorage.
const TEST_NAMES = [
  "Ava", "Liam", "Maya Chen", "Noah", "Zoe", "Eli", "Ivy", "Owen",
  "Ruby", "Leo", "Nora", "Amos", "June", "Silas", "Cleo", "Hugo",
  "Ada", "Felix", "Rosa", "Dante", "Priya", "Kenji", "Lena Park",
  "Marco", "Tara", "Yusuf", "Ingrid", "Omar", "Sana", "Victor",
  "Wren", "Ximena", "Yara", "Zane", "Bianca", "Tomas", "Anya",
  "Ravi", "Elif", "Noor", "Mateo", "Freya", "Idris", "Oscar",
  "Mina", "Hassan", "Greta", "Paul", "Ruth", "Sam",
  "Hana", "Diego", "Aisha", "Boris", "Camille", "Devon", "Esme",
  "Farid", "Gwen", "Hiro",
];
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function testCode() {
  let c = "";
  for (let i = 0; i < 6; i++) {
    c += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return c;
}
// Test-mode round sync (round 13): fake students carry the
// roundId through Arm -> Start -> snapshot exactly as real
// reports do. Without it every fake report was roundId-less, so
// the board filter hid the class once a heat started and the
// snapshot excluded everyone ("report without roundId") — test
// mode could preview walls but never a heat end-to-end.
function syncTestRound() {
  if (!TEST) return;
  const now = Date.now();
  if (config.activeActivity === "pi-tuning") {
    // PI rehearsal seed: deterministic tunings, most submitted once
    // submissions open; one forged bestScore proves re-simulation.
    const tunings = [[8,8],[4,15],[2.5,30],[1.8,45],[12,3],[0.8,60]];
    let i = 0;
    for (const s of students.values()) {
      const [kc, tauI] = tunings[i % tunings.length];
      s.activity = "pi-tuning";
      // Submitted from Stage 2 on (students submit during the
      // experiment window), so the counter/Stage 4 rehearsal
      // shows a realistic X/N before submissions close.
      const sub = i % 7 !== 6 &&
        (["submit","reveal","rematch"].includes(config.roundState) ||
         (config.roundState === "experiment" && +config.heat >= 2));
      s.data = { ...s.data, heat: 0, kc, tauI,
        submitted: sub,
        status: sub ? "SUBMITTED" : "EXPERIMENT",
        bestScore: i === 3 ? 9999 : 0, scoreStep: 0, scoreDist: 0,
        pv: 60, sp: 60, roundId: config.roundId || "" };
      if (config.roundId) s.roundId = config.roundId;
      if (s.connected) s.serverTs = now;
      i++;
    }
    return;
  }
  if (config.activeActivity === "blending" && blendCore) {
    // Deterministic simulated class via the shipped core: strategy
    // by index (coordinated / preset AUTO / tuned / one-sided trip /
    // do-nothing / late joiner), metrics exactly as student reports.
    const heat = [1, 2, 3].includes(+config.heat) ? +config.heat : 1;
    const elapsed = Number.isFinite(+config.startAt)
      ? (now + serverOffset - +config.startAt) / 1000 : null;
    let i = 0;
    for (const [uid, s] of students) {
      s.activity = "blending";
      if (!config.roundId) {
        delete s.roundId; delete s.data.roundId;
        s.data = { ...s.data, heat, status: "STANDBY", cause: "none" };
        s.t = 0;
      } else {
        const g = blendCore.createState(heat, config.jitter210);
        const strat = i % 8;
        if (strat === 7) blendCore.applyLateEntry(g, 30);
        const target = elapsed === null ? 0 // plant s (MT-003 2.5x)
          : Math.min(110, Math.max(0, elapsed * 2.5));
        while (!g.done && g.t + 0.05 <= target + 1e-9) {
          if (heat === 1) {
            const sp = blendCore.spAt(g.sched, g.t);
            if (strat === 3) { g.uhT = 100; g.ucT = 50; }
            else if (strat === 4) { g.uhT = 50; g.ucT = 100; }
            else if (strat === 5) { g.uhT = 50; g.ucT = 50; }
            else {
              const gain = strat === 1 ? 2.5 : strat === 2 ? 6 : 4;
              const S = Math.min(180, Math.max(20,
                100 + gain * (sp.h - g.h)));
              const x = Math.min(95, Math.max(5,
                50 + 2.2 * (sp.T - g.T)));
              g.uhT = Math.min(100, S * x / 100);
              g.ucT = Math.min(100, S * (1 - x / 100));
            }
          } else if (strat === 2 && g.tic && g.lic) {
            g.tic.setTuning(4.5, 12); g.lic.setTuning(4, 24);
          }
          blendCore.stepGame(g, 0.05);
        }
        const m = blendCore.metrics(g);
        s.roundId = config.roundId;
        s.t = g.t;
        s.data = { ...m,
          status: elapsed !== null && elapsed < 0 ? "COUNTDOWN"
            : blendCore.statusOf(g, "RUNNING"),
          roundId: config.roundId };
        // Board history: level + temp series to current t.
        const pts = [], tpts = [];
        const g2 = blendCore.createState(heat, config.jitter210);
        if (strat === 7) blendCore.applyLateEntry(g2, 30);
        while (!g2.done && g2.t + 0.05 <= target + 1e-9) {
          if (heat === 1) {
            const sp = blendCore.spAt(g2.sched, g2.t);
            if (strat === 3) { g2.uhT = 100; g2.ucT = 50; }
            else if (strat === 4) { g2.uhT = 50; g2.ucT = 100; }
            else if (strat === 5) { g2.uhT = 50; g2.ucT = 50; }
            else {
              const gain = strat === 1 ? 2.5 : strat === 2 ? 6 : 4;
              const S = Math.min(180, Math.max(20,
                100 + gain * (sp.h - g2.h)));
              const x = Math.min(95, Math.max(5,
                50 + 2.2 * (sp.T - g2.T)));
              g2.uhT = Math.min(100, S * x / 100);
              g2.ucT = Math.min(100, S * (1 - x / 100));
            }
          } else if (strat === 2 && g2.tic && g2.lic) {
            g2.tic.setTuning(4.5, 12); g2.lic.setTuning(4, 24);
          }
          blendCore.stepGame(g2, 0.05);
          if (Math.abs(g2.t % 2) < 0.026 || g2.done) {
            pts.push([+g2.t.toFixed(1), +g2.h.toFixed(1)]);
            tpts.push([+g2.t.toFixed(1), +g2.T.toFixed(1)]);
          }
        }
        history[uid] = { ...(history[uid] || {}), pv: pts, temp: tpts };
        mergePoints(uid, { pv: pts, temp: tpts });
      }
      if (s.connected) s.serverTs = now;
      i++;
    }
    return;
  }
  if (config.activeActivity === "distillation") {
    // Deterministic simulated class via the shipped core
    // (unit300-core.js), strategy by index like the blending seed:
    // coordinated / weak / overcorrecting manual, one-valve-only,
    // do-nothing; tuning variants in Round 2; measured-matrix
    // variants (+ fallback/partial) in Round 3. Every sync
    // recomputes from elapsed — the previous fallback wrote only
    // when roundId changed, freezing the class in COUNTDOWN with a
    // prefilled score (F07) for the whole round. Pre-start data
    // carries no total/score and rank 0, exactly as student
    // reportData() does before the start.
    const heat = [1, 2, 2.5, 3].includes(+config.heat) ? +config.heat : 1;
    const elapsed = Number.isFinite(+config.startAt)
      ? (now + serverOffset - +config.startAt) / 1000 : null;
    const dur = heatDuration("distillation", heat) ?? 130;
    const preStart = elapsed === null || elapsed < 0;
    const target = elapsed === null ? 0 // plant s (MT-003)
      : Math.min(dur, Math.max(0,
          elapsed * heatTimeScale("distillation", heat)));
    const stripPreStart = (d) => {
      if (!preStart) return d;
      delete d.total; delete d.score;
      d.subTop = 0; d.subBot = 0; d.bothEnds = 0; d.rank = 0;
      return d;
    };
    // Seeded step-test record: measured matrix per student (one
    // fallback, one partial — Closest Matrix is MEASURED-only).
    const stepSeed = (i) => {
      const strat = i % 8, e = (strat - 3) * 0.012 + 0.006 + (i % 3) * 0.004;
      const entered = strat === 6 ? [-0.22, 0.05, -0.05, 0.22]
        : [-0.20 + e, 0.18 - e * 0.7, -0.15 + e * 0.5, 0.22 - e];
      const source = strat === 6 ? "FALLBACK"
        : strat === 7 ? "PARTIAL" : "MEASURED";
      const trueM = [-0.20, 0.18, -0.15, 0.22];
      const mErr = Math.hypot(...entered.map((v, k) => v - trueM[k])) /
        Math.hypot(...trueM);
      return stripPreStart({ heat, roundId: config.roundId,
        status: preStart ? "COUNTDOWN"
          : elapsed >= 150 ? "FINISHED" : "RUNNING",
        pvTop: 76, pvBot: 104, spTop: 76, spBot: 104, loadPct: 42,
        survivedS: target, joinedElapsed: 0,
        matrixSource: source,
        matrixEntered00: +entered[0].toFixed(3),
        matrixEntered01: +entered[1].toFixed(3),
        matrixEntered10: +entered[2].toFixed(3),
        matrixEntered11: +entered[3].toFixed(3),
        ...(source === "MEASURED"
          ? { matrixError: +mErr.toFixed(3) } : {}),
        rank: preStart ? 0
          : Math.max(0, 1000 - 100 * Math.min(mErr, 10)) });
    };
    // Fallback if the core module ever fails to load: still advance
    // with elapsed, per-student spread, no prefilled score.
    const fallbackSeed = (i) => {
      const softTop = 18 + ((i * 37) % 90), softBot = 16 + ((i * 53) % 90);
      const subTop = Math.max(0, 500 - 3.2 * softTop);
      const subBot = Math.max(0, 500 - 3.2 * softBot);
      const frac = dur ? target / dur : 0;
      return stripPreStart({ heat, roundId: config.roundId,
        status: preStart ? "COUNTDOWN"
          : target >= dur ? "FINISHED" : "RUNNING",
        pvTop: 75 + ((i % 5) - 2) * 0.4, pvBot: 105 + ((i % 4) - 1.5) * 0.4,
        spTop: 75, spBot: 105, loadPct: 42 + (i % 7),
        softIaeTop: +(softTop * frac).toFixed(2),
        softIaeBot: +(softBot * frac).toFixed(2),
        rawIaeSum: +((softTop + softBot) * 1.4 * frac).toFixed(2),
        subTop: +subTop.toFixed(2), subBot: +subBot.toFixed(2),
        total: +(subTop + subBot).toFixed(2),
        bothEnds: +Math.min(subTop, subBot).toFixed(2),
        travelPct: 80 + (i * 29) % 240, survivedS: target,
        peakTop: 77 + (i % 4) * 0.5, peakBot: 106 + (i % 3) * 0.5,
        minBot: 102.5, peakLoadPct: 55 + (i % 6) * 4, minLoadPct: 40,
        amberEntered: 0, recovered: 0, settledAtEnd: 1,
        joinedElapsed: 0, rank: 1000 + subTop + subBot });
    };
    const runSeeded = (i, collect) => {
      const strat = i % 8;
      let opts = {};
      if (heat === 3) {
        if (strat === 7)
          opts = { matrix: [[-0.22, 0.05], [-0.05, 0.22]],
            matrixSource: "PARTIAL" };
        else if (strat !== 6) {
          const e = (strat - 3) * 0.012 + 0.006 + (i % 3) * 0.004;
          opts = { matrix: [[-0.20 + e, 0.18 - e * 0.7],
                    [-0.15 + e * 0.5, 0.22 - e]],
            matrixSource: "MEASURED" };
        } // strat 6: no matrix -> labelled FALLBACK
      }
      const g = distCore.createState(heat, config.jitter300, opts);
      if (heat === 2) {
        const tun = [[5, 18, 5.3, 22], [2.5, 30, 2.6, 36],
          [9, 12, 9.5, 14], [0.8, 60, 0.8, 60], [5, 18, 0.5, 60],
          [12, 8, 12, 9], [3.5, 24, 3.8, 28], [5, 18, 5.3, 22]][strat];
        const f = 1 + ((i * 37) % 5 - 2) * 0.04;
        g.loops[0].setTuning(tun[0] * f, tun[1]);
        g.loops[1].setTuning(tun[2] * f, tun[3]);
      }
      const pts = [], bpts = [];
      let guard = 0;
      while (!g.done && g.t + 0.05 <= target + 1e-9 && guard++ < 20000) {
        if (heat === 1 && g.t >= g.stepT) {
          const eTop = g.plant.top - g.sp[0];
          const eBot = g.sp[1] - g.plant.bot;
          const cl = (v) => Math.min(100, Math.max(0, v));
          if (strat === 5) { /* do nothing */ }
          else if (strat === 3) g.manDem = [cl(35 + 14 * eTop), 38];
          else if (strat === 4) g.manDem = [35, cl(38 + 14 * eBot)];
          else if (strat === 0 || strat === 7)
            g.manDem = [cl(35 + 14 * eTop - 6 * eBot),
                        cl(38 + 14 * eBot - 6 * eTop)];
          else {
            const k = [16, 9, 26, 14, 14, 0, 40, 12][strat] *
              (1 + ((i * 37) % 5 - 2) * 0.04);
            g.manDem = [cl(35 + k * eTop), cl(38 + k * eBot)];
          }
        }
        distCore.stepGame(g, 0.05);
        if (collect && (Math.abs(g.t % 2) < 0.026 || g.done)) {
          pts.push([+g.t.toFixed(1), +g.plant.top.toFixed(1)]);
          bpts.push([+g.t.toFixed(1), +g.plant.bot.toFixed(1)]);
        }
      }
      return { g, pts, bpts };
    };
    let i = 0;
    for (const [uid, s] of students) {
      s.activity = "distillation";
      if (!config.roundId) {
        delete s.roundId; delete s.data.roundId;
        s.data = { heat, status: "STANDBY", pvTop: 76, pvBot: 104,
          spTop: 76, spBot: 104, loadPct: 42, rank: 0,
          joinedElapsed: 0 };
        s.t = 0;
      } else if (heat === 2.5) {
        s.roundId = config.roundId; s.t = target;
        s.data = stepSeed(i);
      } else if (distCore?.createState && distCore?.stepGame &&
          distCore?.metrics && distCore?.statusOf) {
        try {
          const { g, pts, bpts } = runSeeded(i, true);
          s.roundId = config.roundId; s.t = g.t;
          s.data = stripPreStart({ ...distCore.metrics(g),
            status: preStart ? "COUNTDOWN"
              : distCore.statusOf(g, "RUNNING"),
            roundId: config.roundId });
          history[uid] = { ...(history[uid] || {}),
            pvTop: pts, pvBot: bpts };
          mergePoints(uid, { pvTop: pts, pvBot: bpts });
        } catch {
          s.roundId = config.roundId; s.t = target;
          s.data = fallbackSeed(i);
        }
      } else {
        s.roundId = config.roundId; s.t = target;
        s.data = fallbackSeed(i);
      }
      if (s.connected) s.serverTs = now;
      i++;
    }
    return;
  }
  const heat = Number.isFinite(+config.heat) ? +config.heat : 1;
  const duration = heatDuration(config.activeActivity || "tank-level",
    heat) ?? 85;
  const elapsed = Number.isFinite(+config.startAt)
    ? (now + serverOffset - +config.startAt) / 1000 : null;
  let testIdx = 0;
  for (const s of students.values()) {
    if (config.activeActivity) s.activity = config.activeActivity;
    s.data.heat = heat;
    // Set-and-run tuning rounds: most fake students submit during
    // the running window so the X/N counter rehearses truthfully.
    const tuning = config.activeActivity === "tank-level" &&
      [2, 3].includes(heat) && !!config.roundId;
    s.data.submitted = tuning && testIdx % 7 !== 6;
    if (tuning) {
      s.data.kc = 1 + (testIdx % 5) * 0.4;
      s.data.tauI = heat === 3 ? 6 + (testIdx % 5) * 3 : null;
      s.data.bestScore = 600 + (testIdx % 9) * 40;
    }
    testIdx++;
    if (config.roundId) {
      s.roundId = config.roundId;
      s.data.roundId = config.roundId;
      s.data.joinedElapsed = 0;
      if (elapsed !== null) {
        const plantElapsed = elapsed *
          heatTimeScale(config.activeActivity, heat); // MT-003
        s.t = Math.min(duration, Math.max(0, plantElapsed));
        s.data.status = elapsed < 0 ? "COUNTDOWN"
          : plantElapsed >= duration ? "FINISHED" : "RUNNING";
        if (s.data.status === "FINISHED") s.data.survived = duration;
      }
      if (s.connected) s.serverTs = now;
    } else if (config.activeActivity) {
      // Armed, no round yet: standby reports carry no roundId
      // (a roundId here would read as a stale previous round).
      delete s.roundId;
      delete s.data.roundId;
      s.data.status = "STANDBY";
      s.t = 0;
      if (s.connected) s.serverTs = now;
    }
  }
}
function seedTest(n) {
  students.clear(); roster.clear(); history = {}; sparkChoice.clear();
  config = { joining: "closed", admitSlots: 0, sortBy: "score", sparkKey: "score",
    roundState: "locked" };
  // Plot previews: ?test=N&plot=dual (or trend-axis, xy, bar) seeds
  // the board with that plot type, so each stage-3 visual can be
  // seen at class scale before an activity uses it. The seeded
  // second series ("sp", a slow setpoint drift) serves dual and xy.
  const plotParam = new URLSearchParams(location.search).get("plot");
  if (["trend", "trend-axis", "dual", "xy", "bar"].includes(plotParam)) {
    config.plot = plotParam;
    config.sparkKey2 = "sp";
    if (plotParam === "bar") { config.barMin = 0; config.barMax = 1000; }
  }
  const now = Date.now();
  for (let i = 0; i < n; i++) {
    const name = TEST_NAMES[i % TEST_NAMES.length];
    const uid = `test-${i + 1}`;
    const code = testCode();
    roster.set(uid, { name, normalized: normalizeName(name), code,
      status: "active", joinedAt: now - (n - i) * 45_000 });
    const live = i % 9 !== 4;   // a few not reporting, like a real class
    let score = 100 + Math.floor(Math.random() * 880);
    const pts = [];
    let v = Math.max(0, score - 60);
    for (let t = 0; t <= 30; t += 2) {
      v = Math.max(0, v + Math.round((Math.random() - 0.42) * 18));
      pts.push([t, v]);
    }
    score = pts[pts.length - 1][1];
    const sps = pts.map(([t]) =>
      [t, Math.round(50 + 18 * Math.sin(t / 10 + (i + 1) * 0.7))]);
    const pvs = pts.map(([t], j) => [t, Math.max(0, Math.min(100,
      45 + 20 * Math.sin(t / 9 + i) + j))]);
    history[uid] = { score: pts, sp: sps, pv: pvs,
      cmd: pvs.map(([t]) => [t, 55]), stem: pvs.map(([t]) => [t, 52]) };
    mergePoints(uid, { pv: pvs, sp: sps,
      cmd: history[uid].cmd, stem: history[uid].stem });
    students.set(uid, {
      code, name, activity: "tank-level", schema: 1, seq: 100 + i,
      t: 30, clientTs: now, serverTs: live ? now : now - 60_000,
      connected: live,
      data: { score, rank: 1000 + score, iae: 1000 - score,
              // softIae/finalError/recoveryPeak seeded too (round
              // 6): without them every test student was award-
              // ineligible and the Awards preview showed no winner.
              softIae: (1000 - score) / 1.7,
              level: +(40 + Math.random() * 20).toFixed(1),
              pv: +(40 + Math.random() * 20).toFixed(1),
              sp: sps[sps.length - 1][1], valve: 50, survived: 85,
              settleTime: +(10 + Math.random() * 30).toFixed(1),
              overshoot: +(Math.random() * 6).toFixed(1),
              valveTravel: Math.round(100 + Math.random() * 300),
              peakLevel: +(60 + Math.random() * 35).toFixed(1),
              recoveryPeak: -1,
              finalError: +(Math.random() * 3 - 1.5).toFixed(1),
              heat: 1, status: "RUNNING", joinedElapsed: 0 },
      series: { score: pts.slice(-4), sp: sps.slice(-4) },
    });
  }
  render();
  // Round 47: seeding (initial + TEST-bar refill) must refresh
  // the toolbar gate/joining state too — render() alone left
  // Projector/Export/Reset in their pre-seed disabled state.
  refreshToolbarGate();
  renderJoinState();
}
if (TEST) {
  document.getElementById("roomChip").textContent = "TEST · fake students";
  document.getElementById("loginPanel").hidden = true;
  document.getElementById("console").hidden = false;
  const bar = document.getElementById("testBar");
  bar.hidden = false;
  let currentTestCount = testCount;
  const markTestCount = () => bar.querySelectorAll("button[data-n]")
    .forEach((b) => b.setAttribute("aria-pressed",
      String(+b.dataset.n === currentTestCount)));
  bar.querySelectorAll("button[data-n]").forEach((b) => {
    b.onclick = () => {
      if (consoleBusy()) {
        showActionError(localRefusal(
          `Test students NOT changed: "${consoleActionInFlight}" ` +
          `is still in progress — wait for it to finish first.`));
        return;
      }
      currentTestCount = +b.dataset.n;
      seedTest(currentTestCount);
      markTestCount();
    };
  });
  seedTest(currentTestCount);
  markTestCount();
  // Test-only handle (never live): battery drives the round clock
  // and inspects config/records without waiting out a full round.
  window.__MT_TEST = {
    config: () => ({ ...config }),
    records: () => [...resultsRecords.values()],
    setStartAt: (ms) => { config.startAt = ms; syncTestRound();
      timersKey = null; scheduleRoundTimers(); render(); },
    standingsText: () => document.getElementById("awardsView")
      ?.innerText || "",
  };
  clearConsoleLoadWatchdog();   // test preview is up (round 23)
  setInterval(() => {
    const now = Date.now();
    syncTestRound();   // roundId/status/heat-clock t follow config
    for (const [uid, s] of students) {
      if (!s.connected) continue;
      if (config.activeActivity === "pi-tuning" ||
          config.activeActivity === "blending" ||
          config.activeActivity === "distillation") {
        s.serverTs = now; continue;
      }
      s.data.heat = +config.heat || 1;
      if (s.data.status !== "FINISHED") {
        s.data.score = Math.max(0,
          s.data.score + Math.round((Math.random() - 0.45) * 24));
      }
      s.data.softIae = (1000 - s.data.score) / 1.7;
      s.data.iae = s.data.softIae;
      s.data.rank = 1000 + s.data.score;
      s.serverTs = now;
      if (!config.roundId) s.t += 2;   // preview clock only
      const pts = history[uid]?.score;
      if (pts) {
        pts.push([s.t, s.data.score]);
        if (pts.length > 200) pts.splice(0, pts.length - 200);
      }
      const sps = history[uid]?.sp;
      if (sps) {
        const idx = +uid.split("-")[1] || 0;
        s.data.sp = Math.round(50 + 18 * Math.sin(s.t / 10 + idx * 0.7));
        sps.push([s.t, s.data.sp]);
        if (sps.length > 200) sps.splice(0, sps.length - 200);
      }
    }
    render();
  }, 2000);
}

initDrainSoundControls();
renderConnectivity();
setInterval(() => {   // presence ageing between events
  renderConnectivity();   // offline duration stays honest
  renderBoardOnly();
  updateActivityStates();   // connected count while armed/running
}, 2000);
setInterval(updateHeatClocks, 250);   // heat clock / countdown label
