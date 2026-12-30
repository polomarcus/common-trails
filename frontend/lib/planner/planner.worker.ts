import { httpRangeReader, NetworkStore } from '@/lib/planner/network-store';
import { answerRequest, type PlannerRequest } from '@/lib/planner/service';

let store: NetworkStore | null = null;

self.onmessage = async (event: MessageEvent<{ url: string } | { id: number; request: PlannerRequest }>) => {
  if ('url' in event.data) {
    store = new NetworkStore(httpRangeReader(event.data.url));
    return;
  }
  const { id, request } = event.data;
  const reply = store ? await answerRequest(store, request) : { ok: false, failure: 'unavailable' };
  self.postMessage({ id, reply });
};
