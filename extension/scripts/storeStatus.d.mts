export interface StoreRecord {
  live: string | null;
  liveSince: string | null;
  review: { version: string; state: string } | null;
  problems: string[];
}
export interface StatusRecord { stores: { chrome: StoreRecord; edge: StoreRecord; firefox: StoreRecord } }
export function checkStores(options: { previous?: StatusRecord | null; now?: Date; fetcher?: typeof fetch; log?: (text: string) => void;
  credentials?: { chromeToken?: string; publisherId?: string; extensionId?: string; firefoxKey?: string; firefoxSecret?: string } }): Promise<StatusRecord>;
export function statusBranch(options: { repository: string; token: string; fetcher?: typeof fetch }): {
  read: () => Promise<StatusRecord | null>; write: (record: StatusRecord) => Promise<void> };
