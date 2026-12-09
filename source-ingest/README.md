# `source-ingest`

Stateless Python FastAPI microservice for Referat AI MVP v1 that ingests Russian-language academic sources (PDF, Markdown, plain text / `user_note`) and verifies quotes with PDF bounding boxes.

`source-ingest` is **database-free**: it returns excerpts, 384-dimensional `intfloat/multilingual-e5-small` embeddings, page counts, and bibliographic metadata as compact unindented UTF-8 JSON (`ensure_ascii=False`) for `referat-core` to persist in PostgreSQL (`pgvector` + Russian FTS).

## Features

- **Smart Russian OCR (`Docling` + `EasyOCR`)**: PyMuPDF inspects text density per page first; EasyOCR (`ru`, `en`) runs only when scanned/low-text pages are detected (`ocr_mode=auto`).
- **E5 Token-Budgeted Chunking**: Uses Docling's `HybridChunker` bound to `intfloat/multilingual-e5-small`'s HuggingFace tokenizer (`CHUNK_MAX_TOKENS=450`, safely under E5's 512-token cap), and heading-aware chunking for Markdown/text.
- **Russian-Aware Quote Verification (`POST /verify-quote`)**: Checks exact PyMuPDF matches, dehyphenated wrapped-line matches (`информа-\nционная` -> `информационная`), Russian typography normalization (`ё`/`е`, `«»`, `—`), and `rapidfuzz` fuzzy fallback, returning top-left PDF point `bbox` coordinates.
- **Bibliographic Enrichment**: Extracts offline PDF metadata and DOI, with Crossref REST lookup enabled by default (`ENABLE_CROSSREF_LOOKUP=true`) and non-fatal fallback.

## Running Service & Tests via Docker Compose

All service runs, linting, unit tests, and real-model integration tests run through `docker compose`:

```bash
cd source-ingest

# Build runtime and test stages
docker compose --profile test build

# Start the live service (preloads intfloat/multilingual-e5-small)
docker compose up -d source-ingest

# Run Ruff + full unit & real-model integration tests (including live container HTTP checks)
docker compose --profile test run --rm test

# Stop containers (keeps model_cache volume for fast subsequent runs)
docker compose down
```

## HTTP Endpoints

- `GET /health` — liveness probe
- `GET /ready` — readiness probe (model load + artifact directory status)
- `POST /ingest` — ingest by `storage_key` (under `ARTIFACT_STORAGE_DIR`) or inline `text` (`user_note`)
- `POST /ingest/upload` — `multipart/form-data` dev/test upload ingestion
- `POST /verify-quote` — verify quote against a stored PDF/MD/TXT and return page + `bbox`
- `POST /verify-quote/upload` — `multipart/form-data` dev/test quote verification
- `POST /embed-query` — generate `"query: "`-prefixed 384-dim E5 embeddings for `sources_search`

## Environment Variables

Configured via `.env` (see [`.env.example`](.env.example)) or container environment:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8001` | TCP port the FastAPI/Uvicorn server listens on (`1`–`65535`). |
| `HOST` | `0.0.0.0` | Network interface address the HTTP server binds to. |
| `LOG_LEVEL` | `info` | Service logging verbosity (e.g., `debug`, `info`, `warning`, `error`). |
| `ARTIFACT_STORAGE_DIR` | `/var/lib/referat/artifacts` | Root directory for resolving `storage_key` paths on the shared artifact volume. |
| `MAX_UPLOAD_MB` | `50` | Maximum allowed file or inline text size in MiB (`1`–`500`). |
| `EMBEDDING_MODEL` | `intfloat/multilingual-e5-small` | `sentence-transformers` / HuggingFace model for 384-dim embeddings and E5 tokenization. |
| `EMBEDDING_DEVICE` | `cpu` | PyTorch device used for embedding inference (`cpu`, `cuda`, etc.). |
| `CHUNK_MAX_TOKENS` | `450` | Max token budget per chunk (`64`–`500`), leaving headroom under E5's 512-token limit for `"passage: "` and headings. |
| `OCR_DEFAULT_MODE` | `auto` | Default PDF OCR mode (`auto`, `force`, or `off`) when omitted in requests. |
| `OCR_LOW_TEXT_THRESHOLD` | `40` | Minimum non-whitespace characters on a page before `ocr_mode=auto` treats it as scanned and enables EasyOCR. |
| `OCR_LANGUAGES` | `ru,en` | Comma-separated EasyOCR language codes used by Docling. |
| `ENABLE_CROSSREF_LOOKUP` | `true` | Toggle automatic Crossref DOI bibliographic enrichment (non-fatal fallback to offline metadata). |
| `CROSSREF_TIMEOUT_SECONDS` | `5.0` | HTTP timeout in seconds for Crossref API lookups (`0.1`–`30.0`). |
| `CROSSREF_MAILTO` | *(empty)* | Optional contact email added to the Crossref `User-Agent` header for the polite API pool. |
| `PRELOAD_MODELS` | `false` | Preload the embedding model on startup rather than lazily on first request (`docker-compose.yml` defaults this to `true`). |
| `QUOTE_FUZZY_THRESHOLD` | `0.85` | Default minimum `rapidfuzz` similarity score (`0.5`–`1.0`) for fuzzy quote verification fallback. |
