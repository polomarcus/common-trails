import type { PlannerAnswers, PlannerReply, PlannerRequest } from '@/lib/planner/service';

/** Asks the engine. Never throws: a failure is an answer (see `PlannerFailure`). */
export type AskPlanner = <R extends PlannerRequest>(request: R) => Promise<PlannerReply<R['op'] & keyof PlannerAnswers>>;

export interface PlannerClient {
  ask: AskPlanner;
  close: () => void;
}

/** Starts the engine in a worker. `url`: the network file, null when there is none. */
export function startPlanner(url: string | null): PlannerClient {
  const waiting = new Map<number, (reply: PlannerReply) => void>();
  let worker: Worker | null = null;
  let closed = !url;
  let id = 0;
  const giveUp = () => {
    worker?.terminate();
    worker = null; // the next question starts another one
    for (const resolve of waiting.values()) resolve({ ok: false, failure: 'unavailable' });
    waiting.clear();
  };
  const start = () => {
    const started = new Worker(new URL('./planner.worker.ts', import.meta.url), { type: 'module' });
    started.onmessage = (event: MessageEvent<{ id: number; reply: PlannerReply }>) => {
      waiting.get(event.data.id)?.(event.data.reply);
      waiting.delete(event.data.id);
    };
    started.onerror = (event) => { console.error('[planner] worker failed:', event.message); giveUp(); };
    started.postMessage({ url });
    return started;
  };
  const ask = (request: PlannerRequest) => new Promise<PlannerReply>((resolve) => {
    if (closed) { resolve({ ok: false, failure: 'unavailable' }); return; }
    waiting.set(++id, resolve);
    try {
      worker ??= start();
      worker.postMessage({ id, request });
    } catch (error) {
      console.error('[planner] no worker:', error);
      giveUp();
    }
  });
  return { ask: ask as AskPlanner, close: () => { closed = true; giveUp(); } };
}
