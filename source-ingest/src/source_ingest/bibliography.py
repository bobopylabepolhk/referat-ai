import logging
import re
from pathlib import Path
from urllib.parse import quote

import httpx
import pymupdf

from source_ingest.errors import InvalidPdfError
from source_ingest.pdf_utils import open_pdf_document
from source_ingest.schemas import ExtractedBibliography, SourceType

logger = logging.getLogger(__name__)

_DOI_RE = re.compile(r"\b(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)")
_YEAR_RE = re.compile(r"(19\d{2}|20\d{2})")
_GOST_RE = re.compile(r"^\s*(?:ГОСТ|GOST)\b", re.IGNORECASE)

_CROSSREF_TYPE_MAP: dict[str, SourceType] = {
    "journal-article": "article",
    "proceedings-article": "article",
    "posted-content": "article",
    "book": "book",
    "monograph": "book",
    "book-chapter": "book",
    "edited-book": "book",
    "reference-book": "book",
    "standard": "standard",
    "report": "other",
    "dissertation": "other",
}


def extract_doi(text: str) -> str | None:
    if not text:
        return None
    match = _DOI_RE.search(text)
    if not match:
        return None
    return match.group(1).rstrip(".,;)]>\"'")


def _extract_year(raw: str | None) -> str:
    if not raw:
        return ""
    match = _YEAR_RE.search(raw)
    return match.group(1) if match else ""


def _filename_title(filename: str | None) -> str:
    if not filename:
        return ""
    stem = Path(filename).stem
    return re.sub(r"[_]+", " ", stem).strip()


def extract_pdf_metadata_from_doc(
    doc: pymupdf.Document,
    *,
    fallback_filename: str | None = None,
    page_texts: list[str] | None = None,
) -> tuple[ExtractedBibliography, str | None]:
    """Extract PDF metadata and DOI from an open PyMuPDF document."""
    if doc.needs_pass:
        raise InvalidPdfError("PDF is password-protected and cannot be read.")

    meta = doc.metadata or {}
    raw_title = (meta.get("title") or "").strip()
    raw_author = (meta.get("author") or "").strip()
    year = _extract_year(meta.get("creationDate")) or _extract_year(meta.get("modDate"))

    sample_chunks: list[str] = [
        raw_title,
        meta.get("subject") or "",
        meta.get("keywords") or "",
    ]
    if page_texts is not None:
        sample_chunks.extend(page_texts[:2])
    else:
        for page_idx in range(min(2, doc.page_count)):
            sample_chunks.append(doc[page_idx].get_text("text"))

    combined_sample = "\n".join(sample_chunks)
    doi = extract_doi(combined_sample)
    fallback_name = fallback_filename or (Path(doc.name).name if getattr(doc, "name", "") else None)
    title = raw_title or _filename_title(fallback_name)

    source_type: SourceType = "other"
    first_page_text = sample_chunks[3] if len(sample_chunks) > 3 else ""
    if _GOST_RE.match(title) or _GOST_RE.match(first_page_text):
        source_type = "standard"
    elif doi:
        source_type = "article"

    metadata_source = (
        "pdf_metadata"
        if (raw_title or raw_author or year)
        else ("filename" if title else "none")
    )
    bib = ExtractedBibliography(
        type=source_type,
        authors=raw_author,
        title=title,
        year=year,
        doi=doi,
        metadata_source=metadata_source,
    )
    return bib, doi


def extract_pdf_offline_metadata(
    pdf_path: Path,
    fallback_filename: str | None = None,
) -> tuple[ExtractedBibliography, str | None]:
    """Extract PDF metadata and DOI from metadata/first 2 pages using PyMuPDF."""
    with open_pdf_document(pdf_path) as doc:
        return extract_pdf_metadata_from_doc(
            doc,
            fallback_filename=fallback_filename or pdf_path.name,
        )


def _format_crossref_authors(authors_raw: object) -> str:
    if not isinstance(authors_raw, list):
        return ""
    formatted: list[str] = []
    for item in authors_raw[:10]:
        if not isinstance(item, dict):
            continue
        family = str(item.get("family") or "").strip()
        given = str(item.get("given") or "").strip()
        name = str(item.get("name") or "").strip()
        if family:
            initials = " ".join(f"{part[0]}." for part in re.split(r"[\s-]+", given) if part)
            formatted.append(f"{family} {initials}".strip())
        elif name:
            formatted.append(name)
    return ", ".join(formatted)


def _extract_crossref_year(message: dict[str, object]) -> str:
    for key in ("published-print", "published-online", "issued", "created"):
        node = message.get(key)
        if not isinstance(node, dict):
            continue
        date_parts = node.get("date-parts")
        if not isinstance(date_parts, list) or not date_parts:
            continue
        first_part = date_parts[0]
        if isinstance(first_part, list) and first_part:
            return str(first_part[0])
    return ""


def parse_crossref_message(message: dict[str, object], doi: str) -> ExtractedBibliography:
    raw_type = str(message.get("type") or "").lower()
    source_type: SourceType = _CROSSREF_TYPE_MAP.get(raw_type, "other")

    titles = message.get("title")
    title = str(titles[0]).strip() if isinstance(titles, list) and titles else ""

    container = message.get("container-title")
    publisher_or_journal = (
        str(container[0]).strip()
        if isinstance(container, list) and container
        else (str(message.get("publisher") or "").strip() or None)
    )

    city = str(message.get("publisher-location") or "").strip() or None
    pages = str(message.get("page") or "").strip() or None
    url = str(message.get("URL") or "").strip() or None
    authors = _format_crossref_authors(message.get("author"))
    year = _extract_crossref_year(message)

    return ExtractedBibliography(
        type=source_type,
        authors=authors,
        title=title,
        year=year,
        publisher_or_journal=publisher_or_journal,
        city=city,
        pages=pages,
        doi=doi,
        url=url,
        metadata_source="crossref",
    )


class CrossrefClient:
    """Async Crossref REST client with connection pooling and non-fatal fallback."""

    def __init__(self, *, timeout_seconds: float = 5.0, mailto: str = "") -> None:
        self.timeout_seconds = timeout_seconds
        self.mailto = mailto.strip()
        self._client: httpx.AsyncClient | None = None

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            ua = "ReferatAI-SourceIngest/0.1"
            if self.mailto:
                ua = f"{ua} (mailto:{self.mailto})"
            self._client = httpx.AsyncClient(
                timeout=self.timeout_seconds,
                headers={"User-Agent": ua, "Accept": "application/json"},
            )
        return self._client

    async def aclose(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    async def lookup_doi(self, doi: str) -> ExtractedBibliography | None:
        encoded_doi = quote(doi, safe="")
        url = f"https://api.crossref.org/works/{encoded_doi}"

        try:
            client = self._get_client()
            response = await client.get(url)
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning("Crossref lookup failed for DOI %s: %s", doi, exc)
            return None

        message = payload.get("message") if isinstance(payload, dict) else None
        if not isinstance(message, dict):
            return None
        return parse_crossref_message(message, doi=doi)


def merge_bibliography(
    offline: ExtractedBibliography,
    crossref: ExtractedBibliography | None,
) -> ExtractedBibliography:
    if crossref is None:
        return offline
    return ExtractedBibliography(
        type=crossref.type if crossref.type != "other" else offline.type,
        authors=crossref.authors or offline.authors,
        title=crossref.title or offline.title,
        year=crossref.year or offline.year,
        publisher_or_journal=crossref.publisher_or_journal or offline.publisher_or_journal,
        city=crossref.city or offline.city,
        pages=crossref.pages or offline.pages,
        doi=crossref.doi or offline.doi,
        url=crossref.url or offline.url,
        metadata_source="crossref",
    )
