import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import sharp from "sharp";
import type { DatabaseSync } from "node:sqlite";

export const mediaMimes = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
] as const;
type Mime = (typeof mediaMimes)[number];
type Transaction = <T>(action: () => T) => T;
export const maxImageBytes = 8 * 1024 * 1024;
const maxPixels = 24_000_000;
const maxFrames = 40;
const formats: Record<Mime, string> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "heif",
  "image/gif": "gif",
};
export class InvalidUpload extends Error {}

interface Media {
  id: string;
  mime: Mime;
  bytes: number;
  servedBytes: number;
  width: number;
  height: number;
  frames: number;
  label: string;
  alt: string;
  description: string;
  category: string;
  visible: number;
  createdAt: number;
}
interface MediaMeta {
  label: string;
  alt: string;
  description: string;
  category: string;
}

export const mediaMigration = `
 CREATE TABLE image_media (
   id TEXT PRIMARY KEY,
   mime TEXT NOT NULL,
   bytes INTEGER NOT NULL,
   served_bytes INTEGER NOT NULL,
   width INTEGER NOT NULL,
   height INTEGER NOT NULL,
   frames INTEGER NOT NULL,
   label TEXT NOT NULL,
   alt TEXT NOT NULL DEFAULT '',
   description TEXT NOT NULL DEFAULT '',
   category TEXT NOT NULL DEFAULT '',
   visible INTEGER NOT NULL DEFAULT 0 CHECK(visible IN (0,1)),
   created_at INTEGER NOT NULL
 );
 CREATE INDEX image_media_recent ON image_media(created_at DESC,id ASC);
 PRAGMA user_version=3;
`;
const selection = `id,mime,bytes,served_bytes AS servedBytes,width,height,frames,label,alt,description,category,visible,created_at AS createdAt`;

export async function sanitizeImage(raw: Buffer, mime: Mime) {
  if (!Buffer.isBuffer(raw) || !raw.length || raw.length > maxImageBytes)
    throw new InvalidUpload("图片为空或超过 8 MiB");
  const known =
    mime === "image/png"
      ? raw
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : mime === "image/jpeg"
        ? raw[0] === 255 && raw[1] === 216
        : mime === "image/gif"
          ? ["GIF87a", "GIF89a"].includes(raw.toString("ascii", 0, 6))
          : mime === "image/webp"
            ? raw.toString("ascii", 0, 4) === "RIFF" &&
              raw.toString("ascii", 8, 12) === "WEBP"
            : raw.toString("ascii", 4, 8) === "ftyp" &&
              ["avif", "avis"].includes(raw.toString("ascii", 8, 12));
  if (!known) throw new InvalidUpload("图片内容与声明类型不一致");
  try {
    const image = sharp(raw, {
      animated: true,
      limitInputPixels: maxPixels,
      failOn: "warning",
      limitInputChannels: 4,
    });
    const metadata = await image.metadata();
    const {
      width = 0,
      height = 0,
      pages: frames = 1,
      pageHeight = height,
    } = metadata;
    if (
      metadata.format !== formats[mime] ||
      (mime === "image/avif" && metadata.compression !== "av1")
    )
      throw new InvalidUpload("无法识别或声明与实际图片不符");
    if (
      !width ||
      !pageHeight ||
      frames > maxFrames ||
      width * pageHeight * frames > maxPixels
    )
      throw new InvalidUpload("图片分辨率或动画帧数超限");
    const clean = image.autoOrient();
    switch (mime) {
      case "image/jpeg":
        clean.jpeg({ quality: 90 });
        break;
      case "image/png":
        clean.png();
        break;
      case "image/webp":
        clean.webp({ quality: 88 });
        break;
      case "image/avif":
        clean.avif({ quality: 80, effort: 2 });
        break;
      case "image/gif":
        clean.gif({ effort: 3 });
        break;
    }
    const { data, info } = await clean.toBuffer({ resolveWithObject: true });
    if (data.length > maxImageBytes)
      throw new InvalidUpload("安全转码后的图片超过 8 MiB");
    return {
      data,
      width: info.width,
      height: info.pageHeight ?? info.height,
      frames,
    };
  } catch (error) {
    if (error instanceof InvalidUpload) throw error;
    throw new InvalidUpload("图片无法安全解码");
  }
}

export async function makeLocalMedia(directory: string) {
  if (!isAbsolute(directory)) throw new Error("媒体目录必须为绝对路径");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const dir = directory;
  function path(id: string, kind: "original" | "safe") {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("媒体编号格式不正确");
    return join(dir, id + "." + kind);
  }
  async function saveOnce(target: string, bytes: Buffer) {
    const temp = join(dir, ".upload-" + randomBytes(16).toString("hex"));
    try {
      await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
      try {
        await link(temp, target);
      } catch (error) {
        if (!(
          error instanceof Error &&
          "code" in error &&
          error.code === "EEXIST"
        ))
          throw error;
        if (!(await readFile(target)).equals(bytes))
          throw new Error("已存在媒体的数据校验不一致");
      }
    } finally {
      await unlink(temp).catch((error) => {
        if (!(
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ))
          throw error;
      });
    }
  }
  return {
    async save(id: string, raw: Buffer, clean: Buffer) {
      await saveOnce(path(id, "original"), raw);
      await saveOnce(path(id, "safe"), clean);
    },
    read: (id: string) => readFile(path(id, "safe")),
  };
}
export const imageHash = (value: Buffer) =>
  createHash("sha256").update(value).digest("hex");

export function createMediaIndex(db: DatabaseSync, transaction: Transaction) {
  const get = (id: string) =>
    db
      .prepare(`SELECT ${selection} FROM image_media WHERE id=?`)
      .get(id) as unknown as Media | undefined;
  const audit = (id: string, action: string, admin: number, now: number) => {
    db.prepare(
      "INSERT INTO audit_events(administrator_id,action,subject_id,occurred_at) VALUES(?,?,(SELECT rowid FROM image_media WHERE id=?),?)",
    ).run(admin, action, id, now);
  };
  const used = (id: string) =>
    Boolean(
      db
        .prepare(
          `SELECT 1 FROM documents WHERE deleted_at IS NULL AND instr(markdown,?)>0
    UNION ALL SELECT 1 FROM published WHERE instr(markdown,?)>0
    UNION ALL SELECT 1 FROM revisions WHERE instr(markdown,?)>0 LIMIT 1`,
        )
        .get(id, id, id),
    );
  return {
    get,
    used,
    list: (q: string, limit: number, offset: number) =>
      db
        .prepare(
          `SELECT ${selection} FROM image_media
      WHERE ?='' OR instr(label,?)>0 OR instr(category,?)>0 OR instr(alt,?)>0
      ORDER BY created_at DESC,id ASC LIMIT ? OFFSET ?`,
        )
        .all(q, q, q, q, limit, offset) as unknown as Media[],
    add: (
      asset: Omit<Media, "visible" | "alt" | "description" | "category">,
      admin: number,
    ) =>
      transaction(() => {
        if (get(asset.id)) return { asset: get(asset.id)!, created: false };
        db.prepare(
          "INSERT INTO image_media(id,mime,bytes,served_bytes,width,height,frames,label,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        ).run(
          asset.id,
          asset.mime,
          asset.bytes,
          asset.servedBytes,
          asset.width,
          asset.height,
          asset.frames,
          asset.label,
          asset.createdAt,
        );
        audit(asset.id, "media.upload", admin, asset.createdAt);
        return { asset: get(asset.id)!, created: true };
      }),
    edit: (id: string, meta: MediaMeta, admin: number, now: number) =>
      transaction(() => {
        if (!get(id)) return;
        db.prepare(
          "UPDATE image_media SET label=?,alt=?,description=?,category=? WHERE id=?",
        ).run(meta.label, meta.alt, meta.description, meta.category, id);
        audit(id, "media.edit", admin, now);
        return get(id);
      }),
    visibility: (id: string, visible: boolean, admin: number, now: number) =>
      transaction(() => {
        if (!get(id)) return "missing";
        if (!visible && used(id)) return "in-use";
        db.prepare("UPDATE image_media SET visible=? WHERE id=?").run(
          Number(visible),
          id,
        );
        audit(id, visible ? "media.publish" : "media.unpublish", admin, now);
        return "ok";
      }),
  };
}
