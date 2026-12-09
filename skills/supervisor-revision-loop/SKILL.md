---
name: supervisor-revision-loop
description: Handling supervisor feedback, rejected proposals, stale conflicts, and cross-session work intents.
---

# Supervisor Revision Loop & Work Intents

1. **Cross-Session Continuity (`work_intents`)**:
   - Start each session by calling `brief_get()`, `doc_get_outline()`, and `work_list_intents()`.
   - Record dead-end search queries (`appendTriedQuery`) and progress (`in_progress` -> `drafted` -> `verified`) via `work_update_intent()` so another BYO agent or later session never repeats wasted work.
2. **Supervisor & Student Feedback**:
   - Check `memory_list(category='supervisor_feedback')` and `memory_list(category='rejected_claim')` before drafting revisions.
   - Call `doc_list_proposals(status='rejected')` to read `userFeedback` on prior rejected proposals and avoid repeating rejected phrasing or claims.
3. **Stale Proposals & Circuit Breaker**:
   - If `doc_propose_patches` returns `status: 'stale'` with `conflictNodes`, re-read `doc_get_outline()` and `doc_get_section(sectionId)` at the latest revision and re-propose against the new `baseRevision`.
   - After 3 consecutive stale/invalid proposals, `CIRCUIT_BREAKER_OPEN` triggers; call a read tool (`doc_get_outline` / `doc_get_section`) to inspect fresh state and reset the breaker.
4. **Final Verification Gate**:
   - Before marking a work intent `verified`, run `verify_document()` (zero `error` diagnostics) and, when `render:preview` scope is granted, `verify_render_check()` to confirm clean LaTeX PDF compilation.
