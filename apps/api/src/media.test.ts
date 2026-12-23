import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { openStore } from "./db.ts";
import { makeLocalMedia, sanitizeImage } from "./media.ts";
import { makeApp } from "./app.ts";
import { hashPassword } from "./auth.ts";

test("真实图片上传、内容验明、去重、草稿隔离以及引用保护", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "portal-media-test-"));
  const store = openStore(join(scratch, "test.sqlite"));
  const origin = "http://127.0.0.1:18460";
  const mediaDir = join(scratch, "media");
  const localMedia = await makeLocalMedia(mediaDir);
  const password = "portal-media-fixture";
  const owner = store.createFirstAdmin(
    "local-owner",
    await hashPassword(password),
  );
  const app = await makeApp({ store, origin, localMedia });
  try {
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/admin/login",
      headers: { origin },
      payload: { username: "local-owner", password },
    });
    assert.equal(login.statusCode, 200, login.body);
    const staff = {
      origin,
      cookie: String(login.headers["set-cookie"]).split(";", 1)[0],
      "x-csrf-token": login.json().data.csrf,
    };
    const image = await sharp({
      create: { width: 4, height: 3, channels: 3, background: "#29664f" },
    })
      .png()
      .toBuffer();
    const admin = "/api/v1/admin/media";
    const add = (payload: Buffer, headers: Record<string, string>) =>
      app.inject({ method: "POST", url: admin, headers, payload });
    const type = { "content-type": "image/png" };
    assert.equal((await add(image, { origin, ...type })).statusCode, 401);
    const wrong = await add(Buffer.from("not a picture"), {
      ...staff,
      ...type,
    });
    assert.equal(wrong.statusCode, 422, wrong.body);
    assert.equal(
      (await add(image, { ...staff, "content-type": "image/jpeg" })).statusCode,
      422,
    );
    const first = await add(image, {
      ...staff,
      ...type,
      "x-media-label": encodeURIComponent("窗边.png"),
    });
    assert.equal(first.statusCode, 201, first.body);
    const { id, width, height, label } = first.json().data;
    assert.equal(label, "窗边.png");
    assert.equal(width, 4);
    assert.equal(height, 3);
    const duplicate = await add(image, { ...staff, ...type });
    assert.equal(duplicate.statusCode, 200);
    assert.equal(duplicate.json().duplicate, true);
    assert.equal((await readdir(mediaDir)).length, 2);
    const path = "/api/v1/media/" + id;
    assert.equal((await app.inject({ url: path })).statusCode, 404);
    assert.equal(
      (await app.inject({ url: admin + "/" + id + "/preview" })).statusCode,
      401,
    );
    const preview = await app.inject({
      url: admin + "/" + id + "/preview",
      headers: staff,
    });
    assert.equal(preview.statusCode, 200, preview.body);
    assert.equal(preview.headers["content-type"], "image/png");
    const contentImage = "/api/v1/content-image/" + id;
    const details = "/api/v1/admin/content";
    const draftMoment = await app.inject({
      method: "POST", url: details, headers: staff,
      payload: { kind: "moment", slug: "server-photo", title: "服务器照片",
        markdown: ["---", JSON.stringify({ photos: ["server-image-" + id] }), "---", "同站照片。"].join("\n") },
    });
    assert.equal(draftMoment.statusCode, 201, draftMoment.body);
    const moment = draftMoment.json().data;
    const change = (action: string) => app.inject({
      method: "POST", url: details + "/" + moment.id + "/" + action, headers: staff,
      payload: { revision: moment.revision },
    });
    assert.equal((await app.inject({ url: contentImage })).statusCode, 404);
    assert.equal((await change("publish")).statusCode, 204);
    const releasedImage = await app.inject({ url: contentImage });
    assert.equal(releasedImage.statusCode, 200);
    assert.equal(releasedImage.headers["cache-control"], "private, no-store");
    assert.deepEqual(releasedImage.rawPayload, preview.rawPayload);
    assert.equal((await app.inject({ url: path })).statusCode, 404);
    assert.equal((await change("withdraw")).statusCode, 204);
    const withdrawnImage = await app.inject({ url: contentImage, headers: {
      "if-none-match": String(releasedImage.headers.etag),
    } });
    assert.equal(withdrawnImage.statusCode, 404);
    assert.match(String(withdrawnImage.headers["cache-control"]), /\bno-store\b/);
    assert.equal((await app.inject({ url: admin + "/" + id + "/preview", headers: staff })).statusCode, 200);
    const pub = () =>
      app.inject({
        method: "PUT",
        url: admin + "/" + id + "/visibility",
        headers: staff,
        payload: { visible: true },
      });
    assert.equal((await pub()).statusCode, 204);
    const visible = await app.inject({ url: path });
    assert.equal(visible.statusCode, 200);
    assert.equal(
      (
        await app.inject({
          url: path,
          headers: { "if-none-match": String(visible.headers.etag) },
        })
      ).statusCode,
      304,
    );
    store.createDraft(
      {
        kind: "post",
        slug: "picture",
        title: "图片引用",
        markdown: `![窗边](${path})`,
      },
      owner,
      Date.now(),
    );
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: admin + "/" + id + "/visibility",
          headers: staff,
          payload: { visible: false },
        })
      ).statusCode,
      409,
    );
    assert.equal((await app.inject({ url: path })).statusCode, 200);
  } finally {
    await app.close();
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("五种允许的真实图片均经过有界解码与安全再编码", async () => {
  const formats = [
    ["jpeg", "image/jpeg"],
    ["png", "image/png"],
    ["webp", "image/webp"],
    ["avif", "image/avif"],
    ["gif", "image/gif"],
  ] as const;
  for (const [encoder, mime] of formats) {
    const raw = await sharp({
      create: { width: 4, height: 3, channels: 3, background: "#28664f" },
    })
      [encoder]()
      .toBuffer();
    const image = await sanitizeImage(raw, mime);
    assert.equal(image.width, 4);
    assert.equal(image.height, 3);
    assert.equal(image.frames, 1);
  }
});
