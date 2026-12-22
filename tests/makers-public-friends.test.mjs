import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createCloudPublicEntry } from "../apps/api/src/edge-cloud-public-entry.ts";
import { makersPublicFriendsRpc } from "../apps/api/src/makers-public-friends.ts";

const path = "/api/v1/friends";
const origin = "https://synthetic.example.test";

test("独立匿名友链只列已审核 HTTPS 卡片，源表、隐私和写入不可用", async (t) => {
  const module = process.env.PORTAL_PGLITE_MODULE;
  assert.ok(module);
  const { PGlite } = await import(pathToFileURL(resolve(module)).href);
  const pg = await PGlite.create();
  t.after(() => pg.close());
  await pg.exec(
    "CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA portal_migration_v1;" +
      "SET search_path=portal_migration_v1,pg_catalog",
  );
  for (const sql of [
    "pg-migration/postgres-v1.sql",
    "edge-lab/portal-approved-friends-v1.sql",
  ]) {
    await pg.exec(
      await readFile(new URL("../scripts/" + sql, import.meta.url), "utf8"),
    );
  }
  await pg.exec(
    "RESET search_path; INSERT INTO portal_migration_v1.friend_applications" +
      "(id,url,name,summary,contact,state,created_at) VALUES " +
      "(1,'https://one.example.test/','First old','Old','old@example.test','approved',10)," +
      "(2,'https://two.example.test/','Second','Summary','hidden@example.test','hidden',20)," +
      "(3,'https://two.example.test/','Second newest','Updated','private@example.test','approved',30)," +
      "(4,'https://three.example.test/','Not reviewed','Private','secret@example.test','pending',40)," +
      "(5,'https://four.example.test/','Removed','Hidden row','secret@example.test','hidden',50)," +
      "(6,'javascript:void(0)','Unsafe protocol','Do not display',NULL,'approved',60)," +
      "(7,'https://user@name.example.test/','Contains user','Do not display',NULL,'approved',70)," +
      "(8,'https://server.internal/','Private network name','Do not display',NULL,'approved',80);",
  );
  const anon = (statement, args = []) =>
    pg.transaction(async (tx) => {
      await tx.exec("SET LOCAL ROLE anon");
      return tx.query(statement, args);
    });
  let privileged = 0;
  const factory = () => {
    privileged++;
    throw new Error("should not use content service");
  };
  const disabled = createCloudPublicEntry(factory, () => "friend-test");
  const request = (route, init) => ({
    request: new Request(origin + route, init),
    env: {
      DUANFQ_PG_URL: "https://database.invalid",
      DUANFQ_PG_SECRET_KEY: "fixture-secret",
    },
  });
  assert.equal((await disabled(request(path))).status, 404);
  const enabled = createCloudPublicEntry(factory, () => "friend-test", {
    anonymousFriends: {
      async rpc(name, values) {
        assert.equal(name, makersPublicFriendsRpc);
        return {
          error: null,
          data: (
            await anon(
              "SELECT * FROM public.portal_public_approved_friends_v1($1,$2)",
              [values.p_limit, values.p_offset],
            )
          ).rows,
        };
      },
    },
  });
  const first = await enabled(request(path + "?page=1&limit=1"));
  assert.equal(first.headers.get("cache-control"), "private, no-store");
  const body = await first.json();
  assert.deepEqual(body, {
    data: [
      {
        name: "Second newest",
        summary: "Updated",
        url: "https://two.example.test/",
      },
    ],
    pagination: { page: 1, limit: 1, hasMore: true },
    canApply: false,
  });
  const next = await (await enabled(request(path + "?page=2&limit=1"))).json();
  assert.deepEqual(
    next.data.map((item) => item.name),
    ["First old"],
  );
  assert.equal(next.pagination.hasMore, false);
  await pg.query(
    "UPDATE portal_migration_v1.friend_applications SET state='hidden' WHERE url='https://two.example.test/'",
  );
  const after = await (await enabled(request(path))).json();
  assert.deepEqual(
    after.data.map((item) => item.name),
    ["First old"],
  );
  for (const query of [
    "?page=0",
    "?limit=31",
    "?page=1&page=2",
    "?state=pending",
  ])
    assert.equal((await enabled(request(path + query))).status, 400);
  assert.equal((await enabled(request(path, { method: "POST" }))).status, 405);
  assert.equal(
    (await enabled(request("/api/v1/friend-applications", { method: "POST" })))
      .status,
    404,
  );
  assert.equal(privileged, 0);
  await assert.rejects(
    anon("SELECT contact FROM portal_migration_v1.friend_applications"),
    { code: "42501" },
  );
  await assert.rejects(
    anon("SELECT contact FROM public.portal_approved_friends_v1"),
    { code: "42703" },
  );
  assert.equal(
    (
      await pg.query(
        "SELECT has_table_privilege('anon','public.portal_approved_friends_v1','UPDATE') AS allowed",
      )
    ).rows[0].allowed,
    false,
  );
});
