export type SoftLinkOptions = {
  baseUrl: string;
  apiKey: string;
  proxyUrl?: never;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
};

export type Connection = SoftLinkOptions | {
  proxyUrl: string;
  baseUrl?: never;
  apiKey?: never;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
};

export type SoftLinkEventsMode = 'live' | 'test';
export type TriggerType = 'organic' | 'inorganic' | 'indirect-inorganic';
export type SoftLinkEvent = {
  eventKey: string;
  metadata?: Record<string, unknown>;
  linkToken?: string;
  triggerType?: TriggerType;
  sequence?: number;
  lastEventKey?: string;
  mode?: SoftLinkEventsMode;
};
export type TriggerEventOptions = Connection & SoftLinkEvent;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function endpoint(options: Connection) {
  return (options.proxyUrl ?? options.baseUrl ?? '').trim().replace(/\/+$/, '');
}

export async function timed<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => {
        resolve(null);
        controller.abort();
      }, ms);
    });
    return await Promise.race([run(controller.signal), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function request<T>(
  options: Connection, direct: string, proxy: string,
  read: (response: Response) => Promise<T>, body?: unknown,
): Promise<T | null> {
  return timed(options.timeoutMs ?? 10_000, async signal => {
    const viaProxy = options.proxyUrl !== undefined;
    const headers: Record<string, string> = {};
    if (viaProxy) {
      if (!options.proxyUrl.trim() || options.apiKey !== undefined) throw Error('Invalid proxy settings');
    } else {
      if (!options.baseUrl.trim() || !options.apiKey.trim()) throw Error('Missing credentials');
      headers['X-API-Key'] = options.apiKey;
    }
    const init: RequestInit = { method: 'GET', signal, headers, cache: 'no-store', redirect: 'error' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.method = 'POST';
      init.body = JSON.stringify(body);
    }
    const fetchImpl = options.fetch ?? globalThis.fetch;
    return read(await fetchImpl(endpoint(options) + (viaProxy ? proxy : direct), init));
  });
}

export async function getSdkConfig(options: Connection) {
  return request(options, '/api/sdk/config', '/config', async response => {
    if (!response.ok) return null;
    const hours = (await response.json())?.link_token_retention_hours;
    return hours === null || (Number.isSafeInteger(hours) && hours > 0)
      ? { link_token_retention_hours: hours as number | null } : null;
  });
}

export async function triggerEvent(options: TriggerEventOptions): Promise<boolean> {
  const { eventKey, linkToken, triggerType, metadata, sequence, lastEventKey, mode } = options;
  if (typeof eventKey !== 'string' || !eventKey.trim()) return false;
  if (mode !== undefined && mode !== 'test' && mode !== 'live') return false;
  if (metadata !== undefined && !isRecord(metadata)) return false;
  if (triggerType !== undefined && !['organic', 'inorganic', 'indirect-inorganic'].includes(triggerType)) return false;
  if (sequence !== undefined && !Number.isFinite(sequence)) return false;
  return (await request(options, '/api/events/trigger', '/events', async res => res.ok, {
    event_key: eventKey, link_token: linkToken || undefined, trigger_type: triggerType,
    metadata, sequence, last_event_key: lastEventKey, mode, platform: 'web',
  })) === true;
}
