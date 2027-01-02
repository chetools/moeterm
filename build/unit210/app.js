
// Unit 210 classroom UI (generated into moeterm-tank/build/unit210.html
// by verify/build_unit210_classroom.py; edit this source, not the page).
// Visual shell + controls adapted from the approved practice build;
// lifecycle/reporting clone the Unit 110/200 student-page pattern.
// No numeric bias/P/I decomposition is shown to students (user
// decision 2026-12-28): labelled BIAS/P/I segment bar + OP total only.
import { DUR, DT, TIME_SCALE, WALL_DUR, wallToSim, HEATS, TUNING, clamp, spAt, validJitter, createState,
  stepGame, scores, settleMetric, overshootMetric, smoothestQualifies,
  applyLateEntry, recomputeLateEntry, statusOf, metrics, serialize,
  restore } from "../unit210-core.js";

const params = new URLSearchParams(location.search);
const TEST = params.get("test") === "1";
const $ = (id) => document.getElementById(id);
// Normalize "-0"/"-0.0" to "0"/"0.0" (F07 travel penalty).
const fmt = (v, d) => { const s = (+v).toFixed(d === undefined ? 1 : d);
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s; };
const signed = (v) => { if (Math.abs(v) < 0.05) v = 0;
  return (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(1); };
let gaussSpare = null;
function gauss(sd) { // display noise only; control/scoring use true PV
  if (gaussSpare !== null) { const v = gaussSpare; gaussSpare = null; return v * sd; }
  let u = 0; while (!u) u = Math.random();
  const r = Math.sqrt(-2 * Math.log(u)), a = 2 * Math.PI * Math.random();
  gaussSpare = r * Math.sin(a); return r * Math.cos(a) * sd;
}

const PHASES = {
 1:["Round 1 MANUAL: temperature SP 61 °C, level holds 50%. Both valves move both variables — heating with the hot valve alone also fills the tank.",
    "Level SP 68%, temperature holds 61 °C. Raising level with one valve alone wrecks the temperature.",
    "Cooling move: level SP 55%, temperature SP 43 °C. Cooling with the cold valve alone floods the tank — hot feed must come down too. Low trip 35 °C.",
    "Rebound: level SP 62%, temperature SP 50 °C. Warm back up and raise level together — both valves up, hot more than cold."],
 2:["Round 2 MANUAL transformed: you set total feed S (Q/A) and hot fraction x (P/L); allocation drives HV-211 and HV-212. Temperature SP 62 °C. Total feed moves level, hot fraction moves temperature.",
    "Level SP 70%, temperature holds 62 °C. Raise total feed and hold the fraction steady; the allocation splits the move across both valves.",
    "Level SP 55%, temperature SP 44 °C. Cut total feed and hot fraction together; watch both physical valves travel under their limits and lag.",
    "Rebound: level SP 62%, temperature SP 51 °C. Total feed up, hot fraction up; settle both bands to finish."],
 3:["Round 3 AUTO ratio, identical targets to Round 2: <b>LIC-210 sets total feed S = hot + cold, TIC-210 sets hot fraction x</b>. Allocation hot = S·x, cold = S·(1−x).",
    "Level SP 70%, temperature holds 62 °C. Total feed moves level, hot fraction moves temperature — the loops are separated.",
    "Level SP 55%, temperature SP 44 °C. Same targets, same tunings as Round 2: any score gap is the structure.",
    "Rebound: level SP 62%, temperature SP 51 °C. Total feed up, hot fraction up; settle both bands to finish."]};
const STANDBY = {
 1:{title:"Round 1 — MANUAL: you are both controllers",
    text:"<b>44 real seconds</b> — the plant clock runs <b>2.5× real time</b> (110 plant-seconds; trend axis is plant-seconds). Start 50% / 50 °C, both valves 50%. Targets: temperature <b>61 °C</b> (level holds 50%), then level <b>68%</b>, then <b>55% / 43 °C</b>, then rebound <b>62% / 50 °C</b>. Step instants jitter ±4 plant-seconds. The tank also loses a little heat to the room, so holding temperature needs a touch more hot feed than cold. Overflow 100%, temperature trip 35 / 70 °C ends your round with no total — finishers rank above failures, failures by survival. Score: level /500 + temperature /500 − 0.05 per % valve travel; error area (soft IAE) counts only outside ±2% / ±1 °C. Entering late charges the missed error area; over 10 plant-seconds (~4 real seconds) late also loses awards. Keys <kbd>Q</kbd>/<kbd>A</kbd> hot, <kbd>P</kbd>/<kbd>L</kbd> cold, Shift coarse. Valves have <b>actuator lag</b>: the stem lags demand, starts slowly, gathers speed, eases in (max 10% per plant-second). Anticipate — there is no pausing.",
    details:"<b>Mode</b> MANUAL<br><b>Valves</b> HV-211 hot 80 °C<br>HV-212 cold 20 °C<br><b>Awards</b> Winner · Both Loops<br>Smoothest · Fastest Settle<br>Least Overshoot · Best Recovery"},
 2:{title:"Round 2, MANUAL TRANSFORMED: total feed and hot fraction",
    text:"<b>44 real seconds</b> (plant clock 2.5×, 110 plant-seconds), targets temperature <b>62 °C</b>, level <b>70%</b>, then <b>55% / 44 °C</b>, then rebound <b>62% / 51 °C</b> (jitter ±4 plant-seconds). Same tank, new coordinates: you set <b>total feed S = hot + cold</b> with Q/A and <b>hot fraction x = hot / total</b> with P/L. The allocation converts S and x into demands for the physical valves HV-211 (hot) and HV-212 (cold); the valves still move under the Round 1 limits and lag, so watch their stems travel. Total feed moves level; hot fraction moves temperature. If a valve would pass 0 or 100%, total feed is held back so the ratio is preserved. Trips, scoring and late-entry charge as Round 1. No pausing.",
    details:"<b>Q/A</b> total feed S, 0 to 200%<br><b>P/L</b> hot fraction x, 5 to 95%<br><b>Structure</b> manual transformed, allocation to HV-211 / HV-212"},
 3:{title:"Round 3 — AUTO ratio-decoupled: the reveal",
    text:"Identical targets and step instants to Round 2, different structure: <b>LIC-210 sets total feed S = hot + cold; TIC-210 sets hot fraction x</b>; allocation hot = S·x, cold = S·(1−x), ratio preserved if a valve saturates. Level answers to total feed, temperature to hot fraction. Tune live, bumpless. Compare your Round 2 and Round 3 scores — same targets, so the gap is the structure. Trips, scoring and late-entry charge as before. No pausing.",
    details:"<b>LIC-210 → S</b> K<sub>c</sub> 2.2 · τ<sub>I</sub> 36 s<br><b>TIC-210 → x</b> K<sub>c</sub> 2.5 · τ<sub>I</sub> 18 s<br><b>Structure</b> ratio decoupler"}};

let heat = 1, phase = "locked", game = null, series = [], raf = null;
let config = {}, roundKey = null, enteredRound = null;
let reporter = null, reporterOk = null, spectator = false, uid = null;
let serverOffset = null, offsetWarned = false, lastSample = -1;
let noiseH = 0, noiseT = 0, lastNoise = 0, saveTimer = 0;
const tabId = Math.random().toString(36).slice(2) + Date.now().toString(36);
const serverNow = () => Date.now() + (serverOffset || 0);
const elapsedNow = () => Number.isFinite(+config.startAt)
  ? (serverNow() - +config.startAt) / 1000 : -Infinity; // WALL seconds
// MT-003: plant clock runs TIME_SCALE x wall. Countdown uses wall;
// everything that advances/charges the game uses plant seconds.
const simElapsedNow = () => wallToSim(elapsedNow());
const controlsLive = () => phase === "running" && !spectator && game && !game.done;

function showBanner(title, text, details, trip) {
  const b = $("banner"); b.hidden = false;
  b.className = "banner" + (trip ? " trip" : "");
  $("bannerTitle").innerHTML = title; $("bannerText").innerHTML = text;
  $("bannerDetails").innerHTML = details || "";
}
function setControlsEnabled(on) {
  document.querySelectorAll("#ctlGrid input,#ctlGrid button")
    .forEach((el) => { el.disabled = !on; });
  // AUTO valve bars are driven displays, never inputs.
  ["hotBar", "coldBar"].forEach((id) => { if ($(id)) $(id).disabled = true; });
}
function resetPreview(h) {
  heat = [1, 2, 3].includes(+h) ? +h : 1;
  game = createState(heat, [0, 0, 0, 0]);
  series = [{ t: 0, h: 50, T: 50, spH: 50, spT: 50 }];
  lastSample = 0;
  buildControls(); setControlsEnabled(false); renderAll();
}
function showStandby(locked) {
  phase = locked ? "locked" : "standby";
  cancelAnimationFrame(raf);
  resetPreview(config.heat || heat);
  const sb = STANDBY[heat];
  showBanner(sb.title, sb.text, sb.details, false);
  $("brakeLine").innerHTML = locked
    ? "Unit 210 is not armed yet — wait for your instructor. Keep this tab open; it will start when the round is armed."
    : "Armed — waiting for your instructor to press Start. Controls unlock at the start; the round clock runs whether this tab is visible or not.";
  $("hubLink").hidden = false;
  renderAll();
}

// ---- controls (approved practice builders; bias numbers hidden) ----
function stemWrap(cls, inputHtml) {
  return "<span class='valve-wrap " + cls + "'>" +
    "<span class='stem-track'><span class='stem-fill'></span>" +
    "<span class='stem-gap'></span></span>" +
    "<span class='stem-edge'></span>" + inputHtml + "</span>";
}
function setShade(el, cmd, stem) {
  if (!el) return; const w = el.closest(".valve-wrap"); if (!w) return;
  cmd = clamp(cmd, 0, 100); stem = clamp(stem, 0, 100);
  window.MtValve.set(w, cmd, stem);
  el.setAttribute("aria-valuetext", "demand " + Math.round(cmd) +
    " percent, stem " + Math.round(stem) + " percent");
}
function sliderBlock(o) {
  return "<div class='ctl-block'><div class='ctl-head'><span class='name " + o.cls + "'>" + o.name +
    " <span class='unit'>" + o.unit + "</span></span><span class='cval " + o.cls + "' id='" + o.id + "Val'>OP 50%</span></div>" +
    "<div class='ctl-row'><button class='step-btn' data-step='" + o.id + ":-1' aria-label='Decrease " + o.aria + "'>&minus;</button>" +
    stemWrap(o.cls, "<input type='range' class='" + o.cls + " valve' id='" + o.id + "' min='" + (o.min ?? 0) + "' max='" + (o.max ?? 100) + "' step='1' value='" + (o.value ?? 50) + "' aria-label='" + o.aria + "'>") +
    "<button class='step-btn' data-step='" + o.id + ":1' aria-label='Increase " + o.aria + "'>+</button></div>" +
    "<div class='ctl-scale'><span>0% shut</span><span>thumb demand · solid stem · hatched gap</span><span>100% open</span></div></div>";
}
function tuneBlock(o) {
  return "<div class='ctl-block " + (o.cls || "") + "'><div class='ctl-head'><span class='name " + (o.cls || "") + "'>" + o.name + "</span>" +
    (o.out ? "<span class='cval " + (o.cls || "") + "' id='" + o.id + "Out'>" + o.out + "</span>" : "") + "</div>" +
    "<div class='ctl-row tune-row'><span style='font-weight:900;font-size:.85rem;width:52px;flex:0 0 auto'>K<sub>c</sub></span>" +
    "<input type='range' class='" + (o.cls || "") + "' id='" + o.id + "Kc' min='" + o.t.kcMin + "' max='" + o.t.kcMax + "' step='0.05' value='" + o.t.kc + "' aria-label='" + o.aria + " controller gain K c'>" +
    "<b id='" + o.id + "KcVal' style='width:44px;text-align:right'>" + o.t.kc.toFixed(2) + "</b></div>" +
    "<div class='ctl-row tune-row'><span style='font-weight:900;font-size:.85rem;width:52px;flex:0 0 auto'>τ<sub>I</sub></span>" +
    "<input type='range' class='" + (o.cls || "") + "' id='" + o.id + "Ti' min='" + o.t.tauMin + "' max='" + o.t.tauMax + "' step='1' value='" + o.t.tauI + "' aria-label='" + o.aria + " tau I, seconds per repeat'>" +
    "<b id='" + o.id + "TiVal' style='width:44px;text-align:right'>" + o.t.tauI + " s</b></div>" +
    "<div class='pi-wrap'><div class='pi-line'><span class='eq' id='" + o.id + "PiEq'>OP = bias + P + I</span>" +
    "<span class='sat' id='" + o.id + "Sat'></span>" +
    "<span class='pi-legend'>grey bias (fixed) · bright P · dark I · hatched = negative</span></div>" +
    "<div class='mt-bar' aria-hidden='true'><div class='mt-seg pi-bias' id='" + o.id + "SegBias'></div>" +
    "<div class='mt-seg pi-p' id='" + o.id + "SegP'></div><div class='mt-seg pi-i' id='" + o.id + "SegI'></div></div></div></div>";
}
function valveBars(alloc) {
  const a = alloc ? " data-alloc='1'" : "";
  return "<span class='valve-pair'><span class='valve-lbl hot' id='hotBarLbl'" + a + ">HOT OP 50%</span>" +
    stemWrap("hot mini", "<input type='range' class='hot valve' id='hotBar' min='0' max='100' step='0.1' value='50' disabled aria-label='Hot valve demand (automatic)'>") + "</span>" +
    "<span class='valve-pair'><span class='valve-lbl cold' id='coldBarLbl'" + a + ">COLD OP 50%</span>" +
    stemWrap("cold mini", "<input type='range' class='cold valve' id='coldBar' min='0' max='100' step='0.1' value='50' disabled aria-label='Cold valve demand (automatic)'>") + "</span>";
}
function buildControls() {
  const grid = $("ctlGrid"), note = $("ctlNote");
  if (heat === 1) {
    $("ctlTitle").textContent = "Feed valves — you move both";
    $("ctlMode").textContent = "MANUAL · EVERY VALVE MOVES BOTH LEVEL AND TEMPERATURE";
    grid.innerHTML =
      sliderBlock({ id: "hotValve", cls: "hot", name: "Hot feed valve HV-211", unit: "80 °C · keys Q/A", aria: "Hot feed valve percent" }) +
      sliderBlock({ id: "coldValve", cls: "cold", name: "Cold feed valve HV-212", unit: "20 °C · keys P/L", aria: "Cold feed valve percent" });
    note.innerHTML = "<span>Keys <kbd>Q</kbd>/<kbd>A</kbd> hot valve · <kbd>P</kbd>/<kbd>L</kbd> cold valve · Shift = coarse step</span><span>Watch both trends — a move for one variable shows up in the other. Thumb is demand; solid shading is the actual stem and the hatched gap is travel still to come — actuator lag, max 10% per plant-second (clock 2.5× real time). Anticipate.</span>";
  } else if (heat === 2) {
    $("ctlTitle").textContent = "Transformed controls: total feed and hot fraction, you move both";
    $("ctlMode").textContent = "MANUAL TRANSFORMED · S SETS LEVEL · x SETS TEMPERATURE · VALVES ALLOCATED";
    grid.innerHTML =
      sliderBlock({ id: "totalFlow", cls: "", name: "Total feed S = HV-211 + HV-212", unit: "keys Q/A", aria: "Total feed percent", min: 0, max: 200, value: 100 }) +
      sliderBlock({ id: "hotFrac", cls: "hot", name: "Hot fraction x = hot / total", unit: "keys P/L", aria: "Hot fraction percent", min: 0, max: 100, value: 50 });
    note.innerHTML = "<span class='eq' id='allocEq'>S 100% × x 0.50 → <span class='hot-t'>HOT 50%</span> · <span class='cold-t'>COLD 50%</span></span>" + valveBars(true) +
      "<span id='allocSatNote'>Keys <kbd>Q</kbd>/<kbd>A</kbd> total feed · <kbd>P</kbd>/<kbd>L</kbd> hot fraction · Shift = coarse step. Allocation drives the physical valves HV-211 and HV-212 under the same limits and lag as Round 1: if a valve would pass 0 or 100%, total feed is held back so the ratio is preserved. Watch the valve bars and the P&amp;ID stems move.</span>";
  } else {
    $("ctlTitle").textContent = "Ratio-decoupled loops — live tuning, total feed and hot fraction";
    $("ctlMode").textContent = "AUTO · LIVE TUNING · RATIO DECOUPLER · LOOPS SEPARATED";
    grid.innerHTML =
      tuneBlock({ id: "lic", cls: "", name: "LIC-210 → total feed S", aria: "LIC-210 total feed", t: TUNING[3].lic, out: "S 100%" }) +
      tuneBlock({ id: "tic", cls: "hot", name: "TIC-210 → hot fraction x", aria: "TIC-210 hot fraction", t: TUNING[3].tic, out: "x 0.50" });
    note.innerHTML = "<span class='eq' id='allocEq'>S 100% × x 0.50 → <span class='hot-t'>HOT 50%</span> · <span class='cold-t'>COLD 50%</span></span>" +
      valveBars(true) + "<span id='allocSatNote'>Bumpless live tuning; bias fixed at the start point.</span>";
  }
  grid.querySelectorAll("input[type=range]").forEach((el) => {
    el.addEventListener("input", () => {
      if (!controlsLive()) return;
      const v = parseFloat(el.value);
      if (el.id === "hotValve") { game.uhT = v; setShade(el, v, game.ah); }
      else if (el.id === "coldValve") { game.ucT = v; setShade(el, v, game.ac); }
      else if (el.id === "totalFlow") { game.manS = v; }
      else if (el.id === "hotFrac") { game.manX = v; }
      else if (el.id.endsWith("Kc") || el.id.endsWith("Ti")) {
        const id = el.id.replace(/(Kc|Ti)$/, "");
        const kc = parseFloat($(id + "Kc").value), ti = parseFloat($(id + "Ti").value);
        $(id + "KcVal").textContent = kc.toFixed(2);
        $(id + "TiVal").textContent = Math.round(ti) + " s";
        game[id].setTuning(kc, ti); // bumpless
        refreshPi(); saveLocal();
      }
    });
  });
  grid.querySelectorAll("[data-step]").forEach((btn) => {
    let timer = null;
    const stepOnce = (ev) => {
      if (!controlsLive() || btn.disabled || !document.contains(btn)) return;
      const p = btn.getAttribute("data-step").split(":");
      const el = $(p[0]);
      el.value = clamp(parseFloat(el.value) + (+p[1]) * ((ev && ev.shiftKey) ? 8 : 2), parseFloat(el.min || 0), parseFloat(el.max || 100));
      el.dispatchEvent(new Event("input"));
    };
    btn.addEventListener("click", (ev) => { if (!timer) stepOnce(ev); });
    btn.addEventListener("pointerdown", (ev) => {
      if (btn.disabled) return;
      stepOnce(ev);
      // Repeat interval scaled by TIME_SCALE so hold-to-repeat moves
      // the same % per plant-second as before compression.
      timer = setTimeout(() => { timer = setInterval(() => stepOnce(ev), 90 / TIME_SCALE); }, 380);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach((t) =>
      btn.addEventListener(t, () => { clearTimeout(timer); clearInterval(timer);
        setTimeout(() => { timer = null; }, 0); }));
  });
  syncControlValues();
  setControlsEnabled(controlsLive());
}
function syncControlValues() {
  if (!game) return;
  if ($("hotValve")) { $("hotValve").value = game.uhT; $("coldValve").value = game.ucT; }
  if ($("totalFlow")) { $("totalFlow").value = game.manS ?? 100; $("hotFrac").value = game.manX ?? 50; }
  for (const id of ["tic", "lic"]) {
    if (game[id] && $(id + "Kc")) {
      $(id + "Kc").value = game[id].Kc; $(id + "Ti").value = game[id].tauI;
      $(id + "KcVal").textContent = game[id].Kc.toFixed(2);
      $(id + "TiVal").textContent = Math.round(game[id].tauI) + " s";
    }
  }
}
document.addEventListener("keydown", (e) => {
  // No Spacebar pause/start in the classroom competition.
  if (phase !== "running" || (heat !== 1 && heat !== 2) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!controlsLive()) return;
  if (/INPUT|BUTTON/.test(document.activeElement.tagName) &&
      ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " "].includes(e.key)) return;
  const map = heat === 1
    ? { q: ["hotValve", 1], a: ["hotValve", -1], p: ["coldValve", 1], l: ["coldValve", -1] }
    : { q: ["totalFlow", 1], a: ["totalFlow", -1], p: ["hotFrac", 1], l: ["hotFrac", -1] };
  const m = map[e.key.toLowerCase()]; if (!m) return;
  const el = $(m[0]);
  el.value = clamp(parseFloat(el.value) + m[1] * (e.shiftKey ? 8 : 2), parseFloat(el.min || 0), parseFloat(el.max || 100));
  el.dispatchEvent(new Event("input")); e.preventDefault();
});

// ---- rendering ----
function seg(el, from, to, range) {
  if (!el) return;
  const a = clamp(Math.min(from, to) / range * 100, 0, 100);
  const b = clamp(Math.max(from, to) / range * 100, 0, 100);
  el.style.setProperty("--seg-a", a); el.style.setProperty("--seg-b", b);
  el.classList.toggle("pi-neg", to < from);
}
function refreshPi() {
  if (heat === 1 || !game) return;
  for (const id of ["tic", "lic"]) {
    const w = game[id]; if (!w || !$(id + "PiEq")) continue;
    const range = (heat === 3 && id === "lic") ? 200 : 100;
    const lbl = heat === 3 ? (id === "lic" ? "S" : "x") : "OP";
    // OP total only — no numeric bias/P/I decomposition (2026-12-28).
    $(id + "PiEq").textContent = lbl + " demand " + fmt(w.raw, 0) + "%" +
      (w.sat ? " → clamped " + fmt(w.op, 0) + "%" : "") +
      "  (= bias + P + I)";
    const sat = $(id + "Sat");
    const alloc = heat === 3 && id === "lic" && game.allocSat;
    sat.className = "sat" + ((w.sat || alloc || w.frozen) ? " on" : "");
    sat.textContent = alloc ? "Valve saturated · ratio preserved · integral frozen" :
      w.sat ? (w.frozen ? "Saturated · integral frozen" : "Saturated · integral accumulating (unwinding)") :
      (w.frozen ? "Integral frozen" : "");
    seg($(id + "SegBias"), 0, w.bias, range);
    seg($(id + "SegP"), w.bias, w.bias + w.P, range);
    seg($(id + "SegI"), w.bias + w.P, w.bias + w.P + w.I, range);
    const out = $(id + "Out");
    if (out) out.textContent = id === "lic" ? "S " + fmt(w.op, 0) + "%" : "x " + fmt(w.op / 100, 2);
  }
  if (heat >= 2 && $("allocEq")) {
    $("allocEq").innerHTML = (game.allocSat
      ? "S " + fmt(game.S, 0) + "% → allocated " + fmt(game.Salloc, 0) + "%"
      : "S " + fmt(game.S, 0) + "%") + " × x " + fmt(game.x / 100, 2) +
      " → <span class='hot-t'>HOT " + fmt(game.uhT, 0) + "%</span> · <span class='cold-t'>COLD " + fmt(game.ucT, 0) + "%</span>";
  }
}
function renderAll() {
  if (!game) return;
  const g = game, sc = scores(g), sp = spAt(g.sched, Math.min(g.t, DUR));
  const nowMs = performance.now();
  if (nowMs - lastNoise > 200) { lastNoise = nowMs; noiseH = gauss(0.5); noiseT = gauss(0.15); }
  document.body.dataset.phase = phase;
  const live = phase === "running" || phase === "countdown";
  const dH = phase === "standby" || phase === "locked" ? 50 : live ? g.h + noiseH : g.h;
  const dT = phase === "standby" || phase === "locked" ? 50 : live ? g.T + noiseT : g.T;
  $("modePill").textContent = "ROUND " + heat + " · " + HEATS[heat].mode +
    (config.practiceRun ? " · PRACTICE RE-RUN" : "");
  const pp = $("phasePill");
  if (phase === "locked") { pp.textContent = "LOCKED"; pp.className = "pill"; }
  else if (phase === "standby") { pp.textContent = "STANDBY"; pp.className = "pill"; }
  else if (phase === "countdown") { pp.className = "pill"; }
  else if (phase === "running") { pp.textContent = "RUNNING"; pp.className = "pill running"; }
  else if (phase === "failed") { pp.textContent = g.cause.toUpperCase(); pp.className = "pill alarm"; }
  else if (phase === "ended") { pp.textContent = "ENDED"; pp.className = "pill"; }
  else { pp.textContent = "FINISHED"; pp.className = "pill running"; }
  if (phase !== "countdown") {
    const left = Math.max(0, (DUR - g.t) / TIME_SCALE); // wall s left
    $("clockPill").textContent = Math.floor(left / 60) + ":" +
      String(Math.floor(left % 60)).padStart(2, "0") + " LEFT";
  }
  const sb = $("scoreBox");
  if (phase === "failed") {
    sb.className = "score-box tripped"; $("scoreLbl").textContent = "No total —";
    $("scoreVal").textContent = "—";
    $("subScores").innerHTML = "LEVEL <b>" + Math.round(sc.sL) + "</b> / 500 · TEMP <b>" +
      Math.round(sc.sT) + "</b> / 500 AT TRIP · TRAVEL −" + fmt(sc.pen, 0);
  } else {
    sb.className = "score-box"; $("scoreLbl").textContent = "Score";
    // F07: before the round starts there is no score yet — dashes,
    // not a pre-filled 500/500 next to SCORE —.
    const preStart = phase === "standby" || phase === "locked" ||
      phase === "countdown";
    $("scoreVal").textContent = preStart ? "—" : Math.round(sc.total);
    $("subScores").innerHTML = preStart
      ? "LEVEL <b>—</b> / 500 · TEMP <b>—</b> / 500 · TRAVEL —"
      : "LEVEL <b>" + Math.round(sc.sL) + "</b> / 500 · TEMP <b>" +
        Math.round(sc.sT) + "</b> / 500 · TRAVEL −" + fmt(sc.pen, 0);
  }
  if (phase === "running") {
    let idx = 0;
    for (let i = 1; i < g.sched.length; i++) if (g.t >= g.sched[i][0]) idx = i - 1;
    $("brakeLine").innerHTML = PHASES[heat][Math.min(idx, PHASES[heat].length - 1)] +
      (spectator ? " <b>Spectator tab — controls are live in your other tab.</b>" : "");
  }
  $("pid").dataset.mode = heat === 1 ? "heat1" : (phase === "failed" ? "trip" : "auto");
  $("schemState").textContent =
    (phase === "standby" || phase === "locked") ? "PREVIEW" : HEATS[heat].mode;
  const opPre = heat === 1 ? "" : "OP ";
  $("hotPctSvg").textContent = opPre + Math.round(g.ah) + "%";
  $("coldPctSvg").textContent = opPre + Math.round(g.ac) + "%";
  const liq = $("liquid"), hh = clamp(g.h, 0, 100);
  liq.setAttribute("y", 316 - 168 * hh / 100);
  liq.setAttribute("height", 168 * hh / 100);
  const f = clamp((g.T - 35) / 35, 0, 1);
  liq.setAttribute("fill", "rgb(" + Math.round(90 + 140 * f) + "," +
    Math.round(150 - 60 * f) + "," + Math.round(190 - 120 * f) + ")");
  $("tankLevel").textContent = fmt(dH) + "%";
  $("tankTemp").textContent = fmt(dT) + " °C";
  const mp = $("modePillSchem");
  mp.textContent = phase === "failed" ? g.cause.toUpperCase() + " · ROUND ENDED" :
    heat === 1 ? "MANUAL · YOU ARE BOTH CONTROLLERS" :
    heat === 2 ? "MANUAL · TRANSFORMED (S AND x)" : "AUTO · RATIO DECOUPLER";
  mp.className = phase === "failed" ? "trip" : (heat === 1 ? "manual" : "");
  const ns = HEATS[heat].sched;
  $("levelPaneNote").textContent = "SP " + ns.map((s) => s[1])
    .filter((v, i, a) => i === 0 || v !== a[i - 1]).join(" → ") + "% · overflow at 100%";
  $("tempPaneNote").textContent = "SP " + ns.map((s) => s[2])
    .filter((v, i, a) => i === 0 || v !== a[i - 1]).join(" → ") + " °C · trip 35 / 70 °C";
  $("roLevelPv").textContent = fmt(dH) + "%";
  $("roLevelSp").textContent = sp.h + "%";
  $("roLevelErr").textContent = signed(sp.h - dH);
  $("roTempPv").textContent = fmt(dT) + " °C";
  $("roTempSp").textContent = sp.T + " °C";
  $("roTempErr").textContent = signed(sp.T - dT);
  $("roLevelPvBox").className = "readout" + (g.h >= 98 ? " danger" : g.h >= 95 ? " warn" : "");
  $("roTempPvBox").className = "readout temp" +
    ((g.T >= 68.5 || g.T <= 36.5) ? " danger" : (g.T >= 67 || g.T <= 38) ? " warn" : "");
  if ($("hotBar")) {
    $("hotBar").value = clamp(g.uhT, 0, 100);
    $("coldBar").value = clamp(g.ucT, 0, 100);
    setShade($("hotBar"), g.uhT, g.ah); setShade($("coldBar"), g.ucT, g.ac);
    $("hotBarLbl").textContent = "HOT OP " + Math.round(g.ah) + "%" +
      ($("hotBarLbl").dataset.alloc ? " · ALLOCATED" : "");
    $("coldBarLbl").textContent = "COLD OP " + Math.round(g.ac) + "%" +
      ($("coldBarLbl").dataset.alloc ? " · ALLOCATED" : "");
  }
  if (heat === 1 && $("hotValveVal")) {
    $("hotValveVal").textContent = "OP " + Math.round(g.ah) + "%";
    $("coldValveVal").textContent = "OP " + Math.round(g.ac) + "%";
    setShade($("hotValve"), g.uhT, g.ah);
    setShade($("coldValve"), g.ucT, g.ac);
  }
  if (heat === 2 && $("totalFlowVal")) {
    $("totalFlowVal").textContent = "S " + Math.round(g.Salloc ?? g.S ?? 100) + "%";
    $("hotFracVal").textContent = "x " + ((g.x ?? 50) / 100).toFixed(2);
    setShade($("totalFlow"), g.manS ?? 100, g.Salloc ?? g.S ?? 100);
    setShade($("hotFrac"), g.manX ?? 50, g.x ?? 50);
  }
  refreshPi();
  drawAll();
}
function drawTrend(cv, opts) {
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (W < 40 || H < 40) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = W * dpr; cv.height = H * dpr;
  }
  const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  const L = 54, R = 18, Tp = 16, B = opts.timeAxis ? 24 : 12, pw = W - L - R, ph = H - Tp - B;
  const ymin = opts.ymin, ymax = opts.ymax;
  const X = (t) => L + pw * t / DUR;
  const Y = (v) => Tp + ph * (ymax - v) / (ymax - ymin);
  c.font = "700 11px " + getComputedStyle(document.body).fontFamily;
  c.save(); c.beginPath(); c.rect(L, Tp, pw, ph); c.clip();
  (opts.zones || []).forEach((z) => { c.fillStyle = z.fill;
    c.fillRect(L, Y(z.hi), pw, Y(z.lo) - Y(z.hi)); });
  const s = opts.series;
  c.beginPath();
  s.forEach((p, i) => { const x = X(p.t), y = Y(p.sp + opts.band);
    if (i === 0) c.moveTo(x, y); else c.lineTo(x, y); });
  for (let i = s.length - 1; i >= 0; i--) c.lineTo(X(s[i].t), Y(s[i].sp - opts.band));
  c.closePath(); c.fillStyle = "rgba(20,108,46,.16)"; c.fill();
  c.beginPath(); let started = false;
  s.forEach((p) => {
    const edge = p.pv > p.sp + opts.band ? p.sp + opts.band :
      (p.pv < p.sp - opts.band ? p.sp - opts.band : p.pv);
    if (!started) { c.moveTo(X(p.t), Y(edge)); started = true; }
    else c.lineTo(X(p.t), Y(edge));
  });
  for (let j = s.length - 1; j >= 0; j--) c.lineTo(X(s[j].t), Y(s[j].pv));
  c.closePath(); c.fillStyle = "rgba(224,1,34,.20)"; c.fill();
  c.restore();
  (ph < 44 ? [] : (ph < 64 && opts.ticksAlt ? opts.ticksAlt : opts.ticks)).forEach((v) => {
    const y = Y(v); c.strokeStyle = "#e3e3e3"; c.lineWidth = 1;
    c.beginPath(); c.moveTo(L, y); c.lineTo(L + pw, y); c.stroke();
    c.fillStyle = "#4d4d4d"; c.textAlign = "right"; c.textBaseline = "middle";
    c.fillText(String(v), L - 7, y);
  });
  const chipH = ph < 58 ? 13 : 18;
  if (ph < 58) c.font = "700 9.5px " + getComputedStyle(document.body).fontFamily;
  (ph < 40 ? [] : (opts.zoneLabels || [])).forEach((z) => {
    const y = clamp(Y(z.v), Tp + chipH / 2 + 1, Tp + ph - chipH / 2 - 1);
    c.textAlign = "right"; c.textBaseline = "middle";
    const w = c.measureText(z.text).width + 12;
    if (!z.plain) { c.fillStyle = "#ffffff"; c.strokeStyle = z.color; c.lineWidth = 1;
      c.beginPath(); c.rect(L + pw - w - 6, y - chipH / 2, w, chipH); c.fill(); c.stroke(); }
    c.fillStyle = z.color; c.fillText(z.text, L + pw - 12, y + 0.5);
  });
  c.font = "700 11px " + getComputedStyle(document.body).fontFamily;
  // Disclosed nominal schedule after now (dashed, fixed time anchors
  // so the dash pattern does not crawl); solid SP = what happened.
  c.strokeStyle = "rgba(184,1,28,.45)"; c.lineWidth = 1.6; c.setLineDash([4, 4]);
  c.beginPath();
  for (let t = 0; t <= DUR; t += 0.5) {
    const spv = spAt(HEATS[heat].sched, t)[opts.key];
    if (t === 0) c.moveTo(X(t), Y(spv)); else c.lineTo(X(t), Y(spv));
  }
  c.stroke(); c.setLineDash([]);
  c.strokeStyle = "#b8011c"; c.lineWidth = 2.2; c.beginPath();
  s.forEach((p, i) => { if (i === 0) c.moveTo(X(p.t), Y(p.sp)); else c.lineTo(X(p.t), Y(p.sp)); });
  c.stroke();
  if (opts.previewPv !== undefined) {
    c.strokeStyle = "rgba(17,17,17,.55)"; c.lineWidth = 2; c.setLineDash([6, 4]);
    c.beginPath(); c.moveTo(X(0), Y(opts.previewPv));
    c.lineTo(X(DUR), Y(opts.previewPv)); c.stroke(); c.setLineDash([]);
  }
  if (s.length > 1) {
    c.strokeStyle = "#111111"; c.lineWidth = 2.4; c.beginPath();
    s.forEach((p, i) => { if (i === 0) c.moveTo(X(p.t), Y(p.pv)); else c.lineTo(X(p.t), Y(p.pv)); });
    c.stroke();
    const last = s[s.length - 1]; c.fillStyle = "#111111"; c.beginPath();
    c.arc(X(last.t), Y(last.pv), 3.6, 0, Math.PI * 2); c.fill();
  }
  c.strokeStyle = "#9a9a9a"; c.lineWidth = 1; c.setLineDash([3, 3]);
  c.beginPath(); c.moveTo(X(opts.now), Tp); c.lineTo(X(opts.now), Tp + ph);
  c.stroke(); c.setLineDash([]);
  c.strokeStyle = "#c9c9c9"; c.lineWidth = 1; c.strokeRect(L, Tp, pw, ph);
  if (opts.timeAxis) {
    c.fillStyle = "#4d4d4d"; c.textBaseline = "top";
    [0, 30, 60, 90, 110].forEach((t) => {
      c.textAlign = t === 0 ? "left" : (t === DUR ? "right" : "center");
      c.fillText(t + " s", X(t), Tp + ph + 6);
    });
  }
}
function drawAll() {
  const now = game ? game.t : 0;
  const preview = (phase === "standby" || phase === "locked") ? 50 : undefined;
  drawTrend($("trendLevel"), {
    series: series.map((p) => ({ t: p.t, pv: p.h, sp: p.spH })),
    ymin: 20, ymax: 105, band: 2, ticks: [25, 50, 75, 100],
    ticksAlt: [50, 100], now, key: "h", timeAxis: false, previewPv: preview,
    zones: [{ lo: 100, hi: 105, fill: "rgba(224,1,34,.18)" },
            { lo: 95, hi: 100, fill: "rgba(224,161,0,.20)" }],
    zoneLabels: [{ v: 102.5, text: "OVERFLOW 100%", color: "#8f0116", plain: true }] });
  drawTrend($("trendTemp"), {
    series: series.map((p) => ({ t: p.t, pv: p.T, sp: p.spT })),
    ymin: 30, ymax: 75, band: 1, ticks: [35, 45, 55, 65, 75],
    ticksAlt: [35, 55, 75], now, key: "T", timeAxis: true, previewPv: preview,
    zones: [{ lo: 70, hi: 75, fill: "rgba(224,1,34,.18)" },
            { lo: 67, hi: 70, fill: "rgba(224,161,0,.22)" },
            { lo: 30, hi: 35, fill: "rgba(224,1,34,.18)" },
            { lo: 35, hi: 38, fill: "rgba(224,161,0,.22)" }],
    zoneLabels: [{ v: 72.5, text: "HIGH TRIP 70 °C", color: "#8f0116" },
                 { v: 32.5, text: "LOW TRIP 35 °C", color: "#8f0116" }] });
}

// ---- persistence (reload resume, per roundId) ----
const saveKey = (rid) => "moeterm-u210:" + (uid || "anon") + ":" + rid;
function saveLocal() {
  if (TEST || spectator || !roundKey || !game) return;
  try {
    localStorage.setItem(saveKey(roundKey), JSON.stringify({
      state: serialize(game), series: series.slice(-700),
      savedAt: Date.now() }));
  } catch { /* quota/blocked: round continues, resume just won't */ }
}
function loadLocal(rid) {
  try {
    const raw = JSON.parse(localStorage.getItem(saveKey(rid)) || "null");
    if (!raw || !raw.state) return null;
    const g = restore(raw.state);
    if (!g || g.heat !== heat) return null;
    return { game: g, series: Array.isArray(raw.series) ? raw.series : [] };
  } catch { return null; }
}
addEventListener("visibilitychange", () => { if (document.hidden) saveLocal(); });
addEventListener("beforeunload", saveLocal);

// ---- round lifecycle ----
function advanceGameTo(target) {
  while (!game.done && game.t + DT <= target + 1e-9) {
    stepGame(game, DT);
    if (game.t - lastSample >= 0.2 - 1e-9 || game.done) {
      lastSample = game.t;
      const sp = spAt(game.sched, game.t);
      series.push({ t: game.t, h: game.h + gauss(0.5),
        T: game.T + gauss(0.15), spH: sp.h, spT: sp.T });
      if (reporter && !spectator) reporter.sample({
        pv: +game.h.toFixed(2), sp: sp.h,
        temp: +game.T.toFixed(2), tempSp: sp.T }, game.t);
    }
  }
}
// WHY + WHAT at run end (MT-002): name the biggest point loss and
// the one move that attacks it next run, in manual and AUTO terms.
function finishTip(sc) {
  const losses = [
    ["level", 500 - sc.sL, heat === 1
      ? "brake earlier on total feed: smaller hot+cold moves together, and start back toward target sooner (actuator lag)"
      : "detune the level loop (lower K<sub>c</sub> / longer τ<sub>I</sub>) so it stops overshooting"],
    ["temperature", 500 - sc.sT, heat === 1
      ? "change the hot/cold split, not total feed: hot up + cold down to warm, reverse to cool"
      : "adjust the temperature loop / hot-cold split, not total feed: gentler TIC tuning settles temperature without disturbing level"],
    ["valve travel", sc.pen, heat === 1
      ? "make fewer, smaller valve moves and let each one settle before moving again"
      : "retune less often and more gently: fewer, smaller tuning changes cut valve travel"]];
  losses.sort((a, b) => b[1] - a[1]);
  const [what, pts, move] = losses[0];
  return " <b>Biggest loss: " + what + " (−" + Math.round(pts) +
    " pts).</b> Next run: " + move + ".";
}
const TRIP_TIPS = {
  "overflow": "cut total feed earlier — both valves down together well before 100%, and brake for actuator lag.",
  "trip-high": "raise the cold share earlier — more cold, less hot — before temperature nears 70 °C.",
  "trip-low": "raise the hot share earlier — more hot, less cold — before temperature nears 35 °C." };
function finishRound() {
  phase = game.cause ? "failed" : "finished";
  setControlsEnabled(false);
  const sc = scores(game);
  if (game.cause) {
    const names = { "overflow": "Overflow — level reached 100%",
      "trip-high": "High temperature trip — 70 °C",
      "trip-low": "Low temperature trip — 35 °C" };
    showBanner(names[game.cause] + " · your round ended",
      "No total for a failed round: finishers rank above failures, failures by survival time. Subscores at trip are diagnostic only. Other students keep playing — watch the board, and wait for the next round." +
      " <b>Next time:</b> " + TRIP_TIPS[game.cause],
      "<b>Cause</b> " + game.cause.toUpperCase() +
      "<br><b>Survived</b> " + fmt(game.survived, 1) + " plant-s" +
      "<br><b>Level / Temp</b> " + fmt(game.h) + " % / " + fmt(game.T) + " °C", true);
  } else {
    showBanner("Round " + heat + " finished — score " + Math.round(sc.total),
      "Level " + Math.round(sc.sL) + " / 500 + temperature " + Math.round(sc.sT) +
      " / 500 − travel penalty " + fmt(sc.pen, 0) + " (" + fmt(game.travel, 0) +
      "% total valve travel)." +
      (config.practiceRun ? " Practice re-run: shown live, not counted in standings or awards." :
       heat === 2 ? " Next, Round 3: identical targets, ratio structure." :
       heat === 3 ? " Compare Round 2 vs Round 3 — same targets; the gap is the structure." :
       " Next, Round 2 keeps you in charge but changes coordinates: total feed and hot fraction instead of raw valves.") + finishTip(sc),
      "<b>Error area (soft IAE)</b> L " + fmt(game.softL, 0) + " %·s · T " + fmt(game.softT, 0) + " °C·s" +
      "<br><b>Peaks</b> " + fmt(game.peakH, 0) + "% · " + fmt(game.lowT, 0) + "–" + fmt(game.peakT, 0) + " °C" +
      "<br><b>Fastest Settle</b> " + (settleMetric(game) === null
        ? "no settle-and-hold after rebound" : fmt(settleMetric(game), 1) + " plant-s") +
      " · <b>Least Overshoot</b> " + (overshootMetric(game) === null
        ? "did not reach both bands after every step" : fmt(overshootMetric(game), 2)) +
      " · <b>Smoothest</b> " + (smoothestQualifies(game)
        ? "settled at rebound target" : "not settled at rebound target"), false);
  }
  $("brakeLine").innerHTML = game.cause
    ? "Round ended by " + game.cause + " at " + fmt(game.survived, 1) +
      " plant-s. Your result is on the board; wait for your instructor."
    : "Round complete. Results and awards appear on the board and in Activities.";
  $("liveRegion").textContent = $("bannerTitle").textContent;
  saveLocal(); renderAll();
}
function tick() {
  if (phase === "countdown") {
    const left = Math.ceil(-elapsedNow());
    $("phasePill").textContent = "STARTING " + Math.max(left, 0);
    $("clockPill").textContent = "0:" + WALL_DUR + " LEFT";
    if (elapsedNow() >= 0) beginRunning();
    else { raf = requestAnimationFrame(tick); return; }
  }
  if (phase !== "running") return;
  // Wall-clock integration in fixed substeps: a hidden/backgrounded
  // tab does not pause the process; catch-up runs missed substeps.
  advanceGameTo(clamp(simElapsedNow(), game.t, DUR));
  renderAll();
  if (Date.now() - saveTimer > 2000) { saveTimer = Date.now(); saveLocal(); }
  if (game.done) { finishRound(); return; }
  raf = requestAnimationFrame(tick);
}
function beginRunning() {
  phase = "running"; $("banner").hidden = true; $("hubLink").hidden = true;
  setControlsEnabled(controlsLive());
  cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
}
function enterRound() {
  // First entry (or reload) into this roundId: restore saved state
  // if present, else fresh state with retroactive late-entry charge.
  heat = [1, 2, 3].includes(+config.heat) ? +config.heat : 1;
  roundKey = config.roundId;
  const saved = loadLocal(roundKey);
  const elapsed = elapsedNow();
  if (saved) {
    game = saved.game; series = saved.series.length ? saved.series
      : [{ t: 0, h: 50, T: 50, spH: 50, spT: 50 }];
  } else {
    game = createState(heat, validJitter(config.jitter210));
    series = [{ t: 0, h: 50, T: 50, spH: 50, spT: 50 }];
    if (elapsed > 0) applyLateEntry(game, Math.min(wallToSim(elapsed), DUR));
    game.entryWallMs = Date.now();
    game.entryProvisional = serverOffset === null;
  }
  lastSample = game.t;
  enteredRound = roundKey;
  buildControls();
  if (game.done) { finishRound(); return; }
  if (elapsed < 0) {
    phase = "countdown"; setControlsEnabled(false);
    showBanner("Get ready — Round " + heat + " " + HEATS[heat].mode,
      "Controls unlock at the start. First target change comes a few plant-seconds in (±4 plant-seconds)." +
      (config.practiceRun ? " This is a practice re-run: results shown live, not counted." : ""),
      "<b>Duration</b> 44 real s (110 plant-s at 2.5×)<br><b>Trips</b> 100% · 35 / 70 °C", false);
    cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
    renderAll();
  } else beginRunning();
}
function applyConfig(cfg) {
  config = cfg || {};
  const mine = config.activeActivity === "blending";
  const st = mine ? config.roundState : "locked";
  if (!mine || st === "locked" || !st) { showStandby(true); return; }
  if (st === "armed") { enteredRound = null; roundKey = null; showStandby(false); return; }
  if (st === "countdown" || st === "running") {
    if (config.roundId && config.roundId !== enteredRound) enterRound();
    else if (phase === "countdown" && elapsedNow() >= 0) beginRunning();
    return;
  }
  if (st === "ended") {
    if (phase === "running" || phase === "countdown") {
      cancelAnimationFrame(raf);
      if (game && !game.done) {
        phase = "ended"; setControlsEnabled(false);
        showBanner(config.endKind === "voided" || config.endKind === "aborted"
          ? "Round discarded" : "Round ended",
          config.endKind === "voided" || config.endKind === "aborted"
            ? "Your instructor discarded this round — nothing recorded."
            : "Your instructor ended the round. Results are on the board.",
          "", false);
        $("brakeLine").textContent = "Return to Activities for results and awards.";
      }
    }
    $("hubLink").hidden = false;
    renderAll();
    return;
  }
  showStandby(true);
}
function reportData() {
  const status = phase === "locked" ? "STANDBY" :
    phase === "standby" ? "STANDBY" :
    phase === "countdown" ? "COUNTDOWN" :
    phase === "ended" ? (game && game.cause ? "FAILED" :
      game && game.done ? "FINISHED" : "ENDED") :
    statusOf(game, "RUNNING");
  return { data: { ...metrics(game), status,
      roundId: roundKey || "" }, t: game ? game.t : 0 };
}
function connText() {
  if (TEST) return;
  $("connStatus").textContent = spectator
    ? "Spectator tab — Unit 210 is open in another tab on this laptop. This tab does not report."
    : reporterOk === false
      ? "Not connected — your round keeps running; tell your instructor if this stays."
      : reporterOk === true ? "Reporting to the class board."
      : "Connecting…";
}

// ---- tab lock (second tab spectator, takeover when stale) ----
(function tabLock() {
  const KEY = "moeterm-u210-tab";
  function beat() {
    try {
      const now = Date.now();
      const cur = JSON.parse(localStorage.getItem(KEY) || "null");
      const mine = cur && cur.id === tabId;
      if (!cur || mine || now - cur.ts > 4000) {
        localStorage.setItem(KEY, JSON.stringify({ id: tabId, ts: now }));
        if (spectator) {
          spectator = false; connText();
          if (config.roundId && (config.roundState === "running" ||
              config.roundState === "countdown")) enterRound();
          else setControlsEnabled(controlsLive());
          if (reporter) reporter.start(() => reportData());
        }
      } else if (!spectator) {
        spectator = true; connText();
        setControlsEnabled(false);
        if (reporter) reporter.stop();
      }
    } catch { /* storage blocked: single-tab assumption */ }
  }
  beat(); setInterval(beat, 1500);
  addEventListener("beforeunload", () => {
    try {
      const cur = JSON.parse(localStorage.getItem(KEY) || "null");
      if (cur && cur.id === tabId) localStorage.removeItem(KEY);
    } catch { /* ignore */ }
  });
})();

let resizeT = null;
addEventListener("resize", () => {
  clearTimeout(resizeT); resizeT = setTimeout(renderAll, 120);
});

// ---- boot: test seeding or live Firebase ----
resetPreview(+(params.get("round") || 1));
showStandby(true);
if (TEST) {
  const round = [1, 2, 3].includes(+params.get("round")) ? +params.get("round") : 1;
  const ph = params.get("phase") || "standby";
  const tEnd = clamp(parseFloat(params.get("t") || "40"), 0, DUR);
  config = { activeActivity: "blending", heat: round,
    roundState: ph === "standby" ? "armed" : "running",
    roundId: "test-round", startAt: Date.now(),
    jitter210: { j0: "0", j1: "0", j2: "0", j3: "0" } };
  serverOffset = 0;
  if (ph === "standby") { applyConfig(config); }
  else {
    heat = round; roundKey = "test-round"; enteredRound = "test-round";
    game = createState(round, [0, 0, 0, 0]);
    series = [{ t: 0, h: 50, T: 50, spH: 50, spT: 50 }];
    lastSample = 0; buildControls();
    // Deterministic scripted play: coordinated manual / preset AUTO /
    // one-sided trip, so screenshots and batteries are reproducible.
    const strat = params.get("strategy") ||
      (ph === "trip" ? "hot-only" : "coordinated");
    phase = "running"; $("banner").hidden = true;
    // Iterative (not recursive): float t can land 2e-12 short of tEnd
    // with no whole DT left, which recursed forever (battery-found).
    while (!game.done && game.t < tEnd - 1e-9) {
      if (round === 1) {
        const sp = spAt(game.sched, game.t);
        if (strat === "hot-only") { game.uhT = 100; game.ucT = 50; }
        else if (strat === "cold-only") { game.uhT = 50; game.ucT = 100; }
        else if (strat === "nothing") { game.uhT = 50; game.ucT = 50; }
        else { // coordinated: total feed for level, fraction for temp
          const S = clamp(100 + 4 * (sp.h - game.h), 20, 180);
          const x = clamp(50 + 2.2 * (sp.T - game.T), 5, 95);
          game.uhT = clamp(S * x / 100, 0, 100);
          game.ucT = clamp(S * (1 - x / 100), 0, 100);
        }
        if ($("hotValve")) { $("hotValve").value = game.uhT;
          $("coldValve").value = game.ucT; }
      }
      const before = game.t;
      advanceGameTo(Math.min(game.t + 0.5, tEnd));
      if (game.t === before) break;
    }
    if (game.done) finishRound();
    else { setControlsEnabled(!spectator); renderAll(); }
  }
  $("idName").textContent = "Preview";
  $("idCode").textContent = "TEST";
  $("roomChip").textContent = "Test mode";
  $("connStatus").textContent = spectator
    ? "Spectator tab — Unit 210 is open in another tab on this laptop. This tab does not report."
    : "Test mode · Round " + round + " · " + ph;
  // Test-only handle (never in live mode; practice __U210 removed).
  window.__U210T = { applyConfig, reportData,
    state: () => ({ phase, heat, t: game.t, cause: game.cause,
      done: game.done, spectator, metrics: metrics(game) }),
    setValves: (uh, uc) => { game.uhT = uh; game.ucT = uc; },
    advance: (sec) => { advanceGameTo(Math.min(game.t + sec, DUR));
      if (game.done) finishRound(); else renderAll(); } };
} else {
  (async () => {
    try {
      const [{ MoeFirebaseReporter, signInStudent }, { DEFAULT_ROOM },
             { getDatabase, ref, onValue }] = await Promise.all([
        import("../firebase-reporter.js"), import("../firebase-config.js"),
        import("https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js")]);
      const room = params.get("room") || DEFAULT_ROOM;
      $("roomChip").textContent = "Room · " + room;
      $("hubLink").href = "index.html?room=" + encodeURIComponent(room);
      reporter = new MoeFirebaseReporter({ room, activity: "blending",
        onIdentity: (id) => { if (id) {
          $("idName").textContent = id.name || "Student";
          $("idCode").textContent = reporter.displayCode; } },
        onStatus: (ok) => { reporterOk = ok; connText(); } });
      await reporter.init();
      uid = reporter.uid || null;
      const { db } = await signInStudent();
      onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
        const off = snap.val();
        if (Number.isFinite(off)) {
          const wasNull = serverOffset === null;
          serverOffset = off;
          // Entry charged on a provisional clock: recompute exactly.
          if (wasNull && game && game.entryProvisional &&
              enteredRound && phase === "running") {
            recomputeLateEntry(game, clamp(simElapsedNow(), 0, DUR));
            game.entryProvisional = false;
          }
          if (config.roundId && enteredRound !== config.roundId &&
              ["countdown", "running"].includes(config.roundState))
            applyConfig(config);
        }
      }, () => {});
      setTimeout(() => {
        if (serverOffset === null && !offsetWarned) {
          offsetWarned = true; serverOffset = 0;
          $("connStatus").textContent =
            "Clock sync unavailable — using this laptop's clock; tell your instructor.";
          if (config.roundId) applyConfig(config);
        }
      }, 15000);
      onValue(ref(db, `rooms/${room}/config`),
        (snap) => applyConfig(snap.val() || {}),
        () => { $("connStatus").textContent =
          "Config listener failed — reloading may help."; });
      if (!spectator) reporter.start(() => reportData());
      connText();
    } catch (e) {
      $("connStatus").textContent = "Load error: reload this page.";
    }
  })();
}

