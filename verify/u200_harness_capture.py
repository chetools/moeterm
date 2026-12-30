#!/usr/bin/env python3
"""MoeTerm Unit 200 Tier 3 UX harness, Step 0: Role 1a + Role 1b.

Role 1a (Mechanical Baseline Sensor, zero opinions): settled PNGs of
Student (build/pi-tuning.html, ?test=1) and Teacher (build/roster.html,
?test=1 + window.__piArmStage hook) across Standby, Autotune,
Stage 1-4, Reveal, Watch MPC, Rematch at 1280x720 and 1440x900;
click-every-visible-control action diffs; console errors; Step 0
Capture-Readiness Gate (DOM ready, non-blank canvases, settled charts).

Role 1b (Stress Probes, non-blocking): backtrack, rapid double-click /
mid-flight async, cross-client Teacher->Student sync. A flaky probe
logs PROBE_INCONCLUSIVE and never fails Role 1a.

Self-serves build/ on 127.0.0.1:8975 (falls forward to 8979).
Run on nvidia4060:
  env -u DISPLAY -u WAYLAND_DISPLAY ~/.local/bin/uv run --no-project \
    --offline --with playwright --with pillow \
    python verify/u200_harness_capture.py
"""
import hashlib
import http.server
import json
import os
import socketserver
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

os.environ.pop("DISPLAY", None)
os.environ.pop("WAYLAND_DISPLAY", None)

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
OUT = Path(os.environ.get("U200_CAPTURE_OUT", ROOT / "harness" / "iter_01"))
CAP = OUT / "capture"
PROBES = OUT / "probes"
VIEWPORTS = [(1280, 720), (1440, 900)]
PORTS = [8975, 8976, 8977, 8978, 8979]

# Student states: name -> (query, optional JS after load, note)
STUDENT = [
    ("standby", "test=1&phase=locked", None,
     "phase=locked standby preview"),
    ("autotune", "test=1&phase=locked",
     "window.__setHeat && window.__setHeat(5)",
     "standby then Autotune view (heat 5)"),
    ("stage1", "test=1&phase=experiment&stage=1", None,
     "room-locked Stage 1 P-only"),
    ("stage2", "test=1&phase=experiment&stage=2", None,
     "room-locked Stage 2 Manual PI"),
    ("stage3", "test=1&phase=experiment&stage=3", None,
     "room-locked Stage 3 IMC"),
    ("stage4", "test=1&phase=experiment&stage=4", None,
     "room-locked Stage 4 Showdown board"),
    ("reveal", "test=1&phase=reveal&stage=4", None,
     "reveal, seeded preview scores, boss off"),
    ("watch_mpc", "test=1&phase=reveal&stage=4&finalBoss=1",
     "window.__setHeat && window.__setHeat(12)",
     "Final Boss unleashed, Watch MPC replay"),
    ("rematch", "test=1&phase=rematch&stage=4&finalBoss=1", None,
     "rematch vs competitor, boss on"),
]
# Teacher states: name -> (JS arm sequence, note). Teacher has no
# distinct Autotune/Watch-MPC console state; the corresponding room
# config is captured and the mapping recorded, never faked.
TEACHER = [
    ("standby", "await window.__piArmStage(0)",
     "locked, nothing armed"),
    ("autotune", "await window.__piArmStage(0)",
     "no teacher autotune state; locked config captured"),
    ("stage1", "await window.__piArmStage(1)", "Stage 1 armed"),
    ("stage2", "await window.__piArmStage(2)", "Stage 2 armed"),
    ("stage3", "await window.__piArmStage(3)", "Stage 3 armed"),
    ("stage4", "await window.__piArmStage(4)",
     "Stage 4 armed (reveal roundState)"),
    ("reveal", "await window.__piArmStage(4)",
     "Stage 4 arm lands in reveal; same config as stage4"),
    ("watch_mpc",
     "await window.__piArmStage(4); await window.__piUnleash()",
     "Stage 4 + Final Boss unleashed"),
    ("rematch", "await window.__piArmStage(5)",
     "rematch config via test hook stage 5"),
]

SIGNATURE_JS = """() => {
  const t = (document.body.innerText || '').replace(/\\s+/g, ' ');
  const notices = [...document.querySelectorAll(
    '[role=status], #expLog, #expScaffoldLog, #piStatus, #actionNotice, ' +
    '#actionError, #connStatus, #brakeText')]
    .filter(e => e.offsetParent !== null || e.id === 'expLog')
    .map(e => (e.id || e.className) + '=' +
      (e.innerText || '').replace(/\\s+/g, ' ').slice(0, 160));
  return {len: t.length, head: t.slice(0, 4000), notices,
          url: location.pathname + location.search};
}"""

READINESS_JS = """() => {
  const canvases = [...document.querySelectorAll('canvas')].map(c => {
    const r = c.getBoundingClientRect();
    let nonblank = null, colors = null;
    if (r.width > 0 && r.height > 0 && c.width > 0 && c.height > 0) {
      try {
        const g = c.getContext('2d');
        const w = Math.min(c.width, 160), h = Math.min(c.height, 120);
        const d = g.getImageData(0, 0, w, h).data;
        const seen = new Set();
        for (let i = 0; i < d.length; i += 16)
          seen.add(d[i] + ',' + d[i+1] + ',' + d[i+2] + ',' + d[i+3]);
        colors = seen.size; nonblank = seen.size > 3;
      } catch (e) { nonblank = null; }
    }
    return {id: c.id || null, w: Math.round(r.width),
            h: Math.round(r.height), visible: r.width > 0 && r.height > 0,
            nonblank, sampled_colors: colors};
  });
  const vis = e => !!e && e.getBoundingClientRect().width > 0 &&
    getComputedStyle(e).display !== 'none' &&
    getComputedStyle(e).visibility !== 'hidden';
  return {
    dom_ready: document.readyState,
    body_text_len: (document.body.innerText || '').length,
    canvases,
    trend_visible: vis(document.getElementById('trend')),
    board_visible: vis(document.getElementById('board')),
    autotune_visible: vis(document.getElementById('autotune')),
    expbar_visible: vis(document.getElementById('expBar')),
    pi_panel_visible: vis(document.getElementById('piPanel')),
    pi_stage1_rect: (() => { const e = document.getElementById('piStage1Btn');
      if (!e) return null; const r = e.getBoundingClientRect();
      return {x: Math.round(r.x), y: Math.round(r.y),
              w: Math.round(r.width), h: Math.round(r.height)}; })(),
    pi_status: (document.getElementById('piStatus') || {}).innerText || null,
    pi_state: (document.getElementById('piState') || {}).innerText || null,
  };
}"""

SEED_JS = """() => {
  const el = id => document.getElementById(id);
  const rect = e => e ? (() => { const r = e.getBoundingClientRect();
    return {x: Math.round(r.x), y: Math.round(r.y),
            w: Math.round(r.width), h: Math.round(r.height),
            bottom: Math.round(r.bottom)}; })() : null;
  const sub = el('expSubmit');
  const cs = sub ? getComputedStyle(sub) : null;
  const rows = ['.masthead', '.unit-bar', '#phaseNav', '#expBar']
    .map(s => { const e = document.querySelector(s);
      return {sel: s, rect: rect(e),
              display: e ? getComputedStyle(e).display : null}; });
  const c2 = el('connStatus2');
  return {
    exp_submit: sub ? {disabled: sub.disabled,
      bg: cs.backgroundColor, color: cs.color,
      text: sub.innerText.trim()} : null,
    exp_best: el('expBest') ? el('expBest').innerText.trim() : null,
    exp_scores: el('expScores') ? el('expScores').innerText.trim() : null,
    exp_bench: el('expBench') ? el('expBench').innerText.trim() : null,
    exp_log: el('expLog') ? el('expLog').innerText.trim().slice(0, 220) : null,
    scaffold: el('expScaffoldLog')
      ? el('expScaffoldLog').innerText.trim().slice(0, 220) : null,
    score_label: el('scoreLbl') ? el('scoreLbl').innerText.trim() : null,
    score_value: el('scoreVal') ? el('scoreVal').innerText.trim() : null,
    drain_pill: el('drainPill') ? el('drainPill').innerText.trim() : null,
    ti_value: el('tiVal') ? el('tiVal').innerText.trim() : null,
    phase_nav_buttons: document.querySelectorAll('#phaseNav button').length,
    phase_pill: el('phasePill') ? el('phasePill').innerText.trim() : null,
    clock_pill: el('clockPill') ? el('clockPill').innerText.trim() : null,
    mode_pill: el('modePill') ? el('modePill').innerText.trim() : null,
    header_rows: rows,
    conn_status2: c2 ? {text: c2.innerText.trim(), rect: rect(c2),
      viewport_h: innerHeight,
      clipped_bottom: rect(c2).bottom > innerHeight,
      partially_below: rect(c2).y < innerHeight &&
        rect(c2).bottom > innerHeight} : null,
    ku_record_controls: [...document.querySelectorAll('button, input')]
      .filter(e => /record|confirm/i.test(
        (e.innerText || '') + ' ' + (e.id || '')) &&
        /ku|k_u/i.test((e.innerText || '') + ' ' + (e.id || '')))
      .map(e => e.id || e.innerText.trim()),
  };
}"""

CONTROLS_JS = """(scopeSel) => {
  const scope = scopeSel ? document.querySelector(scopeSel) : document;
  if (!scope) return [];
  const els = [...scope.querySelectorAll(
    'button, summary, input[type=range], input[type=checkbox], select, a')];
  return els.map((e, i) => {
    const r = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    return {i, tag: e.tagName.toLowerCase(), id: e.id || null,
      type: e.getAttribute('type'),
      text: (e.innerText || e.value || '').replace(/\\s+/g, ' ')
        .trim().slice(0, 60),
      visible: r.width > 0 && r.height > 0 && cs.display !== 'none' &&
        cs.visibility !== 'hidden',
      disabled: !!e.disabled,
      aria_disabled: e.getAttribute('aria-disabled')};
  }).filter(c => c.visible);
}"""

CLICK_JS = """([scopeSel, idx]) => {
  const scope = scopeSel ? document.querySelector(scopeSel) : document;
  const els = [...scope.querySelectorAll(
    'button, summary, input[type=range], input[type=checkbox], select, a')];
  const e = els[idx];
  if (!e) return {ok: false, why: 'gone'};
  if (e.tagName === 'INPUT' && e.type === 'range') {
    const step = Number(e.step) || 1;
    e.value = String(Math.min(Number(e.max),
      Number(e.value) + step * 4));
    e.dispatchEvent(new Event('input', {bubbles: true}));
    e.dispatchEvent(new Event('change', {bubbles: true}));
    return {ok: true, how: 'range-step'};
  }
  e.click();
  return {ok: true, how: 'click'};
}"""

# Never clicked: navigation away, sign-out, destructive room actions.
SKIP_TEXT = ("sign out", "reset room", "delete", "void", "return to",
             "teacher console", "projector")
SKIP_IDS = {"hubLink", "projectorSignOut", "teacherConsoleBtn"}


def sig_hash(sig):
    return hashlib.sha256(
        (sig["head"] + "|" + "|".join(sig["notices"])).encode()
    ).hexdigest()[:16]


def serve():
    handler = lambda *a, **k: http.server.SimpleHTTPRequestHandler(
        *a, directory=str(BUILD), **k)
    for port in PORTS:
        try:
            httpd = socketserver.ThreadingTCPServer(
                ("127.0.0.1", port), handler)
        except OSError:
            continue
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        return httpd, port
    raise RuntimeError("no free port in 8975-8979")


def git_sha():
    try:
        return subprocess.run(
            ["git", "-C", str(ROOT), "rev-parse", "HEAD"],
            capture_output=True, text=True, timeout=30).stdout.strip()
    except Exception:
        return None


def settle(page, ms=900):
    page.wait_for_timeout(ms)
    try:
        page.wait_for_load_state("load", timeout=5000)
    except Exception:
        pass


def readiness_ok(surface, r):
    if r["dom_ready"] != "complete" or r["body_text_len"] < 200:
        return False
    if surface == "teacher":
        return bool(r["pi_status"] and r.get("pi_panel_visible"))
    visible = [c for c in r["canvases"] if c["visible"]]
    if visible:
        return any(c["nonblank"] for c in visible)
    return bool(r["board_visible"] or r["autotune_visible"])


def click_sweep(page, surface, state, scope_sel):
    controls = page.evaluate(CONTROLS_JS, scope_sel)
    if surface == "student" and state == "standby":
        # Sweep active Standby tuning controls before any nav pill
        # can leave Standby, so changed=True is recorded on them.
        prio = {"kc": 0, "kcPlus": 1, "kcMinus": 2, "ti": 3,
                "tiPlus": 4, "tiMinus": 5, "autotuneBtn": 6}
        controls.sort(key=lambda c: prio.get(c["id"], 50))
    diffs = []
    for c in controls:
        label = (c["text"] or "").lower()
        if c["id"] in SKIP_IDS or any(s in label for s in SKIP_TEXT):
            diffs.append({**c, "action": "skipped_destructive_or_nav"})
            continue
        try:
            before = page.evaluate(SIGNATURE_JS)
            res = page.evaluate(CLICK_JS, [scope_sel, c["i"]])
            page.wait_for_timeout(160)
            after = page.evaluate(SIGNATURE_JS)
            diffs.append({
                **c, "action": res.get("how") if res.get("ok") else "gone",
                "changed": sig_hash(before) != sig_hash(after),
                "text_len_before": before["len"],
                "text_len_after": after["len"],
                "notices_after": after["notices"][:4],
            })
        except Exception as e:  # navigation, detach, dialog, ...
            diffs.append({**c, "action": "error",
                          "error": str(e)[:200]})
            try:
                page.wait_for_timeout(200)
            except Exception:
                break
    return diffs


def main():
    from playwright.sync_api import sync_playwright

    CAP.mkdir(parents=True, exist_ok=True)
    PROBES.mkdir(parents=True, exist_ok=True)
    httpd, port = serve()
    base = f"http://127.0.0.1:{port}"
    print(f"@@PROGRESS serving {BUILD} on {base}", flush=True)
    captures, action_diffs, console_errors = [], {}, []
    seed_measurements = {}
    teacher_hook_ok = False

    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--no-sandbox"])
        for (w, h) in VIEWPORTS:
            # ---- Student ---- (fresh context per state: tab-lock
            # heartbeat must never leak Spectator mode, UX-010R)
            for name, query, js, note in STUDENT:
                ctx = browser.new_context(
                    viewport={"width": w, "height": h})
                page = ctx.new_page()
                errs = []
                page.on("console", lambda m, e=errs: e.append(
                    {"type": m.type, "text": m.text[:300]})
                    if m.type in ("error", "warning") else None)
                page.on("pageerror", lambda exc, e=errs: e.append(
                    {"type": "pageerror", "text": str(exc)[:300]}))
                page.on("dialog", lambda d: d.accept())
                page.goto(f"{base}/pi-tuning.html?{query}",
                          wait_until="load", timeout=30000)
                settle(page, 1400 if name == "autotune" else 900)
                if js:
                    page.evaluate(f"() => {{ {js}; }}")
                    settle(page, 700)
                ready = page.evaluate(READINESS_JS)
                fn = f"student_{name}_{w}x{h}.png"
                page.screenshot(path=str(CAP / fn))
                captures.append({
                    "surface": "student", "state": name,
                    "viewport": f"{w}x{h}", "file": fn, "note": note,
                    "url_query": query, "readiness": ready,
                    "readiness_pass": readiness_ok("student", ready),
                    "console_error_count": len(
                        [e for e in errs if e["type"] != "warning"]),
                })
                console_errors += [{"surface": "student", "state": name,
                                    "viewport": f"{w}x{h}", **e}
                                   for e in errs]
                if name == "stage1":
                    seed_measurements[
                        f"student_stage1_locked_{w}x{h}"] = \
                        page.evaluate(SEED_JS)
                if (w, h) == VIEWPORTS[0]:
                    if name in ("standby", "autotune", "reveal",
                                "watch_mpc", "rematch"):
                        seed_measurements[f"student_{name}"] = \
                            page.evaluate(SEED_JS)
                    action_diffs[f"student_{name}"] = click_sweep(
                        page, "student", name, None)
                page.close()
                ctx.close()
                print(f"@@PROGRESS student {name} {w}x{h}", flush=True)
            # ---- Teacher ----
            for name, arm_js, note in TEACHER:
                ctx = browser.new_context(
                    viewport={"width": w, "height": h})
                page = ctx.new_page()
                errs = []
                page.on("console", lambda m, e=errs: e.append(
                    {"type": m.type, "text": m.text[:300]})
                    if m.type in ("error", "warning") else None)
                page.on("pageerror", lambda exc, e=errs: e.append(
                    {"type": "pageerror", "text": str(exc)[:300]}))
                page.on("dialog", lambda d: d.accept())
                page.goto(f"{base}/roster.html?test=1",
                          wait_until="load", timeout=30000)
                settle(page, 900)
                hook = page.evaluate(
                    "() => typeof window.__piArmStage === 'function' && "
                    "typeof window.__piTestConfig === 'function'")
                teacher_hook_ok = teacher_hook_ok or bool(hook)
                cfg = page.evaluate(
                    f"async () => {{ {arm_js}; "
                    "return window.__piTestConfig(); }")
                settle(page, 600)
                page.evaluate(
                    "() => document.getElementById('tabActivities')"
                    "?.click()")
                settle(page, 500)
                page.evaluate(
                    "() => document.getElementById('piPanel')"
                    "?.scrollIntoView({block: 'start'})")
                settle(page, 350)
                ready = page.evaluate(READINESS_JS)
                fn = f"teacher_{name}_{w}x{h}.png"
                page.screenshot(path=str(CAP / fn))
                captures.append({
                    "surface": "teacher", "state": name,
                    "viewport": f"{w}x{h}", "file": fn, "note": note,
                    "config": {k: cfg.get(k) for k in (
                        "activeActivity", "heat", "roundState",
                        "finalBoss") if k in cfg},
                    "readiness": ready,
                    "readiness_pass": readiness_ok("teacher", ready),
                    "console_error_count": len(
                        [e for e in errs if e["type"] != "warning"]),
                })
                console_errors += [{"surface": "teacher", "state": name,
                                    "viewport": f"{w}x{h}", **e}
                                   for e in errs]
                if (w, h) == VIEWPORTS[0]:
                    # Scope: the Unit 200 activity row only; clicking
                    # every console control would arm/end other units.
                    action_diffs[f"teacher_{name}"] = click_sweep(
                        page, "teacher", name, "#piPanel")
                page.close()
                ctx.close()
                print(f"@@PROGRESS teacher {name} {w}x{h}", flush=True)

        # ---- Seed extra: solo Stage 1 (UX-001) ----
        ctx = browser.new_context(
            viewport={"width": 1280, "height": 720})
        page = ctx.new_page()
        page.on("dialog", lambda d: d.accept())
        page.goto(f"{base}/pi-tuning.html?test=1&phase=experiment"
                  "&stage=1&solo=1", wait_until="load", timeout=30000)
        settle(page, 900)
        seed_measurements["student_stage1_solo"] = page.evaluate(SEED_JS)
        page.close()

        # ---- Role 1b probes (non-blocking) ----
        probes = run_probes(browser, base)
        ctx.close()
        browser.close()
    httpd.shutdown()

    gate = all(c["readiness_pass"] for c in captures) and \
        len(captures) == 2 * 2 * 9
    manifest = {
        "role": "1a_mechanical_baseline_sensor",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "base_sha": git_sha(),
        "port": port,
        "viewports": [f"{w}x{h}" for w, h in VIEWPORTS],
        "states": [s[0] for s in STUDENT],
        "capture_png_count": len(captures),
        "step0_readiness_pass": gate,
        "teacher_test_hook_ok": teacher_hook_ok,
        "console_error_count": len(
            [e for e in console_errors if e["type"] != "warning"]),
        "seed_measurements": seed_measurements,
        "captures": captures,
        "click_sweep_scope": {
            "student": "all visible controls, 1280x720, after PNG",
            "teacher": "Unit 200 activity row controls only, "
                       "1280x720, after PNG; destructive/nav skipped "
                       "and logged"},
    }
    (CAP / "manifest.json").write_text(json.dumps(manifest, indent=1))
    (CAP / "action_diffs.json").write_text(json.dumps(
        {"generated_at": manifest["generated_at"],
         "diffs": action_diffs}, indent=1))
    (CAP / "console_errors.json").write_text(json.dumps(
        {"count": manifest["console_error_count"],
         "errors": console_errors}, indent=1))
    (PROBES / "probes.json").write_text(json.dumps(probes, indent=1))
    print(json.dumps({
        "step0_readiness_pass": gate,
        "capture_png_count": len(captures),
        "console_error_count": manifest["console_error_count"],
        "teacher_test_hook_ok": teacher_hook_ok,
        "probes": {k: v.get("status") for k, v in probes["probes"].items()},
    }), flush=True)
    return 0 if gate else 2


def run_probes(browser, base):
    """Role 1b. Every probe isolated; flake -> PROBE_INCONCLUSIVE."""
    out = {"role": "1b_stress_probes",
           "generated_at": datetime.now(timezone.utc).isoformat(),
           "probes": {}}

    def record(name, fn):
        try:
            out["probes"][name] = fn()
        except Exception as e:
            out["probes"][name] = {"status": "PROBE_INCONCLUSIVE",
                                   "error": str(e)[:300]}
        print(f"@@PROGRESS probe {name}: "
              f"{out['probes'][name].get('status')}", flush=True)

    def new_page(ctx, url):
        page = ctx.new_page()
        page.on("dialog", lambda d: d.accept())
        page.goto(url, wait_until="load", timeout=30000)
        settle(page, 900)
        return page

    ctx = browser.new_context(viewport={"width": 1280, "height": 720})

    def backtrack():
        t = new_page(ctx, f"{base}/roster.html?test=1")
        seq = []
        for n in (2, 1, 4, 1):
            cfg = t.evaluate(
                f"async () => {{ await window.__piArmStage({n}); "
                "return window.__piTestConfig(); }")
            settle(t, 350)
            seq.append({"arm": n, "heat": cfg.get("heat"),
                        "roundState": cfg.get("roundState")})
        notice = t.evaluate(
            "() => (document.getElementById('actionError')?.innerText ||"
            " document.getElementById('piStatus')?.innerText || '')"
            ".slice(0, 240)")
        t.close()
        s = new_page(ctx, f"{base}/pi-tuning.html?test=1"
                          "&phase=experiment&stage=2&solo=1")
        s.evaluate("() => document.getElementById('expModeP')?.click()")
        settle(s, 400)
        solo = s.evaluate(
            "() => ({stage: window.__U200?.stage, "
            "mode: window.__EXP?.mode, "
            "ti: document.getElementById('tiVal')?.innerText})")
        s.close()
        ok = (seq[1]["heat"] == 1 and seq[3]["heat"] == 4
              and solo.get("mode") == "p")
        return {"status": "PASS" if ok else "OBSERVED",
                "teacher_sequence": seq,
                "reveal_backtrack_notice": notice,
                "student_solo_backtrack": solo,
                "note": "teacher reveal->Stage1 must refuse (heat stays 4)"}
    record("backtrack", backtrack)

    def double_click():
        t = new_page(ctx, f"{base}/roster.html?test=1")
        t.evaluate(
            "() => { const b = document.getElementById('piStage2Btn');"
            " b.click(); b.click(); }")
        settle(t, 900)
        cfg = t.evaluate("() => window.__piTestConfig()")
        t.close()
        s = new_page(ctx, f"{base}/pi-tuning.html?test=1"
                          "&phase=experiment&stage=2")
        s.evaluate(
            "() => { const b = document.getElementById('expSubmit');"
            " b.click(); b.click(); }")
        settle(s, 500)
        sub = s.evaluate(
            "() => ({submitted: window.__PI?.submitted, "
            "log: document.getElementById('expLog')?.innerText"
            ".slice(0, 200)})")
        s.close()
        ok = cfg.get("heat") == 2 and bool(cfg.get("roundId"))
        return {"status": "PASS" if ok else "OBSERVED",
                "teacher_after_double_arm": {
                    k: cfg.get(k) for k in
                    ("activeActivity", "heat", "roundState", "roundId")},
                "student_after_double_submit": sub}
    record("rapid_double_click", double_click)

    def cross_client():
        t = new_page(ctx, f"{base}/roster.html?test=1")
        cfg = t.evaluate(
            "async () => { await window.__piArmStage(2); "
            "return window.__piTestConfig(); }")
        s = new_page(ctx, f"{base}/pi-tuning.html?test=1&phase=locked")
        applied = s.evaluate(
            """(cfg) => { window.__PI.applyPhase({
              activeActivity: cfg.activeActivity,
              roundState: cfg.roundState, heat: cfg.heat,
              roundId: cfg.roundId, finalBoss: cfg.finalBoss,
              competitorKc: cfg.competitorKc,
              competitorTauI: cfg.competitorTauI,
              competitorName: cfg.competitorName});
            return {stage: window.__U200?.stage,
                    locked: window.__U200?.locked,
                    mode: window.__EXP?.mode,
                    phase: window.__PI?.phase,
                    expbar: getComputedStyle(
                      document.getElementById('expBar')).display}; }""",
            cfg)
        t.close(); s.close()
        ok = (applied.get("stage") == 2 and applied.get("locked")
              and applied.get("mode") == "pi")
        return {"status": "PASS" if ok else "OBSERVED",
                "method": "simulated_config_handoff_no_firebase_in_test",
                "teacher_config": {k: cfg.get(k) for k in (
                    "activeActivity", "heat", "roundState", "finalBoss")},
                "student_applied": applied}
    record("cross_client_sync", cross_client)

    ctx.close()
    return out


if __name__ == "__main__":
    sys.exit(main())
