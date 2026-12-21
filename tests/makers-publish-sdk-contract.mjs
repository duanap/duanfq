import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("真实 Node 20 与 Makers SDK 0.0.2：仅回环模拟 Data API 发布", async (t) => {
  assert.ok(process.env.PORTAL_MAKERS_PG_PACKAGE);
  assert.ok(process.env.PORTAL_MAKERS_PUBLISH_JS);
  const sdk = resolve(process.env.PORTAL_MAKERS_PG_PACKAGE, "dist/index.js");
  assert.equal(
    createHash("sha256")
      .update(await readFile(sdk))
      .digest("hex"),
    "386450ae43f70630cb58637b64a39cbccb891dd5e2a864d415c64557920ffdfd",
  );
  const { createClient } = await import(pathToFileURL(sdk).href);
  const { createMakersPublishRepository } = await import(
    pathToFileURL(resolve(process.env.PORTAL_MAKERS_PUBLISH_JS)).href
  );

  const key = "sk_offline_fixture";
  const requests = [];
  let status = 200;
  let response = true;
  const server = createServer(async (req, res) => {
    try {
      const buffers = [];
      for await (const bytes of req) buffers.push(Buffer.from(bytes));
      requests.push({
        path: req.url,
        method: req.method,
        parameters: JSON.parse(Buffer.concat(buffers).toString()),
        authenticated:
          req.headers.apikey === key &&
          req.headers.authorization === "Bearer " + key,
      });
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(response));
    } catch {
      res.writeHead(500).end();
    }
  });
  const originalFetch = globalThis.fetch;
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => {
    globalThis.fetch = originalFetch;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  globalThis.fetch = (url, options) => {
    assert.equal(new URL(String(url)).origin, origin, "离线测试仅允许回环");
    return originalFetch(url, { ...options, redirect: "error" });
  };
  const client = createClient(origin, key);
  const command = {
    id: 10,
    revision: 3,
    administratorId: 7,
    now: 1_795_000_000_000,
  };
  const publish = createMakersPublishRepository({ enabled: true, client });

  for (const [nextStatus, nextResult, expected] of [
    [200, true, "published"],
    [200, false, "unchanged"],
    [400, { code: "P7101" }, "not_found"],
    [409, { code: "P7102" }, "conflict"],
    [403, { code: "42501" }, null],
    [200, [true, false], null],
    [200, { applied: true }, null],
    [200, null, null],
  ]) {
    status = nextStatus;
    response = nextResult;
    const before = requests.length;
    if (expected === null) {
      await assert.rejects(publish(command), {
        message: "Makers 发布暂不可用",
      });
    } else {
      assert.equal(await publish(command), expected);
    }
    assert.equal(requests.length, before + 1);
    assert.deepEqual(requests.at(-1), {
      path: "/rest/v1/rpc/portal_publish_document_v1",
      method: "POST",
      authenticated: true,
      parameters: {
        p_id: 10,
        p_expected_revision: 3,
        p_actor: 7,
        p_now: command.now,
      },
    });
  }
});
