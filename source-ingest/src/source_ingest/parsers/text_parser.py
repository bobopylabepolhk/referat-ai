from dataclasses import dataclass, field
from pathlib import Path

from source_ingest.chunking import ChunkDraft, TextSectionChunker
from source_ingest.errors import EmptyDocumentError
from source_ingest.text_utils import decode_text_bytes


@dataclass(slots=True)
class ParsedTextResult:
    page_count: int
    ocr_used: bool
    ocr_pages: list[int]
    chunks: list[ChunkDraft]
    warnings: list[str] = field(default_factory=list)


class TextParser:
    """Parses Markdown, plain text files, and inline student user_note inputs."""

    def __init__(self, chunk_max_tokens: int = 450) -> None:
        self._chunker = TextSectionChunker(max_tokens=chunk_max_tokens)

    def parse_file(self, path: Path) -> ParsedTextResult:
        text, warnings = decode_text_bytes(path.read_bytes())
        return self.parse_string(text, extra_warnings=warnings)

    def parse_string(
        self,
        text: str,
        extra_warnings: list[str] | None = None,
    ) -> ParsedTextResult:
        chunks = self._chunker.chunk_text(text)
        if not chunks:
            raise EmptyDocumentError("Text document contains no non-whitespace content.")
        return ParsedTextResult(
            page_count=1,
            ocr_used=False,
            ocr_pages=[],
            chunks=chunks,
            warnings=list(extra_warnings or []),
        )
