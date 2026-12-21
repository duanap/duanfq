import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const entry = resolve(process.env.PORTAL_MAKERS_PG_PACKAGE ?? "", "dist/index.js");
const pin = "386450ae43f70630cb58637b64a39cbccb891dd5e2a864d415c64557920ffdfd";
const fake = "sk_" + "loopback-fixture";
const auth = "Bearer " + fake;
const nodeFetch = globalThis.fetch;

test("官方 Makers PostgreSQL 0.0.2，仅回环 Data API 合同", async (parent) => {
  assert.ok(process.env.PORTAL_MAKERS_PG_PACKAGE, "请指定经验证的本地官方 SDK package 目录");
  const js = await readFile(entry);
  assert.equal(createHash("sha256").update(js).digest("hex"), pin);
  const requests = [];
  const server = createServer(async (req, reply) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const parsedBody = body.length ? JSON.parse(Buffer.concat(body).toString()) : undefined;
      const trace = {
        method: req.method, path: url.pathname,
        query: Object.fromEntries(url.searchParams), body: parsedBody,
        apiKey: req.headers.apikey === fake, authorization: req.headers.authorization === auth,
      };
      requests.push(trace);
      const good = trace.apiKey && trace.authorization;
      let value = { message: "隔离合同不匹配" };
      let status = 400;
      if (good && req.method === "GET" && url.pathname === "/rest/v1/published") {
        status = 200;
        value = [{ slug: "fixture", revision: 7 }];
      } else if (good && req.method === "POST" && url.pathname === "/rest/v1/rpc/read_portal_revision") {
        status = 200;
        value = { revision: 7 };
      } else if (good && url.pathname === "/rest/v1/quota_fixture") {
        status = 429;
        value = { message: "本机模拟额度响应" };
      } else if (good && url.pathname === "/rest/v1/storage_fixture") {
        status = 429;
        value = { message: "本机模拟只读库", code: "DATABASE_STORAGE_FULL" };
      } else if (good && url.pathname === "/rest/v1/paused_fixture") {
        status = 503;
        value = { message: "本机模拟暂停库" };
      }
      reply.writeHead(status, { "Content-Type": "application/json" });
      reply.end(JSON.stringify(value));
    } catch {
      reply.writeHead(500, { "Content-Type": "application/json" });
      reply.end('{"message":"本机合同模拟失败"}');
    }
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  parent.after(async () => {
    globalThis.fetch = nodeFetch;
    await new Promise((done) => server.close(done));
  });
  const base = "http://127.0.0.1:" + server.address().port;
  globalThis.fetch = (input, init) => {
    assert.equal(new URL(String(input)).origin, base, "禁止 SDK 联系任何非回环端点");
    return nodeFetch(input, init);
  };
  const { createClient } = await import(pathToFileURL(entry).href);
  const client = createClient(base + "/rest/v1/", fake);

  await parent.test("读取与范围分页按 HTTPS Data API 对应路径及参数传输", async () => {
    const result = await client.from("published").select("slug,revision").eq("kind","post").order("revision",{ascending:false}).range(2,4);
    assert.deepEqual(result,{data:[{slug:"fixture",revision:7}],error:null});
    assert.deepEqual(requests.at(-1), {
      method:"GET",path:"/rest/v1/published",query:{select:"slug,revision",kind:"eq.post",order:"revision.desc",offset:"2",limit:"3"},
      body:undefined,apiKey:true,authorization:true,
    });
  });

  await parent.test("只读 RPC 是一次 POST，不将多请求假设为数据库事务", async () => {
    const before = requests.length;
    const result = await client.rpc("read_portal_revision",{topic:"post"});
    assert.deepEqual(result,{data:[{revision:7}],error:null});
    assert.equal(requests.length,before+1);
    assert.deepEqual(requests.at(-1),{
      method:"POST",path:"/rest/v1/rpc/read_portal_revision",query:{},body:{topic:"post"},apiKey:true,authorization:true,
    });
  });

  await parent.test("非公开模式和缺少筛选条件的修改被本机拦截", async () => {
    const before = requests.length;
    assert.equal((await client.from("private.metadata").select("tag")).error.code,"RESOURCE_NOT_EXPOSED");
    assert.equal((await client.from("unreachable_fixture").update({status:"unused"})).error.code,"FILTER_REQUIRED");
    assert.equal((await client.from("unreachable_fixture").delete()).error.code,"FILTER_REQUIRED");
    assert.equal(requests.length,before);
  });

  await parent.test("429/503 返回结构化错误，不会重试或把状态改为成功", async () => {
    const before = requests.length;
    assert.equal((await client.from("quota_fixture").select("id")).error.code,"RATE_LIMIT_EXCEEDED");
    assert.equal((await client.from("storage_fixture").select("id")).error.code,"DATABASE_STORAGE_FULL");
    assert.equal((await client.from("paused_fixture").select("id")).error.code,"DATABASE_UNAVAILABLE");
    assert.equal(requests.length,before+3);
  });
});
