import type {
  FormattingProfile,
  ProfileDiffItem,
  TitlePageFieldSchema,
} from './types.ts';

const SPBSTU_STD = {
  kind: 'university_guideline' as const,
  citation: 'СПбПУ Шаблон отчета / main_style.sty (2015–2024)',
};

const GOST_732 = {
  kind: 'standard' as const,
  citation: 'ГОСТ 7.32-2017',
};

const PRODUCT_DEFAULT = {
  kind: 'product_default' as const,
  citation: 'Referat-AI Editor Default',
};

function buildBaseTitleSchema(options: {
  requireDepartment: boolean;
  requireUdk: boolean;
  requireSupervisor: boolean;
}): TitlePageFieldSchema[] {
  return [
    {
      key: 'ministry',
      label: 'Министерство / Ведомство',
      labelEn: 'Ministry',
      type: 'text',
      required: false,
      placeholder: 'Министерство науки и высшего образования РФ',
      ruleId: 'title.ministry',
      ruleSource: SPBSTU_STD,
    },
    {
      key: 'university',
      label: 'Университет / Организация',
      labelEn: 'University',
      type: 'text',
      required: true,
      placeholder: 'Санкт-Петербургский политехнический университет Петра Великого',
      ruleId: 'title.university',
      ruleSource: SPBSTU_STD,
    },
    {
      key: 'institute',
      label: 'Институт / Факультет',
      labelEn: 'Institute / Faculty',
      type: 'text',
      required: false,
      placeholder: 'Институт компьютерных наук и технологий',
      ruleId: 'title.institute',
      ruleSource: SPBSTU_STD,
    },
    {
      key: 'department',
      label: 'Кафедра / Высшая школа',
      labelEn: 'Department',
      type: 'text',
      required: options.requireDepartment,
      placeholder: 'Высшая школа программной инженерии',
      ruleId: 'title.department',
      ruleSource: options.requireDepartment ? GOST_732 : SPBSTU_STD,
    },
    {
      key: 'udk',
      label: 'УДК',
      labelEn: 'UDK',
      type: 'text',
      required: options.requireUdk,
      placeholder: '004.42',
      ruleId: 'title.udk',
      ruleSource: GOST_732,
    },
    {
      key: 'title',
      label: 'Название работы',
      labelEn: 'Paper Title',
      type: 'text',
      required: true,
      placeholder: 'Разработка системы анализа научных текстов',
      ruleId: 'title.title',
      ruleSource: GOST_732,
    },
    {
      key: 'directionCode',
      label: 'Код направления подготовки',
      labelEn: 'Program Code',
      type: 'text',
      required: false,
      placeholder: '09.03.04',
      ruleId: 'title.direction',
      ruleSource: SPBSTU_STD,
    },
    {
      key: 'directionName',
      label: 'Направление подготовки',
      labelEn: 'Program Name',
      type: 'text',
      required: false,
      placeholder: 'Программная инженерия',
      ruleId: 'title.direction',
      ruleSource: SPBSTU_STD,
    },
    {
      key: 'authorName',
      label: 'Выполнил (И.О. Фамилия)',
      labelEn: 'Author Name',
      type: 'text',
      required: true,
      placeholder: 'И.И. Иванов',
      ruleId: 'title.author',
      ruleSource: GOST_732,
    },
    {
      key: 'studentGroup',
      label: 'Учебная группа',
      labelEn: 'Student Group',
      type: 'text',
      required: false,
      placeholder: '5130904/20101',
      ruleId: 'title.group',
      ruleSource: SPBSTU_STD,
    },
    {
      key: 'supervisorName',
      label: 'Руководитель (И.О. Фамилия)',
      labelEn: 'Supervisor Name',
      type: 'text',
      required: options.requireSupervisor,
      placeholder: 'П.П. Петров',
      ruleId: 'title.supervisor',
      ruleSource: options.requireSupervisor ? GOST_732 : SPBSTU_STD,
    },
    {
      key: 'supervisorTitle',
      label: 'Ученая степень и должность руководителя',
      labelEn: 'Supervisor Title',
      type: 'text',
      required: false,
      placeholder: 'к.т.н., доцент',
      ruleId: 'title.supervisorTitle',
      ruleSource: SPBSTU_STD,
    },
    {
      key: 'city',
      label: 'Город',
      labelEn: 'City',
      type: 'text',
      required: true,
      placeholder: 'Санкт-Петербург',
      ruleId: 'title.city',
      ruleSource: GOST_732,
    },
    {
      key: 'year',
      label: 'Год',
      labelEn: 'Year',
      type: 'text',
      required: true,
      pattern: '^\\d{4}$',
      placeholder: '2026',
      ruleId: 'title.year',
      ruleSource: GOST_732,
    },
    {
      key: 'includeApprovalBlock',
      label: 'Показывать гриф «УТВЕРЖДАЮ»',
      labelEn: 'Show Approval Block',
      type: 'boolean',
      required: false,
      ruleId: 'title.approval',
      ruleSource: SPBSTU_STD,
    },
  ];
}

export const BUILTIN_PROFILES: FormattingProfile[] = [
  {
    id: 'spbstu-gost-report',
    version: '1.0.0',
    name: 'СПбПУ Отчет / Реферат (базовый)',
    description:
      'Профиль на основе эталонного шаблона СПбПУ: поля 20 мм, 12 пт, интервал 1.5, отступ 1.25 см, подписи «Рис. N — ...».',
    language: 'ru',
    latexTemplateId: 'spbstu-report-v1',
    texEnvironment: {
      engine: 'pdflatex',
      distribution: 'TeX Live 2024 (pinned)',
      buildCommand:
        'pdflatex -interaction=nonstopmode -halt-on-error main.tex && pdflatex -interaction=nonstopmode -halt-on-error main.tex',
    },
    formatting: {
      paperSize: 'a4',
      fontSizePt: 12,
      lineSpacing: 1.5,
      parIndentCm: 1.25,
      marginsMm: { top: 20, bottom: 20, left: 20, right: 20 },
      tocDepth: 2,
      figureLabelFormat: 'Рис.',
      tableLabelFormat: 'Таблица',
      captionSeparator: ' — ',
      bibliographyStyle: 'gost-numeric',
      documentClass: 'report',
    },
    titlePageSchema: buildBaseTitleSchema({
      requireDepartment: false,
      requireUdk: false,
      requireSupervisor: false,
    }),
    structuralRules: {
      requireTitlePage: true,
      requireAbstract: false,
      requireIntroduction: false,
      requireConclusion: false,
      minSections: 1,
      minSources: 0,
      maxHeadingDepth: 3,
      requireFigureAltText: true,
      requireTableCaption: true,
    },
    rules: [
      {
        id: 'title.required',
        title: 'Обязательные поля титульного листа',
        description: 'Университет, название работы, автор, город и год должны быть заполнены.',
        severity: 'error',
        source: GOST_732,
        category: 'title_page',
      },
      {
        id: 'title.department.optional',
        title: 'Кафедра рекомендована',
        description: 'Рекомендуется указать кафедру на титульном листе (не блокирует экспорт в версии 1.0.0).',
        severity: 'warning',
        source: SPBSTU_STD,
        category: 'title_page',
      },
      {
        id: 'structure.sections',
        title: 'Наличие разделов',
        description: 'Документ должен содержать хотя бы один заголовок раздела.',
        severity: 'error',
        source: PRODUCT_DEFAULT,
        category: 'structure',
      },
      {
        id: 'math.grammar',
        title: 'Допустимая математическая грамматика',
        description: 'Формулы должны использовать только поддерживаемый безопасный синтаксис LaTeX.',
        severity: 'error',
        source: PRODUCT_DEFAULT,
        category: 'math',
      },
      {
        id: 'references.integrity',
        title: 'Целостность ссылок и источников',
        description: 'Все ссылки на рисунки, таблицы и источники должны указывать на существующие элементы.',
        severity: 'error',
        source: GOST_732,
        category: 'references',
      },
      {
        id: 'attachments.accessibility',
        title: 'Подпись и альтернативный текст рисунков',
        description: 'Рисунки должны иметь подпись и альтернативный текст.',
        severity: 'warning',
        source: PRODUCT_DEFAULT,
        category: 'attachments',
      },
    ],
  },
  {
    id: 'spbstu-gost-report',
    version: '1.1.0',
    name: 'СПбПУ Отчет / Реферат (ГОСТ 7.32-2017)',
    description:
      'Обновленная версия профиля: левое поле 30 мм, кегль 14 пт, обязательная кафедра, реферат и минимум 2 источника.',
    language: 'ru',
    latexTemplateId: 'spbstu-report-v1',
    texEnvironment: {
      engine: 'pdflatex',
      distribution: 'TeX Live 2024 (pinned)',
      buildCommand:
        'pdflatex -interaction=nonstopmode -halt-on-error main.tex && pdflatex -interaction=nonstopmode -halt-on-error main.tex',
    },
    formatting: {
      paperSize: 'a4',
      fontSizePt: 14,
      lineSpacing: 1.5,
      parIndentCm: 1.25,
      marginsMm: { top: 20, bottom: 20, left: 30, right: 15 },
      tocDepth: 2,
      figureLabelFormat: 'Рис.',
      tableLabelFormat: 'Таблица',
      captionSeparator: ' — ',
      bibliographyStyle: 'gost-numeric',
      documentClass: 'report',
    },
    titlePageSchema: buildBaseTitleSchema({
      requireDepartment: true,
      requireUdk: false,
      requireSupervisor: true,
    }),
    structuralRules: {
      requireTitlePage: true,
      requireAbstract: true,
      requireIntroduction: true,
      requireConclusion: true,
      minSections: 2,
      minSources: 2,
      maxHeadingDepth: 3,
      requireFigureAltText: true,
      requireTableCaption: true,
    },
    rules: [
      {
        id: 'title.required',
        title: 'Обязательные поля титульного листа (включая кафедру и руководителя)',
        description: 'Университет, кафедра, название, автор, руководитель, город и год обязательны.',
        severity: 'error',
        source: GOST_732,
        category: 'title_page',
      },
      {
        id: 'structure.abstract',
        title: 'Структурный реферат',
        description: 'Требуется раздел «Реферат» с ключевыми словами и целью работы.',
        severity: 'error',
        source: GOST_732,
        category: 'structure',
      },
      {
        id: 'structure.intro_conclusion',
        title: 'Введение и Заключение',
        description: 'Документ должен содержать разделы «Введение» и «Заключение».',
        severity: 'error',
        source: GOST_732,
        category: 'structure',
      },
      {
        id: 'references.min_sources',
        title: 'Минимум 2 источника в списке литературы',
        description: 'Список использованных источников должен содержать не менее 2 записей.',
        severity: 'error',
        source: SPBSTU_STD,
        category: 'references',
      },
      {
        id: 'math.grammar',
        title: 'Допустимая математическая грамматика',
        description: 'Формулы должны использовать только поддерживаемый безопасный синтаксис LaTeX.',
        severity: 'error',
        source: PRODUCT_DEFAULT,
        category: 'math',
      },
    ],
  },
  {
    id: 'gost-7-32-strict',
    version: '1.0.0',
    name: 'ГОСТ 7.32-2017 (строгий научный отчет)',
    description:
      'Строгий профиль по ГОСТ 7.32-2017: обязательный УДК, кафедра, реферат, введение, заключение и библиография.',
    language: 'ru',
    latexTemplateId: 'gost-732-report-v1',
    texEnvironment: {
      engine: 'pdflatex',
      distribution: 'TeX Live 2024 (pinned)',
      buildCommand:
        'pdflatex -interaction=nonstopmode -halt-on-error main.tex && pdflatex -interaction=nonstopmode -halt-on-error main.tex',
    },
    formatting: {
      paperSize: 'a4',
      fontSizePt: 14,
      lineSpacing: 1.5,
      parIndentCm: 1.25,
      marginsMm: { top: 20, bottom: 20, left: 30, right: 15 },
      tocDepth: 2,
      figureLabelFormat: 'Рисунок',
      tableLabelFormat: 'Таблица',
      captionSeparator: ' — ',
      bibliographyStyle: 'gost-numeric',
      documentClass: 'report',
    },
    titlePageSchema: buildBaseTitleSchema({
      requireDepartment: true,
      requireUdk: true,
      requireSupervisor: true,
    }),
    structuralRules: {
      requireTitlePage: true,
      requireAbstract: true,
      requireIntroduction: true,
      requireConclusion: true,
      minSections: 3,
      minSources: 3,
      maxHeadingDepth: 3,
      requireFigureAltText: true,
      requireTableCaption: true,
    },
    rules: [
      {
        id: 'title.udk',
        title: 'Обязательный индекс УДК',
        description: 'Для отчета по ГОСТ 7.32-2017 необходимо указать индекс УДК.',
        severity: 'error',
        source: GOST_732,
        category: 'title_page',
      },
      {
        id: 'title.department',
        title: 'Обязательная кафедра',
        description: 'Поле «Кафедра» является обязательным.',
        severity: 'error',
        source: GOST_732,
        category: 'title_page',
      },
      {
        id: 'structure.intro_conclusion',
        title: 'Обязательные разделы',
        description: 'Требуются «Введение», не менее 3 разделов и «Заключение».',
        severity: 'error',
        source: GOST_732,
        category: 'structure',
      },
      {
        id: 'references.min_sources',
        title: 'Минимум 3 источника',
        description: 'Необходимо добавить минимум 3 библиографические записи.',
        severity: 'error',
        source: GOST_732,
        category: 'references',
      },
    ],
  },
];

export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function resolveProfile(
  catalog: FormattingProfile[],
  profileId: string,
  profileVersion: string,
): FormattingProfile | undefined {
  return catalog.find((p) => p.id === profileId && p.version === profileVersion);
}

export function findLatestProfileVersion(
  catalog: FormattingProfile[],
  profileId: string,
): FormattingProfile | undefined {
  const matches = catalog.filter((p) => p.id === profileId);
  if (matches.length === 0) return undefined;
  return [...matches].sort((a, b) => compareSemver(b.version, a.version))[0];
}

export function diffProfiles(
  fromProfile: FormattingProfile,
  toProfile: FormattingProfile,
): ProfileDiffItem[] {
  const diffs: ProfileDiffItem[] = [];

  if (fromProfile.formatting.fontSizePt !== toProfile.formatting.fontSizePt) {
    diffs.push({
      area: 'formatting',
      key: 'fontSizePt',
      label: 'Размер шрифта (кегль)',
      before: `${fromProfile.formatting.fontSizePt} pt`,
      after: `${toProfile.formatting.fontSizePt} pt`,
    });
  }

  const mA = fromProfile.formatting.marginsMm;
  const mB = toProfile.formatting.marginsMm;
  if (
    mA.top !== mB.top ||
    mA.bottom !== mB.bottom ||
    mA.left !== mB.left ||
    mA.right !== mB.right
  ) {
    diffs.push({
      area: 'formatting',
      key: 'marginsMm',
      label: 'Поля страницы (мм)',
      before: `В:${mA.top} Н:${mA.bottom} Л:${mA.left} П:${mA.right}`,
      after: `В:${mB.top} Н:${mB.bottom} Л:${mB.left} П:${mB.right}`,
    });
  }

  if (fromProfile.formatting.figureLabelFormat !== toProfile.formatting.figureLabelFormat) {
    diffs.push({
      area: 'formatting',
      key: 'figureLabelFormat',
      label: 'Префикс подписи рисунков',
      before: fromProfile.formatting.figureLabelFormat,
      after: toProfile.formatting.figureLabelFormat,
    });
  }

  // Compare title-page field requirements
  for (const fieldB of toProfile.titlePageSchema) {
    const fieldA = fromProfile.titlePageSchema.find((f) => f.key === fieldB.key);
    if (!fieldA) {
      diffs.push({
        area: 'title_page',
        key: fieldB.key,
        label: `Поле «${fieldB.label}»`,
        before: 'Отсутствует',
        after: fieldB.required ? 'Обязательное' : 'Необязательное',
        source: fieldB.ruleSource,
      });
    } else if (fieldA.required !== fieldB.required) {
      diffs.push({
        area: 'title_page',
        key: fieldB.key,
        label: `Требование к полю «${fieldB.label}»`,
        before: fieldA.required ? 'Обязательное' : 'Необязательное',
        after: fieldB.required ? 'Обязательное (блокирует экспорт)' : 'Необязательное',
        source: fieldB.ruleSource,
      });
    }
  }

  // Compare structural rules
  const structKeys: Array<[keyof typeof fromProfile.structuralRules, string]> = [
    ['requireAbstract', 'Раздел «Реферат»'],
    ['requireIntroduction', 'Раздел «Введение»'],
    ['requireConclusion', 'Раздел «Заключение»'],
    ['minSections', 'Минимум разделов'],
    ['minSources', 'Минимум источников'],
  ];

  for (const [k, label] of structKeys) {
    const valA = fromProfile.structuralRules[k];
    const valB = toProfile.structuralRules[k];
    if (valA !== valB) {
      diffs.push({
        area: 'structural',
        key: String(k),
        label,
        before: String(valA),
        after: String(valB),
      });
    }
  }

  return diffs;
}
