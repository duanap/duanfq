import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { createCloudPublicEntry } from "../apps/api/src/edge-cloud-public-entry.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));
const py = process.env.PORTAL_TEST_PYTHON || "python";
const post = "portal-stage-blog-first";
const moment = "portal-stage-moment-first";
const base = "/api/v1/comments/";
const mime = {
  html: "text/html",
  js: "application/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  avif: "image/avif",
  webp: "image/webp",
};

async function run(args) {
  const child = spawn(py, args, {
    cwd: repo,
    shell: false,
    env: { ...process.env, PYTHONUTF8: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const status = await new Promise((yes, no) => {
    child.on("error", no);
    child.on("close", yes);
  });
  assert.equal(status, 0, output);
  return output;
}

test(
  "真实严格 Astro 预览同源读取 PostgreSQL 已审核评论，浏览器不发送凭据或写操作",
  {
    skip: process.env.PORTAL_RUN_COMMENTS_BROWSER !== "1",
    timeout: 120000,
  },
  async (t) => {
    const module = process.env.PORTAL_PGLITE_MODULE;
    assert.ok(module);
    const { PGlite } = await import(pathToFileURL(resolve(module)).href);
    const pg = await PGlite.create();
    const temp = await mkdtemp(join(tmpdir(), "portal-public-comments-"));
    t.after(async () => {
      await pg.close();
      await rm(temp, { recursive: true, force: true });
    });
    await pg.exec(
      "CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA portal_migration_v1",
    );
    await pg.exec("SET search_path=portal_migration_v1,pg_catalog");
    for (const name of [
      "pg-migration/postgres-v1.sql",
      "edge-lab/portal-public-comments-read-v1.sql",
      "edge-lab/portal-approved-friends-v1.sql",
    ]) {
      await pg.exec(await readFile(join(repo, "scripts", name), "utf8"));
    }
    const stamp = Date.parse("2026-12-22T08:00:00.000Z");
    for (const values of [
      [
        7600011,
        "post",
        post,
        "Synthetic staging blog",
        "Synthetic blog body v1.",
        stamp,
      ],
      [
        7600012,
        "moment",
        moment,
        "Synthetic staging moment",
        "Synthetic moment body v1.",
        stamp,
      ],
    ]) {
      await pg.query(
        "INSERT INTO documents(id,kind,slug,title,markdown,updated_at) VALUES ($1,$2,$3,$4,$5,$6)",
        values,
      );
    }
    await pg.exec(
      "INSERT INTO published SELECT id,kind,slug,title,markdown,revision,updated_at FROM documents;" +
        "INSERT INTO comments(id,document_id,nickname,text,contact,state,pinned,administrator,created_at) " +
        "SELECT s,7600011,'合成访客','公开第 '||s||' 条','non-public@example.test','approved',0,0,100+s FROM generate_series(1,21) s;" +
        "INSERT INTO comments(id,document_id,nickname,text,contact,state,pinned,administrator,created_at) VALUES " +
        "(22,7600011,'内部夹具','绝不展示待审正文','private@example.test','pending',1,0,200)," +
        "(23,7600011,'合成访客','<strong>纯文本检查</strong>',NULL,'approved',1,0,201)," +
        "(24,7600012,'内部夹具','隐藏的动态评论',NULL,'hidden',0,0,300); RESET search_path;",
    );
    await pg.exec(
      "INSERT INTO portal_migration_v1.friend_applications (id,url,name,summary,contact,state,created_at)" +
        " SELECT s,'https://friend-'||s||'.example.test/','合成友链 '||s,'公开简介 '||s," +
        " 'non-public@example.test','approved',s FROM generate_series(1,21) s;" +
        "INSERT INTO portal_migration_v1.friend_applications (id,url,name,summary,contact,state,created_at)" +
        " VALUES (22,'https://pending.example.test/','待审不公开','不可公开','pending@example.test','pending',22);",
    );
    const projection = (
      await pg.query(
        "SELECT document_id::text id,kind,slug,title,markdown,revision,published_at::text " +
          "FROM portal_migration_v1.published ORDER BY document_id",
      )
    ).rows;
    const fixture = join(temp, "projection.json");
    await writeFile(fixture, JSON.stringify(projection));
    const releaseId = "postgres-published-synthetic-comments-" + Date.now();
    const buildOut = await run([
      "scripts/rehearse_web_staging.py",
      "--node",
      process.execPath,
      "--release-id",
      releaseId,
      "--published-projection",
      fixture,
      "--read-only-comments",
      "--read-only-friends",
    ]);
    const receipt = JSON.parse(buildOut.trim().split(/\r?\n/).at(-1));
    assert.equal(receipt.previewOnly, true);
    assert.equal(receipt.deploymentId, null);
    const site = resolve(receipt.site);
    assert.equal(site, resolve(repo, "test-results", releaseId, "site"));

    let privilegedCalls = 0;
    const entry = createCloudPublicEntry(
      () => {
        privilegedCalls++;
        throw new Error("unexpected administrator factory");
      },
      () => "browser-fixture",
      {
        anonymousFriends: {
          async rpc(name, args) {
            assert.equal(name, "portal_public_approved_friends_v1");
            const result = await pg.transaction(async (tx) => {
              await tx.exec("SET LOCAL ROLE anon");
              return tx.query(
                "SELECT * FROM public.portal_public_approved_friends_v1($1,$2)",
                [args.p_limit, args.p_offset],
              );
            });
            return { error: null, data: result.rows };
          },
        },
        anonymousComments: {
          rpc(_name, args) {
            return pg.transaction(async (sql) => {
              await sql.exec("SET LOCAL ROLE anon");
              const result = await sql.query(
                "SELECT * FROM public.portal_public_approved_comments_v1($1,$2,$3,$4)",
                [args.p_kind, args.p_slug, args.p_limit, args.p_offset],
              );
              return { data: result.rows, error: null };
            });
          },
        },
      },
    );
    const observed = [];
    let error;
    const server = createServer(async (incoming, outgoing) => {
      try {
        const url = new URL(incoming.url, "http://127.0.0.1");
        if (url.pathname.startsWith("/api/")) {
          observed.push([
            incoming.method,
            url.pathname + url.search,
            !!incoming.headers.cookie,
            !!incoming.headers.authorization,
          ]);
          const result = await entry({
            request: new Request(url, {
              method: incoming.method,
              headers: incoming.headers,
            }),
          });
          outgoing.writeHead(result.status, Object.fromEntries(result.headers));
          outgoing.end(await result.text());
          return;
        }
        const file = resolve(
          site,
          "." + url.pathname + (url.pathname.endsWith("/") ? "index.html" : ""),
        );
        if (!file.startsWith(site + sep)) {
          outgoing.writeHead(404).end();
          return;
        }
        const body = await readFile(file).catch((err) => {
          if (err.code === "ENOENT" || err.code === "EISDIR") return null;
          throw err;
        });
        if (!body) {
          outgoing.writeHead(404).end();
          return;
        }
        outgoing.writeHead(200, {
          "Content-Type":
            mime[file.split(".").at(-1)] ?? "application/octet-stream",
        });
        outgoing.end(body);
      } catch (err) {
        error = err;
        outgoing.writeHead(500).end();
      }
    });
    t.after(
      () =>
        new Promise((close) => {
          server.close(close);
          server.closeAllConnections();
        }),
    );
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const origin = "http://127.0.0.1:" + server.address().port;

    const browser = join(temp, "browser.py");
    await writeFile(
      browser,
      await readFile(join(repo, "tests", "makers-public-comments-browser.py")),
    );
    await run([browser, origin, post, moment]);
    assert.equal(error, undefined);
    assert.equal(privilegedCalls, 0);
    assert.deepEqual(observed, [
      ["GET", base + "post/" + post + "?page=1", false, false],
      ["GET", base + "post/" + post + "?page=2", false, false],
      ["GET", base + "moment/" + moment + "?page=1", false, false],
      ["GET", "/api/v1/friends?page=1", false, false],
      ["GET", "/api/v1/friends?page=2", false, false],
    ]);
    t.diagnostic("真实严格候选文件数：" + receipt.fileCount);
  },
);
