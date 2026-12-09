import re
from dataclasses import dataclass
from pathlib import Path

import pymupdf
from rapidfuzz import fuzz

from source_ingest.pdf_utils import open_pdf_document
from source_ingest.schemas import SupportedMimeType, VerifyQuoteResponse
from source_ingest.text_utils import (
    decode_text_bytes,
    normalize_russian_for_matching,
    normalize_whitespace,
    repair_russian_hyphenation,
)

_LOWER_LETTER_RE = re.compile(r"^[а-яёa-z]")


@dataclass(slots=True)
class _WordSpan:
    line_key: tuple[int, int]
    rect: tuple[float, float, float, float]
    raw_word: str
    dehyphen_start: int
    dehyphen_end: int
    norm_start: int
    norm_end: int


def build_page_search_order(
    page_count: int,
    claimed_page: int | None,
    page_window: int,
) -> list[int]:
    """Return 1-indexed page numbers ordered by claimed_page -> window -> remaining."""
    if page_count <= 0:
        return []
    if claimed_page is None or claimed_page < 1 or claimed_page > page_count:
        return list(range(1, page_count + 1))

    ordered: list[int] = [claimed_page]
    seen = {claimed_page}
    for offset in range(1, page_window + 1):
        for candidate in (claimed_page - offset, claimed_page + offset):
            if 1 <= candidate <= page_count and candidate not in seen:
                ordered.append(candidate)
                seen.add(candidate)

    for page_num in range(1, page_count + 1):
        if page_num not in seen:
            ordered.append(page_num)
    return ordered


def _merge_rects_by_line(spans: list[_WordSpan]) -> list[list[float]]:
    if not spans:
        return []
    grouped: dict[tuple[int, int], list[tuple[float, float, float, float]]] = {}
    for sp in spans:
        grouped.setdefault(sp.line_key, []).append(sp.rect)

    merged: list[list[float]] = []
    for rects in grouped.values():
        x0 = min(r[0] for r in rects)
        y0 = min(r[1] for r in rects)
        x1 = max(r[2] for r in rects)
        y1 = max(r[3] for r in rects)
        merged.append([round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)])
    return merged


def _build_word_index(page: pymupdf.Page) -> tuple[str, str, list[_WordSpan]]:
    raw_words = page.get_text("words", sort=True)
    # PyMuPDF word tuple: (x0, y0, x1, y1, "word", block_no, line_no, word_no)
    sorted_words = sorted(raw_words, key=lambda w: (int(w[5]), int(w[6]), int(w[7])))

    dehyphen_parts: list[str] = []
    norm_parts: list[str] = []
    spans: list[_WordSpan] = []

    dehyphen_cursor = 0
    norm_cursor = 0
    join_with_prev = False
    total = len(sorted_words)

    for idx, entry in enumerate(sorted_words):
        x0, y0, x1, y1, text, block_no, line_no, _ = entry
        word_text = str(text).replace("\u00ad", "")
        line_key = (int(block_no), int(line_no))
        rect = (float(x0), float(y0), float(x1), float(y1))

        is_hyphen_break = False
        if word_text.endswith("-") and len(word_text) >= 2 and idx + 1 < total:
            _, _, _, _, ntext, nblock, nline, _ = sorted_words[idx + 1]
            next_word = str(ntext).replace("\u00ad", "")
            next_line_key = (int(nblock), int(nline))
            if next_line_key != line_key and _LOWER_LETTER_RE.match(next_word):
                is_hyphen_break = True

        if dehyphen_parts and not join_with_prev:
            dehyphen_parts.append(" ")
            dehyphen_cursor += 1
            norm_parts.append(" ")
            norm_cursor += 1

        emit_word = word_text[:-1] if is_hyphen_break else word_text
        norm_word = normalize_russian_for_matching(emit_word)

        d_start = dehyphen_cursor
        dehyphen_parts.append(emit_word)
        dehyphen_cursor += len(emit_word)

        n_start = norm_cursor
        norm_parts.append(norm_word)
        norm_cursor += len(norm_word)

        spans.append(
            _WordSpan(
                line_key=line_key,
                rect=rect,
                raw_word=word_text,
                dehyphen_start=d_start,
                dehyphen_end=dehyphen_cursor,
                norm_start=n_start,
                norm_end=norm_cursor,
            )
        )
        join_with_prev = is_hyphen_break

    return "".join(dehyphen_parts), "".join(norm_parts), spans


def _spans_covering_range(
    spans: list[_WordSpan],
    start: int,
    end: int,
    *,
    use_norm: bool,
) -> list[_WordSpan]:
    matched: list[_WordSpan] = []
    for sp in spans:
        sp_start = sp.norm_start if use_norm else sp.dehyphen_start
        sp_end = sp.norm_end if use_norm else sp.dehyphen_end
        if sp_end > start and sp_start < end:
            matched.append(sp)
    return matched


def _snippet_from_spans(dehyphen_text: str, matched_spans: list[_WordSpan]) -> str:
    if not matched_spans:
        return ""
    start = matched_spans[0].dehyphen_start
    end = matched_spans[-1].dehyphen_end
    return dehyphen_text[start:end].strip()


def _first_occurrence_rects(rects: list[pymupdf.Rect]) -> list[list[float]]:
    if not rects:
        return []
    selected = [rects[0]]
    for curr in rects[1:]:
        prev = selected[-1]
        line_height = max(float(prev.height), float(curr.height), 8.0)
        if curr.y0 < prev.y0 - line_height * 0.5:
            break
        if (curr.y0 - prev.y1) > line_height * 2.5:
            break
        selected.append(curr)
    return [
        [round(float(r.x0), 2), round(float(r.y0), 2), round(float(r.x1), 2), round(float(r.y1), 2)]
        for r in selected
    ]


def _try_exact_page_match(
    page: pymupdf.Page,
    *,
    page_num: int,
    quote_text: str,
    collapsed_quote: str,
    dehyphen_text: str,
    spans: list[_WordSpan],
) -> VerifyQuoteResponse | None:
    rects = page.search_for(quote_text)
    if not rects and collapsed_quote != quote_text:
        rects = page.search_for(collapsed_quote)
    if rects:
        return VerifyQuoteResponse(
            verified=True,
            exact=True,
            match_score=1.0,
            match_method="exact_pymupdf",
            page=page_num,
            snippet=collapsed_quote,
            bbox=_first_occurrence_rects(rects),
        )

    if not spans:
        return None
    pos = dehyphen_text.find(collapsed_quote)
    if pos == -1:
        return None
    matched = _spans_covering_range(spans, pos, pos + len(collapsed_quote), use_norm=False)
    return VerifyQuoteResponse(
        verified=True,
        exact=True,
        match_score=1.0,
        match_method="dehyphenated_exact",
        page=page_num,
        snippet=_snippet_from_spans(dehyphen_text, matched) or collapsed_quote,
        bbox=_merge_rects_by_line(matched),
    )


def _try_non_exact_page_match(
    *,
    page_num: int,
    norm_quote: str,
    dehyphen_text: str,
    norm_text: str,
    spans: list[_WordSpan],
    allow_fuzzy: bool,
    fuzzy_threshold: float,
) -> tuple[tuple[int, float], VerifyQuoteResponse] | None:
    if not spans or not norm_quote:
        return None

    norm_pos = norm_text.find(norm_quote)
    if norm_pos != -1:
        matched = _spans_covering_range(
            spans, norm_pos, norm_pos + len(norm_quote), use_norm=True
        )
        return (
            (2, 0.99),
            VerifyQuoteResponse(
                verified=True,
                exact=False,
                match_score=0.99,
                match_method="russian_normalized",
                page=page_num,
                snippet=_snippet_from_spans(dehyphen_text, matched),
                bbox=_merge_rects_by_line(matched),
            ),
        )

    if not allow_fuzzy or len(norm_quote) < 8 or not norm_text:
        return None
    alignment = fuzz.partial_ratio_alignment(norm_quote, norm_text)
    if alignment is None:
        return None
    score = alignment.score / 100.0
    if score < fuzzy_threshold:
        return None
    matched = _spans_covering_range(
        spans, alignment.dest_start, alignment.dest_end, use_norm=True
    )
    if not matched:
        return None
    capped_score = min(round(score, 4), 0.97)
    return (
        (1, capped_score),
        VerifyQuoteResponse(
            verified=True,
            exact=False,
            match_score=capped_score,
            match_method="fuzzy",
            page=page_num,
            snippet=_snippet_from_spans(dehyphen_text, matched),
            bbox=_merge_rects_by_line(matched),
        ),
    )


class QuoteVerifier:
    """Verifies quotes against PDF (with PyMuPDF bbox coordinates) or MD/TXT sources."""

    def __init__(self, *, default_fuzzy_threshold: float = 0.85) -> None:
        self.default_fuzzy_threshold = default_fuzzy_threshold

    def verify_file(
        self,
        path: Path,
        *,
        mime_type: SupportedMimeType,
        quote_text: str,
        claimed_page: int | None = None,
        page_window: int = 1,
        fuzzy_threshold: float | None = None,
    ) -> VerifyQuoteResponse:
        threshold = (
            fuzzy_threshold if fuzzy_threshold is not None else self.default_fuzzy_threshold
        )
        cleaned_quote = repair_russian_hyphenation(quote_text).strip()
        if not cleaned_quote:
            return VerifyQuoteResponse(
                verified=False,
                exact=False,
                match_score=0.0,
                match_method="none",
            )

        if mime_type == "application/pdf":
            return self._verify_pdf(
                pdf_path=path,
                quote_text=cleaned_quote,
                claimed_page=claimed_page,
                page_window=page_window,
                fuzzy_threshold=threshold,
            )

        text, _ = decode_text_bytes(path.read_bytes())
        return self._verify_plain_text(
            text=text,
            quote_text=cleaned_quote,
            fuzzy_threshold=threshold,
        )

    def _verify_pdf(
        self,
        pdf_path: Path,
        *,
        quote_text: str,
        claimed_page: int | None,
        page_window: int,
        fuzzy_threshold: float,
    ) -> VerifyQuoteResponse:
        collapsed_quote = normalize_whitespace(quote_text)
        norm_quote = normalize_russian_for_matching(quote_text)

        best_non_exact: VerifyQuoteResponse | None = None
        best_rank: tuple[int, float] = (0, 0.0)

        with open_pdf_document(pdf_path) as doc:
            page_order = build_page_search_order(
                page_count=doc.page_count,
                claimed_page=claimed_page,
                page_window=page_window,
            )

            for page_num in page_order:
                page = doc[page_num - 1]
                dehyphen_text, norm_text, spans = _build_word_index(page)
                exact_hit = _try_exact_page_match(
                    page,
                    page_num=page_num,
                    quote_text=quote_text,
                    collapsed_quote=collapsed_quote,
                    dehyphen_text=dehyphen_text,
                    spans=spans,
                )
                if exact_hit is not None:
                    return exact_hit

                non_exact = _try_non_exact_page_match(
                    page_num=page_num,
                    norm_quote=norm_quote,
                    dehyphen_text=dehyphen_text,
                    norm_text=norm_text,
                    spans=spans,
                    allow_fuzzy=best_rank[0] < 2,
                    fuzzy_threshold=fuzzy_threshold,
                )
                if non_exact is not None and non_exact[0] > best_rank:
                    best_rank, best_non_exact = non_exact

        if best_non_exact is not None:
            return best_non_exact

        return VerifyQuoteResponse(
            verified=False,
            exact=False,
            match_score=0.0,
            match_method="none",
        )

    def _verify_plain_text(
        self,
        *,
        text: str,
        quote_text: str,
        fuzzy_threshold: float,
    ) -> VerifyQuoteResponse:
        repaired_text = repair_russian_hyphenation(text)
        collapsed_text = normalize_whitespace(repaired_text)
        collapsed_quote = normalize_whitespace(quote_text)

        idx = collapsed_text.find(collapsed_quote)
        if idx != -1:
            return VerifyQuoteResponse(
                verified=True,
                exact=True,
                match_score=1.0,
                match_method="text_exact",
                page=1,
                snippet=collapsed_text[idx : idx + len(collapsed_quote)],
                bbox=None,
            )

        norm_text = normalize_russian_for_matching(repaired_text)
        norm_quote = normalize_russian_for_matching(quote_text)
        if norm_quote and norm_quote in norm_text:
            pos = norm_text.find(norm_quote)
            return VerifyQuoteResponse(
                verified=True,
                exact=False,
                match_score=0.98,
                match_method="text_normalized",
                page=1,
                snippet=norm_text[pos : pos + len(norm_quote)],
                bbox=None,
            )

        if len(norm_quote) >= 8 and norm_text:
            alignment = fuzz.partial_ratio_alignment(norm_quote, norm_text)
            if alignment is not None and (alignment.score / 100.0) >= fuzzy_threshold:
                return VerifyQuoteResponse(
                    verified=True,
                    exact=False,
                    match_score=round(alignment.score / 100.0, 4),
                    match_method="fuzzy",
                    page=1,
                    snippet=norm_text[alignment.dest_start : alignment.dest_end].strip(),
                    bbox=None,
                )

        return VerifyQuoteResponse(
            verified=False,
            exact=False,
            match_score=0.0,
            match_method="none",
        )
