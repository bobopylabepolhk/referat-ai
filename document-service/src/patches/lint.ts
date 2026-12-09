import katex from 'katex';
import nspell from 'nspell';
import dictionaryRu from 'dictionary-ru';
import TypografPkg, { type TypografPrefs } from 'typograf';
import {
  extractPlainText,
  type DeterministicLintIssue,
  type DocNode,
  type DocumentSnapshot,
} from '@referat-ai/document-model';
import { getNodeIdOrFallback } from './nodeUtils.ts';

export interface TypografAdapter {
  execute(text: string): string;
}

export interface SpellCheckerAdapter {
  correct(word: string): boolean;
  suggest(word: string): string[];
}

export interface LintSnapshotOptions {
  katex?: boolean;
  typograf?: boolean;
  spell?: boolean;
  glossary?: readonly string[];
  targetNodeIds?: ReadonlySet<string>;
}

export interface IDocumentLinter {
  lintSnapshot(
    snapshot: DocumentSnapshot,
    options?: LintSnapshotOptions,
  ): DeterministicLintIssue[];
  autofixTypography(
    snapshot: DocumentSnapshot,
    targetNodeIds?: ReadonlySet<string>,
  ): DocumentSnapshot;
}

const TypografCtor =
  (TypografPkg as unknown as { default?: new (prefs: TypografPrefs) => TypografAdapter })
    .default ?? (TypografPkg as unknown as new (prefs: TypografPrefs) => TypografAdapter);

let cachedDefaultTypograf: TypografAdapter | undefined;
let cachedDefaultSpellChecker: SpellCheckerAdapter | undefined;

function getDefaultAdapters(): {
  typograf: TypografAdapter;
  spellChecker: SpellCheckerAdapter;
} {
  if (!cachedDefaultTypograf) {
    cachedDefaultTypograf = new TypografCtor({ locale: ['ru', 'en-US'] });
  }
  if (!cachedDefaultSpellChecker) {
    cachedDefaultSpellChecker = nspell(dictionaryRu);
  }
  return {
    typograf: cachedDefaultTypograf,
    spellChecker: cachedDefaultSpellChecker,
  };
}

const CYRILLIC_WORD_RE = /[А-ЯЁа-яё]+(?:-[А-ЯЁа-яё]+)*/g;
const ALL_CAPS_ACRONYM_RE = /^[А-ЯЁ]{2,}(?:-[А-ЯЁ]{2,})*$/;
const URL_PATTERN_RE = /https?:\/\/\S+/i;
const MAX_SUGGESTION_CACHE = 512;
const MAX_SUGGEST_WORD_LEN = 16;
const MAX_SUGGEST_CALLS_PER_PASS = 10;

function walkAllNodes(
  node: DocNode | undefined,
  visitor: (n: DocNode, parentTopLevelId: string) => void,
  currentTopLevelId = 'doc',
  depth = 0,
): void {
  if (!node) return;
  const topId =
    depth === 1
      ? getNodeIdOrFallback(node, `block-${currentTopLevelId}`)
      : currentTopLevelId;
  visitor(node, topId);
  if (!Array.isArray(node.content)) return;
  for (let i = 0; i < node.content.length; i++) {
    const child = node.content[i];
    if (!child) continue;
    walkAllNodes(child, visitor, depth === 0 ? String(i) : topId, depth + 1);
  }
}

function shouldCheckNode(
  nodeId: string,
  topLevelId: string,
  targetNodeIds?: ReadonlySet<string>,
): boolean {
  if (!targetNodeIds || targetNodeIds.size === 0) return true;
  return targetNodeIds.has(nodeId) || targetNodeIds.has(topLevelId);
}

function isUnlinkedTextNode(node: DocNode): node is DocNode & { text: string } {
  if (node.type !== 'text' || typeof node.text !== 'string') {
    return false;
  }
  const hasLinkMark = node.marks?.some((m) => m.type === 'link') ?? false;
  return !hasLinkMark && !URL_PATTERN_RE.test(node.text);
}

function hasNonPlainTextInline(block: DocNode): boolean {
  const children = block.content ?? [];
  return children.some((child) => !isUnlinkedTextNode(child));
}

function executeTypografOnText(
  typograf: TypografAdapter,
  text: string,
  preserveEdgeSpaces = false,
): string {
  if (!text.trim() || URL_PATTERN_RE.test(text)) {
    return text;
  }
  const executed = typograf.execute(text);
  if (!preserveEdgeSpaces || !executed) {
    return executed;
  }
  const leading = text.match(/^[ \t]+/)?.[0] ?? '';
  const trailing = text.match(/[ \t]+$/)?.[0] ?? '';
  return `${leading}${executed}${trailing}`;
}

function checkMathNodes(
  doc: DocNode,
  targetNodeIds?: ReadonlySet<string>,
): DeterministicLintIssue[] {
  const issues: DeterministicLintIssue[] = [];
  let eqIdx = 0;

  walkAllNodes(doc, (node, topLevelId) => {
    if (node.type !== 'inlineMath' && node.type !== 'displayMath') return;
    eqIdx += 1;
    const nodeId = getNodeIdOrFallback(node, `${node.type}-${eqIdx}`);
    if (!shouldCheckNode(nodeId, topLevelId, targetNodeIds)) return;

    const latex = typeof node.attrs?.latex === 'string' ? node.attrs.latex : '';
    const displayMode = node.type === 'displayMath';
    try {
      katex.renderToString(latex, {
        displayMode,
        throwOnError: true,
        strict: 'ignore',
      });
    } catch (err) {
      const parseErr = err as { position?: number; message?: string };
      issues.push({
        id: `katex.${nodeId}.${eqIdx}`,
        tool: 'katex',
        severity: 'error',
        nodeId,
        ...(typeof parseErr.position === 'number' ? { offset: parseErr.position } : {}),
        message: parseErr.message ?? 'Invalid LaTeX math expression.',
      });
    }
  });

  return issues;
}

function hasMixedInlineTypographyChange(
  node: DocNode,
  typograf: TypografAdapter,
): boolean {
  if (isUnlinkedTextNode(node)) {
    return executeTypografOnText(typograf, node.text, true) !== node.text;
  }
  if (!Array.isArray(node.content)) return false;
  return node.content.some((child) => hasMixedInlineTypographyChange(child, typograf));
}

function checkRussianTypography(
  doc: DocNode,
  typograf: TypografAdapter,
  targetNodeIds?: ReadonlySet<string>,
): DeterministicLintIssue[] {
  const issues: DeterministicLintIssue[] = [];
  const blocks = doc.content ?? [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!block) continue;
    const nodeId = getNodeIdOrFallback(block, `${block.type}-${i}`);
    if (!shouldCheckNode(nodeId, nodeId, targetNodeIds)) continue;

    if (block.type === 'paragraph' || block.type === 'heading') {
      if (!hasNonPlainTextInline(block)) {
        const text = (block.content ?? []).map((c) => c.text ?? '').join('');
        if (!text.trim()) continue;
        const fixed = executeTypografOnText(typograf, text);
        if (fixed !== text) {
          issues.push({
            id: `typograf.${nodeId}`,
            tool: 'typograf',
            severity: 'info',
            nodeId,
            message:
              'Предложено исправление русской типографики (кавычки, тире, неразрывные пробелы).',
            autoFixText: fixed,
          });
        }
      } else if (hasMixedInlineTypographyChange(block, typograf)) {
        // Mixed blocks contain inlineMath/citation/link nodes; omit autoFixText so callers
        // apply snapshot-level autofixTypography rather than overwriting inline atoms.
        issues.push({
          id: `typograf.${nodeId}`,
          tool: 'typograf',
          severity: 'info',
          nodeId,
          message:
            'Предложено исправление русской типографики в текстовых фрагментах блока.',
        });
      }
    } else if (
      (block.type === 'figure' || block.type === 'table') &&
      typeof block.attrs?.caption === 'string' &&
      block.attrs.caption.trim().length > 0
    ) {
      const caption = block.attrs.caption;
      const fixed = executeTypografOnText(typograf, caption);
      if (fixed !== caption) {
        issues.push({
          id: `typograf.${nodeId}.caption`,
          tool: 'typograf',
          severity: 'info',
          nodeId,
          message: 'Предложено исправление типографики подписи.',
          autoFixText: fixed,
        });
      }
    }
  }

  return issues;
}

function buildGlossaryAllowSet(glossary?: readonly string[]): Set<string> {
  const allowed = new Set<string>();
  if (!glossary) return allowed;
  for (const term of glossary) {
    for (const token of term.match(CYRILLIC_WORD_RE) ?? []) {
      const lower = token.toLowerCase();
      allowed.add(lower);
      allowed.add(lower.replace(/ё/g, 'е'));
    }
  }
  return allowed;
}

function isWordAllowed(
  word: string,
  allowSet: ReadonlySet<string>,
  spellChecker: SpellCheckerAdapter,
): boolean {
  if (ALL_CAPS_ACRONYM_RE.test(word)) return true;
  const lower = word.toLowerCase();
  if (allowSet.has(lower) || allowSet.has(lower.replace(/ё/g, 'е'))) {
    return true;
  }
  if (spellChecker.correct(word) || spellChecker.correct(lower)) {
    return true;
  }
  if (word.includes('-')) {
    const parts = word.split('-').filter((p) => p.length > 0);
    if (parts.length > 1 && parts.every((p) => isWordAllowed(p, allowSet, spellChecker))) {
      return true;
    }
  }
  return false;
}

function autofixNodeTypography(
  node: DocNode,
  typograf: TypografAdapter,
  preserveEdgeSpaces = false,
): DocNode {
  const next: DocNode = { ...node };
  if (
    (next.type === 'figure' || next.type === 'table') &&
    typeof next.attrs?.caption === 'string'
  ) {
    next.attrs = {
      ...next.attrs,
      caption: executeTypografOnText(typograf, next.attrs.caption),
    };
  }
  if (isUnlinkedTextNode(next)) {
    next.text = executeTypografOnText(typograf, next.text, preserveEdgeSpaces);
    return next;
  }
  if (Array.isArray(next.content)) {
    const isMixedBlock =
      (next.type === 'paragraph' || next.type === 'heading') && hasNonPlainTextInline(next);
    next.content = next.content.map((child) =>
      autofixNodeTypography(child, typograf, isMixedBlock || preserveEdgeSpaces),
    );
  }
  return next;
}

export function createRussianDocumentLinter(adapters?: {
  typograf?: TypografAdapter;
  spellChecker?: SpellCheckerAdapter;
}): IDocumentLinter {
  const resolved = adapters?.typograf && adapters?.spellChecker
    ? { typograf: adapters.typograf, spellChecker: adapters.spellChecker }
    : getDefaultAdapters();
  const typograf = adapters?.typograf ?? resolved.typograf;
  const spellChecker = adapters?.spellChecker ?? resolved.spellChecker;
  const suggestionCache = new Map<string, string[]>();

  function getCachedSuggestions(
    word: string,
    budgetRemaining: number,
  ): { items: string[]; computed: boolean } {
    const cached = suggestionCache.get(word);
    if (cached !== undefined) {
      return { items: cached, computed: false };
    }
    if (budgetRemaining <= 0 || word.length > MAX_SUGGEST_WORD_LEN) {
      return { items: [], computed: false };
    }
    const computed = spellChecker.suggest(word).slice(0, 5);
    if (suggestionCache.size >= MAX_SUGGESTION_CACHE) {
      const oldest = suggestionCache.keys().next().value;
      if (oldest !== undefined) suggestionCache.delete(oldest);
    }
    suggestionCache.set(word, computed);
    return { items: computed, computed: true };
  }

  function checkSpelling(
    doc: DocNode,
    options: { glossary?: readonly string[]; targetNodeIds?: ReadonlySet<string> } = {},
  ): DeterministicLintIssue[] {
    const issues: DeterministicLintIssue[] = [];
    const allowSet = buildGlossaryAllowSet(options.glossary);
    const blocks = doc.content ?? [];
    let suggestBudget = MAX_SUGGEST_CALLS_PER_PASS;

    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      if (!block) continue;
      const nodeId = getNodeIdOrFallback(block, `${block.type}-${i}`);
      if (!shouldCheckNode(nodeId, nodeId, options.targetNodeIds)) continue;

      const text =
        block.type === 'figure' || block.type === 'table'
          ? `${typeof block.attrs?.caption === 'string' ? block.attrs.caption : ''} ${extractPlainText(block)}`
          : extractPlainText(block);

      if (!text.trim()) continue;

      CYRILLIC_WORD_RE.lastIndex = 0;
      let match: RegExpExecArray | null = CYRILLIC_WORD_RE.exec(text);
      while (match !== null) {
        const word = match[0];
        if (word.length >= 2 && !isWordAllowed(word, allowSet, spellChecker)) {
          const { items: suggestions, computed } = getCachedSuggestions(word, suggestBudget);
          if (computed) suggestBudget -= 1;
          issues.push({
            id: `nspell.${nodeId}.${match.index}`,
            tool: 'nspell',
            severity: 'warning',
            nodeId,
            offset: match.index,
            length: word.length,
            message: `Возможная орфографическая ошибка: «${word}».`,
            suggestions,
          });
        }
        match = CYRILLIC_WORD_RE.exec(text);
      }
    }

    return issues;
  }

  return {
    lintSnapshot(
      snapshot: DocumentSnapshot,
      options: LintSnapshotOptions = {},
    ): DeterministicLintIssue[] {
      const issues: DeterministicLintIssue[] = [];
      if (options.katex ?? true) {
        issues.push(...checkMathNodes(snapshot.content, options.targetNodeIds));
      }
      if (options.typograf ?? true) {
        issues.push(...checkRussianTypography(snapshot.content, typograf, options.targetNodeIds));
      }
      if (options.spell ?? true) {
        issues.push(
          ...checkSpelling(snapshot.content, {
            glossary: options.glossary,
            targetNodeIds: options.targetNodeIds,
          }),
        );
      }
      return issues;
    },

    autofixTypography(
      snapshot: DocumentSnapshot,
      targetNodeIds?: ReadonlySet<string>,
    ): DocumentSnapshot {
      const next = structuredClone(snapshot);
      if (!Array.isArray(next.content.content)) return next;

      next.content.content = next.content.content.map((block, idx) => {
        const id = getNodeIdOrFallback(block, `${block.type}-${idx}`);
        if (targetNodeIds && targetNodeIds.size > 0 && !targetNodeIds.has(id)) {
          return block;
        }
        return autofixNodeTypography(block, typograf);
      });

      return next;
    },
  };
}
