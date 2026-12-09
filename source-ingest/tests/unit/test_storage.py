from pathlib import Path

import pytest

from source_ingest.errors import (
    ArtifactNotFoundError,
    FileTooLargeError,
    UnsafeStorageKeyError,
    UnsupportedMediaTypeError,
)
from source_ingest.storage import (
    SafeStorageResolver,
    detect_mime_type,
    temp_file_from_bytes,
)


def test_safe_storage_key_blocks_traversal(storage_dir: Path) -> None:
    resolver = SafeStorageResolver(root_dir=storage_dir, max_bytes=1024 * 1024)

    for bad_key in [
        "",
        "../secret.pdf",
        "proj/../../etc/passwd",
        "/abs/path.pdf",
        "\\abs\\path.pdf",
        "C:/Windows/win.ini",
        "proj/file\x00.pdf",
        ".",
    ]:
        with pytest.raises(UnsafeStorageKeyError):
            resolver.assert_safe_storage_key(bad_key)

    assert resolver.assert_safe_storage_key("projects\\p1/sources/paper.pdf") == (
        "projects/p1/sources/paper.pdf"
    )


def test_resolve_existing_file_missing_and_too_large(storage_dir: Path) -> None:
    resolver = SafeStorageResolver(root_dir=storage_dir, max_bytes=10)
    with pytest.raises(ArtifactNotFoundError):
        resolver.resolve_existing_file("missing.pdf")

    big_file = storage_dir / "big.txt"
    big_file.write_text("более десяти байт текста", encoding="utf-8")
    with pytest.raises(FileTooLargeError):
        resolver.resolve_existing_file("big.txt")

    small_file = storage_dir / "заметка.txt"
    small_file.write_text("да", encoding="utf-8")
    assert resolver.resolve_existing_file("заметка.txt") == small_file.resolve()


def test_detect_mime_type_variants(tmp_path: Path) -> None:
    pdf_file = tmp_path / "sample.bin"
    pdf_file.write_bytes(b"%PDF-1.7\n%...")
    assert detect_mime_type(path=pdf_file) == "application/pdf"

    assert detect_mime_type(explicit_mime="text/markdown; charset=utf-8") == "text/markdown"
    assert detect_mime_type(filename="notes.md") == "text/markdown"
    assert detect_mime_type(filename="memo.txt") == "text/plain"

    with pytest.raises(UnsupportedMediaTypeError):
        detect_mime_type(explicit_mime="application/vnd.ms-excel")


def test_temp_file_from_bytes_cleans_up() -> None:
    created_path: Path | None = None
    sample_bytes = "%PDF-1.7\nрусский текст".encode()
    with temp_file_from_bytes(sample_bytes, suffix=".pdf") as path:
        created_path = path
        assert path.exists()
        assert path.read_bytes() == sample_bytes
    assert created_path is not None
    assert not created_path.exists()
