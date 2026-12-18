import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createElement as h, StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { createSoftLinkClient, resetResolutionState } from 'softlink-web';
import { SoftLinkProvider, useSoftLink, useSoftLinkEvent, useSoftLinkState } from 'softlink-web-react';

const now = Date.now;
const HOUR = 3600000;
const event = { eventKey: 'PURCHASE' };
const origin = 'https://shop.test/';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root;
afterEach(async () => {
  if (root) await act(() => root.unmount());
  root = null;
  Date.now = now;
  window.close();
  delete globalThis.window;
  delete globalThis.document;
  resetResolutionState();
});

function setup(path = '?sl_token=abc') {
  globalThis.window = new JSDOM('<div id="root"></div>', { url: origin + path, pretendToBeVisual: true }).window;
  globalThis.document = window.document;
  let time = now();
  Date.now = () => time;
  const calls = { config: 0, resolves: 0, events: [], hours: 24, advance: ms => { time += ms; } };
  calls.options = { proxyUrl: '/api/softlink', fetch: async (url, init) => {
    if (init.headers['X-API-Key']) throw Error('Unexpected client key');
    if (url.endsWith('/config')) {
      calls.config++;
      if (calls.fail) throw Error();
      return Response.json({ link_token_retention_hours: calls.hours });
    }
    if (url.endsWith('/events')) {
      calls.events.push(JSON.parse(init.body));
      return Response.json({ success: true });
    }
    calls.resolves++;
    await calls.wait;
    return Response.json({ found: !url.endsWith('/bad'), screen: 'product' });
  } };
  calls.client = () => createSoftLinkClient(calls.options);
  return calls;
}

test('pending recovery, URL cleanup, session cookie survives logout, restored link never navigates', async () => {
  const s = setup('?sl_token=abc&ref=2#x');
  s.hours = null;
  const client = s.client();
  const start = client.init();
  assert.equal(window.location.href, origin + '?ref=2#x');
  const key = window.sessionStorage.key(0);
  const pending = window.sessionStorage.getItem(key);
  assert.equal(JSON.parse(pending).token, 'abc');
  await start;
  assert.equal(window.sessionStorage.length, 0);
  window.sessionStorage.setItem(key, pending);
  const recovered = s.client();
  await recovered.init();
  assert.equal(recovered.getSnapshot().link.token, 'abc');
  assert.equal(recovered.getSnapshot().attribution.expiresAt, null);
  window.sessionStorage.clear();
  window.localStorage.clear();
  const restored = s.client();
  await restored.triggerEvent(event);
  assert.equal(restored.getSnapshot().link, null);
  assert.equal(s.resolves, 2);
  assert.equal(s.config, 3);
  assert.deepEqual(s.events[0], { event_key: 'PURCHASE', mode: 'live', platform: 'web', link_token: 'abc', trigger_type: 'indirect-inorganic' });
});

test('reload and idle changes use original resolution time, deduplicate resume signals and expire before sending', async () => {
  const s = setup();
  const first = s.client();
  await first.triggerEvent(event);
  assert.equal(s.events[0].trigger_type, 'inorganic');
  const { resolvedAt } = first.getSnapshot().attribution;
  s.advance(7 * HOUR);
  s.hours = 12;
  const next = s.client();
  const stop = next.listen();
  await next.init();
  assert.equal(next.getSnapshot().attribution.expiresAt, resolvedAt + 12 * HOUR);
  s.hours = 48;
  s.advance(HOUR);
  for (const type of ['focus', 'pointerdown', 'keydown']) window.dispatchEvent(new window.Event(type));
  await next.triggerEvent(event);
  assert.equal(s.config, 3);
  assert.equal(next.getSnapshot().attribution.expiresAt, resolvedAt + 48 * HOUR);
  s.hours = 12;
  s.advance(6 * HOUR);
  await next.triggerEvent(event);
  assert.equal(s.config, 4);
  assert.equal(document.cookie, '');
  assert.equal(s.events.at(-1).link_token, undefined);
  stop();
});

test('invalid link preserves last valid cookie, latest link replaces it, explicit override and clear', async () => {
  const s = setup();
  await s.client().init();
  for (const token of ['bad', 'xyz']) {
    window.history.replaceState(null, '', '?sl_token=' + token);
    await s.client().triggerEvent(event);
  }
  assert.deepEqual(s.events.map(e => e.link_token), ['abc', 'xyz']);
  const client = s.client();
  await client.triggerEvent({ ...event, linkToken: 'override', mode: 'test' });
  assert.equal(s.events.at(-1).link_token, 'override');
  client.clearAttribution();
  await client.triggerEvent(event);
  assert.equal(s.events.at(-1).link_token, undefined);
});

test('failed configuration does not extend expiry, blocked cookies fall back to memory', async () => {
  const s = setup();
  const client = s.client();
  await client.init();
  const expires = client.getSnapshot().attribution.expiresAt;
  s.fail = true;
  s.advance(HOUR);
  await client.triggerEvent(event);
  assert.equal(client.getSnapshot().attribution.expiresAt, expires);
  s.advance(24 * HOUR);
  await client.triggerEvent(event);
  assert.equal(s.events.at(-1).link_token, undefined);
  Object.defineProperty(document, 'cookie', { get() { throw Error(); }, set() { throw Error(); } });
  window.history.replaceState(null, '', '?sl_token=new');
  await s.client().triggerEvent(event);
  assert.equal(s.events.at(-1).link_token, 'new');
});

for (const provider of [true, false]) test('Strict Mode shares hooks, no mount events, provider=' + provider, async () => {
  const s = setup();
  let trigger, link;
  function Consumer() {
    const options = provider ? undefined : s.options;
    link = useSoftLink(options);
    trigger = useSoftLinkEvent(options);
    useSoftLinkState(options);
    return null;
  }
  const tree = () => h(StrictMode, null, provider
    ? h(SoftLinkProvider, { ...s.options, mode: 'test' }, h(Consumer)) : h(Consumer));
  root = createRoot(document.getElementById('root'));
  await act(() => root.render(tree()));
  const original = trigger;
  await act(() => root.render(tree()));
  assert.equal(trigger, original);
  assert.equal(link.token, 'abc');
  assert.equal(s.config, 1);
  assert.equal(s.resolves, 1);
  assert.equal(s.events.length, 0);
  await act(async () => { await trigger(event); });
  assert.equal(s.events[0].trigger_type, 'inorganic');
  assert.equal(s.events[0].mode, provider ? 'test' : 'live');
});

test('changing to session retention and back preserves the original timestamp', async () => {
  const s = setup();
  const client = s.client();
  await client.init();
  const { resolvedAt } = client.getSnapshot().attribution;
  s.hours = null;
  s.advance(2 * HOUR);
  await client.triggerEvent(event);
  assert.equal(client.getSnapshot().attribution.expiresAt, null);
  s.hours = 8;
  s.advance(HOUR);
  await client.triggerEvent(event);
  assert.equal(client.getSnapshot().attribution.expiresAt, resolvedAt + 8 * HOUR);
  const other = createSoftLinkClient({ ...s.options, storageId: 'second-app' });
  await other.triggerEvent(event);
  assert.equal(s.events.at(-1).link_token, undefined);
});

test('event during startup waits for resolution without forwarding connection overrides', async () => {
  const s = setup();
  let done;
  s.wait = new Promise(resolve => { done = resolve; });
  const client = s.client();
  const result = client.triggerEvent({ ...event, fetch: () => { throw Error(); } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(s.events.length, 0);
  done();
  assert.equal(await result, true);
  assert.equal(s.events[0].link_token, 'abc');
});

test('active sessions refresh hourly, idle sessions refresh on first action after 15 minutes', async () => {
  const s = setup('');
  const client = s.client();
  const stop = client.listen();
  await client.init();
  for (let i = 0; i < 5; i++) {
    s.advance(10 * 60_000);
    window.dispatchEvent(new window.Event('keydown'));
  }
  assert.equal(s.config, 1);
  s.advance(10 * 60_000);
  await client.triggerEvent(event);
  assert.equal(s.config, 2);
  s.advance(15 * 60_000);
  await client.triggerEvent(event);
  assert.equal(s.config, 3);
  stop();
  s.advance(HOUR);
  window.dispatchEvent(new window.Event('focus'));
  assert.equal(s.config, 3);
});

test('pending resolution is saved before history cleanup, stale records are never replayed', async () => {
  const s = setup();
  const original = window.history.replaceState.bind(window.history);
  let pending;
  window.history.replaceState = (...args) => {
    pending = window.sessionStorage.getItem(window.sessionStorage.key(0));
    original(...args);
  };
  const client = s.client();
  const ready = client.init();
  const key = window.sessionStorage.key(0);
  await ready;
  assert.equal(JSON.parse(pending).token, 'abc');
  window.sessionStorage.setItem(key, pending);
  s.advance(300_000);
  await s.client().init();
  assert.equal(window.sessionStorage.length, 0);
  assert.equal(s.resolves, 1);
});

test('React server rendering does not initialize a client or access browser storage', () => {
  const s = setup();
  const browser = globalThis.window;
  delete globalThis.window;
  delete globalThis.document;
  function Status() {
    return h('span', null, useSoftLinkState().triggerType);
  }
  try {
    assert.equal(renderToString(h(SoftLinkProvider, s.options, h(Status))), '<span>organic</span>');
    assert.equal(s.config, 0);
  } finally {
    globalThis.window = browser;
  }
});

test('late resolution cannot replace a newer successful link', async () => {
  const s = setup('?sl_token=old');
  let finish;
  s.wait = new Promise(resolve => { finish = resolve; });
  const first = s.client();
  const pending = first.init();
  s.wait = undefined;
  window.history.replaceState(null, '', '?sl_token=latest');
  const latest = s.client();
  await latest.init();
  finish();
  await pending;
  assert.equal(first.getSnapshot().link, null);
  await latest.triggerEvent(event);
  assert.equal(s.events[0].link_token, 'latest');
});

test('clearing while a link resolves also clears the pending recovery record', async () => {
  const s = setup();
  const client = s.client();
  const started = client.init();
  client.clearAttribution();
  assert.equal(window.sessionStorage.length, 0);
  await started;
  assert.equal(client.getSnapshot().link, null);
  assert.equal(client.getSnapshot().attribution, null);
});

test('the same storage ID cannot share a pending resolution across different credentials', async () => {
  const s = setup();
  const options = { storageId: 'checkout', baseUrl: origin, fetch: async url =>
    Response.json(url.endsWith('config') ? { link_token_retention_hours: 24 } : { found: true, screen: 'item' }) };
  const a = createSoftLinkClient({ ...options, apiKey: 'first' });
  const b = createSoftLinkClient({ ...options, apiKey: 'second' });
  await Promise.all([a.init(), b.init()]);
  assert.equal(a.getSnapshot().link.token, 'abc');
  assert.equal(b.getSnapshot().link, null);
  assert.equal(b.getSnapshot().attribution, null);
});
