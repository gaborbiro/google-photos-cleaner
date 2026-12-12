// Types for tryInBrowser.mjs, for its tests.
export const START_URL: string;
export const MAIN: string;
export function parseTryArgs(argv: string[]): { from: string; empty: boolean; forget: boolean; daysAhead: number };
export function browserArgs(dataDir: string, extensionDir: string): string[];
export function copied(path: string): boolean;
export function usesDataDir(command: string, dataDir: string): boolean;
