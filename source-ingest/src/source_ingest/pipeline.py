from functools import partial
from pathlib import Path

from fastapi.concurrency import run_in_threadpool

from source_ingest.bibliography import (
    CrossrefClient,
    extract_doi,
    extract_pdf_offline_metadata,
    merge_bibliography,
)
from source_ingest.config import Settings
from source_ingest.embeddings import EmbeddingProvider
from source_ingest.errors import FileTooLargeError, UnsupportedMediaTypeError
from source_ingest.parsers.pdf_parser import ParsedPdfResult, PdfParser
from source_ingest.parsers.text_parser import ParsedTextResult, TextParser
from source_ingest.schemas import (
    ExtractedBibliography,
    IngestExcerpt,
    IngestRequest,
    IngestResponse,
    OcrMode,
    SourceKind,
    SupportedMimeType,
)
from source_ingest.storage import (
    SafeStorageResolver,
    compute_bytes_sha256,
    compute_sha256,
    detect_mime_type,
    temp_file_from_bytes,
)
from source_ingest.text_utils import decode_text_bytes


class IngestPipeline:
    """Orchestrates stateless parsing, metadata extraction, and E5 passage embedding."""

    def __init__(
        self,
        *,
        settings: Settings,
        storage: SafeStorageResolver,
        pdf_parser: PdfParser,
        text_parser: TextParser,
        embedder: EmbeddingProvider,
        crossref_client: CrossrefClient,
    ) -> None:
        self.settings = settings
        self.storage = storage
        self.pdf_parser = pdf_parser
        self.text_parser = text_parser
        self.embedder = embedder
        self.crossref_client = crossref_client

    def _resolve_and_hash(
        self,
        storage_key: str,
        *,
        explicit_mime: str | None,
        filename: str | None,
    ) -> tuple[Path, SupportedMimeType, str]:
        path = self.storage.resolve_existing_file(storage_key)
        mime_type = detect_mime_type(
            path=path,
            explicit_mime=explicit_mime,
            filename=filename or path.name,
        )
        sha256 = compute_sha256(path)
        return path, mime_type, sha256

    async def ingest_request(self, req: IngestRequest) -> IngestResponse:
        if req.text is not None:
            return await self._ingest_inline_text(
                text=req.text,
                mime_type=req.mime_type or "text/plain",
                source_kind=req.source_kind,
                filename=req.filename,
                lookup_crossref=req.lookup_crossref,
            )

        if req.storage_key is None:
            raise ValueError('Either "storage_key" or "text" must be provided.')

        path, mime_type, sha256 = await run_in_threadpool(
            partial(
                self._resolve_and_hash,
                req.storage_key,
                explicit_mime=req.mime_type,
                filename=req.filename,
            )
        )
        return await self._ingest_path(
            path=path,
            sha256=sha256,
            mime_type=mime_type,
            filename=req.filename or path.name,
            ocr_mode=req.ocr_mode,
            lookup_crossref=req.lookup_crossref,
        )

    async def ingest_bytes(
        self,
        data: bytes,
        *,
        filename: str | None = None,
        mime_type: str | None = None,
        source_kind: SourceKind = "literature",
        ocr_mode: OcrMode | None = None,
        lookup_crossref: bool | None = None,
    ) -> IngestResponse:
        if len(data) > self.settings.max_upload_bytes:
            raise FileTooLargeError(len(data), self.settings.max_upload_bytes)

        detected_mime = detect_mime_type(
            path=None,
            explicit_mime=mime_type,
            filename=filename,
            header_bytes=data[:16],
        )
        sha256 = compute_bytes_sha256(data)

        if detected_mime != "application/pdf":
            decoded, extra_warnings = decode_text_bytes(data)
            return await self._ingest_inline_text(
                text=decoded,
                mime_type=detected_mime,
                source_kind=source_kind,
                filename=filename,
                lookup_crossref=lookup_crossref,
                sha256_override=sha256,
                extra_warnings=extra_warnings,
            )

        suffix = Path(filename or "upload.pdf").suffix or ".pdf"
        with temp_file_from_bytes(data, suffix=suffix) as tmp_path:
            return await self._ingest_path(
                path=tmp_path,
                sha256=sha256,
                mime_type=detected_mime,
                filename=filename or "upload.pdf",
                ocr_mode=ocr_mode,
                lookup_crossref=lookup_crossref,
            )

    async def _ingest_inline_text(
        self,
        *,
        text: str,
        mime_type: str,
        source_kind: SourceKind,
        filename: str | None,
        lookup_crossref: bool | None,
        sha256_override: str | None = None,
        extra_warnings: list[str] | None = None,
    ) -> IngestResponse:
        detected_mime = detect_mime_type(
            explicit_mime=mime_type,
            filename=filename,
        )
        if detected_mime == "application/pdf":
            raise UnsupportedMediaTypeError(detected_mime)

        encoded_bytes = text.encode("utf-8")
        if len(encoded_bytes) > self.settings.max_upload_bytes:
            raise FileTooLargeError(len(encoded_bytes), self.settings.max_upload_bytes)

        sha256 = sha256_override or compute_bytes_sha256(encoded_bytes)
        parsed: ParsedTextResult = await run_in_threadpool(
            self.text_parser.parse_string,
            text,
            extra_warnings,
        )

        doi = extract_doi(text[:4000])
        title = Path(filename).stem if filename else ""
        if not title and parsed.chunks and parsed.chunks[0].headings:
            title = parsed.chunks[0].headings[0]
        if not title and source_kind == "user_note":
            title = "Заметка исследователя"

        metadata = ExtractedBibliography(
            type="other",
            title=title,
            doi=doi,
            metadata_source="filename" if filename else "none",
        )
        return await self._finalize_ingest(
            mime_type=detected_mime,
            sha256=sha256,
            parsed=parsed,
            metadata=metadata,
            doi=doi,
            lookup_crossref=lookup_crossref,
        )

    async def _ingest_path(
        self,
        *,
        path: Path,
        sha256: str,
        mime_type: SupportedMimeType,
        filename: str,
        ocr_mode: OcrMode | None,
        lookup_crossref: bool | None,
    ) -> IngestResponse:
        effective_ocr = ocr_mode or self.settings.ocr_default_mode

        if mime_type == "application/pdf":
            offline_bib, doi = await run_in_threadpool(
                extract_pdf_offline_metadata,
                path,
                filename,
            )
            parsed: ParsedPdfResult | ParsedTextResult = await run_in_threadpool(
                self.pdf_parser.parse,
                path,
                effective_ocr,
            )
        else:
            parsed = await run_in_threadpool(self.text_parser.parse_file, path)
            doi = extract_doi(parsed.chunks[0].text[:4000]) if parsed.chunks else None
            offline_bib = ExtractedBibliography(
                type="other",
                title=Path(filename).stem,
                doi=doi,
                metadata_source="filename" if filename else "none",
            )

        return await self._finalize_ingest(
            mime_type=mime_type,
            sha256=sha256,
            parsed=parsed,
            metadata=offline_bib,
            doi=doi,
            lookup_crossref=lookup_crossref,
        )

    async def _finalize_ingest(
        self,
        *,
        mime_type: SupportedMimeType,
        sha256: str,
        parsed: ParsedPdfResult | ParsedTextResult,
        metadata: ExtractedBibliography,
        doi: str | None,
        lookup_crossref: bool | None,
    ) -> IngestResponse:
        warnings = list(parsed.warnings)
        use_crossref = (
            lookup_crossref
            if lookup_crossref is not None
            else self.settings.enable_crossref_lookup
        )
        if doi and use_crossref:
            crossref_bib = await self.crossref_client.lookup_doi(doi)
            if crossref_bib is not None:
                metadata = merge_bibliography(metadata, crossref_bib)
            else:
                warnings.append(
                    f"Crossref lookup unavailable for DOI {doi}; used offline metadata."
                )

        embeddings = await run_in_threadpool(
            self.embedder.embed_passages,
            [c.contextualized_text for c in parsed.chunks],
        )

        return _build_response(
            mime_type=mime_type,
            sha256=sha256,
            parsed=parsed,
            metadata=metadata,
            embeddings=embeddings,
            embedder=self.embedder,
            warnings=warnings,
        )


def _build_response(
    *,
    mime_type: SupportedMimeType,
    sha256: str,
    parsed: ParsedPdfResult | ParsedTextResult,
    metadata: ExtractedBibliography,
    embeddings: list[list[float]],
    embedder: EmbeddingProvider,
    warnings: list[str],
) -> IngestResponse:
    excerpts = [
        IngestExcerpt(
            chunk_index=idx,
            page_number=chunk.page_number,
            section_heading=" / ".join(chunk.headings) if chunk.headings else None,
            headings=chunk.headings,
            char_start=chunk.char_start,
            char_end=chunk.char_end,
            text=chunk.text,
            bbox=chunk.bbox,
            embedding=emb,
        )
        for idx, (chunk, emb) in enumerate(zip(parsed.chunks, embeddings, strict=True))
    ]
    return IngestResponse(
        mime_type=mime_type,
        sha256=sha256,
        page_count=parsed.page_count,
        ocr_used=parsed.ocr_used,
        ocr_pages=parsed.ocr_pages,
        embedding_model=embedder.model_name,
        embedding_dim=embedder.dim,
        metadata=metadata,
        excerpts=excerpts,
        warnings=warnings,
    )
