import type { ReactElement, ReactNode } from 'react';
import type { SoftLinkClientOptions, SoftLinkResult, SoftLinkEvent, SoftLinkState } from 'softlink-web';

export type SoftLinkProviderProps = SoftLinkClientOptions & { children?: ReactNode };
export declare function SoftLinkProvider(props: SoftLinkProviderProps): ReactElement;
export declare function useSoftLink(options?: SoftLinkClientOptions): SoftLinkResult | null;
export declare function useSoftLinkState(options?: SoftLinkClientOptions): SoftLinkState;
export declare function useSoftLinkEvent(options?: SoftLinkClientOptions): (event: SoftLinkEvent) => Promise<boolean>;
export declare function useClearSoftLinkAttribution(options?: SoftLinkClientOptions): () => void;
