import json
from pathlib import Path

from fastapi.testclient import TestClient

from source_ingest.config import Settings
from source_ingest.main import create_app
from source_ingest.parsers.pdf_parser import inspect_pdf
from tests.conftest import (
    FakeEmbedder,
    FakePdfParser,
    create_russian_pdf,
    create_scanned_empty_pdf,
)
from tests.russian_fixtures import (
    SAMPLE_RUSSIAN_CP1251_BYTES,
    SAMPLE_RUSSIAN_MARKDOWN_NOTE,
)


def _make_client(storage_dir: Path) -> tuple[TestClient, FakeEmbedder, FakePdfParser]:
    settings = Settings(
        artifact_storage_dir=storage_dir,
        max_upload_mb=5,
        enable_crossref_lookup=False,
        preload_models=False,
    )
    embedder = FakeEmbedder()
    pdf_parser = FakePdfParser()
    app = create_app(
        settings=settings,
        embedder=embedder,
        pdf_parser=pdf_parser,
    )
    return TestClient(app), embedder, pdf_parser


def test_health_and_ready(storage_dir: Path) -> None:
    client, _, _ = _make_client(storage_dir)
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"

    ready = client.get("/ready")
    assert ready.status_code == 200
    assert ready.json()["storage_dir_exists"] is True
    assert ready.json()["embedding_loaded"] is False


def test_ingest_storage_pdf_and_compact_utf8_json(storage_dir: Path) -> None:
    client, embedder, pdf_parser = _make_client(storage_dir)
    pdf_rel = "proj-1/sources/article.pdf"
    pdf_path = storage_dir / pdf_rel
    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    create_russian_pdf(
        pdf_path,
        pages=["Исследование методов векторного поиска по стандарту ГОСТ 7.32-2017."],
        metadata={"title": "Методы поиска", "author": "Кузнецов Д. В."},
    )

    res = client.post("/ingest", json={"storage_key": pdf_rel})
    assert res.status_code == 200
    # Verify raw compact UTF-8 Cyrillic JSON without \u04 escapes or indentation
    raw_bytes = res.content
    assert b"\\u04" not in raw_bytes
    assert b"\n" not in raw_bytes
    assert "Исследование методов".encode() in raw_bytes

    data = json.loads(raw_bytes.decode("utf-8"))
    assert data["mime_type"] == "application/pdf"
    assert data["page_count"] == 1
    assert data["embedding_dim"] == 384
    assert data["metadata"]["title"] == "Методы поиска"
    assert len(data["excerpts"]) == 1
    assert len(data["excerpts"][0]["embedding"]) == 384
    assert len(embedder.passage_calls) == 1
    assert len(pdf_parser.calls) == 1


def test_ingest_inline_user_note_and_upload(storage_dir: Path) -> None:
    client, _, _ = _make_client(storage_dir)

    note_res = client.post(
        "/ingest",
        json={
            "text": "# Результаты эксперимента\nСредняя задержка составила 14 мс.",
            "mime_type": "text/markdown",
            "source_kind": "user_note",
        },
    )
    assert note_res.status_code == 200
    payload = note_res.json()
    assert payload["ocr_used"] is False
    assert payload["excerpts"][0]["section_heading"] == "Результаты эксперимента"

    upload_res = client.post(
        "/ingest/upload",
        files={"file": ("note.txt", "Заметка по курсовой работе.".encode(), "text/plain")},
        data={"source_kind": "user_note"},
    )
    assert upload_res.status_code == 200
    assert upload_res.json()["metadata"]["title"] == "note"


def test_verify_quote_endpoints(storage_dir: Path) -> None:
    client, _, _ = _make_client(storage_dir)
    pdf_rel = "proj-1/sources/quote.pdf"
    pdf_path = storage_dir / pdf_rel
    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    create_russian_pdf(
        pdf_path,
        pages=["Точная цитата для проверки координат в документе."],
    )

    res = client.post(
        "/verify-quote",
        json={
            "storage_key": pdf_rel,
            "quote_text": "Точная цитата для проверки координат в документе.",
            "claimed_page": 1,
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["verified"] is True
    assert body["page"] == 1
    assert body["bbox"]

    up_res = client.post(
        "/verify-quote/upload",
        files={"file": ("quote.pdf", pdf_path.read_bytes(), "application/pdf")},
        data={
            "quote_text": "Точная цитата для проверки координат в документе.",
            "claimed_page": "1",
        },
    )
    assert up_res.status_code == 200
    assert up_res.json()["verified"] is True


def test_embed_query_and_error_envelopes(storage_dir: Path) -> None:
    client, embedder, _ = _make_client(storage_dir)

    single = client.post("/embed-query", json={"query": "гибридный поиск ГОСТ"})
    assert single.status_code == 200
    assert len(single.json()["embedding"]) == 384
    assert len(single.json()["embeddings"]) == 1
    assert embedder.query_calls[-1] == ["гибридный поиск ГОСТ"]

    batch = client.post("/embed-query", json={"queries": ["запрос 1", "запрос 2"]})
    assert batch.status_code == 200
    assert batch.json()["embedding"] is None
    assert len(batch.json()["embeddings"]) == 2

    bad_traversal = client.post("/ingest", json={"storage_key": "../etc/passwd"})
    assert bad_traversal.status_code == 400
    assert bad_traversal.json()["error"]["code"] == "UNSAFE_STORAGE_KEY"

    missing = client.post("/ingest", json={"storage_key": "nope.pdf"})
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "FILE_NOT_FOUND"

    bad_mime = client.post(
        "/ingest/upload",
        files={"file": ("sheet.xlsx", b"PK\x03\x04", "application/vnd.ms-excel")},
    )
    assert bad_mime.status_code == 415
    assert bad_mime.json()["error"]["code"] == "UNSUPPORTED_MEDIA_TYPE"

    empty_note = client.post("/ingest", json={"text": "   \n  ", "mime_type": "text/plain"})
    assert empty_note.status_code == 422
    assert empty_note.json()["error"]["code"] == "EMPTY_DOCUMENT"


def test_smart_ocr_detection_on_scanned_pdf(tmp_path: Path) -> None:
    scanned = create_scanned_empty_pdf(tmp_path / "scanned.pdf", num_pages=2)
    inspection = inspect_pdf(scanned, low_text_threshold=40)
    assert inspection.page_count == 2
    assert inspection.low_text_pages == [1, 2]


def test_bounded_upload_inline_mime_and_corrupted_pdf(storage_dir: Path) -> None:
    settings = Settings(
        artifact_storage_dir=storage_dir,
        max_upload_mb=1,
        enable_crossref_lookup=False,
        preload_models=False,
    )
    app = create_app(settings=settings, embedder=FakeEmbedder())
    client = TestClient(app)

    oversized_bytes = b"%PDF-1.7\n" + (b"0" * (1024 * 1024 + 32))
    res_big_ingest = client.post(
        "/ingest/upload",
        files={"file": ("big.pdf", oversized_bytes, "application/pdf")},
    )
    assert res_big_ingest.status_code == 413
    assert res_big_ingest.json()["error"]["code"] == "FILE_TOO_LARGE"

    res_big_verify = client.post(
        "/verify-quote/upload",
        files={"file": ("big.pdf", oversized_bytes, "application/pdf")},
        data={"quote_text": "тест"},
    )
    assert res_big_verify.status_code == 413
    assert res_big_verify.json()["error"]["code"] == "FILE_TOO_LARGE"

    res_spoof_pdf = client.post(
        "/ingest",
        json={"text": "Обычный текст", "mime_type": "application/pdf"},
    )
    assert res_spoof_pdf.status_code == 415
    assert res_spoof_pdf.json()["error"]["code"] == "UNSUPPORTED_MEDIA_TYPE"

    corrupted_pdf = "%PDF-1.7\nповреждённый-поток-без-xref".encode()
    res_corrupt_ingest = client.post(
        "/ingest/upload",
        files={"file": ("битый_отчёт.pdf", corrupted_pdf, "application/pdf")},
    )
    assert res_corrupt_ingest.status_code == 422
    assert res_corrupt_ingest.json()["error"]["code"] == "INVALID_PDF"

    res_corrupt_verify = client.post(
        "/verify-quote/upload",
        files={"file": ("битый_отчёт.pdf", corrupted_pdf, "application/pdf")},
        data={"quote_text": "тест"},
    )
    assert res_corrupt_verify.status_code == 422
    assert res_corrupt_verify.json()["error"]["code"] == "INVALID_PDF"


def test_ingest_and_verify_russian_markdown_and_cp1251_notes(storage_dir: Path) -> None:
    client, _, _ = _make_client(storage_dir)

    md_res = client.post(
        "/ingest",
        json={
            "text": SAMPLE_RUSSIAN_MARKDOWN_NOTE,
            "mime_type": "text/markdown",
            "source_kind": "user_note",
        },
    )
    assert md_res.status_code == 200
    md_body = md_res.json()
    assert len(md_body["excerpts"]) >= 2
    assert any("Методика измерений" in (e["section_heading"] or "") for e in md_body["excerpts"])

    cp_res = client.post(
        "/ingest/upload",
        files={"file": ("заметка_cp1251.txt", SAMPLE_RUSSIAN_CP1251_BYTES, "text/plain")},
        data={"source_kind": "user_note"},
    )
    assert cp_res.status_code == 200
    cp_body = cp_res.json()
    assert any("Windows-1251" in w for w in cp_body["warnings"])
    assert "ГОСТ 7.32-2017" in cp_body["excerpts"][0]["text"]

    verify_cp = client.post(
        "/verify-quote/upload",
        files={"file": ("заметка_cp1251.txt", SAMPLE_RUSSIAN_CP1251_BYTES, "text/plain")},
        data={"quote_text": "оценка качества извлечения цитат из отсканированных"},
    )
    assert verify_cp.status_code == 200
    assert verify_cp.json()["verified"] is True
