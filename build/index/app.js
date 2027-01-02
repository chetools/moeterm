
import { ref, onValue } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { signInStudent, loadIdentity, claimName, validName, cleanName }
  from "../firebase-reporter.js";
import { DEFAULT_ROOM } from "../firebase-config.js";

const params = new URLSearchParams(location.search);
const room = params.get("room") || DEFAULT_ROOM;
document.getElementById("roomChip").textContent = `Room · ${room}`;
// MT-003 D ?test=1 hook (FORK-4 [4A]): explicit offline/practice
// enablement only. Absent or any other value: student flow unchanged.
const MT003_TEST = new URLSearchParams(location.search).get("test") === "1";
window.__mt003Test = MT003_TEST;

const $ = (id) => document.getElementById(id);
let db, uid, auth, identity = null, joining = { mode: "closed", admitSlots: 0 };

// Activity registry (track A). Loaded defensively: if activities.js is
// missing or malformed, joining/identity must keep working and the hub
// simply shows no activities rather than breaking the whole page.
let ACTIVITIES = [];
try {
  const registry = await import("../activities.js");
  if (Array.isArray(registry.ACTIVITIES)) ACTIVITIES = registry.ACTIVITIES;
} catch { ACTIVITIES = []; }

let roundConfig = {};        // flat config keys: activeActivity, armId, roundId, roundState, heat, startAt, endKind
let latestResults = {};      // activityId -> preferred counting record
let resultsByActivity = {};  // activityId -> records, newest first
let awardsSelection = {};    // activityId -> selected results key
let configSeen = false;
let boardConnected = null;   // .info/connected: true/false/null unknown
let boardDisconnectedAt = 0;
let resultsError = null;     // results listener error, shown in hub
let serverOffsetMs = null;   // .info/serverTimeOffset; null until known
// MT-003 D: render the practice hub before/without Firebase identity.
if (MT003_TEST) {
  $("joinPanel").hidden = true;
  $("identityPanel").hidden = false;
  renderHub();
}
// Results are readable only by roster members (rules), so the results
// listener must follow identity, not page load: attached at boot it
// dies with permission-denied for an unregistered student and Firebase
// cancels it permanently — claiming a name afterwards (or re-claiming
// after a delete) never revived it, and awards never appeared until a
// reload (audit round 24). showIdentity attaches on claim/load and
// detaches on removal; the generation guards callbacks from a
// listener that has since been detached or replaced.
let resultsListening = false;
let resultsUnsubscribe = null;
let resultsListenerGen = 0;

function attachResultsListener() {
  if (!db || resultsListening) return;
  resultsListening = true;
  const gen = ++resultsListenerGen;
  const unsubscribe = onValue(ref(db, `rooms/${room}/results`), (snap) => {
    if (gen !== resultsListenerGen) return;
    const all = snap.val() || {};
    const grouped = {};
    for (const [key, record] of Object.entries(all)) {
      if (!record || !record.activity) continue;
      (grouped[record.activity] ||= []).push({ ...record, _key: key });
    }
    const latest = {};
    for (const [activityId, records] of Object.entries(grouped)) {
      records.sort((a, b) =>
        (Number(b.endedAt) || 0) - (Number(a.endedAt) || 0));
      latest[activityId] = preferredResult(records);
    }
    resultsByActivity = grouped;
    latestResults = latest;
    resultsError = null;
    renderHub();
  }, (err) => {
    if (gen !== resultsListenerGen) return;
    // The listener is cancelled after an error; mark it detached so
    // the next identity event (claim / re-claim) re-attaches instead
    // of leaving a dead listener in place. Visible, not silent:
    // joining/hub stay usable, but a student whose awards never
    // appear must be able to see (and report) why.
    resultsListening = false;
    resultsUnsubscribe = null;
    resultsError = err || new Error("results unavailable");
    renderHub();
  });
  if (gen === resultsListenerGen && resultsListening) {
    resultsUnsubscribe = unsubscribe;
  } else if (unsubscribe) {
    // Error delivered synchronously: do not keep the dead handle.
    unsubscribe();
  }
}

function detachResultsListener() {
  resultsListenerGen++;
  resultsListening = false;
  if (resultsUnsubscribe) {
    try { resultsUnsubscribe(); } catch { /* already cancelled */ }
    resultsUnsubscribe = null;
  }
  latestResults = {};
  resultsByActivity = {};
  resultsError = null;
}

// Seconds since the running heat started, on the server clock (local
// clock until the offset arrives). Null when no start is known.
function heatElapsedS() {
  const startAt = Number(roundConfig.startAt);
  if (!Number.isFinite(startAt) || startAt <= 0) return null;
  return (Date.now() + (serverOffsetMs || 0) - startAt) / 1000;
}

// First room-config snapshot arrived (or a definite load error was
// shown): retire the classic-script join watchdog and clear any
// timeout error it already displayed, so a slow-but-successful load
// recovers to the normal joining state instead of staying alarmed.
function clearJoinLoadWatchdog() {
  window.__moetermJoinReady = true;
  clearTimeout(window.__moetermJoinTimer);
  const reloadBtn = $("joinReloadBtn");
  if (reloadBtn) reloadBtn.hidden = true;
  if ($("message").dataset.keep === "load-timeout") {
    delete $("message").dataset.keep;
    $("message").textContent = "";
    $("message").className = "";
  }
}

function unitLabel(activity) {
  const unit = activity && activity.unit;
  if (unit === undefined || unit === null || unit === "") return "";
  const text = String(unit);
  return /^\d+$/.test(text) ? `Unit ${text}` : text;
}

// Hub rebuilds (config/results listeners) must not drop keyboard focus
// to <body> while a student is tabbing. Controls carry data-focus-key;
// capture before a rebuild, restore to the same key after.
function captureFocus(container) {
  const el = document.activeElement;
  if (!el || !container.contains(el) || !el.dataset.focusKey) return null;
  return el.dataset.focusKey;
}
function restoreFocus(container, key) {
  if (!key) return false;
  const el = container.querySelector(
    `[data-focus-key="${CSS.escape(key)}"]`);
  if (el) { el.focus({ preventScroll: true }); return true; }
  return false;
}
// Focus key of the control that opened the awards panel, so closing
// returns focus there instead of dropping it to <body> when the
// focused Close button is hidden (audit round 9/10).
let awardsReturnFocusKey = null;

// A partial re-run records no awards/standings and must not hide the
// latest complete result that still counts (audit round 21). Records
// arrive newest-first, so the counting result is the first non-partial
// record; a partial is shown as the result only when no complete
// record exists. Any partial newer than the counting record is noted
// wherever that result is displayed, and remains selectable in the
// awards panel's heat switcher.
function preferredResult(records) {
  if (!Array.isArray(records) || !records.length) return null;
  // Practice re-runs never count (Unit 210 spec S7), like partials.
  return records.find((record) => !record.partial && !record.practice) ||
    records.find((record) => !record.practice) || records[0];
}

function laterPartialNote(activityId, record) {
  if (!record || record.partial) return "";
  const records = resultsByActivity[activityId] || [];
  const recordIndex = records.indexOf(record);
  if (recordIndex <= 0) return "";
  const partial = records.slice(0, recordIndex)
    .find((candidate) => candidate.partial || candidate.practice);
  if (!partial) return "";
  const heat = partial.heat != null ? ` ${heatLabelText(partial.heat)}` : "";
  return partial.practice
    ? `Later practice re-run${heat} was not counted — ` +
      "this complete result still counts."
    : `Later partial${heat} ended early, no awards — ` +
      "this complete result still counts.";
}

function activityState(activity) {
  if (MT003_TEST && activity.page) return "ready"; // MT-003 D practice bypass
  // Future units (registry available:false / no page) are not locked
  // pending arming like Unit 100; they are not in today's session.
  if (activity.available === false || !activity.page) return "later";
  const active = roundConfig.activeActivity === activity.id;
  const state = roundConfig.roundState;
  if (active && (state === "armed" || state === "countdown")) return "ready";
  if (active && state === "running") return "running";
  // PI experiment phases (contract §14): live activity, openable.
  if (active && ["experiment","submit","reveal","Retry Round"].includes(state))
    return "running";
  if (active && state === "ended" &&
      (roundConfig.endKind === "voided" ||
       roundConfig.endKind === "aborted")) {
    // Console discarded this round: no snapshot record is coming, so
    // never sit in "results pending" waiting for one (audit round 7).
    // Checked before the roundId/pending branch because a voided
    // pending snapshot may leave roundId set in config.
    return roundConfig.endKind;
  }
  if (active && state === "ended" && roundConfig.roundId) {
    // Heat ended but this round's snapshot is not visible yet: that is
    // "results pending", never Locked and never last heat's Complete.
    // (Ended with roundId null and no endKind: no record is coming, so
    // fall through to the previous result / Locked below.)
    const records = resultsByActivity[activity.id] ||
      (latestResults[activity.id] ? [latestResults[activity.id]] : []);
    const current = records.find((rec) =>
      rec._key === roundConfig.roundId ||
      rec.roundId === roundConfig.roundId);
    if (!current) return "pending";
    // The just-ended round may be a partial re-run while an earlier
    // complete result still counts; display that counting result (with
    // the partial noted), matching standings.
    const preferred = latestResults[activity.id] || preferredResult(records);
    return preferred && preferred.partial ? "partial" : "complete";
  }
  if (latestResults[activity.id]) {
    return latestResults[activity.id].partial ? "partial" : "complete";
  }
  return "locked";
}

// Unit 300 heat 2.5 is the unscored step test, never "Round 2.5".
function heatLabelText(heat) {
  if (heat == null || heat === "") return "";
  return +heat === 2.5 ? "Step test" : `Round ${heat}`;
}
function sortedStudents(record) {
  const students = (record && record.students) || {};
  const rows = Object.entries(students)
    .map(([studentUid, s]) => ({ uid: studentUid, ...(s || {}) }));
  if (record && record.activity === "distillation") {
    // Tuple order (Unit 300 spec S4): step test by matrix error;
    // scored heats finishers by total desc, raw IAE sum asc, then
    // failures by survival desc, soft IAE sum asc.
    const soft = (r) => (+r.softIaeTop || 0) + (+r.softIaeBot || 0);
    const pri = (r) => r.status === "FINISHED" ? 0
      : r.status === "FAILED" ? 1 : 2;
    return rows.sort((a, b) => +record.heat === 2.5
      ? ((Number.isFinite(+a.matrixError) && a.matrixError != null
            ? +a.matrixError : Infinity) -
         (Number.isFinite(+b.matrixError) && b.matrixError != null
            ? +b.matrixError : Infinity))
      : (pri(a) - pri(b)) ||
        (pri(a) === 0
          ? ((+b.total || +b.score || 0) - (+a.total || +a.score || 0)) ||
            ((+a.rawIaeSum || +a.iae || 0) - (+b.rawIaeSum || +b.iae || 0))
          : ((+b.survivedS || +b.survived || 0) -
             (+a.survivedS || +a.survived || 0)) || (soft(a) - soft(b))));
  }
  // Same ordering as projector awards (roster.html): rank desc,
  // tie-break raw IAE asc (spec A1) — not score.
  return rows.sort((a, b) => ((+b.rank || 0) - (+a.rank || 0)) ||
                    ((+a.iae || 0) - (+b.iae || 0)));
}

function ownResultText(record) {
  if (!record || !uid || !record.students || !record.students[uid]) {
    return "No result recorded for you in this round.";
  }
  const mine = record.students[uid];
  const place = sortedStudents(record).findIndex((s) => s.uid === uid) + 1;
  // Late entry (>10 s, spec A1): mark the place itself ineligible, not
  // just a trailing note — an unmarked "#1 · score 920" above the named
  // Heat Winner reads as a scoring error and preserves a glory incentive
  // for entering late (audit round 17).
  // Console-witnessed presence (presentEarly, round 26) preserves
  // eligibility despite a late joinedElapsed — mirror roster.html
  // computeAwards/standings: joinedElapsed <= 10 || presentEarly >= 1.
  const presentEarly = Number(mine.presentEarly) >= 1;
  const lateIneligible = Number.isFinite(Number(mine.joinedElapsed)) &&
    Number(mine.joinedElapsed) > 10 && !presentEarly;
  const bits = [];
  if (place > 0) {
    bits.push(lateIneligible
      ? `#${place} (ineligible — entered late, no awards or standings points this round)`
      : `#${place}`);
  }
  // Snapshot field is `survived` (spec §6); `overflowAt` is legacy.
  // Unit 300 reports survivedS (snapshot also aliases `survived`).
  const survived = mine.survivedS != null ? Number(mine.survivedS)
    : mine.survived != null ? Number(mine.survived)
    : mine.overflowAt != null ? Number(mine.overflowAt) : null;
  if (record.activity === "distillation" && +record.heat === 2.5) {
    bits.push("step test — unscored");
    if (mine.matrixError != null)
      bits.push(`matrix error ${(100 * Number(mine.matrixError)).toFixed(1)}%`);
    if (mine.matrixSource)
      bits.push(`matrix: ${String(mine.matrixSource).toLowerCase()}`);
  } else if (mine.status === "FAILED") {
    bits.push(`${mine.tripCause || mine.cause || "failed"} at ${Math.round(survived || 0)} s`);
    // Unit 210/300 trip/failure has no total; never show the frozen
    // numeric total here — it contradicts the activity screen.
    // Subscores at trip are diagnostic only, as on that screen.
    bits.push("No total — failed round");
    if (mine.scoreL != null && mine.scoreT != null)
      bits.push(`level ${Math.round(Number(mine.scoreL))}/500 · ` +
        `temp ${Math.round(Number(mine.scoreT))}/500 at trip (diagnostic only)`);
    if (mine.subTop != null && mine.subBot != null)
      bits.push(`top ${Math.round(Number(mine.subTop))}/500 · ` +
        `bottom ${Math.round(Number(mine.subBot))}/500 at trip (diagnostic only)`);
  } else if (mine.status === "OVERFLOW" || (mine.status == null && survived != null)) {
    bits.push(survived != null && Number.isFinite(survived)
      ? `overflow at ${Math.round(survived)} s` : "overflow");
    // The score stops accumulating at overflow, unlike a finisher's
    // full-heat score — label it so the two are not compared directly
    // (overflowed ranking is by survival time, spec §5).
    if (mine.score != null) {
      bits.push(`score ${Math.round(Number(mine.score))} (frozen at overflow)`);
    }
  } else if (mine.status === "INCOMPLETE") {
    // Stale RUNNING at snapshot (spec A4): not a finisher, earns no
    // awards/standings. Label it where the student reads their own
    // result — an unlabelled "#N · score X" reads as a finish.
    bits.push("incomplete — no final report received, so no awards " +
      "or standings points this round");
    if (mine.score != null) {
      bits.push(`last reported score ${Math.round(Number(mine.score))}`);
    }
  } else if (mine.total != null || mine.score != null) {
    bits.push(`score ${Math.round(Number(mine.total ?? mine.score))}`);
    if (mine.subTop != null && mine.subBot != null)
      bits.push(`top ${Math.round(Number(mine.subTop))}/500 · ` +
        `bottom ${Math.round(Number(mine.subBot))}/500`);
  }
  if (presentEarly && Number(mine.joinedElapsed) > 10) {
    bits.push("entered late but seen present early — still eligible " +
      "for awards and standings points");
  }
  // Fallback if no place was computed: still say so where the student
  // reads their own result, including standings.
  if (lateIneligible && place <= 0) {
    bits.push("entered late — no awards or standings points this round");
  }
  return `Your result: ${bits.join(" · ")}`;
}

// No fallback crown (spec A2): if no eligible winner was recorded,
// say so — never promote the top-ranked row (who may be an ineligible
// late entrant or an overflow) into a winner.
function winnerName(record) {
  const winner = record && record.awards && record.awards.winner;
  return winner && winner.name ? winner.name : null;
}

function heatsRemainingText(activity) {
  if (activity.id === "pi-tuning")
    return latestResults[activity.id]
      ? "Competition complete" : "Experiment competition";
  // Scored rounds only: Unit 300 heat 2.5 (step test, scored:false)
  // is a stage between Rounds 2 and 3, not a fourth scored round.
  const scoredHeats = (Array.isArray(activity.heats) ? activity.heats : [])
    .filter((h) => h && h.scored !== false);
  const total = scoredHeats.length;
  if (!total) return "";
  const scoredNos = new Set(scoredHeats.map((h) => +(h.heat ?? h.n)));
  const done = new Set((resultsByActivity[activity.id] || [])
    .filter((r) => !r.partial && !r.practice && scoredNos.has(+r.heat))
    .map((r) => r.heat).filter((h) => h != null));
  const remaining = Math.max(0, total - done.size);
  if (remaining === 0) return "All rounds complete";
  return remaining === 1 ? "1 round remaining" : `${remaining} rounds remaining`;
}

// Winner value must be the score, never the board rank encoding
// (1000 + score). Prefer the winner's own students record; only fall
// back to the award value, and never label a >1000 value "Score".
// An overflowed winner (everyone overflowed; winner by survival time,
// spec §5) stopped accumulating score at the overflow instant, unlike
// a finisher's full-heat score — label it frozen, as ownResultText and
// the roster winner card already do (audit round 19 minor). A FAILED
// winner (Unit 210 trip; everyone failed) has no total at all —
// unit210.html says so, so never show its frozen numeric total.
function winnerValueText(award, record) {
  const students = (record && record.students) || {};
  const row = (award && award.uid && students[award.uid]) ||
    Object.values(students).find((s) => s && award && s.name === award.name);
  if (row && row.status === "FAILED") return "No total — failed round";
  // Snapshot field is `survived` (spec §6); `overflowAt` is legacy.
  const overflowed = !!row &&
    (/overflow/i.test(String(row.status || "")) ||
     (row.status == null && (row.survived != null || row.overflowAt != null)));
  const frozen = overflowed ? " (frozen at overflow)" : "";
  if (record && record.activity === "pi-tuning" && row &&
      Number.isFinite(Number(row.bestScore))) {
    return `Combined ${Math.round(Number(row.bestScore))} / 2000`;
  }
  if (row && (row.total ?? row.score) != null &&
      Number.isFinite(Number(row.total ?? row.score))) {
    return `Score ${Math.round(Number(row.total ?? row.score))}${frozen}`;
  }
  const v = award ? Number(award.value) : NaN;
  if (!Number.isFinite(v)) return "";
  return v <= 1000 ? `Score ${Math.round(v)}${frozen}` : `${Math.round(v)}`;
}

const AWARD_DEFS = [
  ["winner", "Round winner", (v, record, award) => winnerValueText(award, record)],
  ["bothLoops", "Both Loops", (v) => v != null ? `Weaker loop ${Math.round(Number(v))} / 500` : ""],
  ["bothEnds", "Both Ends", (v) => v != null ? `Weaker end ${Math.round(Number(v))} / 500` : ""],
  ["closestMatrix", "Closest Matrix", (v) => v != null ? `Matrix error ${(100 * Number(v)).toFixed(1)}%` : ""],
  ["bestDecoupler", "Best Decoupler", (v) => v != null ? `Score ${Math.round(Number(v))} / 1000` : ""],
  ["smoothestValves", "Smoothest Valves", (v) => v != null ? `Valve travel ${Math.round(Number(v))}%` : ""],
  ["fastestSettle", "Fastest settle", (v) => v != null ? `Settled in ${Number(v).toFixed(1)} s` : ""],
  ["leastOvershoot", "Least overshoot", (v) => v != null ? `Overshoot ${Number(v).toFixed(1)}%` : ""],
  ["smoothestValve", "Smoothest valve", (v) => v != null ? `Valve travel ${Math.round(Number(v))}%` : ""],
  ["bestRecovery", "Best recovery", (v, record) => v == null ? ""
    : record && (record.activity === "blending" ||
        record.activity === "distillation")
      ? `Amber excursion ${Number(v).toFixed(2)}`
      : `Peak survived ${Number(v).toFixed(1)}%`],
];

function openAwards(activity, trigger) {
  // Opening from a row/pinned button: remember it for Close, and move
  // focus into the panel. Re-opening from inside the panel (heat
  // switch) keeps the existing return target and in-panel focus.
  const panelEl = $("awardsPanel");
  const fromInside = trigger && panelEl.contains(trigger);
  if (!fromInside) {
    awardsReturnFocusKey =
      (trigger && trigger.dataset && trigger.dataset.focusKey) ||
      (document.activeElement && document.activeElement.dataset &&
       document.activeElement.dataset.focusKey) || null;
  }
  const records = resultsByActivity[activity.id] ||
    (latestResults[activity.id] ? [latestResults[activity.id]] : []);
  // Opening the panel defaults to the counting (latest non-partial)
  // result even if a partial was viewed last time; an explicit heat
  // switch inside the panel is honoured. The partial stays selectable
  // in the heat switcher below.
  const selected = fromInside
    ? records.find((r) => r._key === awardsSelection[activity.id])
    : null;
  const record = selected || preferredResult(records);
  const panel = $("awardsPanel");
  const focusKey = captureFocus(panel);
  panel.replaceChildren();
  if (!record) { panel.hidden = true; return; }
  awardsSelection[activity.id] = record._key;
  const heading = document.createElement("h3");
  heading.tabIndex = -1;
  heading.textContent = `${unitLabel(activity)} — ${activity.title || activity.id} · Awards`;
  const sub = document.createElement("p");
  sub.className = "awards-sub";
  const partialNote = laterPartialNote(activity.id, record);
  sub.textContent = (record.activity === "pi-tuning"
      ? "Experiment competition"
      : record.heat != null ? heatLabelText(record.heat) : "Latest round") +
    (record.partial ? " · Partial — ended early, no awards" : "") +
    (record.practice ? " · Practice re-run — not counted" : "") +
    (partialNote ? ` · ${partialNote}` : "");
  let heatBar = null;
  if (records.length > 1) {
    heatBar = document.createElement("div");
    heatBar.className = "awards-heats";
    heatBar.setAttribute("role", "group");
    heatBar.setAttribute("aria-label", "Choose round");
    for (const rec of records) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "awards-heat-btn";
      // A re-run heat repeats its number: disambiguate by end time.
      const dup = records.filter((r) => r.heat === rec.heat).length > 1;
      btn.textContent = (rec.activity === "pi-tuning" ? "Competition"
        : rec.heat != null ? heatLabelText(rec.heat) : "Round") +
        (rec.partial ? " · Partial" : rec.practice ? " · Practice" : "") +
        (dup && rec.endedAt
          ? ` · ${new Date(Number(rec.endedAt)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
          : "");
      btn.setAttribute("aria-pressed", String(rec === record));
      btn.dataset.focusKey = `awards-heat:${activity.id}:${rec._key}`;
      btn.addEventListener("click", () => {
        awardsSelection[activity.id] = rec._key;
        openAwards(activity, btn);
      });
      heatBar.append(btn);
    }
  }
  const grid = document.createElement("div");
  grid.className = "award-grid";
  if (record.partial || record.practice) {
    const note = document.createElement("p");
    note.className = "awards-sub";
    note.textContent = record.practice
      ? "Practice re-run — results shown for learning; no awards " +
        "and no standings points were recorded for it."
      : "Partial record — this round was ended early. " +
        "No awards and no standings points were recorded for it.";
    grid.append(note);
  }
  const isPi = record.activity === "pi-tuning";
  const is210 = record.activity === "blending";
  const is300 = record.activity === "distillation";
  // Unit 300 awards per spec S6: step test = Closest Matrix only;
  // Smoothest Valves Round 1 only; Best Decoupler Round 3 only;
  // Closest Matrix also shown on Round 3 if that record carries it.
  const keys300 = +record.heat === 2.5 ? ["closestMatrix"]
    : ["winner", "bothEnds", "fastestSettle", "bestRecovery",
       ...(+record.heat === 1 ? ["smoothestValves"] : []),
       ...(+record.heat === 3 ? ["bestDecoupler",
         ...(record.awards?.closestMatrix ? ["closestMatrix"] : [])] : [])];
  for (const [key, label0, format] of (record.partial || record.practice) ? [] :
      AWARD_DEFS.filter(([k]) => isPi ? k === "winner"
        : is300 ? keys300.includes(k)
        : is210 ? !["smoothestValve", "bothEnds", "closestMatrix",
            "bestDecoupler"].includes(k)
        : !["bothLoops", "smoothestValves", "bothEnds",
            "closestMatrix", "bestDecoupler"].includes(k))) {
    const label = isPi ? "Competition winner" : label0;
    const award = record.awards && record.awards[key];
    if (!award || !award.name) {
      // No award card is silently absent and none is backfilled from
      // the ranking: every award shows, with a no-qualifier card when
      // nobody qualified — same presentation as the projector awards
      // (roster.html awardCard: "—" / "No qualifier this heat"), with
      // the winner keeping its explicit no-eligible-winner wording.
      const card = document.createElement("div");
      card.className = "award-card";
      const labelEl = document.createElement("div");
      labelEl.className = "award-label"; labelEl.textContent = label;
      const nameEl = document.createElement("div");
      nameEl.className = "award-name";
      nameEl.textContent = key === "winner" ? "No eligible winner" : "—";
      const valueEl = document.createElement("div");
      valueEl.className = "award-value";
      valueEl.textContent = key === "winner"
        ? "No eligible player finished or overflowed this round, " +
          "so there is no winner."
        : "No qualifier this round";
      card.append(labelEl, nameEl, valueEl);
      grid.append(card);
      continue;
    }
    const card = document.createElement("div");
    card.className = "award-card";
    const labelEl = document.createElement("div");
    labelEl.className = "award-label"; labelEl.textContent = label;
    const nameEl = document.createElement("div");
    nameEl.className = "award-name"; nameEl.textContent = award.name;
    const valueEl = document.createElement("div");
    valueEl.className = "award-value";
    valueEl.textContent = format(award.value, record, award);
    card.append(labelEl, nameEl, valueEl);
    grid.append(card);
  }
  if (!grid.children.length) {
    const none = document.createElement("p");
    none.className = "awards-sub";
    none.textContent = "No awards recorded for this round.";
    grid.append(none);
  }
  const eligibility = document.createElement("p");
  eligibility.className = "eligibility-note";
  eligibility.textContent = record.activity === "distillation"
    ? "Award eligibility: entering more than 10 s after the start " +
      "makes a student ineligible for awards and standings, unless " +
      "the instructor console saw them present early. Winner is by " +
      "total score (top + bottom, 500 each); finishers rank above " +
      "trips, trips by survival time. Both Ends is the weaker of " +
      "the two subscores. Smoothest Valves (Round 1) needs a " +
      "finisher settled at 75/105 °C with total at least 700 and " +
      "weaker end at least 320. Fastest Settle and Best Recovery " +
      "are measured in the purity phase before the reverse step; " +
      "Best Recovery also entered an amber zone and returned. " +
      "Closest Matrix is the step-test award (measured matrix " +
      "only, fallback ineligible); Best Decoupler (Round 3) needs " +
      "your own measured matrix. The step test itself is unscored " +
      "and earns no standings points. Exact ties break on lower " +
      "raw error area."
    : record.activity === "blending"
    ? "Award eligibility: entering more than 10 s after the start " +
      "makes a student ineligible for awards and standings, unless " +
      "the instructor console saw them present early. Winner is by " +
      "total score (level + temperature − travel); finishers rank " +
      "above failures, failures by survival time. Both Loops is the " +
      "weaker of the two subscores. Smoothest Valves, Fastest Settle, " +
      "Least Overshoot and Best Recovery need a finisher settled in " +
      "both bands at the rebound target (Best Recovery also entered " +
      "an amber zone and returned). Exact ties break on lower raw " +
      "error area."
    : "Award eligibility: entering more than 10 s " +
    "after the start makes a student ineligible for awards and standings, " +
    "unless the instructor console saw them present early (standby, " +
    "countdown, or the first 10 s). " +
    "Fastest Settle and Least Overshoot require a finisher " +
    "who settled at the target with a score of at least 300. " +
    "Smoothest Valve requires a settled finisher with a quality " +
    "floor — score at least 500, settled at least 5 s " +
    "before the round ends, and final valve at a setting that " +
    "holds the recorded level steady. " +
    "Best Recovery requires a finisher whose " +
    "level crossed upward through 5 points above the peak target " +
    "(peak target + 5) from the peak step — already being " +
    "above that line when the step lands does not count — and returned " +
    "to the band, finishing within \u00b12% of the closing target, " +
    "with a quality floor of " +
    "score at least 300. A recovery excursion " +
    "forfeits Fastest Settle and Least Overshoot for that round. " +
    "Exact ties on any award's measure break on lower " +
    "raw error area (total level-to-target gap over the round, " +
    "including inside the free \u00b12% band).";
  const own = document.createElement("p");
  own.className = "own-result";
  own.textContent = ownResultText(record);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "awards-close";
  close.textContent = "Close awards";
  close.dataset.focusKey = `awards-close:${activity.id}`;
  close.addEventListener("click", () => {
    panel.hidden = true;
    // Return focus to the row/pinned button that opened the panel;
    // fall back to the pinned awards button, then the activity row.
    if (!restoreFocus(document, awardsReturnFocusKey) &&
        !restoreFocus(document, `pinned-awards:${activity.id}`)) {
      restoreFocus(document, `row:${activity.id}`);
    }
    awardsReturnFocusKey = null;
  });
  panel.append(heading, sub, ...(heatBar ? [heatBar] : []), grid, eligibility, own, close);
  panel.hidden = false;
  // Heat-switch rebuild: restore the in-panel control. Fresh open:
  // land on the heading so keyboard/SR users start at the awards.
  if (!restoreFocus(panel, focusKey)) heading.focus({ preventScroll: true });
  panel.scrollIntoView({ block: "nearest" });
}

function activityUrl(activity) {
  return `${activity.page}?room=${encodeURIComponent(room)}` +
    (MT003_TEST ? "&test=1" : ""); // MT-003 D: propagate hook
}

// One auto-navigation per arm (armId changes every Arm, so Heat 2+
// navigates even if roundId is reused); fall back to roundId, then
// activity id, for older console writes.
function navGuardKey(activity) {
  const token = roundConfig.armId || roundConfig.roundId || activity.id;
  return `moeterm-hub-nav:${room}:${token}`;
}
function navAlreadyDone(activity) {
  try { return !!sessionStorage.getItem(navGuardKey(activity)); }
  catch { return false; }
}

// Pinned armed/running activity at the top of the hub, above the
// how-to (audit round 5): a student who presses Back, reloads, or is
// admitted mid-heat must see one prominent way back in, not have to
// scroll past instructions to find the row's Open button.
function renderPinned() {
  const box = $("pinnedActivity");
  if (!box) return;
  const focusKey = captureFocus(box);
  // Live states first; otherwise a just-ended heat (complete /
  // partial / pending / aborted / voided) stays pinned above the
  // how-to on return to the hub, so the result is the first thing
  // seen — not buried under instructions (audit round 8).
  const activity = ACTIVITIES.find((a) => a && a.id && a.page &&
    ["ready", "running"].includes(activityState(a))) ||
    ACTIVITIES.find((a) => a && a.id && a.page &&
    ["complete", "partial", "pending", "aborted", "voided"]
      .includes(activityState(a)));
  box.replaceChildren();
  if (!activity) {
    box.className = "pinned-activity";
    box.hidden = true;
    return;
  }
  const state = activityState(activity);
  // State class lets CSS compact only the round-complete card
  // (pinned-complete); live cards keep the prominent layout.
  box.className = `pinned-activity pinned-${state}`;
  const record = latestResults[activity.id];
  const heatNo = (state === "complete" || state === "partial") &&
      record && record.heat != null ? record.heat : roundConfig.heat;
  const isPi = activity.id === "pi-tuning";
  const heatLabel = isPi ? "" : heatNo != null ? `${heatLabelText(heatNo)} · ` : "";
  const kicker = document.createElement("div");
  kicker.className = "pinned-kicker";
  kicker.textContent = state === "running" ? "Activity in progress"
    : state === "ready"
      ? (roundConfig.roundState === "countdown" ? "Activity starting"
        : "Activity armed")
    : state === "complete" ? "Round complete"
    : state === "partial" ? "Round ended early"
    : state === "pending" ? "Round ended"
    : state === "aborted" ? "Round aborted"
    : "Round voided";
  const title = document.createElement("div");
  title.className = "pinned-title";
  title.textContent = `${unitLabel(activity)} — ${activity.title || activity.id}`;
  const status = document.createElement("div");
  status.className = "pinned-status";
  // Late-entry warning with live elapsed (audit round 14): a student
  // landing on the hub mid-heat must see, before entering, that first
  // entry now is charged for the time already gone — and past 10 s
  // costs awards/standings eligibility. Conditional wording: a
  // returning student resumes their saved run with no new charge.
  const elapsed = state === "running" && !isPi ? heatElapsedS() : null;
  const lateWarning = state !== "running" || isPi ? ""
    : elapsed != null && elapsed > 10
      ? ` It has been running ${Math.floor(elapsed)} s: if this is ` +
        "your first entry, a retroactive error charge applies for " +
        "the time before you joined, and entering after 10 s makes " +
        "you ineligible for this round's awards and standings points " +
        "(unless the console already saw you present early)."
      : elapsed != null && elapsed > 0.5
        ? ` It has been running ${Math.floor(elapsed)} s: if this is ` +
          "your first entry, a retroactive error charge applies for " +
          "the time before you joined — enter within 10 s of the " +
          "start to stay eligible for awards and standings."
        : " If this is your first entry after the start, a " +
          "retroactive error charge applies for the time before you " +
          "joined.";
  status.textContent = state === "running"
    ? isPi
      ? `The experiment competition is ${roundConfig.roundState}. Open Unit 200 — your tuning and submission are saved on this laptop.`
      : `${heatLabel}The round is running. Return now — your tank and score are waiting.${lateWarning}`
    : state === "ready"
      ? (roundConfig.roundState === "countdown"
        ? `${heatLabel}The countdown is running. Open the activity now.`
        : `${heatLabel}Standby is open. Open the activity and wait for the countdown.`)
    : state === "complete" && record
      // Slim summary only (F15): winner + own result are in the
      // activity card directly below — do not duplicate them here.
      ? `${heatLabel}Your result is in the activity card below.`
    : state === "partial" && record
      ? `${heatLabel}Partial — ended early, no awards · ${ownResultText(record)}`
    : state === "pending"
      ? `${heatLabel}Results pending. Stay on this tab; awards will appear here.`
    : state === "aborted"
      ? `${heatLabel}Aborted by your instructor — nothing recorded, ` +
        "no awards or standings points. Wait here for the next round."
      : `${heatLabel}Voided by your instructor — results discarded, ` +
        "no awards or standings points. Wait here for the next round.";
  box.append(kicker, title, status);
  if (state === "ready" || state === "running") {
    const open = document.createElement("button");
    open.type = "button";
    open.className = "pinned-open";
    open.textContent = state === "running" ? "Return to activity" : "Open activity";
    open.dataset.focusKey = `pinned-open:${activity.id}`;
    open.addEventListener("click", () => { location.href = activityUrl(activity); });
    box.append(open);
  } else if (state === "complete" || state === "partial") {
    const open = document.createElement("button");
    open.type = "button";
    open.className = "pinned-open";
    open.textContent = state === "complete" ? "View awards" : "View result";
    open.dataset.focusKey = `pinned-awards:${activity.id}`;
    open.addEventListener("click", () => openAwards(activity, open));
    box.append(open);
  }
  box.hidden = false;
  restoreFocus(box, focusKey);
}

function renderHub() {
  const list = $("activityList");
  if (!list) return;
  renderPinned();
  const focusKey = captureFocus(list);
  list.replaceChildren();
  // Staleness comes from .info/connected, not config-snapshot age:
  // config legitimately stays unchanged for minutes while waiting.
  const downS = boardConnected === false && boardDisconnectedAt
    ? Math.floor((Date.now() - boardDisconnectedAt) / 1000) : 0;
  $("hubConnection").textContent = !configSeen && boardConnected !== false
    ? "Connecting to class board…"
    : boardConnected === false
      ? `Status · Connection lost${downS >= 5 ? ` ${downS} s ago` : ""} — ` +
        "this screen may be stale. Keep the tab open; it reconnects " +
        "automatically. Tell your instructor if it does not clear."
      : "Status · Connected to class board";
  const resultsErrEl = $("hubResultsError");
  if (resultsErrEl) {
    resultsErrEl.hidden = !resultsError;
    resultsErrEl.textContent = resultsError
      ? "Results could not be loaded — awards may not show here yet. " +
        "Your round result is still recorded; tell your instructor if this persists."
      : "";
  }
  if (!ACTIVITIES.length) {
    const row = document.createElement("div");
    row.className = "activity-row locked";
    const cell = document.createElement("div");
    cell.className = "subtitle";
    cell.textContent = "Activities will appear here when your instructor is ready.";
    row.append(cell);
    list.append(row);
    restoreFocus(list, focusKey);
    return;
  }
  // Armed/running activity pinned to the top of the list as well as
  // the banner above the how-to; registry order otherwise (stable).
  const pinnedState = (a) => ["ready", "running", "complete",
    "partial", "pending", "aborted", "voided"].includes(activityState(a));
  const ordered = ACTIVITIES.filter((a) => a && a.id).sort((a, b) =>
    (pinnedState(b) ? 1 : 0) - (pinnedState(a) ? 1 : 0));
  for (const activity of ordered) {
    if (!activity || !activity.id) continue;
    const state = activityState(activity);
    const record = latestResults[activity.id];
    const row = document.createElement("div");
    row.className = `activity-row ${state}`;
    // Completed/partial rows are NOT role=button: that plus an
    // aria-label suppressed the row contents (winner, own result,
    // pill) for screen readers. Keyboard/SR access is a real
    // Details button in the side cell; mouse click anywhere on
    // the row still opens the awards panel (audit round 11).
    if (state === "locked" || state === "later" ||
        state === "voided" || state === "aborted") {
      row.setAttribute("aria-disabled", "true");
    }

    const unit = document.createElement("div");
    unit.className = "unit";
    unit.textContent = unitLabel(activity);
    const main = document.createElement("div");
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = activity.title || activity.id;
    main.append(title);
    if (activity.subtitle) {
      const subtitle = document.createElement("div");
      subtitle.className = "subtitle";
      subtitle.textContent = activity.subtitle;
      main.append(subtitle);
    }
    if (state === "later") {
      const line = document.createElement("div");
      line.className = "result-line";
      line.textContent = "Coming later in the workshop — not today.";
      main.append(line);
    }
    if (state === "voided" || state === "aborted") {
      const line = document.createElement("div");
      line.className = "result-line";
      const heatLabel = roundConfig.heat > 0 ? `${heatLabelText(roundConfig.heat)} · ` : "";
      line.textContent = state === "voided"
        ? `${heatLabel}Round voided by your instructor — results were ` +
          "discarded, so no awards or standings points. Wait here for " +
          "the next round."
        : `${heatLabel}Round aborted by your instructor — nothing was ` +
          "recorded, so no awards or standings points. Wait here for " +
          "the next round.";
      main.append(line);
    } else if (state === "pending") {
      const line = document.createElement("div");
      line.className = "result-line";
      const heatLabel = roundConfig.heat > 0 ? `${heatLabelText(roundConfig.heat)} · ` : "";
      line.textContent = `${heatLabel}Round ended — results pending. ` +
        "Stay on this tab; awards will appear here when they are ready.";
      main.append(line);
    } else if (state === "partial" && record) {
      const line = document.createElement("div");
      line.className = "result-line";
      const heatLabel = record.heat > 0 ? `${heatLabelText(record.heat)} · ` : "";
      const remaining = heatsRemainingText(activity);
      line.textContent =
        `${heatLabel}Partial — ended early, no awards · ` +
        `${ownResultText(record)}${remaining ? ` · ${remaining}` : ""} · Tap for details`;
      main.append(line);
    } else if (state === "complete" && record) {
      const line = document.createElement("div");
      line.className = "result-line";
      const winner = winnerName(record);
      const heatLabel = record.heat > 0 ? `${heatLabelText(record.heat)} · ` : "";
      const remaining = heatsRemainingText(activity);
      const partialNote = laterPartialNote(activity.id, record);
      line.textContent =
        `${heatLabel}${winner ? `Winner ${winner}` : "No eligible winner"} · ` +
        `${ownResultText(record)}${partialNote ? ` · ${partialNote}` : ""}` +
        `${remaining ? ` · ${remaining}` : ""} · Tap for awards`;
      main.append(line);
    } else if (state === "ready" || state === "running") {
      const line = document.createElement("div");
      line.className = "result-line";
      const heatLabel = roundConfig.heat > 0 ? `${heatLabelText(roundConfig.heat)} · ` : "";
      if (!activity.page) {
        line.textContent = `${heatLabel}Armed by your instructor`;
      } else if (state === "running") {
        line.textContent = navAlreadyDone(activity)
          ? `${heatLabel}In progress — tap Open activity to return`
          : `${heatLabel}In progress — opening…`;
      } else if (roundConfig.roundState === "countdown") {
        line.textContent = navAlreadyDone(activity)
          ? `${heatLabel}Starting — tap Open to return`
          : `${heatLabel}Starting — opening…`;
      } else {
        line.textContent = navAlreadyDone(activity)
          ? `${heatLabel}Standby open — tap Open to return`
          : `${heatLabel}Opening standby…`;
      }
      main.append(line);
    }

    if (!main.querySelector(".result-line")) {
      const reserve = document.createElement("div");
      reserve.className = "result-line";
      reserve.setAttribute("aria-hidden", "true");
      main.append(reserve);
    }
    const side = document.createElement("div");
    side.className = "activity-side";
    if ((state === "running" || state === "ready") && activity.page) {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "activity-open";
      open.textContent = state === "running" ? "Open activity" : "Open";
      open.dataset.focusKey = `open:${activity.id}`;
      open.addEventListener("click", () => { location.href = activityUrl(activity); });
      side.append(open);
    } else {
      const pill = document.createElement("span");
      pill.className = `activity-pill ${state}`;
      pill.textContent = state === "ready" ? "Ready"
        : state === "running" ? "Running"
        : state === "complete"
          ? (record && record.heat > 0 ? `Complete · ${heatLabelText(record.heat)}` : "Complete")
        : state === "partial"
          ? (record && record.heat > 0 ? `Partial · ${heatLabelText(record.heat)}` : "Partial")
          : state === "pending"
            ? (roundConfig.heat > 0 ? `Ended · ${heatLabelText(roundConfig.heat)} · Results pending` : "Ended · Results pending")
          : state === "voided"
            ? (roundConfig.heat > 0 ? `Voided · ${heatLabelText(roundConfig.heat)}` : "Voided")
          : state === "aborted"
            ? (roundConfig.heat > 0 ? `Aborted · ${heatLabelText(roundConfig.heat)}` : "Aborted")
          : state === "later" ? "Coming later"
          : "Locked";
      side.append(pill);
      if (state === "complete" || state === "partial") {
        const details = document.createElement("button");
        details.type = "button";
        details.className = "activity-details";
        details.textContent = "Details";
        details.setAttribute("aria-label", state === "partial"
          ? `View partial result for ${activity.title || activity.id} — no awards`
          : `View awards for ${activity.title || activity.id}`);
        // Same focus key the row used to carry, so awards Close
        // returns focus here across re-renders.
        details.dataset.focusKey = `row:${activity.id}`;
        details.addEventListener("click", (e) => {
          e.stopPropagation();
          openAwards(activity, details);
        });
        side.append(details);
      }
    }
    row.append(unit, main, side);
    if (state === "complete" || state === "partial") {
      // Mouse convenience only; keyboard/SR go through Details.
      row.addEventListener("click", () => openAwards(activity, row));
    }
    list.append(row);
  }
  restoreFocus(list, focusKey);
}

// Arm navigates every joined student into the activity standby screen
// (spec §2); a student who arrives at the hub mid-countdown or
// mid-running (late admission, reload) is likewise taken in. Once per
// arm only — the guard key carries armId (falling back to roundId), so
// arming Heat 2+ navigates again, while a student who presses Back to
// the hub is not trapped in a navigation loop: the row stays READY /
// RUNNING with the activity one tap away via Open.
function maybeNavigate() {
  if (!identity) return;
  const state = roundConfig.roundState;
  // PI experiment phases pull the class in once per arm, same guard.
  if (!["armed","countdown","running","experiment","submit","reveal","Retry Round"]
      .includes(state)) return;
  const activity = ACTIVITIES.find((a) => a && a.id === roundConfig.activeActivity);
  if (!activity || !activity.page) return;
  const key = navGuardKey(activity);
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
  } catch { /* storage unavailable: navigate anyway */ }
  location.href = activityUrl(activity);
}

function renderJoinState() {
  const pill = $("joinStatus");
  const open = joining.mode === "open" ||
    (joining.mode === "admit-one" && joining.admitSlots > 0);
  pill.className = "status-pill " +
    (joining.mode === "open" ? "open" : open ? "admit" : "closed");
  pill.textContent = joining.mode === "open" ? "Joining is open"
    : open ? (joining.admitSlots === 1 ? "Admitting one student"
              : `Admitting ${joining.admitSlots} students`)
      : "Joining is closed";
  // Disabling the focused input/button drops focus to <body>; park it
  // on the status pill and restore it to the name input on reopen.
  const active = document.activeElement;
  const joinFocusParked = !open &&
    (active === $("nameInput") || active === $("joinBtn"));
  $("nameInput").disabled = !open;
  $("joinBtn").disabled = !open;
  if (joinFocusParked) {
    $("joinStatus").dataset.restoreJoinFocus = "1";
    $("joinStatus").focus({ preventScroll: true });
  } else if (open && $("joinStatus").dataset.restoreJoinFocus &&
             document.activeElement === $("joinStatus")) {
    delete $("joinStatus").dataset.restoreJoinFocus;
    $("nameInput").focus({ preventScroll: true });
  }
  if (!open && !identity && !$("message").dataset.keep) {
    $("message").textContent =
      "Waiting for your instructor to open joining. This page will update automatically.";
    $("message").className = "muted";
  } else if (open && !$("message").dataset.keep) {
    $("message").textContent = "";
  }
}

function showIdentity(next) {
  const hadIdentity = !!identity;
  const focusInJoin = $("joinPanel").contains(document.activeElement);
  const focusInIdentity = $("identityPanel").contains(document.activeElement);
  identity = next;
  if (MT003_TEST && !next) { // MT-003 D: hub practice without joining
    $("joinPanel").hidden = true;
    $("identityPanel").hidden = false;
    renderHub();
    return;
  }
  $("joinPanel").hidden = !!next;
  $("identityPanel").hidden = !next;
  // Hiding the panel that holds focus drops it to <body>: land on the
  // identity heading after joining, back on the join controls (or the
  // status pill while joining is closed) after a removal. Only when
  // focus was actually in the panel being hidden — never steal it.
  if (next && !hadIdentity && focusInJoin) {
    $("identityHeading").focus({ preventScroll: true });
  } else if (!next && hadIdentity && focusInIdentity) {
    if (!$("nameInput").disabled) $("nameInput").focus({ preventScroll: true });
    else $("joinStatus").focus({ preventScroll: true });
  }
  if (next) {
    $("identityName").textContent = next.name;
    $("identityCode").textContent =
      `${next.code.slice(0, 3)}-${next.code.slice(3)}`;
    $("identityMessage").textContent = "";
    // Roster membership is what makes results readable: (re)attach
    // here so a first claim and a re-claim after deletion both get a
    // live listener. Idempotent while already listening.
    attachResultsListener();
  } else {
    detachResultsListener();
  }
  renderHub();
  maybeNavigate();
}

try {
  ({ db, uid, auth } = await signInStudent());
  showIdentity(await loadIdentity(db, room, uid));
  onValue(ref(db, `rooms/${room}/config`), (snap) => {
    clearJoinLoadWatchdog();
    const config = snap.val() || {};
    const next = { mode: config.joining || "closed", admitSlots: config.admitSlots || 0 };
    // A mode change retires any pinned message: it described the old
    // state ("joining just closed", a removal under a locked roster),
    // and keeping it pinned would contradict the new state forever.
    if (next.mode !== joining.mode &&
        $("message").dataset.keep !== "removal") {
      delete $("message").dataset.keep;
    }
    joining = next;
    renderJoinState();
    roundConfig = {
      activeActivity: config.activeActivity || null,
      armId: config.armId || null,
      roundId: config.roundId || null,
      roundState: config.roundState || "locked",
      heat: config.heat != null ? config.heat : null,
      startAt: config.startAt != null ? config.startAt : null,
      endKind: config.endKind || null,
    };
    configSeen = true;
    renderHub();
    maybeNavigate();
  }, (err) => {
    // Config listener failed (rules/network): joining state is
    // unknowable, so do not sit on "Checking…" — same recovery path
    // as the load watchdog, and retire it so it cannot overwrite.
    if (configSeen) return;
    clearJoinLoadWatchdog();
    $("joinStatus").textContent = "Connection problem";
    $("joinStatus").className = "status-pill closed";
    $("message").dataset.keep = "load-timeout";
    $("message").className = "error";
    $("message").textContent =
      `Could not load the workshop setup (${err.code || err.message}). ` +
      "Check your connection and reload this page. If it keeps " +
      "happening, tell your instructor and show them this screen.";
    $("joinReloadBtn").hidden = false;
  });
  // Results snapshots (spec §7) are attached from showIdentity, not
  // here: results are roster-readable only, so a boot-time listener
  // dies before an unregistered student claims a name and never
  // revives (audit round 24). The latest non-partial record per
  // activity drives the COMPLETE row and in-hub awards (a later
  // partial re-run is noted, not substituted).
  onValue(ref(db, ".info/connected"), (snap) => {
    const nowConnected = snap.val() === true;
    if (!nowConnected && boardConnected !== false) {
      boardDisconnectedAt = Date.now();
    }
    boardConnected = nowConnected;
    renderHub();
  });
  onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
    const v = Number(snap.val());
    if (Number.isFinite(v)) { serverOffsetMs = v; renderPinned(); }
  });
  // Re-render periodically so the disconnected-duration counter stays
  // current even when no new snapshot arrives to trigger a render.
  setInterval(() => { if (identity && boardConnected === false) renderHub(); }, 5000);
  // Keep the pinned card's elapsed/late-entry warning current while a
  // heat runs (focus is captured/restored inside renderPinned).
  setInterval(() => {
    if (identity && roundConfig.roundState === "running") renderPinned();
  }, 1000);
  onValue(ref(db, `rooms/${room}/roster/${uid}`), (snap) => {
    const next = snap.val();
    if (identity && !next) {
      showIdentity(null);
      $("message").dataset.keep = "removal";
      $("message").className = "error";
      $("message").textContent =
        "Your registration was removed by the instructor. Please see them before rejoining.";
    } else if (next) {
      showIdentity(next);
    }
    renderJoinState();
  });
} catch (err) {
  clearJoinLoadWatchdog();
  $("joinStatus").textContent = "Connection problem";
  $("joinStatus").className = "status-pill closed";
  $("message").dataset.keep = "load-timeout";
  $("message").className = "error";
  $("message").textContent =
    `Could not connect (${err.code || err.message}). Check your ` +
    "connection and reload this page. If it keeps happening, tell " +
    "your instructor and show them this screen.";
  $("joinReloadBtn").hidden = false;
}


// Identity switch / "not me" (audit round 14): a shared laptop keeps
// the previous student's anonymous session and roster identity, so
// the next student would play — and be recorded — under that name.
// Switching signs this browser out of the student session and clears
// the locally stored name/code, then reloads into the join flow with
// a fresh anonymous identity. The old name stays on the roster (and
// keeps its recorded results) until the instructor removes it, and
// claiming a new name still needs joining open or an admit-one slot,
// so this cannot be used to mint identities mid-session. Blocked
// while a heat is counting down or running: abandoning an identity
// mid-heat would strand its run, and re-entry is the instructor's
// call, not a self-service escape from a bad heat.
// MT-002 zero confirmation modals: inline two-step on the button.
// First click arms it ("Confirm switch identity?" + adjacent
// Cancel, auto-disarm after 6 s); second click proceeds.
let notMeArmed = false;
let notMeArmTimer = null;
function disarmNotMe() {
  notMeArmed = false;
  clearTimeout(notMeArmTimer);
  notMeArmTimer = null;
  const btn = $("notMeBtn");
  if (!btn.disabled) btn.textContent = "Not you? Switch identity";
  $("notMeCancelBtn").hidden = true;
  $("notMeConfirmNote").hidden = true;
}
$("notMeCancelBtn").addEventListener("click", () => {
  disarmNotMe();
  $("notMeBtn").focus({ preventScroll: true });
});
$("notMeBtn").addEventListener("click", async () => {
  const btn = $("notMeBtn");
  const note = $("notMeNote");
  if (roundConfig.roundState === "countdown" ||
      roundConfig.roundState === "running") {
    disarmNotMe();
    note.textContent = "A round is starting or running — identity " +
      "switching is locked until it ends. If this is not your name, " +
      "tell your instructor now.";
    // The note lives below the hub (round 27 compact bar): bring the
    // refusal to the student instead of changing text off-screen.
    note.scrollIntoView({ block: "center" });
    return;
  }
  const name = identity && identity.name ? identity.name : "this identity";
  const joiningOpen = joining.mode === "open" ||
    (joining.mode === "admit-one" && joining.admitSlots > 0);
  if (!notMeArmed) {
    notMeArmed = true;
    btn.textContent = "Confirm switch identity?";
    $("notMeCancelBtn").hidden = false;
    const confirmNote = $("notMeConfirmNote");
    confirmNote.textContent =
      "This signs this browser out as \u201c" + name + "\u201d and returns " +
      "to the join screen, where you can register your own name. " +
      "\u201c" + name + "\u201d stays on the class roster with any results " +
      "already recorded under it until your instructor removes it. " +
      (joiningOpen
        ? "Joining is open, so you can claim your own name right away."
        : "Joining is currently closed, so you will need your " +
          "instructor to open joining or admit you before you can " +
          "claim a name.");
    confirmNote.hidden = false;
    clearTimeout(notMeArmTimer);
    notMeArmTimer = setTimeout(disarmNotMe, 6000);
    return;
  }
  disarmNotMe();
  btn.disabled = true;
  btn.textContent = "Switching\u2026";
  try {
    // Local identity traces first, so even if sign-out hangs the
    // stored name/code cannot seed the next registration. Keys match
    // firebase-reporter.js CODE_KEY/NAME_KEY.
    try {
      localStorage.removeItem("moeterm-student-code");
      localStorage.removeItem("moeterm-student-name");
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith("moeterm-hub-nav:")) {
          sessionStorage.removeItem(key);
        }
      }
    } catch { /* storage unavailable: sign-out + reload still apply */ }
    const { signOut } = await import(
      "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js");
    if (auth) await signOut(auth);
  } catch (err) {
    // Reload anyway: a fresh anonymous uid is what the rejoin flow
    // needs. If sign-out truly failed the old identity reappears
    // and the student can retry / see the instructor.
    console.warn("identity switch sign-out failed", err);
  }
  location.reload();
});

$("joinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = cleanName($("nameInput").value);
  const message = $("message");
  message.dataset.keep = "1";
  if (!validName(name)) {
    message.className = "error";
    message.textContent =
      "Use 2–24 characters: letters, numbers, spaces, periods, hyphens, or apostrophes.";
    return;
  }
  $("joinBtn").disabled = true;
  message.className = "muted";
  message.textContent = `Registering “${name}”…`;
  try {
    showIdentity(await claimName(db, room, uid, name));
  } catch (err) {
    message.className = "error";
    message.textContent = err.code === "name-taken"
      ? `“${name}” has been taken. If that is you from another laptop ` +
        `or seat, do not register a second name — show your name and ` +
        `identity code to your instructor, and they can re-admit you ` +
        `under your name. If it is someone else's name, choose another name.`
      : err.code === "joining-closed"
        ? "Joining just closed. Please see your instructor."
        : `Registration failed (${err.code || err.message}). Try again.`;
    renderJoinState();
    // The disabled Join button held focus during the attempt; put the
    // student back in the name field to fix/retry (or on the status
    // pill if joining has since closed).
    if (!$("nameInput").disabled) {
      $("nameInput").focus({ preventScroll: true });
      $("nameInput").select();
    } else {
      $("joinStatus").focus({ preventScroll: true });
    }
  }
});
