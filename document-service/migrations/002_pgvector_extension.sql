-- 002_pgvector_extension.sql
-- Enables pgvector for Milestone 2 hybrid search (best-effort when running on pgvector image).
CREATE EXTENSION IF NOT EXISTS vector;
