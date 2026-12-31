// The release workflow (.github/workflows/submit-to-chrome-web-store.yml): no store is sent anything until every store's
// check has passed, and a check submits nothing.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../.github/workflows/submit-to-chrome-web-store.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const STORES = ['chrome', 'edge', 'firefox'];
/** One job's text, from its name to the next job's. */
const job = (name: string) => {
  const text = workflow.split(/\n(?= {2}[a-z-]+:\n)/).find((part) => part.startsWith(`  ${name}:\n`));
  if (!text) throw new Error(`There is no job ${name}.`);
  return text;
};

it.each(STORES)('sends to %s only after the check of every store', (store) => {
  const submit = job(`submit-${store}`);
  expect(submit).toContain('needs: [prepare, build, check-chrome, check-edge, check-firefox]');
  // `!cancelled()` alone would run it after a failed check too.
  expect(submit).toContain("!contains(needs.*.result, 'failure') && !contains(needs.*.result, 'cancelled')");
  expect(submit).toContain("CHECK_ONLY: 'false'");
});

it.each(STORES)('checks %s with the very steps that send, stopped before submitting', (store) => {
  const check = job(`check-${store}`);
  expect(check).toContain("CHECK_ONLY: 'true'");
  expect(check).toContain('contents: read');
  expect(check).toContain(`steps: &${store}-steps\n`);
  expect(job(`submit-${store}`)).toContain(`steps: *${store}-steps`);
});

it('has a choice that sends the last release again, making no version and needing no new check', () => {
  const prefix = 'the last release again';
  expect(workflow).toMatch(new RegExp(`^ {10}- ${prefix}`, 'm'));
  const prepare = job('prepare');
  expect(prepare).toContain(`if: startsWith(inputs.release, '${prefix}')`);
  expect(prepare.split(`if: \${{ !startsWith(inputs.release, '${prefix}') }}`)).toHaveLength(3);
});
