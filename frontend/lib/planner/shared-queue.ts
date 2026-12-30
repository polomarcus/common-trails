/**
 * Requests to a public service, shared by every call that needs their answer:
 * the whole line and its proposals ask for the same places at the same time,
 * and each edit cancels the calls before it.
 *
 * Cancelling a call never cancels a request for the others: a request that has
 * left is left to finish (its answer goes to the cache), and one still in the
 * queue is dropped only when nobody waits for it any more.
 */

/** Thrown by `work` to be run once more, after a pause of the whole queue. */
export class RetryLater extends Error {
  constructor(readonly pauseMs: number) {
    super('retry later');
  }
}

export interface SharedJob<T> {
  /** The answer, or a rejection as soon as `signal` says stop. */
  wait(signal?: AbortSignal): Promise<T>;
}

interface Entry {
  waiting: number;
  retried: boolean;
  run: () => Promise<void>;
  drop: (error: Error) => void;
}

export class SharedQueue {
  private entries: Entry[] = [];
  private running = 0;
  private nextAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** `parallel` requests at once at most, leaving at least `gapMs` apart. */
  constructor(private readonly parallel: number, private readonly gapMs = 0) {}

  /** `onEnd`: the job is over, answered, failed or dropped. Call `wait` right away. */
  add<T>(work: () => Promise<T>, onEnd: () => void): SharedJob<T> {
    let resolve: (value: T) => void;
    let reject: (error: unknown) => void;
    const result = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    result.catch(() => {}); // every caller may have left
    const entry: Entry = {
      waiting: 0,
      retried: false,
      run: async () => {
        try {
          const value = await work();
          onEnd();
          resolve(value);
        } catch (error) {
          if (error instanceof RetryLater && !entry.retried) {
            entry.retried = true;
            this.nextAt = Math.max(this.nextAt, Date.now() + error.pauseMs);
            this.entries.unshift(entry);
            return;
          }
          entry.drop(error as Error);
        }
      },
      drop: (error) => { onEnd(); reject(error); },
    };
    this.entries.push(entry);
    queueMicrotask(() => this.pump());
    return {
      wait: async (signal) => {
        if (signal?.aborted) throw new Error('aborted');
        entry.waiting++;
        try {
          return await abortable(result, signal);
        } finally {
          entry.waiting--;
        }
      },
    };
  }

  private pump(): void {
    while (this.entries.length && this.running < this.parallel) {
      if (!this.entries[0].waiting) {
        this.entries.shift()!.drop(new Error('nobody waits'));
        continue;
      }
      const wait = this.nextAt - Date.now();
      if (wait > 0) {
        this.timer ??= setTimeout(() => { this.timer = null; this.pump(); }, wait);
        return;
      }
      this.nextAt = Date.now() + this.gapMs;
      this.running++;
      void this.entries.shift()!.run().finally(() => { this.running--; this.pump(); });
    }
  }
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('aborted'));
    signal.addEventListener('abort', stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** `fetch` that gives up after `timeoutMs`, body included. */
export async function fetchWithin<T>(
  timeoutMs: number, url: string, init: RequestInit, read: (response: Response) => Promise<T>,
): Promise<T> {
  const request = new AbortController();
  const timer = setTimeout(() => request.abort(), timeoutMs);
  try {
    return await read(await fetch(url, { credentials: 'omit', ...init, signal: request.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/** Keeps the last `size` entries. */
export class RecentMap<K, V> extends Map<K, V> {
  constructor(private readonly max: number) {
    super();
  }

  set(key: K, value: V): this {
    super.delete(key);
    super.set(key, value);
    // `max` is not there yet while Map's own constructor runs.
    if (this.max && this.size > this.max) super.delete(this.keys().next().value as K);
    return this;
  }
}
