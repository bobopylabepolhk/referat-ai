# Referat AI — Agent & Codebase Guidelines

## TypeScript Rules (Strict)

1. **Never use the non-null assertion operator (`!`) in `.ts` files** (both `src/` and `tests/`).
   - Always narrow with explicit guards (`if (!value) throw ...` or `if (value !== undefined)`), `const item = arr.pop(); if (!item) break;`, or safe defaults instead of `x!`.
2. **Never fake promises or wrap synchronous/lazy initialization in `async` IIFEs.**
   - Do not write `(async () => { ... })()` to cache a promise or make synchronous code look asynchronous. Keep synchronous functions synchronous.
3. **Avoid repetitive `if` chains** when a lookup map, early return, or small helper is clearer.
4. **Respect `document-service/tsconfig.json` (`erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`)**:
   - Always use `import type` for type-only imports.
   - Never use TypeScript `enum`, `namespace`, or constructor parameter properties (`constructor(private x: T)`).
   - Use `.ts` extensions on relative imports.

- No new suppression comments: `@ts-ignore`, `eslint-disable`, `# noqa`, `# type: ignore`
- No unimplemented stubs: `throw new Error("Not implemented")`, empty `catch {}`
- No skipped or deleted tests without a reason in the commit message
- No secrets in source
- This file does not get weakened to make a change pass
