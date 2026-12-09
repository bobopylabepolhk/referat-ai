-- 003_referat_core.sql
-- Referat AI semantic context, vetted sources, memory, governance, work intents, and proposals schema.
-- Depends on 001_document_service.sql and 002_pgvector_extension.sql.

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(document_id) ON DELETE CASCADE,
  document_secret TEXT,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_projects_owner_id ON projects (owner_id);
CREATE INDEX IF NOT EXISTS idx_projects_document_id ON projects (document_id);

CREATE TABLE IF NOT EXISTS paper_briefs (
  project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  paper_type TEXT NOT NULL CHECK (paper_type IN ('referat', 'coursework', 'report', 'thesis', 'article')),
  language TEXT NOT NULL DEFAULT 'ru' CHECK (language = 'ru'),
  topic TEXT NOT NULL DEFAULT '',
  object_of_study TEXT NOT NULL DEFAULT '',
  subject_of_study TEXT NOT NULL DEFAULT '',
  aim TEXT NOT NULL DEFAULT '',
  objectives_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  findings_summary TEXT NOT NULL DEFAULT '',
  requirements_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS project_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('literature', 'user_note')),
  source_record_jsonb JSONB NOT NULL,
  storage_key TEXT,
  mime_type TEXT,
  sha256 TEXT,
  page_count INTEGER,
  ocr_used BOOLEAN NOT NULL DEFAULT FALSE,
  ingest_status TEXT NOT NULL CHECK (ingest_status IN ('queued', 'processing', 'ready', 'failed')),
  ingest_error TEXT,
  warnings_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  vetting_status TEXT NOT NULL CHECK (vetting_status IN ('staged', 'vetted', 'excluded')),
  user_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_sources_project_vetting
  ON project_sources (project_id, vetting_status);

CREATE TABLE IF NOT EXISTS source_excerpts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id UUID NOT NULL REFERENCES project_sources(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  page_number INTEGER NOT NULL,
  section_heading TEXT,
  headings TEXT[] NOT NULL DEFAULT '{}',
  char_start INTEGER NOT NULL,
  char_end INTEGER NOT NULL,
  text TEXT NOT NULL,
  tsv TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('russian', text) || to_tsvector('simple', text)
  ) STORED,
  embedding vector(384) NOT NULL,
  bbox_jsonb JSONB
);

CREATE INDEX IF NOT EXISTS idx_source_excerpts_tsv
  ON source_excerpts USING GIN (tsv);

CREATE INDEX IF NOT EXISTS idx_source_excerpts_embedding
  ON source_excerpts USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_source_excerpts_source_page
  ON source_excerpts (project_id, source_id, page_number, chunk_index);

CREATE TABLE IF NOT EXISTS source_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_id UUID NOT NULL REFERENCES project_sources(id) ON DELETE CASCADE,
  quote_text TEXT NOT NULL,
  claimed_page INTEGER,
  verified BOOLEAN NOT NULL,
  exact BOOLEAN NOT NULL,
  match_score REAL NOT NULL,
  match_method TEXT NOT NULL,
  page_number INTEGER,
  snippet TEXT,
  bbox_jsonb JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_source_verifications_project_source
  ON source_verifications (project_id, source_id);

CREATE TABLE IF NOT EXISTS project_memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (
    category IN ('glossary', 'supervisor_feedback', 'rejected_claim', 'decision', 'style_rule')
  ),
  content TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL CHECK (origin IN ('user', 'agent', 'proposal_reject')),
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  reviewed BOOLEAN NOT NULL DEFAULT TRUE,
  embedding vector(384),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_memories_project_cat
  ON project_memories (project_id, category, pinned);

CREATE TABLE IF NOT EXISTS agent_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL,
  context_pack_jsonb JSONB NOT NULL,
  budget_jsonb JSONB NOT NULL,
  tool_calls_window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  tool_calls_in_window INTEGER NOT NULL DEFAULT 0,
  proposals_used INTEGER NOT NULL DEFAULT 0,
  render_checks_used INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_tokens_project_id ON agent_tokens (project_id);

CREATE TABLE IF NOT EXISTS agent_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(document_id) ON DELETE CASCADE,
  base_revision INTEGER NOT NULL,
  rebased_revision INTEGER,
  idempotency_key TEXT,
  agent_label TEXT NOT NULL,
  token_id UUID REFERENCES agent_tokens(id) ON DELETE SET NULL,
  summary TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  operations_jsonb JSONB NOT NULL,
  evidence_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  conflict_nodes_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  validation_preview_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  lint_preview_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'stale', 'partially_accepted', 'accepted', 'rejected')
  ),
  user_feedback TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_proposals_idempotency
  ON agent_proposals (project_id, token_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_proposals_project_status
  ON agent_proposals (project_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS work_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  objective_id TEXT,
  target_section_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('open', 'in_progress', 'drafted', 'verified', 'blocked')
  ),
  tried_queries_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_proposal_id UUID REFERENCES agent_proposals(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_work_intents_project_status
  ON work_intents (project_id, status);

CREATE TABLE IF NOT EXISTS agent_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_id UUID NOT NULL REFERENCES agent_tokens(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  working_state_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_expires_at ON agent_sessions (expires_at);
