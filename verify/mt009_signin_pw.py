#!/usr/bin/env python3
"""MT-009 regression: clicking Teacher Sign In on roster.html must fire a
Firebase Auth (identitytoolkit) request. Usage: mt009_signin_pw.py [url]"""
import json, sys
from playwright.sync_api import sync_playwright
url = sys.argv[1] if len(sys.argv) > 1 else "https://moeterm.stemunleashed.org/roster.html"
res = {"url": url, "auth_requests": 0, "loginError": None, "pageerrors": 0}
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page()
    pg.on("pageerror", lambda e: res.__setitem__("pageerrors", res["pageerrors"] + 1))
    pg.on("request", lambda r: res.__setitem__("auth_requests", res["auth_requests"] + 1) if "identitytoolkit.googleapis.com" in r.url else None)
    pg.goto(url, wait_until="commit", timeout=30000)
    pg.wait_for_timeout(4000)
    pg.fill("#email", "mt009-probe@example.com")
    pg.fill("#password", "dummy-password-123")
    pg.click("#loginBtn", force=True, timeout=10000)
    pg.wait_for_timeout(5000)
    el = pg.query_selector("#loginError")
    res["loginError"] = el.inner_text() if el else None
    b.close()
res["pass"] = res["auth_requests"] >= 1
print(json.dumps(res))
sys.exit(0 if res["pass"] else 1)
