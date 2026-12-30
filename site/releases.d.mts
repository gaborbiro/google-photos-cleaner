export interface Job { name: string; status: string; conclusion: string | null; completed_at: string | null; html_url: string; steps?: { name: string; conclusion: string | null }[] }
export interface Run { id: number; status: string; conclusion: string | null; html_url: string }
export interface Facts {
  release: string; refs: string[]; run: Run | null; jobs: Job[];
  status: { stores: Record<string, { live: string | null; liveSince: string | null; review: { version: string; state: string } | null; problems: string[] }> } | null;
  checkedAt: string | null; ahead: number; marked: boolean;
}
export interface StoreView { name: string; live: string; state: string; version: string | null; steps: { name: string; text: string; look: string }[]; notes: string[]; links: { text: string; url: string }[] }
export const REPOSITORY: string;
export const STORES: { id: string; name: string; tag: string; job: string; dashboard: string }[];
export function compareVersions(a: string, b: string): number;
export function lastSent(refs: string[], prefix: string): string | null;
export function dashboard(facts: Facts, now: Date, date: (iso: string) => string): {
  title: string; bad: boolean; detail?: string; url?: string; stores: StoreView[]; next: string[]; checked: string; stale: boolean };
export function readFacts(fetcher?: typeof fetch): Promise<Facts>;
