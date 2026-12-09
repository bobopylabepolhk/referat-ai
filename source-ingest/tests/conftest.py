import hashlib
import math
from pathlib import Path

import pymupdf
import pytest

from source_ingest.chunking import ChunkDraft
from source_ingest.embeddings import EmbeddingProvider
from source_ingest.parsers.pdf_parser import ParsedPdfResult, PdfParser
from source_ingest.schemas import OcrMode


def find_cyrillic_font() -> Path:
    candidates = [
        Path("C:/Windows/Fonts/DejaVuSans.ttf"),
        Path("C:/Windows/Fonts/arial.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"),
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    raise RuntimeError("No Cyrillic-capable TrueType font found on host OS.")


def create_russian_pdf(
    path: Path,
    pages: list[str],
    metadata: dict[str, str] | None = None,
) -> Path:
    """Create a real searchable Russian Cyrillic PDF using PyMuPDF and a TTF font."""
    font_path = find_cyrillic_font()
    doc = pymupdf.open()
    try:
        for page_text in pages:
            page = doc.new_page(width=595, height=842)
            page.insert_font(fontname="cyr", fontfile=str(font_path))
            y = 72
            for line in page_text.splitlines():
                if line:
                    page.insert_text(
                        (56, y),
                        line,
                        fontname="cyr",
                        fontsize=11,
                    )
                y += 18
        if metadata:
            doc.set_metadata(metadata)
        doc.save(path)
    finally:
        doc.close()
    return path


def create_scanned_empty_pdf(path: Path, num_pages: int = 2) -> Path:
    """Create a PDF with blank/no-text pages to trigger smart OCR detection."""
    doc = pymupdf.open()
    try:
        for _ in range(num_pages):
            page = doc.new_page(width=595, height=842)
            # Draw a rectangle to simulate graphical content with zero native text
            page.draw_rect(pymupdf.Rect(50, 50, 400, 300), color=(0, 0, 0), width=1)
        doc.save(path)
    finally:
        doc.close()
    return path


def create_scanned_russian_pdf(path: Path, text: str) -> Path:
    """Create an image-only Russian PDF (zero native text layer) for EasyOCR testing."""
    font_path = find_cyrillic_font()
    src_doc = pymupdf.open()
    try:
        src_page = src_doc.new_page(width=595, height=842)
        src_page.insert_font(fontname="cyr", fontfile=str(font_path))
        y = 100
        for line in text.splitlines():
            if line:
                src_page.insert_text((56, y), line, fontname="cyr", fontsize=18)
            y += 28
        pix = src_page.get_pixmap(dpi=200)
        img_bytes = pix.tobytes("png")
    finally:
        src_doc.close()

    scan_doc = pymupdf.open()
    try:
        page = scan_doc.new_page(width=595, height=842)
        page.insert_image(pymupdf.Rect(0, 0, 595, 842), stream=img_bytes)
        scan_doc.save(path)
    finally:
        scan_doc.close()
    return path


class FakeEmbedder(EmbeddingProvider):
    """Deterministic 384-dim L2-normalized embedder tracking passage/query prefixes."""

    def __init__(self, model_name: str = "intfloat/multilingual-e5-small", dim: int = 384) -> None:
        self._model_name = model_name
        self._dim = dim
        self._loaded = False
        self.passage_calls: list[list[str]] = []
        self.query_calls: list[list[str]] = []

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def dim(self) -> int:
        return self._dim

    @property
    def is_loaded(self) -> bool:
        return self._loaded

    def preload(self) -> None:
        self._loaded = True

    def _vector_for(self, prefixed_text: str) -> list[float]:
        digest = hashlib.sha256(prefixed_text.encode("utf-8")).digest()
        raw = [((digest[i % len(digest)] / 255.0) - 0.5) for i in range(self._dim)]
        norm = math.sqrt(sum(v * v for v in raw)) or 1.0
        return [round(v / norm, 6) for v in raw]

    def embed_passages(self, texts: list[str]) -> list[list[float]]:
        self._loaded = True
        self.passage_calls.append(list(texts))
        return [self._vector_for(f"passage: {t}") for t in texts]

    def embed_queries(self, queries: list[str]) -> list[list[float]]:
        self._loaded = True
        self.query_calls.append(list(queries))
        return [self._vector_for(f"query: {q}") for q in queries]


class FakePdfParser(PdfParser):
    """Fast deterministic PDF parser using PyMuPDF text for API/pipeline unit tests."""

    def __init__(self) -> None:
        self.calls: list[tuple[Path, OcrMode]] = []

    def parse(self, pdf_path: Path, ocr_mode: OcrMode) -> ParsedPdfResult:
        self.calls.append((pdf_path, ocr_mode))
        chunks: list[ChunkDraft] = []
        ocr_pages: list[int] = []
        with pymupdf.open(pdf_path) as doc:
            page_count = doc.page_count
            for idx in range(page_count):
                text = doc[idx].get_text("text").strip()
                if len("".join(text.split())) < 40 and ocr_mode != "off":
                    ocr_pages.append(idx + 1)
                    text = text or f"Распознанный OCR текст страницы {idx + 1}."
                if text:
                    chunks.append(
                        ChunkDraft(
                            text=text,
                            contextualized_text=f"Раздел {idx + 1}\n{text}",
                            headings=[f"Раздел {idx + 1}"],
                            page_number=idx + 1,
                            char_start=0,
                            char_end=len(text),
                            bbox=[[56.0, 56.0, 480.0, 140.0]],
                        )
                    )
        return ParsedPdfResult(
            page_count=page_count,
            ocr_used=bool(ocr_pages) or ocr_mode == "force",
            ocr_pages=ocr_pages,
            chunks=chunks,
            warnings=[f"OCR applied to pages: {ocr_pages}"] if ocr_pages else [],
        )


@pytest.fixture()
def storage_dir(tmp_path: Path) -> Path:
    root = tmp_path / "artifacts"
    root.mkdir(parents=True, exist_ok=True)
    return root
