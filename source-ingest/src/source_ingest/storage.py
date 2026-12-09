import hashlib
import re
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from fastapi import UploadFile

from source_ingest.errors import (
    ArtifactNotFoundError,
    FileTooLargeError,
    UnsafeStorageKeyError,
    UnsupportedMediaTypeError,
)
from source_ingest.schemas import SupportedMimeType

_SUPPORTED_MIME_MAP: dict[str, SupportedMimeType] = {
    "application/pdf": "application/pdf",
    "text/markdown": "text/markdown",
    "text/x-markdown": "text/markdown",
    "text/plain": "text/plain",
}
_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:")

_EXTENSION_TO_MIME: dict[str, SupportedMimeType] = {
    ".pdf": "application/pdf",
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".txt": "text/plain",
}


class SafeStorageResolver:
    """Safely resolves relative artifact storage keys within ARTIFACT_STORAGE_DIR."""

    def __init__(self, *, root_dir: Path, max_bytes: int) -> None:
        self.root_dir = root_dir.resolve()
        self.max_bytes = max_bytes

    def assert_safe_storage_key(self, storage_key: str) -> str:
        if not storage_key or "\x00" in storage_key:
            raise UnsafeStorageKeyError(storage_key)

        normalized = storage_key.replace("\\", "/")
        if normalized.startswith("/") or _DRIVE_PREFIX_RE.match(normalized):
            raise UnsafeStorageKeyError(storage_key)

        segments = [seg for seg in normalized.split("/") if seg]
        if not segments or any(seg in (".", "..") for seg in segments):
            raise UnsafeStorageKeyError(storage_key)

        clean_key = "/".join(segments)
        resolved = (self.root_dir / clean_key).resolve()
        if not resolved.is_relative_to(self.root_dir) or resolved == self.root_dir:
            raise UnsafeStorageKeyError(storage_key)
        return clean_key

    def resolve_existing_file(self, storage_key: str) -> Path:
        clean_key = self.assert_safe_storage_key(storage_key)
        target = (self.root_dir / clean_key).resolve()
        if not target.exists() or not target.is_file():
            raise ArtifactNotFoundError(storage_key)

        size_bytes = target.stat().st_size
        if size_bytes > self.max_bytes:
            raise FileTooLargeError(size_bytes=size_bytes, max_bytes=self.max_bytes)
        return target


def compute_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(65536):
            digest.update(chunk)
    return digest.hexdigest()


def compute_bytes_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def normalize_mime_type(raw_mime: str | None) -> str | None:
    if not raw_mime:
        return None
    base = raw_mime.split(";", 1)[0].strip().lower()
    if base == "text/x-markdown":
        return "text/markdown"
    return base


def detect_mime_type(
    *,
    path: Path | None = None,
    explicit_mime: str | None = None,
    filename: str | None = None,
    header_bytes: bytes | None = None,
) -> SupportedMimeType:
    mime = normalize_mime_type(explicit_mime)
    if mime and mime != "application/octet-stream":
        if mime not in _SUPPORTED_MIME_MAP:
            raise UnsupportedMediaTypeError(mime)
        return _SUPPORTED_MIME_MAP[mime]

    prefix = header_bytes
    if prefix is None and path is not None and path.exists():
        with path.open("rb") as fh:
            prefix = fh.read(16)

    if prefix and prefix.lstrip().startswith(b"%PDF-"):
        return "application/pdf"

    candidate_name = filename or (path.name if path is not None else "")
    suffix = Path(candidate_name).suffix.lower()
    if suffix in _EXTENSION_TO_MIME:
        return _EXTENSION_TO_MIME[suffix]

    if mime == "application/octet-stream":
        raise UnsupportedMediaTypeError(mime)

    raise UnsupportedMediaTypeError(explicit_mime or suffix or "unknown")


async def read_upload_bounded(
    upload: UploadFile,
    max_bytes: int,
    chunk_size: int = 262_144,
) -> bytes:
    """Stream an UploadFile in chunks and abort early if total bytes exceed max_bytes."""
    chunks: list[bytes] = []
    total = 0
    while chunk := await upload.read(chunk_size):
        total += len(chunk)
        if total > max_bytes:
            raise FileTooLargeError(size_bytes=total, max_bytes=max_bytes)
        chunks.append(chunk)
    return b"".join(chunks)


@contextmanager
def temp_file_from_bytes(data: bytes, suffix: str) -> Iterator[Path]:
    """Write bytes to a temp file, close handle for Windows safety, and unlink on exit."""
    tmp_file = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
    tmp_path = Path(tmp_file.name)
    try:
        tmp_file.write(data)
        tmp_file.close()
        yield tmp_path
    finally:
        tmp_path.unlink(missing_ok=True)
