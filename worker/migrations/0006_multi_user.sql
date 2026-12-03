-- Multi-user: every row now belongs to a user. Existing data is the owner's
-- and is assigned the fixed id 'owner' (worker/users.ts OWNER_ID); the owner's
-- login account takes that id when sign-in arrives.

-- docs: the key becomes (user_id, store, id). SQLite can't alter a primary key,
-- so rebuild the table.
CREATE TABLE docs_new (
  user_id    TEXT    NOT NULL,
  store      TEXT    NOT NULL,
  id         TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  blob       TEXT,
  json       TEXT,
  server_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, store, id)
);
INSERT INTO docs_new (user_id, store, id, updated_at, deleted, blob, json, server_at)
  SELECT 'owner', store, id, updated_at, deleted, blob, json, server_at FROM docs;
DROP TABLE docs;
ALTER TABLE docs_new RENAME TO docs;
CREATE INDEX docs_user_server_at ON docs (user_id, server_at);

-- blob_chunks needs no column: chunks are only reached through docs.blob, which
-- is user-scoped, and new keys start with the user id.

-- Coach usage: the daily cap is per user.
CREATE TABLE coach_usage_new (
  user_id       TEXT    NOT NULL,
  day           TEXT    NOT NULL,
  requests      INTEGER NOT NULL DEFAULT 0,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
INSERT INTO coach_usage_new (user_id, day, requests, input_tokens, output_tokens)
  SELECT 'owner', day, requests, input_tokens, output_tokens FROM coach_usage;
DROP TABLE coach_usage;
ALTER TABLE coach_usage_new RENAME TO coach_usage;

-- Strava: one connection per user. athlete_id routes Strava webhooks to the
-- right user and stops one Strava athlete being linked to two accounts.
CREATE TABLE strava_auth_new (
  user_id       TEXT    PRIMARY KEY,
  athlete_id    INTEGER UNIQUE,
  access_token  TEXT    NOT NULL,
  refresh_token TEXT    NOT NULL,
  expires_at    INTEGER NOT NULL,
  athlete_name  TEXT,
  scope         TEXT    NOT NULL DEFAULT ''
);
INSERT INTO strava_auth_new (user_id, access_token, refresh_token, expires_at, athlete_name, scope)
  SELECT 'owner', access_token, refresh_token, expires_at, athlete_name, scope FROM strava_auth;
DROP TABLE strava_auth;
ALTER TABLE strava_auth_new RENAME TO strava_auth;

-- Connector ride cache (disposable, so not copied: it rebuilds on the next call).
DROP TABLE ride_cache;
CREATE TABLE ride_cache (
  user_id    TEXT    NOT NULL,
  id         TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  json       TEXT    NOT NULL,
  PRIMARY KEY (user_id, id)
);

ALTER TABLE mcp_changes ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
CREATE INDEX mcp_changes_user ON mcp_changes (user_id, id);

-- Chain tracker. Record ids are random and Strava gear/activity ids are global,
-- so those tables only gain a column; settings and meta are keyed by name and
-- are rebuilt with (user_id, key).
ALTER TABLE ct_bikes      ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE ct_chains     ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE ct_installs   ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE ct_lubes      ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE ct_quicklinks ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE ct_rides      ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
CREATE INDEX ct_rides_user_start ON ct_rides (user_id, start_date);

CREATE TABLE ct_settings_new (
  user_id TEXT NOT NULL,
  key     TEXT NOT NULL,
  value   TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
INSERT INTO ct_settings_new (user_id, key, value) SELECT 'owner', key, value FROM ct_settings;
DROP TABLE ct_settings;
ALTER TABLE ct_settings_new RENAME TO ct_settings;

CREATE TABLE ct_meta_new (
  user_id TEXT NOT NULL,
  key     TEXT NOT NULL,
  value   TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
INSERT INTO ct_meta_new (user_id, key, value) SELECT 'owner', key, value FROM ct_meta;
DROP TABLE ct_meta;
ALTER TABLE ct_meta_new RENAME TO ct_meta;
