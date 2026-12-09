import re
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from source_ingest.text_utils import clean_excerpt_text

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?…])\s+")
_WORD_OR_PUNCT_RE = re.compile(r"[а-яА-ЯёЁ]+|[a-zA-Z0-9]+|[^\s]")


@dataclass(slots=True)
class ChunkDraft:
    text: str
    contextualized_text: str
    headings: list[str] = field(default_factory=list)
    page_number: int = 1
    char_start: int = 0
    char_end: int = 0
    bbox: list[list[float]] | None = None
    doc_labels: list[str] = field(default_factory=list)


def estimate_russian_e5_tokens(text: str) -> int:
    """Offline fallback token estimator calibrated for Cyrillic + E5 subword density."""
    if not text:
        return 0
    tokens = _WORD_OR_PUNCT_RE.findall(text)
    estimate = 0
    for tok in tokens:
        if any("а" <= ch.lower() <= "я" or ch.lower() == "ё" for ch in tok):
            estimate += max(1, (len(tok) + 2) // 3)
        else:
            estimate += max(1, (len(tok) + 3) // 4)
    return estimate


class E5HybridChunker:
    """Docling HybridChunker bound to intfloat/multilingual-e5-small HuggingFace tokenizer."""

    def __init__(self, *, model_name: str, max_tokens: int = 450) -> None:
        self.model_name = model_name
        self.max_tokens = max_tokens
        self._chunker: Any = None
        self._lock = threading.Lock()

    def _get_chunker(self) -> Any:
        if self._chunker is not None:
            return self._chunker
        with self._lock:
            if self._chunker is None:
                # Optional ml group + heavy ML imports (>500ms); keep lazy
                from docling.chunking import HybridChunker
                from docling_core.transforms.chunker.tokenizer.huggingface import (
                    HuggingFaceTokenizer,
                )
                from transformers import AutoTokenizer

                hf_tok = AutoTokenizer.from_pretrained(self.model_name)
                tokenizer = HuggingFaceTokenizer(
                    tokenizer=hf_tok,
                    max_tokens=self.max_tokens,
                )
                self._chunker = HybridChunker(tokenizer=tokenizer, merge_peers=True)
        return self._chunker

    def chunk_docling_document(self, dl_doc: Any) -> list[Any]:
        chunker = self._get_chunker()
        return list(chunker.chunk(dl_doc=dl_doc))

    def contextualize(self, chunk: Any) -> str:
        chunker = self._get_chunker()
        return str(chunker.contextualize(chunk=chunk))


class TextSectionChunker:
    """Heading-aware chunker for Markdown, plain text, and student user_note inputs."""

    def __init__(
        self,
        max_tokens: int = 450,
        token_counter: Callable[[str], int] | None = None,
    ) -> None:
        self.max_tokens = max_tokens
        self._token_counter = token_counter or estimate_russian_e5_tokens

    def count_tokens(self, text: str) -> int:
        return self._token_counter(text)

    def chunk_text(self, text: str) -> list[ChunkDraft]:
        cleaned_doc = clean_excerpt_text(text)
        if not cleaned_doc:
            return []

        sections = _split_by_headings(cleaned_doc)
        chunks: list[ChunkDraft] = []

        for headings, body, base_offset in sections:
            section_heading = " / ".join(headings) if headings else None
            heading_prefix = f"{section_heading}\n" if section_heading else ""
            prefix_tokens = self.count_tokens(heading_prefix)
            effective_budget = max(48, self.max_tokens - prefix_tokens)

            segments = _split_paragraphs_and_sentences(
                body=body,
                base_offset=base_offset,
                max_tokens=effective_budget,
                count_tokens=self.count_tokens,
            )

            for seg_text, start_off, end_off in segments:
                contextualized = f"{heading_prefix}{seg_text}".strip()
                chunks.append(
                    ChunkDraft(
                        text=seg_text,
                        contextualized_text=contextualized,
                        headings=list(headings),
                        page_number=1,
                        char_start=start_off,
                        char_end=end_off,
                        bbox=None,
                    )
                )

        return chunks


def _split_by_headings(text: str) -> list[tuple[list[str], str, int]]:
    lines = text.splitlines(keepends=True)
    heading_stack: list[tuple[int, str]] = []
    sections: list[tuple[list[str], str, int]] = []

    buf: list[str] = []
    buf_start = 0
    cursor = 0

    for line in lines:
        stripped = line.rstrip("\r\n")
        match = _HEADING_RE.match(stripped)
        if match:
            if buf:
                raw_buf = "".join(buf)
                body = raw_buf.strip()
                if body:
                    lead_ws = len(raw_buf) - len(raw_buf.lstrip())
                    sections.append(
                        ([h[1] for h in heading_stack], body, buf_start + lead_ws)
                    )
                buf = []

            level = len(match.group(1))
            title = match.group(2).strip()
            heading_stack = [item for item in heading_stack if item[0] < level]
            heading_stack.append((level, title))
            cursor += len(line)
            buf_start = cursor
        else:
            if not buf:
                buf_start = cursor
            buf.append(line)
            cursor += len(line)

    if buf:
        raw_buf = "".join(buf)
        body = raw_buf.strip()
        if body:
            lead_ws = len(raw_buf) - len(raw_buf.lstrip())
            sections.append(([h[1] for h in heading_stack], body, buf_start + lead_ws))
    elif heading_stack and not sections:
        # Document consisted solely of headings
        heading_text = " / ".join(h[1] for h in heading_stack)
        sections.append(([h[1] for h in heading_stack], heading_text, 0))

    return sections


def _split_paragraphs_and_sentences(
    body: str,
    base_offset: int,
    max_tokens: int,
    count_tokens: Callable[[str], int],
) -> list[tuple[str, int, int]]:
    paragraphs: list[tuple[str, int, int]] = []
    for match in re.finditer(r"[^\n]+(?:\n(?!\n)[^\n]+)*", body):
        para_text = match.group(0).strip()
        if para_text:
            paragraphs.append(
                (para_text, base_offset + match.start(), base_offset + match.end())
            )

    if not paragraphs:
        return []

    units: list[tuple[str, int, int]] = []
    for para_text, p_start, p_end in paragraphs:
        if count_tokens(para_text) <= max_tokens:
            units.append((para_text, p_start, p_end))
        else:
            units.extend(
                _split_oversized_paragraph(para_text, p_start, max_tokens, count_tokens)
            )

    grouped: list[tuple[str, int, int]] = []
    cur_parts: list[str] = []
    cur_start = units[0][1]
    cur_end = units[0][2]

    for unit_text, u_start, u_end in units:
        candidate = "\n\n".join([*cur_parts, unit_text]) if cur_parts else unit_text
        if cur_parts and count_tokens(candidate) > max_tokens:
            grouped.append(("\n\n".join(cur_parts), cur_start, cur_end))
            cur_parts = [unit_text]
            cur_start = u_start
            cur_end = u_end
        else:
            if not cur_parts:
                cur_start = u_start
            cur_parts.append(unit_text)
            cur_end = u_end

    if cur_parts:
        grouped.append(("\n\n".join(cur_parts), cur_start, cur_end))

    return grouped


def _split_sentence_by_words(
    *,
    sent: str,
    s_start: int,
    max_tokens: int,
    count_tokens: Callable[[str], int],
) -> list[tuple[str, int, int]]:
    """Hard word-level split preserving exact char offsets regardless of whitespace."""
    word_matches = list(re.finditer(r"\S+", sent))
    pieces: list[tuple[str, int, int]] = []
    cur_words: list[str] = []
    w_start = s_start
    w_end = s_start

    for wm in word_matches:
        word = wm.group(0)
        abs_start = s_start + wm.start()
        abs_end = s_start + wm.end()
        candidate = " ".join([*cur_words, word]) if cur_words else word
        if cur_words and count_tokens(candidate) > max_tokens:
            pieces.append((" ".join(cur_words), w_start, w_end))
            cur_words = [word]
            w_start = abs_start
            w_end = abs_end
            continue
        if not cur_words:
            w_start = abs_start
        cur_words.append(word)
        w_end = abs_end

    if cur_words:
        pieces.append((" ".join(cur_words), w_start, w_end))
    return pieces


def _split_oversized_paragraph(
    para_text: str,
    para_start: int,
    max_tokens: int,
    count_tokens: Callable[[str], int],
) -> list[tuple[str, int, int]]:
    pieces: list[tuple[str, int, int]] = []
    cursor = 0
    for raw_sent in _SENTENCE_SPLIT_RE.split(para_text):
        sent = raw_sent.strip()
        if not sent:
            continue
        pos = para_text.find(sent, cursor)
        if pos == -1:
            pos = cursor
        s_start = para_start + pos
        s_end = s_start + len(sent)
        cursor = pos + len(sent)

        if count_tokens(sent) <= max_tokens:
            pieces.append((sent, s_start, s_end))
        else:
            pieces.extend(
                _split_sentence_by_words(
                    sent=sent,
                    s_start=s_start,
                    max_tokens=max_tokens,
                    count_tokens=count_tokens,
                )
            )
    return pieces
