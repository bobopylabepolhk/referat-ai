import re
from collections import Counter

_SOFT_HYPHEN_RE = re.compile(r"\u00ad")
_LINE_BREAK_HYPHEN_RE = re.compile(r"([а-яА-ЯёЁa-zA-Z])-[ \t]*\r?\n[ \t]*([а-яА-ЯёЁa-zA-Z])")
_WHITESPACE_RE = re.compile(r"\s+")
_EXCESS_BLANK_LINES_RE = re.compile(r"\n{3,}")
_BARE_PAGE_NUM_RE = re.compile(r"^\s*(?:[-–—]?\s*\d{1,4}\s*[-–—]?|[Сс]\.\s*\d{1,4})\s*$")
_QUOTE_TRANSLATION = str.maketrans(
    {
        "«": '"',
        "»": '"',
        "„": '"',
        "“": '"',
        "”": '"',
        "‘": "'",
        "’": "'",
        "—": "-",
        "–": "-",
        "−": "-",
        "\u00a0": " ",
        "ё": "е",
        "Ё": "е",
    }
)


def repair_russian_hyphenation(text: str) -> str:
    """Remove soft hyphens and rejoin line-break hyphenated words without altering compounds."""
    cleaned = _SOFT_HYPHEN_RE.sub("", text)
    return _LINE_BREAK_HYPHEN_RE.sub(r"\1\2", cleaned)


def normalize_whitespace(text: str) -> str:
    return _WHITESPACE_RE.sub(" ", text).strip()


def normalize_russian_for_matching(text: str) -> str:
    """Normalize Cyrillic/typographic variants (ё->е, «»->", —->-, case, whitespace)."""
    repaired = repair_russian_hyphenation(text)
    translated = repaired.translate(_QUOTE_TRANSLATION).lower()
    return normalize_whitespace(translated)


def strip_running_headers_footers(pages_text: list[str]) -> list[str]:
    """Strip bare page numbers and repeated header/footer lines across multi-page documents."""
    if not pages_text:
        return []

    first_lines: list[str] = []
    last_lines: list[str] = []
    split_pages: list[list[str]] = []

    for page in pages_text:
        lines = page.splitlines()
        split_pages.append(lines)
        non_empty = [ln.strip() for ln in lines if ln.strip()]
        if non_empty:
            first_lines.append(non_empty[0])
            last_lines.append(non_empty[-1])

    repeated_headers: set[str] = set()
    repeated_footers: set[str] = set()
    if len(pages_text) >= 3:
        min_count = max(2, int(len(pages_text) * 0.6 + 0.9999))
        repeated_headers = {
            line for line, count in Counter(first_lines).items() if count >= min_count
        }
        repeated_footers = {
            line for line, count in Counter(last_lines).items() if count >= min_count
        }

    cleaned_pages: list[str] = []
    for lines in split_pages:
        non_empty_indices = [idx for idx, ln in enumerate(lines) if ln.strip()]
        first_idx = non_empty_indices[0] if non_empty_indices else -1
        last_idx = non_empty_indices[-1] if non_empty_indices else -1

        kept: list[str] = []
        for idx, ln in enumerate(lines):
            stripped = ln.strip()
            if _BARE_PAGE_NUM_RE.match(stripped):
                continue
            if idx == first_idx and stripped in repeated_headers:
                continue
            if idx == last_idx and stripped in repeated_footers:
                continue
            kept.append(ln)
        cleaned_pages.append("\n".join(kept).strip())

    return cleaned_pages


def clean_excerpt_text(text: str) -> str:
    """Clean extracted passage text while preserving paragraph/list/table newlines."""
    repaired = repair_russian_hyphenation(text.replace("\u00a0", " "))
    lines = [ln.rstrip() for ln in repaired.splitlines()]
    joined = "\n".join(lines).strip()
    return _EXCESS_BLANK_LINES_RE.sub("\n\n", joined)


def decode_text_bytes(data: bytes) -> tuple[str, list[str]]:
    """Decode UTF-8 (with optional BOM) or fall back to legacy Windows-1251."""
    try:
        return data.decode("utf-8-sig"), []
    except UnicodeDecodeError:
        return (
            data.decode("cp1251", errors="replace"),
            ["Decoded legacy Windows-1251 text with fallback."],
        )
