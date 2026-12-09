import {
  CURRENT_SCHEMA_VERSION,
  type AbstractData,
  type DocNode,
  type DocumentSnapshot,
  type TitlePageData,
} from './types.ts';

let fallbackCounter = 0;

export function generateStableId(prefix = 'id'): string {
  fallbackCounter = (fallbackCounter + 1) % 1_000_000;
  const timePart = Date.now().toString(36);
  const randPart = Math.floor(Math.random() * 1_679_616)
    .toString(36)
    .padStart(4, '0');
  return `${prefix}-${timePart}-${randPart}-${fallbackCounter.toString(36)}`;
}

export function createDefaultTitlePage(): TitlePageData {
  return {
    ministry: 'Министерство науки и высшего образования РФ',
    university: 'Санкт-Петербургский политехнический университет Петра Великого',
    institute: 'Институт компьютерных наук и технологий',
    department: '',
    udk: '',
    title: '',
    directionCode: '',
    directionName: '',
    authorName: '',
    studentGroup: '',
    supervisorName: '',
    supervisorTitle: '',
    city: 'Санкт-Петербург',
    year: String(new Date().getFullYear()),
    includeApprovalBlock: false,
  };
}

export function createDefaultAbstract(): AbstractData {
  return {
    enabled: false,
    keywords: [],
    objectOfStudy: '',
    goal: '',
    summary: '',
  };
}

export const IDENTIFIABLE_NODE_TYPES: ReadonlySet<string> = new Set([
  'heading',
  'figure',
  'table',
  'displayMath',
  'inlineMath',
  'footnote',
  'crossRef',
  'citation',
]);

export const TOP_LEVEL_IDENTIFIABLE_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'paragraph',
  'bulletList',
  'orderedList',
]);

function normalizeContentNode(
  node: DocNode,
  parentType?: string,
  seenIds: Set<string> = new Set(),
): DocNode {
  const next: DocNode = { ...node };
  const requiresId =
    IDENTIFIABLE_NODE_TYPES.has(next.type) ||
    (parentType === 'doc' && TOP_LEVEL_IDENTIFIABLE_BLOCK_TYPES.has(next.type));

  if (requiresId) {
    const attrs = { ...(next.attrs ?? {}) };
    const existingId = typeof attrs.id === 'string' ? attrs.id.trim() : '';
    const assignedId =
      existingId && !seenIds.has(existingId) ? existingId : generateStableId(next.type);
    seenIds.add(assignedId);
    attrs.id = assignedId;
    if (next.type === 'heading') {
      if (typeof attrs.level !== 'number') attrs.level = 1;
      if (typeof attrs.numbered !== 'boolean') attrs.numbered = true;
    }
    next.attrs = attrs;
  } else if (
    parentType !== 'doc' &&
    TOP_LEVEL_IDENTIFIABLE_BLOCK_TYPES.has(next.type) &&
    next.attrs?.id !== undefined
  ) {
    const attrs = { ...next.attrs };
    delete attrs.id;
    next.attrs = Object.keys(attrs).length > 0 ? attrs : undefined;
  }
  if (Array.isArray(next.content)) {
    next.content = next.content.map((child) => normalizeContentNode(child, next.type, seenIds));
  }
  return next;
}

/**
 * Migrates any raw snapshot (including schemaVersion 1) to the current schemaVersion (2).
 */
export function migrateSnapshot(raw: unknown): DocumentSnapshot {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid snapshot payload: expected an object.');
  }

  const input = raw as Record<string, unknown>;
  const rawVersion = typeof input.schemaVersion === 'number' ? input.schemaVersion : 1;

  if (rawVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported snapshot schemaVersion ${rawVersion}; max supported is ${CURRENT_SCHEMA_VERSION}.`,
    );
  }

  const rawTitle = (input.titlePage ?? {}) as Partial<TitlePageData>;
  const titlePage: TitlePageData = {
    ...createDefaultTitlePage(),
    ...rawTitle,
  };

  const rawAbstract = (input.abstract ?? {}) as Partial<AbstractData>;
  const abstract: AbstractData = {
    ...createDefaultAbstract(),
    ...rawAbstract,
    keywords: Array.isArray(rawAbstract.keywords)
      ? rawAbstract.keywords.map((k) => String(k))
      : [],
  };

  const rawContent = (input.content ?? {
    type: 'doc',
    content: [{ type: 'paragraph', content: [] }],
  }) as DocNode;

  const content = normalizeContentNode(rawContent);

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    documentId:
      typeof input.documentId === 'string' && input.documentId.trim()
        ? input.documentId
        : generateStableId('doc'),
    revision: typeof input.revision === 'number' && input.revision >= 0 ? input.revision : 1,
    language: input.language === 'en' ? 'en' : 'ru',
    paperType:
      input.paperType === 'coursework' ||
      input.paperType === 'report' ||
      input.paperType === 'thesis' ||
      input.paperType === 'article'
        ? input.paperType
        : 'referat',
    profileId:
      typeof input.profileId === 'string' && input.profileId
        ? input.profileId
        : 'spbstu-gost-report',
    profileVersion:
      typeof input.profileVersion === 'string' && input.profileVersion
        ? input.profileVersion
        : '1.0.0',
    titlePage,
    abstract,
    content,
    sources: Array.isArray(input.sources) ? input.sources : [],
    attachments: Array.isArray(input.attachments) ? input.attachments : [],
    acknowledgedWarnings: Array.isArray(input.acknowledgedWarnings)
      ? input.acknowledgedWarnings.map((w) => String(w))
      : [],
    updatedAt:
      typeof input.updatedAt === 'string' && input.updatedAt
        ? input.updatedAt
        : new Date().toISOString(),
  };
}
