import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  access,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { hashPassword } from "../apps/api/src/auth.ts";
import { createCloudStageAdminEntry } from "../apps/api/src/edge-cloud-stage-admin.ts";
import { createVerifiedImgbedUploader } from "../apps/api/src/imgbed-upload.ts";
import { sanitizeImage } from "../apps/api/src/media.ts";
import {
  makersManagedStageDraftEditSql,
  makersManagedStageSql,
  makersManagedStageWithdrawSql,
} from "../scripts/pg-migration/makers-stage-managed-schema.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const sql = (name) =>
  readFile(join(root, "scripts", "pg-migration", name), "utf8");
const publicPng = /^\/i\/20\d{2}\/(?:0[1-9]|1[0-2])\/p_[a-f0-9]{32}\.png$/;
const moment = "/activity/moments/portal-stage-moment-first/";
const stage = "https://duanfq-admin-staging-rehearsal.edgeone.run";
const fixtureHost = "https://imgbed-fixture.example.invalid";
const fields = new Map([
  ["portal_stage_admin_login_admit_v1", ["p_now"]],
  [
    "portal_stage_admin_session_issue_v1",
    ["p_csrf", "p_digest", "p_expires_at", "p_now"],
  ],
  ["portal_admin_session_find_v1", ["p_digest", "p_now"]],
  ["portal_admin_session_revoke_v1", ["p_digest"]],
  ["portal_stage_draft_read_v1", ["p_id", "p_actor"]],
  [
    "portal_stage_draft_edit_v1",
    [
      "p_actor",
      "p_expected_revision",
      "p_expected_slug",
      "p_id",
      "p_markdown",
      "p_now",
      "p_title",
    ],
  ],
  [
    "portal_publish_document_v1",
    ["p_id", "p_expected_revision", "p_actor", "p_now"],
  ],
  [
    "portal_stage_withdraw_document_v1",
    ["p_id", "p_expected_revision", "p_actor", "p_now"],
  ],
]);
const rowsRpc = new Set([
  "portal_admin_session_find_v1",
  "portal_stage_draft_read_v1",
  "portal_stage_draft_edit_v1",
]);
const digest = (value) => createHash("sha256").update(value).digest("hex");

async function command(args, options = {}) {
  const { code = 0, parse = true } = options;
  // Node event loop must remain available for the browser's own loopback requests.
  const { spawn } = await import("node:child_process");
  const out = await new Promise((yes, no) => {
    const task = spawn(
      process.env.PORTAL_TEST_PYTHON ?? "python",
      ["-B", ...args],
      {
        cwd: root,
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, PYTHONUTF8: "1" },
      },
    );
    let stdout = "",
      stderr = "";
    task.stdout.on("data", (part) => {
      stdout += part;
    });
    task.stderr.on("data", (part) => {
      stderr += part;
    });
    task.once("error", no);
    task.once("close", (exit) => yes({ stdout, stderr, exit }));
  });
  assert.equal(out.exit, code, out.stdout + out.stderr);
  return parse ? JSON.parse(out.stdout.trim().split(/\r?\n/).at(-1)) : out;
}
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

test(
  "真实图床回环同一 PNG 经真实 CMS、PostgreSQL、Astro、撤回与回滚",
  {
    timeout: 155000,
    skip: !process.env.PORTAL_IMG_FIXTURE_CONNECT,
  },
  async (t) => {
    assert.equal(process.env.PORTAL_IMG_FIXTURE_ORIGIN, fixtureHost);
    const loopback = new URL(process.env.PORTAL_IMG_FIXTURE_CONNECT);
    assert.match(loopback.href, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/$/);
    const sharp = createRequire(
      new URL("../apps/api/package.json", import.meta.url),
    )("sharp");
    const input = await sharp({
      create: {
        width: 1,
        height: 1,
        channels: 4,
        background: { r: 87, g: 151, b: 113, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const clean = await sanitizeImage(input, "image/png");
    assert.deepEqual([clean.width, clean.height], [1, 1]);
    const bytes = clean.data;
    const sent = [];
    const request = async (target, init) => {
      const url = new URL(target);
      assert.equal(url.origin, fixtureHost);
      const header = new Headers(init?.headers);
      assert.equal(header.has("cookie"), false);
      const post =
        init?.method === "POST" && url.pathname === "/api/upload/picgo";
      const get = init?.method === "GET" && publicPng.test(url.pathname);
      assert.ok(post || get);
      assert.equal(header.has("authorization"), post);
      assert.equal(header.has("idempotency-key"), post);
      const reply = await fetch(new URL(url.pathname, loopback), init);
      sent.push([init.method, reply.status]);
      return reply;
    };
    const ref = await createVerifiedImgbedUploader({
      origin: fixtureHost,
      uploadToken: process.env.PORTAL_IMG_FIXTURE_UPLOAD,
      fetch: request,
      timeoutMs: 10000,
    })({
      data: bytes,
      mime: "image/png",
      requestKey: "portal-synthetic-original-0001",
    });
    assert.deepEqual(sent, [
      ["POST", 200],
      ["GET", 200],
    ]);
    assert.equal(ref.kind, "imgbed_main");
    assert.match(new URL(ref.url).pathname, publicPng);
    const temp = await mkdtemp(
      join(await realpath(tmpdir()), "portal-png-cms-"),
    );
    t.after(async () => {
      const path = await realpath(temp);
      assert.equal(dirname(path), await realpath(tmpdir()));
      assert.match(basename(path), /^portal-png-cms-/);
      await rm(path, { recursive: true, force: true });
    });
    const imageFile = join(temp, "verified.png"),
      mediaReceipt = join(temp, "verified.json");
    const reader = await fetch(new URL(new URL(ref.url).pathname, loopback));
    assert.equal(reader.status, 200);
    assert.match(reader.headers.get("content-type"), /^image\/png/);
    const stored = Buffer.from(await reader.arrayBuffer());
    assert.deepEqual(stored, bytes);
    assert.equal(
      Number(reader.headers.get("content-length") ?? stored.length),
      bytes.length,
    );
    await writeFile(imageFile, stored);
    await writeFile(
      mediaReceipt,
      JSON.stringify({
        format: 1,
        ...ref,
        bytes: stored.length,
        mime: "image/png",
        sha256: digest(stored),
      }),
    );

    const module = process.env.PORTAL_PGLITE_MODULE;
    assert.ok(module);
    const { PGlite } = await import(pathToFileURL(resolve(module)).href);
    const pg = await PGlite.create();
    t.after(() => pg.close());
    await pg.exec(
      "CREATE ROLE service_role BYPASSRLS; CREATE ROLE anon; CREATE ROLE authenticated;",
    );
    await pg.exec(await sql("makers-stage-probe-v1.sql"));
    const schema = makersManagedStageSql();
    for (const statement of [
      schema.install,
      schema.seed,
      await sql("makers-stage-session-v1.sql"),
      makersManagedStageDraftEditSql(),
      makersManagedStageWithdrawSql(),
    ])
      await pg.exec(statement);
    const runSql = (role, statement, args = []) =>
      pg.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE " + role);
        return tx.query(statement, args);
      });
    const password = randomBytes(24).toString("base64url");
    const admin = createCloudStageAdminEntry({
      enabled: true,
      origin: stage,
      passwordHash: await hashPassword(password),
      loginUntil: Date.now() + 600000,
      enableSyntheticWithdrawal: true,
      enableSyntheticDraft: true,
      client: {
        async rpc(name, args) {
          assert.ok(fields.has(name));
          const ordered = fields.get(name);
          assert.deepEqual(Object.keys(args).sort(), [...ordered].sort());
          const call =
            "public." +
            name +
            "(" +
            ordered.map((key, i) => key + " => $" + (i + 1)).join(",") +
            ")";
          const wantRows = rowsRpc.has(name);
          try {
            const result = await runSql(
              "service_role",
              wantRows
                ? "SELECT * FROM " + call
                : "SELECT " + call + " AS value",
              ordered.map((key) => args[key]),
            );
            return {
              error: null,
              data: wantRows ? result.rows : [result.rows[0].value],
            };
          } catch (error) {
            return { error: { code: error.code }, data: null };
          }
        },
      },
    });

    let visibleSite;
    const server = createServer(async (incoming, outgoing) => {
      try {
        if (incoming.url.startsWith("/api/v1/admin/")) {
          const chunks = [];
          for await (const chunk of incoming) chunks.push(chunk);
          const result = await admin(
            new Request(stage + incoming.url, {
              method: incoming.method,
              headers: incoming.headers,
              ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
            }),
          );
          outgoing
            .writeHead(result.status, Object.fromEntries(result.headers))
            .end(await result.text());
          return;
        }
        if (!visibleSite) {
          outgoing.writeHead(404).end();
          return;
        }
        const pathname = new URL(incoming.url, "http://127.0.0.1").pathname;
        const file = resolve(
          visibleSite,
          "." + pathname + (pathname.endsWith("/") ? "index.html" : ""),
        );
        if (!file.startsWith(visibleSite + sep)) {
          outgoing.writeHead(404).end();
          return;
        }
        let body;
        try {
          body = await readFile(file);
        } catch (error) {
          if (error.code === "ENOENT" || error.code === "EISDIR") {
            outgoing.writeHead(404).end();
            return;
          }
          throw error;
        }
        const mime = {
          html: "text/html; charset=utf-8",
          js: "application/javascript",
          css: "text/css",
          svg: "image/svg+xml",
          png: "image/png",
          webp: "image/webp",
          avif: "image/avif",
          xml: "application/xml",
        };
        outgoing
          .writeHead(200, {
            "Content-Type":
              mime[file.split(".").at(-1)] ?? "application/octet-stream",
          })
          .end(body);
      } catch {
        outgoing.writeHead(500).end();
      }
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    t.after(
      () =>
        new Promise((done) => {
          server.close(done);
          server.closeAllConnections();
        }),
    );
    const base = "http://127.0.0.1:" + server.address().port;
    const call = (path, method = "GET", data, extra = {}) =>
      fetch(base + "/api/v1/admin" + path, {
        method,
        headers: {
          origin: stage,
          "content-type": "application/json",
          ...extra,
        },
        body: data === undefined ? undefined : JSON.stringify(data),
      });
    const check = async (response, expected) =>
      assert.equal(response.status, expected, await response.clone().text());
    const login = await call("/login", "POST", {
      username: "portal-stage-synthetic",
      password,
    });
    await check(login, 200);
    const state = (await login.json()).data;
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const auth = { cookie, "x-csrf-token": state.csrf };
    const doc = "/content/7600012";
    const draft = {
      slug: "portal-stage-moment-first",
      title: "Synthetic staging moment",
      markdown: "Synthetic moment preview PNG " + ref.url,
      revision: 1,
    };
    await check(await call(doc, "PATCH", draft, { cookie }), 403);
    const edit = await call(doc, "PATCH", draft, auth);
    await check(edit, 200);
    assert.equal((await edit.json()).data.revision, 2);
    const loaded = await call(doc, "GET", undefined, auth);
    await check(loaded, 200);
    assert.equal((await loaded.json()).data.markdown, draft.markdown);

    const observed = () =>
      runSql(
        "service_role",
        "SELECT * FROM public.portal_public_content_read_v1('post',NULL,10,0) UNION ALL SELECT * FROM public.portal_public_content_read_v1('moment',NULL,10,0)",
      ).then((data) => data.rows);
    assert.deepEqual(await observed(), []);
    await check(
      await call("/content/7600011/publish", "POST", { revision: 1 }, auth),
      204,
    );
    await check(
      await call(doc + "/publish", "POST", { revision: 2 }, auth),
      204,
    );
    const primaryRows = await observed();
    assert.equal(
      primaryRows.find((row) => row.id === "7600012").markdown,
      draft.markdown,
    );
    assert.equal(primaryRows.length, 2);
    // Keep the existing preview ID prefix, but not a deep Windows path ending past 260 chars.
    const nonce = Date.now().toString(36);
    async function compile(suffix, state, prior) {
      const id = "postgres-published-synthetic-png-" + nonce + "-" + suffix;
      const projection = join(temp, suffix + ".json");
      await writeFile(projection, JSON.stringify(await observed()));
      const data = await command([
        "scripts/rehearse_web_staging.py",
        "--node",
        process.execPath,
        "--release-id",
        id,
        "--published-projection",
        projection,
        "--projection-state",
        state,
        "--verified-moment-receipt",
        mediaReceipt,
        "--verified-moment-png",
        imageFile,
        ...(prior ? ["--previous", dirname(prior.site)] : []),
      ]);
      assert.equal(data.deploymentId, null);
      const receipt = await readJson(
        join(dirname(data.site), "candidate-receipt.json"),
      );
      return { ...data, id, receipt };
    }
    const first = await compile("on", "moment-imgbed-published");
    assert.deepEqual(first.receipt.mediaReferences.permanent, [ref.url]);
    visibleSite = first.site;
    const publicMoment = await fetch(base + moment);
    assert.equal(publicMoment.status, 200);
    assert.ok((await publicMoment.text()).includes(ref.url));
    await command(
      [
        "tests/makers-moment-imgbed-browser.py",
        base,
        loopback.href,
        ref.url,
        digest(bytes),
      ],
      { parse: false },
    );

    await check(
      await call(doc + "/withdraw", "POST", { revision: 2 }, auth),
      204,
    );
    assert.equal((await observed()).length, 1);
    assert.ok(!JSON.stringify(await observed()).includes(ref.url));
    const withdrawn = await compile("off", "moment-imgbed-withdrawn", first);
    assert.deepEqual(withdrawn.receipt.mediaReferences.permanent, []);
    visibleSite = withdrawn.site;
    assert.equal((await fetch(base + moment)).status, 404);
    assert.ok(
      !(await (await fetch(base + "/activity/moments/")).text()).includes(
        ref.url,
      ),
    );
    assert.ok(
      !(await (await fetch(base + "/sitemap.xml")).text()).includes(moment),
    );

    const arc = join(root, "test-results", "pa-" + nonce);
    await command(["deploy/portal_release_archive.py", "init", "--root", arc]);
    for (const rel of [first, withdrawn])
      await command([
        "scripts/record_local_release.py",
        "archive",
        "--candidate",
        dirname(rel.site),
        "--root",
        arc,
      ]);
    const policy = join(temp, "withdrawals.json");
    await writeFile(
      policy,
      JSON.stringify({
        format: 1,
        blocked_content_sha256: [first.receipt.candidate.contentRevision],
      }),
    );
    const refused = join(temp, "refused");
    const reject = await command(
      [
        "deploy/portal_release_archive.py",
        "restore-candidate",
        "--root",
        arc,
        "--id",
        first.id,
        "--output",
        refused,
        "--withdrawals",
        policy,
      ],
      { code: 1, parse: false },
    );
    assert.match(reject.stderr, /隐私撤回/);
    await assert.rejects(access(refused), { code: "ENOENT" });
    const recovered = join(temp, "recovered");
    const roll = await command([
      "deploy/portal_release_archive.py",
      "restore-candidate",
      "--root",
      arc,
      "--id",
      withdrawn.id,
      "--output",
      recovered,
      "--withdrawals",
      policy,
    ]);
    assert.equal(roll.onlineSwitchAuthorized, false);
    visibleSite = join(recovered, "site");
    assert.equal((await fetch(base + moment)).status, 404);

    await check(
      await call(doc + "/publish", "POST", { revision: 2 }, auth),
      204,
    );
    assert.equal(
      (await observed()).find((row) => row.id === "7600012").markdown,
      draft.markdown,
    );
    const restored = await compile(
      "back",
      "moment-imgbed-published",
      withdrawn,
    );
    assert.deepEqual(restored.receipt.mediaReferences.permanent, [ref.url]);
    visibleSite = restored.site;
    assert.ok((await (await fetch(base + moment)).text()).includes(ref.url));
    await command(
      [
        "tests/makers-moment-imgbed-browser.py",
        base,
        loopback.href,
        ref.url,
        digest(bytes),
      ],
      { parse: false },
    );
    await check(await call("/logout", "POST", undefined, auth), 204);
    t.diagnostic(
      "PNG bytes=" +
        bytes.length +
        " sha256=" +
        digest(bytes) +
        " publicFiles=" +
        [first.fileCount, withdrawn.fileCount, restored.fileCount].join("/"),
    );
  },
);
