'use client';

import {
  createContext, createElement, useCallback, useContext, useMemo, useSyncExternalStore,
} from 'react';
import { createSoftLinkClient, initialState } from 'softlink-web';

const Context = createContext(null);
const serverSnapshot = () => initialState;

// Standalone hooks with the same connection share one initialization per mounted tree.
// Only register clients on subscription, so SSR and abandoned renders never start requests.
const active = new Set();
const keys = ['apiKey', 'baseUrl', 'proxyUrl', 'storageId', 'fetch', 'timeoutMs',
  'configMaxAgeMs', 'configRefreshAfterInactivityMs'];

function useConnection(options, inherited) {
  const local = useMemo(() => {
    if (!options) return null;
    const settings = Object.fromEntries(keys.map(key => [key, options[key]]));
    return { settings, client: createSoftLinkClient(settings) };
  }, keys.map(key => options?.[key]));

  const subscribe = useCallback(notify => {
    if (!local) return () => {};
    let shared = [...active].find(entry => keys.every(key => entry.settings[key] === local.settings[key]));
    if (!shared) {
      shared = { ...local, count: 0, stop: local.client.listen() };
      active.add(shared);
    }
    shared.count++;
    if (local.client !== shared.client) {
      local.client = shared.client;
      notify();
    }
    return () => {
      if (--shared.count === 0) {
        shared.stop();
        active.delete(shared);
      }
    };
  }, [local]);

  const current = () => local?.client ?? inherited?.client;
  const client = useSyncExternalStore(subscribe, current, current);
  if (!client) throw Error('Provide SoftLink options or mount SoftLinkProvider');
  return useMemo(() => ({ client, mode: options?.mode ?? inherited?.mode }), [client, options?.mode, inherited?.mode]);
}

function useConnectionContext(options) {
  return useConnection(options, useContext(Context));
}

export function SoftLinkProvider({ children, ...options }) {
  const value = useConnection(options, null);
  return createElement(Context.Provider, { value }, children);
}

export function useSoftLinkState(options) {
  const { client } = useConnectionContext(options);
  return useSyncExternalStore(client.subscribe, client.getSnapshot, serverSnapshot);
}

export function useSoftLink(options) {
  return useSoftLinkState(options).link;
}

export function useSoftLinkEvent(options) {
  const { client, mode } = useConnectionContext(options);
  return useCallback(event => client.triggerEvent({ ...event, mode: event.mode ?? mode }), [client, mode]);
}

export function useClearSoftLinkAttribution(options) {
  return useConnectionContext(options).client.clearAttribution;
}
