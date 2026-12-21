import assert from "node:assert/strict";
import test from "node:test";
import { createCloudPublicEntry } from "./edge-cloud-public-entry.ts";

const request = new Request(
  "https://portal.example.invalid/api/v1/content?kind=post",
);
const dummy = "synthetic-not-a-secret";
const allowed = "https://staging.example.invalid/v1";

test("绑定缺少或不使用 HTTPS 时拒绝读取，不创建客户连接", async () => {
  let calls = 0;
  const entry = createCloudPublicEntry(
    () => {
      calls++;
      throw new Error();
    },
    () => "test-id",
  );
  for (const endpoint of [
    null,
    "http://example.invalid/",
    "https://user:pass@example.invalid/",
    "https://example.invalid/?token=should-not-read",
  ]) {
    const res = await entry({
      request,
      env: { DUANFQ_PG_URL: endpoint, DUANFQ_PG_SECRET_KEY: dummy },
    });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(calls, 0);
    assert.doesNotMatch(await res.text(), /example\.invalid|should-not-read/);
  }
});

test("从服务端上下文每次取回对应的绑定，配置不会变成公开响应", async () => {
  const keys: string[] = [];
  const entry = createCloudPublicEntry(
    (endpoint, secret) => {
      assert.equal(endpoint, allowed);
      keys.push(secret);
      return { rpc: async () => ({ data: [], error: null }) };
    },
    () => "test-id",
  );
  for (const suffix of ["one", "two"]) {
    const res = await entry({
      request,
      env: { DUANFQ_PG_URL: allowed, DUANFQ_PG_SECRET_KEY: dummy + suffix },
    });
    assert.equal(res.status, 200);
    assert.doesNotMatch(await res.text(), /synthetic|example\.invalid/);
  }
  assert.deepEqual(keys, [dummy + "one", dummy + "two"]);
});
