---
name: math-and-tables
description: Supported KaTeX/LaTeX math grammar, rectangular tables, figures, and ID-based cross-references.
---

# Math, Tables, Figures & Cross-References

1. **Math Grammar**:
   - Use `inlineMath` (`attrs: { latex }`) for variables/short formulas in prose and `displayMath` (`attrs: { latex }`) for numbered standalone equations.
   - Use standard KaTeX-compatible LaTeX only (`\frac`, `\sum`, `\int`, `\alpha`, `\begin{pmatrix}...\end{pmatrix}`, etc.). Unsafe TeX commands (`\input`, `\write18`, `\include`, `\catcode`) are strictly rejected.
   - Always check `lintPreview` / `verify_document` for KaTeX parse errors and fix reported offsets immediately.
2. **Tables**:
   - Construct simple rectangular `table` nodes (`tableRow` -> `tableHeader` / `tableCell` containing `paragraph` blocks) with a descriptive `attrs.caption`.
   - Merged cells (`colspan`/`rowspan` > 1) are outside MVP v1 and flagged by diagnostics.
3. **Figures**:
   - Never invent `attachmentId` values. Inspect existing attachments via `doc_get_metadata()` and supply meaningful `caption` and `altText`.
4. **ID-Based Cross-References**:
   - Reference figures, tables, equations, and sections using `crossRef` inline nodes (`attrs: { targetId, targetKind: 'figure' | 'table' | 'equation' | 'section' }`), never hardcoding `"рис. 3"` or `"табл. 1"` as plain text.
