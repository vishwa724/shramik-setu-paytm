import { vi } from 'vitest';

export const SESSION_KEY = 'shramik.session';

/** A signed-in session with the given remaining lifetime. */
export function seedSession(expiresInMs = 15 * 60_000): void {
  localStorage.setItem(
    SESSION_KEY,
    JSON.stringify({
      accessToken: 'access-0',
      refreshToken: 'refresh-0',
      expiresAt: Date.now() + expiresInMs,
      principal: {
        userId: 'user-1',
        role: 'COMPLIANCE_MANAGER',
        organisationId: 'org-1',
        workerId: null,
      },
    }),
  );
}

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export interface FetchCall {
  url: string;
  method: string;
  body: unknown;
}

/**
 * A fetch stub driven by a prefix-matched route table. Records every call so a
 * test can assert on how many times something was hit — which is the whole
 * point for refresh serialisation.
 */
export function stubFetch(
  routes: Record<string, (init?: RequestInit) => Response | Promise<Response>>,
): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(init.body as string) : undefined,
      });
      const key = Object.keys(routes)
        .sort((a, b) => b.length - a.length)
        .find((k) => url.startsWith(k));
      if (!key) {
        return json({ title: 'no stub for ' + url, errorCode: 'NO_STUB' }, 404);
      }
      return routes[key]!(init);
    }),
  );
  return calls;
}

/** A promise that resolves when the test calls its release function. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
