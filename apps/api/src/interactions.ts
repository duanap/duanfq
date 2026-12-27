import type { DatabaseSync } from "node:sqlite";

type Transaction = <T>(action: () => T) => T;
export const statuses = [
  "pending",
  "approved",
  "rejected",
  "hidden",
  "deleted",
] as const;
export type ModerationStatus = (typeof statuses)[number];
type Topic = "post" | "moment";

export const interactionMigration = `
  CREATE TABLE interaction_policy (key TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)));
  INSERT INTO interaction_policy VALUES ('comments',1),('friends',0);
  CREATE TABLE closed_comment_threads (document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE);
  CREATE TABLE comments (
    id INTEGER PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parent_id INTEGER REFERENCES comments(id) ON DELETE SET NULL,
    nickname TEXT NOT NULL,
    text TEXT NOT NULL,
    contact TEXT,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','hidden','deleted')),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
    administrator INTEGER NOT NULL DEFAULT 0 CHECK(administrator IN (0,1)),
    created_at INTEGER NOT NULL,
    moderated_at INTEGER
  );
  CREATE INDEX comments_public ON comments(document_id,state,pinned DESC,created_at DESC,id DESC);
  CREATE INDEX comments_review ON comments(state,created_at DESC,id DESC);
  CREATE TABLE reactions (
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    visitor_digest TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(document_id,visitor_digest)
  );
  CREATE TABLE friend_applications (
    id INTEGER PRIMARY KEY,
    url TEXT NOT NULL,
    name TEXT NOT NULL,
    summary TEXT NOT NULL,
    contact TEXT,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','hidden','deleted')),
    created_at INTEGER NOT NULL,
    moderated_at INTEGER
  );
  CREATE UNIQUE INDEX friend_application_active ON friend_applications(url) WHERE state IN ('pending','approved');
  CREATE INDEX friends_review ON friend_applications(state,created_at DESC,id DESC);
  PRAGMA user_version=2;
`;

export function openInteractions(db: DatabaseSync, transaction: Transaction) {
  const policy = (type: "comments" | "friends" | "likes") =>
    db.prepare("SELECT enabled FROM interaction_policy WHERE key=?").get(type)
      ?.enabled === 1;
  const threadOpen = (document: number) =>
    policy("comments") &&
    !db
      .prepare(
        "SELECT document_id FROM closed_comment_threads WHERE document_id=?",
      )
      .get(document);
  const topic = (kind: Topic, slug: string) => {
    const id = db
      .prepare(
        "SELECT document_id AS id FROM published WHERE kind=? AND slug=?",
      )
      .get(kind, slug)?.id;
    return typeof id === "number" ? id : undefined;
  };
  const parentAllowed = (document: number, parent?: number) => {
    if (parent === undefined) return true;
    return Boolean(
      db
        .prepare(
          "SELECT 1 FROM comments WHERE id=? AND document_id=? AND state='approved'",
        )
        .get(parent, document),
    );
  };
  const reaction = (document: number, digest?: string) => ({
    count: Number(
      db
        .prepare("SELECT count(*) AS n FROM reactions WHERE document_id=?")
        .get(document)?.n ?? 0,
    ),
    active: Boolean(
      digest &&
      db
        .prepare(
          "SELECT 1 FROM reactions WHERE document_id=? AND visitor_digest=?",
        )
        .get(document, digest),
    ),
  });
  function audit(admin: number, action: string, id: number, now: number) {
    db.prepare(
      "INSERT INTO audit_events(administrator_id,action,subject_id,occurred_at) VALUES(?,?,?,?)",
    ).run(admin, action, id, now);
  }
  return {
    policy,
    topic,
    threadOpen,
    configure: (
      type: "comments" | "friends" | "likes",
      enabled: boolean,
      admin: number,
      now: number,
    ) =>
      transaction(() => {
        db.prepare("UPDATE interaction_policy SET enabled=? WHERE key=?").run(
          Number(enabled),
          type,
        );
        audit(admin, `policy.${type}.${enabled ? "on" : "off"}`, 0, now);
      }),
    configureThread: (
      document: number,
      enabled: boolean,
      admin: number,
      now: number,
    ) =>
      transaction(() => {
        if (
          !db
            .prepare(
              "SELECT 1 FROM documents WHERE id=? AND kind IN ('post','moment') AND deleted_at IS NULL",
            )
            .get(document)
        )
          return false;
        if (enabled)
          db.prepare(
            "DELETE FROM closed_comment_threads WHERE document_id=?",
          ).run(document);
        else
          db.prepare(
            "INSERT OR IGNORE INTO closed_comment_threads VALUES(?)",
          ).run(document);
        audit(
          admin,
          enabled ? "comments.thread.open" : "comments.thread.close",
          document,
          now,
        );
        return true;
      }),
    comments: (document: number, limit: number, offset: number) =>
      db
        .prepare(
          `SELECT id,
        CASE WHEN EXISTS(SELECT 1 FROM comments AS parent WHERE parent.id=c.parent_id AND parent.state='approved') THEN parent_id ELSE NULL END AS parentId,
        nickname,text,pinned,administrator AS byAdministrator,created_at AS createdAt
        FROM comments c WHERE document_id=? AND state='approved'
        ORDER BY pinned DESC,created_at DESC,id DESC LIMIT ? OFFSET ?`,
        )
        .all(document, limit, offset),
    addComment: (
      document: number,
      input: {
        nickname: string;
        text: string;
        contact?: string;
        parent?: number;
      },
      now: number,
      admin?: number,
    ) =>
      transaction(() => {
        if (!admin && !threadOpen(document))
          return { error: "closed" } as const;
        if (!parentAllowed(document, input.parent))
          return { error: "parent" } as const;
        const id = Number(
          db
            .prepare(
              `INSERT INTO comments(document_id,parent_id,nickname,text,contact,state,administrator,created_at)
          VALUES(?,?,?,?,?,?,?,?)`,
            )
            .run(
              document,
              input.parent ?? null,
              admin ? "管理员" : input.nickname,
              input.text,
              admin ? null : input.contact || null,
              admin ? "approved" : "pending",
              Number(Boolean(admin)),
              now,
            ).lastInsertRowid,
        );
        if (admin) audit(admin, "comments.reply", id, now);
        return { id, state: admin ? "approved" : "pending" } as const;
      }),
    moderationQueue: (
      type: "comments" | "friends",
      state: ModerationStatus,
      limit: number,
      offset: number,
    ) =>
      type === "comments"
        ? db
            .prepare(
              `SELECT c.id, d.kind, d.slug, nickname,text,contact,parent_id AS parentId,pinned,c.state,c.created_at AS createdAt
        FROM comments c JOIN documents d ON d.id=c.document_id WHERE c.state=? ORDER BY c.created_at DESC,c.id DESC LIMIT ? OFFSET ?`,
            )
            .all(state, limit, offset)
        : db
            .prepare(
              `SELECT id,url,name,summary,contact,state,created_at AS createdAt,moderated_at AS moderatedAt
        FROM friend_applications WHERE state=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
            )
            .all(state, limit, offset),
    moderateComment: (
      id: number,
      state: ModerationStatus,
      pinned: boolean,
      admin: number,
      now: number,
    ) =>
      transaction(() => {
        const old = db.prepare("SELECT state FROM comments WHERE id=?").get(id);
        if (!old || old.state === "deleted") return false;
        if (state === "deleted")
          db.prepare(
            "UPDATE comments SET state='deleted',nickname='',text='',contact=NULL,pinned=0,moderated_at=? WHERE id=?",
          ).run(now, id);
        else
          db.prepare(
            "UPDATE comments SET state=?,pinned=?,moderated_at=? WHERE id=?",
          ).run(state, Number(pinned && state === "approved"), now, id);
        audit(admin, `comments.${state}`, id, now);
        return true;
      }),
    approvedFriends: (limit: number, offset: number) =>
      db
        .prepare(
          `SELECT name,url,summary,moderated_at AS updatedAt
      FROM friend_applications WHERE state='approved' ORDER BY moderated_at DESC,id ASC LIMIT ? OFFSET ?`,
        )
        .all(limit, offset),
    friendApplication: (
      data: { name: string; url: string; summary: string; contact?: string },
      now: number,
    ) =>
      transaction(() => {
        if (!policy("friends")) return { error: "closed" } as const;
        const exists = db
          .prepare(
            "SELECT 1 FROM friend_applications WHERE url=? AND state IN ('pending','approved')",
          )
          .get(data.url);
        if (exists) return { error: "conflict" } as const;
        const id = Number(
          db
            .prepare(
              "INSERT INTO friend_applications(url,name,summary,contact,created_at) VALUES(?,?,?,?,?)",
            )
            .run(data.url, data.name, data.summary, data.contact || null, now)
            .lastInsertRowid,
        );
        return { id, state: "pending" } as const;
      }),
    moderateFriend: (
      id: number,
      state: ModerationStatus,
      admin: number,
      now: number,
    ) =>
      transaction(() => {
        const row = db
          .prepare("SELECT url,state FROM friend_applications WHERE id=?")
          .get(id);
        if (!row || row.state === "deleted") return "missing";
        if (
          (state === "pending" || state === "approved") &&
          db
            .prepare(
              "SELECT 1 FROM friend_applications WHERE url=? AND id!=? AND state IN ('pending','approved')",
            )
            .get(String(row.url), id)
        )
          return "conflict";
        if (state === "deleted")
          db.prepare(
            "UPDATE friend_applications SET state='deleted',url='',name='',summary='',contact=NULL,moderated_at=? WHERE id=?",
          ).run(now, id);
        else
          db.prepare(
            "UPDATE friend_applications SET state=?,moderated_at=? WHERE id=?",
          ).run(state, now, id);
        audit(admin, `friends.${state}`, id, now);
        return "ok";
      }),
    reaction,
    react: (document: number, digest: string, on: boolean, now: number) =>
      transaction(() => {
        if (on)
          db.prepare(
            "INSERT OR IGNORE INTO reactions(document_id,visitor_digest,created_at) VALUES(?,?,?)",
          ).run(document, digest, now);
        else
          db.prepare(
            "DELETE FROM reactions WHERE document_id=? AND visitor_digest=?",
          ).run(document, digest);
        return reaction(document, digest);
      }),
  };
}
