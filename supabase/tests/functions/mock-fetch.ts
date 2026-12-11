/** A `fetch` double: routes by method and URL, records every call. */
export interface Route {
  method?: string;
  /** Matched against the full URL. */
  url: RegExp;
  respond: (request: {
    url: string;
    init: RequestInit;
    body: unknown;
  }) => Response | Promise<Response>;
}

export interface MockFetch {
  fetch: typeof fetch;
  calls: { method: string; url: string; body: unknown; headers: Headers }[];
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function mockFetch(routes: Route[]): MockFetch {
  const calls: MockFetch['calls'] = [];
  const fetchFn = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const body =
      typeof init.body === 'string' && init.body !== '' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body, headers: new Headers(init.headers) });
    const route = routes.find((r) => (r.method ?? 'GET') === method && r.url.test(url));
    if (!route) return new Response('not found', { status: 404 });
    return route.respond({ url, init, body });
  };
  return { fetch: fetchFn as typeof fetch, calls };
}

export function decodeJwt(token: string): { header: unknown; payload: Record<string, unknown> } {
  const [header, payload] = token.split('.');
  const decode = (part: string | undefined) =>
    JSON.parse(Buffer.from(part ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
  return { header: decode(header), payload: decode(payload) };
}
