import assert from "node:assert/strict";
import test from "node:test";
import { sessionToken, tokenDigest } from "./auth.ts";
import {
  createMakersWebSessions,
  findSessionRpc,
  revokeSessionRpc,
} from "./makers-web-session.ts";
import { createWebSessionGate } from "./web-session.ts";

const time = 1_795_000_000_000;
const cookie = sessionToken();
const digest = tokenDigest(cookie);
const csrf = sessionToken();
const row = { administrator_id: "7", csrf, expires_at: String(time + 1000) };
const success = (data: unknown) => ({ data, error: null });
const unavailable = { message: "Makers 会话存储暂不可用" };

test("未显式启用、摘要错误或时间无效不访问仓库", async () => {
  let calls = 0;
  const client = {
    async rpc() {
      calls++;
      return success([]);
    },
  };
  const disabled = createMakersWebSessions({ client });
  await assert.rejects(disabled.findActive(digest, time), unavailable);
  await assert.rejects(disabled.revoke(digest), unavailable);
  const active = createMakersWebSessions({ client, enabled: true });
  await assert.rejects(active.findActive(cookie, time), unavailable);
  await assert.rejects(active.findActive(digest, -1), unavailable);
  await assert.rejects(active.revoke(digest + "x"), unavailable);
  assert.equal(calls, 0);
});

test("单次读取只发送摘要及服务端时间；空结果和过期都不生成会话", async () => {
  for (const [data, expected] of [
    [[row], { administratorId: 7, csrf, expiresAt: time + 1000 }],
    [[], null],
    [[{ ...row, expires_at: String(time) }], null],
  ] as const) {
    const calls: unknown[][] = [];
    const sessions = createMakersWebSessions({
      enabled: true,
      client: {
        async rpc(...args) {
          calls.push(args);
          return success(data);
        },
      },
    });
    assert.deepEqual(await sessions.findActive(digest, time), expected);
    assert.deepEqual(calls, [
      [findSessionRpc, { p_digest: digest, p_now: time }],
    ]);
  }
});

test("过滤过宽、形状异常和传输错误全部失败且不回显内容", async () => {
  for (const response of [
    { data: [row], error: { code: "503", message: csrf } },
    null,
    { data: [] },
    success(null),
    success([row, row]),
    success([null]),
    success([{ ...row, token: cookie }]),
    success([{ ...row, administrator_id: 7 }]),
    success([{ ...row, administrator_id: "9007199254740992" }]),
    success([{ ...row, csrf: "not-a-csrf" }]),
    success([{ ...row, expires_at: "1795000e6" }]),
  ]) {
    let calls = 0;
    const sessions = createMakersWebSessions({
      enabled: true,
      client: {
        async rpc() {
          calls++;
          return response;
        },
      },
    });
    await assert.rejects(sessions.findActive(digest, time), unavailable);
    assert.equal(calls, 1);
  }
  const sessions = createMakersWebSessions({
    enabled: true,
    client: {
      async rpc() {
        throw new Error(cookie);
      },
    },
  });
  await assert.rejects(sessions.findActive(digest, time), unavailable);
});

test("撤销只接受单项 true；门禁不在未获存储确认时清 Cookie", async () => {
  for (const [confirmation, expected] of [
    [[true], 204],
    [[false], 503],
    [[], 503],
    [[true, true], 503],
    [true, 503],
    [[{ revoked: true }], 503],
  ] as const) {
    const calls: unknown[][] = [];
    const sessions = createMakersWebSessions({
      enabled: true,
      client: {
        async rpc(...args) {
          calls.push(args);
          return success(args[0] === findSessionRpc ? [row] : confirmation);
        },
      },
    });
    const origin = "https://portal.example.test";
    const gate = createWebSessionGate({ origin, sessions, now: () => time });
    const result = await gate.handle(
      new Request(origin + "/api/v1/admin/logout", {
        method: "POST",
        headers: {
          origin,
          cookie: "__Host-portal_session=" + cookie,
          "x-csrf-token": csrf,
        },
      }),
    );
    assert.equal(result.status, expected);
    assert.equal(result.headers.has("set-cookie"), expected === 204);
    assert.deepEqual(calls, [
      [findSessionRpc, { p_digest: digest, p_now: time }],
      [revokeSessionRpc, { p_digest: digest }],
    ]);
    assert.ok(!(await result.text()).includes(csrf));
  }
});
