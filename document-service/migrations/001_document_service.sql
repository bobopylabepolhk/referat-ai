-- 001_document_service.sql
-- Core PostgreSQL schema for Referat AI document persistence & PDF rendering service.
-- Compatible with PostgreSQL 14+ and 16+.

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT NOT NULL,
  version TEXT NOT NULL,
  name TEXT NOT NULL,
  spec_jsonb JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, version)
);

CREATE TABLE IF NOT EXISTS documents (
  document_id TEXT PRIMARY KEY,
  owner_id TEXT,
  current_revision INTEGER NOT NULL DEFAULT 0,
  document_secret_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS document_revisions (
  document_id TEXT NOT NULL REFERENCES documents(document_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  parent_revision INTEGER,
  snapshot_jsonb JSONB NOT NULL,
  snapshot_hash TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  profile_version TEXT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (document_id, revision)
);

CREATE TABLE IF NOT EXISTS document_members (
  document_id TEXT NOT NULL REFERENCES documents(document_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'reviewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (document_id, user_id)
);

CREATE TABLE IF NOT EXISTS document_attachments (
  document_id TEXT NOT NULL REFERENCES documents(document_id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg')),
  byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (document_id, attachment_id)
);

CREATE TABLE IF NOT EXISTS revision_attachments (
  document_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  attachment_id TEXT NOT NULL,
  PRIMARY KEY (document_id, revision, attachment_id),
  FOREIGN KEY (document_id, revision)
    REFERENCES document_revisions(document_id, revision)
    ON DELETE CASCADE,
  FOREIGN KEY (document_id, attachment_id)
    REFERENCES document_attachments(document_id, attachment_id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS save_idempotency_keys (
  scope_hash TEXT NOT NULL,
  document_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_jsonb JSONB NOT NULL,
  resulting_revision INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope_hash, document_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_save_idempotency_expires_at
  ON save_idempotency_keys (expires_at);

CREATE TABLE IF NOT EXISTS render_jobs (
  job_id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  owner_id TEXT,
  job_secret_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'succeeded', 'failed')),
  input_hash TEXT NOT NULL,
  input_storage_key TEXT NOT NULL,
  pdf_storage_key TEXT,
  pdf_byte_length INTEGER,
  pdf_sha256 TEXT,
  error_code TEXT,
  error_message TEXT,
  error_node_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_render_jobs_expires_at
  ON render_jobs (expires_at);
