export function submitToEdgeAddOns(options: { productId: string; clientId: string; apiKey: string; version: string; assetPath: string; notes?: string; checkOnly?: boolean;
  fetcher?: typeof fetch; wait?: (ms: number) => Promise<void> }): Promise<{ message: string }>;
export function sentToEdge(options: { repository: string; version: string; token: string; fetcher?: typeof fetch }): Promise<boolean>;
