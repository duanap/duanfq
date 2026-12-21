import assert from "node:assert/strict";
import test from "node:test";
import {
  createMakersPublishRepository,
  makersPublishRpc,
} from "./makers-publish.ts";

const command = {
  id: 32,
  revision: 3,
  administratorId: 7,
  now: 1_795_000_000_000,
};
const unavailable = { message: "Makers 发布暂不可用" };

test("默认禁用；参数不是安全整数时不调用已认证的 SDK", async () => {
  let calls = 0;
  const client = {
    async rpc() {
      calls++;
      return { data: [true], error: null };
    },
  };
  await assert.rejects(createMakersPublishRepository()(command), unavailable);
  await assert.rejects(
    createMakersPublishRepository({ client })(command),
    unavailable,
  );
  const publish = createMakersPublishRepository({ client, enabled: true });
  for (const bad of [
    { ...command, id: 0 },
    { ...command, revision: 1.1 },
    { ...command, administratorId: 9_007_199_254_740_992 },
    { ...command, now: -1 },
    { ...command, now: Number.NaN },
  ]) {
    await assert.rejects(publish(bad), unavailable);
  }
  assert.equal(calls, 0);
});

test("布尔结果各调用一次命名 RPC，四项参数准确", async () => {
  for (const [answer, expected] of [
    [true, "published"],
    [false, "unchanged"],
  ] as const) {
    const calls: unknown[][] = [];
    const publish = createMakersPublishRepository({
      enabled: true,
      client: {
        async rpc(...args) {
          calls.push(args);
          return { data: [answer], error: null };
        },
      },
    });
    assert.equal(await publish(command), expected);
    assert.deepEqual(calls, [
      [
        makersPublishRpc,
        {
          p_id: 32,
          p_expected_revision: 3,
          p_actor: 7,
          p_now: command.now,
        },
      ],
    ]);
  }
});

test("仅接受正式 SQL 缺失/冲突码； unknown、混合错误、异常只失败不重试", async () => {
  for (const [code, expected] of [
    ["P7101", "not_found"],
    ["P7102", "conflict"],
  ] as const) {
    let calls = 0;
    const publish = createMakersPublishRepository({
      enabled: true,
      client: {
        async rpc() {
          calls++;
          return { data: null, error: { code, message: "no echo" } };
        },
      },
    });
    assert.equal(await publish(command), expected);
    assert.equal(calls, 1);
  }
  for (const result of [
    null,
    {},
    { data: [true] },
    { data: true, error: null },
    { data: [], error: null },
    { data: [true, false], error: null },
    { data: [{ applied: true }], error: null },
    { data: ["true"], error: null },
    { data: [1], error: null },
    { data: null, error: { code: "42501", message: "no echo" } },
    { data: [true], error: { code: "P7102" } },
  ]) {
    let calls = 0;
    const publish = createMakersPublishRepository({
      enabled: true,
      client: {
        async rpc() {
          calls++;
          return result;
        },
      },
    });
    await assert.rejects(publish(command), unavailable);
    assert.equal(calls, 1);
  }
  let calls = 0;
  const publish = createMakersPublishRepository({
    enabled: true,
    client: {
      async rpc() {
        calls++;
        throw new Error("transport details");
      },
    },
  });
  await assert.rejects(publish(command), unavailable);
  assert.equal(calls, 1);
});
