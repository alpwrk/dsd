#!/usr/bin/env python3
"""Mobile-viewport e2e checks for the DSD dashboard.

Runs against a live dsd binary (local or CI). Verifies, at phone/tablet
viewports:
  1. no horizontal page overflow on any route (doc scrollWidth <= viewport),
  2. the bundled "SF Mono" webfont actually loads (dashboard ships it),
  3. on touch viewports, text inputs compute to >= 16px (prevents iOS
     Safari focus auto-zoom, which made the page appear scaled/broken),
  4. the mobile sidebar opens from a tap and navigation works.

Env: DSD_BASE_URL (default http://127.0.0.1:18440),
     MOBILE_SHOT_DIR (default ./mobile-shots)
Exit code 0 = all checks passed.
"""
import json
import os
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

BASE = os.environ.get("DSD_BASE_URL", "http://127.0.0.1:18440")
SHOTS = os.environ.get("MOBILE_SHOT_DIR", "mobile-shots")
ROUTES = ["/", "/containers", "/appstore", "/updates", "/tailscale",
          "/infrastructure", "/terminal", "/alerts", "/users", "/settings"]

failures = []


def check(desc, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + desc + (f"  ({detail})" if detail else ""))
    if not ok:
        failures.append(desc)


def api_cookie():
    """Create the first-run admin via /api/auth/setup and return the session cookie."""
    body = json.dumps({"username": "admin", "password": "testpass123"}).encode()
    req = urllib.request.Request(BASE + "/api/auth/setup", data=body,
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            set_cookie = r.headers.get("Set-Cookie", "")
    except Exception:
        # setup already done: log in instead
        req = urllib.request.Request(BASE + "/api/auth/login", data=body,
                                     headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=10) as r:
            set_cookie = r.headers.get("Set-Cookie", "")
    for part in set_cookie.split(";"):
        part = part.strip()
        if part.startswith("dsd_session="):
            return part.split("=", 1)[1]
    raise RuntimeError("no dsd_session cookie in response")


OVERFLOW_JS = """() => {
  const vw = window.innerWidth;
  const de = document.documentElement;
  return { vw, docSW: de.scrollWidth, bodySW: document.body.scrollWidth,
           hOverflow: de.scrollWidth > vw + 1 || document.body.scrollWidth > vw + 1 };
}"""


def check_tailscale_visibility(pg, label):
    requests = []

    def status(route):
        requests.append(route.request.url)
        route.fulfill(json={"installed": False, "backend_state": "NotInstalled", "peers": []})

    pg.route("**/api/tailscale/status", status)
    pg.clock.install()
    pg.goto(BASE + "/settings")
    toggle = pg.get_by_role("switch", name="Show Tailscale")
    nav = pg.locator('aside a[href="/tailscale"]')
    check(f"{label} Tailscale visible by default", toggle.is_checked() and nav.count() == 1)
    toggle.click()
    check(f"{label} sidebar updates immediately", nav.count() == 0)
    pg.goto(BASE + "/", wait_until="networkidle")
    stats = pg.get_by_role("region", name="Quick stats")
    stats.wait_for()
    pg.clock.fast_forward(16000)
    check(f"{label} hidden after reload", pg.locator('a[href="/tailscale"]').count() == 0
          and stats.locator("a").count() == 3)
    check(f"{label} no hidden status requests", len(requests) == 1)

    pg.goto(BASE + "/tailscale", wait_until="networkidle")
    check(f"{label} direct access still loads status", len(requests) >= 2 and nav.count() == 0)
    pg.goto(BASE + "/settings")
    with pg.expect_request("**/api/tailscale/status"):
        toggle.click()
    pg.goto(BASE + "/")
    pg.get_by_text("Tailscale not installed", exact=True).wait_for()
    check(f"{label} Tailscale restored", nav.count() == 1 and stats.get_by_text("Tailnet peers").is_visible())
    with pg.expect_request("**/api/tailscale/status"):
        pg.clock.fast_forward(16000)


def main():
    os.makedirs(SHOTS, exist_ok=True)
    cookie = {"name": "dsd_session", "value": api_cookie(), "domain": "127.0.0.1",
              "path": "/", "expires": time.time() + 86400, "sameSite": "Lax"}
    if "127.0.0.1" not in BASE:
        cookie["domain"] = BASE.split("//", 1)[1].split(":")[0].split("/")[0]

    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
        viewports = [
            ("iphone390", dict(viewport={"width": 390, "height": 844}, is_mobile=True,
                               has_touch=True, device_scale_factor=2)),
            ("small360", dict(viewport={"width": 360, "height": 740}, is_mobile=True,
                              has_touch=True, device_scale_factor=2)),
            ("ipad820", dict(viewport={"width": 820, "height": 1180}, is_mobile=True,
                             has_touch=True, device_scale_factor=2)),
        ]
        for label, kw in viewports:
            ctx = browser.new_context(**kw)
            ctx.add_cookies([cookie])
            # auth_mode=always requires the per-tab unlock flag (see AuthContext)
            ctx.add_init_script("sessionStorage.setItem('dsd.unlocked','1')")
            pg = ctx.new_page()
            for route in ROUTES:
                pg.goto(BASE + route, wait_until="networkidle", timeout=30000)
                pg.wait_for_timeout(900)
                m = pg.evaluate(OVERFLOW_JS)
                name = "overview" if route == "/" else route.strip("/")
                pg.screenshot(path=os.path.join(SHOTS, f"{label}-{name}.png"))
                check(f"{label} {route} no horizontal overflow", not m["hOverflow"],
                      f"vw={m['vw']} docSW={m['docSW']} bodySW={m['bodySW']}")
            if label == "iphone390":
                # sidebar tap-drive + navigation
                pg.goto(BASE + "/", wait_until="networkidle", timeout=30000)
                pg.wait_for_timeout(900)
                pg.tap('[aria-label="Open navigation"]')
                pg.wait_for_timeout(500)
                left = pg.evaluate("document.querySelector('aside').getBoundingClientRect().left")
                check("iphone390 sidebar opens on tap", left == 0, f"aside.left={left}")
                pg.screenshot(path=os.path.join(SHOTS, "iphone390-sidebar-open.png"))
                pg.tap("text=Containers & Stacks")
                pg.wait_for_timeout(1200)
                check("iphone390 nav tap reaches /containers", pg.url.rstrip("/").endswith("/containers"), pg.url)
                check_tailscale_visibility(pg, label)
            ctx.close()

        # touch input font-size (iOS zoom guard) — fresh context shows the login page
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        pg = ctx.new_page()
        pg.goto(BASE + "/", wait_until="networkidle", timeout=30000)
        pg.wait_for_timeout(900)
        fs = pg.evaluate("""() => {
          const el = document.querySelector('#login-password') || document.querySelector('input');
          return el ? parseFloat(getComputedStyle(el).fontSize) : null;
        }""")
        check("touch input font-size >= 16px (no iOS focus zoom)", fs is not None and fs >= 16, f"fontSize={fs}px")
        pg.screenshot(path=os.path.join(SHOTS, "mobile-login.png"))

        # bundled SF Mono actually loads in the dashboard
        loaded = pg.evaluate("""async () => {
          const faces = await document.fonts.load('500 13px "SF Mono"');
          return { n: faces.length, check: document.fonts.check('500 13px "SF Mono"') };
        }""")
        check('dashboard loads bundled "SF Mono"', loaded["n"] >= 1 and loaded["check"], str(loaded))
        ctx.close()

        # desktop overview shot (source material for the site's iPad image)
        ctx = browser.new_context(viewport={"width": 1440, "height": 1000}, device_scale_factor=2)
        ctx.add_cookies([cookie])
        ctx.add_init_script("sessionStorage.setItem('dsd.unlocked','1')")
        pg = ctx.new_page()
        pg.goto(BASE + "/", wait_until="networkidle", timeout=30000)
        pg.wait_for_timeout(2000)
        pg.screenshot(path=os.path.join(SHOTS, "desktop-overview.png"))
        check_tailscale_visibility(pg, "desktop")
        ctx.close()
        browser.close()

    print(f"\n{len(failures)} failure(s)" if failures else "\nALL MOBILE CHECKS PASSED")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
