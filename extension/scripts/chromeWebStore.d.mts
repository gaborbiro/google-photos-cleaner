export function submitToChromeWebStore(options: { publisherId: string; extensionId: string; version: string; assetPath: string; accessToken: string;
  publishType?: 'DEFAULT_PUBLISH' | 'STAGED_PUBLISH'; checkOnly?: boolean; fetcher?: typeof fetch; wait?: (ms: number) => Promise<void> }): Promise<{ state: string; warnings: string[]; alreadySubmitted: boolean }>;
export function tagStoreSubmission(options: { repository: string; version: string; token: string; prefix?: 'store' | 'edge' | 'firefox'; fetcher?: typeof fetch }): Promise<{ tag: string; commit: string; created: boolean }>;
export function tagSent(options: Parameters<typeof tagStoreSubmission>[0]): ReturnType<typeof tagStoreSubmission>;
export function sentToStore(options: { repository: string; version: string; token: string; prefix: 'store' | 'edge' | 'firefox'; fetcher?: typeof fetch }): Promise<boolean>;
