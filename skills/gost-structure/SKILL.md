---
name: gost-structure
description: Structural conventions for Russian academic papers (GOST 7.32-2017 and university profiles).
---

# GOST Structure & Profile Compliance

1. **Inspect Rules First**: Call `brief_get_profile_rules()` (or pass a specific `category`: `title_page`, `structure`, `content`, `references`, `math`, `attachments`) before restructuring headings or metadata.
2. **Required Sections**:
   - Most Russian coursework and report profiles require `Введение` (`numbered: false`, `level: 1`), numbered body chapters (`level: 1`, `numbered: true`), and `Заключение` (`numbered: false`, `level: 1`).
   - Do not invent manual section numbers in heading text (e.g., write `"Обзор литературы"`, never `"1.1 Обзор литературы"`) — numbering is computed deterministically from `level` and `numbered`.
3. **Heading Depth**: Never exceed `level: 3` (`structuralRules.maxHeadingDepth`). Avoid orphaned single subsections.
4. **Objectives Alignment**: Every numbered objective in `brief_get().objectives` should map cleanly to body chapters and conclusions; verify with `verify_objectives_coverage()`.
5. **Typed Patches Only**: Use `insert_section` to add sections and `delete_section` (never `delete_block` on a heading that owns children) to remove sections. Never emit raw LaTeX preambles or `\section` strings.
