import { toApiError } from './errors.js';
import { readBody, toUrl } from './http.js';

const TIMEOUT_MILLISECONDS = 60_000;

export interface UserTokenOptions {
  /** The short name of the club, the first part of every public easyVerein URL of the club. */
  club: string;
  /** What the member enters to sign in to easyVerein, usually the email address. */
  username: string;
  password: string;
  /** The code from the authenticator app, needed when two-factor sign-in is set up. */
  twoFactorCode?: string | number;
}

/** The member has two-factor sign-in. Ask for the code and call {@link getUserToken} again with it. */
export class TwoFactorRequiredError extends Error {
  /** The kind of two-factor sign-in, as the API reports it. */
  readonly type: unknown;

  constructor(type: unknown) {
    super('The member has two-factor sign-in. Call getUserToken again with twoFactorCode.');
    this.name = 'TwoFactorRequiredError';
    this.type = type;
  }
}

/**
 * Signs a member in and returns a user token, valid for 30 days. Store it like an API key, for example with
 * {@link keyFile}, and never store the password.
 *
 * With a user token, the client may do exactly what the member may do in easyVerein.
 *
 * @see https://docs.easyverein.com/api/authentication#benutzer-token
 */
export async function getUserToken({
  club,
  username,
  password,
  twoFactorCode,
}: UserTokenOptions): Promise<string> {
  const code = String(twoFactorCode ?? '').trim();
  if (!club.trim() || !username.trim() || !password)
    throw new TypeError('club, username and password are required');
  const url = toUrl('get-token');
  const response = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: `${club.trim()}_${username.trim()}`,
      password,
      ...(code && { two_fa: code }),
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
  });
  const body = (await readBody(response)) as {
    token?: unknown;
    needs_two_fa?: unknown;
    two_fa_type?: unknown;
  };
  if (body?.needs_two_fa) throw new TwoFactorRequiredError(body.two_fa_type);
  if (!response.ok) throw toApiError({ status: response.status, method: 'POST', url: url.href, body });
  if (typeof body?.token !== 'string') throw new Error('The answer contains no token');
  return body.token;
}
