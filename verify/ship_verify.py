#!/usr/bin/env python3
"""Deterministic MoeTerm ship gate (2027-01-01 consolidation).

Replaces the one-off Unit 200 screenshot script that used to live
here (hard-coded ~/workspace/wt-fullship, checked no live routes --
which is how Units 210/300 could be available:true in activities.js
while /unit210.html and /unit300.html fell back to the Join page
live).

Merged deploy tree, by construction (DEPLOY-PREP.md):
  root site files  readiness.html, projector.html, functions/,
                   migrations/, firebase/, home-server/,
                   HANDOFF.md, PRE-MORTEM.md, README.md
  overlaid with    build/ minus ACTIVITY-INTERFACE.md, tests/*,
                   *.png, simulate.py, sim-results.json
so every activities.js page and its core are always included.

Usage:
  python3 -B verify/ship_verify.py
      Build the merged tree in a temp dir and verify it: every
      activities.js page + roster + index present with its real
      <title>, no excluded files, functions/readiness/projector
      present. This is the pre-push gate.
  python3 -B verify/ship_verify.py --build-merged DIR
      Build the merged tree at DIR (deploy source) and verify it.
  python3 -B verify/ship_verify.py --merged DIR --live BASE
      Verify DIR, then fetch BASE/<page> for every activities.js
      page + roster + index + version.js: served bytes must hash
      to the merged file and the live <title> must be the page's
      real title (not the Join fallback); /api/ping must answer
      ok+d1. Retries briefly for edge-cache propagation.
Exit 0 only if every check passes; prints one JSON object.
"""
import argparse
import hashlib
import json
import re
import shutil
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ROOT_SITE = ["readiness.html", "projector.html", "functions",
             "migrations", "firebase", "home-server",
             "HANDOFF.md", "PRE-MORTEM.md", "README.md"]
BUILD_EXCLUDE_FILES = {"ACTIVITY-INTERFACE.md", "simulate.py",
                       "sim-results.json"}
BUILD_EXCLUDE_DIRS = {"tests"}
JOIN_TITLE = "MoeTerm — Join the Workshop"


def activity_pages():
    text = (ROOT / "build" / "activities.js").read_text()
    pages = re.findall(r'page:\s*"([^"]+\.html)"', text)
    if len(pages) != len(set(pages)) or not pages:
        raise SystemExit(f"activities.js pages unparseable: {pages}")
    return pages


def title_of(data):
    m = re.search(r"<title>([^<]*)</title>",
                  data.decode("utf-8", "replace"), re.I)
    return m.group(1).strip() if m else None


def build_merged(dest):
    dest = Path(dest)
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    for name in ROOT_SITE:
        src = ROOT / name
        if src.is_dir():
            shutil.copytree(src, dest / name)
        elif src.exists():
            shutil.copy2(src, dest / name)
    for src in sorted((ROOT / "build").rglob("*")):
        rel = src.relative_to(ROOT / "build")
        if rel.parts[0] in BUILD_EXCLUDE_DIRS:
            continue
        if src.is_dir():
            continue
        if rel.name in BUILD_EXCLUDE_FILES or rel.suffix == ".png":
            continue
        out = dest / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, out)
    return dest


def verify_merged(merged, pages):
    failures, titles = [], {}
    for page in pages + ["roster.html", "index.html"]:
        f = merged / page
        if not f.exists():
            failures.append(f"merged missing {page}")
            continue
        titles[page] = title_of(f.read_bytes())
        local = title_of((ROOT / "build" / page).read_bytes())
        if titles[page] != local:
            failures.append(
                f"merged {page} title {titles[page]!r} != build {local!r}")
        if page != "index.html" and titles[page] == JOIN_TITLE:
            failures.append(f"merged {page} has Join fallback title")
    for required in ["functions/api/[[path]].js", "readiness.html",
                     "projector.html", "version.js", "activities.js"]:
        if not (merged / required).exists():
            failures.append(f"merged missing {required}")
    for excluded in ["ACTIVITY-INTERFACE.md", "simulate.py",
                     "sim-results.json"]:
        if (merged / excluded).exists():
            failures.append(f"merged must exclude {excluded}")
    if (merged / "tests").exists():
        failures.append("merged must exclude tests/")
    pngs = [str(p.relative_to(merged)) for p in merged.rglob("*.png")]
    if pngs:
        failures.append(f"merged must exclude PNGs: {pngs[:5]}")
    return failures, titles


def fetch(url):
    req = urllib.request.Request(
        url, headers={"Cache-Control": "no-cache",
                      "User-Agent": "moeterm-ship-verify"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.status, resp.read()


def verify_live(base, merged, pages, attempts=6):
    base = base.rstrip("/")
    checks = pages + ["roster.html", "index.html", "version.js"]
    last = []
    for attempt in range(attempts):
        failures, live_titles = [], {}
        stamp = int(time.time())
        for page in checks:
            try:
                status, data = fetch(f"{base}/{page}?ship_verify={stamp}")
            except Exception as exc:  # noqa: BLE001 - report, retry
                failures.append(f"live {page} fetch failed: {exc}")
                continue
            if status != 200:
                failures.append(f"live {page} HTTP {status}")
                continue
            want = hashlib.sha256((merged / page).read_bytes()).hexdigest()
            # Cloudflare injects its Web Analytics beacon before
            # </body> on HTML responses; strip exactly that tag
            # before hashing (everything else must match byte-for-byte).
            stripped = re.sub(
                rb'<script[^>]*static\.cloudflareinsights\.com/beacon'
                rb'[^>]*></script>\n?', b"", data)
            got = hashlib.sha256(stripped).hexdigest()
            if got != want:
                failures.append(f"live {page} served-bytes mismatch")
            if page.endswith(".html"):
                live_titles[page] = title_of(data)
                local = title_of((merged / page).read_bytes())
                if live_titles[page] != local:
                    failures.append(
                        f"live {page} title {live_titles[page]!r} "
                        f"!= real {local!r}")
                if page != "index.html" and live_titles[page] == JOIN_TITLE:
                    failures.append(f"live {page} is Join fallback")
        try:
            status, data = fetch(f"{base}/api/ping?ship_verify={stamp}")
            ping = json.loads(data)
            if status != 200 or not ping.get("ok") or not ping.get("d1"):
                failures.append(f"live /api/ping unhealthy: {ping}")
        except Exception as exc:  # noqa: BLE001
            failures.append(f"live /api/ping failed: {exc}")
        last = (failures, live_titles)
        if not failures:
            return failures, live_titles
        if attempt + 1 < attempts:
            time.sleep(10)
    return last


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--merged", help="existing merged tree to verify")
    ap.add_argument("--build-merged", help="build merged tree here")
    ap.add_argument("--live", help="live base URL to verify")
    args = ap.parse_args()
    pages = activity_pages()
    tmp = None
    if args.build_merged:
        merged = build_merged(args.build_merged)
    elif args.merged:
        merged = Path(args.merged)
    else:
        tmp = tempfile.mkdtemp(prefix="moeterm-merged-")
        merged = build_merged(Path(tmp) / "merged")
    failures, titles = verify_merged(merged, pages)
    result = {"ok": not failures, "pages": pages, "titles": titles,
              "merged_files": sum(1 for p in merged.rglob("*")
                                  if p.is_file()
                                  and ".wrangler" not in p.parts),
              "failures": failures}
    if args.live and not failures:
        live_failures, live_titles = verify_live(args.live, merged, pages)
        result["live_titles"] = live_titles
        result["failures"] += live_failures
        result["ok"] = not result["failures"]
    print(json.dumps(result, indent=1, ensure_ascii=False))
    if tmp:
        shutil.rmtree(tmp, ignore_errors=True)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
