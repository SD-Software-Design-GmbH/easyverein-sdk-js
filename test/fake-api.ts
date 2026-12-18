import { vi } from 'vitest';

export interface Call {
  method: string;
  path: string;
  parameters: Record<string, string>;
  key: string;
  body: unknown;
}

export interface Answer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export function fakeApi(answer: (call: Call, index: number) => Answer | Promise<Answer>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.pathname.replace('/api/v3.0/', ''),
      parameters: Object.fromEntries(url.searchParams),
      key: (headers.get('Authorization') ?? '').replace('Bearer ', ''),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    };
    calls.push(call);
    const { status = 200, body, headers: answerHeaders } = await answer(call, calls.length - 1);
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: answerHeaders });
  });
  return calls;
}

export const page = (results: unknown[], next: string | null = null): Answer => ({ body: { next, results } });
