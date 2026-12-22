import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { buildMakersStageAdmin } from "../scripts/build-makers-stage-admin.mjs";
import {
  localCommentSubmission,
  localFriendSubmission,
} from "../scripts/edge-lab/local-comment-rehearsal.mjs";

const stage = "https://duanfq-admin-staging-rehearsal.edgeone.run";
const fakeDb = "https://makers-synthetic.ap-guangzhou.pg.edgeone.site";
const sq = (file) =>
  readFile(new URL("../scripts/pg-migration/" + file, import.meta.url), "utf8");
const n = "portal_migration_v1";
const api = "/api/v1/admin";
const map = {
  portal_stage_draft_status_v1: [],
  portal_stage_review_friends_list_v1: [
    "p_actor",
    "p_state",
    "p_limit",
    "p_offset",
  ],
  portal_stage_review_friend_v1: ["p_actor", "p_id", "p_state", "p_now"],
  portal_stage_review_comments_list_v1: [
    "p_actor",
    "p_state",
    "p_limit",
    "p_offset",
  ],
  portal_stage_review_comment_v1: [
    "p_actor",
    "p_id",
    "p_state",
    "p_pinned",
    "p_now",
  ],
  portal_stage_admin_login_admit_v1: ["p_now"],
  portal_stage_admin_session_issue_v1: [
    "p_digest",
    "p_csrf",
    "p_now",
    "p_expires_at",
  ],
  portal_admin_session_find_v1: ["p_digest", "p_now"],
  portal_admin_session_revoke_v1: ["p_digest"],
  portal_stage_revision_history_v1: ["p_id", "p_actor"],
  portal_stage_draft_read_v1: ["p_id", "p_actor"],
  portal_stage_new_draft_transition_v1: [
    "p_id",
    "p_expected_revision",
    "p_actor",
    "p_now",
    "p_action",
  ],
  portal_stage_draft_create_v1: [
    "p_kind",
    "p_slug",
    "p_title",
    "p_markdown",
    "p_actor",
    "p_now",
  ],
  portal_stage_draft_list_v1: ["p_kind", "p_offset", "p_limit", "p_actor"],
  portal_stage_draft_edit_v1: [
    "p_id",
    "p_expected_revision",
    "p_expected_slug",
    "p_title",
    "p_markdown",
    "p_actor",
    "p_now",
  ],
  portal_stage_restore_revision_v1: [
    "p_id",
    "p_expected_revision",
    "p_from",
    "p_actor",
    "p_now",
  ],
  portal_stage_withdraw_document_v1: [
    "p_id",
    "p_expected_revision",
    "p_actor",
    "p_now",
  ],
  portal_publish_document_v1: [
    "p_id",
    "p_expected_revision",
    "p_actor",
    "p_now",
  ],
};

test("真实 Node20 回环 HTTP、真实 PostgreSQL 会话和两篇原子发布", async (t) => {
  assert.match(process.versions.node, /^20\./);
  const pglite = process.env.PORTAL_PGLITE_MODULE;
  assert.ok(pglite);
  const { PGlite } = await import(pathToFileURL(resolve(pglite)).href);
  const pg = await PGlite.create();
  t.after(() => pg.close());
  await pg.exec(
    "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE portal_local_comment_writer NOLOGIN; CREATE ROLE portal_local_friend_writer NOLOGIN; CREATE SCHEMA " +
      n,
  );
  await pg.exec("SET search_path TO " + n + ",pg_catalog;");
  await pg.exec(await sq("postgres-v1.sql"));
  await pg.exec("RESET search_path;");
  for (const sql of [
    "makers-stage-probe-v1.sql",
    "makers-stage-synthetic-seed-v1.sql",
    "publish-rpc-v1.sql",
    "makers-publish-rpc-v1.sql",
    "makers-stage-session-v1.sql",
    "makers-stage-draft-status-v1.sql",
    "makers-stage-withdraw-v1.sql",
    "makers-stage-restore-v1.sql",
    "makers-stage-draft-edit-v1.sql",
    "makers-stage-new-draft-transition-v1.sql",
    "makers-stage-review-comments-v1.sql",
  ])
    await pg.exec(await sq(sql));
  await pg.exec(
    await readFile(
      new URL(
        "../scripts/edge-lab/portal-public-read-rehearsal.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await pg.exec(
    "GRANT USAGE ON SCHEMA " +
      n +
      " TO service_role, anon;" +
      " GRANT SELECT ON " +
      n +
      ".documents," +
      n +
      ".published," +
      n +
      ".publication_events," +
      n +
      ".audit_events TO service_role;" +
      " GRANT UPDATE(revision) ON " +
      n +
      ".documents TO service_role;" +
      " GRANT UPDATE ON " +
      n +
      ".published TO service_role;" +
      " GRANT INSERT ON " +
      n +
      ".published," +
      n +
      ".publication_events," +
      n +
      ".audit_events TO service_role;" +
      " GRANT EXECUTE ON FUNCTION public.portal_publish_document_v1(BIGINT,BIGINT,BIGINT,BIGINT)," +
      n +
      ".publish_document_v1(BIGINT,BIGINT,BIGINT,BIGINT) TO service_role;" +
      " GRANT SELECT ON " +
      n +
      ".published TO anon;" +
      " GRANT EXECUTE ON FUNCTION public.portal_public_content_read_v1(TEXT,TEXT,INTEGER,INTEGER) TO anon;",
  );
  await pg.exec(
    await readFile(
      new URL(
        "../scripts/edge-lab/portal-public-comments-read-v1.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await pg.exec(
    await readFile(
      new URL(
        "../scripts/edge-lab/portal-local-submit-comment-v1.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  for (const script of [
    "portal-approved-friends-v1.sql",
    "portal-local-friends-review-v1.sql",
  ])
    await pg.exec(
      await readFile(
        new URL("../scripts/edge-lab/" + script, import.meta.url),
        "utf8",
      ),
    );
  const projection = () =>
    pg.transaction(async (sql) => {
      await sql.exec("SET LOCAL ROLE anon");
      return (
        await sql.query(
          "SELECT * FROM public.portal_public_content_read_v1('post',NULL,10,0) UNION ALL SELECT * FROM public.portal_public_content_read_v1('moment',NULL,10,0)",
        )
      ).rows;
    });
  assert.deepEqual(await projection(), []);

  const draftRpc = "public.portal_stage_draft_status_v1()";
  for (const role of ["anon", "authenticated"]) {
    await assert.rejects(
      pg.transaction(async (sql) => {
        await sql.exec("SET LOCAL ROLE " + role);
        return sql.query("SELECT * FROM " + draftRpc);
      }),
      { code: "42501" },
    );
  }
  await pg.query(
    "INSERT INTO " +
      n +
      ".documents(id,kind,slug,title,markdown,revision,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [
      7600040,
      "post",
      "must-not-list",
      "private synthetic title",
      "private synthetic text",
      1,
      Date.now(),
    ],
  );

  const artifact = await buildMakersStageAdmin();
  const load = (rel) => import(pathToFileURL(join(artifact.out, rel)).href);
  const { createStageAdminGateway } = await load(
    "cloud-functions/api/v1/admin/[[admin]].js",
  );
  const { hashPassword, tokenDigest } = await load(
    "cloud-functions/lib/stage-admin/auth.js",
  );
  const { boundedHttpJson, HttpBodyTooLarge } = await load(
    "cloud-functions/lib/stage-admin/bounded-http-json.js",
  );
  const password = randomBytes(24).toString("base64url");
  const key = "sk_" + randomBytes(24).toString("base64url");
  const signingKey = randomBytes(32);
  const proof = createHmac("sha256", signingKey)
    .update("portal-stage-admin-v1\n" + stage)
    .digest("hex");
  const env = {
    PORTAL_STAGE_ADMIN_ENABLED: "1",
    PORTAL_STAGE_WITHDRAW_ENABLED: "1",
    PORTAL_STAGE_RESTORE_ENABLED: "1",
    PORTAL_STAGE_DRAFT_ENABLED: "1",
    PORTAL_STAGE_REVIEW_ENABLED: "1",
    PORTAL_STAGE_FRIEND_REVIEW_ENABLED: "1",
    PORTAL_STAGE_NEW_DRAFT_PUBLICATION_ENABLED: "1",
    PORTAL_STAGE_ADMIN_ORIGIN_PROOF_KEY: signingKey.toString("hex"),
    PORTAL_STAGE_ADMIN_EXPIRES_MS: String(Date.now() + 600000),
    PORTAL_STAGE_ADMIN_PASSWORD_HASH: await hashPassword(password),
    PORTAL_STAGE_DB_HOST: new URL(fakeDb).host,
    DUANFQ_PG_URL: fakeDb + "/rest/v1/",
    DUANFQ_PG_SECRET_KEY: key,
  };
  const traced = [];
  // This shim models only PostgREST transport/result encoding. It never supplies business results.
  let sessionReadUnavailable = false;
  const rpcTransport = async (url, init) => {
    const name = url.slice((fakeDb + "/rest/v1/rpc/").length);
    assert.equal(url, fakeDb + "/rest/v1/rpc/" + name);
    assert.ok(Object.hasOwn(map, name));
    assert.equal(init.headers.apikey, key);
    const args = JSON.parse(init.body);
    assert.deepEqual(Object.keys(args).sort(), [...map[name]].sort());
    traced.push(name);
    if (sessionReadUnavailable && name === "portal_admin_session_find_v1")
      return new Response(null, { status: 503 });
    try {
      const rows = await pg.transaction(async (sql) => {
        await sql.exec("SET LOCAL ROLE service_role");
        const placeholders = map[name]
          .map((x, i) => x + " => $" + (i + 1))
          .join(",");
        const call = "public." + name + "(" + placeholders + ")";
        const rowsResult =
          name === "portal_admin_session_find_v1" ||
          name === "portal_stage_draft_status_v1" ||
          name === "portal_stage_restore_revision_v1" ||
          name === "portal_stage_revision_history_v1" ||
          name === "portal_stage_draft_read_v1" ||
          name === "portal_stage_draft_edit_v1" ||
          name === "portal_stage_draft_create_v1" ||
          name === "portal_stage_review_comments_list_v1" ||
          name === "portal_stage_review_friends_list_v1" ||
          name === "portal_stage_draft_list_v1";
        const statement = rowsResult
          ? "SELECT * FROM " + call
          : "SELECT " + call + " AS value";
        return (
          await sql.query(
            statement,
            map[name].map((k) => args[k]),
          )
        ).rows;
      });
      return Response.json(
        name === "portal_admin_session_find_v1" ||
          name === "portal_stage_draft_status_v1" ||
          name === "portal_stage_restore_revision_v1" ||
          name === "portal_stage_revision_history_v1" ||
          name === "portal_stage_draft_read_v1" ||
          name === "portal_stage_draft_edit_v1" ||
          name === "portal_stage_draft_create_v1" ||
          name === "portal_stage_review_comments_list_v1" ||
          name === "portal_stage_review_friends_list_v1" ||
          name === "portal_stage_draft_list_v1"
          ? rows
          : rows[0].value,
      );
    } catch (error) {
      return Response.json({ code: error.code ?? "XX000" }, { status: 400 });
    }
  };
  let gateway = createStageAdminGateway(env, rpcTransport);
  let browserPublished;
  let browserDeleted;
  let visitor;
  let friendVisitor;
  let visitorTime = Date.now();
  const browserEnabled = process.env.PORTAL_RUN_STAGE_BROWSER === "1";
  const browserFiles = new URL("../apps/admin/dist/", import.meta.url);
  const server = createServer(async (req, res) => {
    try {
      const fixtureOrigin = "http://127.0.0.1:" + server.address().port;
      if (
        req.url?.startsWith("/api/v1/comments/") ||
        req.url === "/api/v1/friend-applications"
      ) {
        const isolatedSubmission =
          req.url === "/api/v1/friend-applications" ? friendVisitor : visitor;
        const reply = await isolatedSubmission({
          url: fixtureOrigin + req.url,
          method: req.method,
          headers: new Headers(req.headers),
          body: req,
        });
        res.writeHead(reply.status, Object.fromEntries(reply.headers));
        res.end(await reply.text());
        return;
      }
      if (
        browserEnabled &&
        req.method === "GET" &&
        req.url?.startsWith("/admin/")
      ) {
        const rel =
          req.url === "/admin/"
            ? "index.html"
            : req.url.slice("/admin/".length);
        if (
          rel !== "index.html" &&
          !/^assets\/[A-Za-z0-9_.-]+\.(?:css|js)$/.test(rel)
        ) {
          res.writeHead(404).end();
          return;
        }
        const data = await readFile(new URL(rel, browserFiles));
        res.writeHead(200, {
          "content-type": rel.endsWith(".js")
            ? "text/javascript"
            : rel.endsWith(".css")
              ? "text/css"
              : "text/html",
        });
        res.end(data);
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers(req.headers);
      // Local-only browser fixture: translate its verified loopback browser origin and
      // authenticate the isolated platform emulator; the app still enforces session + CSRF.
      if (
        browserEnabled &&
        headers.get("referer") === fixtureOrigin + "/admin/" &&
        headers.get("sec-fetch-site") === "same-origin" &&
        (!headers.get("origin") || headers.get("origin") === fixtureOrigin)
      ) {
        if (headers.has("origin")) headers.set("origin", stage);
        headers.set("x-portal-stage-expected-origin", stage);
        headers.set("x-portal-stage-origin-proof", proof);
      }
      // Cloud Functions does not provide getReader() on its original body.
      const got = await gateway({
        url: "http://makers-internal.invalid" + req.url,
        method: req.method,
        headers,
        body,
      });
      if (
        browserEnabled &&
        headers.get("referer") === fixtureOrigin + "/admin/" &&
        got.status === 204
      ) {
        if (req.url === "/api/v1/admin/content/7600110/publish")
          browserPublished = await projection();
        if (req.url === "/api/v1/admin/content/7600110/delete")
          browserDeleted = await projection();
      }
      res.writeHead(got.status, Object.fromEntries(got.headers));
      res.end(Buffer.from(await got.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const base = "http://127.0.0.1:" + server.address().port;
  const invokeVisitorSql = (role, statement, args = []) =>
    pg.transaction(async (sql) => {
      await sql.exec("SET LOCAL ROLE " + role);
      return sql.query(statement, args);
    });
  visitor = localCommentSubmission(base, {
    now: () => visitorTime,
    readJson: boundedHttpJson,
    tooLarge: HttpBodyTooLarge,
    async insertPending({ kind, nickname, text, at }) {
      return (
        await invokeVisitorSql(
          "portal_local_comment_writer",
          "SELECT public.portal_local_submit_comment_v1($1,$2,$3,$4) AS accepted",
          [kind, nickname, text, at],
        )
      ).rows[0].accepted;
    },
  });
  friendVisitor = localFriendSubmission(base, {
    now: () => visitorTime,
    readJson: boundedHttpJson,
    tooLarge: HttpBodyTooLarge,
    async insertPending({ name, url, summary, at }) {
      return (
        await invokeVisitorSql(
          "portal_local_friend_writer",
          "SELECT public.portal_local_submit_friend_v1($1,$2,$3,$4) AS accepted",
          [name, url, summary, at],
        )
      ).rows[0].accepted;
    },
  });
  const call = (path, method = "GET", body, headers = {}) =>
    fetch(base + api + path, {
      method,
      headers: {
        origin: stage,
        "x-portal-stage-expected-origin": stage,
        "x-portal-stage-origin-proof": proof,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const publish = (id, headers, revision = 1) =>
    call("/content/" + id + "/publish", "POST", { revision }, headers);
  const withdraw = (id, headers, revision = 1) =>
    call("/content/" + id + "/withdraw", "POST", { revision }, headers);
  const restore = (id, headers, revision = 3, from = 2) =>
    call("/content/" + id + "/restore", "POST", { revision, from }, headers);
  const draftStatus = "/staging/draft-status";
  assert.equal((await call(draftStatus)).status, 401);
  assert.ok(!traced.includes("portal_stage_draft_status_v1"));
  assert.equal((await publish(7600011)).status, 401);
  assert.equal((await withdraw(7600011)).status, 401);
  assert.ok(!traced.includes("portal_stage_withdraw_document_v1"));
  const signed = await call("/login", "POST", {
    username: "portal-stage-synthetic",
    password,
  });
  assert.equal(signed.status, 200);
  const pair = signed.headers.get("set-cookie").split(";")[0];
  const cookieHeader = signed.headers.get("set-cookie");
  for (const attribute of [
    /HttpOnly/i,
    /Secure/i,
    /SameSite=Strict/i,
    /Path=\//i,
  ])
    assert.match(cookieHeader, attribute);
  assert.doesNotMatch(cookieHeader, /(?:^|;)\s*Domain=/i);
  const {
    data: { csrf },
  } = await signed.json();
  const session = (
    await pg.query(
      "SELECT token_digest, administrator_id::text, csrf FROM public.portal_stage_sessions_v1",
    )
  ).rows;
  assert.deepEqual(session, [
    {
      token_digest: tokenDigest(pair.split("=")[1]),
      administrator_id: "7600001",
      csrf,
    },
  ]);
  const cookie = { cookie: pair };
  const authorized = { ...cookie, "x-csrf-token": csrf };
  assert.equal((await call("/session", "GET", undefined, cookie)).status, 200);
  const statuses = await call(draftStatus, "GET", undefined, cookie);
  assert.equal(statuses.status, 200);
  assert.equal(statuses.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await statuses.json(), {
    data: [
      {
        id: 7600011,
        kind: "post",
        slug: "portal-stage-blog-first",
        revision: 1,
        publishedRevision: null,
      },
      {
        id: 7600012,
        kind: "moment",
        slug: "portal-stage-moment-first",
        revision: 1,
        publishedRevision: null,
      },
    ],
  });
  assert.equal(
    (
      await call(draftStatus, "GET", undefined, {
        ...cookie,
        origin: "https://duanap.cn",
      })
    ).status,
    403,
  );
  const wrongMethod = await call(draftStatus, "POST", {}, authorized);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "GET");
  // Replace the gateway instance; only the same database and stored cookie retain state.
  gateway = createStageAdminGateway({ ...env }, rpcTransport);
  const refreshed = await call("/session", "GET", undefined, cookie);
  assert.equal(refreshed.status, 200);
  assert.equal((await refreshed.json()).data.csrf, csrf);
  assert.equal((await call("/session")).status, 401);
  assert.equal((await publish(7600011, cookie)).status, 403);
  sessionReadUnavailable = true;
  const beforeUnavailable = traced.filter(
    (name) => name === "portal_publish_document_v1",
  ).length;
  const beforeUnavailableResponse = await publish(7600011, authorized);
  assert.equal(beforeUnavailableResponse.status, 503);
  assert.equal(
    traced.filter((name) => name === "portal_publish_document_v1").length,
    beforeUnavailable,
  );
  sessionReadUnavailable = false;
  assert.notEqual((await publish(7600011, authorized, 2)).status, 204);
  assert.deepEqual(await projection(), []);
  for (const id of [7600011, 7600012]) {
    assert.equal((await publish(id, authorized)).status, 204);
    assert.equal((await publish(id, authorized)).status, 204);
  }
  const publishedStatuses = await call(draftStatus, "GET", undefined, cookie);
  assert.equal(publishedStatuses.status, 200);
  assert.deepEqual(
    (await publishedStatuses.json()).data.map((row) => row.publishedRevision),
    [1, 1],
  );
  const publicRows = await projection();
  assert.deepEqual(
    publicRows.map(({ id, kind, slug, revision }) => [
      id,
      kind,
      slug,
      revision,
    ]),
    [
      ["7600011", "post", "portal-stage-blog-first", "1"],
      ["7600012", "moment", "portal-stage-moment-first", "1"],
    ],
  );
  for (const table of ["publication_events", "audit_events"])
    assert.equal(
      (
        await pg.query(
          "SELECT count(*)::int AS n FROM " +
            n +
            "." +
            table +
            " WHERE action='publish'",
        )
      ).rows[0].n,
      2,
    );
  assert.equal((await withdraw(7600011, cookie)).status, 403);
  assert.equal(
    (await withdraw(7600011, { ...authorized, origin: "https://duanap.cn" }))
      .status,
    403,
  );
  assert.equal((await withdraw(7600040, authorized)).status, 404);
  assert.ok(!traced.includes("portal_stage_withdraw_document_v1"));
  assert.equal((await withdraw(7600011, authorized, 2)).status, 409);
  assert.deepEqual(await projection(), publicRows);
  gateway = createStageAdminGateway(
    { ...env, PORTAL_STAGE_WITHDRAW_ENABLED: "0" },
    rpcTransport,
  );
  assert.equal((await withdraw(7600011, authorized)).status, 404);
  gateway = createStageAdminGateway(env, rpcTransport);

  // A failed audit insert must not remove the published row or the separate publication event.
  await pg.exec(
    "ALTER TABLE " +
      n +
      ".audit_events ADD CONSTRAINT reject_withdraw_rehearsal CHECK (action <> 'withdraw')",
  );
  assert.equal((await withdraw(7600011, authorized)).status, 503);
  assert.deepEqual(await projection(), publicRows);
  const withdrawnCount = async (table) =>
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " +
          n +
          "." +
          table +
          " WHERE action='withdraw'",
      )
    ).rows[0].n;
  assert.equal(await withdrawnCount("publication_events"), 0);
  await pg.exec(
    "ALTER TABLE " +
      n +
      ".audit_events DROP CONSTRAINT reject_withdraw_rehearsal",
  );

  const duplicate = await Promise.all([
    withdraw(7600011, authorized),
    withdraw(7600011, authorized),
  ]);
  assert.deepEqual(
    duplicate.map((response) => response.status),
    [204, 204],
  );
  const withdrawnProjection = await projection();
  assert.deepEqual(
    withdrawnProjection.map((row) => row.id),
    ["7600012"],
  );
  assert.equal(await withdrawnCount("publication_events"), 1);
  assert.equal(await withdrawnCount("audit_events"), 1);
  const afterWithdrawal = await call(draftStatus, "GET", undefined, cookie);
  assert.deepEqual(
    (await afterWithdrawal.json()).data.map((row) => [
      row.revision,
      row.publishedRevision,
    ]),
    [
      [1, null],
      [1, 1],
    ],
  );
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " +
          n +
          ".revisions WHERE document_id=7600011",
      )
    ).rows[0].n,
    1,
  );
  assert.equal((await publish(7600011, authorized)).status, 204);
  assert.deepEqual(
    (await projection()).map((row) => row.id),
    ["7600011", "7600012"],
  );
  const lastPublic = await projection();
  const history = "/content/7600011/revisions";
  assert.equal((await call(history)).status, 401);
  assert.equal(
    (
      await call(history, "GET", undefined, {
        ...cookie,
        origin: "https://duanap.cn",
      })
    ).status,
    403,
  );
  assert.equal(
    (await call(history, "POST", {}, authorized)).headers.get("allow"),
    "GET",
  );
  assert.ok(!traced.includes("portal_stage_revision_history_v1"));
  // Seed revision differences in the isolated test database; no app publish shortcut.
  await pg.query(
    "UPDATE " +
      n +
      ".documents SET revision=3, title=$1, markdown=$2 WHERE id=7600011",
    ["Synthetic current blog", "Synthetic not yet published."],
  );
  await pg.query(
    "INSERT INTO " +
      n +
      ".revisions VALUES (7600011,3,'portal-stage-blog-first',$1,$2,$3), " +
      "(7600012,2,'portal-stage-moment-first','Synthetic other draft','Synthetic other body.',$3)",
    ["Synthetic current blog", "Synthetic not yet published.", Date.now()],
  );
  assert.equal((await restore(7600011, cookie)).status, 403);
  assert.equal((await restore(7600040, authorized)).status, 404);
  assert.equal((await restore(7600011, authorized, 3, 3)).status, 400);
  assert.ok(!traced.includes("portal_stage_restore_revision_v1"));
  assert.equal((await restore(7600011, authorized, 2, 1)).status, 409);
  assert.equal((await restore(7600011, authorized)).status, 404);
  await pg.query(
    "INSERT INTO " +
      n +
      ".revisions VALUES (7600011,2,'portal-stage-blog-first',$1,$2,$3)",
    ["Synthetic older blog", "Synthetic historical body.", Date.now()],
  );
  await pg.exec(
    "ALTER TABLE " +
      n +
      ".audit_events ADD CONSTRAINT reject_restore_rehearsal CHECK (action <> 'draft.restore')",
  );
  assert.equal((await restore(7600011, authorized)).status, 503);
  const draftRevision = async () =>
    (
      await pg.query(
        "SELECT revision::int AS n FROM " + n + ".documents WHERE id=7600011",
      )
    ).rows[0].n;
  assert.equal(await draftRevision(), 3);
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " +
          n +
          ".revisions WHERE document_id=7600011",
      )
    ).rows[0].n,
    3,
  );
  await pg.exec(
    "ALTER TABLE " +
      n +
      ".audit_events DROP CONSTRAINT reject_restore_rehearsal",
  );
  gateway = createStageAdminGateway(
    { ...env, PORTAL_STAGE_RESTORE_ENABLED: "0" },
    rpcTransport,
  );
  assert.equal((await restore(7600011, authorized)).status, 404);
  gateway = createStageAdminGateway(env, rpcTransport);
  const restoreRace = await Promise.all([
    restore(7600011, authorized),
    restore(7600011, authorized),
  ]);
  assert.deepEqual(
    restoreRace.map((response) => response.status).sort(),
    [200, 409],
  );
  const saved = (await restoreRace.find((response) => response.ok).json()).data;
  assert.equal(saved.revision, 4);
  assert.equal(saved.markdown, "Synthetic historical body.");
  assert.equal(saved.title, "Synthetic older blog");
  assert.equal(await draftRevision(), 4);
  const historyResponse = await call(history, "GET", undefined, cookie);
  assert.equal(historyResponse.status, 200);
  const historyRows = (await historyResponse.json()).data;
  assert.deepEqual(
    historyRows.map((row) => row.revision),
    [4, 3, 2, 1],
  );
  assert.deepEqual(
    historyRows.map((row) => row.title),
    [
      "Synthetic older blog",
      "Synthetic current blog",
      "Synthetic older blog",
      "Synthetic staging blog",
    ],
  );
  assert.ok(
    historyRows.every(
      (row) => Object.keys(row).sort().join() === "createdAt,revision,title",
    ),
  );
  assert.equal(
    (await call("/content/7600040/revisions", "GET", undefined, cookie)).status,
    404,
  );
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " +
          n +
          ".audit_events WHERE action='draft.restore'",
      )
    ).rows[0].n,
    1,
  );
  assert.deepEqual(await projection(), lastPublic);
  const draftPath = "/content/7600011";
  const editBody = {
    revision: 4,
    slug: "portal-stage-blog-first",
    title: "Synthetic draft edit",
    markdown: "Synthetic unsent edit.",
  };
  assert.equal((await call(draftPath)).status, 401);
  assert.equal(
    (
      await call(draftPath, "GET", undefined, {
        ...cookie,
        origin: "https://duanap.cn",
      })
    ).status,
    403,
  );
  assert.equal((await call(draftPath, "PATCH", editBody, cookie)).status, 403);
  assert.equal(
    (
      await call(
        draftPath,
        "PATCH",
        { ...editBody, slug: "other-draft" },
        authorized,
      )
    ).status,
    400,
  );
  assert.ok(
    !traced.includes("portal_stage_draft_read_v1") &&
      !traced.includes("portal_stage_draft_edit_v1"),
  );
  gateway = createStageAdminGateway(
    { ...env, PORTAL_STAGE_DRAFT_ENABLED: "0" },
    rpcTransport,
  );
  assert.equal((await call(draftPath, "GET", undefined, cookie)).status, 404);
  gateway = createStageAdminGateway(env, rpcTransport);
  const prior = (await (await call(draftPath, "GET", undefined, cookie)).json())
    .data;
  assert.equal(prior.revision, 4);
  assert.equal(prior.markdown, "Synthetic historical body.");
  const edited = await Promise.all([
    call(draftPath, "PATCH", editBody, authorized),
    call(draftPath, "PATCH", editBody, authorized),
  ]);
  assert.deepEqual(edited.map((reply) => reply.status).sort(), [200, 409]);
  const newDraft = (await edited.find((reply) => reply.ok).json()).data;
  assert.equal(newDraft.revision, 5);
  assert.equal(newDraft.markdown, editBody.markdown);
  const query = "/content?kind=post&page=1&limit=1";
  assert.equal((await call(query)).status, 401);
  assert.equal(
    (await call(query + "&limit=2", "GET", undefined, cookie)).status,
    400,
  );
  assert.equal(
    (
      await call(
        "/content?kind=post&page=1&look=private",
        "GET",
        undefined,
        cookie,
      )
    ).status,
    400,
  );
  const creation = {
    kind: "post",
    slug: "portal-stage-post-queue-one",
    title: "Synthetic browser new",
    markdown: "Synthetic new draft.",
  };
  assert.equal((await call("/content", "POST", creation, cookie)).status, 403);
  assert.equal(
    (
      await call(
        "/content",
        "POST",
        { ...creation, slug: "real-personal-post" },
        authorized,
      )
    ).status,
    400,
  );
  const created = await Promise.all([
    call("/content", "POST", creation, authorized),
    call("/content", "POST", creation, authorized),
  ]);
  assert.deepEqual(created.map((reply) => reply.status).sort(), [201, 409]);
  const firstNew = (await created.find((reply) => reply.ok).json()).data;
  assert.equal(firstNew.revision, 1);
  assert.equal(firstNew.id, 7600101);
  assert.deepEqual(
    (
      await (
        await call("/content/" + firstNew.id, "GET", undefined, cookie)
      ).json()
    ).data,
    firstNew,
  );
  const first = await (await call(query, "GET", undefined, cookie)).json();
  assert.deepEqual(first.pagination, { page: 1, limit: 1, hasMore: true });
  assert.deepEqual(
    first.data.map((row) => row.id),
    [firstNew.id],
  );
  assert.ok(!("markdown" in first.data[0]));
  const next = await (
    await call("/content?kind=post&page=2&limit=1", "GET", undefined, cookie)
  ).json();
  assert.deepEqual(
    next.data.map((row) => row.id),
    [7600011],
  );
  assert.equal(next.pagination.hasMore, false);
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id,
        "PATCH",
        {
          revision: 1,
          slug: firstNew.slug,
          title: "Synthetic updated new",
          markdown: "Synthetic updated.",
        },
        authorized,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " +
          n +
          ".audit_events WHERE action='draft.create'",
      )
    ).rows[0].n,
    1,
  );
  assert.deepEqual(
    (await (await call(draftPath, "GET", undefined, cookie)).json()).data,
    newDraft,
  );
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " +
          n +
          ".audit_events WHERE action='draft.update' AND subject_id=7600011",
      )
    ).rows[0].n,
    1,
  );
  assert.equal(
    (
      await pg.query(
        "SELECT markdown FROM " +
          n +
          ".revisions WHERE document_id=7600011 AND revision=5",
      )
    ).rows[0].markdown,
    editBody.markdown,
  );
  assert.deepEqual(await projection(), lastPublic);
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/publish",
        "POST",
        { revision: 2 },
        cookie,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/publish",
        "POST",
        { revision: 1 },
        authorized,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/publish",
        "POST",
        { revision: 2 },
        authorized,
      )
    ).status,
    204,
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/publish",
        "POST",
        { revision: 2 },
        authorized,
      )
    ).status,
    204,
  );
  assert.equal(
    (await projection()).filter((row) => row.id === String(firstNew.id)).length,
    1,
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/withdraw",
        "POST",
        { revision: 2 },
        authorized,
      )
    ).status,
    204,
  );
  assert.deepEqual(await projection(), lastPublic);
  assert.equal(
    (await call("/content/" + firstNew.id, "GET", undefined, cookie)).status,
    200,
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/publish",
        "POST",
        { revision: 2 },
        authorized,
      )
    ).status,
    204,
  );
  await pg.exec(
    "ALTER TABLE " +
      n +
      ".audit_events ADD CONSTRAINT reject_delete_test CHECK(action <> 'draft.delete')",
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/delete",
        "POST",
        { revision: 2 },
        authorized,
      )
    ).status,
    503,
  );
  assert.equal(
    (await projection()).filter((row) => row.id === String(firstNew.id)).length,
    1,
  );
  assert.equal(
    (await call("/content/" + firstNew.id, "GET", undefined, cookie)).status,
    200,
  );
  await pg.exec(
    "ALTER TABLE " + n + ".audit_events DROP CONSTRAINT reject_delete_test",
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/delete",
        "POST",
        { revision: 1 },
        authorized,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/delete",
        "POST",
        { revision: 2 },
        authorized,
      )
    ).status,
    204,
  );
  assert.equal(
    (
      await call(
        "/content/" + firstNew.id + "/delete",
        "POST",
        { revision: 2 },
        authorized,
      )
    ).status,
    404,
  );
  assert.deepEqual(await projection(), lastPublic);
  assert.equal(
    (await call("/content/" + firstNew.id, "GET", undefined, cookie)).status,
    404,
  );
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " +
          n +
          ".revisions WHERE document_id=" +
          firstNew.id,
      )
    ).rows[0].n,
    2,
  );
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM " +
          n +
          ".audit_events WHERE action='draft.delete'",
      )
    ).rows[0].n,
    1,
  );
  // Only existing, published synthetic topics and marked comments are available for review.
  await pg.exec(
    "INSERT INTO portal_migration_v1.comments(id,document_id,nickname,text,contact,state,created_at) " +
      "SELECT 7610000+s,7600012,'Synthetic visitor','Synthetic review '||s," +
      "'private-fixture@example.test','pending',100+s FROM generate_series(1,11) s;" +
      "INSERT INTO portal_migration_v1.comments(id,document_id,nickname,text,state,created_at) VALUES " +
      "(7610012,7600012,'Synthetic reviewer','Synthetic list control','pending',500)," +
      "(7610013,7600012,'Outside fixture','Must not be listed','pending',501)," +
      "(7610021,7600012,'Synthetic visitor','Outside id','pending',502);",
  );
  const reviewListUrl = "/interactions/comments?state=pending&page=1";
  const review = (id, headers, state = "approved", pinned = false) =>
    call("/interactions/comments/" + id, "PUT", { state, pinned }, headers);
  const visibleMomentComments = () =>
    pg.transaction(async (sql) => {
      await sql.exec("SET LOCAL ROLE anon");
      return (
        (
          await sql.query(
            "SELECT comments FROM public.portal_public_approved_comments_v1('moment','portal-stage-moment-first',20,0)",
          )
        ).rows[0]?.comments ?? []
      );
    });
  assert.equal((await call(reviewListUrl)).status, 401);
  const unchangedGateway = gateway;
  gateway = createStageAdminGateway(
    { ...env, PORTAL_STAGE_REVIEW_ENABLED: undefined },
    rpcTransport,
  );
  assert.equal(
    (await call(reviewListUrl, "GET", undefined, cookie)).status,
    404,
  );
  gateway = unchangedGateway;
  assert.deepEqual(
    await (await call("/interactions/policy", "GET", undefined, cookie)).json(),
    {
      data: {
        comments: false,
        friends: false,
        stageCommentsOnly: true,
        stageFriendsReview: true,
      },
    },
  );
  assert.equal(
    (await call(reviewListUrl + "&page=2", "GET", undefined, cookie)).status,
    400,
  );
  const rawReviewList = await pg.transaction(async (sql) => {
    await sql.exec("SET LOCAL ROLE service_role");
    return (
      await sql.query(
        "SELECT * FROM public.portal_stage_review_comments_list_v1(7600001,'pending',11,0)",
      )
    ).rows;
  });
  assert.equal(rawReviewList.length, 11);
  assert.deepEqual(Object.keys(rawReviewList[0]).sort(), [
    "id",
    "kind",
    "nickname",
    "pinned",
    "slug",
    "state",
    "text",
  ]);
  const list = await call(reviewListUrl, "GET", undefined, cookie);
  assert.equal(list.status, 200, await list.clone().text());
  assert.equal(list.headers.get("cache-control"), "private, no-store");
  const listBody = await list.json();
  assert.equal(listBody.pagination.hasMore, true);
  assert.equal(listBody.data.length, 10);
  assert.equal(listBody.data[0].id, 7610012);
  assert.doesNotMatch(
    JSON.stringify(listBody),
    /Outside fixture|private-fixture|contact/,
  );
  assert.equal(
    (
      await (
        await call(
          "/interactions/comments?state=pending&page=2",
          "GET",
          undefined,
          cookie,
        )
      ).json()
    ).data.length,
    2,
  );
  assert.deepEqual(await visibleMomentComments(), []);
  assert.equal((await review(7610001, cookie)).status, 403);
  assert.equal((await review(7610013, authorized)).status, 404);
  assert.equal((await review(7610021, authorized)).status, 404);
  assert.equal((await review(7610001, authorized, "hidden")).status, 409);
  assert.equal(
    (
      await review(7610001, {
        ...authorized,
        Origin: "https://untrusted.example",
      })
    ).status,
    403,
  );
  assert.equal((await review(7610001, authorized, "deleted")).status, 400);
  assert.deepEqual(
    (
      await Promise.all([
        review(7610001, authorized),
        review(7610001, authorized),
      ])
    ).map((x) => x.status),
    [204, 204],
  );
  assert.deepEqual(
    (await visibleMomentComments()).map((x) => x.id),
    ["7610001"],
  );
  assert.equal(
    (await review(7610001, authorized, "approved", true)).status,
    204,
  );
  assert.equal((await visibleMomentComments())[0].pinned, 1);
  assert.equal((await review(7610001, authorized, "hidden")).status, 204);
  assert.deepEqual(await visibleMomentComments(), []);
  await pg.exec(
    "ALTER TABLE portal_migration_v1.audit_events ADD CONSTRAINT reject_fixture_review CHECK (subject_id<>7610002)",
  );
  assert.equal((await review(7610002, authorized)).status, 503);
  assert.deepEqual(
    (
      await pg.query(
        "SELECT state FROM portal_migration_v1.comments WHERE id=7610002",
      )
    ).rows,
    [{ state: "pending" }],
  );
  assert.deepEqual(await visibleMomentComments(), []);
  await pg.exec(
    "ALTER TABLE portal_migration_v1.audit_events DROP CONSTRAINT reject_fixture_review",
  );
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM portal_migration_v1.audit_events WHERE subject_id=7610001 AND action LIKE 'comment:%'",
      )
    ).rows[0].n,
    3,
  );

  const visitorComment = {
    nickname: "Synthetic visitor",
    text: "Synthetic browser approval",
  };
  const momentComment = "/api/v1/comments/moment/portal-stage-moment-first";
  const blogComment = "/api/v1/comments/post/portal-stage-blog-first";
  const sendVisitor = (
    payload = visitorComment,
    pathname = momentComment,
    other = {},
  ) =>
    fetch(base + pathname, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json", ...other },
      body: JSON.stringify(payload),
    });
  assert.throws(
    () => localCommentSubmission("https://example.test", {}),
    /本机回环/,
  );
  const submitSql =
    "SELECT public.portal_local_submit_comment_v1('moment','Synthetic visitor','Synthetic forbidden',100000)";
  for (const role of ["anon", "authenticated", "service_role"]) {
    await assert.rejects(invokeVisitorSql(role, submitSql), { code: "42501" });
  }
  await assert.rejects(
    invokeVisitorSql(
      "portal_local_comment_writer",
      "SELECT contact FROM portal_migration_v1.comments",
    ),
    { code: "42501" },
  );
  await assert.rejects(
    invokeVisitorSql(
      "portal_local_comment_writer",
      "UPDATE portal_migration_v1.comments SET state='approved'",
    ),
    { code: "42501" },
  );
  assert.equal(
    (
      await sendVisitor(visitorComment, momentComment, {
        origin: "https://other.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await sendVisitor(visitorComment, momentComment, {
        "sec-fetch-site": "cross-site",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await sendVisitor(visitorComment, momentComment, {
        "content-type": "text/plain",
      })
    ).status,
    415,
  );
  assert.equal(
    (
      await sendVisitor(visitorComment, momentComment, {
        "content-encoding": "gzip",
      })
    ).status,
    415,
  );
  assert.equal(
    (await sendVisitor(visitorComment, "/api/v1/comments/post/non-fixture"))
      .status,
    404,
  );
  assert.equal(
    (await sendVisitor({ nickname: "Real person", text: "Outside fixture" }))
      .status,
    400,
  );
  assert.equal(
    (await sendVisitor({ ...visitorComment, state: "approved" })).status,
    400,
  );
  assert.equal(
    (
      await sendVisitor({
        ...visitorComment,
        contact: "non-public@example.test",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await sendVisitor({
        ...visitorComment,
        text: "Synthetic " + "a".repeat(700),
      })
    ).status,
    413,
  );
  assert.equal(
    (await sendVisitor({ ...visitorComment, text: "Synthetic text\n" })).status,
    400,
  );
  await pg.exec(
    "INSERT INTO portal_migration_v1.closed_comment_threads(document_id) VALUES (7600012)",
  );
  assert.equal((await sendVisitor()).status, 403);
  await pg.exec(
    "DELETE FROM portal_migration_v1.closed_comment_threads WHERE document_id=7600012",
  );
  const posted = await sendVisitor();
  assert.equal(posted.status, 201, await posted.clone().text());
  assert.equal(posted.headers.get("set-cookie"), null);
  assert.deepEqual(await posted.json(), { data: { state: "pending" } });
  assert.deepEqual(await visibleMomentComments(), []);
  const parallel = await Promise.all(
    Array.from({ length: 3 }, (_, i) =>
      sendVisitor({
        ...visitorComment,
        text: "Synthetic simultaneous " + i,
      }),
    ),
  );
  assert.deepEqual(
    parallel.map((response) => response.status).sort(),
    [201, 201, 429],
  );
  assert.equal(
    parallel
      .find((response) => response.status === 429)
      .headers.get("retry-after"),
    "60",
  );
  for (const i of [1, 2])
    assert.equal(
      (
        await sendVisitor(
          { ...visitorComment, text: "Synthetic blog test " + i },
          blogComment,
        )
      ).status,
      201,
    );
  assert.equal((await sendVisitor(visitorComment, blogComment)).status, 429);
  visitorTime += 60000;
  assert.equal(
    (
      await sendVisitor(
        { ...visitorComment, text: "Synthetic new window" },
        blogComment,
      )
    ).status,
    201,
  );
  const pending = (
    await pg.query(
      "SELECT id::text,state,contact,parent_id FROM portal_migration_v1.comments WHERE id BETWEEN 7610101 AND 7610120 ORDER BY id",
    )
  ).rows;
  assert.equal(pending.length, 6);
  assert.ok(
    pending.every(
      (row) =>
        row.state === "pending" &&
        row.contact === null &&
        row.parent_id === null,
    ),
  );
  assert.deepEqual(await visibleMomentComments(), []);

  const friendDraft = {
    name: "Synthetic browser friend",
    url: "https://portal-friend-browser.example.test/",
    summary: "Synthetic public after approval",
  };
  const sendFriend = (data = friendDraft, other = {}) =>
    fetch(base + "/api/v1/friend-applications", {
      method: "POST",
      headers: { origin: base, "content-type": "application/json", ...other },
      body: JSON.stringify(data),
    });
  const friendReview = (id, state, headers) =>
    call("/interactions/friends/" + id, "PUT", { state }, headers);
  const visibleFriends = async () =>
    (
      await invokeVisitorSql(
        "anon",
        "SELECT * FROM public.portal_public_approved_friends_v1(20,0)",
      )
    ).rows;
  const friendQuery = "/interactions/friends?state=pending&page=1";
  const withFriend = gateway;
  gateway = createStageAdminGateway(
    { ...env, PORTAL_STAGE_FRIEND_REVIEW_ENABLED: undefined },
    rpcTransport,
  );
  assert.equal((await call(friendQuery, "GET", undefined, cookie)).status, 404);
  gateway = withFriend;
  assert.equal((await call(friendQuery)).status, 401);
  assert.equal(
    (await sendFriend(friendDraft, { origin: "https://different.example" }))
      .status,
    403,
  );
  assert.equal(
    (await sendFriend({ ...friendDraft, url: "https://other.example/" }))
      .status,
    400,
  );
  assert.equal(
    (await sendFriend({ ...friendDraft, contact: "fixture@example.test" }))
      .status,
    400,
  );
  await assert.rejects(
    invokeVisitorSql(
      "portal_local_friend_writer",
      "UPDATE portal_migration_v1.friend_applications SET state='approved'",
    ),
    { code: "42501" },
  );
  const apply = await sendFriend();
  assert.equal(apply.status, 201, await apply.clone().text());
  assert.deepEqual(await apply.json(), { data: { state: "pending" } });
  assert.equal((await sendFriend()).status, 409);
  assert.deepEqual(await visibleFriends(), []);
  const claimed = await call(friendQuery, "GET", undefined, cookie);
  assert.equal(claimed.status, 200, await claimed.clone().text());
  const [pendingFriend] = (await claimed.json()).data;
  assert.deepEqual(pendingFriend, {
    ...friendDraft,
    state: "pending",
    id: 7620001,
  });
  assert.equal((await friendReview(7620001, "approved", cookie)).status, 403);
  assert.equal((await friendReview(7620001, "hidden", authorized)).status, 409);
  for (const id of ["canary", "other"])
    assert.equal(
      (
        await sendFriend({
          ...friendDraft,
          url: "https://portal-friend-" + id + ".example.test/",
        })
      ).status,
      201,
    );
  assert.equal(
    (
      await sendFriend({
        ...friendDraft,
        url: "https://portal-friend-limit.example.test/",
      })
    ).status,
    429,
  );
  assert.equal(
    (await friendReview(7620002, "approved", authorized)).status,
    204,
  );
  assert.equal(
    (await friendReview(7620002, "approved", authorized)).status,
    204,
  );
  assert.deepEqual(
    (await visibleFriends()).map((row) => row.url),
    ["https://portal-friend-canary.example.test/"],
  );
  assert.equal((await friendReview(7620002, "hidden", authorized)).status, 204);
  assert.deepEqual(await visibleFriends(), []);

  assert.equal(
    (await call("/logout", "POST", undefined, authorized)).status,
    204,
  );
  assert.equal((await call("/session", "GET", undefined, cookie)).status, 401);
  assert.equal(
    (
      await pg.query(
        "SELECT count(*)::int AS n FROM public.portal_stage_sessions_v1",
      )
    ).rows[0].n,
    0,
  );
  const again = await call("/login", "POST", {
    username: "portal-stage-synthetic",
    password,
  });
  assert.equal(again.status, 200);
  const expiredCookie = again.headers.get("set-cookie").split(";")[0];
  const expiredCsrf = (await again.json()).data.csrf;
  const now = Date.now();
  // Backdate this synthetic row in the in-memory database only; retain the TTL check.
  await pg.query(
    "UPDATE public.portal_stage_sessions_v1 SET issued_at=$1, expires_at=$2 WHERE token_digest=$3",
    [now - 901000, now - 1000, tokenDigest(expiredCookie.split("=")[1])],
  );
  assert.equal(
    (await call("/session", "GET", undefined, { cookie: expiredCookie }))
      .status,
    401,
  );
  assert.equal(
    (await call(draftStatus, "GET", undefined, { cookie: expiredCookie }))
      .status,
    401,
  );
  const beforeExpired = traced.filter(
    (name) => name === "portal_publish_document_v1",
  ).length;
  assert.equal(
    (
      await publish(7600011, {
        cookie: expiredCookie,
        "x-csrf-token": expiredCsrf,
      })
    ).status,
    401,
  );
  assert.equal(
    traced.filter((name) => name === "portal_publish_document_v1").length,
    beforeExpired,
  );
  assert.ok(Object.keys(map).every((name) => traced.includes(name)));
  if (browserEnabled) {
    // Allocate fixtures via normal auth; one loopback login in addition to the browser login.
    const authorizedBrowserPrep = await call("/login", "POST", {
      username: "portal-stage-synthetic",
      password,
    });
    assert.equal(authorizedBrowserPrep.status, 200);
    const prep = {
      cookie: authorizedBrowserPrep.headers.get("set-cookie").split(";")[0],
      "x-csrf-token": (await authorizedBrowserPrep.json()).data.csrf,
    };
    for (let i = 0; i < 8; i++)
      assert.equal(
        (
          await call(
            "/content",
            "POST",
            {
              kind: "post",
              slug: "portal-stage-post-browser-seed-" + i,
              title: "Synthetic page row " + i,
              markdown: "Synthetic pagination fixture.",
            },
            prep,
          )
        ).status,
        201,
      );
    assert.equal((await call("/logout", "POST", undefined, prep)).status, 204);
    await new Promise((resolve, reject) => {
      const child = spawn("python", ["-B", "tests/makers-browser-drafts.py"], {
        cwd: new URL("../", import.meta.url),
        windowsHide: true,
        stdio: ["pipe", "inherit", "inherit"],
      });
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0
          ? resolve()
          : reject(new Error("React browser fixture failed")),
      );
      child.stdin.end(JSON.stringify({ origin: base, password }));
    });
    assert.deepEqual(
      (await visibleMomentComments()).map((x) => x.id),
      ["7610101"],
    );
    assert.deepEqual(await visibleFriends(), [friendDraft]);
    const saved = await pg.query(
      "SELECT revision::int AS revision, markdown, (deleted_at IS NOT NULL) AS deleted FROM " +
        n +
        ".documents WHERE slug='portal-stage-post-browser-go'",
    );
    assert.deepEqual(saved.rows, [
      { revision: 3, markdown: "Synthetic edited from React.", deleted: true },
    ]);
    assert.deepEqual(
      await projection(),
      lastPublic.filter((row) => row.id !== "7600011"),
    );
    const restoredByBrowser = await pg.query(
      "SELECT revision::int AS revision, markdown FROM " +
        n +
        ".documents WHERE id=7600011",
    );
    assert.deepEqual(restoredByBrowser.rows, [
      { revision: 6, markdown: "Synthetic historical body." },
    ]);
    assert.equal(
      browserPublished?.find((row) => row.id === "7600110")?.markdown,
      "Synthetic edited from React.",
    );
    assert.deepEqual(browserDeleted, lastPublic);
    if (process.env.PORTAL_BROWSER_SYNTHETIC_PUBLISHED_OUT)
      await writeFile(
        process.env.PORTAL_BROWSER_SYNTHETIC_PUBLISHED_OUT,
        JSON.stringify(browserPublished),
        { flag: "wx", mode: 0o600 },
      );
    if (process.env.PORTAL_BROWSER_SYNTHETIC_DELETED_OUT)
      await writeFile(
        process.env.PORTAL_BROWSER_SYNTHETIC_DELETED_OUT,
        JSON.stringify(browserDeleted),
        { flag: "wx", mode: 0o600 },
      );
  }
  if (process.env.PORTAL_SYNTHETIC_PROJECTION_OUT)
    await writeFile(
      process.env.PORTAL_SYNTHETIC_PROJECTION_OUT,
      JSON.stringify(await projection()),
      { flag: "wx", mode: 0o600 },
    );
  if (process.env.PORTAL_SYNTHETIC_WITHDRAWN_PROJECTION_OUT)
    await writeFile(
      process.env.PORTAL_SYNTHETIC_WITHDRAWN_PROJECTION_OUT,
      JSON.stringify(withdrawnProjection),
      { flag: "wx", mode: 0o600 },
    );
});
