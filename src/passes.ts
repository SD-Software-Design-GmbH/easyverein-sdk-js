import type { Client } from './client.js';
import { ApiError, toApiError } from './errors.js';
import type { FieldSelection } from './fields.js';
import { toQuery } from './fields.js';
import { readBody, toUrl } from './http.js';

const VERIFY_LINK = /\/passes\/verify\/([^/?#\s]+)\/?(?:[?#][^\s]*)?$/;
const TOKEN = /^[0-9]+:[A-Za-z0-9_-]+$/;
const TIMEOUT_MILLISECONDS = 30_000;

export interface PassVerification {
  /** Whether the pass is valid: false from the leaving date of the member on and for revoked passes. */
  valid: boolean;
  /** What the pass shows: template, club, logo, colors and fields. Without personal data for a revoked pass. */
  card: Record<string, unknown> | null;
  /** The pass itself, only for admins of the club the pass belongs to. */
  pass?: Record<string, unknown>;
}

/** Checks wallet passes of members, as `client.passes`. */
export class Passes {
  constructor(private readonly client: Client) {}

  /**
   * Checks a pass. `scan` is what a scanner read from the QR code: the verification link or its token.
   *
   * As an admin of the club, `pass` holds the pass, and `fields` such as `['id', 'member']` select its fields.
   *
   * @see https://docs.easyverein.com/api/wallet-passes
   */
  async verify(scan: string, { fields }: { fields?: FieldSelection } = {}): Promise<PassVerification> {
    const path = verifyPath(scan);
    try {
      const answer = await this.client.request('GET', path, {
        parameters: fields ? { query: toQuery(fields) } : {},
      });
      return checked(answer);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { valid: false, card: null };
      if (error instanceof ApiError) throw withoutToken(error);
      throw error;
    }
  }
}

/** Checks a pass without an API key, for public scanners. Never contains `pass`. */
export async function verifyPass(scan: string): Promise<PassVerification> {
  const url = toUrl(verifyPath(scan));
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
  });
  if (response.status === 404) return { valid: false, card: null };
  const body = await readBody(response);
  if (!response.ok) {
    throw withoutToken(toApiError({ status: response.status, method: 'GET', url: url.href, body }));
  }
  return checked(body);
}

function checked(answer: unknown): PassVerification {
  if (typeof (answer as { valid?: unknown } | null)?.valid !== 'boolean') {
    throw new Error('The answer is not the result of a pass check');
  }
  return answer as PassVerification;
}

function withoutToken(error: ApiError): ApiError {
  return toApiError({
    status: error.status,
    method: error.method,
    url: error.url.replace(/\/pass\/verify\/[^/]+/, '/pass/verify/<token>'),
    body: error.body,
  });
}

function verifyPath(scan: string): string {
  const text = scan.trim();
  let token = /\s/.test(text) ? '' : (VERIFY_LINK.exec(text)?.[1] ?? text);
  try {
    token = decodeURIComponent(token);
  } catch {
    token = '';
  }
  if (!TOKEN.test(token)) throw new TypeError('This is neither a verification link nor its token');
  return `pass/verify/${token}/`;
}
