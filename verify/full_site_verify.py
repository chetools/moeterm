import http.server, socketserver, threading, os, json
from pathlib import Path
os.environ.pop("DISPLAY", None); os.environ.pop("WAYLAND_DISPLAY", None)
from playwright.sync_api import sync_playwright
ROOT = Path.home() / "workspace/wt-fullsite"
OUT = ROOT / "harness/full-site-audit-r1"; OUT.mkdir(parents=True, exist_ok=True)
h = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=str(ROOT/"build"), **k)
socketserver.ThreadingTCPServer.allow_reuse_address = True
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 8977), h)
threading.Thread(target=srv.serve_forever, daemon=True).start()
B = "http://127.0.0.1:8977"; res = {}; errors = []
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--no-sandbox"])
    def page(vw, vh, url):
        ctx = br.new_context(viewport={"width": vw, "height": vh})
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
        pg.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None)
        pg.on("dialog", lambda d: d.accept())
        pg.goto(B + url, wait_until="load"); pg.wait_for_timeout(1100)
        return ctx, pg
    # Track1 E2E student -> teacher
    ctx, stu = page(1366, 768, "/pi-tuning.html?test=1&phase=experiment&stage=2")
    stu.evaluate("""() => {const e=document.getElementById('kc');e.value='1.9';
      e.dispatchEvent(new Event('input',{bubbles:true}));
      const t=document.getElementById('ti');t.value='500';
      t.dispatchEvent(new Event('input',{bubbles:true}))}""")
    stu.wait_for_timeout(500)
    stu.evaluate("() => document.getElementById('expSubmit').click()")
    stu.wait_for_timeout(700)
    report = stu.evaluate("() => window.__PI.report()")
    res["student_report"] = report
    res["student_ack"] = stu.evaluate("() => window.__PI.ackState")
    ctx.close()
    for vw, vh in [(1280,720),(1366,768),(1440,900),(1920,1080)]:
        ctx, tea = page(vw, vh, "/roster.html?test=1")
        tea.evaluate("async () => { await window.__piArmStage(2); }")
        tea.wait_for_timeout(800)
        tea.evaluate("() => document.getElementById('tabActivities')?.click()")
        tea.wait_for_timeout(400)
        before = tea.evaluate("""(r) => {const d={...r}; d.roundId=window.__piTestConfig().roundId;
          d.submitted=false; d.status='EXPERIMENT';
          return window.__piInjectStudent('e2e1','E2E Student',d)}""", report)
        after = tea.evaluate("""(r) => {const d={...r}; d.roundId=window.__piTestConfig().roundId;
          return window.__piInjectStudent('e2e1','E2E Student',d)}""", report)
        geo = tea.evaluate("""() => {const u=document.getElementById('piUnleashBtn').getBoundingClientRect();
          const c=document.getElementById('piSubmittedCount').getBoundingClientRect();
          const s=document.getElementById('piStage1Btn').getBoundingClientRect();
          return {unleashY:u.y,countY:c.y,stageY:s.y,unleashRight:u.right,countRight:c.right,vw:innerWidth}}""")
        res[f"roster_{vw}"] = {"before": before, "after": after, "geo": geo,
            "same_row": abs(geo["unleashY"]-geo["stageY"]) < 4 and abs(geo["countY"]-geo["stageY"]) < 12}
        if vw in (1280, 1366):
            tea.evaluate("() => document.getElementById('piPanel')?.scrollIntoView()")
            tea.wait_for_timeout(300)
            tea.screenshot(path=str(OUT / f"roster_submitted_{vw}x{vh}.png"))
        ctx.close()
    res["submit_roster_e2e_verified"] = all(
        res[f"roster_{vw}"]["before"].startswith("0/1") and
        res[f"roster_{vw}"]["after"].startswith("1/1") for vw in (1280,1366,1440,1920))
    res["unleash_wrap_fixed_viewports"] = [vw for vw in (1280,1366,1440,1920) if res[f"roster_{vw}"]["same_row"]]
    # Track3 overflow PNG
    ctx, pg = page(1366, 768, "/pi-tuning.html?test=1&phase=experiment&stage=1")
    pg.evaluate("""() => {const e=document.getElementById('kc');e.value='30';
      e.dispatchEvent(new Event('input',{bubbles:true}))}""")
    pg.wait_for_timeout(600)
    res["overflow_log"] = pg.evaluate("() => document.getElementById('expScaffoldLog').innerText")[:140]
    pg.screenshot(path=str(OUT / "stage1_high_kc_overflow_1366x768.png")); ctx.close()
    # Showdown PNG
    ctx, pg = page(1366, 768, "/pi-tuning.html?test=1&phase=reveal&stage=4&competitorName=Preview%20A")
    pg.evaluate("() => document.getElementById('showdownToggle').click()")
    pg.wait_for_timeout(4600)
    pg.screenshot(path=str(OUT / "stage4_showdown_1366x768.png")); ctx.close()
    br.close()
srv.shutdown()
res["console_error_count"] = len(errors); res["errors"] = errors[:5]
res["png_count"] = len(list(OUT.glob("*.png")))
print(json.dumps(res, indent=1))
(OUT / "verify.json").write_text(json.dumps(res, indent=1))
