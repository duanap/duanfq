import type { DatabaseSync } from "node:sqlite";
import { DataError } from "./db.ts";

export const scheduleMigration = `
 CREATE TABLE publication_schedule(
   id INTEGER PRIMARY KEY,
   document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
   revision INTEGER NOT NULL,
   administrator_id INTEGER NOT NULL REFERENCES administrators(id),
   run_at INTEGER NOT NULL,
   created_at INTEGER NOT NULL,
   completed_at INTEGER,
   state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','stale','cancelled'))
 );
 CREATE UNIQUE INDEX publication_schedule_current ON publication_schedule(document_id) WHERE state='queued';
 CREATE INDEX publication_schedule_pending ON publication_schedule(state,run_at,id);
 PRAGMA user_version=4;
`;

type GenericTransaction = <T>(action: () => T) => T;
type JobState = "queued" | "done" | "stale" | "cancelled";
interface Job {
  id: number;
  documentId: number;
  revision: number;
  administratorId: number;
  runAt: number;
  createdAt: number;
  completedAt: number | null;
  state: JobState;
}
export const scheduleHorizon = 366 * 24 * 60 * 60 * 1000;

export function publicationSchedule(
  db: DatabaseSync,
  transaction: GenericTransaction,
  check: (doc: number, revision: number) => unknown,
  write: (doc: number, revision: number, admin: number, now: number) => void,
  audit: (admin: number, event: string, doc: number, now: number) => void,
) {
  const columns =
    "id,document_id AS documentId,revision,administrator_id AS administratorId,run_at AS runAt,created_at AS createdAt,completed_at AS completedAt,state";
  const byId = (id: number) =>
    db
      .prepare(`SELECT ${columns} FROM publication_schedule WHERE id=?`)
      .get(id) as unknown as Job | undefined;
  const finish = (id: number, state: JobState, now: number) =>
    db
      .prepare(
        "UPDATE publication_schedule SET state=?,completed_at=? WHERE id=? AND state='queued'",
      )
      .run(state, now, id);
  return {
    list: (doc: number) =>
      db
        .prepare(
          `SELECT ${columns} FROM publication_schedule WHERE document_id=? ORDER BY id DESC LIMIT 20`,
        )
        .all(doc) as unknown as Job[],
    add: (
      doc: number,
      revision: number,
      runAt: number,
      admin: number,
      now: number,
    ) =>
      transaction(() => {
        check(doc, revision);
        const previous = db
          .prepare(
            "SELECT id,revision,run_at FROM publication_schedule WHERE document_id=? AND state='queued'",
          )
          .get(doc);
        if (previous?.revision === revision && previous.run_at === runAt)
          return byId(Number(previous.id))!;
        if (previous) finish(Number(previous.id), "cancelled", now);
        const record = db
          .prepare(
            "INSERT INTO publication_schedule(document_id,revision,administrator_id,run_at,created_at) VALUES(?,?,?,?,?)",
          )
          .run(doc, revision, admin, runAt, now);
        audit(admin, "schedule.create", doc, now);
        return byId(Number(record.lastInsertRowid))!;
      }),
    cancel: (doc: number, id: number, admin: number, now: number) =>
      transaction(() => {
        const job = byId(id);
        if (!job || job.documentId !== doc) throw new DataError("missing");
        if (job.state === "cancelled") return;
        if (job.state !== "queued") throw new DataError("conflict");
        finish(id, "cancelled", now);
        audit(admin, "schedule.cancel", doc, now);
      }),
    cancelDocument: (doc: number, admin: number, now: number) => {
      const changed = db
        .prepare(
          "UPDATE publication_schedule SET state='cancelled',completed_at=? WHERE document_id=? AND state='queued'",
        )
        .run(now, doc).changes;
      if (changed) audit(admin, "schedule.cancel", doc, now);
    },
    sweep: (now: number) => {
      const due = db
        .prepare(
          "SELECT id FROM publication_schedule WHERE state='queued' AND run_at<=? ORDER BY run_at,id LIMIT 12",
        )
        .all(now);
      const output = { published: 0, stale: 0 };
      for (const row of due)
        transaction(() => {
          const job = byId(Number(row.id));
          if (!job || job.state !== "queued" || job.runAt > now) return;
          try {
            write(job.documentId, job.revision, job.administratorId, now);
            finish(job.id, "done", now);
            output.published++;
          } catch (error) {
            if (!(error instanceof DataError)) throw error;
            finish(job.id, "stale", now);
            audit(job.administratorId, "schedule.stale", job.documentId, now);
            output.stale++;
          }
        });
      return output;
    },
  };
}
