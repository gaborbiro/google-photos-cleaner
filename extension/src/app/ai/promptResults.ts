// Firefox looks for finished work on the graphics card only every 100 ms, so each wait for a result takes 100 ms or a
// multiple of it, however soon the card is done (measured in Firefox 162 on Windows, 2026-12-23: a trivial result took
// 100 ms, Chrome's 2.4 ms). A photo needs several such waits. Anything handed to the card's queue makes Firefox look
// straight away, an empty list of work included: so while a result is awaited, an empty list goes in every ms or two.
// Only Firefox's build does this (embedder.ts); Chrome says at once when the card is done.

interface GpuQueue { submit(work: never[]): void }
interface GpuDevice { queue: GpuQueue; lost: Promise<unknown> }
/** GPUAdapter.prototype and GPUBuffer.prototype: the two calls this wraps. */
export interface GpuCalls {
  adapter: { requestDevice(...args: unknown[]): Promise<GpuDevice> };
  buffer: { mapAsync(...args: unknown[]): Promise<unknown> };
}

/** Calls back once, a moment after each call to it. */
export type NextTick = (then: () => void) => void;

/** Wraps [calls], for every device created from now on. */
export function hastenResults(calls: GpuCalls, nextTick: NextTick): void {
  const queues = new Set<GpuQueue>();
  let awaited = 0;
  let ticking = false;
  const tick = (): void => {
    ticking = false;
    if (awaited === 0) return;
    for (const queue of queues) queue.submit([]);
    schedule();
  };
  const schedule = (): void => {
    if (ticking) return;
    ticking = true;
    nextTick(tick);
  };

  const { requestDevice } = calls.adapter;
  calls.adapter.requestDevice = async function (...args) {
    const device = await requestDevice.apply(this, args);
    queues.add(device.queue);
    void device.lost.then(() => queues.delete(device.queue));
    return device;
  };
  const { mapAsync } = calls.buffer;
  calls.buffer.mapAsync = function (...args) {
    const result = mapAsync.apply(this, args);
    awaited++;
    const arrived = (): void => { awaited--; };
    result.then(arrived, arrived); // a failure is the caller's to handle, on the promise it gets
    schedule();
    return result;
  };
}

/** Ticks from a worker: Firefox slows a background tab's own timers, and the engine's tab is one. */
export function workerTicks(worker: Pick<Worker, 'postMessage' | 'onmessage'>): NextTick {
  let next: (() => void) | null = null;
  worker.onmessage = () => {
    const then = next;
    next = null;
    then?.();
  };
  return (then) => {
    next = then;
    worker.postMessage(null);
  };
}
