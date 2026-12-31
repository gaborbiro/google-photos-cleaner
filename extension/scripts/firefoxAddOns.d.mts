export function signIn(apiKey: string, apiSecret: string, nowMs?: number): string;
export function submitToFirefoxAddOns(options: { apiKey: string; apiSecret: string; version: string; assetPath: string; sourcePath: string; releaseNotes?: string; checkOnly?: boolean;
  fetcher?: typeof fetch; wait?: (ms: number) => Promise<void> }): Promise<{ outcome: 'sent' | 'already' | 'unlisted' | 'checked'; warnings: string[] }>;
