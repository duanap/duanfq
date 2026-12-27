import type { DatabaseSync } from "node:sqlite";
import type {
  AdminOverview,
  OverviewKind,
} from "../../../src/lib/admin-overview-contract.ts";

interface QueryRow {
  byKind: string;
  recent: string;
  scheduled: string;
  comments: number;
  friends: number;
  schedules: number;
}

export function adminOverview(
  db: DatabaseSync,
): () => Omit<AdminOverview, "release"> {
  // A single SQLite statement takes a consistent snapshot without acquiring a write lock.
  const query = db.prepare(`
    WITH live_docs AS (
      SELECT id, kind, title, revision, updated_at
      FROM documents
      WHERE deleted_at IS NULL AND kind IN ('post','moment','project','project-changelog')
    ), counts AS (
      SELECT d.kind, COUNT(p.document_id) AS published,
             SUM(CASE WHEN p.document_id IS NULL OR p.revision <> d.revision THEN 1 ELSE 0 END) AS drafts
      FROM live_docs d LEFT JOIN published p ON p.document_id=d.id
      GROUP BY d.kind
    ), recent_docs AS (
      SELECT id,kind,title,updated_at FROM live_docs ORDER BY updated_at DESC,id DESC LIMIT 6
    ), queued AS (
      SELECT s.id,s.document_id,d.title,s.run_at FROM publication_schedule s
      JOIN documents d ON d.id=s.document_id
      WHERE s.state='queued' AND d.deleted_at IS NULL
    ), next_jobs AS (
      SELECT * FROM queued ORDER BY run_at,id LIMIT 5
    )
    SELECT
      (SELECT json_group_array(json_object('kind',kind,'published',published,'drafts',drafts)) FROM counts) AS byKind,
      (SELECT json_group_array(json_object('id',id,'kind',kind,'title',title,'updatedAt',updated_at)) FROM recent_docs) AS recent,
      (SELECT json_group_array(json_object('id',id,'documentId',document_id,'title',title,'runAt',run_at)) FROM next_jobs) AS scheduled,
      (SELECT COUNT(*) FROM comments WHERE state='pending') AS comments,
      (SELECT COUNT(*) FROM friend_applications WHERE state='pending') AS friends,
      (SELECT COUNT(*) FROM queued) AS schedules
  `);
  return () => {
    const row = query.get() as unknown as QueryRow;
    const content: AdminOverview["content"] = {
      post: { published: 0, drafts: 0 },
      moment: { published: 0, drafts: 0 },
      project: { published: 0, drafts: 0 },
      "project-changelog": { published: 0, drafts: 0 },
    };
    for (const { kind, published, drafts } of JSON.parse(row.byKind) as Array<{
      kind: OverviewKind;
      published: number;
      drafts: number;
    }>) {
      content[kind] = { published, drafts };
    }
    return {
      content,
      pending: {
        comments: row.comments,
        friends: row.friends,
        schedules: row.schedules,
      },
      recent: JSON.parse(row.recent) as AdminOverview["recent"],
      scheduled: JSON.parse(row.scheduled) as AdminOverview["scheduled"],
    };
  };
}
