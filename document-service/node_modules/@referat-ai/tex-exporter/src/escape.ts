const TEXT_ESCAPE_MAP: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '$': '\\$',
  '&': '\\&',
  '#': '\\#',
  '_': '\\_',
  '%': '\\%',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
};

const TEXT_ESCAPE_RE = /[\\{}$&#_%~^<>]/g;

/**
 * Escapes ordinary prose text for LaTeX in a single pass.
 * Ensures arbitrary commands typed in body text (like \input{...} or \write18)
 * are rendered as literal text and never executed by TeX.
 */
export function escapeLatexText(text: string): string {
  return text.replace(TEXT_ESCAPE_RE, (ch) => TEXT_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Escapes a URL for safe placement inside \href{url}{label}.
 */
export function escapeLatexUrl(url: string): string {
  const trimmed = url.trim();
  return trimmed.replace(/([%#&~{}\\])/g, '\\$1');
}

/**
 * Sanitizes an identifier into an ASCII-safe LaTeX label key.
 */
export function sanitizeLatexLabel(id: string): string {
  return id.replace(/[^a-zA-Z0-9:_-]/g, '_');
}
