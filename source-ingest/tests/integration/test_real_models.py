import math
import os
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest

from source_ingest.bibliography import CrossrefClient
from tests.conftest import create_russian_pdf, create_scanned_russian_pdf
from tests.russian_fixtures import (
    create_mixed_digital_and_scanned_russian_pdf,
    create_russian_table_pdf,
    create_two_column_russian_pdf,
)


def _cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


@pytest.fixture(scope="module")
def live_client() -> Iterator[httpx.Client]:
    base_url = os.environ.get("SOURCE_INGEST_URL")
    if not base_url:
        pytest.skip("SOURCE_INGEST_URL is not set; run via docker compose --profile test")
    with httpx.Client(base_url=base_url, timeout=240.0) as client:
        yield client


@pytest.mark.integration
def test_real_docling_and_e5_pipeline(tmp_path: Path, live_client: httpx.Client) -> None:
    pdf_path = create_russian_pdf(
        tmp_path / "integration_ru.pdf",
        pages=[
            "Глава 1. Введение\n"
            "Настоящий отчёт описывает применение векторного поиска для анализа научных "
            "публикаций и проверки цитат по стандарту ГОСТ 7.32-2017."
        ],
    )
    ingest_res = live_client.post(
        "/ingest/upload",
        files={"file": ("integration_ru.pdf", pdf_path.read_bytes(), "application/pdf")},
        data={"ocr_mode": "auto", "lookup_crossref": "false"},
    )
    assert ingest_res.status_code == 200
    assert b"\\u04" not in ingest_res.content
    assert b"\n" not in ingest_res.content

    body = ingest_res.json()
    assert body["page_count"] == 1
    assert body["ocr_used"] is False
    assert body["embedding_dim"] == 384
    assert body["excerpts"]
    assert any("векторного поиска" in e["text"] for e in body["excerpts"])

    excerpt_vec = body["excerpts"][0]["embedding"]
    assert len(excerpt_vec) == 384
    norm = math.sqrt(sum(v * v for v in excerpt_vec))
    assert abs(norm - 1.0) < 1e-3

    embed_res = live_client.post(
        "/embed-query",
        json={
            "queries": [
                "векторный поиск научных публикаций по ГОСТ",
                "рецепт приготовления яблочного пирога в духовке",
            ]
        },
    )
    assert embed_res.status_code == 200
    q_relevant, q_unrelated = embed_res.json()["embeddings"]
    assert _cosine(q_relevant, excerpt_vec) > _cosine(q_unrelated, excerpt_vec)


@pytest.mark.integration
def test_real_two_column_and_table_russian_pdf(tmp_path: Path, live_client: httpx.Client) -> None:
    # 2-column Russian journal article with running headers, footers, and hyphenation
    two_col_pdf = create_two_column_russian_pdf(tmp_path / "journal_2col_ru.pdf")
    res_2col = live_client.post(
        "/ingest/upload",
        files={"file": ("journal_2col_ru.pdf", two_col_pdf.read_bytes(), "application/pdf")},
        data={"ocr_mode": "auto", "lookup_crossref": "false"},
    )
    assert res_2col.status_code == 200
    body_2col = res_2col.json()
    assert body_2col["page_count"] == 2
    assert body_2col["ocr_used"] is False
    combined_2col = " ".join(e["text"] for e in body_2col["excerpts"])
    assert "Постановка задачи" in combined_2col or "информационные системы" in combined_2col.lower()
    assert "Архитектура поиска" in combined_2col or "плотных векторов" in combined_2col.lower()
    assert "Заключение" in combined_2col or "координаты фрагментов" in combined_2col.lower()

    verify_2col = live_client.post(
        "/verify-quote/upload",
        files={"file": ("journal_2col_ru.pdf", two_col_pdf.read_bytes(), "application/pdf")},
        data={
            "quote_text": (
                "Объединение морфологического индекса русского языка и плотных векторов"
            ),
            "claimed_page": "1",
        },
    )
    assert verify_2col.status_code == 200
    v_body = verify_2col.json()
    assert v_body["verified"] is True
    assert v_body["page"] == 1
    assert v_body["bbox"]

    # Russian PDF with a structured GOST comparison table
    table_pdf = create_russian_table_pdf(tmp_path / "table_ru.pdf")
    res_tbl = live_client.post(
        "/ingest/upload",
        files={"file": ("table_ru.pdf", table_pdf.read_bytes(), "application/pdf")},
        data={"ocr_mode": "auto", "lookup_crossref": "false"},
    )
    assert res_tbl.status_code == 200
    body_tbl = res_tbl.json()
    assert body_tbl["page_count"] == 1
    assert body_tbl["ocr_used"] is False
    combined_tbl = " ".join(e["text"] for e in body_tbl["excerpts"])
    assert "Гибридный RRF" in combined_tbl or "Лексический FTS" in combined_tbl
    assert len(body_tbl["excerpts"][0]["embedding"]) == 384


@pytest.mark.integration
def test_real_mixed_digital_and_scanned_russian_pdf(
    tmp_path: Path, live_client: httpx.Client
) -> None:
    mixed_pdf = create_mixed_digital_and_scanned_russian_pdf(tmp_path / "mixed_ru.pdf")
    res = live_client.post(
        "/ingest/upload",
        files={"file": ("mixed_ru.pdf", mixed_pdf.read_bytes(), "application/pdf")},
        data={"ocr_mode": "auto", "lookup_crossref": "false"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["page_count"] == 2
    assert body["ocr_used"] is True
    assert body["ocr_pages"] == [2]
    combined = " ".join(e["text"].lower() for e in body["excerpts"])
    assert "цифровая страница" in combined or "теоретические основы" in combined
    assert "сканирования" in combined or "распознавания" in combined or "приложение" in combined


@pytest.mark.integration
def test_real_easyocr_russian_scanned_pdf(tmp_path: Path, live_client: httpx.Client) -> None:
    scanned_pdf = create_scanned_russian_pdf(
        tmp_path / "scanned_ru.pdf",
        text=(
            "Анализ алгоритмов гибридного поиска\n"
            "Исследование методов обработки текста на русском языке."
        ),
    )
    res = live_client.post(
        "/ingest/upload",
        files={"file": ("scanned_ru.pdf", scanned_pdf.read_bytes(), "application/pdf")},
        data={"ocr_mode": "auto", "lookup_crossref": "false"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["page_count"] == 1
    assert body["ocr_used"] is True
    assert body["ocr_pages"] == [1]
    combined = " ".join(e["text"].lower() for e in body["excerpts"])
    assert "поиск" in combined or "анализ" in combined or "исследование" in combined


@pytest.mark.integration
@pytest.mark.asyncio
async def test_real_crossref_live_russian_doi() -> None:
    client = CrossrefClient(timeout_seconds=10.0)
    try:
        bib = await client.lookup_doi("10.17323/2587-814X.2024.1.7.21")
    finally:
        await client.aclose()

    assert bib is not None
    assert bib.metadata_source == "crossref"
    assert bib.type == "article"
    assert bib.year == "2024"
    assert bib.title
    assert bib.authors


@pytest.mark.integration
def test_real_docker_compose_shared_storage_workflow(live_client: httpx.Client) -> None:
    artifact_dir = Path(os.environ.get("ARTIFACT_STORAGE_DIR", "/var/lib/referat/artifacts"))
    rel_key = "e2e_compose/doklad_ru.pdf"
    target_pdf = artifact_dir / rel_key
    target_pdf.parent.mkdir(parents=True, exist_ok=True)
    create_russian_pdf(
        target_pdf,
        pages=[
            "Глава 1. Актуальность исследования\n"
            "Гибридный поиск по ГОСТ 7.32-2017 сочетает лексическое и векторное ранжирование."
        ],
        metadata={"title": "Отчёт о НИР", "author": "Петров П. П."},
    )

    try:
        health = live_client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"

        ready = live_client.get("/ready")
        assert ready.status_code == 200
        ready_body = ready.json()
        assert ready_body["embedding_loaded"] is True
        assert ready_body["storage_dir_exists"] is True

        ingest = live_client.post(
            "/ingest",
            json={"storage_key": rel_key, "lookup_crossref": False},
        )
        assert ingest.status_code == 200
        assert b"\\u04" not in ingest.content
        assert b"\n" not in ingest.content
        ingest_body = ingest.json()
        assert ingest_body["embedding_dim"] == 384
        assert ingest_body["excerpts"]
        excerpt_vec = ingest_body["excerpts"][0]["embedding"]

        verify = live_client.post(
            "/verify-quote",
            json={
                "storage_key": rel_key,
                "quote_text": (
                    "Гибридный поиск по ГОСТ 7.32-2017 сочетает "
                    "лексическое и векторное ранжирование."
                ),
                "claimed_page": 1,
            },
        )
        assert verify.status_code == 200
        verify_body = verify.json()
        assert verify_body["verified"] is True
        assert verify_body["page"] == 1
        assert verify_body["bbox"]

        embed = live_client.post(
            "/embed-query",
            json={"query": "лексическое и векторное ранжирование по ГОСТ"},
        )
        assert embed.status_code == 200
        query_vec = embed.json()["embedding"]
        assert len(query_vec) == 384
        assert _cosine(query_vec, excerpt_vec) > 0.7
    finally:
        target_pdf.unlink(missing_ok=True)
