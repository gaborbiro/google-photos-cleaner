import { describe, expect, it, vi } from 'vitest';
import { hastenResults, workerTicks, type GpuCalls } from '../../src/app/ai/promptResults';

/** A graphics card whose results arrive when the test says, with the timer's ticks run by hand. */
function firefoxCard() {
  const waiting: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const lose: (() => void)[] = [];
  const devices: { queue: { submit: ReturnType<typeof vi.fn> } }[] = [];
  const calls: GpuCalls = {
    adapter: {
      requestDevice: async () => {
        const device = { queue: { submit: vi.fn() }, lost: new Promise<void>((resolve) => { lose.push(resolve); }) };
        devices.push(device);
        return device;
      },
    },
    buffer: { mapAsync: () => new Promise<void>((resolve, reject) => { waiting.push({ resolve, reject }); }) },
  };
  const ticks: (() => void)[] = [];
  hastenResults(calls, (then) => { ticks.push(then); });
  const tick = () => { ticks.shift()!(); };
  return { calls, devices, waiting, lose, ticks, tick };
}

describe('results from the graphics card in Firefox, which looks for them only every 100 ms', () => {
  it('hands in empty work while a result is awaited, and stops once it is there', async () => {
    const card = firefoxCard();
    await card.calls.adapter.requestDevice();
    const { submit } = card.devices[0]!.queue;
    expect(card.ticks).toHaveLength(0);

    const result = card.calls.buffer.mapAsync();
    card.tick();
    card.tick();
    expect(submit.mock.calls).toEqual([[[]], [[]]]);

    card.waiting[0]!.resolve();
    await result;
    card.tick();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(card.ticks).toHaveLength(0);
  });

  it('several results at once share one timer, until the last is there', async () => {
    const card = firefoxCard();
    await card.calls.adapter.requestDevice();
    const results = [card.calls.buffer.mapAsync(), card.calls.buffer.mapAsync()];
    expect(card.ticks).toHaveLength(1);
    card.waiting[0]!.resolve();
    await results[0];
    card.tick();
    expect(card.devices[0]!.queue.submit).toHaveBeenCalledOnce();
    card.waiting[1]!.resolve();
    await results[1];
    card.tick();
    expect(card.ticks).toHaveLength(0);
  });

  it('a failed result still fails for the caller, and stops the timer', async () => {
    const card = firefoxCard();
    await card.calls.adapter.requestDevice();
    const result = card.calls.buffer.mapAsync();
    card.waiting[0]!.reject(new Error('device lost'));
    await expect(result).rejects.toThrow('device lost');
    card.tick();
    expect(card.ticks).toHaveLength(0);
  });

  it('leaves a lost card alone and carries on with its replacement', async () => {
    const card = firefoxCard();
    await card.calls.adapter.requestDevice();
    card.lose[0]!();
    await card.calls.adapter.requestDevice();
    void card.calls.buffer.mapAsync();
    card.tick();
    expect(card.devices[0]!.queue.submit).not.toHaveBeenCalled();
    expect(card.devices[1]!.queue.submit).toHaveBeenCalledOnce();
  });

  it('ticks once per request, from the worker', () => {
    const worker: Pick<Worker, 'postMessage' | 'onmessage'> = { postMessage: vi.fn(), onmessage: null };
    const nextTick = workerTicks(worker);
    const then = vi.fn();
    nextTick(then);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect(then).not.toHaveBeenCalled();
    const answer = () => worker.onmessage!.call({} as Worker, {} as MessageEvent);
    answer();
    answer();
    expect(then).toHaveBeenCalledOnce();
  });
});
