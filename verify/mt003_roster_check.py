#!/usr/bin/env python3
"""MT-003 Track C check: roster zero-blocking-dialog Undo/Cancel
plus 1920x1080 console auto-fit with 30 synthetic students.

Self-serves build/ on 127.0.0.1:5322. Run on nvidia4060:
  env -u DISPLAY -u WAYLAND_DISPLAY ~/.local/bin/uv run \\
    --no-project --offline --with playwright --with pillow \\
    python verify/mt003_roster_check.py
Exit 0 only if every check passes; prints one line per check.
Screenshot stays host-side in /tmp.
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
    label = "PASS" if ok else "FAIL"
    print(f"{label} {name} {detail}"[:240], flush=True)


def serve():
    handler = lambda *a, **k: http.server.SimpleHTTPRequestHandler(
        *a, directory=str(ROOT / "build"), **k)
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 5322),
                                           handler)
    threading.Thread(target=httpd.serve_forever,
                     daemon=True).start()
    return httpd


def main():
    from playwright.sync_api import sync_playwright
    httpd = serve()
    base = "http://127.0.0.1:5322"
    errors = []
    dialogs = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--no-sandbox"])
        ctx = browser.new_context(
            viewport={"width": 1920, "height": 1080})
        pg = ctx.new_page()
        pg.on("console", lambda m: errors.append(m.text[:200])
              if m.type == "error" else None)
        pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
        pg.on("dialog", lambda d: (dialogs.append(d.type),
                                   d.dismiss()))
        pg.goto(base + "/roster.html?test=30",
                wait_until="load", timeout=30000)
        pg.wait_for_timeout(1600)
        ev = pg.evaluate
        d = ev("""() => ({sh: document.documentElement.scrollHeight,
          ih: innerHeight,
          zoom: document.getElementById("zoomLevel").textContent,
          mode: document.getElementById("zoomModeLbl").textContent,
          chip: document.getElementById("activeUnitChip")
            .textContent,
          rows: document.querySelectorAll(".roster-row").length,
          undoBar: !!document.getElementById("undoBar"),
          confirmBar: !!document.getElementById("confirmBar"),
          resetPanel: !!document.getElementById("resetPanel")})""")
        check("rollcall 30 fits 1080", d["sh"] <= 1080, d)
        check("rollcall zoom label auto", "auto" in d["zoom"], d)
        check("console zoom mode label",
              d["mode"] == "Console size", d)
        check("active unit chip present", bool(d["chip"]), d)
        check("undo bar present, no two-step bar/panel",
              d["undoBar"] and not d["confirmBar"]
              and not d["resetPanel"], d)
        # Delete a student: immediate, then Undo restores.
        ev("""() => document.querySelector(
          ".roster-row [data-act=delete]").click()""")
        pg.wait_for_timeout(500)
        d = ev("""() => ({rows: document.querySelectorAll(
            ".roster-row").length,
          bar: !document.getElementById("undoBar").hidden,
          msg: document.getElementById("undoBarMsg").textContent,
          btn: document.getElementById("undoBarAction")
            .textContent})""")
        check("delete immediate 30->29 with Undo bar",
              d["rows"] == 29 and d["bar"] and d["btn"] == "Undo",
              d)
        ev("""() => document.getElementById(
          "undoBarAction").click()""")
        pg.wait_for_timeout(500)
        d = ev("""() => document.querySelectorAll(
          ".roster-row").length""")
        check("delete Undo restores 29->30", d == 30, d)
        # Rename: immediate, then Undo restores the name.
        before = ev("""() => document.querySelector(
          ".roster-row .name").textContent""")
        ev("""() => document.querySelector(
          ".roster-row [data-act=rename]").click()""")
        pg.wait_for_timeout(300)
        ev("""() => { const i = document.querySelector(
            ".roster-row [data-act=rename-input]");
          i.value = "Zztest Name";
          document.querySelector(
            ".roster-row [data-act=rename-save]").click(); }""")
        pg.wait_for_timeout(600)
        mid = ev("""() => document.body.innerText
          .includes("Zztest Name")""")
        ev("""() => document.getElementById(
          "undoBarAction").click()""")
        pg.wait_for_timeout(600)
        after = ev("""() => document.body.innerText
          .includes("Zztest Name")""")
        check("rename immediate + Undo restores",
              mid and not after, f"{before} mid={mid} after={after}")
        # Live Board fits.
        ev("""() => document.getElementById("tabBoard").click()""")
        pg.wait_for_timeout(900)
        d = ev("""() => ({sh: document.documentElement.scrollHeight,
          zoom: document.getElementById("zoomLevel").textContent,
          cards: document.querySelectorAll(".card").length})""")
        check("console board 30 fits 1080 zero scroll",
              d["sh"] <= 1080 and d["cards"] == 30, d)
        pg.screenshot(path="/tmp/mt003-console-board-1920x1080.png")
        # Manual console zoom persists separately from wall zoom.
        ev("""() => document.getElementById("zoomIn").click()""")
        pg.wait_for_timeout(300)
        d = ev("""() => ({zoom: document.getElementById(
            "zoomLevel").textContent,
          consoleKey: localStorage.getItem(
            "moeterm-console-zoom"),
          consoleManual: localStorage.getItem(
            "moeterm-console-zoom-manual"),
          wallManual: localStorage.getItem(
            "moeterm-board-zoom-manual")})""")
        check("manual console zoom persisted, label no auto",
              "auto" not in d["zoom"]
              and d["consoleManual"] == "1"
              and d["wallManual"] != "1", d)
        pg2 = ctx.new_page()
        pg2.on("pageerror",
               lambda e: errors.append(str(e)[:200]))
        pg2.goto(base + "/roster.html?projector=1&test=30",
                 wait_until="load", timeout=30000)
        pg2.wait_for_timeout(1600)
        d = pg2.evaluate("""() => ({sh: document
            .documentElement.scrollHeight,
          zoom: document.getElementById("zoomLevel").textContent,
          mode: document.getElementById("zoomModeLbl")
            .textContent})""")
        check("projector fits 1080, wall zoom separate auto",
              d["sh"] <= 1080 and "auto" in d["zoom"]
              and d["mode"] == "Wall size", d)
        pg2.close()
        # Reset: staged Cancel first, then execute + Undo.
        ev("""() => document.getElementById(
          "tabRollcall").click()""")
        pg.wait_for_timeout(400)
        ev("""() => document.getElementById("resetBtn").click()""")
        pg.wait_for_timeout(400)
        d = ev("""() => ({bar: !document.getElementById(
            "undoBar").hidden,
          cancel: document.getElementById("undoBarCancel")
            .textContent,
          rows: document.querySelectorAll(".roster-row").length})""")
        check("reset staged with Cancel, not yet executed",
              d["bar"] and d["cancel"] == "Cancel"
              and d["rows"] == 30, d)
        ev("""() => document.getElementById(
          "undoBarCancel").click()""")
        pg.wait_for_timeout(300)
        d = ev("""() => document.querySelectorAll(
          ".roster-row").length""")
        check("reset Cancel keeps roster", d == 30, d)
        ev("""() => document.getElementById("resetBtn").click()""")
        pg.wait_for_timeout(300)
        ev("""() => document.getElementById(
          "undoBarAction").click()""")
        pg.wait_for_timeout(700)
        d = ev("""() => ({rows: document.querySelectorAll(
            ".roster-row").length,
          bar: !document.getElementById("undoBar").hidden})""")
        check("reset executes, Undo offered",
              d["rows"] == 0 and d["bar"], d)
        ev("""() => document.getElementById(
          "undoBarAction").click()""")
        pg.wait_for_timeout(700)
        d = ev("""() => document.querySelectorAll(
          ".roster-row").length""")
        check("reset Undo restores roster", d == 30, d)
        # PI close/reveal + Awards void Undo (test=1 harness).
        pg3 = ctx.new_page()
        pg3.on("pageerror",
               lambda e: errors.append(str(e)[:200]))
        pg3.on("dialog", lambda d: (dialogs.append(d.type),
                                    d.dismiss()))
        pg3.goto(base + "/roster.html?test=1",
                 wait_until="load", timeout=30000)
        pg3.wait_for_timeout(1400)
        ev3 = pg3.evaluate
        ev3("() => document.getElementById("
            "\"tabActivities\").click()")
        pg3.wait_for_timeout(400)
        ev3("async () => { await window.__piArmStage(2); }")
        pg3.wait_for_timeout(700)
        chip = ev3("() => document.getElementById("
                   "\"activeUnitChip\").textContent")
        check("chip names active unit/stage",
              "Unit 200" in chip and "Stage 2" in chip, chip)
        ev3("() => document.getElementById("
            "\"piSubmitBtn\").click()")
        pg3.wait_for_timeout(700)
        st = ev3("() => window.__piTestConfig().roundState")
        ev3("() => document.getElementById("
            "\"undoBarAction\").click()")
        pg3.wait_for_timeout(700)
        st2 = ev3("() => window.__piTestConfig().roundState")
        check("PI close experiment immediate + Undo",
              st == "submit" and st2 == "experiment",
              f"{st}->{st2}")
        ev3("() => document.getElementById("
            "\"piSubmitBtn\").click()")
        pg3.wait_for_timeout(700)
        ev3("() => document.getElementById("
            "\"piRevealBtn\").click()")
        pg3.wait_for_timeout(1800)
        st = ev3("() => window.__piTestConfig().roundState")
        check("PI reveal immediate", st == "reveal", st)
        ev3("() => document.getElementById("
            "\"tabAwards\").click()")
        pg3.wait_for_timeout(600)
        ev3("""() => [...document
          .querySelectorAll("button")]
          .find(b => b.textContent.includes("Void this round"))
          .click()""")
        pg3.wait_for_timeout(800)
        gone = ev3("() => document.getElementById("
                   "\"awardsBody\").innerText"
                   ".includes(\"No results yet\")")
        ev3("() => document.getElementById("
            "\"undoBarAction\").click()")
        pg3.wait_for_timeout(800)
        back = ev3("() => document.getElementById("
                   "\"awardsBody\").innerText"
                   ".includes(\"COMPETITION WINNER\")")
        check("void recorded immediate + Undo restores",
              gone and back, f"gone={gone} back={back}")
        pg3.close()
        check("no native dialogs", not dialogs, dialogs)
        ctx.close()
        browser.close()
    httpd.shutdown()
    check("console_errors==0", not errors, errors[:3])
    failed = [r for r in RESULTS if not r[1]]
    print(f"mt003_roster_check: "
          f"{len(RESULTS) - len(failed)}/{len(RESULTS)} PASS")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
