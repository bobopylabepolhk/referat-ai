import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PROFILES,
  type DocNode,
  type DocumentSnapshot,
  type PatchOperation,
} from '@referat-ai/document-model';
import {
  createDocumentPatchEngine,
  createRussianDocumentLinter,
  PatchApplyError,
  type SpellCheckerAdapter,
} from '../../src/patches/index.ts';
import { makeValidSnapshot } from '../helpers/fixtures.ts';

function makeMultiSectionSnapshot(): DocumentSnapshot {
  const base = makeValidSnapshot({ documentId: 'doc_patch_unit', revision: 1 });
  return {
    ...base,
    content: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { id: 'sec-intro', level: 1, numbered: false },
          content: [{ type: 'text', text: 'Введение' }],
        },
        {
          type: 'paragraph',
          attrs: { id: 'p-intro-1' },
          content: [
            { type: 'text', text: 'Актуальность исследования описана в работе ' },
            { type: 'citation', attrs: { id: 'cit-1', sourceIds: ['src-gost'] } },
            { type: 'text', text: '.' },
          ],
        },
        {
          type: 'heading',
          attrs: { id: 'sec-ch1', level: 1, numbered: true },
          content: [{ type: 'text', text: 'Анализ методов' }],
        },
        {
          type: 'paragraph',
          attrs: { id: 'p-ch1-1' },
          content: [{ type: 'text', text: 'Первый абзац первой главы.' }],
        },
        {
          type: 'displayMath',
          attrs: { id: 'eq-1', latex: '\\frac{a}{b} = c' },
        },
        {
          type: 'heading',
          attrs: { id: 'sec-ch1-1', level: 2, numbered: true },
          content: [{ type: 'text', text: 'Подраздел 1.1' }],
        },
        {
          type: 'paragraph',
          attrs: { id: 'p-sub-1' },
          content: [{ type: 'text', text: 'Детали подраздела.' }],
        },
        {
          type: 'heading',
          attrs: { id: 'sec-concl', level: 1, numbered: false },
          content: [{ type: 'text', text: 'Заключение' }],
        },
        {
          type: 'paragraph',
          attrs: { id: 'p-concl-1' },
          content: [{ type: 'text', text: 'Выводы по работе.' }],
        },
      ],
    },
  };
}

function getDefaultProfile() {
  const profile = BUILTIN_PROFILES[0];
  expect(profile).toBeDefined();
  if (!profile) throw new Error('Expected built-in profile');
  return profile;
}

describe('DocumentPatchEngine & RussianDocumentLinter', () => {
  it('evaluates all 9 PatchOperation variants and assigns stable IDs automatically', () => {
    const base = makeMultiSectionSnapshot();
    const engine = createDocumentPatchEngine();
    const profile = getDefaultProfile();
    const ops: PatchOperation[] = [
      {
        op: 'replace_block',
        targetNodeId: 'p-intro-1',
        newNode: {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Обновлённое введение.' }],
        },
      },
      {
        op: 'insert_after_block',
        afterNodeId: 'p-intro-1',
        newNodes: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Второй абзац введения.' }],
          },
        ],
      },
      {
        op: 'insert_section',
        afterSectionNodeId: 'sec-ch1',
        heading: { level: 1, numbered: true, text: 'Практическая часть' },
        blocks: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Описание эксперимента.' }],
          },
        ],
      },
      {
        op: 'delete_block',
        targetNodeId: 'eq-1',
      },
      {
        op: 'delete_section',
        headingNodeId: 'sec-ch1-1',
      },
      {
        op: 'update_title_field',
        fieldKey: 'department',
        value: 'Высшая школа программной инженерии',
      },
      {
        op: 'update_abstract',
        patch: { summary: 'Расширенная аннотация работы.' },
      },
      {
        op: 'upsert_source',
        source: {
          id: 'src-new',
          type: 'article',
          authors: 'Сидоров С.С.',
          title: 'Новые методы анализа',
          year: '2025',
        },
      },
      {
        op: 'add_comment',
        targetNodeId: 'p-concl-1',
        severity: 'suggestion',
        message: 'Добавить численные показатели.',
      },
    ];

    const res = engine.evaluatePatch({
      baseSnapshot: base,
      currentSnapshot: base,
      profile,
      operations: ops,
    });
    expect(res.status).toBe('ready');
    if (res.status !== 'ready') return;

    const blocks = res.applied.snapshot.content.content ?? [];
    expect(blocks[1]?.attrs?.id).toBe('p-intro-1');
    expect(blocks[2]?.type).toBe('paragraph');
    expect(typeof blocks[2]?.attrs?.id).toBe('string');
    expect(blocks.some((b) => b.attrs?.id === 'eq-1')).toBe(false);
    expect(blocks.some((b) => b.attrs?.id === 'sec-ch1-1' || b.attrs?.id === 'p-sub-1')).toBe(false);
    expect(
      blocks.some(
        (b) => b.type === 'heading' && b.content?.[0]?.text === 'Практическая часть',
      ),
    ).toBe(true);
    expect(res.applied.snapshot.titlePage.department).toBe('Высшая школа программной инженерии');
    expect(res.applied.snapshot.abstract.summary).toBe('Расширенная аннотация работы.');
    expect(res.applied.snapshot.sources.some((s) => s.id === 'src-new')).toBe(true);
    expect(res.applied.comments).toEqual([
      {
        targetNodeId: 'p-concl-1',
        severity: 'suggestion',
        message: 'Добавить численные показатели.',
      },
    ]);
  });

  it('rejects delete_block on headings that own children and rejects unsupported node types', () => {
    const base = makeMultiSectionSnapshot();
    const engine = createDocumentPatchEngine();
    const profile = getDefaultProfile();

    try {
      engine.evaluatePatch({
        baseSnapshot: base,
        currentSnapshot: base,
        profile,
        operations: [{ op: 'delete_block', targetNodeId: 'sec-ch1' }],
      });
      expect.unreachable('Expected PatchApplyError');
    } catch (err) {
      expect(err).toBeInstanceOf(PatchApplyError);
      if (err instanceof PatchApplyError) {
        expect(err.code).toBe('HEADING_HAS_CHILDREN');
      }
    }

    expect(() =>
      engine.evaluatePatch({
        baseSnapshot: base,
        currentSnapshot: base,
        profile,
        operations: [
          {
            op: 'insert_after_block',
            afterNodeId: 'p-intro-1',
            newNodes: [{ type: 'rawHtml' as DocNode['type'], text: '<script>' }],
          },
        ],
      }),
    ).toThrowError(PatchApplyError);
  });

  it('supports partial selectedIndices acceptance and rejects invalid indices', () => {
    const base = makeMultiSectionSnapshot();
    const engine = createDocumentPatchEngine();
    const profile = getDefaultProfile();
    const ops: PatchOperation[] = [
      {
        op: 'replace_block',
        targetNodeId: 'p-intro-1',
        newNode: { type: 'paragraph', content: [{ type: 'text', text: 'Правка 0' }] },
      },
      {
        op: 'replace_block',
        targetNodeId: 'p-concl-1',
        newNode: { type: 'paragraph', content: [{ type: 'text', text: 'Правка 1' }] },
      },
    ];

    const partial = engine.evaluatePatch({
      baseSnapshot: base,
      currentSnapshot: base,
      profile,
      operations: ops,
      selectedIndices: [1],
    });
    expect(partial.status).toBe('ready');
    if (partial.status !== 'ready') return;

    const blocks = partial.applied.snapshot.content.content ?? [];
    expect(blocks.find((b) => b.attrs?.id === 'p-intro-1')?.content?.[0]?.text).not.toBe('Правка 0');
    expect(blocks.find((b) => b.attrs?.id === 'p-concl-1')?.content?.[0]?.text).toBe('Правка 1');

    expect(() =>
      engine.evaluatePatch({
        baseSnapshot: base,
        currentSnapshot: base,
        profile,
        operations: ops,
        selectedIndices: [5],
      }),
    ).toThrowError(PatchApplyError);
  });

  it('safe-rebases disjoint edits, marks overlapping edits (including delete_section) stale, and enforces diffRatio limit', () => {
    const rev1 = makeMultiSectionSnapshot();
    const engine = createDocumentPatchEngine();
    const profile = getDefaultProfile();

    const rev2Eval = engine.evaluatePatch({
      baseSnapshot: rev1,
      currentSnapshot: rev1,
      profile,
      operations: [
        {
          op: 'replace_block',
          targetNodeId: 'p-intro-1',
          newNode: {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Студент изменил введение.' }],
          },
        },
      ],
    });
    expect(rev2Eval.status).toBe('ready');
    if (rev2Eval.status !== 'ready') return;
    const rev2 = rev2Eval.applied.snapshot;
    rev2.revision = 2;

    const cleanRebase = engine.evaluatePatch({
      baseSnapshot: rev1,
      currentSnapshot: rev2,
      profile,
      operations: [
        {
          op: 'replace_block',
          targetNodeId: 'p-concl-1',
          newNode: {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Агент обновил заключение.' }],
          },
        },
      ],
    });
    expect(cleanRebase.status).toBe('ready');
    if (cleanRebase.status === 'ready') {
      expect(cleanRebase.rebasedRevision).toBe(2);
      const blocks = cleanRebase.applied.snapshot.content.content ?? [];
      expect(blocks.find((b) => b.attrs?.id === 'p-intro-1')?.content?.[0]?.text).toBe(
        'Студент изменил введение.',
      );
      expect(blocks.find((b) => b.attrs?.id === 'p-concl-1')?.content?.[0]?.text).toBe(
        'Агент обновил заключение.',
      );
    }

    const rev2SubEval = engine.evaluatePatch({
      baseSnapshot: rev1,
      currentSnapshot: rev1,
      profile,
      operations: [
        {
          op: 'replace_block',
          targetNodeId: 'p-sub-1',
          newNode: {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Студент правил подраздел.' }],
          },
        },
      ],
    });
    expect(rev2SubEval.status).toBe('ready');
    if (rev2SubEval.status !== 'ready') return;
    const rev2SubEdit = rev2SubEval.applied.snapshot;
    rev2SubEdit.revision = 2;

    const staleRebase = engine.evaluatePatch({
      baseSnapshot: rev1,
      currentSnapshot: rev2SubEdit,
      profile,
      operations: [{ op: 'delete_section', headingNodeId: 'sec-ch1' }],
    });
    expect(staleRebase.status).toBe('stale');
    if (staleRebase.status === 'stale') {
      expect(staleRebase.conflictNodes).toContain('node:p-sub-1');
    }

    const manyBlocks = makeMultiSectionSnapshot();
    const extraParagraphs: DocNode[] = Array.from({ length: 10 }, (_, idx) => ({
      type: 'paragraph',
      attrs: { id: `p-extra-${idx}` },
      content: [{ type: 'text', text: `Абзац ${idx}` }],
    }));
    manyBlocks.content.content = [...(manyBlocks.content.content ?? []), ...extraParagraphs];

    const hugeOps: PatchOperation[] = extraParagraphs.slice(0, 8).map((p) => ({
      op: 'delete_block',
      targetNodeId: String(p.attrs?.id),
    }));
    const limited = engine.evaluatePatch({
      baseSnapshot: manyBlocks,
      currentSnapshot: manyBlocks,
      profile,
      operations: hugeOps,
      maxDiffRatio: 0.35,
      minBlockFloor: 5,
    });
    expect(limited.status).toBe('rejected_diff_limit');
  });

  it('extracts compact section views with math, section-local diagnostics, and neighbor IDs', () => {
    const snap = makeMultiSectionSnapshot();
    const engine = createDocumentPatchEngine();
    const profile = getDefaultProfile();

    const extracted = engine.extractSection(snap, profile, 'sec-ch1', { includeNeighbors: true });
    expect(extracted).not.toBeNull();
    if (!extracted) return;

    expect(extracted.section.heading.displayNumber).toBe('1');
    expect(
      extracted.section.blocks.some((b) => b.id === 'eq-1' && b.latex === '\\frac{a}{b} = c'),
    ).toBe(true);
    expect(extracted.section.neighbors).toEqual({
      prevSectionId: 'sec-intro',
      nextSectionId: 'sec-ch1-1',
    });
  });

  it('flags unverified literature citations and clears them when verificationId or user_note is provided', () => {
    const base = makeMultiSectionSnapshot();
    const engine = createDocumentPatchEngine();
    const profile = getDefaultProfile();

    const unverified = engine.evaluatePatch({
      baseSnapshot: base,
      currentSnapshot: base,
      profile,
      operations: [
        {
          op: 'replace_block',
          targetNodeId: 'p-intro-1',
          newNode: {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Цитата ' },
              { type: 'citation', attrs: { id: 'cit-1', sourceIds: ['src-gost'] } },
            ],
          },
        },
      ],
      evidence: [],
    });
    expect(unverified.status).toBe('ready');
    if (unverified.status === 'ready') {
      expect(unverified.validationPreview.some((d) => d.ruleId === 'evidence.provenance')).toBe(
        true,
      );
    }

    const verified = engine.evaluatePatch({
      baseSnapshot: base,
      currentSnapshot: base,
      profile,
      operations: [
        {
          op: 'replace_block',
          targetNodeId: 'p-intro-1',
          newNode: {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Цитата ' },
              { type: 'citation', attrs: { id: 'cit-1', sourceIds: ['src-gost'] } },
            ],
          },
        },
      ],
      evidence: [
        {
          targetNodeId: 'p-intro-1',
          sourceId: 'src-gost',
          verificationId: 'ver-123',
          verificationStatus: 'verified_exact',
        },
      ],
      validVerificationIds: new Set(['ver-123']),
    });
    expect(verified.status).toBe('ready');
    if (verified.status === 'ready') {
      expect(verified.validationPreview.some((d) => d.ruleId === 'evidence.provenance')).toBe(false);
    }

    const userNoteVerified = engine.evaluatePatch({
      baseSnapshot: base,
      currentSnapshot: base,
      profile,
      operations: [
        {
          op: 'replace_block',
          targetNodeId: 'p-intro-1',
          newNode: {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Заметка ' },
              { type: 'citation', attrs: { id: 'cit-1', sourceIds: ['src-gost'] } },
            ],
          },
        },
      ],
      userNoteSourceIds: new Set(['src-gost']),
    });
    expect(userNoteVerified.status).toBe('ready');
    if (userNoteVerified.status === 'ready') {
      expect(userNoteVerified.validationPreview.some((d) => d.ruleId === 'evidence.provenance')).toBe(
        false,
      );
    }
  });

  it('keeps mixed inline blocks (inlineMath + citation) intact during typograf check and autofix', () => {
    const base = makeMultiSectionSnapshot();
    const engine = createDocumentPatchEngine();
    const mixedDoc: DocumentSnapshot = {
      ...base,
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { id: 'p-mixed' },
            content: [
              { type: 'text', text: 'Метод "альфа" с формулой ' },
              { type: 'inlineMath', attrs: { id: 'm-1', latex: 'x^2 + 1' } },
              { type: 'text', text: ' - описан в работе ' },
              { type: 'citation', attrs: { id: 'cit-1', sourceIds: ['src-gost'] } },
            ],
          },
        ],
      },
    };

    const linted = engine.lint(mixedDoc, {
      katex: false,
      spell: false,
      typograf: true,
      autofixTypography: true,
    });
    const typoIssue = linted.issues.find((i) => i.tool === 'typograf' && i.nodeId === 'p-mixed');
    expect(typoIssue).toBeDefined();
    // Mixed blocks omit destructive whole-block autoFixText so inline atoms aren't dropped
    expect(typoIssue?.autoFixText).toBeUndefined();

    const fixedChildren = linted.autofixedSnapshot?.content.content?.[0]?.content ?? [];
    expect(fixedChildren[0]?.text).toBe('Метод «альфа» с\u00A0формулой ');
    expect(fixedChildren[1]?.type).toBe('inlineMath');
    expect(fixedChildren[2]?.text).toBe(' —\u00A0описан в\u00A0работе ');
    expect(fixedChildren[3]?.type).toBe('citation');
  });

  it('supports injectable SpellCheckerAdapter and runs real Russian lint in < 25ms warm', () => {
    const fakeSpell: SpellCheckerAdapter = {
      correct: (w) => w.toLowerCase() !== 'ошыбка',
      suggest: (w) => (w.toLowerCase() === 'ошыбка' ? ['ошибка'] : []),
    };
    const injectedLinter = createRussianDocumentLinter({
      typograf: { execute: (t) => t },
      spellChecker: fakeSpell,
    });

    const base = makeMultiSectionSnapshot();
    const fakeDoc: DocumentSnapshot = {
      ...base,
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { id: 'p-fake' },
            content: [{ type: 'text', text: 'Слово ошыбка в тексте.' }],
          },
        ],
      },
    };
    const fakeIssues = injectedLinter.lintSnapshot(fakeDoc);
    expect(fakeIssues).toHaveLength(1);
    expect(fakeIssues[0]?.suggestions).toEqual(['ошибка']);

    const realEngine = createDocumentPatchEngine();
    const docWithIssues: DocumentSnapshot = {
      ...base,
      content: {
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { id: 'sec-1', level: 1, numbered: true },
            content: [{ type: 'text', text: 'Глава 1' }],
          },
          {
            type: 'paragraph',
            attrs: { id: 'p-plain' },
            content: [{ type: 'text', text: 'Текст - "пример" 10 МБ.' }],
          },
          {
            type: 'paragraph',
            attrs: { id: 'p-lint' },
            content: [
              { type: 'text', text: 'Текст с ошыбкой и ГОСТ и кванттермин.' },
              { type: 'inlineMath', attrs: { id: 'm-bad', latex: '\\frac{1}{2' } },
            ],
          },
        ],
      },
    };

    // Warm up once, then verify single-section lint latency is < 25ms
    realEngine.lint(docWithIssues);

    const t0 = performance.now();
    const { issues: issuesWithoutGlossary } = realEngine.lint(docWithIssues);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(25);
    expect(issuesWithoutGlossary.some((i) => i.tool === 'katex' && i.nodeId === 'm-bad')).toBe(true);
    expect(
      issuesWithoutGlossary.some(
        (i) => i.tool === 'typograf' && i.nodeId === 'p-plain' && Boolean(i.autoFixText?.includes('«пример»')),
      ),
    ).toBe(true);
    expect(
      issuesWithoutGlossary.some((i) => i.tool === 'nspell' && i.message.includes('ошыбкой')),
    ).toBe(true);
    expect(
      issuesWithoutGlossary.some((i) => i.tool === 'nspell' && i.message.includes('кванттермин')),
    ).toBe(true);
    expect(
      issuesWithoutGlossary.some((i) => i.tool === 'nspell' && i.message.includes('ГОСТ')),
    ).toBe(false);

    const { issues: issuesWithGlossary } = realEngine.lint(docWithIssues, {
      glossary: ['кванттермин'],
    });
    expect(
      issuesWithGlossary.some((i) => i.tool === 'nspell' && i.message.includes('кванттермин')),
    ).toBe(false);
    expect(
      issuesWithGlossary.some((i) => i.tool === 'nspell' && i.message.includes('ошыбкой')),
    ).toBe(true);
  });
});
