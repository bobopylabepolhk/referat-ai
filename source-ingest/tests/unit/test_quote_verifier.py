from pathlib import Path

from source_ingest.quote_verifier import QuoteVerifier
from tests.conftest import create_russian_pdf


def test_verify_quote_exact_and_window_and_missing(tmp_path: Path) -> None:
    pdf_path = create_russian_pdf(
        tmp_path / "coursework.pdf",
        pages=[
            "Глава 1. Введение в проблему.\nПервый абзац посвящён постановке задачи.",
            "Глава 2. Методы анализа.\nГибридный поиск объединяет векторный и лексический ранги.",
        ],
    )
    verifier = QuoteVerifier(default_fuzzy_threshold=0.85)

    # Exact match on claimed page
    res_exact = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text="Гибридный поиск объединяет векторный и лексический ранги.",
        claimed_page=2,
    )
    assert res_exact.verified is True
    assert res_exact.exact is True
    assert res_exact.match_method == "exact_pymupdf"
    assert res_exact.page == 2
    assert res_exact.bbox and len(res_exact.bbox[0]) == 4

    # Found via page window when claimed_page is off by 1
    res_window = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text="Первый абзац посвящён постановке задачи.",
        claimed_page=2,
        page_window=1,
    )
    assert res_window.verified is True
    assert res_window.page == 1

    # Hallucinated quote rejected
    res_missing = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text="Эта вымышленная цитата полностью отсутствует в источнике.",
        claimed_page=1,
    )
    assert res_missing.verified is False
    assert res_missing.exact is False
    assert res_missing.match_method == "none"
    assert res_missing.page is None
    assert res_missing.bbox is None


def test_verify_quote_russian_hyphenation_typography_and_fuzzy(tmp_path: Path) -> None:
    pdf_path = create_russian_pdf(
        tmp_path / "wrapped.pdf",
        pages=[
            (
                "Современная информа-\n"
                "ционная система обеспечивает достоверность расчётов.\n"
                "В стандарте «ГОСТ 7.32—2017» приведён перечень требований к отчёту."
            )
        ],
    )
    verifier = QuoteVerifier(default_fuzzy_threshold=0.85)

    # Dehyphenated exact match across line break
    res_dehyphen = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text="Современная информационная система обеспечивает достоверность расчётов.",
        claimed_page=1,
    )
    assert res_dehyphen.verified is True
    assert res_dehyphen.exact is True
    assert res_dehyphen.match_method == "dehyphenated_exact"
    assert res_dehyphen.page == 1
    assert res_dehyphen.bbox and len(res_dehyphen.bbox) >= 2

    # Russian typography + ё/е normalization
    res_norm = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text='В стандарте "ГОСТ 7.32-2017" приведен перечень требований к отчету.',
        claimed_page=1,
    )
    assert res_norm.verified is True
    assert res_norm.exact is False
    assert res_norm.match_method == "russian_normalized"
    assert res_norm.bbox

    # Minor OCR typo handled via fuzzy fallback
    res_fuzzy = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text="информационная ситема обеспечивает достоверность расчетов",
        claimed_page=1,
    )
    assert res_fuzzy.verified is True
    assert res_fuzzy.exact is False
    assert res_fuzzy.match_method == "fuzzy"
    assert res_fuzzy.match_score >= 0.85
    assert res_fuzzy.bbox


def test_verify_quote_markdown_file(tmp_path: Path) -> None:
    md_path = tmp_path / "notes.md"
    md_path.write_text(
        "# Наблюдения\nПроведён эксперимент с ёмкостью буфера — результат стабильный.\n",
        encoding="utf-8",
    )
    verifier = QuoteVerifier()
    res = verifier.verify_file(
        path=md_path,
        mime_type="text/markdown",
        quote_text="Проведен эксперимент с емкостью буфера - результат стабильный.",
    )
    assert res.verified is True
    assert res.match_method == "text_normalized"
    assert res.page == 1
    assert res.bbox is None


def test_verify_quote_first_occurrence_only_and_method_ranking(tmp_path: Path) -> None:
    pdf_path = create_russian_pdf(
        tmp_path / "ranking.pdf",
        pages=[
            (
                "Гибридный поиск повышает точность.\n"
                "Отдельный абзац.\n"
                "Второй текст.\n"
                "Третий текст.\n"
                "Гибридный поиск повышает точность."
            ),
            (
                "Вторая страница содержит "
                "«Ёмкий критерий отбора» — базовый показатель."
            ),
            (
                "Третья страница содержит су-\n"
                "перинфор-\n"
                "мационную систему нового поколения."
            ),
        ],
    )
    verifier = QuoteVerifier(default_fuzzy_threshold=0.80)

    # Repeated phrase should return only first occurrence's line box (1 box, not 2 scattered ones)
    res_repeat = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text="Гибридный поиск повышает точность.",
        claimed_page=1,
    )
    assert res_repeat.verified is True
    assert res_repeat.bbox is not None
    assert len(res_repeat.bbox) == 1

    # russian_normalized on page 2 must beat fuzzy match on page 1
    res_rank = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text='"Емкий критерий отбора" - базовый показатель.',
        claimed_page=1,
        page_window=2,
    )
    assert res_rank.verified is True
    assert res_rank.match_method == "russian_normalized"
    assert res_rank.page == 2

    # 3-line consecutive Russian hyphenation chaining
    res_chain = verifier.verify_file(
        path=pdf_path,
        mime_type="application/pdf",
        quote_text="суперинформационную систему нового поколения.",
        claimed_page=3,
    )
    assert res_chain.verified is True
    assert res_chain.match_method == "dehyphenated_exact"
    assert res_chain.page == 3
    assert res_chain.bbox and len(res_chain.bbox) == 3
