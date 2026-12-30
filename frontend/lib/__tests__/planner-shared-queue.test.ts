/** Requests shared between calls: order, pace, second try, and who may cancel what. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RecentMap, RetryLater, SharedQueue } from '@/lib/planner/shared-queue';

const nothing = () => {};

describe('SharedQueue', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('runs no more than `parallel` at once', async () => {
    const queue = new SharedQueue(2);
    let running = 0;
    let most = 0;
    const work = async () => {
      most = Math.max(most, ++running);
      await new Promise((done) => { setTimeout(done, 10); });
      running--;
    };
    const all = Promise.all([1, 2, 3, 4, 5].map(() => queue.add(work, nothing).wait()));
    await vi.runAllTimersAsync();
    await all;
    expect(most).toBe(2);
  });

  it('leaves the gap between two starts', async () => {
    const queue = new SharedQueue(4, 250);
    const starts: number[] = [];
    const from = Date.now();
    const all = Promise.all([1, 2, 3].map(() => queue.add(async () => { starts.push(Date.now() - from); }, nothing).wait()));
    await vi.runAllTimersAsync();
    await all;
    expect(starts).toEqual([0, 250, 500]);
  });

  it('tries once more after the pause asked, and holds the others meanwhile', async () => {
    const queue = new SharedQueue(1);
    const from = Date.now();
    const starts: [string, number][] = [];
    let tries = 0;
    const first = queue.add(async () => {
      starts.push(['first', Date.now() - from]);
      if (++tries === 1) throw new RetryLater(5000);
      return 'ok';
    }, nothing).wait();
    const second = queue.add(async () => { starts.push(['second', Date.now() - from]); }, nothing).wait();
    await vi.runAllTimersAsync();
    expect(await first).toBe('ok');
    await second;
    expect(starts).toEqual([['first', 0], ['first', 5000], ['second', 5000]]);
  });

  it('gives up after the second try', async () => {
    const queue = new SharedQueue(1);
    const work = vi.fn(async () => { throw new RetryLater(10); });
    const onEnd = vi.fn();
    const result = queue.add(work, onEnd).wait().catch((e: Error) => e.message);
    await vi.runAllTimersAsync();
    expect(await result).toBe('retry later');
    expect(work).toHaveBeenCalledTimes(2);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('cancels for the caller that asked, not for the one still waiting', async () => {
    const queue = new SharedQueue(1);
    const job = queue.add(async () => {
      await new Promise((done) => { setTimeout(done, 100); });
      return 'answer';
    }, nothing);
    const controller = new AbortController();
    const cancelled = job.wait(controller.signal).catch((e: Error) => e.message);
    const waiting = job.wait();
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    expect(await cancelled).toBe('aborted'); // at once, without the answer
    await vi.runAllTimersAsync();
    expect(await waiting).toBe('answer');
  });

  it('never sends a request nobody waits for any more', async () => {
    const queue = new SharedQueue(1);
    const busy = queue.add(() => new Promise<void>((done) => { setTimeout(done, 100); }), nothing).wait();
    const work = vi.fn(async () => 'late');
    const onEnd = vi.fn();
    const controller = new AbortController();
    const cancelled = queue.add(work, onEnd).wait(controller.signal).catch(() => 'left');
    controller.abort();
    await vi.runAllTimersAsync();
    await busy;
    expect(await cancelled).toBe('left');
    expect(work).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});

describe('RecentMap', () => {
  it('forgets the oldest entries beyond its size', () => {
    const map = new RecentMap<string, number>(2);
    map.set('a', 1).set('b', 2).set('a', 3).set('c', 4);
    expect([...map]).toEqual([['a', 3], ['c', 4]]);
  });
});
