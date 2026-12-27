import type { DatabaseSync } from "node:sqlite";
import {
  parsePortalSettings,
  portalDefaults,
  publicSettings,
} from "../../../src/lib/site-contract.ts";
import type { PortalSettings } from "../../../src/lib/site-contract.ts";
import { DataError } from "./db.ts";

type Tx = <T>(action: () => T) => T;
interface RevisionRow {
  revision: number;
  payload: string;
  updatedAt: number;
}
interface ManagedSettings {
  revision: number;
  settings: PortalSettings;
  updatedAt: number;
}
export const settingsMigration = `
 CREATE TABLE site_settings_history (
   revision INTEGER PRIMARY KEY,
   payload TEXT NOT NULL,
   updated_at INTEGER NOT NULL,
   administrator_id INTEGER REFERENCES administrators(id)
 );
 CREATE TABLE site_settings_state (
   id INTEGER PRIMARY KEY CHECK(id=1),
   draft INTEGER NOT NULL REFERENCES site_settings_history(revision),
   published INTEGER REFERENCES site_settings_history(revision)
 );
 CREATE TABLE site_settings_publications (
   revision INTEGER PRIMARY KEY REFERENCES site_settings_history(revision),
   payload TEXT NOT NULL,
   updated_at INTEGER NOT NULL,
   administrator_id INTEGER NOT NULL REFERENCES administrators(id)
 );
 INSERT INTO interaction_policy (key,enabled) VALUES ('likes',1);
 PRAGMA user_version=5;
`;

export function seedSettings(db: DatabaseSync) {
  const payload = JSON.stringify(parsePortalSettings(portalDefaults));
  db.prepare(
    "INSERT INTO site_settings_history(revision,payload,updated_at) VALUES(1,?,0)",
  ).run(payload);
  db.exec(
    "INSERT INTO site_settings_state(id,draft,published) VALUES(1,1,NULL)",
  );
}
export function readSettingsRevision(row: RevisionRow): ManagedSettings {
  return {
    revision: row.revision,
    updatedAt: row.updatedAt,
    settings: parsePortalSettings(JSON.parse(row.payload)),
  };
}
export function readPublicSite(db: DatabaseSync): ManagedSettings | null {
  const row = db
    .prepare(
      `SELECT r.revision,r.payload,r.updated_at AS updatedAt
    FROM site_settings_publications r JOIN site_settings_state s ON r.revision=s.published WHERE s.id=1`,
    )
    .get() as unknown as RevisionRow | undefined;
  return row ? readSettingsRevision(row) : null;
}
export function siteSettingsStore(db: DatabaseSync, transaction: Tx) {
  const state = () =>
    db
      .prepare("SELECT draft, published FROM site_settings_state WHERE id=1")
      .get() as unknown as { draft: number; published: number | null };
  const get = (revision: number) =>
    db
      .prepare(
        "SELECT revision,payload,updated_at AS updatedAt FROM site_settings_history WHERE revision=?",
      )
      .get(revision) as unknown as RevisionRow | undefined;
  function record(
    settings: PortalSettings,
    current: number,
    admin: number,
    now: number,
    action: string,
  ) {
    const next = current + 1;
    db.prepare("INSERT INTO site_settings_history VALUES(?,?,?,?)").run(
      next,
      JSON.stringify(settings),
      now,
      admin,
    );
    db.prepare("UPDATE site_settings_state SET draft=? WHERE id=1").run(next);
    audit(action, admin, now);
    return readSettingsRevision(get(next)!);
  }
  function audit(action: string, admin: number, now: number) {
    db.prepare(
      "INSERT INTO audit_events(administrator_id,action,subject_id,occurred_at) VALUES(?,?,0,?)",
    ).run(admin, action, now);
  }
  return {
    draft: () => ({
      ...readSettingsRevision(get(state().draft)!),
      publishedRevision: state().published,
    }),
    public: () => readPublicSite(db),
    list: () =>
      db
        .prepare(
          "SELECT revision,updated_at AS updatedAt FROM site_settings_history ORDER BY revision DESC LIMIT 30",
        )
        .all(),
    change: (
      revision: number,
      input: PortalSettings,
      admin: number,
      now: number,
    ) =>
      transaction(() => {
        const current = state().draft;
        if (current !== revision) throw new DataError("conflict");
        return record(
          parsePortalSettings(input),
          current,
          admin,
          now,
          "site.draft.save",
        );
      }),
    restore: (revision: number, source: number, admin: number, now: number) =>
      transaction(() => {
        const current = state().draft;
        if (current !== revision) throw new DataError("conflict");
        const prior = get(source);
        if (!prior) throw new DataError("missing");
        return record(
          readSettingsRevision(prior).settings,
          current,
          admin,
          now,
          "site.draft.restore",
        );
      }),
    publish: (revision: number, admin: number, now: number) =>
      transaction(() => {
        const current = state();
        if (current.draft !== revision) throw new DataError("conflict");
        if (current.published === revision) return readPublicSite(db);
        const sanitized = publicSettings(
          readSettingsRevision(get(revision)!).settings,
        );
        db.prepare(
          "INSERT INTO site_settings_publications VALUES(?,?,?,?)",
        ).run(revision, JSON.stringify(sanitized), now, admin);
        db.prepare("UPDATE site_settings_state SET published=? WHERE id=1").run(
          revision,
        );
        audit("site.publish", admin, now);
        return readPublicSite(db);
      }),
  };
}
