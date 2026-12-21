import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createMakersWebSessions } from "../apps/api/src/makers-web-session.ts";

const entry = process.env.PORTAL_PGLITE_MODULE;
assert.ok(entry);
const { PGlite } = await import(pathToFileURL(resolve(entry)).href);
const file = (name) =>
  readFile(new URL("../scripts/pg-migration/" + name, import.meta.url), "utf8");
const digest = "b".repeat(64);
const csrf = "c".repeat(43);
const digest2 = "d".repeat(64);
const install = await file("makers-stage-session-v1.sql");

async function fixture(t) {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  await assert.rejects(
    pg.exec(install),
    /missing isolated staging prerequisites/,
  );
  await pg.exec(
    "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;",
  );
  await pg.exec(await file("makers-stage-probe-v1.sql"));
  await pg.exec(install);
  return pg;
}
const signature =
  "SELECT public.portal_stage_admin_session_issue_v1(p_digest=>$1,p_csrf=>$2,p_now=>$3,p_expires_at=>$4) AS issued";
const admit =
  "SELECT public.portal_stage_admin_login_admit_v1(p_now=>$1) AS admitted";

test("短期签发、既有持久会话适配器、撤销和角色边界", async (t) => {
  assert.ok(Array.from(install).length < 10000);
  assert.doesNotMatch(install, /^(BEGIN;|COMMIT;|SET ROLE |CREATE SCHEMA )/m);
  const pg = await fixture(t);
  const now = Date.now();
  const expires = now + 15 * 60000;
  for (const role of ["anon", "authenticated"]) {
    await pg.exec("SET ROLE " + role);
    try {
      for (const statement of [
        () => pg.query(signature, [digest, csrf, now, expires]),
        () =>
          pg.query("SELECT * FROM public.portal_admin_session_find_v1($1,$2)", [
            digest,
            now,
          ]),
        () =>
          pg.query("SELECT public.portal_admin_session_revoke_v1($1)", [
            digest,
          ]),
        () => pg.query(admit, [now]),
        () => pg.query("SELECT * FROM public.portal_stage_sessions_v1"),
      ])
        await assert.rejects(statement, { code: "42501" });
    } finally {
      await pg.exec("RESET ROLE");
    }
  }
  assert.equal(
    (
      await pg.query(
        "SELECT relrowsecurity AND relforcerowsecurity AS active FROM pg_class WHERE oid='public.portal_stage_sessions_v1'::regclass",
      )
    ).rows[0].active,
    true,
  );
  await pg.exec("SET ROLE service_role");
  await assert.rejects(pg.query(signature, [digest, csrf, now, now + 599999]), {
    code: "22023",
  });
  await assert.rejects(
    pg.query(signature, [digest, csrf, now, now + 1800001]),
    { code: "22023" },
  );
  await assert.rejects(
    pg.query(signature, [digest, csrf, now - 120000, expires]),
    { code: "22023" },
  );
  await assert.rejects(pg.query(signature, ["bad", csrf, now, expires]), {
    code: "22023",
  });
  assert.equal(
    (await pg.query(signature, [digest, csrf, now, expires])).rows[0].issued,
    true,
  );
  assert.equal(
    (await pg.query(signature, [digest, csrf, now, expires + 120000])).rows[0]
      .issued,
    false,
  );

  const sessions = createMakersWebSessions({
    enabled: true,
    client: {
      async rpc(name, args) {
        if (name === "portal_admin_session_find_v1")
          return {
            error: null,
            data: (
              await pg.query(
                "SELECT * FROM public.portal_admin_session_find_v1(p_digest=>$1,p_now=>$2)",
                [args.p_digest, args.p_now],
              )
            ).rows,
          };
        assert.equal(name, "portal_admin_session_revoke_v1");
        return {
          error: null,
          data: (
            await pg.query(
              "SELECT public.portal_admin_session_revoke_v1(p_digest=>$1) AS revoked",
              [args.p_digest],
            )
          ).rows.map((x) => x.revoked),
        };
      },
    },
  });
  assert.deepEqual(await sessions.findActive(digest, now), {
    administratorId: 7600001,
    expiresAt: expires,
    csrf,
  });
  assert.equal(await sessions.findActive(digest, expires), null);
  assert.equal(await sessions.findActive(digest2, now), null);
  await sessions.revoke(digest);
  await sessions.revoke(digest);
  assert.equal(await sessions.findActive(digest, now), null);
});

test("登录限流仅用数据库时间和单行原子预算，拒绝旧时间或同窗口超额", async (t) => {
  const pg = await fixture(t);
  await pg.exec("SET ROLE service_role");
  await assert.rejects(pg.query(admit, [Date.now() - 120000]), {
    code: "22023",
  });
  const now = Date.now();
  const results = await pg.query(
    "SELECT public.portal_stage_admin_login_admit_v1($1) AS admitted FROM generate_series(1,8)",
    [now],
  );
  assert.equal(results.rows.filter((x) => x.admitted).length, 5);
  assert.equal(
    (
      await pg.query(
        "SELECT attempts FROM public.portal_stage_admin_login_rate_v1",
      )
    ).rows[0].attempts,
    5,
  );
  await pg.exec(
    "UPDATE public.portal_stage_admin_login_rate_v1 SET minute_bucket=minute_bucket-1 WHERE id=1",
  );
  assert.equal((await pg.query(admit, [Date.now()])).rows[0].admitted, true);
  assert.equal(
    (
      await pg.query(
        "SELECT attempts FROM public.portal_stage_admin_login_rate_v1",
      )
    ).rows[0].attempts,
    1,
  );
});
