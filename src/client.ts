import { getSdkConfig, triggerEvent, type Connection, type SoftLinkEvent, type SoftLinkEventsMode } from './transport.js';
import { forgetPending, resolveEntry, type SoftLinkResult } from './resolver.js';
import { attributionStore, namespace, type Attribution } from './storage.js';

export type SoftLinkClientOptions = Connection & {
  mode?: SoftLinkEventsMode;
  storageId?: string;
  configRefreshAfterInactivityMs?: number;
  configMaxAgeMs?: number;
};

export type SoftLinkState = {
  ready: boolean;
  link: SoftLinkResult | null;
  attribution: Attribution | null;
  retentionHours: number | null | undefined;
  triggerType: 'organic' | 'inorganic' | 'indirect-inorganic';
};
export const initialState: SoftLinkState = {
  ready: false, triggerType: 'organic', link: null, attribution: null, retentionHours: undefined,
};

export function createSoftLinkClient(options: SoftLinkClientOptions) {
  const scope = namespace(options);
  const store = attributionStore(scope);
  const listeners = new Set<() => void>();
  const idleMs = options.configRefreshAfterInactivityMs ?? 15 * 60_000;
  const maxAge = options.configMaxAgeMs ?? 60 * 60_000;
  let state = initialState;
  let lastActivity = 0;
  let checkedAt = 0;
  let retryAfter = 0;
  let initializing: Promise<void> | undefined;
  let refreshing: Promise<void> | undefined;
  let fresh: Attribution | null = null;
  let generation = 0;

  function publish(patch: Partial<SoftLinkState>) {
    state = { ...state, ...patch };
    const saved = state.attribution;
    const direct = saved && fresh?.token === saved.token && fresh.resolvedAt === saved.resolvedAt;
    state.triggerType = !saved ? 'organic' : direct ? 'inorganic' : 'indirect-inorganic';
    listeners.forEach(listener => listener());
  }

  function syncAttribution() {
    const current = store.read();
    const old = state.attribution;
    if (current?.token !== old?.token || current?.resolvedAt !== old?.resolvedAt ||
        current?.expiresAt !== old?.expiresAt) publish({ attribution: current });
    return current;
  }

  function refresh() {
    if (refreshing) return refreshing;
    refreshing = getSdkConfig(options).then(config => {
      if (config) {
        checkedAt = Date.now();
        retryAfter = 0;
        const hours = config.link_token_retention_hours;
        const saved = store.read();
        if (saved) store.save(saved.token, saved.resolvedAt, hours);
        publish({ retentionHours: hours, attribution: store.read() });
      } else {
        retryAfter = Date.now() + 30_000;
        checkedAt = 0;
        syncAttribution();
      }
    }).finally(() => { refreshing = undefined; });
    return refreshing;
  }

  function init(): Promise<void> {
    if (typeof window === 'undefined') return Promise.resolve();
    if (initializing) return initializing;
    lastActivity = Date.now();
    const started = generation;
    const resolution = resolveEntry(options, true).then(link => {
      if (started !== generation) return null;
      if (link) {
        const resolvedAt = Date.now();
        store.save(link.token, resolvedAt, state.retentionHours ?? null);
        fresh = store.read();
      }
      return link;
    });
    initializing = Promise.all([resolution, refresh()]).then(([link]) => {
      publish({ link, ready: true, attribution: store.read() });
    });
    return initializing;
  }

  function activity() {
    const now = Date.now();
    const idle = now - lastActivity >= idleMs;
    lastActivity = now;
    if (refreshing) return refreshing;
    if (now >= retryAfter && (idle || !checkedAt || now - checkedAt >= maxAge)) return refresh();
    return undefined;
  }

  function listen() {
    if (typeof window === 'undefined') return () => {};
    void init();
    const resume = (event: Event) => {
      if (document.visibilityState === 'hidden') return;
      if (!activity() && event.type !== 'scroll') syncAttribution();
    };
    const online = () => { if (retryAfter) void refresh(); };
    const events = ['focus', 'pageshow', 'pointerdown', 'keydown', 'scroll'];
    for (const event of events) window.addEventListener(event, resume);
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', resume);
    return () => {
      for (const event of events) window.removeEventListener(event, resume);
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', resume);
    };
  }

  async function send(event: SoftLinkEvent): Promise<boolean> {
    try {
      if (typeof window === 'undefined') return false;
      await init();
      await activity();
      const saved = syncAttribution();
      const mode = event.mode ?? options.mode ?? 'live';
      const { eventKey, linkToken, triggerType, metadata, sequence, lastEventKey } = event;
      const payload = { ...options, eventKey, mode,
        ...(linkToken && { linkToken }), ...(triggerType && { triggerType }),
        ...(metadata && { metadata }), ...(sequence !== undefined && { sequence }),
        ...(lastEventKey && { lastEventKey }),
      };
      if (!event.linkToken && event.triggerType !== 'organic' && saved) {
        payload.linkToken = saved.token;
        payload.triggerType = event.triggerType ?? state.triggerType;
      }
      return await triggerEvent(payload);
    } catch { return false; }
  }

  return {
    init, listen, triggerEvent: send,
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clearAttribution() {
      generation++;
      forgetPending(scope);
      fresh = null;
      store.clear();
      publish({ attribution: null });
    },
  };
}

export type SoftLinkClient = ReturnType<typeof createSoftLinkClient>;
