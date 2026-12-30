import http.server, socketserver, threading, os, json
from pathlib import Path
os.environ.pop("DISPLAY", None); os.environ.pop("WAYLAND_DISPLAY", None)
from playwright.sync_api import sync_playwright
ROOT = Path.home() / "workspace/wt-u200-archship"
OUT = ROOT / "harness/arch-ship-r1"; OUT.mkdir(parents=True, exist_ok=True)
h = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=str(ROOT/"build"), **k)
socketserver.ThreadingTCPServer.allow_reuse_address = True
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 8978), h)
threading.Thread(target=srv.serve_forever, daemon=True).start()
res = {}; errors = []
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--no-sandbox"])
    ctx = br.new_context(viewport={"width": 1366, "height": 768})
    pg = ctx.new_page()
    pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
    pg.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None)
    pg.on("dialog", lambda d: d.accept())
    pg.goto("http://127.0.0.1:8978/pi-tuning.html?test=1&phase=reveal&stage=4&competitorName=Preview%20A",
            wait_until="load"); pg.wait_for_timeout(1000)
    pg.evaluate("() => document.getElementById('showdownToggle').click()")
    pg.wait_for_timeout(4600)
    res["test1_title"] = pg.evaluate("() => document.getElementById('boardTrendTitle').innerText")
    pg.evaluate("() => document.getElementById('showdownTest2').click()")
    pg.wait_for_timeout(4600)
    res["test2_title"] = pg.evaluate("() => document.getElementById('boardTrendTitle').innerText")
    res["test2_state"] = pg.evaluate("() => [window.__SHOWDOWN.test, window.__SHOWDOWN.state]")
    # SP flat 60: red pixels row variance check via canvas sampling
    res["sp_flat"] = pg.evaluate("""() => {
      const cv=document.getElementById('boardCv'),g=cv.getContext('2d');
      const dpr=devicePixelRatio||1,W=cv.clientWidth,H=cv.clientHeight;
      const img=g.getImageData(0,0,cv.width,cv.height).data;
      const rows=new Set();
      for(let y=0;y<cv.height;y++)for(let x=Math.floor(cv.width*0.3);x<cv.width*0.9;x+=4){
        const i=(y*cv.width+x)*4;
        if(img[i]>180&&img[i+1]<60&&img[i+2]<60)rows.add(Math.round(y/dpr));}
      const arr=[...rows].filter(r=>r>40&&r<H-20);
      return {redRows:arr.slice(0,20), span:arr.length?Math.max(...arr)-Math.min(...arr):-1};}""")
    pg.screenshot(path=str(OUT / "stage4_showdown_test2_fixed_1366x768.png"))
    ctx.close(); br.close()
srv.shutdown()
res["test2_sp_flat60_verified"] = res["sp_flat"]["span"] <= 4
res["test2_title_and_scores_verified"] = "TEST 2 TREND" in res["test2_title"] and "SP 60%" in res["test2_title"] and "TEST 1 TREND" in res["test1_title"].upper()
res["console_error_count"] = len(errors); res["errors"] = errors[:5]
print(json.dumps(res, indent=1))
(OUT / "verify.json").write_text(json.dumps(res, indent=1))
