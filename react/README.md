# softlink-web-react

For a local GitHub checkout, follow the build and archive installation instructions in the repository README.
Install matching versions of `softlink-web` and `softlink-web-react` with React 18 or 19.
In Next.js App Router, put the provider and hooks in Client Components.

## Configure once

Mount one provider above your routes. The consuming build tool supplies browser environment variables.
For Vite, place these values in the application's existing environment file.

```dotenv
VITE_SOFTLINK_BASE_URL=https://api.example.com
VITE_SOFTLINK_API_KEY=browser-visible-key
VITE_SOFTLINK_EVENTS_MODE=test
```

```tsx
import type { ReactNode } from 'react';
import { SoftLinkProvider } from 'softlink-web-react';

export function SoftLinkRoot({ children }: { children: ReactNode }) {
  const mode = import.meta.env.VITE_SOFTLINK_EVENTS_MODE ?? 'test';
  if (mode !== 'test' && mode !== 'live') throw Error('Invalid SoftLink mode');
  return (
    <SoftLinkProvider
      baseUrl={import.meta.env.VITE_SOFTLINK_BASE_URL}
      apiKey={import.meta.env.VITE_SOFTLINK_API_KEY}
      mode={mode}
    >
      {children}
    </SoftLinkProvider>
  );
}
```

Wrap your app with `<SoftLinkRoot><App /></SoftLinkRoot>` at its existing React root.
Restart Vite after editing the environment. Use a dedicated QA key. The API needs CORS
support for GET, POST, OPTIONS, X-API-Key and Content-Type.

Next.js clients can pass `process.env.NEXT_PUBLIC_SOFTLINK_BASE_URL` and
`process.env.NEXT_PUBLIC_SOFTLINK_API_KEY` explicitly. Browser variables are public.
For private credentials, mount the server adapter documented in the core README and use
`<SoftLinkProvider proxyUrl="/api/softlink" mode="test">`. Both configurations handle all SDK requests.

## Resolve and report

At the entry route, `useSoftLink()` returns the incoming resolution or `null`.
Map known screens to your router and validate params. A cookie alone never requests navigation.
A checkout component anywhere under the provider can report a confirmed purchase.

```tsx
import { useSoftLinkEvent } from 'softlink-web-react';

function Checkout() {
  const trigger = useSoftLinkEvent();

  async function pay() {
    const order = await completePurchase();
    void trigger({
      eventKey: 'PURCHASE',
      metadata: { amount: order.total, sku: order.sku },
    });
    showReceipt(order);
  }

  return <button onClick={pay}>Pay</button>;
}
```

Use a confirmed business action once per transaction. Effects can replay in development.
The SDK never automatically submits an event on mount. Each call returns a promise of a boolean.
Check your portal event schema and send numbers for numeric fields. Mode defaults to live and can be
overridden per event unless the proxy restricts it. A test trigger is excluded from live analytics and quota.

## Standalone hooks and state

Existing `useSoftLink({ baseUrl, apiKey })` calls remain valid. Without a provider, pass options to
each hook. Mounted hooks with matching connection, storage ID, fetch reference and timing settings share
a browser client. Keep a custom fetch function stable across renders. The client resolves the entry URL
and fetches configuration on initialization. The hooks require either options or a provider.

- `useSoftLinkState()` returns `ready`, `link`, `triggerType`, `retentionHours` and `attribution`. Hours are undefined
  until configuration succeeds and null for session retention. Attribution timestamps use Unix milliseconds.
- `useSoftLinkEvent()` returns a stable callback accepting `eventKey`, optional `metadata`, `linkToken`,
  `triggerType`, `sequence`, `lastEventKey` and `mode`. Use `triggerType: 'organic'` without a token to
  bypass automatic attribution.
- `useClearSoftLinkAttribution()` returns a function to explicitly clear remembered attribution.
  Sign-out preserves attribution by default, including across account changes on the same browser.

See the core README for timing settings, storage behavior and server configuration.
