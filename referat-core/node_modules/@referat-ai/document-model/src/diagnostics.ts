import { validateMathExpression } from './math-grammar.ts';
import { extractOutline } from './outline.ts';
import { collectCitedSourceIds, computeDocumentNumbers } from './references.ts';
import type {
  Diagnostic,
  DocNode,
  DocumentSnapshot,
  FormattingProfile,
} from './types.ts';

function walkNodes(node: DocNode | undefined, visitor: (n: DocNode) => void): void {
  if (!node) return;
  visitor(node);
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      walkNodes(child, visitor);
    }
  }
}

export function validateSnapshot(
  snapshot: DocumentSnapshot,
  profile: FormattingProfile,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const ack = new Set(snapshot.acknowledgedWarnings ?? []);
  const numbers = computeDocumentNumbers(snapshot.content, snapshot.sources);
  const outline = extractOutline(snapshot.content);
  const sourceIds = new Set(snapshot.sources.map((s) => s.id));
  const attachmentIds = new Set(snapshot.attachments.map((a) => a.id));

  const pushDiag = (d: Omit<Diagnostic, 'acknowledged'>) => {
    diagnostics.push({
      ...d,
      acknowledged: d.severity === 'warning' && ack.has(d.id),
    });
  };

  // 1. Title-page schema checks
  for (const field of profile.titlePageSchema) {
    if (field.type !== 'text') continue;
    const rawVal = snapshot.titlePage[field.key];
    const value = typeof rawVal === 'string' ? rawVal.trim() : '';

    if (field.required && !value) {
      pushDiag({
        id: `title.missing.${field.key}`,
        severity: 'error',
        message: `Поле титульного листа «${field.label}» обязательно для профиля «${profile.name}».`,
        ruleId: field.ruleId,
        ruleTitle: field.label,
        ruleSource: field.ruleSource,
        target: { kind: 'title_field', fieldKey: field.key },
      });
    } else if (field.key === 'department' && !value && !field.required) {
      pushDiag({
        id: `title.recommended.department`,
        severity: 'warning',
        message: 'Рекомендуется указать кафедру на титульном листе.',
        ruleId: field.ruleId,
        ruleTitle: field.label,
        ruleSource: field.ruleSource,
        target: { kind: 'title_field', fieldKey: 'department' },
      });
    } else if (value && field.pattern) {
      const re = new RegExp(field.pattern);
      if (!re.test(value)) {
        pushDiag({
          id: `title.pattern.${field.key}`,
          severity: 'error',
          message: `Поле «${field.label}» имеет неверный формат.`,
          ruleId: field.ruleId,
          ruleTitle: field.label,
          ruleSource: field.ruleSource,
          target: { kind: 'title_field', fieldKey: field.key },
        });
      }
    }
  }

  // 2. Abstract check
  if (profile.structuralRules.requireAbstract) {
    if (!snapshot.abstract.enabled) {
      pushDiag({
        id: 'abstract.disabled',
        severity: 'error',
        message: 'Профиль требует включения раздела «Реферат».',
        ruleId: 'structure.abstract',
        ruleTitle: 'Структурный реферат',
        ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
        target: { kind: 'abstract', field: 'enabled' },
      });
    } else if (!snapshot.abstract.goal.trim() && !snapshot.abstract.summary.trim()) {
      pushDiag({
        id: 'abstract.empty',
        severity: 'error',
        message: 'Заполните цель работы или текст реферата.',
        ruleId: 'structure.abstract',
        ruleTitle: 'Структурный реферат',
        ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
        target: { kind: 'abstract', field: 'goal' },
      });
    }
  }

  // 3. Structural heading checks
  if (outline.length < profile.structuralRules.minSections) {
    pushDiag({
      id: 'structure.min_sections',
      severity: 'error',
      message: `Необходимо минимум ${profile.structuralRules.minSections} раздел(а) (сейчас: ${outline.length}).`,
      ruleId: 'structure.sections',
      ruleTitle: 'Структура разделов',
      ruleSource: { kind: 'product_default', citation: 'Referat-AI Editor Default' },
      target: { kind: 'document' },
    });
  }

  if (profile.structuralRules.requireIntroduction) {
    const hasIntro = outline.some((h) => h.title.toLowerCase().includes('введение'));
    if (!hasIntro) {
      pushDiag({
        id: 'structure.missing_intro',
        severity: 'error',
        message: 'Отсутствует обязательный раздел «Введение».',
        ruleId: 'structure.intro_conclusion',
        ruleTitle: 'Введение и Заключение',
        ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
        target: { kind: 'document' },
      });
    }
  }

  if (profile.structuralRules.requireConclusion) {
    const hasConclusion = outline.some((h) => h.title.toLowerCase().includes('заключение'));
    if (!hasConclusion) {
      pushDiag({
        id: 'structure.missing_conclusion',
        severity: 'error',
        message: 'Отсутствует обязательный раздел «Заключение».',
        ruleId: 'structure.intro_conclusion',
        ruleTitle: 'Введение и Заключение',
        ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
        target: { kind: 'document' },
      });
    }
  }

  // Heading hierarchy skip check (e.g., level 1 -> level 3)
  let prevLevel = 0;
  for (const h of outline) {
    if (h.level - prevLevel > 1 && prevLevel > 0) {
      pushDiag({
        id: `structure.heading_skip.${h.id}`,
        severity: 'warning',
        message: `Пропущен уровень заголовка перед «${h.title}» (переход с уровня ${prevLevel} на ${h.level}).`,
        ruleId: 'structure.hierarchy',
        ruleTitle: 'Иерархия заголовков',
        ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
        target: { kind: 'node', nodeId: h.id, nodeType: 'heading' },
      });
    }
    prevLevel = h.level;
  }

  // 4. Content nodes walk: math, figures, tables, crossRefs, citations
  walkNodes(snapshot.content, (node) => {
    const nodeId = typeof node.attrs?.id === 'string' ? node.attrs.id : '';

    if (node.type === 'inlineMath' || node.type === 'displayMath') {
      const latex = String(node.attrs?.latex ?? '');
      const check = validateMathExpression(latex);
      if (!check.valid) {
        pushDiag({
          id: `math.invalid.${nodeId || 'unknown'}`,
          severity: 'error',
          message: `Ошибка в формуле: ${check.error}`,
          ruleId: 'math.grammar',
          ruleTitle: 'Математическая грамматика',
          ruleSource: { kind: 'product_default', citation: 'Referat-AI Safe Math Grammar' },
          target: { kind: 'node', nodeId, nodeType: node.type },
        });
      }
    } else if (node.type === 'figure') {
      const attachmentId = String(node.attrs?.attachmentId ?? '');
      const caption = String(node.attrs?.caption ?? '').trim();

      if (!attachmentId || !attachmentIds.has(attachmentId)) {
        pushDiag({
          id: `figure.missing_attachment.${nodeId}`,
          severity: 'error',
          message: 'Рисунок ссылается на отсутствующее вложение.',
          ruleId: 'attachments.missing',
          ruleTitle: 'Целостность вложений',
          ruleSource: { kind: 'product_default', citation: 'Referat-AI Editor Default' },
          target: { kind: 'node', nodeId, nodeType: 'figure' },
        });
      }
      if (!caption) {
        pushDiag({
          id: `figure.missing_caption.${nodeId}`,
          severity: 'warning',
          message: 'У рисунка отсутствует описание (подпись).',
          ruleId: 'attachments.accessibility',
          ruleTitle: 'Подпись рисунка',
          ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
          target: { kind: 'node', nodeId, nodeType: 'figure' },
        });
      }
    } else if (node.type === 'table') {
      const caption = String(node.attrs?.caption ?? '').trim();
      if (profile.structuralRules.requireTableCaption && !caption) {
        pushDiag({
          id: `table.missing_caption.${nodeId}`,
          severity: 'warning',
          message: 'У таблицы отсутствует подпись.',
          ruleId: 'tables.caption',
          ruleTitle: 'Подпись таблицы',
          ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
          target: { kind: 'node', nodeId, nodeType: 'table' },
        });
      }
      // Verify rectangular structure & no merged cells
      const rows = node.content ?? [];
      const rowLengths = new Set<number>();
      let hasMerged = false;
      for (const r of rows) {
        const cells = r.content ?? [];
        rowLengths.add(cells.length);
        for (const cell of cells) {
          if (Number(cell.attrs?.colspan ?? 1) > 1 || Number(cell.attrs?.rowspan ?? 1) > 1) {
            hasMerged = true;
          }
        }
      }
      if (hasMerged || rowLengths.size > 1) {
        pushDiag({
          id: `table.non_rectangular.${nodeId}`,
          severity: 'error',
          message: 'Таблица должна быть прямоугольной без объединенных ячеек.',
          ruleId: 'tables.rectangular',
          ruleTitle: 'Простые прямоугольные таблицы',
          ruleSource: { kind: 'product_default', citation: 'Referat-AI MVP Spec' },
          target: { kind: 'node', nodeId, nodeType: 'table' },
        });
      }
    } else if (node.type === 'crossRef') {
      const targetId = String(node.attrs?.targetId ?? '');
      const targetKind = String(node.attrs?.targetKind ?? 'figure');
      const exists =
        (targetKind === 'figure' && numbers.figures.has(targetId)) ||
        (targetKind === 'table' && numbers.tables.has(targetId)) ||
        (targetKind === 'heading' && numbers.headings.has(targetId)) ||
        (targetKind === 'equation' && numbers.equations.has(targetId));

      if (!exists) {
        pushDiag({
          id: `ref.broken.${nodeId || targetId}`,
          severity: 'error',
          message: `Битая перекрестная ссылка: объект (${targetKind}) не найден в документе.`,
          ruleId: 'references.integrity',
          ruleTitle: 'Целостность перекрестных ссылок',
          ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
          target: { kind: 'node', nodeId, nodeType: 'crossRef' },
        });
      }
    } else if (node.type === 'citation') {
      const citedIds = Array.isArray(node.attrs?.sourceIds) ? node.attrs.sourceIds : [];
      const missing = citedIds.filter((sid) => !sourceIds.has(String(sid)));
      if (citedIds.length === 0 || missing.length > 0) {
        pushDiag({
          id: `citation.broken.${nodeId || missing.join('_')}`,
          severity: 'error',
          message: `Битая ссылка на источник: запись отсутствует в списке источников.`,
          ruleId: 'references.integrity',
          ruleTitle: 'Целостность библиографических ссылок',
          ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
          target: { kind: 'node', nodeId, nodeType: 'citation' },
        });
      }
    }
  });

  // 5. Sources checks
  if (snapshot.sources.length < profile.structuralRules.minSources) {
    pushDiag({
      id: 'sources.min_count',
      severity: 'error',
      message: `Необходимо минимум ${profile.structuralRules.minSources} источник(а) в списке литературы (сейчас: ${snapshot.sources.length}).`,
      ruleId: 'references.min_sources',
      ruleTitle: 'Минимальное число источников',
      ruleSource: { kind: 'university_guideline', citation: profile.name },
      target: { kind: 'document' },
    });
  }

  const citedSources = collectCitedSourceIds(snapshot.content);
  for (const src of snapshot.sources) {
    if (!src.title.trim()) {
      pushDiag({
        id: `source.empty_title.${src.id}`,
        severity: 'error',
        message: 'У записи в списке источников отсутствует название.',
        ruleId: 'references.integrity',
        ruleTitle: 'Корректность библиографической записи',
        ruleSource: { kind: 'standard', citation: 'ГОСТ Р 7.0.100-2018' },
        target: { kind: 'source', sourceId: src.id },
      });
    }
    if (!citedSources.has(src.id)) {
      pushDiag({
        id: `source.uncited.${src.id}`,
        severity: 'warning',
        message: `Источник «${src.title || src.id}» добавлен в список, но ни разу не процитирован в тексте.`,
        ruleId: 'references.uncited',
        ruleTitle: 'Использование источников',
        ruleSource: { kind: 'standard', citation: 'ГОСТ 7.32-2017' },
        target: { kind: 'source', sourceId: src.id },
      });
    }
  }

  return diagnostics;
}

export function hasBlockingErrors(diagnostics: Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === 'error');
}
