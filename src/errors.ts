const GENERAL = '';

export interface ApiErrorDetails {
  status: number;
  method: string;
  url: string;
  body: unknown;
}

/** An error response of the API. `message` contains what the API answered. */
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

/** The API key is wrong or has expired. */
export class AuthenticationError extends ApiError {}
/** The API key lacks the rights for this. */
export class PermissionError extends ApiError {}
/** The entry does not exist or is in the wastebasket. */
export class NotFoundError extends ApiError {}
/** There were still too many requests after waiting several times. */
export class RateLimitError extends ApiError {}

/** The API rejected the data. */
export class ValidationError extends ApiError {
  /** The messages per field, for example `{ name: ['...'] }`. */
  readonly fieldErrors: Record<string, string[]>;

  constructor(details: ApiErrorDetails) {
    super(details);
    const { [GENERAL]: _general, ...fieldErrors } = readMessages(details.body);
    this.fieldErrors = fieldErrors;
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

function readMessages(body: unknown): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const visit = (value: unknown, path: string): void => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, typeof item === 'object' ? `${path}[${index}]` : path));
    } else if (typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) visit(nested, path ? `${path}.${key}` : key);
    } else {
      (errors[path || GENERAL] ??= []).push(String(value).replace(/^\['(.*)'\]$/, '$1'));
    }
  };
  visit(body, '');
  return errors;
}

function describe(body: unknown): string {
  if (body === undefined || body === null || body === '') return '';
  const errors = Object.entries(readMessages(body)).map(
    ([field, messages]) => `${[GENERAL, 'detail'].includes(field) ? '' : `${field}: `}${messages.join(' ')}`,
  );
  return `: ${errors.join('; ').slice(0, 500)}`;
}
