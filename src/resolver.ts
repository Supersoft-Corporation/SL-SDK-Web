import { isRecord, request, type Connection } from './transport.js';
import { namespace, pendingToken } from './storage.js';

export type SoftLinkLinkType = 'static' | 'dynamic';
export type SoftLinkResult = {
  token: string;
  screen: string;
  params: Record<string, unknown>;
  linkType: SoftLinkLinkType;
};
export type ResolveTokenOptions = Connection & { token: string };

export async function resolveToken(options: ResolveTokenOptions): Promise<SoftLinkResult | null> {
  const { token } = options;
  if (typeof token !== 'string' || !token.trim()) return null;
  let encoded: string;
  try { encoded = encodeURIComponent(token); } catch { return null; }
  return request<SoftLinkResult | null>(options, '/api/links/token/' + encoded + '?platform=web',
    '/resolve/' + encoded, async response => {
      if (!response.ok) return null;
      const value: unknown = await response.json();
      if (!isRecord(value) || value.found !== true || typeof value.screen !== 'string') return null;
      return {
        token: typeof value.token === 'string' && value.token ? value.token : token,
        screen: value.screen,
        params: isRecord(value.params) ? value.params : {},
        linkType: value.link_type === 'dynamic' ? 'dynamic' : 'static',
      };
    });
}

type EntryOptions = Connection & { storageId?: string };
type Resolution = {
  href: string;
  apiKey: string | undefined;
  promise: Promise<SoftLinkResult | null>;
  superseded: boolean;
  clear: () => void;
};

const active = new Map<string, Resolution>();

export function resolveFromUrl(options: EntryOptions) {
  return resolveEntry(options, false);
}

// Explicit resolver calls keep their individual results. An initializing client
// must never navigate or write a cookie for an entry replaced during the lookup.
export async function resolveEntry(options: EntryOptions, latestOnly: boolean): Promise<SoftLinkResult | null> {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const scope = namespace(options);
    const current = active.get(scope);
    const incoming = url.searchParams.get('sl_token')?.trim() ?? null;
    if (current && incoming === null) {
      if (current.href !== url.href || current.apiKey !== options.apiKey) return null;
      const result = await current.promise;
      return latestOnly && current.superseded ? null : result;
    }
    const pending = pendingToken(scope, incoming);
    if (incoming !== null) {
      url.searchParams.delete('sl_token');
      try {
        window.history.replaceState(window.history.state, '', url.href);
      } catch {
        pending.clear();
        return null;
      }
    }
    if (!pending.token) {
      pending.clear();
      return null;
    }
    if (current) current.superseded = true;
    const resolution: Resolution = {
      href: url.href,
      apiKey: options.apiKey,
      promise: resolveToken({ ...options, token: pending.token }),
      superseded: false,
      clear: pending.clear,
    };
    active.set(scope, resolution);
    try {
      const result = await resolution.promise;
      return latestOnly && resolution.superseded ? null : result;
    } finally {
      if (active.get(scope) === resolution) {
        pending.clear();
        active.delete(scope);
      }
    }
  } catch {
    return null;
  }
}

export function forgetPending(scope: string) {
  const current = active.get(scope);
  if (current) {
    current.superseded = true;
    current.clear();
    active.delete(scope);
  }
}

export function resetResolutionState(): void {
  for (const current of active.values()) current.clear();
  active.clear();
}
