import assert from "node:assert/strict";
import { test } from "node:test";
import { worksAuthorProjection } from "../scripts/works-author-projection.mjs";

const authors = [
  {
    slug: "withdrawn",
    name: "removed author work",
    changelog: [{ title: "removed author release", description: "old body" }],
  },
  {
    slug: "kept",
    name: "old managed work",
    changelog: [
      { title: "managed older", description: "old managed body" },
      { title: "independent author release", description: "still public" },
    ],
  },
  {
    slug: "fallback",
    name: "independent author work",
    changelog: [{ title: "fallback old update", description: "independent" }],
  },
];

test("未启用快照时保留原作品次序、原日志和数字定位", () => {
  const data = worksAuthorProjection(authors, null);
  assert.deepEqual(
    data.projects.map((work) => [work.slug, work.sort]),
    [
      ["withdrawn", 1],
      ["kept", 2],
      ["fallback", 3],
    ],
  );
  assert.deepEqual(
    data.changelogs.map((log) => [log.id, log.legacyNumber]),
    [
      ["withdrawn-update-1", 1],
      ["kept-update-1", 1],
      ["kept-update-2", 2],
      ["fallback-update-1", 1],
    ],
  );
});

test("受管作品原稿、撤下作品整组及受管日志不进入 Vite 输入；保留独立日志", () => {
  const result = worksAuthorProjection(authors, {
    managedProjects: ["withdrawn", "kept"],
    managedChangelogs: ["kept-update-1"],
    projects: [{ slug: "kept", visible: true }],
  });
  assert.deepEqual(
    result.projects.map((work) => [work.slug, work.sort]),
    [["fallback", 3]],
  );
  assert.deepEqual(
    result.changelogs.map((log) => [log.id, log.legacyNumber]),
    [
      ["kept-update-2", 2],
      ["fallback-update-1", 1],
    ],
  );
  const transformed = JSON.stringify(result);
  for (const forbidden of [
    "removed author work",
    "removed author release",
    "old managed work",
    "old managed body",
  ]) {
    assert.ok(!transformed.includes(forbidden), forbidden);
  }
});
