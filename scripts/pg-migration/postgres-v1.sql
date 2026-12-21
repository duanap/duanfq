-- SQLite v5 data projection, PostgreSQL rehearsal v1; no credential storage.
CREATE TABLE administrators(id BIGINT PRIMARY KEY, username TEXT NOT NULL UNIQUE);
  CREATE TABLE documents(id BIGINT PRIMARY KEY, kind TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, revision BIGINT NOT NULL DEFAULT 1, updated_at BIGINT NOT NULL, deleted_at BIGINT, UNIQUE(kind,slug));
  CREATE INDEX documents_kind_recent ON documents(kind, updated_at DESC, id DESC);
  CREATE TABLE revisions(document_id BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, revision BIGINT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY(document_id, revision));
  CREATE TABLE published(document_id BIGINT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE, kind TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, revision BIGINT NOT NULL, published_at BIGINT NOT NULL, UNIQUE(kind,slug));
  CREATE INDEX published_kind_recent ON published(kind, published_at DESC, document_id DESC);
  CREATE TABLE publication_events(id BIGINT PRIMARY KEY, document_id BIGINT NOT NULL REFERENCES documents(id), revision BIGINT NOT NULL, action TEXT NOT NULL, occurred_at BIGINT NOT NULL);
  CREATE TABLE audit_events(id BIGINT PRIMARY KEY, administrator_id BIGINT REFERENCES administrators(id), action TEXT NOT NULL, subject_id BIGINT NOT NULL, occurred_at BIGINT NOT NULL);
CREATE TABLE interaction_policy (key TEXT PRIMARY KEY, enabled BIGINT NOT NULL CHECK(enabled IN (0,1)));
  CREATE TABLE closed_comment_threads (document_id BIGINT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE);
  CREATE TABLE comments (
    id BIGINT PRIMARY KEY,
    document_id BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parent_id BIGINT REFERENCES comments(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
    nickname TEXT NOT NULL,
    text TEXT NOT NULL,
    contact TEXT,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','hidden','deleted')),
    pinned BIGINT NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
    administrator BIGINT NOT NULL DEFAULT 0 CHECK(administrator IN (0,1)),
    created_at BIGINT NOT NULL,
    moderated_at BIGINT
  );
  CREATE INDEX comments_public ON comments(document_id,state,pinned DESC,created_at DESC,id DESC);
  CREATE INDEX comments_review ON comments(state,created_at DESC,id DESC);
  CREATE TABLE reactions (
    document_id BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    visitor_digest TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY(document_id,visitor_digest)
  );
  CREATE TABLE friend_applications (
    id BIGINT PRIMARY KEY,
    url TEXT NOT NULL,
    name TEXT NOT NULL,
    summary TEXT NOT NULL,
    contact TEXT,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','hidden','deleted')),
    created_at BIGINT NOT NULL,
    moderated_at BIGINT
  );
  CREATE UNIQUE INDEX friend_application_active ON friend_applications(url) WHERE state IN ('pending','approved');
  CREATE INDEX friends_review ON friend_applications(state,created_at DESC,id DESC);
CREATE TABLE image_media (
   id TEXT PRIMARY KEY,
   mime TEXT NOT NULL,
   bytes BIGINT NOT NULL,
   served_bytes BIGINT NOT NULL,
   width BIGINT NOT NULL,
   height BIGINT NOT NULL,
   frames BIGINT NOT NULL,
   label TEXT NOT NULL,
   alt TEXT NOT NULL DEFAULT '',
   description TEXT NOT NULL DEFAULT '',
   category TEXT NOT NULL DEFAULT '',
   visible BIGINT NOT NULL DEFAULT 0 CHECK(visible IN (0,1)),
   created_at BIGINT NOT NULL
 );
 CREATE INDEX image_media_recent ON image_media(created_at DESC,id ASC);
CREATE TABLE publication_schedule(
   id BIGINT PRIMARY KEY,
   document_id BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
   revision BIGINT NOT NULL,
   administrator_id BIGINT NOT NULL REFERENCES administrators(id),
   run_at BIGINT NOT NULL,
   created_at BIGINT NOT NULL,
   completed_at BIGINT,
   state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','stale','cancelled'))
 );
 CREATE UNIQUE INDEX publication_schedule_current ON publication_schedule(document_id) WHERE state='queued';
 CREATE INDEX publication_schedule_pending ON publication_schedule(state,run_at,id);
CREATE TABLE site_settings_history (
   revision BIGINT PRIMARY KEY,
   payload TEXT NOT NULL,
   updated_at BIGINT NOT NULL,
   administrator_id BIGINT REFERENCES administrators(id)
 );
 CREATE TABLE site_settings_state (
   id BIGINT PRIMARY KEY CHECK(id=1),
   draft BIGINT NOT NULL REFERENCES site_settings_history(revision),
   published BIGINT REFERENCES site_settings_history(revision)
 );
 CREATE TABLE site_settings_publications (
   revision BIGINT PRIMARY KEY REFERENCES site_settings_history(revision),
   payload TEXT NOT NULL,
   updated_at BIGINT NOT NULL,
   administrator_id BIGINT NOT NULL REFERENCES administrators(id)
 );
