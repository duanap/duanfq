import { equal } from "node:assert/strict";
import { test } from "node:test";
import { calendarMonth, fromRouteLocation, resolveLegacyLocation, safePage, toRoutePath } from "../../src/lib/routing.ts";

test("标准和旧地址保留查询参数", () => {
  equal(toRoutePath("works/polytour?release=1"), "/works/polytour/?release=1");
  equal(resolveLegacyLocation(new URL("https://example.com/#/activity/blog?tag=%E8%AE%BE%E8%AE%A1")), "/activity/blog/?tag=%E8%AE%BE%E8%AE%A1");
  equal(fromRouteLocation(new URL("https://example.com/blog/home-design/?chapter=2")), "blog/home-design?chapter=2");
  equal(resolveLegacyLocation(new URL("https://example.com/#//example.com")), null);
});
test("无效月份与页号使用稳定值", () => {
  equal(calendarMonth("2026-13", "2026-12"), "2026-12");
  equal(safePage("-1", 3, 2), 1);
  equal(safePage("99", 3, 2), 2);
  equal(safePage("99", 0, 2), 1);
});
