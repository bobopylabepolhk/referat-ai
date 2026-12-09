from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from source_ingest.bibliography import (
    CrossrefClient,
    extract_doi,
    extract_pdf_offline_metadata,
    merge_bibliography,
    parse_crossref_message,
)
from tests.conftest import create_russian_pdf


def test_extract_doi_trims_punctuation() -> None:
    text = "Статья доступна по адресу https://doi.org/10.1145/1234567.8901234)."
    assert extract_doi(text) == "10.1145/1234567.8901234"
    assert extract_doi("Без идентификатора") is None


def test_extract_pdf_offline_metadata_and_gost_detection(tmp_path: Path) -> None:
    pdf_path = create_russian_pdf(
        tmp_path / "gost.pdf",
        pages=["ГОСТ 7.32-2017. Отчёт о научно-исследовательской работе.\nDOI: 10.1000/test.42"],
        metadata={
            "title": "ГОСТ 7.32-2017 Отчёт о НИР",
            "author": "Стандартинформ",
            "creationDate": "D:20171024120000",
        },
    )
    bib, doi = extract_pdf_offline_metadata(pdf_path)
    assert bib.type == "standard"
    assert bib.title == "ГОСТ 7.32-2017 Отчёт о НИР"
    assert bib.authors == "Стандартинформ"
    assert bib.year == "2017"
    assert doi == "10.1000/test.42"
    assert bib.metadata_source == "pdf_metadata"


def test_parse_crossref_message() -> None:
    msg = {
        "type": "journal-article",
        "title": ["Методы гибридного поиска в академических корпусах"],
        "container-title": ["Вестник информационных технологий"],
        "author": [
            {"family": "Иванов", "given": "Алексей Петрович"},
            {"family": "Петрова", "given": "Мария"},
        ],
        "issued": {"date-parts": [[2024, 5]]},
        "page": "12-25",
        "publisher-location": "Москва",
        "URL": "https://doi.org/10.1234/vestnik.2024.1",
    }
    bib = parse_crossref_message(msg, doi="10.1234/vestnik.2024.1")
    assert bib.type == "article"
    assert bib.authors == "Иванов А. П., Петрова М."
    assert bib.year == "2024"
    assert bib.publisher_or_journal == "Вестник информационных технологий"
    assert bib.city == "Москва"
    assert bib.pages == "12-25"
    assert bib.metadata_source == "crossref"


@pytest.mark.asyncio
async def test_crossref_client_fallback_on_network_error(tmp_path: Path) -> None:
    pdf_path = create_russian_pdf(
        tmp_path / "paper.pdf",
        pages=["Исследование моделей.\nDOI: 10.5555/offline.1"],
        metadata={"title": "Локальный заголовок", "author": "Сидоров И. И."},
    )
    offline, doi = extract_pdf_offline_metadata(pdf_path)
    assert doi == "10.5555/offline.1"

    client = CrossrefClient(timeout_seconds=1.0)
    try:
        with patch(
            "httpx.AsyncClient.get",
            new=AsyncMock(side_effect=httpx.ReadTimeout("timeout")),
        ):
            crossref = await client.lookup_doi(doi)
    finally:
        await client.aclose()

    assert crossref is None
    merged = merge_bibliography(offline, crossref)
    assert merged.title == "Локальный заголовок"
    assert merged.metadata_source == "pdf_metadata"
