import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from visual import ROOT, CASES, file_set, serve_files


def main():
    files = file_set(ROOT / "dist")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROME_BIN"), args=["--mute-audio"])
        ctx = browser.new_context(locale="zh-CN", timezone_id="Asia/Shanghai", reduced_motion="reduce")
        ctx.add_init_script("""(() => {
            const BrowserAudio = window.Audio;
            window.portalTestAudio = [];
            window.Audio = new Proxy(BrowserAudio, {
              construct(target, args) {
                const instance = Reflect.construct(target, args);
                window.portalTestAudio.push(instance);
                return instance;
              }
            });
        })();""")
        page = ctx.new_page()
        errors = []
        serve_files(page, files, errors)
        for path, rule in CASES.items():
            url = "http://portal.test/" + (path + "/" if path else "")
            assert page.goto(url).status == 200
            expect(page.locator(rule).first).to_be_visible()
            page.reload()
            expect(page.locator(rule).first).to_be_visible()
        print("八页直达与刷新通过")
        page.goto("http://portal.test/#/works/polytour?release=1")
        expect(page).to_have_url("http://portal.test/works/polytour/?release=1")
        expect(page.locator("#rel1")).to_have_attribute("open", "")
        page.reload()
        expect(page.locator("#rel1")).to_have_attribute("open", "")
        page.goto("http://portal.test/#/blog/home-design?chapter=2")
        expect(page).to_have_url("http://portal.test/blog/home-design/?chapter=2")
        expect(page.locator("#ch2")).to_be_in_viewport()
        page.reload()
        expect(page.locator("#ch2")).to_be_in_viewport()
        page.goto("http://portal.test/works/polytour/?release=1")
        page.get_by_role("button", name="放大插画").click()
        expect(page.get_by_role("dialog")).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.get_by_role("dialog")).not_to_be_visible()
        print("旧链接与图册通过")
        page.goto("http://portal.test/works/?type=game")
        expect(page.locator(".work")).to_have_count(2)
        page.locator(".work").first.click()
        page.get_by_role("button", name="返回作品").click()
        expect(page).to_have_url("http://portal.test/works/?type=game")
        expect(page.locator(".work")).to_have_count(2)
        print("筛选、详情及返回通过")
        page.goto("http://portal.test/activity/moments/")
        first = page.locator(".status").first
        first.get_by_role("button", name="点赞").click()
        first.get_by_role("button", name="评论").click()
        first.get_by_role("textbox", name="评论内容").fill("仅本地验收")
        first.get_by_role("button", name="保存").click()
        expect(first.get_by_text("我 · 仅本地验收")).to_be_visible()
        page.reload()
        expect(first.get_by_role("button", name="取消点赞")).to_be_visible()
        print("朋友圈本地互动通过")
        page.goto("http://portal.test/blog/home-design/")
        page.get_by_role("button", name="调整字号").click()
        page.get_by_role("button", name="大", exact=True).click()
        expect(page.locator(".copy")).to_have_css("font-size", "20px")
        page.reload()
        expect(page.locator(".copy")).to_have_css("font-size", "20px")
        print("阅读字号保持通过")
        page.goto("http://portal.test/links/?group=2")
        expect(page.locator(".groups .current")).to_contain_text("开发资源")
        page.locator(".swap").click()
        page.get_by_role("textbox", name="站名").fill("测试站")
        page.get_by_role("textbox", name="网址").fill("https://example.com/")
        page.get_by_role("button", name="生成名片").click()
        expect(page.get_by_role("dialog")).to_contain_text("友链名片")
        print("好站分类与名片通过")
        page.goto("http://portal.test/")
        page.locator("#theme").click()
        expect(page.locator("html")).to_have_class("dark")
        page.reload()
        expect(page.locator("html")).to_have_class("dark")
        page.locator("#like").click()
        expect(page.locator("#like")).to_have_attribute("aria-pressed", "false")
        page.locator("#like").click()
        expect(page.locator("#like")).to_have_attribute("aria-pressed", "true")
        page.keyboard.press("Control+k")
        expect(page.get_by_role("dialog")).to_be_visible()
        page.get_by_role("searchbox").fill("Polytour")
        expect(page.locator("#results")).to_contain_text("Polytour")
        print("主题、小组件及搜索通过")
        page.goto("http://portal.test/")
        page.get_by_role("button", name="播放", exact=True).click()
        expect(page.get_by_role("button", name="暂停", exact=True)).to_be_visible(timeout=8000)
        page.wait_for_function("Number.isFinite(window.portalTestAudio[0].duration)")
        page.locator('.player input').evaluate("""slider => {
            slider.value = 450;
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        }""")
        page.wait_for_function("window.portalTestAudio[0].currentTime > window.portalTestAudio[0].duration * .40")
        track = page.evaluate("window.portalTestAudio[0].currentSrc")
        page.get_by_role("button", name="作品", exact=True).first.click()
        expect(page.locator("#mini")).to_be_visible()
        page.locator('nav button[data-go="动态"]').click()
        page.locator(".switch").get_by_role("link", name="博客").click()
        expect(page.locator(".postCard").first).to_be_visible()
        page.go_back()
        expect(page.locator("#mini")).to_be_visible()
        assert page.evaluate("window.portalTestAudio.length") == 1
        assert page.evaluate("window.portalTestAudio[0].currentSrc") == track
        assert page.evaluate("window.portalTestAudio[0].currentTime") > 0
        page.locator('nav button[data-go="首页"]').click()
        page.locator("#play").click()
        expect(page.locator("#play")).to_have_attribute("aria-label", "播放")
        page.get_by_role("button", name="下一首").click()
        page.wait_for_function("window.portalTestAudio[0].currentSrc.endsWith('song1.mp3')")
        assert page.evaluate("window.portalTestAudio.length") == 1
        print("音乐定位、单实例跨页与返回、暂停和切歌通过")
        assert not errors, errors
        ctx.close()
        for viewport in ({"width": 390, "height": 844}, {"width": 844, "height": 390}):
            mobile = browser.new_context(viewport=viewport, has_touch=True, locale="zh-CN")
            mp = mobile.new_page()
            issues = []
            serve_files(mp, files, issues)
            mp.goto("http://portal.test/works/polytour/")
            expect(mp.locator(".releases")).to_be_visible()
            mp.wait_for_function("!!document.querySelector('.gallery .liquid-rim')?.style.backdropFilter")
            assert mp.evaluate("document.documentElement.scrollWidth <= innerWidth")
            mp.locator('nav button[data-go="关于"]').click()
            expect(mp.locator(".aboutHero")).to_be_visible()
            assert not issues, issues
            mobile.close()
        print("手机竖横屏导航与溢出检查通过（模拟）")
        browser.close()


if __name__ == "__main__":
    main()
