import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { buildMakersStageAdmin } from "../scripts/build-makers-stage-admin.mjs";
import { localReaction } from "../scripts/edge-lab/local-reaction-rehearsal.mjs";

const fixture = "/api/v1/reactions/moment/portal-stage-moment-first";
const sql = (rel) =>
  readFile(new URL("../scripts/" + rel, import.meta.url), "utf8");
const webpage = `<!doctype html><meta charset="utf-8">
<button id="like">点赞</button><button id="undo">取消点赞</button>
<p id="result" role="status"></p>
<script>
const endpoint = "${fixture}";
async function change(active) {
  const input = typeof active !== "boolean" ? {} : {
    method: "PUT", headers: {"Content-Type":"application/json"}, body: JSON.stringify({active})
  };
  const response = await fetch(endpoint, input);
  if (!response.ok) throw new Error("Unexpected " + response.status);
  const { data } = await response.json();
  document.querySelector("#result").textContent = data.count + ":" + data.active;
  return data;
}
document.querySelector("#like").onclick = () => void change(true);
document.querySelector("#undo").onclick = () => void change(false);
void change();
</script>`;

test(
  "本机真实 PostgreSQL 的无登录访客点赞，角色隔离、重复写入及重启恢复",
  { timeout: 60000 },
  async (t) => {
    assert.match(process.versions.node, /^20\./);
    const module = process.env.PORTAL_PGLITE_MODULE;
    assert.ok(module);
    const { PGlite } = await import(pathToFileURL(resolve(module)).href);
    const dir = await mkdtemp(join(tmpdir(), "portal-local-likes-"));
    const data = join(dir, "db");
    let pg = await PGlite.create(data);
    t.after(async () => {
      await pg.close();
      await rm(dir, { recursive: true, force: true });
    });
    await pg.exec(
      "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; " +
        "CREATE ROLE portal_local_reaction_actor NOLOGIN; CREATE SCHEMA portal_migration_v1;" +
        "SET search_path=portal_migration_v1,pg_catalog",
    );
    await pg.exec(await sql("pg-migration/postgres-v1.sql"));
    await pg.exec("RESET search_path");
    await pg.exec(await sql("pg-migration/makers-stage-probe-v1.sql"));
    await pg.exec(await sql("edge-lab/portal-local-reaction-v1.sql"));
    await pg.exec(
      "INSERT INTO portal_migration_v1.documents(id,kind,slug,title,markdown,updated_at) " +
        "VALUES(7600012,'moment','portal-stage-moment-first','Synthetic moment','Synthetic body',10);" +
        "INSERT INTO portal_migration_v1.published SELECT id,kind,slug,title,markdown,revision,updated_at " +
        "FROM portal_migration_v1.documents;",
    );
    const withRole = (role, statement, args = []) =>
      pg.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE " + role);
        return tx.query(statement, args);
      });
    const readMutation =
      "SELECT * FROM public.portal_local_reaction_v1($1,$2,$3)";
    for (const role of ["anon", "authenticated", "service_role"]) {
      await assert.rejects(
        withRole(role, readMutation, ["a".repeat(64), true, 11]),
        { code: "42501" },
      );
    }
    await assert.rejects(
      withRole(
        "portal_local_reaction_actor",
        "SELECT * FROM portal_migration_v1.reactions",
      ),
      { code: "42501" },
    );
    await assert.rejects(
      withRole(
        "portal_local_reaction_actor",
        "INSERT INTO portal_migration_v1.reactions VALUES (7600012,'arbitrary',12)",
      ),
      { code: "42501" },
    );

    const artifact = await buildMakersStageAdmin();
    t.after(() => rm(artifact.out, { recursive: true, force: true }));
    assert.ok(
      artifact.files.every(
        (file) =>
          !/reaction-rehearsal|local-reaction|^cloud-functions\/api\/v1\/reactions/.test(
            file.path,
          ),
      ),
    );
    const { boundedHttpJson, HttpBodyTooLarge } = await import(
      pathToFileURL(
        join(
          artifact.out,
          "cloud-functions/lib/stage-admin/bounded-http-json.js",
        ),
      ).href
    );
    const signingKey = randomBytes(32);
    let handler;
    const server = createServer(async (request, response) => {
      try {
        if (request.url === "/" && request.method === "GET") {
          response
            .writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            })
            .end(webpage);
          return;
        }
        const result = await handler({
          url: origin + request.url,
          method: request.method,
          headers: new Headers(request.headers),
          body: request,
        });
        response
          .writeHead(result.status, Object.fromEntries(result.headers))
          .end(await result.text());
      } catch {
        response.writeHead(500).end();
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
    const origin = "http://127.0.0.1:" + server.address().port;
    const settings = {
      signingKey,
      readJson: boundedHttpJson,
      tooLarge: HttpBodyTooLarge,
      async repository(value) {
        return (
          await withRole("portal_local_reaction_actor", readMutation, [
            value.digest,
            value.active,
            value.at,
          ])
        ).rows[0];
      },
    };
    assert.throws(
      () => localReaction("https://example.test", settings),
      /本机回环/,
    );
    handler = localReaction(origin, settings);
    const action = (active, cookie, extra = {}) =>
      fetch(origin + fixture, {
        method: "PUT",
        headers: {
          origin,
          "content-type": "application/json",
          ...(cookie ? { cookie } : {}),
          ...extra,
        },
        body: JSON.stringify(active),
      });
    const read = (cookie) =>
      fetch(origin + fixture, { headers: cookie ? { cookie } : {} });
    const out = async (response, code) => {
      assert.equal(response.status, code, await response.clone().text());
      return (await response.json()).data;
    };
    assert.equal((await action({ active: true })).status, 409);
    assert.equal(
      (await fetch(origin + "/api/v1/reactions/moment/other")).status,
      404,
    );
    const initial = await read();
    assert.equal(initial.headers.get("cache-control"), "private, no-store");
    const cookieHeader = initial.headers.get("set-cookie");
    assert.match(cookieHeader, /HttpOnly; SameSite=Strict/);
    assert.match(cookieHeader, /Path=\/api\/v1\/reactions\//);
    const cookie = cookieHeader.split(";")[0];
    assert.deepEqual(await out(initial, 200), { count: 0, active: false });
    assert.equal((await read(cookie)).headers.get("set-cookie"), null);
    assert.equal(
      (await action({ active: true }, cookie + "-invalid")).status,
      409,
    );
    assert.equal(
      (
        await action({ active: true }, cookie, {
          origin: "https://different.example",
        })
      ).status,
      403,
    );
    assert.equal((await action({ active: "yes" }, cookie)).status, 400);
    assert.equal(
      (await action({ active: true, owner: "another" }, cookie)).status,
      400,
    );
    assert.deepEqual(await out(await action({ active: false }, cookie), 200), {
      count: 0,
      active: false,
    });

    if (process.env.PORTAL_RUN_REACTIONS_BROWSER === "1") {
      await new Promise((yes, no) => {
        const child = spawn(
          "python",
          ["-B", "tests/makers-local-reactions-browser.py", origin],
          {
            cwd: new URL("../", import.meta.url),
            windowsHide: true,
            stdio: "inherit",
          },
        );
        child.once("error", no);
        child.once("exit", (code) =>
          code === 0
            ? yes()
            : no(new Error("two-browser reaction check failed")),
        );
      });
    }
    const existing = process.env.PORTAL_RUN_REACTIONS_BROWSER === "1" ? 1 : 0;
    const persisted = { count: existing + 1, active: true };
    for (const result of await Promise.all(
      Array.from({ length: 5 }, () => action({ active: true }, cookie)),
    ))
      assert.deepEqual(await out(result, 200), persisted);

    const saved = await pg.query(
      "SELECT visitor_digest FROM portal_migration_v1.reactions",
    );
    assert.equal(saved.rows.length, persisted.count);
    for (const row of saved.rows) {
      assert.match(row.visitor_digest, /^[a-f0-9]{64}$/);
      assert.ok(!cookie.includes(row.visitor_digest));
    }

    await pg.close();
    pg = await PGlite.create(data);
    handler = localReaction(origin, settings);
    assert.deepEqual(await out(await read(cookie), 200), persisted);
    for (const result of await Promise.all(
      Array.from({ length: 5 }, () => action({ active: false }, cookie)),
    ))
      assert.deepEqual(await out(result, 200), {
        count: existing,
        active: false,
      });
    await pg.exec(
      "INSERT INTO portal_migration_v1.interaction_policy(key,enabled) VALUES ('likes',0)",
    );
    assert.equal((await action({ active: true }, cookie)).status, 403);
    assert.deepEqual(await out(await read(cookie), 200), {
      count: existing,
      active: false,
    });
    await pg.exec(
      "DELETE FROM portal_migration_v1.published WHERE document_id=7600012",
    );
    assert.equal((await read(cookie)).status, 404);
  },
);
