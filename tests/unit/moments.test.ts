import assert from "node:assert/strict";
import test from "node:test";
import { selectPublishedMoments } from "../../src/lib/published-moments.ts";
import type { Moment } from "../../src/types/content.ts";

const first: Moment = {
  id: "m1",
  title: "第一",
  text: "原文一",
  date: "2026-12-18",
  tags: ["生活"],
  photos: ["scene0"],
  likes: 42,
};
const second: Moment = {
  id: "m2",
  title: "第二",
  text: "原文二",
  date: "2026-12-14",
  tags: ["生活"],
  photos: [],
  likes: 12,
};

test("未配置快照时保留原有动态与演示计数", () => {
  assert.deepEqual(selectPublishedMoments(null, [first, second]), [
    first,
    second,
  ]);
});

test("配置快照后排除撤回日期正文，按日期插入新动态且保留旧顺序", () => {
  const open = {
    id: "latest",
    title: "新",
    text: "新动态",
    date: "2026-12-21",
    tags: ["生活"],
    photos: [],
    cover: "",
    revision: 1,
  };
  const middle = { ...open, id: "between", title: "中", date: "2026-12-15" };
  const result = selectPublishedMoments(
    {
      format: 1,
      managed: ["m1", "latest", "between"],
      moments: [open, middle],
    },
    [second],
    ["m1", "m2"],
  );
  assert.deepEqual(
    result.map((item) => item.id),
    ["latest", "between", "m2"],
  );
  assert.ok(result.every((item) => item.likes === 0));
  assert.ok(result.every((item) => item.text !== first.text));
});

test("朋友圈照片只接受静态素材标识或服务器图片标识，拒绝结构化外链", () => {
  const external = {
    kind: "imgbed_main",
    url:
      "https://imgbed.example.invalid/i/2026/12/p_" +
      "a".repeat(32) +
      ".png",
  };
  const photo = "server-image-" + "b".repeat(64);
  const real = {
    ...first,
    id: "fixture-photo",
    revision: 2,
    photos: [photo, "scene0"],
    cover: photo,
  };
  const snapshot = { format: 1, managed: [real.id], moments: [real] };
  const showed = selectPublishedMoments(snapshot, [])[0];
  assert.deepEqual(showed.photos, [photo, "scene0"]);
  assert.equal(showed.cover, photo);
  assert.throws(
    () =>
      selectPublishedMoments(
        { ...snapshot, moments: [{ ...real, photos: [external] }] },
        [],
      ),
    /公开快照结构/,
  );
  assert.throws(
    () =>
      selectPublishedMoments(
        { ...snapshot, moments: [{ ...real, cover: external }] },
        [],
      ),
    /公开快照结构/,
  );
});
