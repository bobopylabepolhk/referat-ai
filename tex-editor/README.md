# Referat-AI TeX Editor Microfrontend

Client-side Svelte 5 + TypeScript + TipTap Core (ProseMirror) microfrontend for editing academic papers, validating against versioned formatting profiles, and exporting deterministic LaTeX projects.

## Architecture

- `packages/document-model` — Pure TypeScript package (no DOM, Svelte, or Node APIs): snapshot schema & migrations (`v1 -> v2`), pure-JS SHA-256 content-addressed attachment IDs, safe mathematical grammar validator, built-in versioned formatting profiles (derived from `../reference-template`), profile diffing, outline subtree reordering, dynamic numbering, and diagnostics.
- `packages/tex-exporter` — Pure TypeScript package (no DOM, Svelte, or Node APIs): context-aware LaTeX escaping (text, URLs, labels, math), profile-driven preamble/titlepage/abstract/bibliography rendering, and ZIP bundling (`main.tex`, `assets/`, `BUILD.md`) via `fflate`.
- `src/` — Svelte 5 UI with CSS Modules + SCSS (`*.module.scss`, zero global host styles), TipTap Core extensions, MS Word/browser HTML paste sanitizer, and IndexedDB draft/attachment storage via `idb`.

## Entry Points

1. **ES Module Microfrontend**: `src/index.ts` -> `dist/lib/tex-editor.js` + `dist/lib/tex-editor.css` + `dist/lib/index.d.ts`
   - Public contract: `mountEditor(element, options)` returning `{ getSnapshot(), setReadOnly(value), destroy() }`.
   - Emits `onDirty`, `onSaved`, `onValidationChanged`, `onRenderStateChanged`.
2. **Standalone Dev/Test Host**: `index.html` + `src/standalone/main.ts` -> `dist/standalone/`.

## Scripts

```bash
npm run dev          # Start standalone Vite dev server
npm run check        # Run svelte-check + TypeScript check
npm run build        # Build packages, standalone app, and ES module library
npm test             # Run Vitest unit & lifecycle tests
npm run test:e2e     # Run Playwright real-browser E2E tests
```

## Pinned TeX Environment

Exported `.tex` / `.zip` projects target **TeX Live 2024** (`pdflatex`):

```bash
pdflatex -interaction=nonstopmode -halt-on-error main.tex && pdflatex -interaction=nonstopmode -halt-on-error main.tex
```
