import {
  seedSettings,
  settingsMigration,
  siteSettingsStore,
} from "./site-settings.ts";
import { publicationSchedule, scheduleMigration } from "./schedule.ts";
import { createMediaIndex, mediaMigration } from "./media.ts";
import { contentImageIds } from "./content-images.ts";
import { DatabaseSync } from "node:sqlite";
import { adminOverview } from "./admin-overview.ts";
import { isAbsolute } from "node:path";
import { interactionMigration, openInteractions } from "./interactions.ts";

import type { ContentInput, Kind, PublicEntry } from "./public-content.ts";
export { kinds } from "./public-content.ts";
export type { ContentInput, Kind, PublicEntry } from "./public-content.ts";

export interface Entry extends ContentInput {
  id: number;
  revision: number;
  updatedAt: number;
  deletedAt: number | null;
}
export class DataError extends Error {
  code: "missing" | "conflict";
  constructor(code: "missing" | "conflict") {
    super(code);
    this.code = code;
  }
}

const migrationOne = `
  CREATE TABLE administrators(id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL);
  CREATE TABLE sessions(token_digest TEXT PRIMARY KEY, administrator_id INTEGER NOT NULL REFERENCES administrators(id) ON DELETE CASCADE, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE INDEX sessions_expiry ON sessions(expires_at);
  CREATE TABLE documents(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL, deleted_at INTEGER, UNIQUE(kind,slug));
  CREATE INDEX documents_kind_recent ON documents(kind, updated_at DESC, id DESC);
  CREATE TABLE revisions(document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, revision INTEGER NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(document_id, revision));
  CREATE TABLE published(document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE, kind TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, revision INTEGER NOT NULL, published_at INTEGER NOT NULL, UNIQUE(kind,slug));
  CREATE INDEX published_kind_recent ON published(kind, published_at DESC, document_id DESC);
  CREATE TABLE publication_events(id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), revision INTEGER NOT NULL, action TEXT NOT NULL, occurred_at INTEGER NOT NULL);
  CREATE TABLE audit_events(id INTEGER PRIMARY KEY, administrator_id INTEGER REFERENCES administrators(id), action TEXT NOT NULL, subject_id INTEGER NOT NULL, occurred_at INTEGER NOT NULL);
  PRAGMA user_version=1;
`;

const selectEntry =
  "id, kind, slug, title, markdown, revision, updated_at AS updatedAt, deleted_at AS deletedAt";
const selectPublished =
  "document_id AS id, kind, slug, title, markdown, revision, published_at AS publishedAt";

export function openStore(path: string) {
  if (path !== ":memory:" && !isAbsolute(path))
    throw new Error("数据库需要绝对路径");
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL;",
  );
  function transaction<T>(action: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  try {
    transaction(() => {
      const version = Number(
        db.prepare("PRAGMA user_version").get()?.user_version,
      );
      if (version > 5) throw new Error("数据库版本较新，安全停止");
      if (version === 0) db.exec(migrationOne);
      if (version < 2) db.exec(interactionMigration);
      if (version < 3) db.exec(mediaMigration);
      if (version < 4) db.exec(scheduleMigration);
      if (version < 5) {
        db.exec(settingsMigration);
        seedSettings(db);
      }
    });
  } catch (error) {
    db.close();
    throw error;
  }
  function entry(id: number) {
    return db
      .prepare(`SELECT ${selectEntry} FROM documents WHERE id=?`)
      .get(id) as unknown as Entry | undefined;
  }
  function active(id: number, revision: number) {
    const current = entry(id);
    if (!current || current.deletedAt !== null) throw new DataError("missing");
    if (current.revision !== revision) throw new DataError("conflict");
    return current;
  }
  function recordRevision(current: Entry) {
    db.prepare("INSERT INTO revisions VALUES (?, ?, ?, ?, ?, ?)").run(
      current.id,
      current.revision,
      current.slug,
      current.title,
      current.markdown,
      current.updatedAt,
    );
  }
  function audit(admin: number, action: string, id: number, now: number) {
    db.prepare(
      "INSERT INTO audit_events(administrator_id,action,subject_id,occurred_at) VALUES(?,?,?,?)",
    ).run(admin, action, id, now);
  }
  function contentWrite<T>(action: () => T): T {
    try {
      return transaction(action);
    } catch (error) {
      if (
        error instanceof Error &&
        "errcode" in error &&
        error.errcode === 2067
      )
        throw new DataError("conflict");
      throw error;
    }
  }
  const media = createMediaIndex(db, transaction);
  function publishRow(id: number, rev: number, admin: number, now: number) {
    const row = active(id, rev);
    if (contentImageIds(row.kind, row.markdown).some((image) => !media.get(image))) {
      throw new DataError("missing");
    }
    const existing = db
      .prepare("SELECT revision FROM published WHERE document_id=?")
      .get(id);
    if (existing?.revision === rev) return;
    db.prepare(
      "INSERT INTO published VALUES(?,?,?,?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET slug=excluded.slug,title=excluded.title,markdown=excluded.markdown,revision=excluded.revision,published_at=excluded.published_at",
    ).run(id, row.kind, row.slug, row.title, row.markdown, rev, now);
    db.prepare(
      "INSERT INTO publication_events(document_id,revision,action,occurred_at) VALUES(?,?,?,?)",
    ).run(id, rev, "publish", now);
    audit(admin, "publish", id, now);
  }
  const schedule = publicationSchedule(
    db,
    contentWrite,
    active,
    publishRow,
    audit,
  );
  return {
    schedule,
    siteSettings: siteSettingsStore(db, transaction),
    interactions: openInteractions(db, transaction),
    media,
    publishedMediaReferenced: (image: string) => {
      const rows = db
        .prepare("SELECT kind,markdown FROM published WHERE kind IN ('post','moment') AND instr(markdown,?)>0")
        .iterate("server-image-" + image);
      for (const row of rows) {
        if (contentImageIds(String(row.kind), String(row.markdown)).includes(image)) return true;
      }
      return false;
    },
    overview: adminOverview(db),
    close: () => db.close(),
    admin: (username: string) =>
      db
        .prepare(
          "SELECT id, username, password_hash AS passwordHash FROM administrators WHERE username=?",
        )
        .get(username) as unknown as
        { id: number; username: string; passwordHash: string } | undefined,
    createFirstAdmin: (username: string, hash: string) =>
      transaction(() => {
        if (db.prepare("SELECT 1 FROM administrators LIMIT 1").get())
          throw new DataError("conflict");
        return Number(
          db
            .prepare(
              "INSERT INTO administrators(username,password_hash) VALUES(?,?)",
            )
            .run(username, hash).lastInsertRowid,
        );
      }),
    addSession: (
      digest: string,
      id: number,
      csrf: string,
      expiry: number,
      now: number,
    ) =>
      transaction(() => {
        db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
        db.prepare("INSERT INTO sessions VALUES (?,?,?,?)").run(
          digest,
          id,
          csrf,
          expiry,
        );
      }),
    session: (digest: string, now: number) =>
      db
        .prepare(
          "SELECT administrator_id AS administratorId, csrf FROM sessions WHERE token_digest=? AND expires_at > ?",
        )
        .get(digest, now) as unknown as
        { administratorId: number; csrf: string } | undefined,
    removeSession: (digest: string) =>
      db.prepare("DELETE FROM sessions WHERE token_digest=?").run(digest),
    drafts: (
      kind: Kind,
      limit: number,
      offset: number,
      filter: {
        project?: string;
        version?: string;
        order?: "updated" | "date";
      } = {},
    ) => {
      if (
        kind !== "project-changelog" ||
        (!filter.project && !filter.version && filter.order !== "date")
      ) {
        return db
          .prepare(
            `SELECT ${selectEntry} FROM documents WHERE kind=? AND deleted_at IS NULL ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?`,
          )
          .all(kind, limit, offset) as unknown as Entry[];
      }
      const order =
        filter.order === "date"
          ? "CASE WHEN json_valid(markdown) THEN json_extract(markdown,'$.date') END DESC,"
          : "";
      return db
        .prepare(
          `SELECT ${selectEntry} FROM documents WHERE kind=? AND deleted_at IS NULL
        AND (? IS NULL OR (CASE WHEN json_valid(markdown) THEN json_extract(markdown,'$.project') END)=?)
        AND (? IS NULL OR (CASE WHEN json_valid(markdown) THEN json_extract(markdown,'$.version') END)=?)
        ORDER BY ${order}updated_at DESC,id DESC LIMIT ? OFFSET ?`,
        )
        .all(
          kind,
          filter.project ?? null,
          filter.project ?? null,
          filter.version ?? null,
          filter.version ?? null,
          limit,
          offset,
        ) as unknown as Entry[];
    },
    entry,
    history: (id: number) =>
      db
        .prepare(
          "SELECT revision,slug,title,markdown,created_at AS createdAt FROM revisions WHERE document_id=? ORDER BY revision DESC",
        )
        .all(id),
    publicList: (kind: Kind, limit: number, offset: number) =>
      db
        .prepare(
          `SELECT ${selectPublished} FROM published WHERE kind=? ORDER BY published_at DESC,document_id DESC LIMIT ? OFFSET ?`,
        )
        .all(kind, limit, offset) as unknown as PublicEntry[],
    publicDetail: (kind: Kind, slug: string) =>
      db
        .prepare(
          `SELECT ${selectPublished} FROM published WHERE kind=? AND slug=?`,
        )
        .get(kind, slug) as unknown as PublicEntry | undefined,
    createDraft: (data: ContentInput, admin: number, now: number) =>
      contentWrite(() => {
        const id = Number(
          db
            .prepare(
              "INSERT INTO documents(kind,slug,title,markdown,updated_at) VALUES(?,?,?,?,?)",
            )
            .run(data.kind, data.slug, data.title, data.markdown, now)
            .lastInsertRowid,
        );
        const next = entry(id)!;
        recordRevision(next);
        audit(admin, "draft.create", id, now);
        return next;
      }),
    updateDraft: (
      id: number,
      rev: number,
      data: Omit<ContentInput, "kind">,
      admin: number,
      now: number,
    ) =>
      contentWrite(() => {
        active(id, rev);
        db.prepare(
          "UPDATE documents SET slug=?,title=?,markdown=?,revision=revision+1,updated_at=? WHERE id=?",
        ).run(data.slug, data.title, data.markdown, now, id);
        const next = entry(id)!;
        recordRevision(next);
        audit(admin, "draft.update", id, now);
        return next;
      }),
    restoreRevision: (
      id: number,
      rev: number,
      from: number,
      admin: number,
      now: number,
    ) =>
      contentWrite(() => {
        active(id, rev);
        const saved = db
          .prepare(
            "SELECT slug,title,markdown FROM revisions WHERE document_id=? AND revision=?",
          )
          .get(id, from);
        if (!saved) throw new DataError("missing");
        db.prepare(
          "UPDATE documents SET slug=?,title=?,markdown=?,revision=revision+1,updated_at=? WHERE id=?",
        ).run(
          String(saved.slug),
          String(saved.title),
          String(saved.markdown),
          now,
          id,
        );
        const next = entry(id)!;
        recordRevision(next);
        audit(admin, "draft.restore", id, now);
        return next;
      }),
    publish: (id: number, rev: number, admin: number, now: number) =>
      contentWrite(() => publishRow(id, rev, admin, now)),
    withdraw: (id: number, rev: number, admin: number, now: number) =>
      contentWrite(() => {
        active(id, rev);
        schedule.cancelDocument(id, admin, now);
        if (
          !db.prepare("DELETE FROM published WHERE document_id=?").run(id)
            .changes
        )
          return;
        db.prepare(
          "INSERT INTO publication_events(document_id,revision,action,occurred_at) VALUES(?,?,?,?)",
        ).run(id, rev, "withdraw", now);
        audit(admin, "withdraw", id, now);
      }),
    deleteDraft: (id: number, rev: number, admin: number, now: number) =>
      contentWrite(() => {
        active(id, rev);
        schedule.cancelDocument(id, admin, now);
        const changes = db
          .prepare("DELETE FROM published WHERE document_id=?")
          .run(id).changes;
        if (changes)
          db.prepare(
            "INSERT INTO publication_events(document_id,revision,action,occurred_at) VALUES(?,?,?,?)",
          ).run(id, rev, "withdraw", now);
        db.prepare(
          "UPDATE documents SET revision=revision+1,updated_at=?,deleted_at=? WHERE id=?",
        ).run(now, now, id);
        audit(admin, "draft.delete", id, now);
      }),
  };
}

export type Store = ReturnType<typeof openStore>;
