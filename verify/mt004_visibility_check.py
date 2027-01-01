#!/usr/bin/env python3
"""MT-004 Role 6 visibility/clip ratchet.

Native-res DOM/canvas assertions at classroom viewports:
(a) instruction banners/cards clip zero text
    (scrollHeight/scrollWidth <= client + 1) on U210/U300/U110;
(b) U300 TIC-301/TIC-302 canvases >=70px visible, zero overlap
    with the PV/SP/ERROR KPI row; U210 panes likewise clear;
(c) U300 C-301 PFD SVG fills >=50% of its card w/h;
(d) U110 SCORE inline in header; roster 30-student board
    auto-fits 62-68% at 1920x1080 with zero vertical scroll.
Usage: mt004_visibility_check.py [build_dir]  (default build)
"""
import functools, http.server, json, sys, threading
from playwright.sync_api import sync_playwright

ROOT = sys.argv[1] if len(sys.argv) > 1 else "build"
Handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT)
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 5339), Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:5339"

MEASURE = r"""() => {
  const bb = s => { const e = document.querySelector(s); if (!e) return null;
    const r = e.getBoundingClientRect(), c = getComputedStyle(e);
    return {x:r.x, y:r.y, w:r.width, h:r.height, bottom:r.bottom, right:r.right,
      scrollH:e.scrollHeight, clientH:e.clientHeight,
      scrollW:e.scrollWidth, clientW:e.clientWidth,
      visible: r.width > 0 && r.height > 0 && c.display !== 'none' &&
               c.visibility !== 'hidden',
      borderW: parseFloat(c.borderTopWidth) || 0}; };
  return {docH: document.documentElement.scrollHeight, innerH: innerHeight,
    banner: bb('.banner'), brake: bb('#brakeLine'),
    cardTitle: bb('.trend-card .card-title'), iae: bb('#iaeNote'),
    trendTop: bb('#trendTop'), trendBot: bb('#trendBot'),
    trendLevel: bb('#trendLevel'), trendTemp: bb('#trendTemp'),
    readouts: bb('.readouts'), schematic: bb('.schematic'),
    svg: bb('.schematic svg'), hub: bb('.hub-link'),
    unitBar: bb('.unit-bar'), score: bb('.score-box'),
    h1: bb('.unit-bar h1')};
}"""

fails, report = [], {}
def check(name, ok, detail=""):
    report[name] = ("PASS " if ok else "FAIL ") + str(detail)
    if not ok:
        fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox"])
    for unit in ("unit300", "unit210", "unit110"):
        for w, h in ((1366, 768), (1280, 720)):
            pg = b.new_page(viewport={"width": w, "height": h})
            errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.goto(f"{BASE}/{unit}.html?test=1", wait_until="networkidle")
            pg.wait_for_timeout(1200)
            m = pg.evaluate(MEASURE)
            tag = f"{unit}@{w}x{h}"
            check(f"{tag} zero-scroll", m["docH"] <= m["innerH"] + 1,
                  f"doc={m['docH']} inner={m['innerH']}")
            for el in ("banner", "brake", "cardTitle", "iae"):
                e = m[el]
                if e and e["visible"]:
                    check(f"{tag} {el} unclipped",
                          e["scrollH"] <= e["clientH"] + 1 and
                          e["scrollW"] <= e["clientW"] + 1,
                          f"scroll={e['scrollW']}x{e['scrollH']} "
                          f"client={e['clientW']}x{e['clientH']}")
            if unit == "unit300":
                for el in ("trendTop", "trendBot"):
                    e = m[el]
                    check(f"{tag} {el} >=70px clear of KPI",
                          e["h"] >= 70 and e["bottom"] <= m["readouts"]["y"] + 1,
                          f"h={e['h']:.0f} bottom={e['bottom']:.0f} "
                          f"kpi_y={m['readouts']['y']:.0f}")
                s, c = m["svg"], m["schematic"]
                check(f"{tag} C-301 PFD fills card",
                      s["w"] >= 0.5 * c["w"] and s["h"] >= 0.5 * c["h"],
                      f"svg={s['w']:.0f}x{s['h']:.0f} card={c['w']:.0f}x{c['h']:.0f}")
                check(f"{tag} hub bordered button",
                      m["hub"]["borderW"] >= 2, f"border={m['hub']['borderW']}")
            if unit == "unit210":
                for el in ("trendLevel", "trendTemp"):
                    e = m[el]
                    check(f"{tag} {el} >=60px clear of KPI",
                          e["h"] >= 60 and e["bottom"] <= m["readouts"]["y"] + 1,
                          f"h={e['h']:.0f} bottom={e['bottom']:.0f} "
                          f"kpi_y={m['readouts']['y']:.0f}")
            if unit == "unit110" and w == 1366:
                s, h1, bar = m["score"], m["h1"], m["unitBar"]
                check(f"{tag} SCORE inline right",
                      abs(s["y"] - h1["y"]) <= h1["h"] and
                      s["x"] > h1["right"] and bar["h"] <= 40,
                      f"score_y={s['y']:.0f} h1_y={h1['y']:.0f} "
                      f"bar_h={bar['h']:.0f}")
            check(f"{tag} no pageerrors", not errs, errs[:2])
            pg.close()
    # Roster 30-student board at 1920x1080
    pg = b.new_page(viewport={"width": 1920, "height": 1080})
    pg.goto(f"{BASE}/roster.html?test=30", wait_until="networkidle")
    pg.wait_for_timeout(1200)
    pg.click("#tabBoard")
    pg.wait_for_timeout(1000)
    r = pg.evaluate(r"""() => { const g = document.getElementById('grid');
      const gr = g.getBoundingClientRect();
      return {docH: document.documentElement.scrollHeight,
        zoom: document.getElementById('zoomLevel').textContent,
        cards: g.children.length, gridY: gr.y, gridBottom: gr.bottom}; }""")
    zoom = int(r["zoom"].split("%")[0])
    check("roster@1920x1080 board zero-scroll", r["docH"] <= 1080, r)
    check("roster@1920x1080 30 cards auto-fit 62-68%",
          r["cards"] == 30 and 62 <= zoom <= 68, r)
    check("roster@1920x1080 grid top tightened", r["gridY"] <= 430, r)
    pg.close()
    b.close()

print(json.dumps(report, indent=1))
print(f"MT004_VISIBILITY {'FAIL ' + ','.join(fails) if fails else 'PASS'} "
      f"({len(report) - len(fails)}/{len(report)})")
sys.exit(1 if fails else 0)
