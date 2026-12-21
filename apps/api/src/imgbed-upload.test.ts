import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { createImgbedUploader, ImgbedUploadError } from "./imgbed-upload.ts";

const origin = "https://imgbed.example.test";
const endpoint = origin + "/api/upload/picgo";
const path = "/i/2026/12/p_" + "a".repeat(32) + ".png";
const url = origin + path;
const uploadToken = "fixture-upload-only";
const requestKey = "example-operation_01";
const data = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==",
  "base64",
);
const input = { data, mime: "image/png", requestKey };
const status = (code: ImgbedUploadError["code"]) => ({
  name: "ImgbedUploadError",
  code,
});

function uploadWith(fetch: typeof globalThis.fetch, optionOrigin = origin) {
  return createImgbedUploader({ origin: optionOrigin, uploadToken, fetch });
}
function reply(result: unknown) {
  return Response.json({ success: true, result });
}

test("PicGo 回环：固定 HTTPS 端点、单图 multipart、服务端 Basic 和幂等键", async () => {
  let received:
    | { url?: string; method?: string; headers: Headers; body: FormData }
    | undefined;
  const server = createServer((req, res) => {
    void (async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const headers = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
      const body = await new Response(Buffer.concat(chunks), {
        headers,
      }).formData();
      received = { url: req.url, method: req.method, headers, body };
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({ success: true, result: [url], debug: uploadToken }),
      );
    })().catch(() => res.writeHead(500).end());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    let calls = 0;
    const result = await uploadWith(async (target, init) => {
      calls++;
      assert.equal(target, endpoint);
      assert.equal(init?.redirect, "error");
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.cache, "no-store");
      assert.ok(init?.signal);
      return fetch(
        "http://127.0.0.1:" + address.port + new URL(String(target)).pathname,
        init,
      );
    })(input);
    assert.deepEqual(result, { kind: "imgbed_main", url });
    assert.equal(calls, 1);
    assert.equal(received?.url, "/api/upload/picgo");
    assert.equal(received?.method, "POST");
    assert.equal(
      received?.headers.get("authorization"),
      "Basic " + Buffer.from("api:" + uploadToken).toString("base64"),
    );
    assert.equal(received?.headers.get("idempotency-key"), requestKey);
    assert.equal(received?.headers.get("cookie"), null);
    assert.deepEqual(Array.from(received!.body.keys()), ["file"]);
    const file = received?.body.get("file");
    assert.ok(file instanceof File);
    assert.equal(file.name, "image.png");
    assert.equal(file.type, "image/png");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), data);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done, reject) =>
      server.close((err) => (err ? reject(err) : done())),
    );
  }
});

test("只读、无权限、冲突和临时异常每次只发一次，不泄露上游响应", async () => {
  for (const [http, expected] of [
    [401, "write_unavailable"],
    [403, "write_unavailable"],
    [404, "write_unavailable"],
    [405, "write_unavailable"],
    [409, "idempotency_conflict"],
    [413, "invalid_input"],
    [429, "temporary_failure"],
    [503, "temporary_failure"],
  ] as const) {
    let calls = 0;
    const upload = uploadWith(async () => {
      calls++;
      return new Response(uploadToken, { status: http });
    });
    await assert.rejects(upload(input), (error: unknown) => {
      return (
        error instanceof ImgbedUploadError &&
        error.code === expected &&
        !error.message.includes(uploadToken) &&
        !error.cause
      );
    });
    assert.equal(calls, 1);
  }
});

test("上游旧链接不改写或回退；只接收白名单内的主图链接", async () => {
  await assert.rejects(
    uploadWith(async () => reply([origin + "/api/img/older-file.png"]))(input),
    status("legacy_link"),
  );
  for (const value of [
    path,
    "//imgbed.example.test" + path,
    "http://imgbed.example.test" + path,
    "https://elsewhere.example.test" + path,
    "https://example@imgbed.example.test" + path,
    origin + ":8443" + path,
    url + "?download=1",
    url + "#fragment",
    origin + "/deprecated/.." + path,
    origin + path.replace("/i/", "/t/"),
    origin + path.replace("/12/", "/13/"),
    url.replace(".png", ".jpg"),
    url.replace("p_", "%70_"),
    url.replace("/i/", "/o/"),
    url + "\n",
  ]) {
    await assert.rejects(
      uploadWith(async () => reply([value]))(input),
      status("invalid_response"),
    );
  }
});

test("缺少永久签名结构、超大/损坏 JSON、上游错误外形均不产生引用", async () => {
  for (const result of [null, [url, url], { url }, [11], ["x".repeat(8193)]]) {
    await assert.rejects(
      uploadWith(async () => reply(result))(input),
      status("invalid_response"),
    );
  }
  for (const response of [
    new Response("garbage", {
      headers: { "content-type": "application/json" },
    }),
    new Response(JSON.stringify({ success: true, result: [url] }), {
      headers: { "content-type": "application/jsonx" },
    }),
    Response.json({ success: false, result: [url] }),
  ]) {
    await assert.rejects(
      uploadWith(async () => response)(input),
      status("invalid_response"),
    );
  }
});

test("配置、图像类型/大小和上传键不合规时不发请求", async () => {
  let attempts = 0;
  const transport: typeof fetch = async () => {
    attempts++;
    throw new Error("Unexpected request");
  };
  for (const optionOrigin of [
    "http://127.0.0.1",
    origin + "/api",
    origin + "?a=b",
    "https://name@imgbed.example.test",
  ]) {
    assert.throws(
      () => uploadWith(transport, optionOrigin),
      status("invalid_input"),
    );
  }
  for (const bad of [
    { ...input, data: new Uint8Array(0) },
    { ...input, data: new Uint8Array(5 * 1024 * 1024 + 1) },
    { ...input, mime: "image/avif" },
    { ...input, mime: "constructor" },
    { ...input, requestKey: "bad\r\nkey" },
  ]) {
    await assert.rejects(uploadWith(transport)(bad), status("invalid_input"));
  }
  assert.equal(attempts, 0);
});

test("上游超时/故障不重试；错误详细内容不向调用者传播", async () => {
  let calls = 0;
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const upload = createImgbedUploader({
      origin,
      uploadToken,
      timeoutMs: 5,
      fetch: async (_target, opts) => {
        calls++;
        return new Promise((_resolve, reject) =>
          opts?.signal?.addEventListener(
            "abort",
            () => reject(new Error(uploadToken)),
            {
              once: true,
            },
          ),
        );
      },
    });
    await assert.rejects(upload(input), status("temporary_failure"));
    assert.equal(calls, 1);
  } finally {
    clearTimeout(keepAlive);
  }
});
