import { endpoint, isRecord, timed, type SoftLinkOptions, type SoftLinkEventsMode } from './transport.js';

export type ProxyOptions = SoftLinkOptions & {
  /** Public origin of the consuming site. Required for browser POST requests. */
  origin: string;
  mode?: SoftLinkEventsMode;
  allowedEvents?: readonly string[];
  prefix?: string;
};

const limit = 32 * 1024;
function error(status: number) {
  return Response.json({ error: 'SoftLink request failed' }, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      void reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode()) as unknown;
}

function validEvent(body: unknown, options: ProxyOptions): body is Record<string, unknown> {
  if (!isRecord(body)) return false;
  const { event_key, link_token, trigger_type, metadata, sequence, last_event_key, mode } = body;
  return typeof event_key === 'string' && /^[A-Z0-9_]+$/.test(event_key) &&
    (!options.allowedEvents || options.allowedEvents.includes(event_key)) &&
    (link_token === undefined || typeof link_token === 'string') &&
    (trigger_type === undefined || trigger_type === 'organic' || trigger_type === 'inorganic' || trigger_type === 'indirect-inorganic') &&
    (metadata === undefined || isRecord(metadata)) &&
    (sequence === undefined || Number.isFinite(sequence)) &&
    (last_event_key === undefined || typeof last_event_key === 'string') &&
    (mode === undefined || mode === 'live' || mode === 'test') &&
    (!options.mode || !mode || mode === options.mode);
}

/** Fetch API adapter for route handlers and serverless functions. */
export function createSoftLinkHandler(options: ProxyOptions) {
  const prefix = (options.prefix ?? '/api/softlink').replace(/\/+$/, '');
  const origin = new URL(options.origin).origin;
  if (options.mode !== undefined && options.mode !== 'test' && options.mode !== 'live') {
    throw Error('Invalid SoftLink proxy mode');
  }
  if (!options.apiKey?.trim() || !options.baseUrl?.trim()) throw Error('Missing SoftLink server credentials');
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(prefix + '/')) return error(404);
    const route = url.pathname.slice(prefix.length);
    const match = /^\/resolve\/([A-Za-z0-9_-]{1,128})$/.exec(route);
    const headers: Record<string, string> = { 'X-API-Key': options.apiKey };
    const init: RequestInit = { headers, method: request.method, redirect: 'error', cache: 'no-store' };
    let path: string;
    if (request.method === 'GET' && route === '/config') {
      path = '/api/sdk/config';
    } else if (request.method === 'GET' && match) {
      path = '/api/links/token/' + match[1] + '?platform=web';
    } else if (request.method === 'POST' && route === '/events') {
      if (request.headers.get('origin') !== origin) return error(403);
      if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return error(415);
      const data = await readBody(request).catch(() => null);
      if (!validEvent(data, options)) return error(400);
      const { event_key, link_token, trigger_type, metadata, sequence, last_event_key, mode } = data;
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify({
        event_key, link_token, trigger_type, metadata, sequence, last_event_key,
        mode: options.mode ?? mode, platform: 'web',
      });
      path = '/api/events/trigger';
    } else {
      return error(404);
    }
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const response = await timed(options.timeoutMs ?? 10_000, async signal => {
      const upstream = await fetchImpl(endpoint(options) + path, { ...init, signal });
      if (!upstream.ok) {
        await upstream.body?.cancel();
        return error(upstream.status);
      }
      const content = await upstream.text();
      return new Response(content || null, {
        status: upstream.status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    });
    return response ?? error(502);
  };
}

// Express strips the mount path. Mount after express.json({ limit: '32kb' }).
type ParsedRequest = {
  url: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};
type ServerResponse = {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body: string): unknown;
};

export function createSoftLinkProxy(options: Omit<ProxyOptions, 'prefix'>) {
  const handle = createSoftLinkHandler({ ...options, prefix: '' });
  return async (req: ParsedRequest, res: ServerResponse) => {
    let response: Response;
    try {
      const headers = new Headers();
      for (const name of ['content-type', 'origin']) {
        const value = req.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      const init: RequestInit = { method: req.method, headers };
      if (req.method === 'POST') init.body = JSON.stringify(req.body ?? null);
      response = await handle(new Request(new URL(req.url, options.origin), init));
    } catch {
      response = error(400);
    }
    res.statusCode = response.status;
    response.headers.forEach((value, name) => res.setHeader(name, value));
    res.end(await response.text());
  };
}
