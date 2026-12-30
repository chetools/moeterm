import http.server, socketserver, threading, os, json
from pathlib import Path
os.environ.pop("DISPLAY", None); os.environ.pop("WAYLAND_DISPLAY", None)
from playwright.sync_api import sync_playwright
ROOT = Path.home() / "workspace/wt-fullship"
OUT = ROOT / "harness/full-site-ship-r1"; OUT.mkdir(parents=True, exist_ok=True)
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
h = lambda *a, **k: Q(*a, directory=str(ROOT/"build"), **k)
socketserver.ThreadingTCPServer.allow_reuse_address = True
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 8976), h)
threading.Thread(target=srv.serve_forever, daemon=True).start()
res = {}; errors = []
with sync_playwright() as pw:
    br = pw.chromium.launch(args=["--no-sandbox"])
    ctx = br.new_context(viewport={"width":1366,"height":768}); pg = ctx.new_page()
    pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
    pg.on("console", lambda m: errors.append(m.text[:200]) if m.type=="error" else None)
    pg.on("dialog", lambda d: d.accept())
    pg.goto("http://127.0.0.1:8976/pi-tuning.html?test=1&phase=reveal&stage=4&competitorName=Preview%20A", wait_until="load")
    pg.wait_for_timeout(1200)
    res["manual_card1_score"] = pg.evaluate("() => +document.getElementById('arcManual').innerText")
    res["board_text"] = pg.evaluate("() => document.getElementById('boardRows').innerText")[:400]
    pg.evaluate("() => document.getElementById('showdownToggle').click()")
    pg.wait_for_timeout(4600)
    pg.screenshot(path=str(OUT/"stage4_showdown_ship_1366x768.png"))
    ctx.close(); br.close()
srv.shutdown()
res["console_error_count"] = len(errors); res["errors"] = errors[:5]
print(json.dumps(res, indent=1))
(OUT/"verify.json").write_text(json.dumps(res, indent=1))
