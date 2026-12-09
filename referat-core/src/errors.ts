export interface ApiErrorDetail {
  path?: string;
  code: string;
  nodeId?: string;
  message?: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: ApiErrorDetail[];
  requestId?: string;
  [key: string]: unknown;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: ApiErrorDetail[];
  public readonly extraBody?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    options?: {
      details?: ApiErrorDetail[];
      extraBody?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = options?.details;
    this.extraBody = options?.extraBody;
  }

  public toResponseBody(requestId?: string): ApiErrorBody {
    const body: ApiErrorBody = {
      ...(this.extraBody ?? {}),
      code: this.code,
      message: this.message,
    };
    if (this.details && this.details.length > 0) {
      body.details = this.details;
    }
    if (requestId) {
      body.requestId = requestId;
    }
    return body;
  }
}
