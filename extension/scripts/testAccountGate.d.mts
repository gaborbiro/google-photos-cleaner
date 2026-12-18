export const STATUS_CONTEXT: string;
export function codeCommit(head: string, parent: string, subject: string, changedFiles: string[]): string;
export type CommitStatus = { context: string; state: string; description: string };
export function testAccountGate(statuses: CommitStatus[], skip: boolean, reason: string | undefined): { release: boolean; skipped?: boolean; message: string };
