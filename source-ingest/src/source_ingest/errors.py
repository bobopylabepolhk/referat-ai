from typing import Any

from source_ingest.schemas import ErrorCode


class ServiceError(Exception):
    """Structured domain error mapped to HTTP status codes and JSON error envelopes."""

    def __init__(
        self,
        *,
        status_code: int,
        code: ErrorCode,
        message: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


class UnsafeStorageKeyError(ServiceError):
    def __init__(self, storage_key: str) -> None:
        super().__init__(
            status_code=400,
            code="UNSAFE_STORAGE_KEY",
            message=f'Unsafe artifact storage key: "{storage_key}"',
        )


class ArtifactNotFoundError(ServiceError):
    def __init__(self, storage_key: str) -> None:
        super().__init__(
            status_code=404,
            code="FILE_NOT_FOUND",
            message=f'Artifact not found for key: "{storage_key}"',
        )


class FileTooLargeError(ServiceError):
    def __init__(self, size_bytes: int, max_bytes: int) -> None:
        super().__init__(
            status_code=413,
            code="FILE_TOO_LARGE",
            message=f"File size {size_bytes} bytes exceeds maximum allowed {max_bytes} bytes",
            details={"size_bytes": size_bytes, "max_bytes": max_bytes},
        )


class UnsupportedMediaTypeError(ServiceError):
    def __init__(self, mime_type: str) -> None:
        super().__init__(
            status_code=415,
            code="UNSUPPORTED_MEDIA_TYPE",
            message=f'Unsupported media type "{mime_type}". Supported: PDF, Markdown, plain text.',
            details={"mime_type": mime_type},
        )


class EmptyDocumentError(ServiceError):
    def __init__(self, message: str = "Document contains no extractable text.") -> None:
        super().__init__(
            status_code=422,
            code="EMPTY_DOCUMENT",
            message=message,
        )


class InvalidPdfError(ServiceError):
    def __init__(self, message: str = "PDF file is corrupted or password-protected.") -> None:
        super().__init__(
            status_code=422,
            code="INVALID_PDF",
            message=message,
        )


class IngestProcessingError(ServiceError):
    def __init__(self, message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(
            status_code=500,
            code="INGEST_PROCESSING_ERROR",
            message=message,
            details=details,
        )
