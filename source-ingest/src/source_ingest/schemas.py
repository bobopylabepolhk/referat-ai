from typing import Any, Literal, Self

from pydantic import BaseModel, Field, model_validator

SourceKind = Literal["literature", "user_note"]
OcrMode = Literal["auto", "force", "off"]
SourceType = Literal["book", "article", "web", "standard", "other"]
MetadataSource = Literal["crossref", "pdf_metadata", "filename", "none"]
SupportedMimeType = Literal["application/pdf", "text/markdown", "text/plain"]
ErrorCode = Literal[
    "UNSAFE_STORAGE_KEY",
    "FILE_NOT_FOUND",
    "FILE_TOO_LARGE",
    "UNSUPPORTED_MEDIA_TYPE",
    "EMPTY_DOCUMENT",
    "INVALID_PDF",
    "INGEST_PROCESSING_ERROR",
    "VALIDATION_ERROR",
    "INTERNAL_ERROR",
]
MatchMethod = Literal[
    "exact_pymupdf",
    "dehyphenated_exact",
    "russian_normalized",
    "fuzzy",
    "text_exact",
    "text_normalized",
    "none",
]


class IngestRequest(BaseModel):
    storage_key: str | None = None
    text: str | None = None
    mime_type: str | None = None
    source_kind: SourceKind = "literature"
    filename: str | None = None
    ocr_mode: OcrMode | None = None
    lookup_crossref: bool | None = None

    @model_validator(mode="after")
    def _require_input(self) -> Self:
        if not self.storage_key and self.text is None:
            raise ValueError('Either "storage_key" or "text" must be provided.')
        if self.storage_key and self.text is not None:
            raise ValueError('Provide either "storage_key" or "text", not both.')
        return self


class ExtractedBibliography(BaseModel):
    type: SourceType = "other"
    authors: str = ""
    title: str = ""
    year: str = ""
    publisher_or_journal: str | None = None
    city: str | None = None
    pages: str | None = None
    doi: str | None = None
    url: str | None = None
    metadata_source: MetadataSource = "none"


class IngestExcerpt(BaseModel):
    chunk_index: int = Field(ge=0)
    page_number: int = Field(ge=1)
    section_heading: str | None = None
    headings: list[str] = Field(default_factory=list)
    char_start: int = Field(ge=0)
    char_end: int = Field(ge=0)
    text: str
    bbox: list[list[float]] | None = None
    embedding: list[float]


class IngestResponse(BaseModel):
    mime_type: SupportedMimeType
    sha256: str
    page_count: int = Field(ge=1)
    ocr_used: bool
    ocr_pages: list[int] = Field(default_factory=list)
    embedding_model: str
    embedding_dim: int = Field(ge=1)
    metadata: ExtractedBibliography
    excerpts: list[IngestExcerpt]
    warnings: list[str] = Field(default_factory=list)


class VerifyQuoteRequest(BaseModel):
    storage_key: str = Field(min_length=1)
    quote_text: str = Field(min_length=1)
    claimed_page: int | None = Field(default=None, ge=1)
    page_window: int = Field(default=1, ge=0, le=10)
    fuzzy_threshold: float | None = Field(default=None, ge=0.5, le=1.0)


class VerifyQuoteResponse(BaseModel):
    verified: bool
    exact: bool
    match_score: float = Field(ge=0.0, le=1.0)
    match_method: MatchMethod
    page: int | None = None
    snippet: str | None = None
    bbox: list[list[float]] | None = None


class EmbedQueryRequest(BaseModel):
    query: str | None = None
    queries: list[str] | None = None

    @model_validator(mode="after")
    def _require_queries(self) -> Self:
        has_single = self.query is not None and bool(self.query.strip())
        has_batch = bool(self.queries) and all(bool(q.strip()) for q in self.queries)
        if not has_single and not has_batch:
            raise ValueError('Provide non-empty "query" or non-empty list "queries".')
        if self.query is not None and self.queries is not None:
            raise ValueError('Provide either "query" or "queries", not both.')
        return self


class EmbedQueryResponse(BaseModel):
    model: str
    dim: int
    embedding: list[float] | None = None
    embeddings: list[list[float]]


class HealthResponse(BaseModel):
    status: Literal["ok"]
    service: str
    version: str


class ReadyResponse(BaseModel):
    status: Literal["ready"]
    embedding_model: str
    embedding_loaded: bool
    storage_dir_exists: bool


class ErrorDetail(BaseModel):
    code: ErrorCode
    message: str
    details: dict[str, Any] | None = None


class ErrorEnvelope(BaseModel):
    error: ErrorDetail
