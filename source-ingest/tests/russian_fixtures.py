from pathlib import Path

import pymupdf

from tests.conftest import find_cyrillic_font

SAMPLE_RUSSIAN_MARKDOWN_NOTE = (
    "# Протокол эксперимента\n"
    "## Методика измерений\n"
    "Проведено сравнение лексического поиска PostgreSQL и векторного поиска pgvector "
    "на выборке из 120 русскоязычных научных публикаций по ГОСТ 7.32-2017.\n\n"
    "## Выводы\n"
    "Гибридное ранжирование RRF увеличило полноту выдачи на 18 процентов.\n"
)

SAMPLE_RUSSIAN_CP1251_TEXT = (
    "Лабораторная заметка: оценка качества извлечения цитат из отсканированных "
    "русскоязычных источников по ГОСТ 7.32-2017.\n"
    "Результаты подтверждают устойчивость нормализации букв ё и е.\n"
)

SAMPLE_RUSSIAN_CP1251_BYTES = SAMPLE_RUSSIAN_CP1251_TEXT.encode("cp1251")


def create_two_column_russian_pdf(path: Path) -> Path:
    """Create a 2-column Russian academic journal PDF with headers, footers, and hyphenation."""
    font_path = find_cyrillic_font()
    doc = pymupdf.open()
    try:
        pages_columns = [
            (
                "1",
                [
                    "1. Постановка задачи",
                    "Современные информа-",
                    "ционные системы анализа",
                    "научных текстов требуют",
                    "точной верификации цитат",
                    "в соответствии с ГОСТ",
                    "7.32-2017 и правилами",
                    "оформления библиографии.",
                ],
                [
                    "2. Архитектура поиска",
                    "Объединение морфологи-",
                    "ческого индекса русского",
                    "языка и плотных векторов",
                    "повышает релевантность",
                    "поиска по фрагментам",
                    "источников курсовой работы.",
                ],
            ),
            (
                "2",
                [
                    "3. Результаты эксперимента",
                    "На контрольной выборке",
                    "русскоязычных статей",
                    "гибридный алгоритм RRF",
                    "превзошёл одиночные",
                    "методы по метрике MRR.",
                ],
                [
                    "4. Заключение",
                    "Предложенный конвейер",
                    "обеспечивает воспроизво-",
                    "димость ссылок и точные",
                    "координаты фрагментов.",
                ],
            ),
        ]

        for page_num_str, left_lines, right_lines in pages_columns:
            page = doc.new_page(width=595, height=842)
            page.insert_font(fontname="cyr", fontfile=str(font_path))

            # Running header and footer
            page.insert_text(
                (42, 36),
                "Вестник прикладной информатики",
                fontname="cyr",
                fontsize=9,
            )
            page.insert_text((290, 815), page_num_str, fontname="cyr", fontsize=9)

            y_left = 80
            for idx, line in enumerate(left_lines):
                size = 12 if idx == 0 else 10
                page.insert_text((42, y_left), line, fontname="cyr", fontsize=size)
                y_left += 20 if idx == 0 else 16

            y_right = 80
            for idx, line in enumerate(right_lines):
                size = 12 if idx == 0 else 10
                page.insert_text((312, y_right), line, fontname="cyr", fontsize=size)
                y_right += 20 if idx == 0 else 16

        doc.set_metadata(
            {
                "title": "Гибридный поиск в русскоязычных академических корпусах",
                "author": "Смирнов А. В., Соколова Е. Н.",
                "creationDate": "D:20240515100000",
            }
        )
        doc.save(path)
    finally:
        doc.close()
    return path


def create_russian_table_pdf(path: Path) -> Path:
    """Create a Russian academic PDF containing a structured GOST comparison table."""
    font_path = find_cyrillic_font()
    doc = pymupdf.open()
    try:
        page = doc.new_page(width=595, height=842)
        page.insert_font(fontname="cyr", fontfile=str(font_path))

        page.insert_text(
            (56, 68),
            "Таблица 1 — Сравнение методов поиска",
            fontname="cyr",
            fontsize=12,
        )
        page.insert_text(
            (56, 94),
            "В таблице приведены результаты оценки точности поиска по русскоязычным источникам.",
            fontname="cyr",
            fontsize=10,
        )

        rows = [
            ["Метод поиска", "Точность P@5", "Задержка, мс"],
            ["Лексический FTS", "0,74", "12"],
            ["Векторный E5", "0,81", "19"],
            ["Гибридный RRF", "0,89", "24"],
        ]
        col_xs = [56, 256, 396, 536]
        row_top = 120
        row_h = 28

        for r_idx, row in enumerate(rows):
            y0 = row_top + r_idx * row_h
            y1 = y0 + row_h
            for c_idx, cell in enumerate(row):
                rect = pymupdf.Rect(col_xs[c_idx], y0, col_xs[c_idx + 1], y1)
                page.draw_rect(rect, color=(0, 0, 0), width=0.8)
                page.insert_text(
                    (col_xs[c_idx] + 8, y0 + 18),
                    cell,
                    fontname="cyr",
                    fontsize=10,
                )

        doc.set_metadata(
            {
                "title": "Сравнительный анализ алгоритмов поиска",
                "author": "Волков П. С.",
            }
        )
        doc.save(path)
    finally:
        doc.close()
    return path


def create_mixed_digital_and_scanned_russian_pdf(path: Path) -> Path:
    """Create a 2-page Russian PDF: page 1 digital text, page 2 image-only scanned Russian."""
    font_path = find_cyrillic_font()

    # Render page 2 text to a PNG image first
    tmp_doc = pymupdf.open()
    try:
        tmp_page = tmp_doc.new_page(width=595, height=842)
        tmp_page.insert_font(fontname="cyr", fontfile=str(font_path))
        tmp_page.insert_text(
            (56, 110),
            "Приложение А. Результаты сканирования",
            fontname="cyr",
            fontsize=18,
        )
        tmp_page.insert_text(
            (56, 150),
            "Экспериментальная проверка качества распознавания",
            fontname="cyr",
            fontsize=16,
        )
        pix = tmp_page.get_pixmap(dpi=200)
        img_bytes = pix.tobytes("png")
    finally:
        tmp_doc.close()

    doc = pymupdf.open()
    try:
        p1 = doc.new_page(width=595, height=842)
        p1.insert_font(fontname="cyr", fontfile=str(font_path))
        p1.insert_text((56, 72), "Глава 1. Теоретические основы", fontname="cyr", fontsize=12)
        p1.insert_text(
            (56, 100),
            "Цифровая страница отчёта по научно-исследовательской работе содержит "
            "исходные определения и постановку цели.",
            fontname="cyr",
            fontsize=11,
        )

        p2 = doc.new_page(width=595, height=842)
        p2.insert_image(pymupdf.Rect(0, 0, 595, 842), stream=img_bytes)

        doc.save(path)
    finally:
        doc.close()
    return path
