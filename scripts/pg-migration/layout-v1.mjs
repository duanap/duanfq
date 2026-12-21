// SQLite v5 → PostgreSQL rehearsal v1: only explicitly selected tables/columns.
export const format = "duanfq.sqlite-v5.portable/1";
export const schema = "portal_migration_v1";

function table(name, key, integers, strings) {
  const parse = (fields, type) =>
    fields
      .split(" ")
      .filter(Boolean)
      .map((item) => ({
        name: item.replace(/\?$/, ""),
        type,
        nullable: item.endsWith("?"),
      }));
  return {
    name,
    key: key.split(" "),
    columns: [...parse(integers, "integer"), ...parse(strings, "text")],
  };
}
export const tables = [
  table("administrators", "id", "id", "username"),
  table(
    "documents",
    "id",
    "id revision updated_at deleted_at?",
    "kind slug title markdown",
  ),
  table(
    "revisions",
    "document_id revision",
    "document_id revision created_at",
    "slug title markdown",
  ),
  table(
    "published",
    "document_id",
    "document_id revision published_at",
    "kind slug title markdown",
  ),
  table(
    "publication_events",
    "id",
    "id document_id revision occurred_at",
    "action",
  ),
  table(
    "audit_events",
    "id",
    "id administrator_id? subject_id occurred_at",
    "action",
  ),
  table("interaction_policy", "key", "enabled", "key"),
  table("closed_comment_threads", "document_id", "document_id", ""),
  table(
    "comments",
    "id",
    "id document_id parent_id? pinned administrator created_at moderated_at?",
    "nickname text contact? state",
  ),
  table(
    "reactions",
    "document_id visitor_digest",
    "document_id created_at",
    "visitor_digest",
  ),
  table(
    "friend_applications",
    "id",
    "id created_at moderated_at?",
    "url name summary contact? state",
  ),
  table(
    "image_media",
    "id",
    "bytes served_bytes width height frames visible created_at",
    "id mime label alt description category",
  ),
  table(
    "publication_schedule",
    "id",
    "id document_id revision administrator_id run_at created_at completed_at?",
    "state",
  ),
  table(
    "site_settings_history",
    "revision",
    "revision updated_at administrator_id?",
    "payload",
  ),
  table("site_settings_state", "id", "id draft published?", ""),
  table(
    "site_settings_publications",
    "revision",
    "revision updated_at administrator_id",
    "payload",
  ),
];
export const identifier = (name) => {
  if (!/^[a-z_][a-z_0-9]*$/.test(name)) throw new Error("无效的迁移标识符");
  return '"' + name + '"';
};
