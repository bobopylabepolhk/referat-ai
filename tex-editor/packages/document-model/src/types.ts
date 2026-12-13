export const CURRENT_SCHEMA_VERSION = 2 as const;

export type Language = 'ru' | 'en';

export type PaperType = 'referat' | 'coursework' | 'report' | 'thesis' | 'article';

export type RuleSourceKind = 'standard' | 'university_guideline' | 'product_default';

export interface RuleSource {
  kind: RuleSourceKind;
  citation: string;
}

export type TitleFieldKey =
  | 'ministry'
  | 'university'
  | 'institute'
  | 'department'
  | 'udk'
  | 'title'
  | 'directionCode'
  | 'directionName'
  | 'authorName'
  | 'studentGroup'
  | 'supervisorName'
  | 'supervisorTitle'
  | 'city'
  | 'year'
  | 'includeApprovalBlock';

export interface TitlePageData {
  ministry: string;
  university: string;
  institute: string;
  department: string;
  udk: string;
  title: string;
  directionCode: string;
  directionName: string;
  authorName: string;
  studentGroup: string;
  supervisorName: string;
  supervisorTitle: string;
  city: string;
  year: string;
  includeApprovalBlock: boolean;
}

export interface AbstractData {
  enabled: boolean;
  keywords: string[];
  objectOfStudy: string;
  goal: string;
  summary: string;
}

export interface TitlePageFieldSchema {
  key: TitleFieldKey;
  label: string;
  labelEn: string;
  type: 'text' | 'boolean';
  required: boolean;
  placeholder?: string;
  pattern?: string;
  ruleId: string;
  ruleSource: RuleSource;
}

export type RuleCategory =
  | 'title_page'
  | 'structure'
  | 'content'
  | 'references'
  | 'math'
  | 'attachments';

export interface ProfileRule {
  id: string;
  title: string;
  description: string;
  severity: 'error' | 'warning';
  source: RuleSource;
  category: RuleCategory;
}

export interface FormattingParameters {
  paperSize: 'a4' | 'letter';
  fontSizePt: 12 | 14;
  lineSpacing: 1.0 | 1.5 | 2.0;
  parIndentCm: number;
  marginsMm: {
    top: number;
    bottom: number;
    left: number;
    right: number;
  };
  tocDepth: 1 | 2 | 3;
  figureLabelFormat: string;
  tableLabelFormat: string;
  captionSeparator: string;
  bibliographyStyle: 'gost-numeric' | 'ieee-numeric';
  documentClass: 'report' | 'article';
}

export interface StructuralRulesConfig {
  requireTitlePage: boolean;
  requireAbstract: boolean;
  requireIntroduction: boolean;
  requireConclusion: boolean;
  minSections: number;
  minSources: number;
  maxHeadingDepth: 2 | 3;
  requireFigureAltText: boolean;
  requireTableCaption: boolean;
}

export interface FormattingProfile {
  id: string;
  version: string;
  name: string;
  description: string;
  language: Language;
  latexTemplateId: string;
  texEnvironment: {
    engine: 'pdflatex';
    distribution: string;
    buildCommand: string;
  };
  formatting: FormattingParameters;
  titlePageSchema: TitlePageFieldSchema[];
  structuralRules: StructuralRulesConfig;
  rules: ProfileRule[];
}

export type SourceType = 'book' | 'article' | 'web' | 'standard' | 'other';

export interface SourceRecord {
  id: string;
  type: SourceType;
  authors: string;
  title: string;
  year: string;
  publisherOrJournal?: string;
  city?: string;
  pages?: string;
  url?: string;
  accessDate?: string;
}

export type AllowedImageMimeType = 'image/png' | 'image/jpeg';

export interface AttachmentManifestItem {
  id: string;
  mimeType: AllowedImageMimeType;
  byteLength: number;
  originalFilename: string;
  width?: number;
  height?: number;
}

export interface DocMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  marks?: DocMark[];
  text?: string;
}

export interface DocumentSnapshot {
  schemaVersion: 2;
  documentId: string;
  revision: number;
  language: Language;
  paperType: PaperType;
  profileId: string;
  profileVersion: string;
  titlePage: TitlePageData;
  abstract: AbstractData;
  content: DocNode;
  sources: SourceRecord[];
  attachments: AttachmentManifestItem[];
  acknowledgedWarnings?: string[];
  updatedAt: string;
}

export type DiagnosticTarget =
  | { kind: 'title_field'; fieldKey: TitleFieldKey }
  | { kind: 'abstract'; field: keyof AbstractData }
  | { kind: 'node'; nodeId: string; nodeType: string }
  | { kind: 'source'; sourceId: string }
  | { kind: 'document' };

export interface Diagnostic {
  id: string;
  severity: 'error' | 'warning';
  message: string;
  ruleId: string;
  ruleTitle: string;
  ruleSource: RuleSource;
  target: DiagnosticTarget;
  acknowledged: boolean;
}

export interface ProfileDiffItem {
  area: 'formatting' | 'title_page' | 'structural' | 'rules';
  key: string;
  label: string;
  before: string;
  after: string;
  source?: RuleSource;
}
