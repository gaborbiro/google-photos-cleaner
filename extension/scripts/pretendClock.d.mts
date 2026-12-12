// Types for pretendClock.mjs, for its tests.
export const DAY_MS: number;
export function parseDaysAhead(argv: string[]): number;
export function installPretendClock(scope: { Date: DateConstructor }, offsetMs: number): void;
export function pretendClockBanner(days: number): string;
