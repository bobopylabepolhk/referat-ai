import type {
  AllowedImageMimeType,
  DocumentSnapshot,
} from '@referat-ai/document-model';

export interface IAttachmentUploadPayload {
  id: string;
  mimeType: AllowedImageMimeType;
  byteLength: number;
  originalFilename: string;
  sha256: string;
  contentBase64: string;
}

export interface ISaveRequestBody {
  documentId: string;
  baseRevision: number | null;
  clientRevision?: number;
  snapshot: DocumentSnapshot;
  attachments: IAttachmentUploadPayload[];
}

export interface ISaveSuccessResponse {
  documentId: string;
  revision: number;
  parentRevision: number | null;
  snapshotHash: string;
  profileId: string;
  profileVersion: string;
  savedAt: string;
  state: 'saved';
  documentSecret?: string;
}

export interface ISaveConflictResponse {
  code: 'REVISION_CONFLICT';
  message: string;
  documentId: string;
  clientBaseRevision: number | null;
  serverRevision: number;
  currentSnapshot: DocumentSnapshot;
}

export interface IApiErrorDetail {
  path?: string;
  code: string;
  nodeId?: string;
  message?: string;
}

export interface IApiErrorResponse {
  code: string;
  message: string;
  details?: IApiErrorDetail[];
  requestId?: string;
}

export interface IRenderSubmitRequestBody {
  action: 'submit';
  documentId: string;
  revision: number;
  snapshot: DocumentSnapshot;
  attachments: IAttachmentUploadPayload[];
}

export type RenderJobStatus = 'queued' | 'processing' | 'succeeded' | 'failed';

export interface IRenderSubmitResponse {
  jobId: string;
  documentId: string;
  revision: number;
  status: RenderJobStatus;
  jobSecret?: string;
}

export interface IRenderStatusRequestBody {
  action: 'status';
  jobId: string;
}

export interface IRenderStatusResponse {
  jobId: string;
  documentId: string;
  revision: number;
  status: RenderJobStatus;
  error?: {
    code: string;
    message: string;
  };
}

export interface IRenderResultRequestBody {
  action: 'result';
  jobId: string;
}

export class DocumentApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: IApiErrorDetail[],
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = 'DocumentApiError';
  }
}
