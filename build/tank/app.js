
clearTimeout(window.__tankLoadTimer); // module + imports loaded
import { MoeFirebaseReporter, signInStudent, studentApp } from "../firebase-reporter.js";
import { DEFAULT_ROOM } from "../firebase-config.js";
import { getDatabase, ref, onValue } from
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { createState, advanceTo, applyLateEntry, recomputeLateEntry,
         setValve, spAt, heatDef,
         metrics, statusOf, score, serialize, restore, DEADBAND,
         deriv, validStepDelay, effectiveSteps, uSteady, valveTau,
         scoreChargeFor, isAutoHeat,
         simulateAutoRun } from "../tank-core.js";

const $ = (id) => document.getElementById(id);
const room = new URLSearchParams(location.search).get("room") || DEFAULT_ROOM;
$("roomChip").textContent = `Room · ${room}`;
const hubHref = `index.html?room=${encodeURIComponent(room)}`;
$("hubLink").href = hubHref;
// MT-003 D ?test=1 hook (FORK-4 [4A]): explicit offline/practice
// enablement only. Absent or any other value: student flow unchanged.
const MT003_TEST = new URLSearchParams(location.search).get("test") === "1";
window.__mt003Test = MT003_TEST;

// ── Math panel (7-step): slim, collapsible, stage-focused ─────
// Shows only the current round's 1-2 equations + intuition;
// earlier rounds collect in the 'Equations so far' drawer.
// Wired before any Firebase work so it works in standby/offline.
// Solo practice round buttons show only when no room round is
// armed/running (in a room the page locks to the armed heat).
const ROUND_SUB = {
  1: "Round 1 · Manual, ideal valve · Overflow ends that student's round",
  2: "Round 2 · Manual, real lagged valve · Overflow ends that student's round",
  3: "Round 3 · Manual, Measured Drain · Overflow ends that student's round",
  4: "Round 4 · Set-and-run P-only · Submit your best score",
  5: "Round 5 · Set-and-run PI · Submit your best score",
};
let panelHeat = null;
function syncStagePanel(heatNo) {
  if (panelHeat === heatNo) return;
  panelHeat = heatNo;
  $("mbTitle").textContent = `Math — Round ${heatNo}`;
  $("unitSub").textContent = ROUND_SUB[heatNo] || ROUND_SUB[1];
  document.querySelectorAll(".mb-stage").forEach((el) => {
    el.hidden = +el.dataset.stage !== heatNo;
  });
  document.querySelectorAll("[data-sofar]").forEach((el) => {
    el.hidden = +el.dataset.sofar > heatNo;
  });
  document.querySelectorAll("[data-practice]").forEach((btn) => {
    btn.setAttribute("aria-pressed",
      String(+btn.dataset.practice === heatNo));
  });
}
$("mbCollapse").addEventListener("click", () => {
  const body = $("mbBody");
  const show = body.hidden;
  body.hidden = !show;
  $("mbCollapse").textContent = show ? "Hide" : "Show";
  $("mbCollapse").setAttribute("aria-expanded", String(show));
});
document.querySelectorAll("[data-practice]").forEach((btn) => {
  btn.addEventListener("click", () =>
    setPracticeRound(+btn.dataset.practice));
});

let config = {};            // room config: round-control keys (spec §2)
let state = null;           // tank-core state for the current round
let roundKey = null;        // roundId the state belongs to
let phase = "STANDBY";      // STANDBY|COUNTDOWN|RUNNING|ENDED
let removed = false, waiting = false;
let history = [];           // {t, pv, sp} at 10 Hz for the trend
let lastSampleWall = -1;
let lastSpectatorMirrorWall = 0;    // performance.now() of last reporter sample
let lastSaveWall = 0;
let returnDeadline = null;  // auto-return to hub after heat end
let returnCancelled = false;
let returnRound = null;     // round the auto-return/cancel belongs to
let returnAnnounced = null; // last SR countdown bucket announced
let brakeLatch = null;      // "rising"|"falling": brake-line hysteresis
let brakeSettled = null;    // braked short of band: coast, don't flip-flop
let brakeSp = null;         // SP the latch/settled state was earned against
let registered = false;     // roster identity confirmed for this uid
let identityResolved = false; // init/listener has answered either way
let signInRetrying = false; // round 48: init failed, boot loop retrying
let spectator = false;      // another tab holds the round tab lock (A2)
let endedNoResult = false;  // arrived after ENDED with no saved state
// Round 33: endedNoResult also covers a first entry at/after the
// buzzer while config still says "running" (auto-end lands at
// duration+3 s, later under delay): that entrant used to mint a
// score-0 FINISHED state ranking above every overflowed student,
// award-eligible with presentEarly. The no-result identity is
// kept so applyConfig (every tick) does not re-enter and reset
// the provisional entry instant, and so a uid/heat change or a
// spectator takeover still re-evaluates saved state.
let noResultRound = null, noResultHeat = null;
let postBuzzerProvisional = null; // {roundId, heatNo, entryWallMs}
function setEndedNoResult(round, heatNo) {
  endedNoResult = true;
  noResultRound = round || null;
  noResultHeat = heatNo || null;
}
function clearEndedNoResult() {
  endedNoResult = false;
  noResultRound = null; noResultHeat = null;
  postBuzzerProvisional = null;
}
let enteredRound = null;    // roundId this student actually entered
let previewRound = null;    // roundId shown as unregistered preview
// Round 49: a preview state (armed standby, or unregistered
// running preview) was never entered by this student. It must
// never become an ENDED result, a report, or a saved heat:
// armed -> ended (or registering after the end) used to preserve
// the t=0 preview as a score-1000 finisher, report rank 2000,
// and save it as the round's result. Entered state always wins:
// enterRound clears previewRound, so enteredRound === roundKey
// means the state on screen is a real entered heat.
const isPreviewState = () => !!state && previewRound !== null &&
  previewRound === roundKey && enteredRound !== roundKey;
let lastSpVisual = null;    // SP last rendered running (step flash)
let spVisualRound = null;
let spFlashTimer = null;
let stateUid = null;        // uid the current state was loaded under
let connOnline = null;      // .info/connected; null = unknown yet
let configError = false;    // config listener failed; retrying
let reporterOk = null;      // last reporter write result
let reporterRunning = false; // local view of reporter.start()/stop()
let lastAnnounced = "";     // aria-live: phase changes only
let lastSrStatusBucket = null; // 10 s bucket last announced to SR users
let proximityAnnounced = false; // >=95% warning latched until level falls
let lastSpObserved = null;  // SP last seen running; a change = a step (SR)
let spObservedRound = null; // round lastSpObserved belongs to
let valveAnnounceTimer = null; // debounce for SR valve-change feedback
let lastCoachKey = null;    // SR coaching category last announced
let lastCoachAt = -Infinity; // performance.now() of last coaching cue
let coachTimer = null;      // pending throttled coaching cue
let wasInRound = false;     // this page saw an armed/live/ended round
let disarmReturning = false; // disarm -> hub navigation already issued
let prevControlsLive = false;
let lastFocusKey = "";      // one focus placement per transition
const tabId = Math.random().toString(36).slice(2) + Date.now().toString(36);
const stepDelay = () => validStepDelay(config.stepDelay);

// --- Clock: server offset with readiness gate + monotonic anchor --------
// Integration does not start until the Firebase server offset is known
// (waiting up to 15 s; only then a warned local-clock fallback), and
// elapsed time then runs
// off a monotonic anchor so wall-clock jumps cannot move the heat.
const bootMono = performance.now();
let offsetKnown = false, clockWarning = false;
let lastOffsetMs = null; // latest server offset, for entry recompute
let pendingOffsetMs = null; // numeric offset delivered while disconnected
let clockJumped = false; // wall clock ran ahead of monotonic (suspend)
let clockCorrected = false; // late server offset replaced fallback (r18)
let anchor = null; // {mono, server, offset} ms
function anchorClock(offsetMs, { reanchorBeforeStart = false } = {}) {
  // First anchor wins once the heat is running — a late offset must
  // never re-anchor mid-heat and shift elapsed time under a running
  // integration (A4). Exceptions: before the heat starts, a real
  // server offset may replace the warned local-clock fallback (or
  // refine an earlier anchor) — nothing has integrated yet. And
  // (round 18) if the fallback anchored a running heat, the offset
  // may replace it any time before finish/overflow, not only before
  // the first step: reconnecting after the step used to leave the
  // student on a skewed local clock for the whole heat, decided by
  // listener arrival order. Re-anchoring is truthful either way —
  // if corrected elapsed is ahead of state.t, the next advanceTo
  // integrates the whole gap under the valve position left set
  // (like the suspend path); if it is behind state.t, clockAhead
  // locks controls until it catches up, so no playing time is
  // gained and integrated error is never rewound. "Before start"
  // is judged by the teacher-written round state plus an
  // unadvanced state, not by the possibly-skewed fallback clock.
  const beforeStart = phase !== "RUNNING" && phase !== "ENDED" &&
    !["running", "ended"].includes(config.roundState) &&
    (!state || (state.t === 0 && state.overflowT === null &&
                !state.finished));
  // Round 24: also COUNTDOWN — a behind-server laptop on the
  // fallback anchor still shows countdown after the real start, and
  // phase is derived from that same skewed clock, so requiring
  // RUNNING left the wrong anchor (and locked controls) in place.
  const fallbackRunning = clockWarning && phase !== "ENDED" &&
    state && state.overflowT === null && !state.finished;
  if (anchor && !(reanchorBeforeStart &&
      (beforeStart || fallbackRunning))) return false;
  if (anchor && fallbackRunning) {
    clockCorrected = true;
    $("srAlert").textContent =
      "Clock sync recovered. Round timing has been corrected to " +
      "the class clock.";
  }
  anchor = { mono: performance.now(), server: Date.now() + offsetMs,
             offset: offsetMs };
  return true;
}
// Round 41: a server offset counts as known only after a
// .info/connected === true delivery. The pre-sync offset delivery
// is null, and the old `snap.val() || 0` turned it into a "known"
// offset of 0: a skewed laptop loading/reloading mid-heat anchored
// to its raw local clock, the 15 s warned fallback never fired,
// entry was never provisional, and the real offset arriving later
// could not re-anchor a running heat. Now null (or any non-number)
// never counts, a numeric delivery while disconnected is buffered
// rather than known, and a legitimately ~0 offset delivered after
// connected counts like any other number. attachClockListeners
// also attaches the offset listener only after the first
// connected-true, so the pre-sync delivery is never even seen;
// the buffer covers a later disconnect/reconnect ordering race.
function acceptServerOffset(offset) {
  const first = !offsetKnown;
  offsetKnown = true;
  lastOffsetMs = offset;
  // Before the heat starts, or any time before finish if the
  // warned local-clock fallback anchored the heat (round 18),
  // this replaces the fallback and clears its warning; a real
  // anchor is never replaced mid-heat (A4).
  if (anchorClock(offset, { reanchorBeforeStart: true })) {
    clockWarning = false;
  }
  // Entry charged from the unsynchronized clock (round 24):
  // recompute joinedElapsed/lateCharge from the corrected
  // entry instant now that the offset is known, whether or not
  // the anchor itself was replaced.
  if (recomputeProvisionalEntry()) { renderPhase(); render(); }
  if (first) updateConnStatus();
}
function onServerOffsetDelivery(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (connOnline !== true) { pendingOffsetMs = value; return false; }
  pendingOffsetMs = null;
  acceptServerOffset(value);
  return true;
}
function onConnectedDelivery(value) {
  connOnline = value === true;
  if (connOnline && pendingOffsetMs !== null) {
    const offset = pendingOffsetMs;
    pendingOffsetMs = null;
    acceptServerOffset(offset);
  }
  updateConnStatus();
}
// Suspend/sleep sanity (round 17): performance.now() pauses while
// the machine sleeps on some platforms, so a sleeping laptop used
// to resume the remaining heat minutes after the class finished —
// and a late-played finish could latch as a finisher. The wall
// clock does not pause: if wall elapsed runs >5 s ahead of the
// monotonic heat clock, the heat clock kept running in reality.
// Re-anchor monotonic to wall so elapsed() jumps to the truth; the
// next advanceTo then integrates the whole gap under the valve
// position left set (the tank kept moving unattended), which may
// truthfully finish or overflow the heat. Forward jumps only: a
// wall clock set backwards never rewinds a heat.
function checkSuspend() {
  if (!anchor || !Number.isFinite(config.startAt)) return false;
  if (phase !== "RUNNING" && phase !== "COUNTDOWN") return false;
  const wallElapsed = (Date.now() + anchor.offset - config.startAt) / 1000;
  const monoElapsed = elapsed();
  if (!Number.isFinite(wallElapsed) || !Number.isFinite(monoElapsed) ||
      wallElapsed - monoElapsed <= 5) return false;
  anchor.mono -= (wallElapsed - monoElapsed) * 1000;
  if (!clockJumped) {
    clockJumped = true;
    $("srAlert").textContent =
      "Round clock kept running while this computer slept. " +
      "The level kept moving with the valve where you left it.";
  }
  return true;
}
const serverNow = () => anchor
  ? anchor.server + (performance.now() - anchor.mono)
  : Date.now();
// Integration gate: no state advances until the clock is anchored
// (server offset known, or the 15 s warned timeout in the tick).
const clockReady = () => anchor !== null;
const elapsed = () =>
  Number.isFinite(config.startAt) ? (serverNow() - config.startAt) / 1000 : -Infinity;
// Resumed state ahead of the class clock (skewed anchor on a previous
// load): controls stay locked until elapsed catches up to state.t,
// so the gap is not free valve-moving/planning time.
// Set-and-run (auto) rounds are EXEMPT: a Run legitimately plays
// the 45 s schedule back fast, so state.t runs ahead of wall-clock
// elapsed by design. Locking on that showed a false "SYNCING THE
// ROUND CLOCK" after every run/reload (2026-12-30). The guard
// stays for real-time manual rounds (R1/R4), where state ahead of
// the class clock really is gained planning time.
const clockAhead = () => !!state && phase === "RUNNING" &&
  !isAutoHeat(state.heat) &&
  Number.isFinite(elapsed()) && state.t > elapsed() + 0.25;
const controlsLive = () =>
  (MT003_TEST && state && !isAutoHeat(state.heat) &&
   state.overflowT === null && !state.finished) ||
  (phase === "RUNNING" && state && !isAutoHeat(state.heat) &&
  !endedNoResult && !isPreviewState() &&
  state.overflowT === null &&
  !state.finished && registered && !spectator && !removed &&
  clockReady() && !clockAhead());

// --- Resume persistence: state + bounded trend history -------------------
// Resume key includes uid (A2): a different student on the same
// browser never inherits another student's saved heat.
const storeKey = (key) =>
  `moeterm-tank-${room}-${reporter.uid || "anon"}-${key}`;
// Round 27: prune old round saves. One ~15 KB save per roundId
// (per uid/room) was never deleted, so a shared Chromebook
// profile accumulated megabytes until quota silently broke
// resume/tab-lock — and identity writes sharing the same
// storage. Keep the current round's save plus the newest few
// others (across uids: past rounds are never resumed); stale
// tab locks (>1 day, not the current one) go too.
let lastPrunedRound = null;
// Round 44: a tab-lock timestamp counts only if it is a finite
// number not in the future. A lock written while the laptop clock
// was ahead, then orphaned by a clock correction, otherwise read
// as fresh until that future instant + 1.5 s and locked every
// later tab out as spectator for the whole heat; a malformed ts
// (string/object) did the same indefinitely via NaN age.
const lockTsFresh = (ts, now, maxAge) =>
  typeof ts === "number" && Number.isFinite(ts) &&
  ts <= now && now - ts <= maxAge;
function pruneOldSaves(keepOthers = 3) {
  try {
    const current = roundKey ? storeKey(roundKey) : null;
    let currentLock = null;
    try { currentLock = lockKey(); } catch { /* uid not ready */ }
    const saves = [];
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keys.push(k);
    }
    for (const k of keys) {
      if (k.startsWith("moeterm-tank-lock-")) {
        if (k === currentLock) continue;
        let ts = 0;
        try { ts = JSON.parse(localStorage.getItem(k) || "null")?.ts || 0; }
        catch { /* unparseable lock: treat as stale */ }
        if (!lockTsFresh(ts, Date.now(), 86400000))
          localStorage.removeItem(k);
      } else if (k.startsWith("moeterm-tank-") && k !== current) {
        let savedAt = 0;
        try {
          savedAt = JSON.parse(localStorage.getItem(k) || "null")?.savedAt || 0;
        } catch { /* legacy/corrupt save: oldest, pruned first */ }
        saves.push({ k, savedAt });
      }
    }
    saves.sort((a, b) => b.savedAt - a.savedAt);
    for (const { k } of saves.slice(keepOthers)) localStorage.removeItem(k);
  } catch { /* storage blocked: pruning is best-effort */ }
}
function saveLocal(force = false) {
  if (MT003_TEST) return; // MT-003 D: practice never overwrites a saved heat
  // Round 49: never save a preview. An armed-standby preview saved
  // on visibilitychange/beforeunload was later restored by
  // enterRound as an entered t=0 heat, dodging the late-entry
  // charge; an ended preview saved as a fabricated result.
  if (!state || !roundKey || spectator || !registered || !reporter.uid ||
      isPreviewState()) return;
  const now = performance.now();
  if (!force && now - lastSaveWall < 500) return;
  lastSaveWall = now;
  const payload = JSON.stringify({
    v: 2,
    savedAt: Date.now(),
    state: serialize(state),
    // 10 Hz x longest heat = 750 points; bounded and rounded.
    // Rounding t to 0.1 s can collapse two points >=0.09 s apart
    // into one bucket: dedupe (keep last) so saved history t is
    // strictly increasing (battery mono check, 2026-12-28).
    history: history.slice(-1000)
      .map((p) => [+p.t.toFixed(1), +p.pv.toFixed(1), +p.sp])
      .filter((p, i, a) => i === a.length - 1 || a[i + 1][0] > p[0]),
  });
  try {
    localStorage.setItem(storeKey(roundKey), payload);
  } catch {
    // Quota: drop every non-current save and retry once before
    // giving up on resume for this heat.
    pruneOldSaves(0);
    try { localStorage.setItem(storeKey(roundKey), payload); }
    catch { /* storage full/blocked: heat continues, resume just won't */ }
    return;
  }
  if (lastPrunedRound !== roundKey) {
    lastPrunedRound = roundKey;
    pruneOldSaves();
  }
}
function loadLocal(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(key)) || "null");
    if (!raw) return null;
    if (raw.v === 2) {
      const s = restore(raw.state);
      if (!s) return null;
      const hist = (Array.isArray(raw.history) ? raw.history : [])
        .filter((p) => Array.isArray(p) && p.every(Number.isFinite))
        .slice(-1000)
        .map(([t, pv, sp]) => ({ t, pv, sp }))
        // Old saves may carry duplicate rounded t (see saveLocal):
        // keep strictly increasing only.
        .reduce((a, p) => (a.length && p.t <= a[a.length - 1].t
          ? a : [...a, p]), []);
      return { state: s, history: hist };
    }
    const s = restore(raw); // pre-v2 save: state only
    return s ? { state: s, history: [] } : null;
  } catch { return null; }
}
addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveLocal(true);
  else checkSuspend(); // wake: heat clock kept running (round 17)
});

// --- Tab lock (A2): one active tab per uid+round -------------------------
// localStorage heartbeat; a second tab is a spectator: banner, controls
// disabled, no reporting, no saving over the active tab's state.
// Lock identity is armId first, roundId only as fallback: armId is
// minted at Arm and survives Start (roundId appears then), so the key
// is identical in armed/countdown/running and a spectator tab cannot
// steal the lock at Start by racing a fresh roundId key.
const lockKey = () =>
  `moeterm-tank-lock-${room}-${reporter.uid}-` +
  `${config.armId || config.roundId || roundKey || "pending"}`;
let lastLockCheck = 0;
function checkTabLock() {
  // Engage from Arm onward (roundKey is still null then; armId is
  // the lock identity), so the holder at Start is already decided.
  if (!reporter.uid || !(config.armId || config.roundId || roundKey) ||
      !["armed", "countdown", "running"].includes(config.roundState)) {
    if (spectator) setSpectator(false);
    return;
  }
  const now = Date.now();
  if (now - lastLockCheck < 400) return;
  lastLockCheck = now;
  let lock = null;
  try { lock = JSON.parse(localStorage.getItem(lockKey()) || "null"); }
  catch { lock = null; }
  const mine = lock?.tabId === tabId;
  const stale = !lock || !lockTsFresh(lock.ts, now, 1500);
  if (mine || stale) {
    try {
      localStorage.setItem(lockKey(),
        JSON.stringify({ tabId, ts: now }));
    } catch { /* storage blocked: lock is best-effort */ }
    if (spectator) setSpectator(false);
  } else if (!spectator) {
    setSpectator(true);
  }
}
function setSpectator(on) {
  spectator = on;
  if (!on && roundKey) {
    // Lock acquired (first tab closed): reload the saved heat before
    // reporting resumes as the active tab.
    roundKey = null; applyConfig();
  }
  syncReporter(); // spectator never reports; takeover resumes unless suppressed
}
addEventListener("beforeunload", () => {
  try {
    const lock = JSON.parse(localStorage.getItem(lockKey()) || "null");
    if (lock?.tabId === tabId) localStorage.removeItem(lockKey());
  } catch { /* ignore */ }
  saveLocal(true);
});

// Fresh state with the A1 retroactive charge, recording its size for
// on-screen disclosure and trend annotation.
function makeEntryState(heatNo) {
  const s = createState(heatNo, stepDelay());
  const e = elapsed();
  // applyLateEntry records s.lateCharge; serialize/restore persist
  // it, so disclosure after a reload quotes the actual charge.
  if (e > 0) applyLateEntry(s, e);
  // Round 24: before the server offset is known, elapsed() runs on
  // the raw local clock (no anchor yet, or the warned fallback), so
  // a skewed laptop fixed its joinedElapsed/lateCharge — and its
  // 10 s eligibility — from the wrong clock, and the offset
  // arriving later corrected integration but never the entry.
  // Mark the entry provisional with its wall-clock instant;
  // recomputeProvisionalEntry() re-derives both from the corrected
  // entry instant when the offset lands, before finish/overflow.
  s.entryWallMs = Date.now();
  s.entryProvisional = !offsetKnown;
  return s;
}

// Correct a provisional entry (round 24) from the synchronized
// clock. Called when the server offset arrives/replaces the
// fallback, and on (re-)entry when the offset is already known but
// the restored save was entered provisionally in an earlier load
// (or by a spectator tab that has since taken over). Only the
// entered state for the current round is corrected — never a
// preview, and the spectator tab leaves it to the active tab.
// Terminal states correct too (round 25): provisional entries are
// never reported while running, so correction still precedes the
// first report even if the heat froze on the fallback clock.
function recomputeProvisionalEntry() {
  if (!offsetKnown || lastOffsetMs === null) return false;
  if (!registered || spectator) return false;
  if (!enteredRound || enteredRound !== config.roundId ||
      roundKey !== config.roundId ||
      !Number.isFinite(config.startAt)) return false;
  // Round 33, ahead-of-server clock: the first entry looked
  // post-buzzer on the unsynchronized clock and was held as
  // endedNoResult. If the corrected entry instant was actually
  // before the buzzer, the student did enter in time — build the
  // entry state from that instant (charge from entry, then the
  // tick integrates the sync gap at the holding valve, the A1
  // assumption) instead of denying them a result. If it really
  // was post-buzzer, the no-result stands, now confirmed.
  if (postBuzzerProvisional) {
    const { heatNo, entryWallMs } = postBuzzerProvisional;
    if (postBuzzerProvisional.roundId !== config.roundId) return false;
    const correctedEntry =
      (entryWallMs + lastOffsetMs - config.startAt) / 1000;
    postBuzzerProvisional = null;
    // Once the console has ended the heat the snapshot is already
    // taken; resurrecting an entry then could only post a late
    // board row the record does not contain.
    if (correctedEntry >= heatDef(heatNo).duration ||
        config.roundState === "ended") return true;
    state = createState(heatNo, stepDelay());
    if (correctedEntry > 0) applyLateEntry(state, correctedEntry);
    state.entryWallMs = entryWallMs;
    state.entryProvisional = false;
    history = [];
    clearEndedNoResult();
    returnDeadline = null; returnCancelled = false;
    returnAnnounced = null;
    saveLocal(true);
    return true;
  }
  if (!state || !state.entryProvisional ||
      !Number.isFinite(state.entryWallMs)) return false;
  const correctedEntry =
    (state.entryWallMs + lastOffsetMs - config.startAt) / 1000;
  if (!recomputeLateEntry(state, correctedEntry)) return false;
  // Round 33, behind-server clock: the corrected first entry was
  // at/after the buzzer, so there is no result to correct — the
  // state (possibly frozen finished/overflow on the fallback
  // clock, never yet reported) is discarded as endedNoResult.
  if (correctedEntry >= heatDef(state.heat).duration) {
    const heatNo = state.heat;
    state = null; history = [];
    setEndedNoResult(roundKey, heatNo);
    try { localStorage.removeItem(storeKey(roundKey)); }
    catch { /* storage blocked: restore() rejects the save anyway */ }
    return true;
  }
  saveLocal(true);
  return true;
}

// Auto-return state belongs to one round: re-applying config for
// the SAME round (uid landing, listener replay) must not resurrect
// a countdown the student already cancelled by interacting.
function resetReturn(round) {
  if (returnRound === round && returnCancelled) return;
  returnRound = round;
  returnDeadline = null; returnCancelled = false;
  returnAnnounced = null;
}

// Enter (or resume) the config round. Saved state ALWAYS wins over a
// fresh entry state when the round matches (round 11 boot race):
// identity and config arrive in either order, and the old code made
// an entry state on registration without checking localStorage —
// then saveLocal overwrote the real saved heat. enteredRound is set
// from the saved round even before registration confirms, so a later
// identity callback can never re-enter over it.
function enterRound(heatNo) {
  clockJumped = false; clockCorrected = false; // notices belong to one round
  roundKey = config.roundId || null;
  const saved = roundKey && reporter.uid ? loadLocal(roundKey) : null;
  if (saved && saved.state.heat === heatNo) {
    state = saved.state;
    history = saved.history; // gap breaks the trace (drawTrend)
    enteredRound = roundKey;
    previewRound = null;
    clearEndedNoResult();
  } else if (registered && elapsed() >= heatDef(heatNo).duration) {
    // Round 33: first entry at/after the buzzer (config may still
    // say "running" until auto-end lands). No saved heat was
    // played, so there is no result — never a score-0 finisher
    // ranking above overflowed students or, with presentEarly,
    // eligible to win. On the unsynchronized clock the entry
    // instant is kept provisional: recomputeProvisionalEntry()
    // resurrects the entry if it was really before the buzzer.
    state = null;
    history = [];
    enteredRound = roundKey;
    previewRound = null;
    setEndedNoResult(roundKey, heatNo);
    postBuzzerProvisional = offsetKnown ? null
      : { roundId: roundKey, heatNo, entryWallMs: Date.now() };
  } else if (registered) {
    // No saved state (late admission, cleared storage): retroactive
    // error charge from heat start (Amendment A1).
    state = makeEntryState(heatNo);
    history = [];
    enteredRound = roundKey;
    previewRound = null;
    clearEndedNoResult();
  } else {
    // Unregistered: preview only. Registration mid-heat re-enters
    // via applyConfig (enteredRound still differs), checking saved
    // state first — entry is then, with joinedElapsed = elapsed at
    // registration, unless a saved heat already exists.
    state = createState(heatNo, stepDelay());
    history = [];
    previewRound = roundKey;
    clearEndedNoResult();
  }
  stateUid = reporter.uid || null;
  resetReturn(roundKey);
  // Restored provisional entry + offset already known (round 24):
  // correct joinedElapsed/lateCharge before the save below and
  // before any report carries the skewed values.
  recomputeProvisionalEntry();
  saveLocal(true);
}

// --- Round state machine, driven by teacher-written config --------------
function applyConfig() {
  const mine = config.activeActivity === "tank-level";
  const rs = config.roundState || "locked";
  const heatNo = [1, 2, 3, 4, 5].includes(config.heat) ? config.heat : 1;
  if (mine && rs !== "locked") wasInRound = true;
  if (!mine || rs === "locked") {
    phase = "STANDBY";
    if (!state) {
      state = createState(practiceHeat || heatNo, stepDelay());
      history = [];
    }
    // Disarm returns tank students to the hub (round 10): the console
    // writes roundState locked + activeActivity null + endKind
    // "disarmed". A student who was in this round (or lands here
    // after a disarm) goes back to activities instead of sitting on
    // a standby screen for a heat that no longer exists. A plain
    // locked config with no prior round (direct URL before any arm)
    // still shows standby — the page enforces state itself (§2).
    if (!MT003_TEST && !disarmReturning &&
        (config.endKind === "disarmed" || wasInRound)) {
      disarmReturning = true;
      saveLocal(true);
      location.href = hubHref;
    }
    return;
  }
  if (rs === "armed") {
    phase = "STANDBY";
    clearEndedNoResult();
    // Any entered round that is not this arm's round is finished.
    if (enteredRound && enteredRound !== config.roundId)
      enteredRound = null;
    if (roundKey !== config.roundId || !state || state.heat !== heatNo) {
      roundKey = config.roundId || null;
      // Re-arm (round 14): the previous round is over. Clear
      // enteredRound so standby reports carry no roundId — otherwise
      // reportState fell back to the old round and the console could
      // latch this standby row into the previous heat's record.
      enteredRound = null;
      state = createState(heatNo, stepDelay()); history = [];
      previewRound = roundKey;
      stateUid = reporter.uid || null;
      resetReturn(roundKey);
    }
    return;
  }
  if (rs === "countdown" || rs === "running") {
    // Round 33: a post-buzzer first entry is endedNoResult while
    // config still says "running". Preserve it across ticks for
    // the same round/heat/uid (re-entering every tick would reset
    // the provisional entry instant); a uid change (saved state is
    // uid-scoped) or spectator takeover (roundKey cleared) still
    // re-evaluates through enterRound.
    const uidChanged = !!reporter.uid && stateUid !== reporter.uid;
    const preserveNoResult = endedNoResult && !state && !uidChanged &&
      noResultRound === config.roundId && noResultHeat === heatNo &&
      enteredRound === config.roundId && roundKey === config.roundId;
    if (!preserveNoResult) clearEndedNoResult();
    // Re-enter whenever the state on screen is not this student's
    // entered state for this round: round/heat changed, uid became
    // known (resume key is uid-scoped), registration landed after a
    // preview, or an armed preview shares the roundId. enterRound
    // checks saved state before ever making an entry state (B1).
    const needsEnter = !preserveNoResult && (!state ||
      state.heat !== heatNo ||
      roundKey !== config.roundId || uidChanged ||
      (registered && enteredRound !== config.roundId) ||
      (!registered && enteredRound !== config.roundId &&
        previewRound !== config.roundId));
    if (needsEnter) {
      enterRound(heatNo);
    } else if (state && state.t === 0 && state.overflowT === null) {
      // stepDelay is written at Start, after Arm created the preview.
      state.stepDelay = stepDelay();
    }
    phase = elapsed() < 0 ? "COUNTDOWN" : "RUNNING";
    return;
  }
  if (rs === "ended") {
    phase = "ENDED";
    if (isPreviewState() &&
        (previewRound === config.roundId || !config.roundId)) {
      // Round 49: the state on screen is only a preview (armed
      // standby never started, or unregistered preview, possibly
      // registering after the end). It is not a result: rank 0 /
      // no result, unless a genuinely entered saved heat for this
      // round exists (another tab played it) — that still wins.
      const key = config.roundId || roundKey;
      const saved = key && reporter.uid ? loadLocal(key) : null;
      roundKey = key || null;
      previewRound = null;
      if (saved && saved.state.heat === heatNo) {
        state = saved.state; history = saved.history;
        enteredRound = roundKey;
        clearEndedNoResult();
      } else {
        state = null; history = [];
        setEndedNoResult(roundKey, heatNo);
      }
      stateUid = reporter.uid || null;
      resetReturn(roundKey);
    } else if (!config.roundId && state && state.heat === heatNo &&
        (roundKey || enteredRound)) {
      // Abort/void clears roundId in config: preserve the in-memory
      // state and trend for display instead of wiping them and
      // claiming a trend below that is no longer there.
      clearEndedNoResult();
    } else if (roundKey !== config.roundId || !state ||
        state.heat !== heatNo ||
        (!!reporter.uid && stateUid !== reporter.uid)) {
      // Arrived after the heat ended (or uid landed after config):
      // load the saved result if there is one; never fabricate a
      // fresh Heat-1 score-1000 state.
      roundKey = config.roundId || null;
      const saved = roundKey && reporter.uid ? loadLocal(roundKey) : null;
      previewRound = null;
      if (saved && saved.state.heat === heatNo) {
        state = saved.state; history = saved.history;
        enteredRound = roundKey;
        clearEndedNoResult();
      } else {
        state = null; history = [];
        setEndedNoResult(roundKey, heatNo);
      }
      stateUid = reporter.uid || null;
      resetReturn(roundKey);
    }
  }
}


// ── Set-and-run auto rounds (Rounds 2-3) + solo practice ──────
// Student sets K_c (and tau_I in R3), presses Run, the 45 s
// schedule plays back in ~2.6 s, iterates inside the teacher-
// paced window, and submits the best score. No live mid-run
// tweaking: sliders only take effect on the next Run. Reports
// reuse the existing student fields (kc/tauI/bestScore/
// submitted/score/status/heat/roundId) — no schema change.
let autoBest = null;      // {score, kc, tauI, offset, heat}
let autoSubmitted = false;
let autoPlaying = false;
let autoRunCount = 0;
let autoKey = null;       // roundId|heat the best belongs to
let lastAutoLockReason = undefined; // last reason shown in autoRead
let practiceHeat = null;  // solo practice selection (no room round)
const urlHeat = +new URLSearchParams(location.search).get("heat");
if ([1, 2, 3, 4, 5].includes(urlHeat)) practiceHeat = urlHeat;
const roomRoundActive = () =>
  config.activeActivity === "tank-level" &&
  ["armed", "countdown", "running", "ended"].includes(config.roundState);
function setPracticeRound(heatNo) {
  if (roomRoundActive()) return; // in a room, locked to armed heat
  practiceHeat = heatNo;
  state = createState(heatNo, stepDelay());
  history = [];
  autoBest = null; autoSubmitted = false; autoRunCount = 0;
  autoKey = null; panelHeat = null;
  renderPhase(); render();
}
const autoLive = () => !!state && isAutoHeat(state.heat) &&
  !autoPlaying && !spectator && !removed &&
  ((phase === "RUNNING" && registered && !isPreviewState()) ||
   (!roomRoundActive() && practiceHeat === state.heat));
// Why Run is locked, in plain student words — null when Run is live.
// The button is aria-disabled (never `disabled`) while locked, so a
// click can explain itself instead of silently doing nothing while
// the copy says "press Run" (KC audit P1, 2026-12-30).
function autoLockReason() {
  if (autoLive()) return null;
  if (autoPlaying) return "Run playing — watch the 60 s round play back.";
  if (spectator)
    return "Run is locked in this tab — another tab is controlling " +
      "this round. Use that tab.";
  if (removed)
    return "Run is locked — you are not on the roster. Ask your " +
      "instructor to add you back.";
  if (roomRoundActive()) {
    const rs = config.roundState;
    const heatNo = state?.heat ?? config.heat ?? practiceHeat;
    if (rs === "armed")
      return `Waiting for your instructor to press Start — Run ` +
        `unlocks when Round ${heatNo} starts. You can set ` +
        `K_c now.`;
    if (rs === "countdown")
      return "Round starting — Run unlocks when the countdown ends.";
    if (rs === "ended")
      return "This round has ended — Run is locked. Wait for your " +
        "instructor to arm the next round.";
    if (!registered)
      return "Run is locked — you are not registered for this " +
        "round. Join from the activities page, or ask your " +
        "instructor.";
    return "Run is locked until the round is running for you.";
  }
  if (practiceHeat !== state?.heat)
    return `Practice is set to Round ${practiceHeat ?? "—"} — ` +
      `choose Round ${state?.heat} above to practise it.`;
  return "Run is locked right now.";
}
const autoDefaultRead = (heatNo) => heatNo === 5
  ? "Set K_c and τ_I, press Run — the 60 s round plays back " +
    "in ~3 s. Iterate, then submit your best score."
  : "Set K_c, press Run — the 60 s round plays back in ~3 s. " +
    "Iterate, then submit your best score.";
const autoBestSuffix = () => autoBest
  ? ` Best ${Math.round(autoBest.score)} at ` +
    `K_c=${autoBest.kc.toFixed(1)}` +
    (autoBest.tauI !== null ? `, τ_I=${autoBest.tauI}` : "") +
    (autoSubmitted ? " (submitted)." : ".")
  : "";
const autoStoreKey = () =>
  `moeterm-tank-auto-${room}-${reporter.uid || "anon"}-` +
  `${config.roundId || "practice"}-${state?.heat}`;
function saveAutoBest() {
  try {
    localStorage.setItem(autoStoreKey(),
      JSON.stringify({ autoBest, autoSubmitted, autoRunCount }));
  } catch { /* storage full/blocked: best lives in memory */ }
}
function loadAutoBest() {
  try {
    const raw = localStorage.getItem(autoStoreKey());
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.autoBest && saved.autoBest.heat === state.heat) {
      autoBest = saved.autoBest;
      autoSubmitted = saved.autoSubmitted === true;
      autoRunCount = saved.autoRunCount || 0;
    }
  } catch { /* corrupted save: start fresh */ }
}
function syncAutoUI(heatNo) {
  const auto = isAutoHeat(heatNo);
  $("autoCtl").hidden = !auto;
  $("valveCtl").style.display = auto ? "none" : "";
  document.querySelector(".valve-scale").style.display =
    auto ? "none" : "";
  $("autoTauRow").hidden = heatNo !== 5;
  const modeText = auto
    ? "AUTO · SET-AND-RUN · NO MID-RUN TWEAKING"
    : "MANUAL · ARROWS ±1% · SHIFT ±5% · DRAG/CLICK TRACK";
  if ($("valveMode").textContent !== modeText)
    $("valveMode").textContent = modeText;
  $("practiceBar").hidden = roomRoundActive();
  let autoKeyChanged = false;
  if (auto && state) {
    const key = `${config.roundId || "practice"}|${heatNo}`;
    if (autoKey !== key) {
      autoKey = key; autoKeyChanged = true;
      autoBest = null; autoSubmitted = false; autoRunCount = 0;
      loadAutoBest();
    }
  }
  const live = autoLive();
  const reason = live ? null : autoLockReason();
  const runBtn = $("autoRun");
  runBtn.disabled = false; // aria-disabled: locked clicks explain
  runBtn.setAttribute("aria-disabled", String(!live));
  runBtn.classList.toggle("locked", !live);
  runBtn.textContent = autoPlaying ? "▶ Running…"
    : live ? "▶ Run 60 s" : "🔒 Run locked";
  runBtn.title = reason || "Run the 60 s round with these settings";
  // autoRead ownership: refresh on round/mode transition (key
  // change) or lock-reason change only — never on every tick, so a
  // run result is not overwritten. A key change with no restored
  // best resets the readout (no stale Submitted/Best, audit P2).
  if (auto && state && !autoPlaying &&
      (autoKeyChanged || reason !== lastAutoLockReason)) {
    lastAutoLockReason = reason;
    if (reason) $("autoRead").textContent = reason + autoBestSuffix();
    else if (autoBest) updateAutoRead(null);
    else $("autoRead").textContent = autoDefaultRead(heatNo);
  }
  $("autoSubmit").disabled = !autoBest || autoSubmitted || autoPlaying;
  $("autoSubmit").textContent = autoSubmitted
    ? "Submitted ✓" : "Submit best";
}
function updateAutoRead(r) {
  const best = autoBest
    ? ` Best ${Math.round(autoBest.score)} at K_c=${autoBest.kc.toFixed(1)}` +
      (autoBest.tauI !== null ? `, τ_I=${autoBest.tauI}` : "") + "."
    : "";
  if (!r) {
    $("autoRead").textContent =
      (autoSubmitted ? "Submitted." : "Best so far restored.") + best;
    return;
  }
  const offsetText = Math.abs(r.offset) < 0.05
    ? "steady-state offset erased (0.0%)"
    : `parks ${Math.abs(r.offset).toFixed(1)}% ` +
      `${r.offset > 0 ? "below" : "above"} SP at steady state`;
  const coach = r.overflowT !== null
    ? " Overflow — the loop blew up."
    : r.cycles >= 2 && r.tailAmp >= 2
      ? ` Ringing is not settling (${r.cycles} cycles, still ` +
        `±${(r.tailAmp / 2).toFixed(1)}% at the end) — past the ` +
        `gain the lag allows.`
      : r.satPct >= 25
        ? ` OP demand was saturated ${Math.round(r.satPct)}% of ` +
          `the round — the valve had nothing left to give.`
        : r.satPct >= 5
          ? ` OP demand saturated ${Math.round(r.satPct)}% of ` +
            `the round.`
          : "";
  // MT-003 why+what (U100 auto run-end): explicit direction,
  // same shape as the manual-round end feedback.
  const nextStep = r.overflowT !== null ||
      (r.cycles >= 2 && r.tailAmp >= 2) || r.satPct >= 25
    ? " Next: lower K_c" +
      (r.tauI !== null ? " or raise τ_I" : "") + ", then run again."
    : Math.abs(r.offset) > 0.5 && r.tauI === null
      ? " Next: raise K_c to shrink the offset — until ringing starts."
      : Math.abs(r.offset) > 0.5
        ? " Next: lower τ_I so integral erases the offset sooner."
        : " Next: nudge K_c up" +
          (r.tauI !== null ? " or τ_I down" : "") +
          " a little and watch for ringing.";
  $("autoRead").textContent =
    `Run ${autoRunCount}: score ${Math.round(r.score)} · Why: ${offsetText}.` +
    coach + nextStep + best + (autoSubmitted
      ? " Submitted — further runs will not change your submitted best."
      : " Adjust and run again, or Submit best.");
}
function playAutoRun(r) {
  autoPlaying = true;
  autoRunCount++;
  // Cumulative scored error along the trace for the live score.
  const cumSoft = [0];
  for (let i = 1; i < r.trace.length; i++) {
    const pt = r.trace[i];
    cumSoft.push(cumSoft[i - 1] +
      Math.max(0, Math.abs(pt.sp - pt.h) - DEADBAND) *
      (pt.t - r.trace[i - 1].t));
  }
  const start = performance.now(), playMs = 2600;
  const frame = (now) => {
    const f = Math.min(1, (now - start) / playMs);
    const idx = Math.max(0, Math.min(r.trace.length - 1,
      Math.floor((f * r.duration) / 0.1)));
    const pt = r.trace[idx];
    // MT-005: a missing sample must never throw inside the rAF
    // frame — an exception here left autoPlaying latched true and
    // wedged Run at "Run playing" for the rest of the round (live
    // U100 Run 1, 2027-01-01). Skip the visual update for that
    // frame; playback still reaches f === 1 and releases the lock.
    if (pt) {
      state.t = pt.t; state.h = pt.h;
      state.u = pt.demand ?? pt.op; state.uAct = pt.op;
      state.peak = Math.max(state.peak, pt.h);
      state.softIae = cumSoft[idx];
      history = r.trace.slice(0, idx + 1)
        .map((q) => ({ t: q.t, pv: q.h, sp: q.sp }));
      render();
    }
    if (f < 1) { requestAnimationFrame(frame); return; }
    state.t = r.duration; state.h = r.finalLevel;
    state.iae = r.iae; state.softIae = r.softIae; state.peak = r.peak;
    autoPlaying = false;
    if (!autoSubmitted &&
        (!autoBest || r.score > autoBest.score)) {
      autoBest = { score: r.score, kc: r.kc, tauI: r.tauI,
        offset: r.offset, heat: r.heat };
      saveAutoBest();
    }
    // MT-005: syncAutoUI first, run result last. syncAutoUI's
    // readout-ownership branch rewrites autoRead when the lock
    // reason changed during playback (e.g. a second Run click
    // while playing set the "Run playing" reason); writing the
    // run result after it keeps the Run N score/why/next-step
    // feedback from being clobbered by "Best so far restored".
    syncAutoUI(state.heat);
    updateAutoRead(r);
    renderPhase(); render();
  };
  requestAnimationFrame(frame);
}
$("autoKc").addEventListener("input", (e) => {
  $("autoKcVal").textContent = (+e.target.value).toFixed(1);
});
$("autoTauI").addEventListener("input", (e) => {
  $("autoTauIVal").textContent = String(Math.round(+e.target.value));
});
$("autoRun").addEventListener("click", () => {
  if (!autoLive()) {
    const reason = autoLockReason();
    lastAutoLockReason = reason;
    $("autoRead").textContent =
      (reason || "Run is locked right now.") + autoBestSuffix();
    return;
  }
  playAutoRun(simulateAutoRun({
    heat: state.heat,
    kc: parseFloat($("autoKc").value),
    tauI: parseFloat($("autoTauI").value),
  }));
  syncAutoUI(state.heat);
});
$("autoSubmit").addEventListener("click", () => {
  if (!autoBest || autoSubmitted) return;
  autoSubmitted = true;
  saveAutoBest();
  updateAutoRead(null);
  $("autoRead").textContent =
    `Submitted ✓ Best ${Math.round(autoBest.score)} at ` +
    `K_c=${autoBest.kc.toFixed(1)}` +
    (autoBest.tauI !== null ? `, τ_I=${autoBest.tauI}` : "") +
    " is on the board.";
  syncAutoUI(state.heat);
});

// --- Reporter -------------------------------------------------------------
const reporter = new MoeFirebaseReporter({
  room, activity: "tank-level", schema: 1,
  onCode: (code) => { $("idCode").textContent = code; },
  onIdentity: (identity) => {
    identityResolved = true; signInRetrying = false;
    if (!identity) {
      removed = true; registered = false;
      updateConnStatus();
      renderPhase();
    } else {
      const wasRegistered = registered;
      registered = true;
      $("idName").textContent = identity.name;
      if (removed || waiting || !wasRegistered) {
        removed = false; waiting = false;
        // Registration landing mid-heat: applyConfig re-enters via
        // enterRound, which restores saved state for this round if
        // it exists and only otherwise makes an entry state charged
        // from elapsed at registration (B1 boot race).
        applyConfig();
        syncReporter();
        updateConnStatus();
        renderPhase(); render();
      }
    }
  },
  onStatus: (ok) => { reporterOk = ok; updateConnStatus(); },
});

// Reporting lifecycle (round 9): normal/partial terminal states keep
// reporting their frozen result under the roundId, but an aborted or
// voided heat is dead — stop reporting (and sampling, in the tick) so
// the preserved display state cannot reappear as a live board result.
// The next arm/start clears endKind and syncReporter() resumes.
const deadHeat = () =>
  ["aborted", "voided"].includes(config.endKind) &&
  (phase === "ENDED" || !config.roundId);
// Round 25: a provisional entry (charged from the unsynchronized
// local clock, round 24) must not report while the heat is running:
// the console metric latch takes max softIae/iae, so the skewed
// charge was permanently latched and the later clock correction
// could never lower it. Suppress reports (and samples) until
// recomputeProvisionalEntry() clears the flag on offset arrival.
// Released at ENDED even if the offset never arrived — a skewed
// result beats no result — and the tick recomputes before that
// first terminal report if the offset is known by then.
const provisionalSuppressed = () =>
  (!!state?.entryProvisional && phase === "RUNNING") ||
  // Round 33: a post-buzzer entry held on the unsynchronized
  // clock reports nothing until the offset confirms or resurrects
  // it — an ENDED rank-0 report must not precede the correction.
  !!postBuzzerProvisional;
const reportingSuppressed = () =>
  MT003_TEST || spectator || removed || !registered || deadHeat() ||
  provisionalSuppressed();
function syncReporter() {
  if (reportingSuppressed()) {
    // Stop unconditionally: the reporter's identity listener can
    // restart itself on re-registration, and that must not bypass
    // spectator/removed/abort-void suppression. stop() is idempotent
    // and this runs every tick, before its next scheduled report.
    reporter.stop();
    reporterRunning = false;
    if (deadHeat()) reporterOk = null;
  } else if (!reporterRunning) {
    reporter.start(reportState);
    reporterRunning = true;
  }
}

// Honest status: never claim "reporting" while offline, unregistered,
// spectating, or while the config listener is down.
// Prominent in-flow banner whenever the connection/reporting is
// down and the student must act on it — standby and countdown as
// well as running (round 32): the small status line at the bottom
// is too easy to miss, and in standby it falsely said "the heat
// continues on this screen" while the start signal could pass the
// student by, accruing late-entry charge and >10 s ineligibility.
// Text is phase- and cause-aware: only a lost connection or a down
// config listener can hide the start signal; a reporter-only
// failure still receives it, so it must not claim otherwise.
// Synced from updateConnStatus, which renderPhase now calls every
// tick (phase changes without a connection event must still
// show/hide/reword it).
const armedStandby = () => phase === "STANDBY" &&
  config.activeActivity === "tank-level" &&
  config.roundState === "armed";
// Round 33: overflow/finished is terminal for this student while
// config phase stays RUNNING until the teacher ends the round.
// Offline wording must not tell them to keep controlling a locked
// valve; the frozen result not reaching the board is the issue.
const terminalResult = () => !!state && !endedNoResult &&
  !isPreviewState() && (state.overflowT !== null || state.finished);
// Round 48: identity not yet answered (boot sign-in still in
// flight, or the round-47 retry loop) is NOT "not registered":
// the student may be fully joined and only the connection is
// down. It gets the prominent banner + honest status, never
// "join first". Config/clock listeners run independently of
// identity, so nothing here blocks boot or config arrival.
const identityPending = () => !registered && !removed &&
  (!identityResolved || signInRetrying);
function syncOfflineBanner() {
  const el = $("offlineBanner");
  if (identityPending() && !spectator) {
    const urgent = phase === "RUNNING" || phase === "COUNTDOWN" ||
      armedStandby() || configError;
    const text = "⚠ CONNECTION PROBLEM — signing in to the class " +
      "board, retrying automatically. Keep this tab open" +
      (urgent
        ? "; tell your instructor now — the round may start or run " +
          "without you until this connects."
        : "; tell your instructor if this persists.");
    if (el.textContent !== text) el.textContent = text;
    el.hidden = false;
    return;
  }
  const down = connOnline === false || configError || reporterOk === false;
  const show = down && registered && !spectator && !removed &&
    !provisionalSuppressed() && !deadHeat();
  const lead = connOnline === false ? "⚠ OFFLINE"
    : configError ? "⚠ CONNECTION PROBLEM" : "⚠ NOT REPORTING";
  const mayMissStart = connOnline === false || configError;
  let text = "";
  if (show && terminalResult()) {
    text = connOnline === false || reporterOk === false
      ? `${lead} — your result is not reaching the class board ` +
        "yet. Keep this tab open; reporting resumes when the " +
        "connection returns."
      : `${lead} — your result is frozen on this screen. Keep ` +
        "this tab open; tell your instructor if this persists.";
  } else if (show && endedNoResult && phase === "RUNNING") {
    text = `${lead} — this round's clock had already run out when ` +
      "you arrived, so no result was recorded for you. Keep this " +
      "tab open or return to activities.";
  } else if (show && phase === "RUNNING") {
    text = connOnline === false
      ? "⚠ OFFLINE — NOT reporting to the class board. Keep controlling: the round clock is still running and reporting resumes when the connection returns."
      : "⚠ NOT REPORTING to the class board right now — connection problem, retrying. Keep controlling; tell your instructor if this persists.";
  } else if (show && phase === "COUNTDOWN") {
    text = `${lead} — NOT reporting to the class board. The countdown ` +
      "will still reach zero on this screen: be ready to control, " +
      "and tell your instructor now.";
  } else if (show && armedStandby()) {
    text = mayMissStart
      ? `${lead} — this screen will not hear the start signal, so ` +
        "the round may start without you. Tell your instructor now; " +
        "keep this tab open."
      : "⚠ NOT REPORTING — the class board cannot see you ready. " +
        "Tell your instructor if this persists; keep this tab open " +
        "for the start signal.";
  } else if (show && phase === "STANDBY") {
    text = mayMissStart
      ? `${lead} — you may miss Unit 100 being armed or started. ` +
        "Tell your instructor now; keep this tab open."
      : "⚠ NOT REPORTING — the class board cannot see you yet. " +
        "Tell your instructor if this persists; keep this tab open.";
  } else if (show && phase === "ENDED") {
    text = `${lead} — your result is not reaching the class board ` +
      "yet. Keep this tab open; reporting resumes when the " +
      "connection returns.";
  }
  if (el.textContent !== text) el.textContent = text;
  el.hidden = !show || !text;
}
function updateConnStatus() {
  syncOfflineBanner();
  const el = $("connStatus");
  // Phase-aware (round 32): "the heat continues on this screen" is
  // only true while running. In standby nothing continues — the
  // start signal simply never arrives — so say that, and tell the
  // student to act before the buzzer, not after it.
  let text;
  if (removed) {
    text = "Your registration was removed by the instructor.";
  } else if (spectator) {
    text = "Spectator tab — another tab is playing this round; this tab is not reporting.";
  } else if (identityPending()) {
    text = "Connection problem — signing in to the class board, " +
      "retrying automatically. Keep this tab open; tell your " +
      "instructor if this persists. Nothing is being reported yet.";
  } else if (!registered) {
    text = "Not registered — join the workshop first; nothing is being reported.";
  } else if (provisionalSuppressed()) {
    text = "Waiting for clock sync before reporting — your entry charge is corrected first, then reporting starts.";
  } else if (deadHeat()) {
    text = `Round ${config.endKind} — reporting stopped; nothing from this round is being recorded.`;
  } else if (connOnline === false) {
    text = terminalResult()
      ? "Offline — your result is not reaching the class board yet. Keep this tab open; reporting resumes when the connection returns."
      : endedNoResult && phase === "RUNNING"
        ? "Offline — this round's clock had already run out when you arrived, so no result was recorded for you. Keep this tab open or return to activities."
        : phase === "RUNNING"
      ? "Offline — NOT reporting to the class board right now. The round continues on this screen; reporting resumes when the connection returns."
      : phase === "COUNTDOWN"
        ? "Offline — NOT reporting to the class board right now. The countdown will still reach zero on this screen; be ready to control and tell your instructor."
        : armedStandby()
          ? "Offline — this screen will not hear the start signal, so the round may start without you. Tell your instructor now; keep this tab open."
          : phase === "STANDBY"
            ? "Offline — you may miss Unit 100 being armed or started. Tell your instructor now; keep this tab open."
            : "Offline — your result is not reaching the class board yet. Keep this tab open; reporting resumes when the connection returns.";
  } else if (configError) {
    text = terminalResult()
      ? "Lost the round-control connection — retrying. Your result is frozen on this screen; keep this tab open and tell your instructor if this persists."
      : endedNoResult && phase === "RUNNING"
        ? "Lost the round-control connection — retrying. This round's clock had already run out when you arrived, so no result was recorded for you."
        : phase === "STANDBY"
      ? "Lost the round-control connection — retrying. This screen may miss the start signal, so the round may start without you; tell your instructor now."
      : phase === "COUNTDOWN"
        ? "Lost the round-control connection — retrying. The countdown will still reach zero on this screen; be ready to control and tell your instructor."
        : "Lost the round-control connection — retrying. Round state on this screen may be stale; tell your instructor if this persists.";
  } else if (reporterOk === false) {
    text = terminalResult()
      ? "Connection problem — retrying. Your result is not reaching the class board yet; keep this tab open."
      : phase === "STANDBY"
      ? "Connection problem — retrying. Your teacher cannot see you ready right now; tell your instructor if this persists."
      : "Connection problem — retrying. Your teacher sees you as not reporting right now.";
  } else if (reporterOk === true) {
    text = "Reporting to the class board." +
      (clockWarning ? " Clock sync timed out — round timing may be off; tell your instructor." : "");
  } else {
    text = "Connecting to the class board…";
  }
  // renderPhase calls this every tick; only touch the live region
  // when the wording actually changes.
  if (el.textContent !== text) el.textContent = text;
}

function reportState() {
  const heatNo = state?.heat || ([1,2,3,4].includes(config.heat) ? config.heat : 1);
  // Round 25 belt-and-braces: syncReporter() stops the reporter on
  // the next tick, but its timer could fire in between. A
  // provisional entry never emits its skewed metrics — presence
  // only, roundId-less, zeroed error integrals for the latch.
  if (provisionalSuppressed()) {
    const def = heatDef(heatNo);
    return { t: 0, data: {
      rank: 0, score: 1000, status: "STANDBY", level: def.h0,
      sp: def.steps[0][1], valve: 0, iae: 0, softIae: 0,
      survived: 0, settleTime: -1, overshoot: 0,
      finalError: +(def.steps[0][1] - def.h0).toFixed(2),
      valveTravel: 0, peakLevel: def.h0, recoveryPeak: -1,
      joinedElapsed: 0, heat: heatNo, roundId: "" } };
  }
  // Terminal reports always carry the round they belong to (round 9).
  // Abort/void clears config.roundId and syncReporter() stops further
  // reports; if a report was already in flight when that landed, the
  // preserved roundKey/enteredRound still identifies its round rather
  // than emitting an anonymous terminal row.
  // Standby (armed, not started) reports are roundId-less (round
  // 14): presence only, never attributable to the previous round.
  const reportRoundId = phase === "STANDBY" ? ""
    : config.roundId || roundKey || enteredRound || "";
  if (endedNoResult || !state ||
      (phase === "ENDED" && isPreviewState())) {
    // No result to report: rank 0 / ENDED, never a fabricated score.
    // Round 49 belt-and-braces: applyConfig already converts an
    // ended preview to endedNoResult, but a report timer firing
    // between config arrival and that conversion must still not
    // emit the preview's score-1000 metrics as a finisher.
    const def = heatDef(heatNo);
    return { t: def.duration, data: {
      rank: 0, score: 0, status: "ENDED", level: def.h0,
      sp: def.steps.at(-1)[1], valve: 0, iae: 0, softIae: 0,
      survived: 0, settleTime: -1, overshoot: 0,
      finalError: +(def.h0 - def.steps.at(-1)[1]).toFixed(2), valveTravel: 0,
      peakLevel: def.h0, recoveryPeak: -1, joinedElapsed: 0,
      heat: heatNo, roundId: reportRoundId } };
  }
  const data = { ...metrics(state), status: statusOf(state, phase),
    roundId: reportRoundId };
  if (isAutoHeat(heatNo)) {
    // Set-and-run submission fields (existing schema): best score
    // is the board score once a run exists; submitted latches it.
    data.kc = +(autoBest?.kc ?? parseFloat($("autoKc").value)).toFixed(2);
    if (heatNo === 5)
      data.tauI = Math.max(3, autoBest?.tauI ?? Math.round(parseFloat($("autoTauI").value))); // rules bound tauI>=3
    data.bestScore = autoBest ? +autoBest.score.toFixed(2) : 0;
    data.submitted = autoSubmitted;
    if (autoBest) {
      data.score = +autoBest.score.toFixed(2);
      data.rank = 1000 + autoBest.score;
    }
  }
  if (phase === "STANDBY" || phase === "COUNTDOWN") data.rank = 0;
  return { t: Math.max(0, state.t), data };
}

// --- Banner / phase rendering ---------------------------------------------
function scheduleText(heatNo) {
  const def = heatDef(heatNo);
  // Targets disclosed; exact first-step instant (a few seconds
  // in, randomized 3-6 s) is not announced (Amendments A2/A3).
  // Later steps are fixed and disclosed. Derived from tank-core
  // HEATS so the text can never drift from the simulated schedule.
  const [first, ...rest] = def.steps;
  const steps = `start ${first[1]}% → ${rest[0][1]}% a few seconds ` +
    `after the start` + rest.slice(1).map(([t, v], i) =>
      ` → ${v < rest[i][1] ? "down to " : ""}${v}% at ${t} s`).join("");
  return `Round ${heatNo}: ${steps} · ${def.duration} s`;
}
const glossText = (heatNo) => isAutoHeat(heatNo)
  ? "<b>Set-and-run.</b> LIC-101 is in AUTO: set " +
    (heatNo === 2 ? "K<sub>c</sub>" : "K<sub>c</sub> and τ<sub>I</sub>") +
    ", press Run, and the 60 s round plays back in ~3 s. No tweaking " +
    "mid-run — iterate between runs and submit your best score. " +
    "PV is the level, SP the target, OP the valve the controller sets."
  : "<b>You are the controller.</b> LIC-101 is the level controller, in " +
    "MAN (manual) — it does nothing by itself. PV is the level, SP is the " +
    "target, OP is your valve position. Move OP so PV follows SP.";
// Own award metrics on the end banner (round 11): students could
// see score/error/peak but not the settle/overshoot/travel/recovery
// numbers the awards are judged on, nor raw IAE (the tie-break).
const ownMetricsText = () => {
  if (!state || endedNoResult || isPreviewState()) return "";
  const m = metrics(state);
  return `<b>Your metrics:</b> settle ` +
    (m.settleTime < 0 ? "not settled" : `${m.settleTime.toFixed(1)} s`) +
    ` · overshoot ${m.overshoot.toFixed(1)}%` +
    ` · valve travel ${m.valveTravel.toFixed(0)}%` +
    ` · recovery peak ` +
    (m.recoveryPeak < 0 ? "none" : `${m.recoveryPeak.toFixed(1)}%`) +
    ` · raw error area ${m.iae.toFixed(1)} %·s.`;
};
const endFeedbackText = () => {
  // MT-002 WHY+WHAT: one computed line at manual-round end.
  if (!state || endedNoResult || isPreviewState() ||
      isAutoHeat(state.heat) ||
      (state.overflowT === null && !state.finished)) return "";
  const m = metrics(state);
  if (state.overflowT !== null) {
    const demand = Math.round(state.u);
    const stem = Math.round(state.uAct ?? state.u);
    return `<b>Why:</b> at overflow the valve demand was ${demand}% ` +
      `(stem ${stem}%) with the level already at 100%. ` +
      `<b>Next:</b> brake earlier — cut the valve before 95% and ` +
      `let the level coast up to SP.`;
  }
  const errLoss = Math.round(scoreChargeFor(state.heat) * m.softIae);
  if (m.settleTime < 0 || Math.abs(m.finalError) > 2)
    return `<b>Why:</b> you never settled — ended ` +
      `${Math.abs(m.finalError).toFixed(1)}% ` +
      `${m.finalError > 0 ? "above" : "below"} SP, costing ` +
      `~${errLoss} pts of error area. <b>Next:</b> smaller, ` +
      `earlier trims near SP, then hold the valve steady.`;
  if (m.overshoot >= 5)
    return `<b>Why:</b> biggest loss was overshoot — ` +
      `${m.overshoot.toFixed(1)}% past SP (~${errLoss} pts of ` +
      `error area). <b>Next:</b> ease the valve back before PV ` +
      `reaches SP, not after it crosses.`;
  return `<b>Why:</b> biggest remaining loss was error area ` +
    `${m.softIae} %·s (~${errLoss} pts); peak ${m.peakLevel}%. ` +
    `<b>Next:</b> move sooner after each SP change, then trim small.`;
};
const rulesText = (heatNo) =>
  `Score = 1000 − ${scoreChargeFor(heatNo)} × shaded error area (error beyond ±2% of SP). ` +
  "Touching 100% overflows and ends your round; overflowed students rank " +
  "below finishers, by survival time. Award definitions are on the " +
  "activity hub.";
// Per-round change disclosure, named in standby/countdown so the
// next round's change is no surprise.
const lagText = (heatNo) => heatNo === 1
  ? " <b>Valve is instant this round only.</b> Next round the real " +
    "lagged valve arrives, driven by hand."
  : heatNo === 2
  ? " <b>Actuator lag, by hand:</b> the stem travels in an S-curve " +
    "(3 × 0.55 s lags, at most 10%/s) " +
    "and takes seconds to catch your slider: the red fill is the " +
    "stem, hatched amber is still travelling. Brake much earlier " +
    "than in Round 1."
  : heatNo === 3
  ? " <b>Measured Drain:</b> hold 60% through the Unit 110 Round 1 " +
    "drain schedule (surge at 12 s, restricted at 28 s). " +
    "<b>Lag: as Round 2.</b>"
  : heatNo === 4
  ? " <b>P-only:</b> the level parks below SP (proportional offset); " +
    "bigger K<sub>c</sub> shrinks the gap until it rings. " +
    "<b>Lag: as Round 2.</b>"
  : " <b>PI:</b> integral action can erase the offset; too small a " +
    "τ<sub>I</sub> rings. <b>Lag: as Round 2.</b>";

function showBanner(title, text, hub = false, count = null, details = null) {
  $("banner").hidden = false;
  $("ovTitle").textContent = title;
  $("ovText").textContent = text;
  $("hubLink").hidden = !hub;
  $("ovCount").hidden = count === null;
  if (count !== null) $("ovCount").textContent = count;
  $("ovDetails").hidden = !details;
  if (details) $("ovDetails").innerHTML = details;
}
let prevPhase = null;
// Focus placement (round 9): keyboard/SR users land on the valve at
// unlock, on the terminal banner heading at overflow/finish (the
// slider they were operating is disabled), and on the hub link when
// the heat ends. One placement per transition — renderPhase runs at
// tick rate and must never fight the student's own tabbing.
function placeFocus(live) {
  const round = config.roundId || roundKey || enteredRound || "none";
  const focusOnce = (key, el) => {
    if (!el || el.hidden || lastFocusKey === key) return;
    lastFocusKey = key;
    el.focus({ preventScroll: true });
  };
  if (removed || spectator || (identityResolved && !registered)) {
    focusOnce(`guard:${round}:${removed ? "removed" : spectator ? "spectator" : "unregistered"}`,
      $("hubLink"));
  } else if (phase === "ENDED" || endedNoResult) {
    focusOnce(`ended:${round}:${config.endKind || "normal"}`, $("hubLink"));
  } else if (state?.overflowT !== null && state) {
    focusOnce(`overflow:${round}`, $("ovTitle"));
  } else if (phase === "RUNNING" && state?.finished) {
    focusOnce(`finished:${round}`, $("ovTitle"));
  } else if (live && !prevControlsLive) {
    lastFocusKey = `unlock:${round}`;
    $("valve").focus({ preventScroll: true });
  }
}
function renderPhase() {
  syncReporter();
  // Full conn status, not just the banner (round 32): its wording
  // is phase-aware, and phase changes arrive without a connection
  // event. updateConnStatus only touches the DOM on change.
  updateConnStatus();
  const pill = $("phasePill");
  const heatNo = state?.heat || config.heat || 1;
  const def = heatDef([1,2,3,4].includes(heatNo) ? heatNo : 1);
  syncStagePanel(def.heat);
  syncAutoUI(def.heat);
  // Instructions: open in standby/countdown, collapsible while running.
  if (phase !== prevPhase) {
    // Short viewports: how-to starts collapsed so trend + valve fit;
    // the student can still open it manually.
    if (phase === "COUNTDOWN" || phase === "STANDBY")
      $("howto").open = innerHeight >= 920; // else trend <180px at 768 tall
    if (phase === "RUNNING") $("howto").open = false;
    prevPhase = phase;
  }
  // Braking/holding line is always visible (banner hides while
  // running, how-to collapses). Holding position is computed from
  // the CURRENT setpoint leg (round 6): before the step it quotes
  // the starting level, after each step the new target — never the
  // final SP while an earlier leg is in force.
  const currentSp = state ? spAt(def.heat, state.t, state.stepDelay)
    : endedNoResult ? def.steps.at(-1)[1] : def.steps[0][1];
  // Phase-, rate- and valve-aware instruction (round 10): never tell
  // the student to open while PV is already rising fast toward SP
  // (or the valve is already well above holding) — that was the
  // error-sign-only line's failure, coaching overshoot at the exact
  // moment braking was due. Symmetrically, never say close while PV
  // is falling fast toward SP from above.
  const errNow = currentSp - (state?.h ?? def.h0);
  const holdU = uSteady(currentSp);
  const rateNow = state && phase === "RUNNING" &&
      state.overflowT === null && !state.finished
    ? deriv(state.h, state.uAct ?? state.u) : 0;
  // Seconds until PV reaches SP at the current rate (moving toward).
  const etaToSp = rateNow !== 0 && Math.sign(rateNow) === Math.sign(errNow)
    ? Math.abs(errNow / rateNow) : Infinity;
  // Distance-aware braking (round 12, retimed rounds 17-18):
  // "brake now" only when PV is actually close — ETA under 1.5 s,
  // or within 2 points of SP and rising/falling fast (>0.8 %/s).
  // This lag-free plant stops rising where the valve reaches
  // holding, so an earlier cue only stalls the approach. The
  // round-12 trigger (ETA <6 s / within 8 points) fired ~15 points
  // out in Heat 3; obeying it literally (close to holding) stalls
  // the approach asymptotically and scores ~400 instead of ~865,
  // then the latch cleared and coaching reversed to "open again".
  // This plant has no momentum or lag: closing to holding stops
  // the rise where you are, so braking is due near SP, not far
  // below it. Hysteresis: once latched, braking stays until PV is
  // in band, nearly stopped toward SP, or clearly far again
  // (ETA >3 s AND >4 points out). When it clears short of the
  // band because the student braked, brakeSettled holds a "let it
  // coast" line instead of flip-flopping back to "open the valve".
  // A39 recalibration (round 49, simulated literal obedience:
  // bang the valve, brake to holding on the cue, coast). The old
  // ETA < 1.5 s (Heat 1) / < 3 s (lag) fired ~9 / ~15 points out
  // at A39 rates and stalled the approach on the holding creep:
  // scores ~624 / ~667-715. Optimal braking is ~0-2 points out
  // in Heat 1 (instant valve stops where you brake; braking at
  // the band edge loses nothing) and ~8 points out with valve
  // lag (tau=2 s keeps ~8 points of inflow coming after the
  // command reaches holding), i.e. ETA ~1.6 s at full-valve
  // rates. Distance caps keep a slow approach from being cued
  // far out just because its ETA is short. Literal obedience at
  // these thresholds scores 940 / 735 / 770 (Heats 1/2/3),
  // within ~1 point of the best threshold in the grid.
  const lagging = valveTau(def.heat) > 0;
  const brakeEta = lagging ? 1.6 : 0.35;
  const brakeDist = lagging ? 9 : 2.5;
  const brakeEnterRising = errNow > DEADBAND && rateNow > 0 &&
    etaToSp < brakeEta && errNow <= brakeDist;
  const brakeEnterFalling = errNow < -DEADBAND && rateNow < 0 &&
    etaToSp < brakeEta && errNow >= -brakeDist;
  // Round 40: latch/settled state is earned against one SP. When SP
  // steps, it must not survive into the new leg — a coast line earned
  // braking toward 45% stayed up after the step to 62% and coached
  // against opening for the rest of Heat 1 (obeying scored 0).
  if (brakeSp !== null && currentSp !== brakeSp) {
    brakeLatch = null; brakeSettled = null;
  }
  brakeSp = currentSp;
  if (phase !== "RUNNING" || state?.overflowT !== null && state ||
      state?.finished) {
    brakeLatch = null; brakeSettled = null;
  } else if (brakeLatch === "rising") {
    if (errNow <= DEADBAND || rateNow <= 0.5 ||
        (etaToSp > 3 && errNow > 4)) {
      // Braked short of the band: coast, don't re-coach opening.
      brakeSettled = errNow > DEADBAND ? "rising" : null;
      brakeLatch = null;
    }
  } else if (brakeLatch === "falling") {
    if (errNow >= -DEADBAND || rateNow >= -0.5 ||
        (etaToSp > 3 && errNow < -4)) {
      brakeSettled = errNow < -DEADBAND ? "falling" : null;
      brakeLatch = null;
    }
  }
  if (!brakeLatch && brakeEnterRising) {
    brakeLatch = "rising"; brakeSettled = null;
  }
  if (!brakeLatch && brakeEnterFalling) {
    brakeLatch = "falling"; brakeSettled = null;
  }
  // Coast line ends when PV reaches the band, crosses SP, stalls
  // or reverses (then generic coaching is truthful again), or the
  // student deliberately drives the valve well past holding.
  if (brakeSettled === "rising" &&
      (errNow <= DEADBAND || rateNow < 0.1 ||
       (state?.u ?? holdU) > holdU + 12)) brakeSettled = null;
  if (brakeSettled === "falling" &&
      (errNow >= -DEADBAND || rateNow > -0.1 ||
       (state?.u ?? holdU) < holdU - 12)) brakeSettled = null;
  const risingFast = brakeLatch === "rising";
  const fallingFast = brakeLatch === "falling";
  // Feedforward (A3 intended skill, round 17): before a known next
  // step, coaching must not order the student back to the current
  // SP. The first step instant is undisclosed (3-15 s window), so
  // pre-rising then is a judgement call; Heat 1's 35 s step is
  // disclosed exactly. Never quote state.stepDelay here.
  const stepsNow = state ? effectiveSteps(def.heat, state.stepDelay) : [];
  const nextIdx = state && phase === "RUNNING"
    ? stepsNow.findIndex(([ts]) => ts > state.t) : -1;
  const nextStep = nextIdx > 0 ? stepsNow[nextIdx] : null;
  const nextSp = nextStep ? nextStep[1] : null;
  // Feedforward timing (round 22, retimed round 49): offering/
  // affirming a pre-rise for the whole leg was catastrophic if
  // obeyed literally. At A39 rates the old 8 s offer before
  // Heat 1's 35 s step still bled ~107 points (literal obedience
  // 834 vs 940 holding, 964 optimal): PV reaches the next SP in
  // ~3 s at full valve, so rising 8 s early just sits above the
  // current SP accruing error. Simulated optimum is starting
  // ~1.5-2.5 s before the step (full valve) / ~2.5 s (80%
  // valve), so offer/affirm only within 2.5 s of a disclosed
  // step, or for the undisclosed first step only once its
  // 3-15 s window has opened (never before 3 s; the exact
  // instant stays unquoted). Before that, coaching says hold the
  // current SP and names when the offer will come.
  const feedforwardDue = nextStep !== null && state !== null &&
    (nextIdx === 1 ? state.t >= 3 : nextStep[0] - state.t <= 2.5);
  // Rate-aware (round 20): position alone misread a level falling
  // fast back toward the current SP (e.g. PV 55% at -2.2 %/s toward
  // SP 45, next target 62) as "pre-rising" and coached braking to
  // the next target — obeying reversed the recovery.
  // Pre-rising requires PV not falling fast toward the current SP.
  const preRising = feedforwardDue && errNow < -DEADBAND &&
    (state?.h ?? 0) <= nextSp + DEADBAND && rateNow >= -1.0;
  // Closing down-step mirror (A46): pre-draining toward the lower
  // target inside the feedforward window is the taught move —
  // close below holding, drain pulls down, reopen to brake.
  const preFalling = feedforwardDue && nextSp !== null &&
    nextSp < currentSp && errNow > DEADBAND &&
    (state?.h ?? 0) >= nextSp - DEADBAND && rateNow <= 1.0;
  const feedforwardText = !feedforwardDue ? ""
    : nextIdx === 1
    ? `SP steps to ${nextSp}% a few seconds in — window open. ` +
      "Moving early is allowed feedforward; exact instant unknown"
    : `SP steps to ${nextSp}% at ${nextStep[0]} s — moving early ` +
      "now can pay (feedforward)";
  const earlyStepText = nextStep === null || feedforwardDue ? ""
    : nextIdx === 1
    ? `SP steps to ${nextSp}% a few seconds in — hold current ` +
      "SP; rising now bleeds error points"
    : `SP steps to ${nextSp}% at ${nextStep[0]} s — hold for now; ` +
      "the coaching line will offer it then";
  const brake = isAutoHeat(def.heat)
    ? phase === "RUNNING"
      ? "Set-and-run: adjust " +
        (def.heat === 2 ? "K_c" : "K_c / τ_I") +
        ", press Run, iterate — submit your best before your instructor ends the round"
      : "Set-and-run round: you set the controller, it drives the valve"
    : endedNoResult
    ? "Round over — no result was recorded for you"
    : state?.overflowT !== null && state || state?.finished ||
      phase === "ENDED"
    ? "Round over — valve locked; final trend below"
    : phase !== "RUNNING"
    ? "SP steps up: open valve, ease back before SP, trim to " +
      "hold. Coaching line says when to move early."
    : risingFast
    ? "PV rising fast toward SP — brake now: ease valve back"
    : fallingFast
    ? "PV falling fast toward SP — reopen valve a little now"
    : brakeSettled === "rising"
    ? "Braked — let PV coast to SP; reopen only if it stalls"
    : brakeSettled === "falling"
    ? "Reopened — let PV settle to SP; close only if it stalls"
    : preRising
    ? `Pre-rising to ${nextSp}% — that is allowed feedforward. ` +
      "Ease back near it; don't climb past."
    : preFalling
    ? `Pre-draining to ${nextSp}% — close below holding, let the ` +
      "drain pull it down, reopen to brake."
    : errNow < -DEADBAND && earlyStepText
    ? `Too early for the next target, ${nextSp}% — holding here ` +
      "bleeds error points. Ease back."
    : errNow > DEADBAND && (state?.u ?? holdU) > holdU + 12
    ? "Valve wide open, PV climbing — don't open further; " +
      "ease back near SP"
    : errNow < -DEADBAND && (state?.u ?? holdU) < holdU - 12
    ? "Valve nearly shut, PV dropping — don't close further; " +
      "reopen near SP"
    : errNow > DEADBAND
    ? "Open valve toward SP; ease back before overshoot, " +
      "trim to hold"
    : errNow < -DEADBAND
    ? "Close valve to bring PV down; reopen near SP, trim to hold"
    : nextStep !== null
    ? feedforwardDue
      ? `${feedforwardText}; or hold current SP until it steps`
      : earlyStepText
    : rateNow > 1.0
    ? "In band but rising — ease valve back a little"
    : rateNow < -1.0
    ? "In band but falling — open valve a little"
    : "In the ±2% band — small corrections to stay there";
  // The HTML supplies the final "." after #brakeText; strip any
  // trailing periods from the coaching string so strings that end
  // in "." do not render ".." (F13).
  const brakeText = brake.replace(/\.+$/, "");
  if ($("brakeText").textContent !== brakeText)
    $("brakeText").textContent = brakeText;
  // No steady-state valve indication (user 2026-12-28): students
  // find the holding setting by watching the level. holdU stays
  // internal (coaching triggers only), never displayed.
  announceSrCoaching({ risingFast, fallingFast, errNow, currentSp,
    brakeSettled, preRising, nextSp, feedforwardText });
  // Clock fallback warning is visible in every phase, not only in
  // the connection line (which other states can mask).
  if (clockWarning) {
    $("clockNote").hidden = false;
    $("clockNote").textContent =
      "Clock sync timed out — round timing may be off; tell your instructor.";
  } else if (clockCorrected) {
    $("clockNote").hidden = false;
    $("clockNote").textContent =
      "Clock sync recovered — round timing corrected to the class " +
      "clock; the level kept moving with the valve where you left it.";
  } else if (clockJumped) {
    // Truthful suspend marking (round 17): the gap was integrated
    // under the valve left set, not paused or forgiven.
    $("clockNote").hidden = false;
    $("clockNote").textContent =
      "Round clock kept running while this computer slept — the level " +
      "kept moving with the valve where you left it.";
  } else {
    $("clockNote").hidden = phase !== "RUNNING" ||
      terminalResult() || endedNoResult;
    $("clockNote").textContent =
      "Round clock keeps running if this tab is hidden or offline.";
  }
  // Late-entry disclosure stays visible for the whole heat.
  const late = state && state.joinedElapsed > 0.5 && !endedNoResult;
  $("lateNote").hidden = !late;
  if (late) {
    $("lateNote").textContent =
      `Joined at ${state.joinedElapsed.toFixed(1)} s — ` +
      `${Math.round(scoreChargeFor(state.heat) * (state.lateCharge || 0))} pt late charge (shaded).` +
      (state.joinedElapsed > 10
        ? " Awards ineligible unless the console saw you present early."
        : " Awards eligibility kept.");
  }
  // This aria-live region announces phase changes only; throttled
  // PV/SP/valve/score and proximity warnings use srStatus/srAlert.
  const announceKey = [phase, spectator, removed, !registered,
    identityPending(),
    state?.overflowT !== null && !!state, endedNoResult].join("|");
  if (announceKey !== lastAnnounced) {
    lastAnnounced = announceKey;
    $("liveRegion").textContent = spectator
      ? "Spectator tab. Another tab is playing this round."
      : removed ? "Registration removed."
      : identityPending() ? "Connection problem. Signing in and retrying. Keep this tab open and tell your instructor."
      : identityResolved && !registered ? "Not registered. Join the workshop first."
      : state?.overflowT !== null && state ? "Overflow. Round over for you."
      : endedNoResult ? "Round ended. No result for you."
      : phase === "RUNNING" ? `Round ${heatNo} running.`
      : phase === "COUNTDOWN" ? `Round ${heatNo} starting.`
      : phase === "ENDED" ? "Round ended." : "Standby.";
  }
  // Guard banners: unregistered / removed / spectator states are never
  // overwritten by the ordinary phase rendering, controls disabled.
  if (!MT003_TEST && (removed || spectator || identityPending() ||
      (identityResolved && !registered) ||
      (waiting && $("banner").dataset.terminal && !registered))) {
    if ($("banner").dataset.terminal && !removed && !spectator) {
      $("valve").disabled = true;
      $("btnMinus").disabled = true;
      $("btnPlus").disabled = true;
      placeFocus(false);
      prevControlsLive = false;
      return;
    }
    pill.textContent = removed ? "REMOVED"
      : spectator ? "SPECTATOR"
      : identityPending() ? "CONNECTING" : "NOT REGISTERED";
    pill.className = "pill alarm";
    if (removed) showBanner("Registration removed",
      "Your instructor removed this registration. Return to the hub to rejoin.", true);
    else if (spectator) showBanner("Spectator tab",
      "Another tab on this computer is playing this round. This tab's " +
      "controls are disabled and it is not reporting. Close this tab, " +
      "or close the other tab and this one takes over.", true);
    else if (identityPending()) showBanner("Connection problem — retrying",
      "Signing in to the class board — this page keeps retrying " +
      "on its own. Keep this tab open (no reload needed) and tell " +
      "your instructor if this persists. Controls unlock once " +
      "you are connected.", false);
    else showBanner("Not registered",
      "Join the workshop first so your name appears on the board. " +
      "Controls stay disabled until you are registered.", true);
    $("valve").disabled = true;
    $("btnMinus").disabled = true;
    $("btnPlus").disabled = true;
    placeFocus(false);
    prevControlsLive = false;
    return;
  }
  if (endedNoResult && phase === "RUNNING") {
    // Round 33: arrived at/after the buzzer while the console has
    // not ended the heat yet. No score exists; say so instead of
    // the running screen (or a minted score-0 finisher).
    pill.textContent = "NO RESULT"; pill.className = "pill";
    showBanner("Round ended — no result for you",
      postBuzzerProvisional
        ? "Syncing the round clock to check when you arrived. " +
          "Keep this tab open."
        : "You arrived after this round's clock ran out, so no " +
          "score was recorded for you. Awards follow on the " +
          "projector when your instructor ends the round; keep " +
          "this tab open or return to activities.",
      true, null, rulesText(heatNo));
  } else if (state?.overflowT !== null && state && phase !== "ENDED") {
    pill.textContent = "OVERFLOW"; pill.className = "pill alarm";
    showBanner("Overflow — round over for you",
      `The tank touched 100% at ${state.overflowT.toFixed(1)} s. ` +
      `Score frozen at overflow: ${Math.round(score(state))} ` +
      "(not a finisher score); you rank by survival time. " +
      "Next: keep this tab open and wait — your final trend stays below, " +
      "the rest of the class is still playing, and awards follow on the " +
      "projector when the round ends. Do not reload or leave yet.",
      false, null, ownMetricsText() + "<br>" +
      (endFeedbackText() ? endFeedbackText() + "<br>" : "") +
      rulesText(heatNo));
  } else if (phase === "RUNNING" && state?.finished) {
    pill.textContent = "FINISHED"; pill.className = "pill running";
    showBanner("Finished — waiting for round end",
      `Final score ${Math.round(score(state))}. Valve locked; your result ` +
      (connOnline === false || reporterOk === false
        ? "is frozen but not reaching the class board yet. Keep this " +
          "tab open — reporting resumes when the connection returns, " +
          "and awards follow on the projector when your instructor " +
          "ends the round."
        : "is frozen and still reporting. Keep this tab open — awards follow " +
          "on the projector when your instructor ends the round."),
      false, null, ownMetricsText() + "<br>" +
      (endFeedbackText() ? endFeedbackText() + "<br>" : "") +
      rulesText(heatNo));
  } else if (phase === "RUNNING" && (!clockReady() || clockAhead())) {
    pill.textContent = "SYNCING CLOCK"; pill.className = "pill";
    showBanner("Syncing the round clock — controls locked",
      clockAhead()
        ? "Your saved round is ahead of the class clock. Controls unlock " +
          "when the round clock catches up, so no playing time is gained " +
          "or lost. Keep this tab open."
        : "Waiting for the class clock so everyone starts together. " +
          "Controls unlock as soon as it syncs; keep this tab open.");
  } else if (phase === "RUNNING") {
    pill.textContent = `RUNNING · ROUND ${heatNo}`; pill.className = "pill running";
    $("banner").hidden = true;
  } else if (phase === "COUNTDOWN") {
    pill.textContent = "COUNTDOWN"; pill.className = "pill";
    showBanner(`Round ${heatNo} starting`,
      isAutoHeat(heatNo)
        ? "Set-and-run: set your controller when the countdown reaches " +
          "zero, then Run, iterate and submit your best."
        : "Hands on the valve — controls unlock when the countdown reaches " +
          "zero. The tank and target schedule are previewed below.",
      false, Number.isFinite(elapsed()) ? Math.max(1, Math.ceil(-elapsed())) : 5,
      `<b>${scheduleText(heatNo)}</b><br>${glossText(heatNo)}<br>${rulesText(heatNo)}${lagText(heatNo)}`);
  } else if (phase === "ENDED") {
    // endKind (console-written): aborted = void, nothing recorded;
    // partial = ended early, partial record, no awards/standings;
    // normal/absent = completed heat. Banner must not claim awards
    // or a recorded result that did not happen (A4).
    const endKind = ["aborted", "partial", "voided"].includes(config.endKind)
      ? config.endKind : "normal";
    pill.textContent = endKind === "aborted" ? "ABORTED"
      : endKind === "voided" ? "VOIDED"
      : endKind === "partial" ? "ENDED EARLY"
      : state?.overflowT !== null && state ? "OVERFLOW" : "ENDED";
    pill.className = state?.overflowT !== null && state && endKind === "normal"
      ? "pill alarm" : "pill";
    const m = state && !endedNoResult ? metrics(state) : null;
    if (m && isAutoHeat(heatNo) && autoBest)
      m.score = +autoBest.score.toFixed(2);
    const scoreLine = m
      ? (state.overflowT !== null
          ? `Score frozen at overflow ${m.score} (not a finisher score; ` +
            `ranked by survival time) · survived ${m.survived} s`
          : `Score when it stopped ${m.score}`) +
        ` · error area ${m.softIae} %·s · peak ${m.peakLevel}%. `
      : "";
    if (endKind === "aborted" || endKind === "voided") {
      showBanner(`Round ${endKind} — nothing recorded`,
        `Your instructor ${endKind} this round. ` + scoreLine +
        "No result, awards, or standings were recorded for it. " +
        (m ? "Your trend is below; " : "") +
        "wait for the next round or return to activities.",
        true, null, (ownMetricsText() ? ownMetricsText() + "<br>" : "") +
        (endFeedbackText() ? endFeedbackText() + "<br>" : "") +
        rulesText(heatNo));
    } else if (endKind === "partial") {
      showBanner("Round ended early — partial result",
        "Your instructor ended this round before the clock ran out. " +
        scoreLine +
        "A partial result was recorded, but there are no awards or " +
        "standings for an early-ended round." +
        (m ? " Your trend is below." : ""),
        true, null, (ownMetricsText() ? ownMetricsText() + "<br>" : "") +
        (endFeedbackText() ? endFeedbackText() + "<br>" : "") +
        rulesText(heatNo));
    } else {
      showBanner(endedNoResult ? "Round ended — no result for you"
          : state?.overflowT !== null && state ? "Round over — overflow" : "Round complete",
        endedNoResult
          ? "This round had already ended when you arrived, so no score was " +
            "recorded for you. Awards are on the projector."
          : m ? (state.overflowT !== null
              ? `Score frozen at overflow ${m.score} (not a finisher score; ` +
                `ranked by survival time) · survived ${m.survived} s`
              : `Final score ${m.score}`) +
            ` · error area ${m.softIae} %·s · peak ${m.peakLevel}%` +
            (state.joinedElapsed > 10
              ? ` · joined at ${state.joinedElapsed.toFixed(1)} s ` +
                "(award/standings-ineligible unless seen present early)" : "") +
            ". Awards are on the projector; your final trend is below."
          : "Awards are on the projector.", true, null, (ownMetricsText() ? ownMetricsText() + "<br>" : "") +
        (endFeedbackText() ? endFeedbackText() + "<br>" : "") +
        rulesText(heatNo));
    }
    // Auto-return to the hub; ANY keydown/pointer interaction
    // cancels it (listener below). The countdown is announced to
    // screen readers at 20/10/5 s (round 12) — previously it was
    // visual-only and an SR user could be navigated away mid-read.
    if (returnRound !== roundKey) resetReturn(roundKey);
    if (returnDeadline === null && !returnCancelled) {
      returnDeadline = performance.now() + 20000;
      returnAnnounced = null;
    }
    if (returnDeadline !== null) {
      const left = Math.ceil((returnDeadline - performance.now()) / 1000);
      if (left <= 0) { location.href = hubHref; return; }
      $("returnNote").textContent =
        `Returning to activities in ${left} s — tap or press a key to stay.`;
      const bucket = left > 10 ? 20 : left > 5 ? 10 : 5;
      if (returnAnnounced !== bucket) {
        returnAnnounced = bucket;
        $("srReturn").textContent =
          `Returning to activities in ${left} seconds. ` +
          "Press any key or tap anywhere to stay on this page.";
      }
    } else if (returnCancelled) {
      $("returnNote").textContent =
        "Auto-return cancelled — use Return to activities when ready.";
    } else {
      $("returnNote").textContent = "";
    }
  } else {
    pill.textContent = "STANDBY"; pill.className = "pill";
    const armed = config.activeActivity === "tank-level" &&
      config.roundState === "armed";
    showBanner(armed ? `Unit 100 armed — Round ${heatNo}` : "Standby",
      armed
        ? isAutoHeat(heatNo)
          ? "Objective: tune the controller so the level follows the red " +
            "setpoint. Preview below; the round starts on your instructor's signal."
          : "Objective: move LV-101 so the level follows the red setpoint. " +
            "Preview the tank and schedule below; the round starts on your instructor's signal."
        : "Waiting for your instructor to start Unit 100. Keep this tab open, " +
          "or return to the activity hub.",
      true, null,
      // Compact standby details (round 14): full gloss/rules are on
      // the hub and countdown banner; long text clipped at 768 tall.
      `<b>${scheduleText(heatNo)}</b><br>` +
      "<b>You are the controller</b> (LIC-101 in MAN): PV = level, " +
      `SP = target, OP = your valve. Score = 1000 − ${scoreChargeFor(heatNo)} × error area ` +
      "beyond ±2% of SP; touching 100% overflows and ends your round." +
      lagText(heatNo));
    // Auto-navigation from the hub fires once per arm and is already
    // consumed (round 14): warn that leaving now means coming back
    // manually when the heat starts.
    $("returnNote").textContent = armed
      ? "Leaving now? The hub will not bring you back automatically " +
        "when the round starts — reopen Unit 100 yourself."
      : "";
  }
  if (phase !== "ENDED" && phase !== "STANDBY")
    $("returnNote").textContent = "";
  const live = controlsLive();
  $("valve").disabled = !live;
  $("btnMinus").disabled = !live;
  $("btnPlus").disabled = !live;
  placeFocus(live);
  prevControlsLive = live;
}
// Any interaction while the auto-return countdown is armed cancels
// it — every keydown (including modifiers/arrows) and every pointer
// press anywhere, capture phase so no handler can swallow it first.
// The hub link needs no exception: cancelling then following the
// link still navigates; pressing it and dragging off stays here.
for (const ev of ["pointerdown", "keydown"]) {
  addEventListener(ev, () => {
    if (phase === "ENDED" && returnDeadline !== null) {
      returnDeadline = null; returnCancelled = true;
      returnAnnounced = null;
      $("returnNote").textContent =
        "Auto-return cancelled — use Return to activities when ready.";
      $("srReturn").textContent =
        "Auto-return cancelled. You will stay on this page.";
    }
  }, true);
}

// --- Trend + readouts ------------------------------------------------------
function drawTrend() {
  const cv = $("trend"), dpr = devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const heatNo = state?.heat || noResultHeat ||
    ([1,2,3,4].includes(config.heat) ? config.heat : 1), def = heatDef(heatNo), dur = def.duration;
  const narrow = W < 560; // phone: shrink margins/labels, no collisions
  // Margins keep every label clear of plot lines and canvas borders:
  // left fits right-aligned "100 OVERFLOW", top fits the legend row
  // above the overflow line, right/bottom inset the end labels.
  const L = narrow ? 66 : 104, R = 18;
  const T = H < 150 ? 18 : 30, B = H < 150 ? 18 : 28;
  const pw = W - L - R, ph = Math.max(10, H - T - B);
  const tiny = H < 70; // landscape squeeze: traces only, no label pile-up
  // Round 23: at the reserved 70px landscape height the full label
  // set piles up (axis labels every ~8px under 11px type, band and
  // late-charge annotations crossing gridlines). Sparse labels
  // keep 0/50/100 + legend + time readable instead of all-or-none.
  const sparse = H < 110;
  const X = (t) => L + (t / dur) * pw, Y = (v) => T + (1 - v / 100) * ph;
  g.font = `${narrow ? 10 : 11}px Montserrat, Arial, sans-serif`;
  // In-plot annotations (round 28): deferred and drawn last on an
  // opaque plate, so no SP/grid/PV line can strike through the text
  // wherever the schedule puts it (dashed SP 90 crossed the band
  // label at its fixed offset; the late-entry label sat on a
  // gridline). The plate interrupts lines behind the text only.
  const annotations = [];

  // Deadband band + SP preview. Before the first step happens, its
  // instant is NOT drawn exactly (A2/A3): a 3-6 s uncertainty window
  // is shaded instead. Once the step has occurred it is observable
  // and the exact schedule is drawn.
  const steps = effectiveSteps(heatNo, state?.stepDelay);
  const stepKnown = !state || state.t >= steps[1][0] || phase === "ENDED";
  const bandRect = (t0, t1, v) => g.rect(X(t0), Y(Math.min(100, v + DEADBAND)),
    X(t1) - X(t0), Y(Math.max(0, v - DEADBAND)) - Y(Math.min(100, v + DEADBAND)));
  g.beginPath();
  steps.forEach(([ts, v], i) => {
    const tEnd = steps[i + 1]?.[0] ?? dur;
    if (!stepKnown && i === 0) bandRect(ts, 3, v);
    else if (!stepKnown && i === 1) bandRect(6, tEnd, v);
    else bandRect(ts, tEnd, v);
  });
  g.fillStyle = "rgba(20,108,46,.10)"; g.fill();
  if (!stepKnown) {
    g.fillStyle = "rgba(224,1,34,.08)";
    g.fillRect(X(3), T, X(6) - X(3), ph);
    if (!tiny && !sparse) {
      // Baselines 15px apart: plates are 14px tall, so the old
      // 11px spacing overlapped the two plates (round 40).
      annotations.push({ text: "step", x: X(3) - 2, y: T + ph - 18,
        color: "#b8011c" });
      annotations.push({ text: "window", x: X(3) - 8, y: T + ph - 3,
        color: "#b8011c" });
    }
  }
  g.beginPath();
  steps.forEach(([ts, v], i) => {
    const tEnd = steps[i + 1]?.[0] ?? dur;
    if (!stepKnown && i === 0) { g.moveTo(X(ts), Y(v)); g.lineTo(X(3), Y(v)); }
    else if (!stepKnown && i === 1) { g.moveTo(X(6), Y(v)); g.lineTo(X(tEnd), Y(v)); }
    else {
      if (i === 0) g.moveTo(X(ts), Y(v)); else g.lineTo(X(ts), Y(v));
      g.lineTo(X(tEnd), Y(v));
    }
  });
  // Scheduled-SP preview: dashed dark red (#a8001a on white ~7.8:1,
  // well over the 3:1 graphical floor; the old 45%-alpha red was
  // ~2.3:1 and vanished on a projector). Dash + darker shade keep
  // it distinct from the solid actual-SP trace.
  g.strokeStyle = "#a8001a"; g.setLineDash([5, 4]);
  g.lineWidth = 1.8; g.stroke(); g.setLineDash([]);
  // Late-entry retroactive charge (A1): shaded area between the start
  // level and the deadband edge, from t=0 to entry, annotated.
  if (state && state.joinedElapsed > 0.5 && !endedNoResult) {
    const entry = Math.min(state.joinedElapsed, dur);
    g.beginPath();
    let started = false;
    for (let tt = 0; tt <= entry; tt += 0.25) {
      const spT = spAt(heatNo, tt, state.stepDelay);
      const edge = spT + Math.sign(def.h0 - spT) *
        Math.min(DEADBAND, Math.abs(def.h0 - spT));
      if (!started) { g.moveTo(X(tt), Y(edge)); started = true; }
      else g.lineTo(X(tt), Y(edge));
    }
    g.lineTo(X(entry), Y(def.h0)); g.lineTo(X(0), Y(def.h0));
    g.closePath();
    g.fillStyle = "rgba(183,121,31,.30)"; g.fill();
    g.strokeStyle = "rgba(183,121,31,.8)"; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(X(0), Y(def.h0)); g.lineTo(X(entry), Y(def.h0));
    g.stroke(); g.setLineDash([]);
    if (!tiny && H >= 90) {
      // Below the start level, on a plate (round 28) so grid/SP/PV
      // lines cannot cross the text at any start level.
      annotations.push({
        text: `late-entry charge −${Math.round(scoreChargeFor(state.heat) * (state.lateCharge || 0))} pts`,
        x: X(0) + 8, y: Y(def.h0) + 20, color: "#7a4d00" });
    }
  }

  for (const v of [0, 25, 50, 75, 100]) {
    g.strokeStyle = v === 100 ? "#e00122" : "#e2e2e2";
    g.setLineDash(v === 100 ? [6, 4] : []);
    g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke();
    g.setLineDash([]);
    if (!tiny && (!sparse || v % 50 === 0)) {
      g.fillStyle = v === 100 ? "#b8011c" : "#4d4d4d";
      // Axis labels right-aligned, ending 10px before the plot edge,
      // so the overflow line never crosses its own label.
      g.textAlign = "right";
      g.fillText(v === 100 ? (narrow ? "100 OVF" : "100 OVERFLOW") : String(v),
        L - 10, Y(v) + 4);
      g.textAlign = "left";
    }
  }
  if (!tiny) {
  g.fillStyle = "#4d4d4d";
  // Time labels inset from both canvas borders.
  g.textAlign = "left";
  g.fillText("0 s", X(0), H - 8);
  g.textAlign = "center";
  g.fillText(`${Math.round(dur / 2)} s`, X(dur / 2), H - 8);
  g.textAlign = "right";
  g.fillText(`${Math.round(dur)} s`, X(dur), H - 8);
  g.textAlign = "left";
  }

  // Split history into contiguous segments; a reload/late-entry gap
  // breaks the trace instead of drawing a false straight line.
  const segments = [];
  for (const p of history) {
    const seg = segments.at(-1);
    if (!seg || p.t - seg.at(-1).t > 0.35) segments.push([p]);
    else seg.push(p);
  }
  for (const seg of segments) {
    if (seg.length < 2) continue;
    // Shaded = scored (soft) error only: PV to the nearest deadband
    // edge, nothing inside the band. Matches score arithmetic.
    const edge = (p) => p.sp + Math.sign(p.pv - p.sp) *
      Math.min(DEADBAND, Math.abs(p.pv - p.sp));
    g.beginPath();
    seg.forEach((p, i) => i ? g.lineTo(X(p.t), Y(edge(p))) : g.moveTo(X(p.t), Y(edge(p))));
    [...seg].reverse().forEach((p) => g.lineTo(X(p.t), Y(p.pv)));
    g.closePath(); g.fillStyle = "rgba(224,1,34,.16)"; g.fill();
    g.beginPath();
    seg.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p.sp)) : g.moveTo(X(p.t), Y(p.sp)));
    g.strokeStyle = "#e00122"; g.lineWidth = 2; g.stroke();
    g.beginPath();
    seg.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p.pv)) : g.moveTo(X(p.t), Y(p.pv)));
    g.strokeStyle = "#1a1a1a"; g.lineWidth = 2.5; g.stroke();
    g.lineWidth = 1;
  }
  // Legend: solid = actual PV/SP history, dashed = scheduled SP
  // (future setpoint schedule preview, incl. step window).
  const legend = [
    ["PV", "#1a1a1a", []],
    ["SP", "#e00122", []],
    [narrow ? "sched SP" : "scheduled SP", "#a8001a", [5, 4]],
  ];
  // Band label (round 28): in the top margin beside the legend,
  // where no plot line runs — at its old in-plot offset the dashed
  // scheduled-SP line struck through it whenever SP was 90. Only
  // when the margin is too narrow for label + legend does it fall
  // back to a plated in-plot annotation.
  if (!tiny && H >= 90) {
    const bandText = narrow ? "±2% band" : "±2% band: no points lost";
    const legendW = legend.reduce((sum, [label]) => sum +
      g.measureText(label).width + (narrow ? 16 : 22) + 4 +
      (narrow ? 10 : 16), 0);
    if (L + 8 + g.measureText(bandText).width + 16 < L + pw - legendW) {
      g.fillStyle = "#0f5a26";
      g.fillText(bandText, L + 8, T - 4);
    } else {
      annotations.push({ text: bandText, x: L + 8, y: T + 16,
        color: "#0f5a26" });
    }
  }
  // Plated annotations last, over every line/trace (round 28).
  // Round 40: de-overlap plates before drawing — Heat 1 re-entry put
  // the late-entry plate over the step/window labels at 1366x768.
  // Later annotations shift up in 15px steps until clear (bounded
  // by the plot top), so no label strikes through another.
  g.textAlign = "left";
  const placed = [];
  for (const a of annotations) {
    a.w = g.measureText(a.text).width;
    while (a.y > T + 12 && placed.some((p) =>
        a.x - 3 < p.x + p.w + 3 && p.x - 3 < a.x + a.w + 3 &&
        Math.abs(a.y - p.y) < 15)) a.y -= 15;
    placed.push(a);
  }
  for (const a of annotations) {
    const w = a.w;
    g.fillStyle = "rgba(255,255,255,.94)";
    g.fillRect(a.x - 3, a.y - 10, w + 6, 14);
    g.strokeStyle = "rgba(0,0,0,.18)"; g.lineWidth = 1;
    g.strokeRect(a.x - 3, a.y - 10, w + 6, 14);
    g.fillStyle = a.color;
    g.fillText(a.text, a.x, a.y);
  }
  let lx = L + pw;
  g.textAlign = "right";
  for (const [label, colour, dash] of tiny ? [] : [...legend].reverse()) {
    g.fillStyle = "#333";
    g.fillText(label, lx, T - 4);
    const tw = g.measureText(label).width;
    g.strokeStyle = colour; g.lineWidth = 2; g.setLineDash(dash);
    g.beginPath();
    const sw = narrow ? 16 : 22;
    g.moveTo(lx - tw - sw - 4, T - 8); g.lineTo(lx - tw - 4, T - 8);
    g.stroke(); g.setLineDash([]); g.lineWidth = 1;
    lx -= tw + sw + (narrow ? 10 : 16);
  }
  g.textAlign = "left";
}

// Screen-reader coaching (round 13): the visual brake line is the
// operability cue sighted students steer by, so SR users get the
// same instruction spoken — but only when the coaching category
// (or the SP, e.g. at a step) actually changes, and at most one
// non-urgent cue per 4 s
// (a queued cue delivers the latest instruction, never a backlog).
// Brake/reopen cues are urgent and bypass the throttle; the
// distance-aware hysteresis on brakeLatch already prevents them
// flip-flopping. Categories mirror the brake-line branches.
function announceSrCoaching({ risingFast, fallingFast, errNow,
    currentSp, brakeSettled, preRising, nextSp, feedforwardText }) {
  const active = phase === "RUNNING" && state && !endedNoResult &&
    registered && !spectator && !removed &&
    state.overflowT === null && !state.finished;
  if (!active) {
    if (phase !== "RUNNING") {
      lastCoachKey = null;
      clearTimeout(coachTimer); coachTimer = null;
    }
    return;
  }
  const [category, text] = risingFast
    ? ["brake", `Brake now: level rising fast toward the ` +
        `${currentSp.toFixed(0)} percent target. Ease the valve back.`]
    : fallingFast
    ? ["reopen", `Reopen now: level falling fast toward the ` +
        `${currentSp.toFixed(0)} percent target. Open the valve a little.`]
    : brakeSettled
    ? ["coast", `Braked. Let the level coast toward the ` +
        `${currentSp.toFixed(0)} percent target; adjust a little ` +
        `only if it stalls outside the band.`]
    : preRising
    ? ["feedforward", `Pre-rising toward the next target, ` +
        `${nextSp} percent. That is allowed feedforward. Ease the ` +
        `valve back as the level nears it.`]
    : errNow > DEADBAND
    ? ["open", `Level below the ${currentSp.toFixed(0)} percent target. ` +
        `Open the valve to raise it; ease it back as the level nears ` +
        `the target, then trim until it holds steady.`]
    : errNow < -DEADBAND
    ? ["close", `Level above the ${currentSp.toFixed(0)} percent target. ` +
        `Close the valve to bring it down; reopen a little as it ` +
        `approaches the target, then trim until it holds steady.`]
    : feedforwardText
    ? ["feedforward", `${feedforwardText}. Or keep holding the ` +
        `current target until it steps.`]
    : ["hold", `Level in the target band. Make small valve ` +
        `corrections to keep it there.`];
  const key = `${category}|${currentSp}`;
  if (key === lastCoachKey) {
    // Back to the announced category: cancel any queued cue for a
    // category that no longer applies.
    clearTimeout(coachTimer); coachTimer = null;
    return;
  }
  const urgent = category === "brake" || category === "reopen";
  const wait = urgent ? 0 : 4000 - (performance.now() - lastCoachAt);
  const deliver = () => {
    coachTimer = null;
    // Re-check at delivery: a queued cue must not speak for a heat
    // that has since ended, overflowed, or changed category — the
    // next renderPhase change will announce the current category.
    if (phase !== "RUNNING" || !state || state.overflowT !== null ||
        state.finished || endedNoResult || !registered || spectator ||
        removed) return;
    lastCoachKey = key;
    lastCoachAt = performance.now();
    // Round 15: brake/reopen are time-critical, so they interrupt
    // (assertive) instead of queueing behind polite status cues.
    // A dedicated region keeps them from clobbering the >=95%
    // proximity warning in srAlert. Toggle a trailing space so a
    // repeated identical cue still mutates and re-announces.
    const region = $(urgent ? "srCoachAlert" : "srCoach");
    region.textContent = region.textContent === text ? text + " " : text;
  };
  clearTimeout(coachTimer); coachTimer = null;
  if (wait <= 0) deliver();
  else coachTimer = setTimeout(deliver, wait);
}

// Screen-reader status (round 9): PV/SP/valve/score at most every
// 10 s of heat time, plus a latched assertive warning on crossing
// 95% (reset only after falling below 94.5%, so hovering at the
// threshold cannot repeat it). Phase changes use liveRegion.
function announceSrStatus(h, sp, u) {
  const active = phase === "RUNNING" && state && !endedNoResult &&
    registered && !spectator && !removed &&
    state.overflowT === null && !state.finished;
  if (!active) {
    if (phase !== "RUNNING") {
      lastSrStatusBucket = null;
      proximityAnnounced = false;
      lastSpObserved = null;
      spObservedRound = null;
    }
    return;
  }
  // SP step announced immediately (round 10), not at the next 10 s
  // bucket: the step instant is randomized, so a screen-reader user
  // otherwise learns the target moved up to 10 s late.
  const roundNow = roundKey || enteredRound || config.roundId || "";
  if (spObservedRound !== roundNow) {
    spObservedRound = roundNow;
    lastSpObserved = null;
  }
  if (lastSpObserved !== null && sp !== lastSpObserved) {
    $("srStatus").textContent =
      `Setpoint stepped to ${sp.toFixed(0)} percent. ` +
      `Level ${h.toFixed(1)} percent, valve ${u.toFixed(1)} percent.`;
    lastSrStatusBucket = Math.floor(state.t / 10); // don't overwrite at once
  }
  lastSpObserved = sp;
  const bucket = Math.floor(state.t / 10);
  if (bucket !== lastSrStatusBucket) {
    lastSrStatusBucket = bucket;
    $("srStatus").textContent =
      `${Math.floor(state.t)} seconds. Level ${h.toFixed(1)} percent, ` +
      `target ${sp.toFixed(0)} percent, valve ${u.toFixed(1)} percent, ` +
      `score ${Math.round(score(state))}.`;
  }
  if (h >= 95 && !proximityAnnounced) {
    proximityAnnounced = true;
    $("srAlert").textContent =
      `Warning: level ${h.toFixed(1)} percent, near overflow. ` +
      `Valve ${u.toFixed(1)} percent.`;
  } else if (h < 94.5) {
    proximityAnnounced = false;
  }
}
// Valve-change feedback for screen-reader users (round 10): the
// slider carries aria-valuetext (render), and button/keyboard/drag
// changes announce the settled position after a short debounce, so
// hold-to-repeat does not flood the live region.
function announceValveChange() {
  if (!state) return;
  const lag = valveTau(state.heat) > 0;
  const uAct = Number.isFinite(state.uAct) ? state.uAct : state.u;
  $("valve").setAttribute("aria-valuetext", lag
    ? `demand ${state.u.toFixed(1)} percent, actual stem ${uAct.toFixed(1)} percent open`
    : `${state.u.toFixed(1)} percent open`);
  clearTimeout(valveAnnounceTimer);
  valveAnnounceTimer = setTimeout(() => {
    if (state) $("srValve").textContent = lag
      ? `Valve demand ${state.u.toFixed(1)} percent, actual stem ${uAct.toFixed(1)} percent open.`
      : `Valve ${state.u.toFixed(1)} percent open.`;
  }, 600);
}
function render() {
  const heatNo = state?.heat || noResultHeat ||
    ([1,2,3,4].includes(config.heat) ? config.heat : 1);
  const def = heatDef(heatNo);
  const h = state?.h ?? def.h0;
  const sp = state ? spAt(heatNo, state.t, state.stepDelay)
    : endedNoResult ? def.steps.at(-1)[1] : def.steps[0][1];
  const u = state?.overflowT !== null && state ? 0 : (state?.u ?? 0);
  $("roPv").textContent = `${h.toFixed(1)}%`;
  $("roSp").textContent = `${sp.toFixed(0)}%`;
  // SP step visual cue (round 11): flash the SP readout when the
  // target steps while running (SR users get announceSrStatus).
  const spRound = roundKey || enteredRound || config.roundId || "";
  if (spVisualRound !== spRound) { spVisualRound = spRound; lastSpVisual = null; }
  if (phase === "RUNNING" && state && !endedNoResult) {
    if (lastSpVisual !== null && sp !== lastSpVisual) {
      const box = $("spBox");
      box.classList.remove("step-flash");
      void box.offsetWidth; // restart animation on a second step
      box.classList.add("step-flash");
      clearTimeout(spFlashTimer);
      spFlashTimer = setTimeout(() => box.classList.remove("step-flash"), 1500);
    }
    lastSpVisual = sp;
  } else if (phase !== "RUNNING") {
    lastSpVisual = null;
  }
  // Error readout is SP-PV (positive = level below target, open valve).
  // Normalize a value that rounds to 0.0 so it never shows "−0.0" (F13).
  const errVal = Math.abs(sp - h) < 0.05 ? 0 : sp - h;
  $("roErr").textContent = `${errVal >= 0 ? "+" : "−"}${Math.abs(errVal).toFixed(1)}`;
  const uAct = state?.overflowT !== null && state ? 0
    : (state?.uAct ?? u);
  const lagHeat = valveTau(heatNo) > 0;
  $("opLbl").textContent = lagHeat ? "OP · Valve (actual)" : "OP · Valve";
  $("roOp").textContent = `${uAct.toFixed(1)}%`;
  // Single OP number at the valve = actual stem; demand is the
  // thumb, the travelling gap is the hatched shading (no dual
  // cmd/actual text). Heat 1 is instant: uAct === u, fill meets
  // the thumb and the gap is zero-width.
  $("opVal").textContent = `OP ${uAct.toFixed(1)}%`;
  const wrap = $("valveWrap");
  MtValve.set(wrap, u, uAct);
  $("stemLegend").style.visibility = lagHeat ? "" : "hidden";
  // Thumb always mirrors OP, focused or not (round 23). The old
  // focus guard left the thumb at the page-default 32% on late
  // entry/reload/takeover — unlock focuses the slider before the
  // first render could sync it — so grabbing the apparent thumb
  // slammed the real valve to the wrong position. Syncing while
  // focused cannot fight a drag: state.u only changes through
  // this slider (input sets it from the thumb) or nudge (which
  // sets the thumb itself), so render writes back the same value.
  $("valve").value = u;
  $("valve").setAttribute("aria-valuetext", lagHeat
    ? `demand ${u.toFixed(1)} percent, actual stem ${uAct.toFixed(1)} percent open`
    : `${u.toFixed(1)} percent open`);
  const soft = state?.softIae ?? 0;
  $("scoreVal").textContent = !state || endedNoResult ? "—"
    : isAutoHeat(heatNo) && autoBest && !autoPlaying
      ? Math.round(autoBest.score)
    : isAutoHeat(heatNo) && !autoBest && !autoPlaying && autoRunCount === 0
      ? "—"
    : Math.round(score(state));
  // Proximity warning + rate of rise.
  const pvBox = $("pvBox");
  pvBox.className = "readout" + (h >= 98 ? " danger" : h >= 95 ? " warn" : "");
  const rate = state && phase === "RUNNING" &&
      state.overflowT === null && !state.finished ? deriv(h, uAct) : 0;
  const rateEl = $("rateVal");
  rateEl.textContent = rate !== 0
    ? `${rate > 0 ? "▲" : "▼"} ${Math.abs(rate).toFixed(1)} %/s` : "";
  rateEl.className = "rate" + (rate > 0.2 && h >= 90 ? " rising" : "");
  $("iaeVal").textContent = endedNoResult
    ? "No score recorded for this round"
    : `Error area ${soft.toFixed(1)} %·s · Score = 1000 − ` +
      `${(scoreChargeFor(heatNo) * soft).toFixed(1)}` +
      (scoreChargeFor(heatNo) * soft > 1000 ? " (floored at 0)" : "");
  // Clock shows time remaining in the heat (countdown before start).
  const pill = $("clockPill");
  if (phase === "COUNTDOWN") {
    pill.textContent = Number.isFinite(elapsed())
      ? `Starts in ${Math.max(0, Math.ceil(-elapsed()))} s` : "Starting…";
  } else if (phase === "RUNNING" && state && isAutoHeat(heatNo)) {
    pill.textContent = autoSubmitted ? "SUBMITTED ✓" : "SET-AND-RUN";
  } else if (phase === "RUNNING" && state) {
    const left = Math.max(0, def.duration - state.t);
    pill.textContent =
      `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(Math.floor(left % 60)).padStart(2, "0")} left`;
  } else if (state?.overflowT !== null && state) {
    pill.textContent = `Survived ${state.overflowT.toFixed(1)} s`;
  } else if (phase === "ENDED" || endedNoResult) {
    pill.textContent = "Round ended";
  } else {
    pill.textContent = `Round ${heatNo} · ${def.duration} s`;
  }
  announceSrStatus(h, sp, u);
  // Trend text alternative follows the same 10 s cadence as srStatus.
  const ariaBucket = Math.floor((state?.t ?? 0) / 10);
  if (ariaBucket !== render._ariaBucket) {
    render._ariaBucket = ariaBucket;
    $("trend").setAttribute("aria-label",
      `Trend plot. Level ${h.toFixed(0)} percent, target ${sp.toFixed(0)} percent, ` +
      `valve ${u.toFixed(0)} percent, score ${$("scoreVal").textContent}.`);
  }
  // Schematic liquid: tank rim y=110 (100%), floor y=348 (0%) in
  // viewBox units, so the surface touches the rim at 100 and the
  // floor at 0 — no visual freeboard, no floating puddle.
  const lh = (Math.min(100, Math.max(0, h)) / 100) * 238;
  const surfaceY = 348 - lh;
  $("liquid").setAttribute("y", surfaceY);
  $("liquid").setAttribute("height", lh);
  $("liquid").setAttribute("fill",
    h >= 98 ? "#e00122" : h >= 95 ? "#e0a100" : "#9db8c4");
  if ($("liquid1") && Number.isFinite(state?.h1)) {
    const lh1 = (Math.min(100, Math.max(0, state.h1)) / 100) * 238;
    $("liquid1").setAttribute("y", 348 - lh1);
    $("liquid1").setAttribute("height", lh1);
    $("liquid1").setAttribute("fill",
      state.h1 >= 98 ? "#e00122" : state.h1 >= 95 ? "#e0a100" : "#c7d8df");
    $("tank1Pct").setAttribute("y", state.h1 >= 55 ? 348 - lh1 + 24 : 348 - lh1 - 10);
    $("tank1Pct").setAttribute("fill", state.h1 >= 98 ? "#ffffff" : "#1a1a1a");
    $("tank1Pct").textContent = `${state.h1.toFixed(1)}%`;
  }
  // In-tank %: never straddles the liquid surface — above it while
  // the level is low, inside the liquid once there is room below
  // the surface. White on the danger red (#fff on #e00122 ~4.9:1,
  // >=4.5:1); dark text on amber/blue/white otherwise. At h>=98
  // the liquid always covers the label, so white is never on white.
  $("tankPct").setAttribute("y", h >= 55 ? surfaceY + 24 : surfaceY - 10);
  $("tankPct").setAttribute("fill", h >= 98 ? "#ffffff" : "#1a1a1a");
  $("tankPct").textContent = `${h.toFixed(1)}%`;
  $("schemLevel").textContent = `${h.toFixed(1)}%`;
  drawTrend();
}


// Advance with trend history backfilled at 10 Hz. A reload/sleep gap
// integrated in one advanceTo jump left a hole in history and a
// discontinuous PV segment (live battery 2026-12-28: trace ended,
// gap, then a separate block at the resumed level). Stepping in
// 0.1 s increments records the unattended trajectory the integrator
// actually computed, so history t stays contiguous and PV continuous.
function advanceWithHistory(targetT) {
  if (!state) return;
  while (state.t < targetT - 1e-9 &&
         state.overflowT === null && !state.finished) {
    advanceTo(state, Math.min(targetT, state.t + 0.1));
    if (!history.length || state.t - history.at(-1).t >= 0.09 ||
        state.overflowT !== null || state.finished) {
      if (history.length && state.t <= history.at(-1).t) continue;
      history.push({ t: state.t, pv: state.h,
                     sp: spAt(state.heat, state.t, state.stepDelay) });
      if (history.length > 1200) history = history.slice(-1000);
    }
  }
}

// --- Valve input -------------------------------------------------------------
// A valve change first advances integration to now under the OLD
// valve position, so the new position never applies retroactively
// to the interval since the last tick.
function advanceToNow() {
  checkSuspend(); // a valve move after wake must not apply to slept time
  if (state && phase === "RUNNING" && clockReady() &&
      registered && !spectator && !removed && !isPreviewState()) {
    advanceWithHistory(Math.min(elapsed(), heatDef(state.heat).duration));
  }
}
function nudge(delta) {
  if (!controlsLive()) return;
  advanceToNow();
  if (!controlsLive()) { renderPhase(); render(); return; }
  setValve(state, state.u + delta);
  $("valve").value = state.u;
  announceValveChange();
  render();
}
$("valve").addEventListener("input", (e) => {
  if (!controlsLive()) return;
  advanceToNow();
  if (!controlsLive()) { renderPhase(); render(); return; }
  setValve(state, +e.target.value);
  announceValveChange();
  render();
});
for (const [btn, d] of [[$("btnMinus"), -2], [$("btnPlus"), 2]]) {
  let timer = null;
  btn.addEventListener("pointerdown", () => {
    nudge(d);
    clearInterval(timer);
    timer = setInterval(() => nudge(d), 180);
  });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) {
    btn.addEventListener(ev, () => clearInterval(timer));
  }
  // Keyboard Enter/Space fires click with detail 0 (pointer clicks
  // already nudged on pointerdown, so ignore those here).
  btn.addEventListener("click", (e) => { if (e.detail === 0) nudge(d); });
}
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return; // browser/OS shortcuts
  if (e.target?.tagName === "TEXTAREA" ||
      (e.target?.tagName === "INPUT" && e.target.type === "text")) return;
  // Native range keys (round 23): Home/End slam the focused slider
  // to 0%/100% — a stray End is a sustained full valve and an
  // overflow path — and PageUp/PageDown jump ±10%. Neither was
  // documented. Home/End on the valve are swallowed outright
  // (even if controls just went non-live under focus); PageUp/
  // PageDown map to the documented ±5% coarse step below.
  if ((e.key === "Home" || e.key === "End") && e.target === $("valve")) {
    e.preventDefault();
    return;
  }
  if (!controlsLive()) return;
  // Arrow keys work wherever focus is — slider, −/+ buttons, body —
  // with one consistent step size (native slider stepping is
  // pre-empted by preventDefault below).
  const step = e.shiftKey ? 5 : 1;
  if (e.key === "ArrowLeft" || e.key === "ArrowDown") { e.preventDefault(); nudge(-step); }
  if (e.key === "ArrowRight" || e.key === "ArrowUp") { e.preventDefault(); nudge(step); }
  if (e.key === "PageDown") { e.preventDefault(); nudge(-5); }
  if (e.key === "PageUp") { e.preventDefault(); nudge(5); }
});

// --- Main tick: integrate by elapsed wall time, background-tab safe -------
setInterval(() => {
  if (!offsetKnown && !clockWarning && performance.now() - bootMono > 15000) {
    clockWarning = true;
    anchorClock(0); // proceed on local clock, visibly warned
    updateConnStatus();
  }
  // uid becoming known after config created a preview state is
  // handled inside applyConfig (uidChanged -> enterRound, saved
  // state first), so identity/config arrival order cannot matter.
  applyConfig();
  // Provisional entry correction (round 24) on whichever arrival
  // completes the picture — offset, config/startAt, registration,
  // tab takeover — not only the offset listener. No-op once done.
  recomputeProvisionalEntry();
  checkSuspend(); // before integrating: slept time counts (round 17)
  checkTabLock();
  syncReporter();
  if (removed && !MT003_TEST) { renderPhase(); return; }
  // MT-003 D: ?test=1 manual practice advances on local tick time
  // (no class clock, no reporting, no save; see hook above).
  if (MT003_TEST && state && phase !== "RUNNING" &&
      !isAutoHeat(state.heat) && state.overflowT === null &&
      !state.finished) {
    advanceWithHistory(Math.min(
      heatDef(state.heat).duration, state.t + 0.05));
  }
  const now = performance.now();
  const sampleDue = now - lastSampleWall >= 100; // 10 Hz
  if (state && phase === "RUNNING" && registered && !spectator &&
      !isPreviewState()) {
    if (clockReady() && !isAutoHeat(state.heat)) {
      advanceWithHistory(Math.min(elapsed(), heatDef(state.heat).duration));
    }
    if (sampleDue && clockReady()) {
      lastSampleWall = now;
      const sp = spAt(state.heat, state.t, state.stepDelay);
      // History is appended by advanceWithHistory (10 Hz, gap-
      // backfilled); trend stops at the freeze instant.
      if (!reportingSuppressed()) {
        reporter.sample({ pv: +state.h.toFixed(2), sp,
          cmd: +state.u.toFixed(1), stem: +state.uAct.toFixed(1) }, state.t);
      }
    }
    saveLocal(state.overflowT !== null || state.finished);
  } else if (state && (state.overflowT !== null || state.finished ||
                       phase === "ENDED")) {
    // Frozen final state keeps reporting AND sampling pv/sp at 10 Hz so
    // the board dual plot stays live and the card never dims (§5).
    // Sample timestamps keep advancing past heat end; the trend trace
    // itself is capped at the heat duration.
    if (sampleDue && registered && !spectator && !endedNoResult &&
        !deadHeat() && !provisionalSuppressed()) {
      lastSampleWall = now;
      const def = heatDef(state.heat);
      const tSample = Math.max(state.t, Math.min(elapsed(), def.duration + 3600));
      reporter.sample(
        { pv: +state.h.toFixed(2),
          sp: spAt(state.heat, def.duration, state.stepDelay) },
        tSample);
      // No history points after freeze: shading/trace end at the
      // overflow/finish instant (round 3).
    }
    saveLocal();
  }
  if (spectator && roundKey && registered && reporter.uid &&
      now - lastSpectatorMirrorWall >= 500) {
    // Spectator mirrors the active tab's saved state/history
    // (read-only: never saves, never reports), so its clock, PV
    // and trace stay current instead of freezing at tab-open.
    lastSpectatorMirrorWall = now;
    const saved = loadLocal(roundKey);
    if (saved && state && saved.state.heat === state.heat &&
        saved.state.t >= state.t - 1e-9) {
      state = saved.state; history = saved.history;
    }
  }
  renderPhase();
  render();
}, 50);

// --- Boot: identity (hub pattern) + config listener -------------------
// Config listener has an error callback and retries: a dead listener
// must be visible, never a silently stale standby screen.
// Clock/connection listeners attach at boot, BEFORE any sign-in
// (round 13): .info/* needs no auth, and the old order — offset
// listener only after signInStudent() resolved — meant a slow
// anonymous sign-in could burn the whole 15 s offset wait and anchor
// the heat to a skewed local clock even though the offset was
// available from the first connection. Attached once, synchronously
// on the first bootConfig() call, which runs before reporter.init()
// below starts its own sign-in.
let clockListenersAttached = false;
let offsetListenerAttached = false;
function attachOffsetListener(db) {
  if (offsetListenerAttached) return;
  offsetListenerAttached = true;
  try {
    onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
      onServerOffsetDelivery(snap.val());
    }, () => { /* offset error: clock-warning path covers it */ });
  } catch {
    offsetListenerAttached = false; // next connected-true re-attaches
  }
}
function attachClockListeners() {
  if (clockListenersAttached) return;
  clockListenersAttached = true;
  try {
    const db = getDatabase(studentApp());
    // Round 41: connected first; the offset listener attaches only
    // after a connected-true delivery, so the pre-sync (null)
    // offset delivery can never be mistaken for a known offset of
    // 0. The first offset delivery after that attach is the synced
    // value — including a legitimate ~0.
    onValue(ref(db, ".info/connected"), (snap) => {
      onConnectedDelivery(snap.val());
      if (connOnline) attachOffsetListener(db);
    }, () => { connOnline = false; updateConnStatus(); });
  } catch {
    clockListenersAttached = false; // boot retry re-attaches
  }
}
async function bootConfig() {
  attachClockListeners();
  for (;;) {
    try {
      const { db } = await signInStudent();
      const listen = () => onValue(ref(db, `rooms/${room}/config`),
        (snap) => {
          configError = false;
          config = snap.val() || {};
          applyConfig(); checkTabLock(); renderPhase(); render();
          updateConnStatus();
        },
        () => {
          configError = true;
          updateConnStatus();
          setTimeout(listen, 3000); // retry the listener
        });
      listen();
      return;
    } catch {
      configError = true;
      updateConnStatus();
      await new Promise((r) => setTimeout(r, 5000)); // retry sign-in
    }
  }
}
bootConfig();

// Sign-in recovery (round 47): reporter.init() retries sign-in for
// 60 s internally, then throws with no roster listener attached —
// previously a dead end demanding reload. While no uid exists, no
// listeners were attached, so re-init is safe: keep retrying here
// (waking early on reconnect) until sign-in lands. Removed /
// not-registered are terminal answers, not connection failures.
let initErr = null;
for (;;) {
  try { await reporter.init(); initErr = null; break; }
  catch (err) {
    if (reporter.uid || err.code === "removed" ||
        err.code === "not-registered") { initErr = err; break; }
    waiting = true; signInRetrying = true;
    $("idName").textContent = "Connection problem — retrying";
    // Round 48: banner/status/pill come from identityPending()
    // via the tick — writing them here was overwritten every
    // 50 ms with "join the workshop first".
    updateConnStatus(); renderPhase();
    // Wait for reconnect, but retry anyway after 5 s: auth and the
    // database connection can recover independently.
    const waitStart = Date.now();
    while (connOnline !== true && Date.now() - waitStart < 5000)
      await new Promise((r) => setTimeout(r, 500));
    if (connOnline === true)
      await new Promise((r) => setTimeout(r, 500));
  }
}
try {
  if (initErr) throw initErr;
  registered = true; identityResolved = true; waiting = false;
  signInRetrying = false;
  delete $("banner").dataset.terminal;
  $("idName").textContent = reporter.name;
  $("idCode").textContent = reporter.displayCode;
  applyConfig(); checkTabLock();
  syncReporter();
  updateConnStatus();
} catch (err) {
  identityResolved = true; signInRetrying = false;
  if (err.code === "removed") {
    // Roster listener already rendered the removal state.
  } else if (!reporter.uid && err.code !== "not-registered") {
    $("idName").textContent = "Connection problem";
    $("connStatus").textContent =
      `Failed: ${err.code || err.message} — tell your instructor; keep this tab open.`;
    showBanner("Connection problem",
      "Could not reach the class board. Keep this tab open and tell your instructor.", true);
    // renderPhase guard would overwrite this with NOT REGISTERED;
    // mark removed-like terminal state via waiting + direct banner.
    waiting = true;
    $("banner").dataset.terminal = "1";
  } else {
    waiting = true;
    $("idName").textContent =
      err.code === "not-registered" ? "Not registered" : "Connection problem";
    if (reporter.registered) {
      // Listener delivered identity despite the init failure.
      registered = true;
      waiting = false;
      $("idName").textContent = reporter.name;
      applyConfig(); checkTabLock();
      syncReporter();
    }
    updateConnStatus();
    renderPhase();
  }
}
applyConfig();
renderPhase();
render();
