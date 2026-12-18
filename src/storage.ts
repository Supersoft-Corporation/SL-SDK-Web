import { endpoint, type Connection } from './transport.js';

// Stable application namespace only. Never store the credential itself.
export function namespace(options: Connection & { storageId?: string }) {
  const parts = [endpoint(options), options.storageId || options.apiKey || 'proxy'];
  if (options.storageId && options.apiKey) parts.push(options.apiKey);
  const input = JSON.stringify(parts);
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
  return 'sl_' + (hash >>> 0).toString(36);
}

export function pendingToken(key: string, incoming: string | null) {
  const name = key + '_pending';
  let raw: string | null = null;
  let token = incoming;
  try {
    const storage = window.sessionStorage;
    if (incoming !== null) {
      raw = JSON.stringify({ token, capturedAt: Date.now() });
      storage.setItem(name, raw);
    } else {
      raw = storage.getItem(name);
      const saved = JSON.parse(raw ?? 'null');
      const age = Date.now() - saved?.capturedAt;
      if (age >= 0 && age < 300_000 && typeof saved.token === 'string') token = saved.token;
      else storage.removeItem(name);
    }
  } catch { /* Storage may be blocked. Resolve the incoming URL in memory. */ }
  return {
    token,
    clear() {
      try {
        if (window.sessionStorage.getItem(name) === raw) window.sessionStorage.removeItem(name);
      } catch { /* unavailable */ }
    },
  };
}

export type Attribution = { token: string; resolvedAt: number; expiresAt: number | null };

export function attributionStore(key: string) {
  const name = key + '_attr';
  let fallback: Attribution | null = null;
  function write(record: Attribution | null) {
    fallback = record;
    try {
      const value = record ? encodeURIComponent(JSON.stringify(record)) : '';
      const ttl = !record ? 0 : record.expiresAt === null ? null :
        Math.max(0, Math.ceil((record.expiresAt - Date.now()) / 1000));
      const secure = window.location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = name + '=' + value + '; Path=/; SameSite=Lax' + secure +
        (ttl === null ? '' : '; Max-Age=' + ttl);
      if (document.cookie.split(/;\s*/).includes(name + '=' + value)) fallback = null;
    } catch { /* Keep the record in memory when cookies are blocked. */ }
  }
  function read(): Attribution | null {
    let record = fallback;
    if (!record) {
      try {
        const raw = document.cookie.split(/;\s*/).find(v => v.startsWith(name + '='));
        if (!raw) return null;
        record = JSON.parse(decodeURIComponent(raw.slice(name.length + 1)));
      } catch { return null; }
    }
    if (!record || typeof record.token !== 'string' || !record.token ||
        !Number.isFinite(record.resolvedAt) || record.resolvedAt > Date.now() ||
        (record.expiresAt !== null && (!Number.isFinite(record.expiresAt) || record.expiresAt <= Date.now()))) {
      write(null);
      return null;
    }
    return record;
  }
  function save(token: string, resolvedAt: number, hours: number | null) {
    const expiresAt = hours === null ? null : resolvedAt + hours * 3_600_000;
    write(expiresAt !== null && expiresAt <= Date.now() ? null : { token, resolvedAt, expiresAt });
  }
  return { read, save, clear: () => write(null) };
}
