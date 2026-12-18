# softlink-web

Resolve links, remember attribution and send portal-defined events. The core is an ESM package with TypeScript declarations and no runtime dependencies. The host app decides where to navigate.

| Package | Use |
| --- | --- |
| `softlink-web` | Browser client, explicit resolution and event functions |
| `softlink-web/server` | Optional server-only handlers included with the core |
| `softlink-web-react` | Optional provider and hooks for React 18/19 and Next.js |

## Review a GitHub checkout locally

Use Node.js 20.19+ or 22.12+ for the review workflow. Replace the Git URL with the team's
repository URL. Use the same checkout for both packages. No npm publication or example
project is needed.

```sh
git clone <repository-url> SL-Web-Package
cd SL-Web-Package
npm ci
npm run typecheck
npm test
npm pack
cd react
npm pack --pack-destination ..
cd ..
```

The tests pack both SDKs, install them together in a temporary consumer, type-check the
public APIs and run resolver, transport, storage, proxy, SSR and React lifecycle tests.
They use simulated responses, require no credentials and send no SoftLink events.

In an existing React or Next.js project, install both archives in one command. The following
assumes the application and SDK checkout are sibling directories. Adjust the paths to suit.

```sh
npm install ../SL-Web-Package/softlink-web-0.2.0.tgz ../SL-Web-Package/softlink-web-react-0.2.0.tgz
npm ls softlink-web softlink-web-react
```

Repack and reinstall after SDK changes. Restart the application's dev server. A local archive
path in a consumer manifest depends on the checkout location. Keep those changes local for review.
For non-React clients install just the core archive.

See [React setup](react/README.md) or [Next.js setup](#nextjs-app-router). The [manual test checklist](#manual-integration-checks)
works with either integration. Browser builds expose any credentials passed to them.
Use a dedicated QA app or keep the key in a server route.

## Resolve a link

```ts
import { resolveFromUrl } from 'softlink-web';

const result = await resolveFromUrl({
  baseUrl: 'https://api.example.com',
  apiKey: browserApiKey,
});

if (result?.screen === 'product' && typeof result.params.id === 'string') {
  const route = `/products/${encodeURIComponent(result.params.id)}`;
  // Hand route to your app's router.
}
```

Call `resolveFromUrl` after the page mounts. It reads `sl_token` from the query string and removes it with `history.replaceState`, preserving the history state, other query parameters, and fragment. Calls made while the same URL resolution is pending share the request. After it settles, the cleaned URL has no token to consume. During server rendering, the function returns `null`.

`resolveToken({ baseUrl, apiKey, token })` accepts an explicit token and works wherever Fetch is available. Both functions return `Promise<SoftLinkResult | null>`. A successful result contains `screen`, `params`, `token`, and `linkType` (`static` or `dynamic`). Missing, invalid, expired, or inaccessible links and request failures return `null`. The default timeout is 10 seconds, including response parsing. `timeoutMs` and `fetch` can be supplied in the options. `resetResolutionState()` clears the shared in-flight lookup without cancelling the request already in progress.

The resolver sends `GET /api/links/token/:token?platform=web` with `X-API-Key`. Browser code exposes any key it uses. SoftLink's existing app key also authorizes other endpoints. For private credentials, use the server adapter below. Direct cross-origin integration requires the API to allow the site origin, content type and X-API-Key header.

## Events and attribution

The browser client owns the config, resolution and event requests. Create one client per application
and call `listen()` once on mount. Call its cleanup function on teardown. The React provider handles this
lifecycle automatically.

```ts
import { createSoftLinkClient } from 'softlink-web';

const client = createSoftLinkClient({
  baseUrl: 'https://api.example.com',
  apiKey: browserApiKey,
  mode: 'test',
});
const stop = client.listen();
await client.init(); // joins initialization already in progress
const { link } = client.getSnapshot();

// After the business action succeeds
void client.triggerEvent({ eventKey: 'PURCHASE', metadata: { amount: 49.99 } });
```

The client accepts either `baseUrl` and `apiKey` or `proxyUrl`. Pass environment values from the
host build system. No consumer fetch code is required. The default request timeout is 10 seconds.
`client.subscribe(listener)` returns an unsubscribe function. Use `client.clearAttribution()` to forget
a link explicitly. The browser client returns false for events during SSR.

For explicit control, `getSdkConfig(connection)` reads GET /api/sdk/config and returns the retention
setting or null on failure. `triggerEvent({ ...connection, eventKey, metadata, linkToken, triggerType,
sequence, lastEventKey, mode })` sends a single POST /api/events/trigger with platform web.
Only `eventKey` and connection settings are required. These low-level functions do not initialize
a client or retrieve cookies. Use portal field names and actual numbers for numeric aggregates.
The default mode is live. Test mode excludes events from live analytics and quota on supporting servers.
A successful 2xx response including 200 or 201 means accepted for processing. HTTP failures, timeouts
and network failures resolve false. Events are never retried.

### Browser lifecycle

- A pending URL token is saved in session storage before URL cleanup for up to five minutes.
  An interrupted request can repeat a backend web_open activity. Completed requests clear pending state.
- Only successful resolution replaces the previous attribution. The current page uses inorganic attribution.
  A later page using a remembered token sends indirect-inorganic. With no token the backend infers organic.
  A caller-supplied token takes precedence. Restoring a cookie never initiates navigation.
- An application-scoped first-party cookie stores the token, original resolution time and expiry.
  It is host-only, SameSite=Lax, Secure on HTTPS and readable by browser scripts. Supply an explicit
  unique `storageId` when multiple apps use the same proxy URL. Direct connections also scope storage to the API key. Rotating it starts a new scope. The API key is never written to storage.
- Null retention selects a browser session cookie, which can span tabs and browser session restores.
  Numeric hours select a persistent cookie. Clearing Web Storage or signing out preserves attribution.
  Account switches may therefore share campaign attribution. Browser data deletion or cookie restrictions
  can prevent persistence. If storage is blocked the client uses memory. Mount after obtaining any required
  consent and clear attribution before unmounting if consent is withdrawn.
- Every page initialization fetches configuration. Activity after 15 idle minutes
  (`configRefreshAfterInactivityMs`) or one hour since a successful check (`configMaxAgeMs`) refreshes
  it. Concurrent requests share one refresh. An event waits for pending initialization or revalidation.
  Expiry always uses the original resolution time plus updated hours. Expired records cannot be recovered.
  Failure preserves the last known expiry and uses session retention for a new link with no known policy.
  A failed check backs off for 30 seconds or until reconnection.

## Optional server proxy

Mount the Express middleware after a bounded JSON parser. The configured origin is the public site origin.
Keep private credentials in the server environment.

```js
import express from 'express';
import { createSoftLinkProxy } from 'softlink-web/server';

const app = express();
app.use('/api/softlink', express.json({ limit: '32kb' }), createSoftLinkProxy({
  apiKey: process.env.SOFTLINK_API_KEY,
  baseUrl: process.env.SOFTLINK_BASE_URL,
  origin: 'https://shop.example.com',
  mode: 'test',
  allowedEvents: ['PURCHASE', 'SIGNUP'],
}));
```

For a Fetch API server, `createSoftLinkHandler(options)` returns a Request to Response handler.
Its default prefix is `/api/softlink`. Mount GET /config, GET /resolve/:token and POST /events
beneath that prefix. In the browser pass `{ proxyUrl: '/api/softlink', mode: 'test' }`.
The proxy validates browser POST origin, JSON shape and size, fixes the upstream routes and supplies
the API key. The optional server mode rejects conflicting requests. Add application-specific rate
limits and authorization. Client-submitted purchase data should never authorize fulfillment.

## Next.js App Router

Put the private settings in the consuming project's `.env.local`. Restart Next.js after changes.

```dotenv
SOFTLINK_BASE_URL=http://localhost:3001
SOFTLINK_API_KEY=replace-with-your-test-app-key
APP_ORIGIN=http://localhost:3000
```

Set APP_ORIGIN to the exact scheme, hostname and port of the Next.js site. For example, use
port 3002 if another app occupies 3000. Never prefix the private key with NEXT_PUBLIC_.

Create `app/api/softlink/[...path]/route.ts`. Constructing the handler per request lets the
server read credentials at runtime. This example restricts submissions to test purchases.

```ts
import { createSoftLinkHandler } from 'softlink-web/server';

export async function GET(request: Request) {
  const { SOFTLINK_BASE_URL, SOFTLINK_API_KEY, APP_ORIGIN } = process.env;
  if (!SOFTLINK_BASE_URL || !SOFTLINK_API_KEY || !APP_ORIGIN) {
    return new Response('Missing SoftLink server settings', { status: 503 });
  }
  return createSoftLinkHandler({
    baseUrl: SOFTLINK_BASE_URL,
    apiKey: SOFTLINK_API_KEY,
    origin: APP_ORIGIN,
    mode: 'test',
    allowedEvents: ['PURCHASE'],
  })(request);
}

export const POST = GET;
```

Create `app/softlink.tsx` and wrap the children inside the body of `app/layout.tsx` with
`<SoftLinkRoot>{children}</SoftLinkRoot>`. The provider stays mounted across client-side
navigation. Adapt the screen mapping to an existing product route. Check access on the server
for protected pages.

```tsx
'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { SoftLinkProvider, useSoftLink } from 'softlink-web-react';

function Entry() {
  const router = useRouter();
  const link = useSoftLink();
  useEffect(() => {
    const id = link?.params.productId;
    if (link?.screen === 'PRODUCT_DETAIL' && typeof id === 'string' && /^[0-9]+$/.test(id)) {
      router.replace('/products/' + id);
    }
  }, [link, router]);
  return null;
}

export function SoftLinkRoot({ children }: { children: ReactNode }) {
  return (
    <SoftLinkProvider proxyUrl="/api/softlink" storageId="next-qa" mode="test">
      <Entry />
      {children}
    </SoftLinkProvider>
  );
}
```

## Manual integration checks

In the portal, enable Events and create an active PURCHASE event for the same app with
Number field amount and String field product_id. Create an active PRODUCT_DETAIL link
with parameters `{"productId":"12"}`. Start with 24-hour retention. Use a test-enabled
backend. Link resolution itself can still register a web open.

Render this component under either provider on the test page and product destination.

```tsx
'use client';

import { useState } from 'react';
import { useSoftLinkEvent, useSoftLinkState, useClearSoftLinkAttribution } from 'softlink-web-react';

export function CheckSoftLink() {
  const { ready, triggerType, retentionHours } = useSoftLinkState();
  const send = useSoftLinkEvent();
  const clear = useClearSoftLinkAttribution();
  const [status, setStatus] = useState('');
  async function submit() {
    setStatus('Sending');
    const accepted = await send({
      eventKey: 'PURCHASE', mode: 'test', metadata: { amount: 49.99, product_id: '12' },
    });
    setStatus(accepted ? 'Accepted' : 'Failed');
  }
  return <>
    <p>{triggerType} · retention hours {String(retentionHours)} · {status}</p>
    <button type="button" disabled={!ready || status === 'Sending'} onClick={submit}>Test purchase</button>
    <button type="button" onClick={clear}>Clear attribution</button>
  </>;
}
```

1. Open the app in a fresh session. Inspect Network for a configuration response containing
   `link_token_retention_hours`. A proxy request should carry no browser-visible app key.
2. Click Test purchase. Check Test analytics for an organic trigger after queue processing.
3. Open the entry page with `?sl_token=YOUR_TOKEN`. Verify URL cleanup, valid screen mapping
   and inorganic attribution. Trigger a second purchase. Confirm the link token and numeric amount.
4. Reload without a URL token. Check indirect-inorganic attribution and verify that the SDK
   does not navigate based on the cookie. Change retention to 12 hours and reload. The new
   expiry should be 12 hours from original resolution.
5. Clear attribution and confirm the next purchase is organic. Check that Test triggers do
   not increase Live counts. A failed trigger must leave the primary business action intact.

## Review limitations

Attribution follows the browser profile and can span accounts. The SDK cannot guarantee
exactly-once tracking across interrupted page loads. Call event tracking once per confirmed
action. If the API is unavailable the client can temporarily use a previously valid retention
policy. Browsers can evict cookies or restore session cookies. Events and metadata are
client-supplied and should be verified separately for financial or authorization decisions.
