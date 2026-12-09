from source_ingest.text_utils import (
    clean_excerpt_text,
    normalize_russian_for_matching,
    repair_russian_hyphenation,
    strip_running_headers_footers,
)


def test_repair_russian_hyphenation_preserves_compounds() -> None:
    raw = "Информа-\nционная система и интернет-технологии\u00ad применяются в НИР."
    repaired = repair_russian_hyphenation(raw)
    assert "Информационная система" in repaired
    assert "интернет-технологии" in repaired
    assert "\u00ad" not in repaired


def test_normalize_russian_for_matching() -> None:
    src = "«Ёлка» — это рас-\nпространённый пример."
    norm = normalize_russian_for_matching(src)
    assert norm == '"елка" - это распространенный пример.'


def test_strip_running_headers_footers() -> None:
    pages = [
        "Вестник университета\nПервый абзац.\n1",
        "Вестник университета\nВторой абзац.\n2",
        "Вестник университета\nТретий абзац.\nС. 3",
    ]
    cleaned = strip_running_headers_footers(pages)
    assert cleaned == ["Первый абзац.", "Второй абзац.", "Третий абзац."]


def test_clean_excerpt_text_collapses_blank_lines() -> None:
    raw = "Первый\u00a0абзац.\n\n\n\nВторой аб-\nзац."
    assert clean_excerpt_text(raw) == "Первый абзац.\n\nВторой абзац."
