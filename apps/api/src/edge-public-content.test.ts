import assert from "node:assert/strict";
import test from "node:test";
import { makeApp } from "./app.ts";
import { openStore } from "./db.ts";
import { makeEdgePublicContent } from "./edge-public-content.ts";
import type { PublicContentSource } from "./public-content.ts";

const base = "http://127.0.0.1";
const path = "/api/v1/content";
const synthetic = (slug: string, suffix = "已公开") => ({
  slug,
  kind: "post" as const,
  title: slug,
  markdown: suffix,
});

test("真实 SQLite：既有 Fastify 和 Web 标准适配器公开列表、顺序与分页一致", async () => {
  const store = openStore(":memory:");
  const app = await makeApp({ store, origin: base });
  const id = store.createFirstAdmin("synthetic-editor", "unused");
  try {
    for (const [slug, time] of [
      ["earlier", 30],
      ["same-a", 40],
      ["same-b", 40],
    ] as const) {
      const doc = store.createDraft(synthetic(slug), id, 10);
      store.publish(doc.id, doc.revision, id, time);
    }
    const old = store.createDraft(synthetic("draft-update"), id, 11);
    store.publish(old.id, old.revision, id, 20);
    store.updateDraft(
      old.id,
      old.revision,
      synthetic("draft-update", "PRIVATE_UNPUBLISHED"),
      id,
      50,
    );
    const hidden = store.createDraft(
      synthetic("hidden", "PRIVATE_WITHDRAWN"),
      id,
      55,
    );
    store.publish(hidden.id, hidden.revision, id, 60);
    store.withdraw(hidden.id, hidden.revision, id, 61);

    const source: PublicContentSource = {
      publicList: async (...args) => store.publicList(...args),
      publicDetail: async (...args) => store.publicDetail(...args),
    };
    const edge = makeEdgePublicContent(source, () => "test-id");
    for (const suffix of [
      "?kind=post",
      "?kind=post&page=2&limit=2",
      "/post/draft-update",
    ]) {
      const url = path + suffix;
      const left = await app.inject({ url });
      const right = await edge(new Request(base + url));
      assert.equal(left.statusCode, 200);
      assert.equal(right.status, left.statusCode);
      assert.deepEqual(await right.json(), left.json());
      assert.doesNotMatch(left.body, /PRIVATE_/);
    }

    const first = await edge(new Request(base + path + "?kind=post&limit=2"));
    const page = (await first.json()) as {
      data: { slug: string }[];
      pagination: unknown;
    };
    assert.deepEqual(
      page.data.map((row) => row.slug),
      ["same-b", "same-a"],
    );
    assert.deepEqual(page.pagination, { page: 1, limit: 2, hasMore: true });

    for (const [suffix, status] of [
      ["/post/hidden", 404],
      ["?kind=post&limit=51", 400],
      ["?kind=post&page=1&page=2", 400],
      ["?kind=post&include=draft", 400],
      ["/post/%2F", 400],
    ] as const) {
      const url = path + suffix;
      assert.equal((await app.inject({ url })).statusCode, status, url);
      assert.equal((await edge(new Request(base + url))).status, status, url);
    }
  } finally {
    await app.close();
    store.close();
  }
});

test("异步读取错误只公开统一错误；后台与提交操作不由 Web 公开读取适配器处理", async () => {
  let calls = 0;
  const source: PublicContentSource = {
    publicList: async () => {
      calls++;
      throw new Error("PRIVATE_PROVIDER_ERROR");
    },
    publicDetail: async () => {
      calls++;
      throw new Error("PRIVATE_PROVIDER_ERROR");
    },
  };
  const edge = makeEdgePublicContent(source, () => "safe-id");
  assert.equal(
    (await edge(new Request(base + "/api/v1/admin/login"))).status,
    404,
  );
  const rejected = await edge(
    new Request(base + path + "?kind=post", { method: "POST" }),
  );
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get("Allow"), "GET");
  assert.equal(calls, 0);
  const unavailable = await edge(new Request(base + path + "?kind=post"));
  assert.equal(unavailable.status, 500);
  assert.equal(unavailable.headers.get("Cache-Control"), "no-store");
  assert.equal(calls, 1);
  assert.doesNotMatch(await unavailable.text(), /PRIVATE_PROVIDER_ERROR/);
});
