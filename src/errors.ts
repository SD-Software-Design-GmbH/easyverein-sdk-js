export interface ApiErrorDetails {
  status: number;
  method: string;
  url: string;
  body: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly method: string;
  readonly url: string;
  readonly body: unknown;

  constructor({ status, method, url, body }: ApiErrorDetails) {
    super(`${method} ${new URL(url).pathname} failed with ${status}${describe(body)}`);
    this.name = new.target.name;
    this.status = status;
    this.method = method;
    this.url = url;
    this.body = body;
  }
}

export class AuthenticationError extends ApiError {}
export class PermissionError extends ApiError {}
export class NotFoundError extends ApiError {}
export class RateLimitError extends ApiError {}

export class ValidationError extends ApiError {
  readonly fieldErrors: Record<string, string[]>;

  constructor(details: ApiErrorDetails) {
    super(details);
    this.fieldErrors = readFieldErrors(details.body);
  }
}

const ERROR_TYPES: Record<number, new (details: ApiErrorDetails) => ApiError> = {
  400: ValidationError,
  401: AuthenticationError,
  403: PermissionError,
  404: NotFoundError,
  429: RateLimitError,
};

export function toApiError(details: ApiErrorDetails): ApiError {
  return new (ERROR_TYPES[details.status] ?? ApiError)(details);
}

export function readFieldErrors(body: unknown): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const visit = (value: unknown, path: string): void => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, typeof item === 'object' ? `${path}[${index}]` : path));
    } else if (typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) visit(nested, path ? `${path}.${key}` : key);
    } else {
      (errors[path] ??= []).push(String(value));
    }
  };
  visit(body, '');
  return errors;
}

function describe(body: unknown): string {
  if (body === undefined || body === null || body === '') return '';
  const errors = Object.entries(readFieldErrors(body)).map(
    ([field, messages]) => `${field && field !== 'detail' ? `${field}: ` : ''}${messages.join(' ')}`,
  );
  return `: ${errors.join('; ').slice(0, 500)}`;
}
