import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { resetResolutionState, resolveFromUrl, resolveToken } from 'softlink-web';

const options = { baseUrl: 'https://api.example.test/', apiKey: 'test-key' };
const payload = {
  found: true,
  token: 'a/b',
  screen: 'product',
  params: { id: 12 },
  link_type: 'dynamic',
};
const expected = { token: 'a/b', screen: 'product', params: { id: 12 }, linkType: 'dynamic' };

function browser(path) {
  const location = { href: new URL(path, 'https://shop.example.test').href };
  const state = { router: { route: 'shop' } };
  globalThis.window = {
    location,
    history: {
      state,
      replaceState(nextState, _, href) {
        assert.equal(nextState, state);
        location.href = href;
      },
    },
  };
  return location;
}

afterEach(() => {
  delete globalThis.window;
  resetResolutionState();
});

test('encodes the token and sends the web platform and API key', async () => {
  const fetch = async (url, init) => {
    assert.equal(url, 'https://api.example.test/api/links/token/a%2Fb?platform=web');
    assert.equal(init.method, 'GET');
    assert.equal(init.headers['X-API-Key'], 'test-key');
    return Response.json(payload);
  };
  assert.deepEqual(await resolveToken({ ...options, token: 'a/b', fetch }), expected);
});

test('returns null for missing, expired, unauthorized, malformed and failed responses', async () => {
  const responses = [
    () => Response.json({ found: false }),
    () => Response.json({ found: false, reason: 'expired' }),
    () => new Response(null, { status: 401 }),
    () => Response.json({ found: true, screen: 12 }),
    () => new Response('invalid JSON'),
    () => { throw new Error('Network unavailable'); },
  ];

  for (const fetch of responses) {
    assert.equal(await resolveToken({ ...options, token: 'a/b', fetch }), null);
  }
});

test('times out and aborts when reading the response body stalls', async () => {
  let signal;
  const fetch = async (_, init) => {
    signal = init.signal;
    return { ok: true, json: () => new Promise(() => {}) };
  };
  assert.equal(await resolveToken({ ...options, token: 'a/b', timeoutMs: 10, fetch }), null);
  assert.equal(signal.aborted, true);
});

test('is safe during SSR and when history is unavailable', async () => {
  let requests = 0;
  const fetch = () => { requests += 1; };
  assert.equal(await resolveFromUrl({ ...options, fetch }), null);

  browser('/?sl_token=abc');
  window.history.replaceState = () => { throw new Error('History unavailable'); };
  assert.equal(await resolveFromUrl({ ...options, fetch }), null);
  assert.equal(requests, 0);
});

test('cleans the token and shares the in-flight request with a second caller', async () => {
  const location = browser('/products?sl_token=a%2Fb&campaign=1#details');
  let requests = 0;
  const fetch = async () => {
    requests += 1;
    return Response.json(payload);
  };
  const resolution = resolveFromUrl({ ...options, fetch });
  assert.equal(location.href, 'https://shop.example.test/products?campaign=1#details');
  assert.equal(await resolveFromUrl({ ...options, apiKey: 'other-app', fetch }), null);
  assert.deepEqual(await Promise.all([resolution, resolveFromUrl({ ...options, fetch })]), [expected, expected]);
  assert.equal(await resolveFromUrl({ ...options, fetch }), null);
  assert.equal(requests, 1);
});

test('resolves a new URL token while an earlier request is still pending', async () => {
  const location = browser('/?sl_token=first');
  let finishFirst;
  const firstResponse = new Promise((resolve) => { finishFirst = resolve; });
  const first = resolveFromUrl({ ...options, fetch: () => firstResponse });

  location.href = 'https://shop.example.test/?sl_token=second';
  let finishSecond;
  const secondResponse = new Promise((resolve) => { finishSecond = resolve; });
  const fetch = () => secondResponse;
  const second = resolveFromUrl({ ...options, fetch });
  finishFirst(Response.json({ ...payload, token: 'first' }));
  assert.equal((await first).token, 'first');

  const duplicate = resolveFromUrl({ ...options, fetch });
  finishSecond(Response.json({ ...payload, token: 'second' }));
  assert.deepEqual(await duplicate, await second);
  assert.equal((await second).token, 'second');
});
