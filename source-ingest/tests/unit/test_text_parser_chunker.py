from source_ingest.chunking import TextSectionChunker, estimate_russian_e5_tokens


def test_text_section_chunker_preserves_headings_and_budget() -> None:
    sentence = (
        "Модель гибридного поиска сочетает плотные эмбеддинги "
        "и морфологический индекс русского языка. "
    )
    long_body = sentence * 30
    doc = (
        "# Глава 1. Архитектура\n"
        "Короткое введение.\n\n"
        "## 1.1 Поиск и ранжирование\n"
        f"{long_body}\n"
        "# Глава 2. Выводы\n"
        "Основные результаты подтверждены экспериментально."
    )

    chunker = TextSectionChunker(max_tokens=160)
    chunks = chunker.chunk_text(doc)

    assert len(chunks) >= 4
    assert chunks[0].headings == ["Глава 1. Архитектура"]
    assert chunks[1].headings == ["Глава 1. Архитектура", "1.1 Поиск и ранжирование"]
    assert chunks[-1].headings == ["Глава 2. Выводы"]
    assert "Глава 2. Выводы" in chunks[-1].contextualized_text

    for chunk in chunks:
        assert estimate_russian_e5_tokens(chunk.contextualized_text) <= 165
        assert chunk.char_end > chunk.char_start


def test_text_section_chunker_oversized_sentence_whitespace_offsets() -> None:
    text = "слово1   слово2\t\tслово3   слово4   слово5   слово6"
    chunker = TextSectionChunker(max_tokens=48)
    chunks = chunker.chunk_text(text)
    assert chunks
    for ch in chunks:
        assert ch.char_end > ch.char_start
        first_token = ch.text.split()[0]
        last_token = ch.text.split()[-1]
        assert text[ch.char_start : ch.char_end].startswith(first_token)
        assert text[ch.char_start : ch.char_end].endswith(last_token)
