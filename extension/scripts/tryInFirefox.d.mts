// Types for tryInFirefox.mjs, for its tests.
export const START_URL: string;
export const WEB_EXT: string;
export function webExtArgs(profileDir: string, sourceDir: string, firefoxPath: string): string[];
export function defaultProfilePath(iniText: string, firefoxDir: string): string | null;
export function usesProfile(command: string, profileDir: string): boolean;
export function processKind(command: string, profileDir: string): 'web-ext' | 'firefox' | null;
