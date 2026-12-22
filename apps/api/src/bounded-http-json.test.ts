import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { boundedHttpJson, HttpBodyTooLarge } from "./bounded-http-json.ts";

function runtime(
  body: unknown,
  declared: string | null = null,
  more: object = {},
) {
  const headers = new Headers();
  if (declared !== null) headers.set("content-length", declared);
  return { body, headers, ...more } as Request;
}
const ascii = '{"revision":1}';
const parsed = { revision: 1 };

test("bounded JSON handles web and Node streams, raw bytes, and strings", async () => {
  const native = new Request("http://localhost/", {
    method: "POST",
    body: ascii,
  });
  for (const request of [
    native,
    runtime(ascii),
    runtime(Buffer.from(ascii)),
    runtime(new TextEncoder().encode(ascii).buffer),
    runtime(
      Readable.from([
        Buffer.from(ascii.slice(0, 5)),
        Buffer.from(ascii.slice(5)),
      ]),
    ),
  ])
    assert.deepEqual(await boundedHttpJson(request, 1024), parsed);
});
test("bounded JSON rejects oversized and malformed payloads and cancels Web streams", async () => {
  for (const body of [
    "x".repeat(1025),
    Buffer.alloc(1025),
    Readable.from([Buffer.alloc(600), Buffer.alloc(425)]),
  ])
    await assert.rejects(
      boundedHttpJson(runtime(body), 1024),
      HttpBodyTooLarge,
    );
  let cancelled = false;
  const streaming = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(1025));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    boundedHttpJson(runtime(streaming), 1024),
    HttpBodyTooLarge,
  );
  assert.ok(cancelled);
  await assert.rejects(boundedHttpJson(runtime(Buffer.from([255])), 1024));
});
test("fallback raw body method requires a matching small identity length", async () => {
  let called = 0;
  const raw = {
    async arrayBuffer() {
      called++;
      return new TextEncoder().encode(ascii).buffer;
    },
  };
  assert.deepEqual(
    await boundedHttpJson(
      runtime({ native: 1 }, String(ascii.length), raw),
      1024,
    ),
    parsed,
  );
  await assert.rejects(boundedHttpJson(runtime({}, null, raw), 1024));
  await assert.rejects(
    boundedHttpJson(runtime({}, "1025", raw), 1024),
    HttpBodyTooLarge,
  );
  await assert.rejects(
    boundedHttpJson(
      runtime({}, String(ascii.length), {
        ...raw,
        headers: new Headers({
          "content-length": String(ascii.length),
          "content-encoding": "gzip",
        }),
      }),
      1024,
    ),
  );
  assert.equal(called, 1);
  await assert.rejects(boundedHttpJson(runtime({}, "1", raw), 1024));
  assert.equal(called, 2);
});
