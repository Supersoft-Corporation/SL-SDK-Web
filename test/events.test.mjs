import assert from 'node:assert/strict';
import test from 'node:test';
import { triggerEvent, getSdkConfig } from 'softlink-web';
import { createSoftLinkHandler, createSoftLinkProxy } from 'softlink-web/server';

const connection = { baseUrl: 'https://api.example.test/', apiKey: 'example-key' };
const origin = 'https://shop.example.test';
const event = { eventKey: 'PURCHASE', metadata: { amount: 12.5 } };

test('direct event API passes optional fields and accepts queued POST responses', async () => {
  let request;
  const ok = await triggerEvent({
    ...connection, ...event, sequence: 3, lastEventKey: 'CART', linkToken: 'abc',
    triggerType: 'indirect-inorganic', mode: 'test',
    fetch: async (url, init) => {
      request = new Request(url, init);
      return Response.json({ success: true }, { status: 201 });
    },
  });
  assert.equal(ok, true);
  assert.equal(request.url, 'https://api.example.test/api/events/trigger');
  assert.equal(request.headers.get('X-API-Key'), connection.apiKey);
  assert.deepEqual(await request.json(), {
    event_key: 'PURCHASE', metadata: event.metadata, platform: 'web',
    sequence: 3, last_event_key: 'CART', link_token: 'abc', trigger_type: 'indirect-inorganic', mode: 'test',
  });
});

test('failures resolve false without retrying and unknown config is distinct from session retention', async () => {
  for (const status of [400, 401, 404, 500]) {
    let calls = 0;
    const fetch = async () => { calls++; return new Response(null, { status }); };
    assert.equal(await triggerEvent({ ...connection, ...event, fetch }), false);
    assert.equal(calls, 1);
  }
  let signal;
  const fetch = (_, init) => { signal = init.signal; return new Promise(() => {}); };
  assert.equal(await triggerEvent({ ...connection, ...event, fetch, timeoutMs: 10 }), false);
  assert.equal(signal.aborted, true);
  const fail = () => { throw Error(); };
  assert.equal(await triggerEvent({ ...connection, ...event, fetch: fail }), false);
  assert.equal(await getSdkConfig({ ...connection, fetch: fail }), null);
  const config = { link_token_retention_hours: null };
  assert.deepEqual(await getSdkConfig({ ...connection, fetch: () => Response.json(config) }), config);
});

test('proxy restricts paths, origins, modes and headers, and forces web platform', async () => {
  const requests = [];
  const handler = createSoftLinkHandler({ ...connection, mode: 'test', origin, fetch: async (url, init) => {
    requests.push(new Request(url, init));
    return Response.json({ success: true }, { status: 201 });
  } });
  const call = (route, body, source = origin) => handler(new Request(origin + '/api/softlink/' + route, {
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    headers: { origin: source, 'content-type': 'application/json', 'X-API-Key': 'untrusted', cookie: 'session=x' },
  }));
  assert.equal((await call('admin')).status, 404);
  assert.equal((await call('events', { event_key: 'X' }, 'https://other.test')).status, 403);
  assert.equal((await call('events', { event_key: 'X', mode: 'live' })).status, 400);
  assert.equal((await call('events', { event_key: 'X', metadata: 'invalid' })).status, 400);
  assert.equal((await call('events', { event_key: 'X', metadata: { a: 'a'.repeat(35000) } })).status, 400);
  assert.equal(requests.length, 0);
  await call('config');
  await call('resolve/abc');
  assert.equal((await call('events', { event_key: 'X', platform: 'ios' })).status, 201);
  assert.deepEqual(requests.map(r => r.url), ['api/sdk/config','api/links/token/abc?platform=web','api/events/trigger'].map(p => connection.baseUrl + p));
  assert.deepEqual(await requests[2].json(), { event_key: 'X', platform: 'web', mode: 'test' });
  assert.equal(requests[2].headers.get('x-api-key'), connection.apiKey);
  assert.equal(requests[2].headers.get('cookie'), null);
});

test('Express adapter forwards parsed requests and handles upstream failure', async () => {
  const proxy = createSoftLinkProxy({ ...connection, origin, fetch: async () => { throw Error(); } });
  const res = { setHeader() {}, end(body) { this.body = body; } };
  await proxy({ url: '/events', method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: { event_key: 'TEST' } }, res);
  assert.equal(res.statusCode, 502);
});

test('proxy fails closed on invalid server modes and does not forward upstream error bodies', async () => {
  assert.throws(() => createSoftLinkHandler({ ...connection, origin, mode: 'qa' }), /mode/);
  const handler = createSoftLinkHandler({ ...connection, origin,
    fetch: () => Response.json({ private: 'internal details' }, { status: 400 }) });
  const response = await handler(new Request(origin + '/api/softlink/config'));
  assert.equal(response.status, 400);
  assert.doesNotMatch(await response.text(), /internal details/);
});

test('invalid metadata, sequence, mode or attribution never send a request', async () => {
  let count = 0;
  for (const invalid of [{ metadata: [] }, { sequence: NaN }, { mode: 'dev' }, { triggerType: 'other' }]) {
    assert.equal(await triggerEvent({ ...connection, ...event, ...invalid, fetch: () => { count++; } }), false);
  }
  assert.equal(count, 0);
});
