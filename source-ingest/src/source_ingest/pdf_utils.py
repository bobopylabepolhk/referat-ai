import gc
import traceback
from pathlib import Path

import pymupdf

from source_ingest.errors import InvalidPdfError


def open_pdf_document(pdf_path: Path) -> pymupdf.Document:
    """Open a PDF via PyMuPDF, rejecting corrupted or encrypted files cleanly."""
    err_msg: str | None = None
    try:
        doc = pymupdf.open(pdf_path)
    except (pymupdf.FileDataError, RuntimeError, ValueError) as exc:
        err_msg = str(exc)
        if exc.__traceback__ is not None:
            traceback.clear_frames(exc.__traceback__)

    if err_msg is not None:
        gc.collect()
        raise InvalidPdfError(f"Failed to open PDF: {err_msg}")

    if doc.needs_pass:
        doc.close()
        raise InvalidPdfError("PDF is password-protected and cannot be processed.")
    return doc
