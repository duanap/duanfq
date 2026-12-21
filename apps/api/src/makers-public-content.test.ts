import assert from "node:assert/strict";
import test from "node:test";
import { makeEdgePublicContent } from "./edge-public-content.ts";
import {
  makersPublicContent,
  publicContentRpc,
} from "./makers-public-content.ts";
import type { MakersPublicClient } from "./makers-public-content.ts";

const row = {
  id: "1",
  kind: "post",
  slug: "hello",
  title: "作品",
  markdown: "已经发布",
  revision: "1",
  published_at: "1771222222542",
};
const root = "http://127.0.0.1/api/v1/content";

test("SDK 边界使用参数 RPC，保持数字与签名，异常时不会访问别的源或重复请求", async () => {
  const queries: unknown[] = [];
  let result: Awaited<ReturnType<MakersPublicClient["rpc"]>> = {
    data: [row],
    error: null,
  };
  const client: MakersPublicClient = {
    async rpc(name, args) {
      queries.push({ name, args });
      return result;
    },
  };
  const edge = makeEdgePublicContent(
    makersPublicContent(client),
    () => "lab-1",
  );
  const list = await edge(new Request(root + "?kind=post&page=2&limit=3"));
  assert.deepEqual(await list.json(), {
    data: [
      {
        id: 1,
        kind: "post",
        slug: "hello",
        title: "作品",
        markdown: "已经发布",
        revision: 1,
        publishedAt: 1771222222542,
      },
    ],
    pagination: { page: 2, limit: 3, hasMore: false },
  });
  assert.deepEqual(queries, [
    {
      name: publicContentRpc,
      args: { p_kind: "post", p_slug: null, p_limit: 4, p_offset: 3 },
    },
  ]);
  assert.equal((await edge(new Request(root + "/post/hello"))).status, 200);
  assert.equal((await edge(new Request(root + "/post/missing"))).status, 500);
  result = { data: [], error: null };
  assert.equal((await edge(new Request(root + "/post/missing"))).status, 404);
  result = { data: [{ ...row, id: "9007199254740992" }], error: null };
  assert.equal((await edge(new Request(root + "/post/hello"))).status, 500);
  result = { data: null, error: { code: "DATABASE_STORAGE_FULL" } };
  const blocked = await edge(new Request(root + "?kind=post"));
  assert.equal(blocked.status, 500);
  assert.equal(blocked.headers.get("Cache-Control"), "no-store");
  assert.doesNotMatch(await blocked.text(), /DATABASE_STORAGE_FULL/);
  assert.equal(queries.length, 6);
});
