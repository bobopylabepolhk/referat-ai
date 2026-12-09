import ctypes
import gc
import importlib.util
import logging
import os
import ssl
import sys
import threading
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from source_ingest.chunking import ChunkDraft, E5HybridChunker
from source_ingest.errors import EmptyDocumentError, IngestProcessingError
from source_ingest.pdf_utils import open_pdf_document
from source_ingest.schemas import OcrMode
from source_ingest.text_utils import clean_excerpt_text

logger = logging.getLogger(__name__)


@dataclass(slots=True)
class PdfInspectionResult:
    page_count: int
    page_char_counts: list[int]
    low_text_pages: list[int]
    page_texts: list[str]


@dataclass(slots=True)
class ParsedPdfResult:
    page_count: int
    ocr_used: bool
    ocr_pages: list[int]
    chunks: list[ChunkDraft]
    warnings: list[str] = field(default_factory=list)


class PdfParser(ABC):
    """Abstract interface for PDF layout and OCR parsers."""

    @abstractmethod
    def parse(self, pdf_path: Path, ocr_mode: OcrMode) -> ParsedPdfResult: ...


def inspect_pdf(pdf_path: Path, *, low_text_threshold: int = 40) -> PdfInspectionResult:
    """Inspect native text density per page via PyMuPDF to decide smart OCR fallback."""
    page_char_counts: list[int] = []
    low_text_pages: list[int] = []
    page_texts: list[str] = []

    with open_pdf_document(pdf_path) as doc:
        page_count = doc.page_count
        if page_count == 0:
            raise EmptyDocumentError("PDF contains zero pages.")

        for idx in range(page_count):
            raw_text = doc[idx].get_text("text")
            page_texts.append(raw_text)
            non_ws_len = len("".join(raw_text.split()))
            page_char_counts.append(non_ws_len)
            if non_ws_len < low_text_threshold:
                low_text_pages.append(idx + 1)

    return PdfInspectionResult(
        page_count=page_count,
        page_char_counts=page_char_counts,
        low_text_pages=low_text_pages,
        page_texts=page_texts,
    )


def _build_docling_converter(
    *,
    do_ocr: bool,
    force_full_page_ocr: bool,
    ocr_languages: list[str],
) -> Any:
    # Optional ml group + heavy PyTorch/Docling imports (>800ms); keep lazy
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import EasyOcrOptions, PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    pipeline_options = PdfPipelineOptions(
        do_ocr=do_ocr,
        do_table_structure=not do_ocr,
    )
    if do_ocr:
        _ensure_ssl_ca_bundle()
        if "mode" in getattr(EasyOcrOptions, "model_fields", {}):
            from docling.datamodel.pipeline_options import OcrMode as DoclingOcrMode

            ocr_mode_val = (
                DoclingOcrMode.FULL_PAGE if force_full_page_ocr else DoclingOcrMode.DEFAULT
            )
            pipeline_options.ocr_options = EasyOcrOptions(
                lang=ocr_languages,
                mode=ocr_mode_val,
                scale=2.0,
            )
        else:
            pipeline_options.ocr_options = EasyOcrOptions(
                lang=ocr_languages,
                force_full_page_ocr=force_full_page_ocr,
            )

    return DocumentConverter(
        format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline_options)}
    )


def _extract_chunk_location(
    doc_items: list[Any],
    pages_map: dict[Any, Any],
) -> tuple[int, list[list[float]]]:
    first_page: int | None = None
    bboxes: list[list[float]] = []

    for item in doc_items:
        for prov in getattr(item, "prov", []) or []:
            prov_page = int(getattr(prov, "page_no", 0) or 0)
            if first_page is None and prov_page >= 1:
                first_page = prov_page
            bbox_obj = getattr(prov, "bbox", None)
            if bbox_obj is None:
                continue
            page_meta = pages_map.get(prov_page)
            page_size = getattr(page_meta, "size", None)
            page_height = float(getattr(page_size, "height", 0.0) or 0.0)
            tl_bbox = (
                bbox_obj.to_top_left_origin(page_height)
                if page_height > 0.0 and hasattr(bbox_obj, "to_top_left_origin")
                else bbox_obj
            )
            bboxes.append(
                [
                    round(float(tl_bbox.l), 2),
                    round(float(tl_bbox.t), 2),
                    round(float(tl_bbox.r), 2),
                    round(float(tl_bbox.b), 2),
                ]
            )

    return first_page or 1, bboxes


class DoclingPdfParser(PdfParser):
    """Docling layout + table + EasyOCR(ru,en) parser with E5 HybridChunker."""

    def __init__(
        self,
        *,
        embedding_model: str,
        chunk_max_tokens: int = 450,
        ocr_low_text_threshold: int = 40,
        ocr_languages: list[str] | None = None,
    ) -> None:
        self.embedding_model = embedding_model
        self.chunk_max_tokens = chunk_max_tokens
        self.ocr_low_text_threshold = ocr_low_text_threshold
        self.ocr_languages = ocr_languages or ["ru", "en"]
        self._chunker = E5HybridChunker(
            model_name=embedding_model,
            max_tokens=chunk_max_tokens,
        )
        self._converters: dict[tuple[bool, bool], Any] = {}
        self._lock = threading.Lock()

    def _get_converter(self, *, do_ocr: bool, force_full_page_ocr: bool) -> Any:
        key = (do_ocr, force_full_page_ocr)
        if key in self._converters:
            return self._converters[key]
        with self._lock:
            if key in self._converters:
                return self._converters[key]
            # Keep at most one Docling pipeline resident in RAM for constrained hosts
            if self._converters:
                self._converters.clear()
                gc.collect()
                _malloc_trim()
            self._converters[key] = _build_docling_converter(
                do_ocr=do_ocr,
                force_full_page_ocr=force_full_page_ocr,
                ocr_languages=self.ocr_languages,
            )
            return self._converters[key]

    def parse(self, pdf_path: Path, ocr_mode: OcrMode) -> ParsedPdfResult:
        inspection = inspect_pdf(pdf_path, low_text_threshold=self.ocr_low_text_threshold)
        warnings: list[str] = []

        if ocr_mode == "off":
            do_ocr = False
            force_full_page = False
            ocr_pages: list[int] = []
        elif ocr_mode == "force":
            do_ocr = True
            force_full_page = True
            ocr_pages = list(range(1, inspection.page_count + 1))
        else:  # "auto"
            do_ocr = len(inspection.low_text_pages) > 0
            force_full_page = False
            ocr_pages = list(inspection.low_text_pages)

        try:
            converter = self._get_converter(
                do_ocr=do_ocr,
                force_full_page_ocr=force_full_page,
            )
            conv_res = converter.convert(str(pdf_path))
            dl_doc = conv_res.document
            raw_chunks = self._chunker.chunk_docling_document(dl_doc)
        except EmptyDocumentError:
            raise
        except Exception as exc:
            raise IngestProcessingError(
                f"Docling failed to parse PDF: {exc}",
                details={"ocr_used": do_ocr},
            ) from exc

        chunks = self._extract_chunks(
            dl_doc=dl_doc,
            raw_chunks=raw_chunks,
            page_texts=inspection.page_texts,
        )
        if not chunks:
            raise EmptyDocumentError("No usable text chunks could be extracted from PDF.")

        if do_ocr and ocr_pages:
            warnings.append(f"OCR applied to pages: {ocr_pages}")

        return ParsedPdfResult(
            page_count=inspection.page_count,
            ocr_used=do_ocr,
            ocr_pages=ocr_pages,
            chunks=chunks,
            warnings=warnings,
        )

    def _extract_chunks(
        self,
        *,
        dl_doc: Any,
        raw_chunks: list[Any],
        page_texts: list[str],
    ) -> list[ChunkDraft]:
        ignored_labels = _get_ignored_doc_labels()
        pages_map = getattr(dl_doc, "pages", {}) or {}
        cleaned_page_texts = [clean_excerpt_text(t) for t in page_texts]
        page_cursors: dict[int, int] = {}
        drafts: list[ChunkDraft] = []

        for chunk in raw_chunks:
            meta = getattr(chunk, "meta", None)
            doc_items = list(getattr(meta, "doc_items", []) or [])
            labels = [getattr(item, "label", None) for item in doc_items]

            if _is_header_footer_only(labels, ignored_labels):
                continue

            cleaned_text = clean_excerpt_text(str(getattr(chunk, "text", "") or ""))
            if not cleaned_text:
                continue

            raw_headings = getattr(meta, "headings", []) or []
            headings = [str(h).strip() for h in raw_headings if str(h).strip()]
            contextualized = clean_excerpt_text(self._chunker.contextualize(chunk)) or cleaned_text

            page_number, bboxes = _extract_chunk_location(doc_items, pages_map)
            char_start, char_end = _locate_char_span(
                chunk_text=cleaned_text,
                page_texts=cleaned_page_texts,
                page_number=page_number,
                page_cursor=page_cursors.get(page_number, 0),
            )
            page_cursors[page_number] = char_end

            drafts.append(
                ChunkDraft(
                    text=cleaned_text,
                    contextualized_text=contextualized,
                    headings=headings,
                    page_number=page_number,
                    char_start=char_start,
                    char_end=char_end,
                    bbox=bboxes or None,
                    doc_labels=[str(lbl) for lbl in labels if lbl is not None],
                )
            )

        return drafts


def _is_header_footer_only(labels: list[Any], ignored_labels: set[Any]) -> bool:
    if not labels:
        return False
    return all(
        lbl in ignored_labels
        or str(getattr(lbl, "value", lbl)).lower() in ("page_header", "page_footer")
        for lbl in labels
    )


def _locate_char_span(
    *,
    chunk_text: str,
    page_texts: list[str],
    page_number: int,
    page_cursor: int,
) -> tuple[int, int]:
    if 1 <= page_number <= len(page_texts):
        page_text = page_texts[page_number - 1]
        probe = chunk_text[:64].strip()
        if probe:
            pos = page_text.find(probe, page_cursor)
            if pos == -1 and page_cursor > 0:
                pos = page_text.find(probe)
            if pos != -1:
                return pos, min(len(page_text), pos + len(chunk_text))
    return page_cursor, page_cursor + len(chunk_text)


def _get_ignored_doc_labels() -> set[Any]:
    if importlib.util.find_spec("docling_core.types.doc") is None:
        return {"page_header", "page_footer"}
    # Conditional feature import: docling_core is in optional ml group
    from docling_core.types.doc import DocItemLabel

    return {DocItemLabel.PAGE_HEADER, DocItemLabel.PAGE_FOOTER}


def _ensure_ssl_ca_bundle() -> None:
    """Ensure urllib.request (used by EasyOCR weight downloads) has a CA bundle on Windows."""
    if os.environ.get("SSL_CERT_FILE") or ssl.get_default_verify_paths().cafile:
        return
    if importlib.util.find_spec("certifi") is None:
        return
    # Conditional import: certifi is only needed when OpenSSL lacks a default CA bundle
    import certifi

    os.environ["SSL_CERT_FILE"] = certifi.where()


def _malloc_trim() -> None:
    """Return freed glibc heap arenas to the OS on Linux after evicting ML pipelines."""
    if sys.platform != "linux":
        return
    try:
        ctypes.CDLL("libc.so.6").malloc_trim(0)
    except OSError as exc:
        logger.debug("malloc_trim unavailable: %s", exc)
