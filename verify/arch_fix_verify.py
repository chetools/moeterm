import http.server, socketserver, threading, os, json
from pathlib import Path
os.environ.pop("DISPLAY", None); os.environ.pop("WAYLAND_DISPLAY", None)
from playwright.sync_api import sync_playwright
ROOT = Path.home() / "workspace/wt-u200-arch"
OUT = ROOT / "harness/arch-fix-r1"; OUT.mkdir(parents=True, exist_ok=True)
h = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=str(ROOT/"build"), **k)
socketserver.ThreadingTCPServer.allow_reuse_address = True
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 8978), h)
threading.Thread(target=srv.serve_forever, daemon=True).start()
B = "http://127.0.0.1:8978"
res = {}; errors = []
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--no-sandbox"])
    def page(vw, vh, url):
        ctx = br.new_context(viewport={"width": vw, "height": vh})
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
        pg.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None)
        pg.on("dialog", lambda d: d.accept())
        pg.goto(B + url, wait_until="load"); pg.wait_for_timeout(1000)
        return ctx, pg
    # Stage1 Kc9 / Kc30 coaching + PNGs
    for kc, name in [(9, "stage1_kc9"), (30, "stage1_kc30")]:
        ctx, pg = page(1366, 768, "/pi-tuning.html?test=1&phase=experiment&stage=1")
        pg.evaluate(f"""() => {{const e=document.getElementById('kc');e.value='{kc}';
          e.dispatchEvent(new Event('input',{{bubbles:true}}))}}""")
        pg.wait_for_timeout(500)
        log = pg.evaluate("() => document.getElementById('expScaffoldLog').innerText")
        res[name] = log[:160]
        pg.screenshot(path=str(OUT / f"{name}_1366x768.png")); ctx.close()
    res["ku_kc9_false_claim_fixed"] = "at/past" not in res["stage1_kc9"] and "Strong ringing" in res["stage1_kc9"]
    res["kc30_saturation_named"] = "Saturation-limited" in res["stage1_kc30"]
    # Stage2 populated clip both viewports + submit ack + tauI floor
    for vw, vh in [(1366, 768), (1280, 720)]:
        ctx, pg = page(vw, vh, "/pi-tuning.html?test=1&phase=experiment&stage=2")
        pg.evaluate("""() => {window.__EXP.best={kc:3.9,ti:4,s1:878,s2:986,combined:1864};
          const e=document.getElementById('kc');e.value='3.9';
          e.dispatchEvent(new Event('input',{bubbles:true}))}""")
        pg.wait_for_timeout(500)
        clip = pg.evaluate("""() => {const b=document.getElementById('expBar');
          const s=document.getElementById('expSubmit').getBoundingClientRect();
          return {barRight:b.getBoundingClientRect().right, submitRight:s.right,
            vw:innerWidth, best:document.getElementById('expBest').innerText}}""")
        res[f"clip_{vw}"] = clip
        res[f"stage2_clip_{vw}_pass"] = clip["submitRight"] <= vw and clip["barRight"] <= vw + 1
        pg.screenshot(path=str(OUT / f"stage2_populated_{vw}x{vh}.png"))
        if vw == 1366:
            pg.evaluate("() => document.getElementById('expSubmit').click()")
            pg.wait_for_timeout(700)
            res["submit_ack"] = pg.evaluate("""() => ({ack:window.__PI.ackState,
              log:document.getElementById('expLog').innerText,
              submitted:window.__PI.submitted})""")
            res["submit_ack_verified"] = res["submit_ack"]["ack"] == "confirmed" and res["submit_ack"]["submitted"]
            # tauI floor block
            pg.evaluate("""() => {window.__PI.submitted=false;
              window.__EXP.best={kc:4.3,ti:1,s1:900,s2:990,combined:1890};
              document.getElementById('expSubmit').click()}""")
            pg.wait_for_timeout(400)
            res["taui_floor"] = pg.evaluate("""() => ({submitted:window.__PI.submitted,
              log:document.getElementById('expLog').innerText})""")
            res["taui_floor_blocked"] = not res["taui_floor"]["submitted"] and "3 s submittable floor" in res["taui_floor"]["log"]
        ctx.close()
    # Stage3 IMC persist
    ctx, pg = page(1366, 768, "/pi-tuning.html?test=1&phase=experiment&stage=3")
    pg.evaluate("""() => {window.__EXP.manualRun=true;
      document.getElementById('expImc').disabled=false;
      document.getElementById('expImc').click()}""")
    pg.wait_for_timeout(500)
    before = pg.evaluate("() => [document.getElementById('kc').value, document.getElementById('tiVal').innerText]")
    pg.evaluate("() => window.__setHeat(11)"); pg.wait_for_timeout(600)
    after = pg.evaluate("() => [document.getElementById('kc').value, document.getElementById('tiVal').innerText]")
    res["imc_before"], res["imc_after"] = before, after
    res["imc_persist_verified"] = before == after
    pg.screenshot(path=str(OUT / "stage3_imc_loaded_1366x768.png")); ctx.close()
    # Stage4 showdown toggle/replay/test2/MPC gating
    ctx, pg = page(1366, 768, "/pi-tuning.html?test=1&phase=reveal&stage=4&competitorName=Preview%20A")
    res["showdown_initial"] = pg.evaluate("() => window.__SHOWDOWN.state")
    pg.evaluate("() => document.getElementById('showdownToggle').click()")
    pg.wait_for_timeout(4600)
    res["showdown_shown"] = pg.evaluate("() => [window.__SHOWDOWN.state, window.__SHOWDOWN.frac]")
    pg.screenshot(path=str(OUT / "stage4_showdown_revealed_1366x768.png"))
    pg.evaluate("() => document.getElementById('boardCv').click()"); pg.wait_for_timeout(400)
    res["showdown_hidden"] = pg.evaluate("() => window.__SHOWDOWN.state")
    pg.evaluate("() => document.getElementById('boardCv').click()"); pg.wait_for_timeout(600)
    res["showdown_replay"] = pg.evaluate("() => [window.__SHOWDOWN.state, window.__SHOWDOWN.frac]")
    pg.evaluate("() => document.getElementById('showdownTest2').click()"); pg.wait_for_timeout(4600)
    res["showdown_test2"] = pg.evaluate("() => [window.__SHOWDOWN.test, window.__SHOWDOWN.state]")
    pg.screenshot(path=str(OUT / "stage4_showdown_test2_1366x768.png"))
    res["mpc_gated"] = pg.evaluate("""() => document.querySelector(
      '#phaseNav button[data-view="12"]').disabled""")
    res["showdown_toggle_replay_pass"] = (
        res["showdown_shown"][0] == "shown" and res["showdown_hidden"] == "hidden"
        and res["showdown_replay"][0] in ("revealing", "shown")
        and res["showdown_test2"] == [2, "shown"] and res["mpc_gated"])
    ctx.close()
    # Hub redirect: wasInRound + activity switch (testMode guard off via direct applyPhase check)
    ctx, pg = page(1280, 720, "/pi-tuning.html?test=1&phase=experiment&stage=2&room=TESTROOM")
    res["hub"] = pg.evaluate("""() => {window.__PI.testMode=false;
      window.__PI.wasInRound=true;
      return window.__PI.hubHref || null}""")
    # trigger applyPhase with other activity; navigation expected
    try:
        pg.evaluate("""() => window.__PI.applyPhase({activeActivity:'tank-level',
          roundState:'experiment',roundId:'test-round'})""")
        pg.wait_for_timeout(1200)
    except Exception as e:
        res["hub_nav_err"] = str(e)[:120]
    res["hub_url"] = pg.url
    res["hub_redirect_verified"] = "index" in pg.url and "room=TESTROOM" in pg.url
    ctx.close()
    br.close()
srv.shutdown()
res["console_error_count"] = len(errors); res["errors"] = errors[:5]
res["png_count"] = len(list(OUT.glob("*.png")))
print(json.dumps(res, indent=1))
(OUT / "verify.json").write_text(json.dumps(res, indent=1))
