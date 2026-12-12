// A local build can pretend days have passed (`npm run build -- --days-ahead 1`, or `npm run try -- --days-ahead 1`),
// to see the app as users will tomorrow or next week: the scan out of date after a day, the trash queue checking for
// new photos first, a week's notes going away. Every one of the extension's own pages, workers and its service
// worker starts by moving `Date` forward ([pretendClockBanner]); the page script and content script, which run in
// Google Photos' tab, are left as they are, so Google's page keeps the real time. Release builds refuse it.
//
// What is saved while pretending carries the pretend times (a scan "finished tomorrow"). Going back to the real time
// leaves those in the future, which the app treats as not to be trusted (a scan from the future is out of date). So
// pretend in a browser of its own (`npm run try` in a worktree) and delete its data afterwards (`npm run try -- --forget`).

export const DAY_MS = 86_400_000;

/** The days ahead `--days-ahead <n>` asks for in [argv]: 0 without it; a whole number from 1 to 365 with it. */
export function parseDaysAhead(argv) {
  const at = argv.indexOf('--days-ahead');
  if (at === -1) return 0;
  const value = argv[at + 1];
  const days = Number(value);
  if (value === undefined || !/^\d+$/.test(value) || days < 1 || days > 365) {
    throw new Error(`--days-ahead needs a whole number of days from 1 to 365 (got ${value === undefined ? 'nothing' : value})`);
  }
  return days;
}

/**
 * Makes [scope]'s `Date` run [offsetMs] ahead: `Date.now()`, `new Date()` and `Date()`; a date built from a time or
 * text is that date, as always. Once per scope: a page whose bundles each start with it moves only once.
 * Self-contained, as [pretendClockBanner] puts its text at the top of each bundle.
 */
export function installPretendClock(scope, offsetMs) {
  const Real = scope.Date;
  if (typeof Real.pretendOffsetMs === 'number') return;
  const realNow = Real.now.bind(Real);
  function PretendDate(...args) {
    if (!new.target) return new PretendDate().toString();
    return Reflect.construct(Real, args.length === 0 ? [realNow() + offsetMs] : args, new.target);
  }
  PretendDate.prototype = Real.prototype;
  Object.setPrototypeOf(PretendDate, Real);
  Object.defineProperty(PretendDate, 'now', { value: () => realNow() + offsetMs, writable: true, configurable: true });
  Object.defineProperty(PretendDate, 'pretendOffsetMs', { value: offsetMs });
  Object.defineProperty(PretendDate, 'name', { value: 'Date' });
  scope.Date = PretendDate;
}

/** The text put first in each of the extension's own bundles: nothing for the real time. */
export function pretendClockBanner(days) {
  if (days === 0) return '';
  return `/* Local build pretending ${days} day(s) have passed (scripts/pretendClock.mjs). */ (${installPretendClock.toString()})(globalThis, ${days * DAY_MS});`;
}
