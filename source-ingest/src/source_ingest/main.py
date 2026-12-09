import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import partial
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from source_ingest import __version__
from source_ingest.bibliography import CrossrefClient
from source_ingest.config import Settings
from source_ingest.embeddings import EmbeddingProvider, SentenceTransformerEmbedder
from source_ingest.errors import ServiceError
from source_ingest.parsers.pdf_parser import DoclingPdfParser, PdfParser
from source_ingest.parsers.text_parser import TextParser
from source_ingest.pipeline import IngestPipeline
from source_ingest.quote_verifier import QuoteVerifier
from source_ingest.schemas import (
    EmbedQueryRequest,
    EmbedQueryResponse,
    ErrorDetail,
    ErrorEnvelope,
    HealthResponse,
    IngestRequest,
    IngestResponse,
    OcrMode,
    ReadyResponse,
    SourceKind,
    VerifyQuoteRequest,
    VerifyQuoteResponse,
)
from source_ingest.storage import (
    SafeStorageResolver,
    detect_mime_type,
    read_upload_bounded,
    temp_file_from_bytes,
)

logger = logging.getLogger(__name__)


class CompactUTF8JSONResponse(JSONResponse):
    """Emits unindented compact UTF-8 JSON with raw Cyrillic (ensure_ascii=False)."""

    media_type = "application/json; charset=utf-8"

    def render(self, content: Any) -> bytes:
        return json.dumps(
            content,
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        ).encode("utf-8")


def create_app(
    *,
    settings: Settings | None = None,
    pipeline: IngestPipeline | None = None,
    quote_verifier: QuoteVerifier | None = None,
    embedder: EmbeddingProvider | None = None,
    pdf_parser: PdfParser | None = None,
) -> FastAPI:
    cfg = settings or Settings()
    storage = SafeStorageResolver(
        root_dir=cfg.artifact_storage_dir,
        max_bytes=cfg.max_upload_bytes,
    )
    active_embedder: EmbeddingProvider = embedder or SentenceTransformerEmbedder(
        model_name=cfg.embedding_model,
        device=cfg.embedding_device,
        dim=cfg.embedding_dim,
    )
    active_pdf_parser: PdfParser = pdf_parser or DoclingPdfParser(
        embedding_model=cfg.embedding_model,
        chunk_max_tokens=cfg.chunk_max_tokens,
        ocr_low_text_threshold=cfg.ocr_low_text_threshold,
        ocr_languages=cfg.parse_ocr_languages(),
    )
    active_text_parser = TextParser(chunk_max_tokens=cfg.chunk_max_tokens)
    crossref_client = CrossrefClient(
        timeout_seconds=cfg.crossref_timeout_seconds,
        mailto=cfg.crossref_mailto,
    )
    active_pipeline = pipeline or IngestPipeline(
        settings=cfg,
        storage=storage,
        pdf_parser=active_pdf_parser,
        text_parser=active_text_parser,
        embedder=active_embedder,
        crossref_client=crossref_client,
    )
    active_verifier = quote_verifier or QuoteVerifier(
        default_fuzzy_threshold=cfg.quote_fuzzy_threshold,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if cfg.preload_models:
            logger.info("Preloading embedding model %s", active_embedder.model_name)
            await run_in_threadpool(active_embedder.preload)
        try:
            yield
        finally:
            await crossref_client.aclose()

    app = FastAPI(
        title="Referat AI Source Ingest",
        version=__version__,
        default_response_class=CompactUTF8JSONResponse,
        lifespan=lifespan,
    )

    @app.exception_handler(ServiceError)
    async def _handle_service_error(
        _request: Request, exc: ServiceError
    ) -> CompactUTF8JSONResponse:
        body = ErrorEnvelope(
            error=ErrorDetail(
                code=exc.code,
                message=exc.message,
                details=exc.details,
            )
        )
        return CompactUTF8JSONResponse(
            status_code=exc.status_code,
            content=body.model_dump(exclude_none=True),
        )

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        _request: Request, exc: RequestValidationError
    ) -> CompactUTF8JSONResponse:
        body = ErrorEnvelope(
            error=ErrorDetail(
                code="VALIDATION_ERROR",
                message="Request validation failed.",
                details={"errors": exc.errors()},
            )
        )
        return CompactUTF8JSONResponse(
            status_code=422,
            content=body.model_dump(exclude_none=True),
        )

    @app.exception_handler(Exception)
    async def _handle_unexpected_error(
        _request: Request, exc: Exception
    ) -> CompactUTF8JSONResponse:
        logger.exception("Unhandled error in source-ingest: %s", exc)
        body = ErrorEnvelope(
            error=ErrorDetail(
                code="INTERNAL_ERROR",
                message="Internal processing error.",
            )
        )
        return CompactUTF8JSONResponse(
            status_code=500,
            content=body.model_dump(exclude_none=True),
        )

    @app.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            service="source-ingest",
            version=__version__,
        )

    @app.get("/ready", response_model=ReadyResponse)
    async def ready() -> ReadyResponse:
        return ReadyResponse(
            status="ready",
            embedding_model=active_embedder.model_name,
            embedding_loaded=active_embedder.is_loaded,
            storage_dir_exists=cfg.artifact_storage_dir.exists(),
        )

    @app.post("/ingest", response_model=IngestResponse)
    async def ingest(req: IngestRequest) -> IngestResponse:
        return await active_pipeline.ingest_request(req)

    @app.post("/ingest/upload", response_model=IngestResponse)
    async def ingest_upload(
        file: Annotated[UploadFile, File()],
        source_kind: Annotated[SourceKind, Form()] = "literature",
        ocr_mode: Annotated[OcrMode | None, Form()] = None,
        lookup_crossref: Annotated[bool | None, Form()] = None,
    ) -> IngestResponse:
        data = await read_upload_bounded(file, cfg.max_upload_bytes)
        return await active_pipeline.ingest_bytes(
            data,
            filename=file.filename,
            mime_type=file.content_type,
            source_kind=source_kind,
            ocr_mode=ocr_mode,
            lookup_crossref=lookup_crossref,
        )

    def _verify_stored_quote(req: VerifyQuoteRequest) -> VerifyQuoteResponse:
        path = storage.resolve_existing_file(req.storage_key)
        mime_type = detect_mime_type(path=path, filename=path.name)
        return active_verifier.verify_file(
            path,
            mime_type=mime_type,
            quote_text=req.quote_text,
            claimed_page=req.claimed_page,
            page_window=req.page_window,
            fuzzy_threshold=req.fuzzy_threshold,
        )

    @app.post("/verify-quote", response_model=VerifyQuoteResponse)
    async def verify_quote(req: VerifyQuoteRequest) -> VerifyQuoteResponse:
        return await run_in_threadpool(_verify_stored_quote, req)

    @app.post("/verify-quote/upload", response_model=VerifyQuoteResponse)
    async def verify_quote_upload(
        file: Annotated[UploadFile, File()],
        quote_text: Annotated[str, Form(min_length=1)],
        claimed_page: Annotated[int | None, Form(ge=1)] = None,
        page_window: Annotated[int, Form(ge=0, le=10)] = 1,
        fuzzy_threshold: Annotated[float | None, Form(ge=0.5, le=1.0)] = None,
    ) -> VerifyQuoteResponse:
        data = await read_upload_bounded(file, cfg.max_upload_bytes)
        mime_type = detect_mime_type(
            explicit_mime=file.content_type,
            filename=file.filename,
            header_bytes=data[:16],
        )
        suffix = Path(file.filename or "upload.pdf").suffix or ".pdf"
        with temp_file_from_bytes(data, suffix=suffix) as tmp_path:
            return await run_in_threadpool(
                partial(
                    active_verifier.verify_file,
                    tmp_path,
                    mime_type=mime_type,
                    quote_text=quote_text,
                    claimed_page=claimed_page,
                    page_window=page_window,
                    fuzzy_threshold=fuzzy_threshold,
                )
            )

    @app.post("/embed-query", response_model=EmbedQueryResponse)
    async def embed_query(req: EmbedQueryRequest) -> EmbedQueryResponse:
        items = [req.query] if req.query is not None else list(req.queries or [])
        vectors = await run_in_threadpool(active_embedder.embed_queries, items)
        return EmbedQueryResponse(
            model=active_embedder.model_name,
            dim=active_embedder.dim,
            embedding=vectors[0] if req.query is not None else None,
            embeddings=vectors,
        )

    return app
