// Answers each message a moment later: the timer behind promptResults.ts, in a worker because Firefox slows the
// timers of a background tab but not a worker's.

const TICK_MS = 1;

self.onmessage = () => { setTimeout(() => self.postMessage(null), TICK_MS); };
