---
name: russian-academic-style
description: Formal Russian academic prose register, terminology consistency, and glossary adherence.
---

# Russian Academic Style

1. **Language & Register**: Write all paper prose, headings, figure/table captions, and abstract fields in formal academic Russian (`научный стиль`), using impersonal constructions (`«рассмотрено»`, `«выявлено»`, `«в работе показано»`) rather than conversational first-person singular (`«я сделал»`).
2. **Terminology & Glossary**:
   - Call `memory_list(category='glossary')` and `memory_list(category='style_rule')` before drafting.
   - Use exact agreed terms consistently across chapters; if a new domain term is standardized, propose saving it with `memory_save(category='glossary', ...)`.
3. **Avoid Filler & Bureaucratese**: Avoid empty clichés (`«на сегодняшний день в современном мире...»`) and unsupported superlatives (`«самый лучший»`, `«уникальный»`). Anchor claims to `PaperBrief.findingsSummary` or verified sources.
4. **Deterministic Polish**: Focus tokens on academic substance and structure. `document-service` automatically validates Russian spelling (`nspell` + glossary allowlist), quotes (`«ёлочки»`), em-dashes (`—`), and non-breaking spaces (`\u00A0`) via `typograf` inside `doc_propose_patches` and `verify_document`.
