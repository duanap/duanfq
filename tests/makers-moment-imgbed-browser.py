"""Android 宽度 Chromium：只通过隔离回环读取同一 PNG，不访问真实域名。"""
from hashlib import sha256
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

site, imagebed, target, digest = sys.argv[1:]
assert all(urlsplit(part).hostname == "127.0.0.1" for part in [site, imagebed])
observations = []
with sync_playwright() as runner:
    browser = runner.chromium.launch(args=["--mute-audio"])
    session = browser.new_context(viewport={"width": 390, "height": 844})
    try:
        def only_local(route):
            if route.request.url == target:
                headers = route.request.all_headers()
                assert "cookie" not in headers and "authorization" not in headers
                response = session.request.get(imagebed + urlsplit(target).path.lstrip("/"))
                body = response.body()
                assert response.status == 200
                assert response.headers["content-type"].lower().startswith("image/png")
                assert sha256(body).hexdigest() == digest
                if "content-length" in response.headers:
                    assert int(response.headers["content-length"]) == len(body)
                observations.append(len(body))
                route.fulfill(status=200, content_type="image/png", body=body)
            elif route.request.url.startswith(site+"/"):
                route.continue_()
            else:
                route.abort()
        session.route("**/*", only_local)
        page = session.new_page()
        page.set_default_timeout(8000)
        page.goto(site + "/activity/moments/portal-stage-moment-first/")
        image = page.locator(".photos img")
        expect(image).to_have_count(1)
        expect(image).to_have_attribute("src", target)
        page.wait_for_function("document.querySelector('.photos img')?.naturalWidth === 1")
        assert observations
    finally:
        session.close()
        browser.close()
