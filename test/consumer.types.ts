import { createElement } from 'react';
import { SoftLinkProvider, useSoftLinkEvent, useSoftLink, useSoftLinkState } from 'softlink-web-react';
import { createSoftLinkHandler } from 'softlink-web/server';
import { createSoftLinkClient, type SoftLinkOptions } from 'softlink-web';

declare const direct: SoftLinkOptions;
const proxy = { proxyUrl: '/api/softlink' };
createElement(SoftLinkProvider, { ...proxy, mode: 'test' });
createElement(SoftLinkProvider, direct);
createSoftLinkHandler({ ...direct, origin: 'https://shop.example' });
createSoftLinkClient(proxy).clearAttribution();

export function useExample() {
  const link = useSoftLink(direct);
  const state = useSoftLinkState();
  const send = useSoftLinkEvent();
  const trigger = () => send({ eventKey: 'PURCHASE', metadata: { amount: 1 }, mode: 'test' });
  // @ts-expect-error Unknown modes must be rejected
  const invalid = () => send({ eventKey: 'PURCHASE', mode: 'staging' });
  // @ts-expect-error Browser credentials and a proxy are mutually exclusive
  createSoftLinkClient({ ...direct, ...proxy });
  return { link, state, trigger, invalid };
}
