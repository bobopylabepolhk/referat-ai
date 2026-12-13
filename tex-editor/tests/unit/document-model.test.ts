import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PROFILES,
  attachmentAssetFilename,
  collectCitedSourceIds,
  compareSemver,
  computeAttachmentId,
  computeDocumentNumbers,
  countCitationsForSource,
  diffProfiles,
  extractOutline,
  extractPlainText,
  findLatestProfileVersion,
  hasBlockingErrors,
  migrateSnapshot,
  moveSectionInDoc,
  moveSectionRelative,
  resolveProfile,
  sha256Hex,
  validateMathExpression,
  validateSnapshot,
  type DocNode,
  type DocumentSnapshot,
  type FormattingProfile,
} from '@referat-ai/document-model';

function getProfile(id: string, version: string): FormattingProfile {
  const found = BUILTIN_PROFILES.find((p) => p.id === id && p.version === version);
  if (!found) {
    throw new Error(`Expected built-in profile ${id}@${version} to exist`);
  }
  return found;
}

function createBaseSnapshot(): DocumentSnapshot {
  return migrateSnapshot({
    schemaVersion: 1,
    documentId: 'test-doc-1',
    revision: 3,
    language: 'ru',
    paperType: 'referat',
    profileId: 'spbstu-gost-report',
    profileVersion: '1.0.0',
    titlePage: {
      university: 'СПбПУ',
      title: 'Исследование алгоритмов',
      authorName: 'И.И. Иванов',
      city: 'Санкт-Петербург',
      year: '2026',
      department: '',
    },
    content: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { id: 'h-intro', level: 1, numbered: false },
          content: [{ type: 'text', text: 'Введение' }],
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Текст введения.' }],
        },
        {
          type: 'heading',
          attrs: { id: 'h-ch1', level: 1, numbered: true },
          content: [{ type: 'text', text: 'Глава первая' }],
        },
        {
          type: 'heading',
          attrs: { id: 'h-ch1-sub1', level: 2, numbered: true },
          content: [{ type: 'text', text: 'Подраздел 1.1' }],
        },
        {
          type: 'figure',
          attrs: {
            id: 'fig-1',
            attachmentId: 'sha256-abc',
            caption: 'Первый рисунок',
            altText: 'Описание 1',
          },
        },
        {
          type: 'heading',
          attrs: { id: 'h-ch2', level: 1, numbered: true },
          content: [{ type: 'text', text: 'Глава вторая' }],
        },
        {
          type: 'figure',
          attrs: {
            id: 'fig-2',
            attachmentId: 'sha256-def',
            caption: 'Второй рисунок',
            altText: 'Описание 2',
          },
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'См. ' },
            { type: 'crossRef', attrs: { id: 'ref-1', targetId: 'fig-1', targetKind: 'figure' } },
          ],
        },
      ],
    },
    sources: [
      { id: 's1', type: 'book', authors: 'Иванов И.И.', title: 'Книга', year: '2022' },
    ],
    attachments: [
      { id: 'sha256-abc', mimeType: 'image/png', byteLength: 10, originalFilename: 'a.png' },
      { id: 'sha256-def', mimeType: 'image/png', byteLength: 12, originalFilename: 'b.png' },
    ],
  });
}

describe('document-model: migrations & stable IDs', () => {
  it('migrates schemaVersion 1 snapshots to v2 and applies safe defaults', () => {
    const snap = createBaseSnapshot();
    expect(snap.schemaVersion).toBe(2);
    expect(snap.abstract.enabled).toBe(false);
    expect(snap.abstract.keywords).toEqual([]);
    expect(snap.acknowledgedWarnings).toEqual([]);
    expect(snap.updatedAt).toBeTruthy();

    const minimal = migrateSnapshot({
      documentId: '   ',
      revision: -5,
      language: 'fr',
      paperType: 'unknown',
      profileId: '',
      profileVersion: '',
      abstract: { enabled: true, keywords: [123, 'ai'] },
      acknowledgedWarnings: [42],
      content: {
        type: 'doc',
        content: [{ type: 'heading', content: [{ type: 'text', text: 'Заголовок' }] }],
      },
    });
    expect(minimal.schemaVersion).toBe(2);
    expect(minimal.documentId.startsWith('doc-')).toBe(true);
    expect(minimal.revision).toBe(1);
    expect(minimal.language).toBe('ru');
    expect(minimal.paperType).toBe('referat');
    expect(minimal.profileId).toBe('spbstu-gost-report');
    expect(minimal.profileVersion).toBe('1.0.0');
    expect(minimal.abstract.keywords).toEqual(['123', 'ai']);
    expect(minimal.acknowledgedWarnings).toEqual(['42']);
    expect(minimal.sources).toEqual([]);
    expect(minimal.attachments).toEqual([]);

    const heading = minimal.content.content?.[0];
    expect(heading?.attrs?.level).toBe(1);
    expect(heading?.attrs?.numbered).toBe(true);
    expect(typeof heading?.attrs?.id).toBe('string');
  });

  it('preserves supported language and paperType variants and rejects invalid or future versions', () => {
    const enThesis = migrateSnapshot({
      schemaVersion: 2,
      language: 'en',
      paperType: 'thesis',
    });
    expect(enThesis.language).toBe('en');
    expect(enThesis.paperType).toBe('thesis');
    expect(enThesis.content.type).toBe('doc');

    for (const pt of ['coursework', 'report', 'article'] as const) {
      expect(migrateSnapshot({ paperType: pt }).paperType).toBe(pt);
    }

    expect(() => migrateSnapshot(null)).toThrow('Invalid snapshot payload');
    expect(() => migrateSnapshot('not-an-object')).toThrow('Invalid snapshot payload');
    expect(() => migrateSnapshot({ schemaVersion: 99 })).toThrow('Unsupported snapshot schemaVersion 99');
  });

  it('assigns unique stable IDs to top-level paragraph and list blocks while keeping nested blocks ID-free', () => {
    const snap = migrateSnapshot({
      schemaVersion: 2,
      documentId: 'doc-block-ids',
      revision: 1,
      language: 'ru',
      paperType: 'referat',
      profileId: 'spbstu-gost-report',
      profileVersion: '1.0.0',
      titlePage: { title: 'Тест' },
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { id: 'p-existing' },
            content: [{ type: 'text', text: 'Первый абзац' }],
          },
          {
            type: 'paragraph',
            attrs: { id: 'p-existing' },
            content: [{ type: 'text', text: 'Второй абзац' }],
          },
          {
            type: 'bulletList',
            content: [
              {
                type: 'listItem',
                content: [
                  {
                    type: 'paragraph',
                    attrs: { id: 'nested-drop-1', customKeep: 'yes' },
                    content: [{ type: 'text', text: 'Пункт списка' }],
                  },
                ],
              },
            ],
          },
          {
            type: 'orderedList',
            content: [
              {
                type: 'listItem',
                content: [
                  {
                    type: 'paragraph',
                    attrs: { id: 'nested-drop-2' },
                    content: [{ type: 'text', text: 'Нумерованный пункт' }],
                  },
                ],
              },
            ],
          },
          {
            type: 'table',
            attrs: { id: 'tbl-1', caption: 'Таблица' },
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [
                      {
                        type: 'paragraph',
                        content: [{ type: 'text', text: 'Ячейка' }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      sources: [],
      attachments: [],
    });

    const blocks = snap.content.content ?? [];
    expect(blocks[0].attrs?.id).toBe('p-existing');
    expect(typeof blocks[1].attrs?.id).toBe('string');
    expect(blocks[1].attrs?.id).not.toBe('p-existing');
    expect(typeof blocks[2].attrs?.id).toBe('string');
    expect(typeof blocks[3].attrs?.id).toBe('string');

    const nestedBulletPara = blocks[2].content?.[0]?.content?.[0];
    const nestedOrderedPara = blocks[3].content?.[0]?.content?.[0];
    const nestedTablePara = blocks[4].content?.[0]?.content?.[0]?.content?.[0];
    expect(nestedBulletPara?.attrs?.id).toBeUndefined();
    expect(nestedBulletPara?.attrs?.customKeep).toBe('yes');
    expect(nestedOrderedPara?.attrs).toBeUndefined();
    expect(nestedTablePara?.attrs?.id).toBeUndefined();
  });
});

describe('document-model: content-addressed hashing & SHA-256 vectors', () => {
  it('matches NIST SHA-256 vectors across single-block, 56-byte boundary, and multi-block inputs', () => {
    const enc = new TextEncoder();
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Hex(enc.encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    // Empty and 55-byte boundary (single block vs 2-block boundary at 56)
    expect(sha256Hex(enc.encode('a'.repeat(55)))).toBe(
      '9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318',
    );
    // 56 bytes forces 2-block padding boundary in SHA-256
    expect(
      sha256Hex(enc.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')),
    ).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
    // 112 bytes (>1 block) verifies multi-iteration compression state propagation
    expect(
      sha256Hex(
        enc.encode(
          'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
        ),
      ),
    ).toBe('cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1');
  });

  it('computes identical content-addressed attachment IDs regardless of filename and formats safe filenames', () => {
    const bytesA = new Uint8Array([1, 2, 3, 4, 5]);
    const bytesB = new Uint8Array([1, 2, 3, 4, 5]);
    const bytesC = new Uint8Array([9, 8, 7]);
    expect(computeAttachmentId(bytesA)).toBe(computeAttachmentId(bytesB));
    expect(computeAttachmentId(bytesA)).not.toBe(computeAttachmentId(bytesC));
    expect(computeAttachmentId(bytesA)).toMatch(/^sha256-[0-9a-f]{32}$/);

    expect(attachmentAssetFilename('sha256-abc', 'image/png')).toBe('sha256-abc.png');
    expect(attachmentAssetFilename('sha256-abc/../../x', 'image/jpeg')).toBe(
      'sha256-abc_______x.jpg',
    );
  });
});

describe('document-model: outline, section moves & dynamic numbering', () => {
  it('computes hierarchical numbering for numbered/unnumbered H1, H2, H3 and clamps levels', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { id: 'h-zero', level: 0, numbered: false }, content: [{ type: 'text', text: '' }] },
        { type: 'heading', attrs: { id: 'h-pre2', level: 2, numbered: true }, content: [{ type: 'text', text: 'До глав' }] },
        { type: 'heading', attrs: { id: 'h-pre3', level: 5, numbered: true }, content: [{ type: 'text', text: 'Глубокий' }] },
        { type: 'heading', attrs: { id: 'h-1', level: 1, numbered: true }, content: [{ type: 'text', text: 'Первая' }] },
        { type: 'heading', attrs: { id: 'h-1-1', level: 2, numbered: true }, content: [{ type: 'text', text: 'П 1.1' }] },
        { type: 'heading', attrs: { id: 'h-1-1-1', level: 3, numbered: true }, content: [{ type: 'text', text: 'П 1.1.1' }] },
        { type: 'heading', attrs: { id: 'h-unnum', level: 1, numbered: false }, content: [{ type: 'text', text: 'Без номера' }] },
      ],
    };
    const outline = extractOutline(doc);
    expect(outline.map((o) => ({ id: o.id, level: o.level, num: o.displayNumber, title: o.title }))).toEqual([
      { id: 'h-zero', level: 1, num: '', title: '(Без названия)' },
      { id: 'h-pre2', level: 2, num: '1', title: 'До глав' },
      { id: 'h-pre3', level: 3, num: '1.1', title: 'Глубокий' },
      { id: 'h-1', level: 1, num: '1', title: 'Первая' },
      { id: 'h-1-1', level: 2, num: '1.1', title: 'П 1.1' },
      { id: 'h-1-1-1', level: 3, num: '1.1.1', title: 'П 1.1.1' },
      { id: 'h-unnum', level: 1, num: '', title: 'Без номера' },
    ]);
    expect(extractPlainText(undefined)).toBe('');
  });

  it('moves sections up/down and before/after together with subsections while enforcing scope boundaries', () => {
    const snap = createBaseSnapshot();
    const beforeNums = computeDocumentNumbers(snap.content, snap.sources);
    expect(beforeNums.figures.get('fig-1')).toBe(1);
    expect(beforeNums.figures.get('fig-2')).toBe(2);

    // Move Chapter 1 down past Chapter 2
    const moved = moveSectionInDoc(snap.content, 'h-ch1', 'down');
    expect(moved.moved).toBe(true);
    expect(extractOutline(moved.doc).map((o) => o.id)).toEqual([
      'h-intro',
      'h-ch2',
      'h-ch1',
      'h-ch1-sub1',
    ]);

    const afterNums = computeDocumentNumbers(moved.doc, snap.sources);
    expect(afterNums.figures.get('fig-2')).toBe(1);
    expect(afterNums.figures.get('fig-1')).toBe(2);

    // Boundary rejections for moveSectionInDoc
    expect(moveSectionInDoc(moved.doc, 'missing-id', 'up').moved).toBe(false);
    expect(moveSectionInDoc(moved.doc, 'h-intro', 'up').moved).toBe(false);
    expect(moveSectionInDoc(moved.doc, 'h-ch1', 'down').moved).toBe(false);

    // Move Chapter 1 back up via 'up'
    const movedUp = moveSectionInDoc(moved.doc, 'h-ch1', 'up');
    expect(movedUp.moved).toBe(true);
    expect(extractOutline(movedUp.doc).map((o) => o.id)).toEqual([
      'h-intro',
      'h-ch1',
      'h-ch1-sub1',
      'h-ch2',
    ]);

    // Drag-and-drop relative move forward (after) and backward (before)
    const movedAfter = moveSectionRelative(movedUp.doc, 'h-ch1', 'h-ch2', 'after');
    expect(movedAfter.moved).toBe(true);
    expect(extractOutline(movedAfter.doc).map((o) => o.id)).toEqual([
      'h-intro',
      'h-ch2',
      'h-ch1',
      'h-ch1-sub1',
    ]);

    const movedBack = moveSectionRelative(movedAfter.doc, 'h-ch1', 'h-ch2', 'before');
    expect(movedBack.moved).toBe(true);
    expect(extractOutline(movedBack.doc).map((o) => o.id)).toEqual([
      'h-intro',
      'h-ch1',
      'h-ch1-sub1',
      'h-ch2',
    ]);

    // Invalid relative moves: same ID, missing ID, mismatched level
    expect(moveSectionRelative(movedBack.doc, 'h-ch1', 'h-ch1', 'after').moved).toBe(false);
    expect(moveSectionRelative(movedBack.doc, 'missing', 'h-ch2', 'after').moved).toBe(false);
    expect(moveSectionRelative(movedBack.doc, 'h-ch1-sub1', 'h-ch2', 'after').moved).toBe(false);
  });

  it('restricts level-2 moves to siblings within the same parent section', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { id: 'c1', level: 1, numbered: true }, content: [{ type: 'text', text: 'Г1' }] },
        { type: 'heading', attrs: { id: 'c1-s1', level: 2, numbered: true }, content: [{ type: 'text', text: '1.1' }] },
        { type: 'heading', attrs: { id: 'c1-s2', level: 2, numbered: true }, content: [{ type: 'text', text: '1.2' }] },
        { type: 'heading', attrs: { id: 'c2', level: 1, numbered: true }, content: [{ type: 'text', text: 'Г2' }] },
        { type: 'heading', attrs: { id: 'c2-s1', level: 2, numbered: true }, content: [{ type: 'text', text: '2.1' }] },
      ],
    };

    // Moving c1-s1 down within c1 succeeds
    const sameParentMove = moveSectionInDoc(doc, 'c1-s1', 'down');
    expect(sameParentMove.moved).toBe(true);
    expect(extractOutline(sameParentMove.doc).map((o) => o.id)).toEqual([
      'c1',
      'c1-s2',
      'c1-s1',
      'c2',
      'c2-s1',
    ]);

    // Moving c1-s1 across parent boundary into c2 fails
    expect(moveSectionInDoc(sameParentMove.doc, 'c1-s1', 'down').moved).toBe(false);
    expect(moveSectionRelative(doc, 'c1-s1', 'c2-s1', 'before').moved).toBe(false);
  });

  it('computes counts, word counts, page estimates, and citation usage stats', () => {
    const doc: DocNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { id: 'h1', level: 1, numbered: true }, content: [{ type: 'text', text: 'Один два' }] },
        { type: 'displayMath', attrs: { id: 'eq1', latex: 'x=1' } },
        { type: 'table', attrs: { id: 'tbl1', caption: 'T' }, content: [] },
        { type: 'figure', attrs: { id: 'fig1', attachmentId: 'a1', caption: 'F' } },
        {
          type: 'paragraph',
          attrs: { id: 'p-ignored', sourceIds: ['not-a-citation'] },
          content: [
            { type: 'text', text: ' три   четыре ' },
            { type: 'citation', attrs: { id: 'c1', sourceIds: ['s1', '', 's2'] } },
            { type: 'citation', attrs: { id: 'c2', sourceIds: ['s1'] } },
            { type: 'citation', attrs: { id: 'c3' } },
          ],
        },
      ],
    };
    const sources = [
      { id: 's1', type: 'book' as const, authors: 'А', title: 'Т1', year: '2024' },
      { id: 's2', type: 'book' as const, authors: 'Б', title: 'Т2', year: '2025' },
    ];
    const nums = computeDocumentNumbers(doc, sources);
    expect(nums.equations.get('eq1')).toBe(1);
    expect(nums.tables.get('tbl1')).toBe(1);
    expect(nums.figures.get('fig1')).toBe(1);
    expect(nums.sources.get('s1')).toBe(1);
    expect(nums.sources.get('s2')).toBe(2);
    expect(nums.stats).toEqual({
      figureCount: 1,
      tableCount: 1,
      equationCount: 1,
      sourceCount: 2,
      wordCount: 4,
      estimatedPages: 2,
    });

    const emptyNums = computeDocumentNumbers({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '   ' }] }] }, []);
    expect(emptyNums.stats.wordCount).toBe(0);
    expect(emptyNums.stats.estimatedPages).toBe(1);

    expect(Array.from(collectCitedSourceIds(doc))).toEqual(['s1', 's2']);
    expect(countCitationsForSource(doc, 's1')).toBe(2);
    expect(countCitationsForSource(doc, 's2')).toBe(1);
    expect(countCitationsForSource(doc, 's-none')).toBe(0);
    expect(countCitationsForSource(doc, 'not-a-citation')).toBe(0);
  });
});

describe('document-model: math grammar validator', () => {
  it('accepts valid formulas with escaped symbols, \\left/\\right, and supported environments', () => {
    expect(validateMathExpression('\\frac{1}{n} \\sum_{i=1}^{n} x_i')).toEqual({ valid: true });
    expect(validateMathExpression('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}')).toEqual({
      valid: true,
    });
    expect(validateMathExpression('\\left( \\frac{a \\% b}{\\{c\\}} \\right)')).toEqual({ valid: true });
    expect(validateMathExpression('\\begin{aligned} x &= 1 \\\\ y &= 2 \\end{aligned}')).toEqual({
      valid: true,
    });
  });

  it('rejects every forbidden or malformed construct with valid: false, position, and diagnostic message', () => {
    const cases: Array<[string, string, number]> = [
      ['   ', 'empty', 0],
      ['x}', 'closing brace', 1],
      ['a + $b$', 'Unescaped "$"', 4],
      ['x + \\', 'Trailing backslash', 4],
      ['\\1', 'Unsupported escape', 0],
      ['\\write18{rm -rf /}', 'forbidden', 0],
      ['\\unknownmacro{x}', 'Unsupported LaTeX command', 0],
      ['\\right)', 'without matching "\\left"', 0],
      ['\\frac{a}{b', 'Unclosed opening brace', 9],
      ['\\left( a + b', 'Unclosed "\\left"', 11],
      ['\\begin noBraces', 'Expected environment name', 0],
      ['\\begin{document}x\\end{document}', 'is not supported', 0],
      ['\\begin{pmatrix} a \\end{bmatrix}', 'Mismatched "\\end{bmatrix}"', 18],
      ['\\end{pmatrix}', 'expected "none"', 0],
      ['\\begin{cases} x=1', 'Unclosed math environment "cases"', 16],
    ];
    for (const [expr, msgPart, pos] of cases) {
      const res = validateMathExpression(expr);
      expect(res.valid, `Expected invalid for: ${expr}`).toBe(false);
      expect(res.error, `Expected error text for: ${expr}`).toContain(msgPart);
      expect(res.position, `Expected position for: ${expr}`).toBe(pos);
    }
  });
});

describe('document-model: formatting profiles, diffs & snapshot validation', () => {
  it('resolves versions, compares semver, and finds latest profile versions', () => {
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('1.1.0', '1.0.9')).toBeGreaterThan(0);
    expect(compareSemver('1.2.3', '1.2.10')).toBeLessThan(0);
    expect(compareSemver('2.0', '1.9.9')).toBeGreaterThan(0);

    const p10 = resolveProfile(BUILTIN_PROFILES, 'spbstu-gost-report', '1.0.0');
    expect(p10?.version).toBe('1.0.0');
    expect(resolveProfile(BUILTIN_PROFILES, 'spbstu-gost-report', '9.9.9')).toBeUndefined();

    const latest = findLatestProfileVersion(BUILTIN_PROFILES, 'spbstu-gost-report');
    expect(latest?.version).toBe('1.1.0');
    expect(findLatestProfileVersion(BUILTIN_PROFILES, 'nonexistent')).toBeUndefined();
  });

  it('computes detailed profile diffs across formatting, margins, title fields, and structural rules', () => {
    const v1 = getProfile('spbstu-gost-report', '1.0.0');
    const v11 = getProfile('spbstu-gost-report', '1.1.0');
    const strict = getProfile('gost-7-32-strict', '1.0.0');

    expect(diffProfiles(v1, v1)).toEqual([]);

    const diffsV1ToV11 = diffProfiles(v1, v11);
    expect(diffsV1ToV11.some((d) => d.key === 'fontSizePt' && d.before === '12 pt' && d.after === '14 pt')).toBe(true);
    expect(diffsV1ToV11.some((d) => d.key === 'marginsMm' && d.after.includes('Л:30'))).toBe(true);
    expect(diffsV1ToV11.some((d) => d.key === 'department' && d.after.includes('Обязательное'))).toBe(true);
    expect(diffsV1ToV11.some((d) => d.key === 'supervisorName')).toBe(true);
    expect(diffsV1ToV11.some((d) => d.key === 'requireAbstract' && d.before === 'false' && d.after === 'true')).toBe(true);
    expect(diffsV1ToV11.some((d) => d.key === 'minSources' && d.after === '2')).toBe(true);

    const customFrom: FormattingProfile = {
      ...v11,
      formatting: { ...v11.formatting, figureLabelFormat: 'Рис.' },
      titlePageSchema: v11.titlePageSchema.filter((f) => f.key !== 'udk'),
    };
    const diffsCustom = diffProfiles(customFrom, strict);
    expect(diffsCustom.some((d) => d.key === 'figureLabelFormat' && d.after === 'Рисунок')).toBe(true);
    expect(diffsCustom.some((d) => d.key === 'udk' && d.before === 'Отсутствует' && d.after === 'Обязательное')).toBe(true);
  });

  it('validates title-page patterns, abstracts, structural rules, non-rectangular tables, and warning acknowledgements', () => {
    const v1 = getProfile('spbstu-gost-report', '1.0.0');
    const v11 = getProfile('spbstu-gost-report', '1.1.0');
    const strict = getProfile('gost-7-32-strict', '1.0.0');

    const snap = createBaseSnapshot();
    // Missing department in v1.0.0 is a warning with standard/university attribution, not an error
    const diagsV1 = validateSnapshot(snap, v1);
    const deptWarn = diagsV1.find((d) => d.id === 'title.recommended.department');
    expect(deptWarn?.severity).toBe('warning');
    expect(deptWarn?.acknowledged).toBe(false);
    expect(hasBlockingErrors(diagsV1)).toBe(false);

    // Warning acknowledgement marks warning acknowledged: true without blocking errors
    snap.acknowledgedWarnings = ['title.recommended.department', 'title.missing.department'];
    const diagsAck = validateSnapshot(snap, v1);
    expect(diagsAck.find((d) => d.id === 'title.recommended.department')?.acknowledged).toBe(true);

    // Bad year pattern triggers title.pattern.year error
    snap.titlePage.year = '26';
    const badYearDiag = validateSnapshot(snap, v1).find((d) => d.id === 'title.pattern.year');
    expect(badYearDiag?.severity).toBe('error');
    expect(badYearDiag?.ruleSource.kind).toBe('standard');
    expect(hasBlockingErrors(validateSnapshot(snap, v1))).toBe(true);
    snap.titlePage.year = '2026';

    // Switching to v1.1.0 enforces department, supervisor, abstract, conclusion, minSources
    const diagsV11 = validateSnapshot(snap, v11);
    const deptErr = diagsV11.find((d) => d.id === 'title.missing.department');
    expect(deptErr?.severity).toBe('error');
    expect(deptErr?.acknowledged).toBe(false); // errors cannot be suppressed via acknowledgedWarnings
    expect(diagsV11.some((d) => d.id === 'abstract.disabled')).toBe(true);
    expect(diagsV11.some((d) => d.id === 'structure.missing_conclusion')).toBe(true);
    expect(diagsV11.some((d) => d.id === 'sources.min_count')).toBe(true);

    // Enabled empty abstract triggers abstract.empty; filling goal resolves it
    snap.abstract.enabled = true;
    expect(validateSnapshot(snap, v11).some((d) => d.id === 'abstract.empty')).toBe(true);
    snap.abstract.goal = 'Цель';
    expect(validateSnapshot(snap, v11).some((d) => d.id === 'abstract.empty')).toBe(false);

    // Strict profile additionally requires UDK
    expect(validateSnapshot(snap, strict).some((d) => d.id === 'title.missing.udk')).toBe(true);
  });

  it('flags heading skips, missing figure attachment/caption, non-rectangular tables, broken refs/citations, and source issues', () => {
    const v1 = getProfile('spbstu-gost-report', '1.0.0');
    const snap = createBaseSnapshot();
    const content = snap.content.content ?? [];
    content.push(
      { type: 'heading', attrs: { id: 'h-skip', level: 3, numbered: true }, content: [{ type: 'text', text: 'Скачок' }] },
      { type: 'displayMath', attrs: { id: 'eq-bad', latex: '\\input{secret}' } },
      { type: 'figure', attrs: { id: 'fig-bad', attachmentId: 'missing-att', caption: '' } },
      {
        type: 'table',
        attrs: { id: 'tbl-bad', caption: '' },
        content: [
          { type: 'tableRow', content: [{ type: 'tableHeader', attrs: { colspan: 2 }, content: [] }] },
          { type: 'tableRow', content: [{ type: 'tableCell', content: [] }, { type: 'tableCell', content: [] }] },
        ],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'citation', attrs: { id: 'cit-empty', sourceIds: [] } },
          { type: 'citation', attrs: { id: 'cit-broken', sourceIds: ['deleted-src'] } },
          { type: 'crossRef', attrs: { id: 'ref-broken-tbl', targetId: 'no-tbl', targetKind: 'table' } },
          { type: 'crossRef', attrs: { id: 'ref-broken-eq', targetId: 'no-eq', targetKind: 'equation' } },
          { type: 'crossRef', attrs: { id: 'ref-broken-h', targetId: 'no-h', targetKind: 'heading' } },
        ],
      },
    );
    snap.sources.push({ id: 's-empty-title', type: 'web', authors: '', title: '   ', year: '2026' });

    const diags = validateSnapshot(snap, v1);
    expect(diags.some((d) => d.id === 'structure.heading_skip.h-skip' && d.severity === 'warning')).toBe(true);
    expect(diags.find((d) => d.target.kind === 'node' && d.target.nodeId === 'eq-bad')?.severity).toBe('error');
    expect(diags.some((d) => d.id === 'figure.missing_attachment.fig-bad' && d.severity === 'error')).toBe(true);
    expect(diags.some((d) => d.id === 'figure.missing_caption.fig-bad' && d.severity === 'warning')).toBe(true);
    expect(diags.some((d) => d.id === 'table.missing_caption.tbl-bad' && d.severity === 'warning')).toBe(true);
    expect(diags.some((d) => d.id === 'table.non_rectangular.tbl-bad' && d.severity === 'error')).toBe(true);
    expect(diags.some((d) => d.id === 'citation.broken.cit-empty')).toBe(true);
    expect(diags.some((d) => d.id === 'citation.broken.cit-broken')).toBe(true);
    expect(diags.some((d) => d.id === 'ref.broken.ref-broken-tbl')).toBe(true);
    expect(diags.some((d) => d.id === 'ref.broken.ref-broken-eq')).toBe(true);
    expect(diags.some((d) => d.id === 'ref.broken.ref-broken-h')).toBe(true);
    expect(diags.some((d) => d.id === 'source.empty_title.s-empty-title' && d.severity === 'error')).toBe(true);
    expect(diags.some((d) => d.id === 'source.uncited.s1' && d.severity === 'warning')).toBe(true);
  });

  it('validates minSections boundaries, inlineMath targets, rowspan/ragged tables, and optional rule toggles', () => {
    const v1 = getProfile('spbstu-gost-report', '1.0.0');
    const edgeProfile: FormattingProfile = {
      ...v1,
      structuralRules: {
        ...v1.structuralRules,
        minSections: 2,
        requireIntroduction: true,
        requireConclusion: true,
        requireTableCaption: false,
      },
    };
    const edgeSnap = migrateSnapshot({
      schemaVersion: 2,
      documentId: 'edge-diag-doc',
      revision: 1,
      language: 'ru',
      paperType: 'referat',
      profileId: edgeProfile.id,
      profileVersion: edgeProfile.version,
      titlePage: { university: 'СПбПУ', title: 'Edge', authorName: 'А', city: 'СПб', year: '2026', department: 'Каф' },
      content: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { id: 'h-edge', level: 3, numbered: true }, content: [{ type: 'text', text: 'Раздел' }] },
          { type: 'paragraph', content: [{ type: 'inlineMath', attrs: { id: 'im-bad', latex: '\\foo' } }] },
          {
            type: 'table',
            attrs: { id: 'tbl-span-row', caption: '' },
            content: [
              { type: 'tableRow', content: [{ type: 'tableCell', attrs: { rowspan: 2 }, content: [] }] },
            ],
          },
          {
            type: 'table',
            attrs: { id: 'tbl-ragged', caption: '' },
            content: [
              { type: 'tableRow', content: [{ type: 'tableCell', content: [] }] },
              { type: 'tableRow', content: [{ type: 'tableCell', content: [] }, { type: 'tableCell', content: [] }] },
            ],
          },
        ],
      },
      sources: [{ id: 's-ok', type: 'book', authors: 'А', title: '', year: '2026' }],
      attachments: [],
    });

    const edgeDiags = validateSnapshot(edgeSnap, edgeProfile);
    expect(edgeDiags.find((d) => d.id === 'structure.min_sections')?.target).toEqual({ kind: 'document' });
    expect(edgeDiags.find((d) => d.id === 'structure.missing_intro')?.ruleSource.kind).toBe('standard');
    expect(edgeDiags.find((d) => d.id === 'structure.missing_conclusion')?.severity).toBe('error');
    expect(edgeDiags.some((d) => d.id.startsWith('structure.heading_skip'))).toBe(false);
    expect(edgeDiags.find((d) => d.id === 'math.invalid.im-bad')?.target).toEqual({
      kind: 'node',
      nodeId: 'im-bad',
      nodeType: 'inlineMath',
    });
    expect(edgeDiags.some((d) => d.id === 'table.missing_caption.tbl-ragged')).toBe(false);
    expect(edgeDiags.some((d) => d.id === 'table.non_rectangular.tbl-span-row')).toBe(true);
    expect(edgeDiags.some((d) => d.id === 'table.non_rectangular.tbl-ragged')).toBe(true);
    expect(edgeDiags.find((d) => d.id === 'source.uncited.s-ok')?.message).toContain('s-ok');

    // Verify full diagnostic metadata & edge cases with missing optional arrays (acknowledgedWarnings, table/row content, citation sourceIds)
    const rawMissingArrays = migrateSnapshot({
      schemaVersion: 2,
      documentId: 'diag-meta-doc',
      revision: 1,
      language: 'ru',
      paperType: 'referat',
      profileId: edgeProfile.id,
      profileVersion: edgeProfile.version,
      titlePage: { university: '', title: '', authorName: 'А', city: 'СПб', year: '2026', department: 'Каф' },
      abstract: { enabled: true, goal: '  ', summary: '  ' },
      content: {
        type: 'doc',
        content: [
          { type: 'table', attrs: { id: 'tbl-no-content', caption: 'C' } },
          { type: 'table', attrs: { id: 'tbl-empty-row', caption: 'C2' }, content: [{ type: 'tableRow' }] },
          { type: 'paragraph', content: [{ type: 'citation', attrs: { id: 'cit-no-arr' } }] },
        ],
      },
      sources: [{ id: 's-1', type: 'book', authors: 'А', title: '', year: '2026' }],
      attachments: [],
    });
    delete rawMissingArrays.acknowledgedWarnings;

    const edgeProfileWithAbstract: FormattingProfile = {
      ...edgeProfile,
      structuralRules: {
        ...edgeProfile.structuralRules,
        requireAbstract: true,
        minSources: 2,
      },
    };
    const metaDiags = validateSnapshot(rawMissingArrays, edgeProfileWithAbstract);
    expect(metaDiags.find((d) => d.id === 'title.missing.title')).toMatchObject({
      severity: 'error',
      ruleId: 'title.title',
      ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
      target: { kind: 'title_field', fieldKey: 'title' },
    });
    expect(metaDiags.find((d) => d.id === 'abstract.empty')).toMatchObject({
      severity: 'error',
      ruleId: 'structure.abstract',
      target: { kind: 'abstract', field: 'goal' },
    });
    expect(metaDiags.find((d) => d.id === 'sources.min_count')).toMatchObject({
      ruleId: 'references.min_sources',
      ruleSource: { kind: 'university_guideline', citation: edgeProfile.name },
      target: { kind: 'document' },
    });
    expect(metaDiags.some((d) => d.id === 'citation.broken.cit-no-arr')).toBe(true);
    expect(metaDiags.some((d) => d.id === 'table.non_rectangular.tbl-no-content')).toBe(false);
    expect(metaDiags.some((d) => d.id === 'table.non_rectangular.tbl-empty-row')).toBe(false);
  });
});
