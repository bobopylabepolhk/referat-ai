from types import SimpleNamespace
from typing import Self

from source_ingest.parsers.pdf_parser import DoclingPdfParser


class _StubChunker:
    def contextualize(self, chunk: object) -> str:
        return str(getattr(chunk, "text", ""))


class _StubBBox:
    def __init__(self, l: float, t: float, r: float, b: float) -> None:  # noqa: E741
        self.l = l  # noqa: E741
        self.t = t
        self.r = r
        self.b = b

    def to_top_left_origin(self, page_height: float) -> Self:
        return type(self)(self.l, page_height - self.b, self.r, page_height - self.t)


def test_extract_chunks_preserves_first_page_and_per_page_cursors() -> None:
    parser = DoclingPdfParser(embedding_model="intfloat/multilingual-e5-small")
    parser._chunker = _StubChunker()  # type: ignore[assignment]

    dl_doc = SimpleNamespace(
        pages={
            1: SimpleNamespace(size=SimpleNamespace(height=842.0)),
            2: SimpleNamespace(size=SimpleNamespace(height=842.0)),
        }
    )

    chunk_spanning = SimpleNamespace(
        text="Повторяющийся фрагмент текста",
        meta=SimpleNamespace(
            headings=["Глава 1"],
            doc_items=[
                SimpleNamespace(
                    label=None,
                    prov=[
                        SimpleNamespace(page_no=1, bbox=_StubBBox(50.0, 100.0, 300.0, 120.0)),
                        SimpleNamespace(page_no=2, bbox=_StubBBox(50.0, 700.0, 300.0, 720.0)),
                    ],
                )
            ],
        ),
    )
    chunk_second_same_page = SimpleNamespace(
        text="Повторяющийся фрагмент текста",
        meta=SimpleNamespace(
            headings=["Глава 1"],
            doc_items=[
                SimpleNamespace(
                    label=None,
                    prov=[
                        SimpleNamespace(page_no=1, bbox=_StubBBox(50.0, 50.0, 300.0, 70.0)),
                    ],
                )
            ],
        ),
    )

    page1_text = "Повторяющийся фрагмент текста и далее Повторяющийся фрагмент текста."
    page2_text = "Продолжение на второй странице."

    drafts = parser._extract_chunks(
        dl_doc=dl_doc,
        raw_chunks=[chunk_spanning, chunk_second_same_page],
        page_texts=[page1_text, page2_text],
    )
    assert len(drafts) == 2
    assert drafts[0].page_number == 1
    assert drafts[0].char_start == 0
    assert drafts[1].page_number == 1
    assert drafts[1].char_start > drafts[0].char_end
