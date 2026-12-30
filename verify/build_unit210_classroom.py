#!/usr/bin/env python3
"""Generate shipped Unit 210 classroom page from the approved practice
shell + classroom UI source. Deterministic, one direction:

  moeterm-unit210/build/unit210.html          (visual shell: CSS + DOM)
  moeterm-unit210/build/unit210-classroom-ui.js.part  (behaviour)
      -> moeterm-tank/build/unit210.html

Transforms: drop practice bar, strip inlined valve-slider CSS/JS
markers (ship tree links valve-slider.css/js), identity/room chips get
ids, hub link + version footer added, connStatus text replaced.
UX-audit F06/F07/F14 (13dc8ee, originally hand-edited into the shipped
page) are ported here as assert-guarded transforms so regeneration
retains them: F14 moeterm.css link + full-width masthead/main overrides
+ footer.tank-footer version stamp, F06 standby-banner media query,
F07 fmt -0 normalisation + pre-start score dashes. They live in the
generator, not the practice shell/UI sources: the shell is itself
generated from the visual mock (moeterm.css does not exist beside it)
and the footer/banner fixes are classroom-page-only.
--check regenerates in memory and hash-compares with the shipped page.
"""
import hashlib
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PRACTICE = os.path.join(HERE, "..", "..", "moeterm-unit210", "build",
                        "unit210.html")
UI_PART = os.path.join(HERE, "..", "..", "moeterm-unit210", "build",
                       "unit210-classroom-ui.js.part")
OUT = os.path.join(HERE, "..", "build", "unit210.html")


def replace_once(text, old, new, label):
    """Exact-count replacement: drift in a source fails loudly here
    instead of silently dropping a ported fix from the shipped page."""
    assert text.count(old) == 1, f"{label}: expected 1 match, got {text.count(old)}"
    return text.replace(old, new)


def generate():
    practice = open(PRACTICE, encoding="utf-8").read()
    ui = open(UI_PART, encoding="utf-8").read()

    head, rest = practice.split("<body>", 1)
    # Strip inlined valve-slider CSS between markers; link shared file.
    head = re.sub(r"/\*MT-VALVE-SLIDER-BEGIN\*/.*?/\*MT-VALVE-SLIDER-END\*/",
                  "", head, flags=re.S)
    head = head.replace(" — practice</title>", "</title>")
    # F14: shared sheet first (version-stamp styling); the page sheet
    # below overrides its 1280px cap so the work screen stays full-width.
    head = replace_once(head, "</title>\n<style>",
                        '</title>\n<link rel="stylesheet" href="moeterm.css">'
                        "\n<style>", "F14 moeterm.css link")
    head = replace_once(
        head,
        ".masthead-inner{padding:.4rem 1.2rem .35rem;display:flex;"
        "align-items:center;gap:1.1rem;flex-wrap:wrap}",
        ".masthead-inner{padding:.4rem 1.2rem .35rem;display:flex;"
        "align-items:center;gap:1.1rem;flex-wrap:wrap;max-width:none;margin:0}",
        "F14 masthead-inner override")
    head = replace_once(head, "main{width:100%;padding:",
                        "main{width:100%;max-width:none;margin:0;padding:",
                        "F14 main override")
    head = re.sub(r"/\* Mock bar[^*]*\*/\n(\.practicebar[^\n]*\n|#startBtn[^\n]*\n)+",
                  "", head)
    head = re.sub(r"^\s*\.practicebar[^\n]*\n", "", head, flags=re.M)
    head = head.replace(
        "</style>",
        "/* Classroom additions: hub link + version footer. */\n"
        ".hub-link{display:inline-block;padding:.55rem 1.1rem;margin-top:.6rem;"
        "border:2px solid var(--ink);background:var(--white);color:var(--ink);"
        "font-weight:800;text-decoration:none;border-radius:4px}\n"
        ".hub-link:hover{color:var(--red-dark);border-color:var(--red)}\n"
        ".hub-link[hidden]{display:none}\n"
        "/* F14: version stamp aligned with Units 100/110 — footer.tank-footer\n"
        "   bottom-right, .version-stamp styling from moeterm.css (loaded\n"
        "   before this sheet; main/.masthead-inner above override its\n"
        "   1280px cap so the work screen stays full-width). */\n"
        ".tank-footer{flex:0 0 auto;text-align:right;padding:0 .9rem .15rem;"
        "line-height:1}\n"
        "/* 1366x768 classroom fit: trends dominate, no pane/readout"
        " overlap when the banner is up (battery-found). */\n"
        "@media (min-width:761px){.work{grid-template-columns:340px 1fr}}\n"
        ".trend-pane{min-height:0}\n"
        ".hub-link{padding:.3rem .9rem;margin-top:.35rem;font-size:.9rem}\n"
        ".banner p{font-size:.84rem}.banner .details{font-size:.8rem}\n"
        ".readout{padding:.25rem .55rem}.readout .val{font-size:1.05rem}\n"
        ".ctl-note{padding:.22rem .6rem;font-size:.82rem}\n"
        "body[data-phase=standby] .ctl-note,body[data-phase=locked] .ctl-note,"
        "body[data-phase=finished] .ctl-note,body[data-phase=failed] .ctl-note"
        "{display:none}\n"
        "@media (max-height:820px){.banner .details{display:none}}\n"
        "@media (max-width:1450px){.unit-bar .sub{display:none}"
        ".score-box .subscores{font-size:.68rem}}\n"
        "/* F06: standby/countdown banner at classroom height squeezed both\n"
        "   trend panes to thin strips vs running. Cap the banner (scrolls\n"
        "   internally past the cap), compact banner/coaching/readouts/hub\n"
        "   link, and reserve work + trend-pane heights close to running so\n"
        "   the countdown->running shift is small. Running (banner hidden)\n"
        "   is untouched. */\n"
        "@media (min-width:761px) and (min-height:701px) and (max-height:820px){\n"
        "  main:has(> .banner:not([hidden])) .banner{max-height:7rem;"
        "overflow-y:auto;\n"
        "    padding:.3rem .7rem;margin-bottom:.35rem}\n"
        "  main:has(> .banner:not([hidden])) .banner h2{font-size:.95rem}\n"
        "  main:has(> .banner:not([hidden])) .banner p{font-size:.8rem;"
        "line-height:1.3}\n"
        "  main:has(> .banner:not([hidden])) #brakeLine{padding:.22rem .65rem;\n"
        "    margin-bottom:.35rem;font-size:.82rem}\n"
        "  main:has(> .banner:not([hidden])) .work{min-height:58dvh}\n"
        "  main:has(> .banner:not([hidden])) .trend-pane{min-height:12dvh}\n"
        "  main:has(> .banner:not([hidden])) .readout{padding:.2rem .5rem}\n"
        "  main:has(> .banner:not([hidden])) .readout .val{font-size:1rem}\n"
        "  main:has(> .banner:not([hidden])) .hub-link{padding:.22rem .7rem;\n"
        "    margin-top:.25rem;font-size:.85rem}\n"
        "}\n"
        "</style>\n"
        '<link rel="stylesheet" href="valve-slider.css">', 1)

    body = rest.split("<script>", 1)[0]
    # Drop the practice bar (round buttons / Start / Space pause copy).
    body = re.sub(r'<div class="practicebar">.*?</div>\n', "", body,
                  count=1, flags=re.S)
    body = body.replace(
        '<div class="identity-chip"><span>Practice</span>'
        '<span class="code">NOT SCORED</span></div>',
        '<div class="identity-chip"><span id="idName">Student</span>'
        '<span class="code" id="idCode">—</span></div>')
    body = body.replace('<div class="room-chip">No class board</div>',
                        '<div class="room-chip" id="roomChip">Room</div>')
    body = re.sub(
        r'<p id="connStatus"[^>]*>.*?</p>',
        '<p id="connStatus" role="status">Connecting…</p>\n'
        '  <a class="hub-link" id="hubLink" href="index.html">'
        'Return to Activities</a>',
        body, count=1, flags=re.S)
    # F14: version stamp in footer.tank-footer after </main>, as Units 100/110.
    body = replace_once(
        body, "</main>\n",
        '</main>\n<footer class="tank-footer"><span class="version-stamp" '
        'id="versionStamp" data-moeterm-version title="MoeTerm version">'
        "</span></footer>\n", "F14 tank-footer")
    # F07: fmt -0 normalisation + pre-start score dashes (classroom UI).
    ui = replace_once(
        ui, "const fmt = (v, d) => (+v).toFixed(d === undefined ? 1 : d);",
        '// Normalize "-0"/"-0.0" to "0"/"0.0" (F07 travel penalty).\n'
        "const fmt = (v, d) => { const s = (+v).toFixed(d === undefined ? 1 : d);\n"
        "  return /^-0(\\.0+)?$/.test(s) ? s.slice(1) : s; };",
        "F07 fmt -0")
    ui = replace_once(
        ui,
        '    $("scoreVal").textContent = (phase === "standby" || phase === "locked")\n'
        '      ? "—" : Math.round(sc.total);\n'
        '    $("subScores").innerHTML = "LEVEL <b>" + Math.round(sc.sL) + "</b> / 500 · TEMP <b>" +\n'
        '      Math.round(sc.sT) + "</b> / 500 · TRAVEL −" + fmt(sc.pen, 0);',
        "    // F07: before the round starts there is no score yet — dashes,\n"
        "    // not a pre-filled 500/500 next to SCORE —.\n"
        '    const preStart = phase === "standby" || phase === "locked" ||\n'
        '      phase === "countdown";\n'
        '    $("scoreVal").textContent = preStart ? "—" : Math.round(sc.total);\n'
        '    $("subScores").innerHTML = preStart\n'
        '      ? "LEVEL <b>—</b> / 500 · TEMP <b>—</b> / 500 · TRAVEL —"\n'
        '      : "LEVEL <b>" + Math.round(sc.sL) + "</b> / 500 · TEMP <b>" +\n'
        '        Math.round(sc.sT) + "</b> / 500 · TRAVEL −" + fmt(sc.pen, 0);',
        "F07 standby score dashes")
    assert "practicebar" not in body.split("masthead")[0], "practice bar remains"
    assert "window.__U210=" not in ui.replace("window.__U210T", ""), "practice hooks in UI"
    assert "Space" not in ui or "No Spacebar" in ui, "space pause copy"

    page = (head + "<body>" + body +
            '<script src="valve-slider.js"></script>\n'
            '<script src="version.js"></script>\n'
            '<script type="module">\n' + ui + "\n</script>\n</body>\n</html>\n")
    return page


def main():
    page = generate()
    digest = hashlib.sha256(page.encode()).hexdigest()
    if "--check" in sys.argv:
        try:
            current = open(OUT, encoding="utf-8").read()
        except OSError:
            print("FAIL unit210.html missing; run without --check")
            return 1
        if current == page:
            print(f"PASS unit210.html in sync sha256={digest}")
            return 0
        print("FAIL unit210.html drifted from practice shell + UI source; "
              "regenerate with verify/build_unit210_classroom.py")
        return 1
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write(page)
    print(f"wrote {OUT} {len(page)} bytes sha256={digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
