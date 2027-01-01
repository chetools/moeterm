#!/usr/bin/env python3
"""Permanent offline Playwright ratchet for Unit 200 UX Iter 1.

Asserts UX-001..005, UX-007..015, LOCK-001..003, zero console/page
errors, and DO_NOT_DUMB_DOWN numerics (IMC 1.65/26.6 after load,
autotune benchmark 1911, mathDrawer equations). Self-serves build/
on 127.0.0.1:8975-8979. Run on nvidia4060:
  env -u DISPLAY -u WAYLAND_DISPLAY ~/.local/bin/uv run --no-project \
    --offline --with playwright --with pillow \
    python verify/ux_regression.py
Exit 0 only if every check passes; prints one line per check.
"""
import http.server
import os
import socketserver
import sys
import threading
from pathlib import Path

os.environ.pop("DISPLAY", None)
os.environ.pop("WAYLAND_DISPLAY", None)
ROOT = Path(__file__).resolve().parent.parent
RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), str(detail)[:220]))
    print(f"{'PASS' if ok else 'FAIL'} {name} {detail}"[:240], flush=True)


def serve():
    handler = lambda *a, **k: http.server.SimpleHTTPRequestHandler(
        *a, directory=str(ROOT / "build"), **k)
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    for port in range(8975, 8980):
        try:
            httpd = socketserver.ThreadingTCPServer(
                ("127.0.0.1", port), handler)
        except OSError:
            continue
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        return httpd, port
    raise RuntimeError("no free port 8975-8979")


def main():
    from playwright.sync_api import sync_playwright
    httpd, port = serve()
    base = f"http://127.0.0.1:{port}"
    errors = []

    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--no-sandbox"])

        def page(url, wait=900):
            ctx = browser.new_context(
                viewport={"width": 1280, "height": 720})
            pg = ctx.new_page()
            pg.on("console", lambda m: errors.append(m.text[:200])
                  if m.type == "error" else None)
            pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
            pg.on("dialog", lambda d: d.accept())
            pg.goto(base + url, wait_until="load", timeout=30000)
            pg.wait_for_timeout(wait)
            return ctx, pg

        def ev(pg, js):
            return pg.evaluate(js)

        # --- Stage 1: LOCK-002 / UX-001/002/003/005 ---
        ctx, pg = page("/pi-tuning.html?test=1&phase=experiment&stage=1")
        d = ev(pg, """() => {const vis=id=>{const e=document.getElementById(id);
          return !!e && getComputedStyle(e).display!=='none' &&
            e.getBoundingClientRect().width>0};
          return {submit:vis('expSubmit'),scores:vis('expScores'),
            best:vis('expBest'),ku:!document.getElementById('kuRecord').hidden,
            scoreBox:getComputedStyle(document.querySelector('.score-box')).display,
            expBar:document.getElementById('expBar').innerText,
            body:document.body.innerText,
            pill:document.getElementById('drainPill').innerText,
            crumb:document.getElementById('stageBreadcrumb').innerText,
            crumbVis:vis('stageBreadcrumb'),
            navVis:getComputedStyle(document.getElementById('phaseNav')).display,
            pillBorder:getComputedStyle(document.getElementById('phasePill')).borderTopWidth}}""")
        check("UX-001 submit hidden Stage1", not d["submit"])
        check("UX-002 score race hidden Stage1",
              not d["scores"] and not d["best"]
              and d["scoreBox"] == "none" and "1911" not in d["expBar"]
              and "beat it" not in d["expBar"])
        check("UX-003 no Ku spoiler Stage1", "11.5" not in d["body"])
        check("LOCK-002 record Ku visible", d["ku"])
        check("UX-005 pill P-ONLY Stage1", "P-ONLY" in d["pill"], d["pill"])
        check("LOCK-001 breadcrumb, nav hidden locked",
              d["crumbVis"] and "instructor-locked" in d["crumb"]
              and d["navVis"] == "none", d["crumb"])
        check("LOCK-001 flat chips", d["pillBorder"] in ("0px", "0"),
              d["pillBorder"])
        ev(pg, """() => {document.getElementById('kuInput').value='4';
          document.getElementById('kuCheck').click()}""")
        fb1 = ev(pg, "() => document.getElementById('kuFeedback').innerText")
        ev(pg, """() => {document.getElementById('kuInput').value='6.5';
          document.getElementById('kuCheck').click()}""")
        fb2 = ev(pg, "() => document.getElementById('kuFeedback').innerText")
        check("UX-003 Ku feedback low/close",
              "low" in fb1 and "Close" in fb2, fb1 + " | " + fb2)
        ctx.close()

        # --- Stage 2: submit visible, Kc live, no false unlock ---
        ctx, pg = page("/pi-tuning.html?test=1&phase=experiment&stage=2")
        d = ev(pg, """() => ({submit:getComputedStyle(
            document.getElementById('expSubmit')).display,
          kcDis:document.getElementById('kc').disabled,
          kcPlusDis:document.getElementById('kcPlus').disabled,
          bench:document.getElementById('expBench')?.innerText,
          pill:document.getElementById('drainPill').innerText})""")
        check("UX-001 submit visible Stage2", d["submit"] != "none")
        check("UX-010 Kc slider/+- enabled Stage2",
              not d["kcDis"] and not d["kcPlusDis"])
        check("DO_NOT_DUMB_DOWN autotune 1911",
              d["bench"] and "1911" in d["bench"], d["bench"])
        check("UX-005 pill PI Stage2", d["pill"].endswith("PI"), d["pill"])
        ev(pg, """() => {const e=document.getElementById('kc');
          e.value='3';e.dispatchEvent(new Event('input',{bubbles:true}))}""")
        pg.wait_for_timeout(350)
        mr = ev(pg, "() => window.__EXP.manualRun")
        check("UX-010 Kc step alone does not unlock Stage3", mr is False)
        ctx.close()

        # --- Stage 3: LOCK-003 ---
        ctx, pg = page("/pi-tuning.html?test=1&phase=experiment&stage=3")
        pre = ev(pg, """() => ({scaffold:document.getElementById(
            'expScaffoldLog').innerText,
          imcText:document.getElementById('expImc').innerText,
          mathStage:document.getElementById('mathStage').innerText,
          submitY:document.getElementById('expSubmit')
            .getBoundingClientRect().y,
          bestY:document.getElementById('expBest')
            .getBoundingClientRect().y})""")
        check("LOCK-003 no IMC numerics pre-load",
              "1.65" not in pre["scaffold"]
              and "26.6" not in pre["scaffold"]
              and "1.65" not in pre["mathStage"]
              and "Load IMC" in pre["imcText"], pre["imcText"])
        check("UX-004 Stage3 submit no wrap",
              abs(pre["submitY"] - pre["bestY"]) < 40,
              f"{pre['submitY']} vs {pre['bestY']}")
        ev(pg, "() => document.getElementById('expImc').click()")
        pg.wait_for_timeout(500)
        post = ev(pg, """() => ({kc:document.getElementById('kc').value,
          tiVal:document.getElementById('tiVal').innerText,
          tiFrom:window.__tiFromSlider(),
          scaffold:document.getElementById('expScaffoldLog').innerText,
          numericHidden:document.getElementById('imcNumeric').hidden,
          pressed:document.getElementById('expImc')
            .getAttribute('aria-pressed')})""")
        check("LOCK-003 load reveals + sets sliders",
              post["kc"] == "0.55" and "0.54" in post["scaffold"]
              and "26.6" in post["scaffold"]
              and not post["numericHidden"]
              and post["pressed"] == "true", str(post)[:160])
        check("UX-010 ti DOM synced",
              post["tiVal"] == f"{post['tiFrom']} s", post["tiVal"])
        drawer = ev(pg, """() => {document.getElementById('mathBtn').click(); document.getElementById('mathDrawer').open=true;
          return document.getElementById('mathDrawer').innerText}""")
        check("DO_NOT_DUMB_DOWN mathDrawer equations",
              "dh/dt" in drawer and "OP = bias" in drawer)
        ctx.close()

        # --- Standby / Autotune: UX-010/012/014 ---
        ctx, pg = page("/pi-tuning.html?test=1&phase=locked")
        d = ev(pg, """() => ({kcDis:document.getElementById('kc').disabled,
          tiDis:document.getElementById('ti').disabled,
          banner:document.getElementById('ovText').innerText})""")
        check("UX-010 standby Kc/tauI enabled",
              not d["kcDis"] and not d["tiDis"])
        check("UX-014 no literal sub in banner", "<sub>" not in d["banner"])
        ev(pg, "() => document.getElementById('autotuneBtn').click()")
        pg.wait_for_timeout(900)
        d = ev(pg, """() => ({phase:document.getElementById('phasePill')
            .innerText,
          nav0:document.querySelector('#phaseNav button[data-view="0"]')
            .disabled,
          nav5:document.querySelector('#phaseNav button[data-view="5"]')
            .disabled, body:document.body.innerText})""")
        check("UX-010 autotune opens from standby",
              d["phase"] == "AUTOTUNE", d["phase"])
        check("UX-012 standby/exit nav enabled in autotune",
              not d["nav0"] and not d["nav5"])
        check("UX-014 no literal sub in autotune", "<sub>" not in d["body"])
        ev(pg, """() => document.querySelector(
          '#phaseNav button[data-view="0"]').click()""")
        pg.wait_for_timeout(500)
        ph = ev(pg, "() => document.getElementById('phasePill').innerText")
        check("UX-012 exit to standby works", "STANDBY" in ph, ph)
        ctx.close()

        # --- Watch MPC / Reveal / Rematch ---
        ctx, pg = page("/pi-tuning.html?test=1&phase=reveal&stage=4"
                       "&finalBoss=1")
        ev(pg, "() => window.__setHeat(12)")
        pg.wait_for_timeout(600)
        d = ev(pg, """() => ({score:document.getElementById('scoreVal')
            .innerText,
          title:document.getElementById('tuneTitle').innerText,
          clock:document.getElementById('rpClock').innerText})""")
        check("UX-013 no SCORE 1000 at replay start",
              d["score"] != "1000", d["score"])
        check("UX-005 watch MPC locked replay header",
              "LOCKED REPLAY" in d["title"], d["title"])
        check("UX-007 clock never negative zero", "-0" not in d["clock"],
              d["clock"])
        for view in (6, 8, 12, 10, 9, 12):
            ev(pg, f"""() => document.querySelector(
              '#phaseNav button[data-view="{view}"]')?.click()""")
            pg.wait_for_timeout(1100)
        check("UX-007 watch/nav sequence no pageerror", not errors,
              errors[:2])
        ctx.close()

        ctx, pg = page("/pi-tuning.html?test=1&phase=reveal&stage=4")
        d = ev(pg, """() => {const r=s=>document.querySelector(s)
            .getBoundingClientRect();
          return {rowsH:r('#boardRows').height,
            rowsBottom:r('#boardRows').bottom,
            verdictY:r('.board-verdict').y,
            verdictBottom:r('.board-verdict').bottom,
            arcY:r('.arc').y}}""")
        check("UX-009 verdict never occludes rows",
              d["rowsH"] >= 80 and d["verdictY"] >= d["rowsBottom"] - 2
              and d["verdictBottom"] <= d["arcY"] + 2, str(d))
        ctx.close()

        ctx, pg = page("/pi-tuning.html?test=1&phase=rematch&stage=4")
        d = ev(pg, """() => ({nav12:document.querySelector(
            '#phaseNav button[data-view="12"]').disabled,
          footer:document.getElementById('connStatus2').innerText,
          scoreLbl:document.getElementById('scoreLbl').innerText})""")
        check("UX-011 Watch MPC nav real disabled in rematch",
              d["nav12"] is True)
        ev(pg, """() => document.querySelector(
          '#phaseNav button[data-view="12"]').click()""")
        pg.wait_for_timeout(500)
        lbl = ev(pg, "() => document.getElementById('scoreLbl').innerText")
        check("UX-011 disabled Watch MPC cannot hijack rematch",
              "REMATCH" in lbl, lbl)
        check("UX-004 rematch footer accurate",
              "Rematch" in d["footer"], d["footer"])
        ctx.close()

        # --- Layout UX-008 across states ---
        layout_states = [
            ("standby", "/pi-tuning.html?test=1&phase=locked", None),
            ("stage1", "/pi-tuning.html?test=1&phase=experiment&stage=1",
             None),
            ("stage2", "/pi-tuning.html?test=1&phase=experiment&stage=2",
             None),
            ("stage3", "/pi-tuning.html?test=1&phase=experiment&stage=3",
             None),
            ("watch", "/pi-tuning.html?test=1&phase=reveal&stage=4"
             "&finalBoss=1", "window.__setHeat(12)"),
            ("rematch", "/pi-tuning.html?test=1&phase=rematch&stage=4"
             "&finalBoss=1", None),
        ]
        for name, url, js in layout_states:
            ctx, pg = page(url)
            if js:
                ev(pg, f"() => {{ {js}; }}")
                pg.wait_for_timeout(600)
            d = ev(pg, """() => {const r=s=>{const e=document.querySelector(s);
                const b=e.getBoundingClientRect();
                return {y:b.y,h:b.height,bottom:b.bottom}};
              return {trend:r('#trend'),readouts:r('.readouts'),
                schematic:r('.schematic'),valve:r('.valve-row'),
                conn:r('#connStatus2'),
                kpis:[...document.querySelectorAll('.readout')]
                  .filter(e=>e.getBoundingClientRect().height>0).length}}""")
            ok = (d["trend"]["h"] >= 115 and d["kpis"] == 4
                  and d["readouts"]["bottom"] <= d["valve"]["y"] + 2
                  and d["schematic"]["bottom"] <= d["valve"]["y"] + 2
                  and d["conn"]["bottom"] <= 720)
            check(f"UX-008 layout {name} 1280x720", ok, str(d)[:180])
            ctx.close()

        # --- Teacher UX-015 ---
        ctx, pg = page("/roster.html?test=1")
        ev(pg, "() => document.getElementById('tabActivities')?.click()")
        pg.wait_for_timeout(500)
        d = ev(pg, """() => ({stage4Dis:document.getElementById(
            'piStage4Btn').disabled})""")
        check("UX-015 Stage4 real disabled in standby", d["stage4Dis"])
        ev(pg, "async () => { await window.__piArmStage(1); }")
        pg.wait_for_timeout(600)
        d = ev(pg, """() => ({submitDis:document.getElementById(
            'piSubmitBtn').disabled,
          stage4Dis:document.getElementById('piStage4Btn').disabled,
          counter:document.getElementById('piSubmittedCount').innerText})""")
        check("UX-015 Close experiment + Stage4 disabled in S1",
              d["submitDis"] and d["stage4Dis"], str(d))
        check("UX-015 submitted counter synced",
              "/" in d["counter"] and "submitted" in d["counter"],
              d["counter"])
        ev(pg, "async () => { await window.__piArmStage(4); "
               "await window.__piUnleash(); }")
        pg.wait_for_timeout(700)
        before = ev(pg, "() => window.__piTestConfig()")
        ev(pg, "() => document.getElementById('piStage4Btn').click()")
        pg.wait_for_timeout(700)
        after = ev(pg, "() => window.__piTestConfig()")
        check("UX-015 active Stage4 click idempotent Act2 stays",
              before.get("finalBoss") is True
              and after.get("finalBoss") is True
              and after.get("roundId") == before.get("roundId"),
              f"{before.get('finalBoss')}->{after.get('finalBoss')}")
        d = ev(pg, """() => ({compKc:document.getElementById('piCompKc')
            .value, cfg:window.__piTestConfig(),
          info:document.getElementById('piCompetitorInfo').innerText})""")
        check("UX-015 competitor state synced",
              d["info"] != "" and str(d["cfg"].get("heat")) == "4",
              d["info"][:120])
        # action-lock label: rapid stage clicks, error names the action
        ev(pg, """() => {document.getElementById('piStage2Btn').click();
          document.getElementById('piStage3Btn').click();}""")
        pg.wait_for_timeout(900)
        err = ev(pg, """() => (document.getElementById('actionError')
          ?.innerText || document.getElementById('actionNotice')
          ?.innerText || '')""")
        check("UX-015 action-lock label plain",
              "busy" not in err.lower() or "in progress" in err, err[:140])
        ctx.close()

        # --- Iter 2: UX-010R/011R/012R/018/019 ---
        ctx, pg = page("/pi-tuning.html?test=1&phase=locked")
        before = ev(pg, "() => document.getElementById('kc').value")
        ev(pg, "() => document.getElementById('kcPlus').click()")
        pg.wait_for_timeout(350)
        after = ev(pg, "() => document.getElementById('kc').value")
        check("UX-010R standby Kc+ genuinely responds",
              float(after) > float(before), f"{before}->{after}")
        ev(pg, "() => document.getElementById('tiPlus').click()")
        pg.wait_for_timeout(350)
        tiv = ev(pg, "() => document.getElementById('tiVal').innerText")
        check("UX-010R standby tauI+ responds", tiv != "45 s", tiv)
        ev(pg, "() => document.getElementById('autotuneBtn').click()")
        pg.wait_for_timeout(900)
        d = ev(pg, """() => ({back:!!document.getElementById(
            'atBackStandby'),
          backVis:document.getElementById('atBackStandby')
            .getBoundingClientRect().width>0,
          nav0:document.querySelector('#phaseNav button[data-view="0"]')
            .disabled})""")
        check("UX-012R Back to Standby in Autotune + pill enabled",
              d["back"] and d["backVis"] and not d["nav0"], str(d))
        ev(pg, "() => document.getElementById('atBackStandby').click()")
        pg.wait_for_timeout(500)
        ph = ev(pg, "() => document.getElementById('phasePill').innerText")
        check("UX-012R Back to Standby exits", "STANDBY" in ph, ph)
        ctx.close()

        ctx, pg = page("/pi-tuning.html?test=1&phase=experiment&stage=2")
        ev(pg, """() => {document.getElementById('expTest2').click();
          const e=document.getElementById('kc');e.value='3';
          e.dispatchEvent(new Event('input',{bubbles:true}))}""")
        pg.wait_for_timeout(400)
        sc = ev(pg, "() => document.getElementById('expScaffoldLog').innerText")
        check("UX-010R no Stage3-unlocked copy when locked S2",
              "Stage 3 unlocked" not in sc, sc[:100])
        ctx.close()

        ctx, pg = page("/pi-tuning.html?test=1&phase=experiment&stage=3")
        d = ev(pg, """() => ({imcBg:getComputedStyle(
            document.getElementById('expImc')).backgroundColor,
          piBg:getComputedStyle(document.getElementById('expModePi'))
            .backgroundColor})""")
        check("UX-018 Load IMC gold pill Stage3, Manual PI secondary",
              d["imcBg"] == "rgb(185, 125, 0)"
              and d["piBg"] != "rgb(185, 125, 0)", str(d))
        ctx.close()

        ctx, pg = page("/pi-tuning.html?test=1&phase=rematch&stage=4")
        d = ev(pg, """() => [...document.querySelectorAll(
            '#phaseNav button')].every(b =>
            b.getAttribute('aria-disabled') !== 'true' || b.disabled)""")
        check("UX-011R native disabled mirrors aria-disabled", d is True)
        ctx.close()

        # Spectator notice: second page in same context
        ctx = browser.new_context(viewport={"width": 1280, "height": 720})
        p1 = ctx.new_page(); p1.on("dialog", lambda dd: dd.accept())
        p1.goto(base + "/pi-tuning.html?test=1&phase=experiment&stage=2",
                wait_until="load"); p1.wait_for_timeout(900)
        p2 = ctx.new_page(); p2.on("dialog", lambda dd: dd.accept())
        p2.on("pageerror", lambda e: errors.append(str(e)[:200]))
        p2.goto(base + "/pi-tuning.html?test=1&phase=experiment&stage=2",
                wait_until="load"); p2.wait_for_timeout(1200)
        d = ev(p2, """() => ({spec:window.__PI.spectator,
          notice:!document.getElementById('spectatorNotice').hidden,
          noticeY:document.getElementById('spectatorNotice')
            .getBoundingClientRect().y,
          valveY:document.querySelector('.valve-row')
            .getBoundingClientRect().y})""")
        check("UX-019 inline Spectator notice above controls",
              d["spec"] and d["notice"] and d["noticeY"] < d["valveY"],
              str(d))
        ctx.close()

        # --- Iter 2 teacher: UX-015R/016/017 ---
        ctx, pg = page("/roster.html?test=1")
        ev(pg, "() => document.getElementById('tabActivities')?.click()")
        pg.wait_for_timeout(500)
        see0 = ev(pg, "() => document.getElementById('piStudentsSee').innerText")
        check("UX-016 students-see standby", "Standby" in see0, see0)
        for stage, frag in [(1, "Stage 1"), (2, "Stage 2"),
                            (3, "Stage 3")]:
            ev(pg, f"async () => {{ await window.__piArmStage({stage}); }}")
            pg.wait_for_timeout(600)
            see = ev(pg, "() => document.getElementById('piStudentsSee').innerText")
            check(f"UX-016 students-see stage{stage}", frag in see, see)
            if stage in (2, 3):
                dis = ev(pg, "() => document.getElementById('piStage4Btn').disabled")
                check(f"UX-015R Stage4 native disabled S{stage}", dis)
        d = ev(pg, """() => ({unleashDis:document.getElementById(
            'piUnleashBtn').disabled,
          revealDis:document.getElementById('piRevealBtn').disabled,
          rematchDis:document.getElementById('piRematchBtn').disabled,
          endBg:getComputedStyle(document.getElementById('piEndBtn'))
            .backgroundColor,
          unleashBg:getComputedStyle(document.getElementById(
            'piUnleashBtn')).backgroundImage})""")
        check("UX-015R out-of-sequence teacher buttons disabled",
              d["unleashDis"] and d["revealDis"] and d["rematchDis"],
              str(d)[:160])
        check("UX-017 End red destructive, Unleash gold/purple",
              d["endBg"] in ("rgb(224, 1, 34)", "rgb(225, 1, 34)")
              and "gradient" in d["unleashBg"], str(d)[:160])
        pg.wait_for_timeout(1200)
        ev(pg, "() => document.getElementById('piSubmitBtn').click()")
        pg.wait_for_timeout(600)
        # MT-002: zero native modals - teacher confirms in the inline bar
        ev(pg, """() => {const b=document.getElementById(
          'confirmBarConfirm'); const bar=document.getElementById('confirmBar');
          if(b && bar && !bar.hidden) b.click()}""")
        pg.wait_for_timeout(1500)
        # MT-002: arming Stage 4 asks in the inline confirm bar
        # (snapshot reveal); do not await it before confirming.
        ev(pg, "() => { window.__mt002arm4 = window.__piArmStage(4); }")
        pg.wait_for_timeout(800)
        ev(pg, """() => {const b=document.getElementById(
          'confirmBarConfirm'); const bar=document.getElementById('confirmBar');
          if(b && bar && !bar.hidden) b.click()}""")
        ev(pg, "async () => { await window.__mt002arm4; }")
        pg.wait_for_timeout(1500)
        see = ev(pg, "() => document.getElementById('piStudentsSee').innerText")
        check("UX-016 students-see Stage4 Act1", "Act 1" in see, see)
        ev(pg, "async () => { await window.__piUnleash(); }")
        pg.wait_for_timeout(700)
        see = ev(pg, "() => document.getElementById('piStudentsSee').innerText")
        check("UX-016 students-see Act2 Watch MPC",
              "Act 2" in see and "MPC" in see, see)
        ev(pg, "async () => { await window.__piArmStage(5); }")
        pg.wait_for_timeout(700)
        d = ev(pg, """() => ({see:document.getElementById('piStudentsSee')
            .innerText,
          status:document.getElementById('piStatus').innerText,
          counter:document.getElementById('piSubmittedCount').innerText,
          info:document.getElementById('piCompetitorInfo').innerText})""")
        check("UX-016 students-see Rematch + subtitle fresh",
              "Rematch" in d["see"] and "Rematch" in d["status"],
              d["see"] + " | " + d["status"][:80])
        check("UX-015R counter/competitor never contradict",
              not (d["counter"].startswith("1/")
                   and "No submitted tuning" in d["info"]),
              d["counter"] + " | " + d["info"][:90])
        # stale lock text clears
        ev(pg, """() => {document.getElementById('actionError')
          .textContent = 'Close submissions is still in progress (9s)';}""")
        ev(pg, "async () => { await window.__piArmStage(5); }")
        pg.wait_for_timeout(700)
        ae = ev(pg, "() => document.getElementById('actionError').innerText")
        check("UX-015R stale lock text cleared",
              "still in progress" not in ae, ae[:100])
        ctx.close()

        # --- Ship: UX-011R2 + standby sweep changed=True ---
        for vw, vh in [(1280, 720), (1440, 900)]:
            ctx = browser.new_context(viewport={"width": vw, "height": vh})
            pg = ctx.new_page()
            pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
            pg.on("dialog", lambda d: d.accept())
            pg.goto(base + "/pi-tuning.html?test=1&phase=rematch&stage=4",
                    wait_until="load"); pg.wait_for_timeout(900)
            d = ev(pg, """() => {const b=document.querySelector(
                '#phaseNav button[data-view="12"]');
              const cs=getComputedStyle(b);
              return {disabled:b.disabled,
                aria:b.getAttribute('aria-disabled'),
                opacity:cs.opacity, color:cs.color,
                border:cs.borderTopColor}}""")
            check(f"UX-011R2 Watch MPC disabled muted {vw}x{vh}",
                  d["disabled"] and d["aria"] == "true"
                  and float(d["opacity"]) < 1
                  and d["border"] != "rgb(0, 0, 0)", str(d))
            ctx.close()
        ctx, pg = page("/pi-tuning.html?test=1&phase=locked")
        sweep = {}
        for cid in ["kcPlus", "tiPlus", "autotuneBtn"]:
            before = ev(pg, """() => document.body.innerText.length +
              '|' + document.getElementById('kc').value + '|' +
              document.getElementById('ti').value + '|' +
              document.getElementById('phasePill').innerText""")
            ev(pg, f"() => document.getElementById('{cid}').click()")
            pg.wait_for_timeout(500)
            after = ev(pg, """() => document.body.innerText.length +
              '|' + document.getElementById('kc').value + '|' +
              document.getElementById('ti').value + '|' +
              document.getElementById('phasePill').innerText""")
            sweep[cid] = before != after
            if cid == "autotuneBtn":
                ev(pg, "() => document.getElementById('atBackStandby').click()")
                pg.wait_for_timeout(400)
        check("UX-011R2 standby sweep changed=True all",
              all(sweep.values()), str(sweep))
        ctx.close()

        # --- MT-002 ratchets ---
        ctx, pg = page("/pi-tuning.html?test=1&phase=experiment&stage=2")
        d = ev(pg, """() => ({dis:document.getElementById('expSubmit').disabled,
          best:document.getElementById('expBest').innerText})""")
        check("MT002 U200 submit disabled pre-move",
              d["dis"] and "Move a slider" in d["best"], str(d))
        ev(pg, """() => {const k=document.getElementById('kc');
          k.value=Number(k.value)+0.1;
          k.dispatchEvent(new Event('input',{bubbles:true}))}""")
        pg.wait_for_timeout(400)
        d = ev(pg, """() => ({dis:document.getElementById('expSubmit').disabled,
          best:document.getElementById('expBest').innerText})""")
        check("MT002 U200 best arms after slider move",
              not d["dis"] and "Move a slider" not in d["best"], str(d))
        ctx.close()
        ctx, pg = page("/roster.html?projector=1&test=30", wait=1400)
        d = ev(pg, """() => ({bar:!!document.getElementById('confirmBar'),
          board:[...document.querySelectorAll('[role=tab],button')]
            .filter(b=>/live board/i.test(b.innerText||''))
            .map(b=>b.getAttribute('aria-selected')||b.className).join(','),
          body:document.body.innerText.slice(0,400)})""")
        check("MT002 roster inline confirm bar exists", d["bar"], str(d)[:160])
        ctx.close()
        ctx, pg = page("/unit300.html?test=1", wait=1200)
        d = ev(pg, """() => {const els=[...document.querySelectorAll(
            'input[type=range],button')].filter(e=>
            /locked until first step/.test(e.getAttribute('aria-label')||''));
          return {locked:els.length,
            allDisabled:els.every(e=>e.disabled),
            beat:/\bbeats?\b/i.test(document.body.innerText
              .replace(/heartbeat/gi,''))}}""")
        check("MT002 U300 pre-step controls locked+disabled",
              d["locked"] >= 2 and d["allDisabled"], str(d))
        ctx.close()
        ctx, pg = page("/unit210.html?test=1", wait=1200)
        d = ev(pg, """() => ({beat:/can beat fighting/i.test(
          document.body.innerText)})""")
        check("MT002 U210 no banned beat wording", not d["beat"], str(d))
        ctx.close()
        browser.close()
    httpd.shutdown()
    check("console_errors==0", not errors, errors[:3])
    failed = [r for r in RESULTS if not r[1]]
    print(f"ux_regression: {len(RESULTS)-len(failed)}/{len(RESULTS)} PASS")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
