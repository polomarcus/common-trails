import { mergeLegs, moveBetween, proposeLegs, snapToTrace } from '@/lib/planner/routing';
import { NetworkStore, TooFarError } from '@/lib/planner/network-store';
import type { Leg, LngLat, PlannerSport } from '@/lib/planner/types';

/** What the drawing tool asks. Runs in a worker: a long search must not freeze the map. */
export type PlannerRequest = { sport: PlannerSport } & (
  | { op: 'snap'; point: LngLat; reach: number }
  | { op: 'propose'; from: LngLat; to: LngLat; count: number; avoid: LngLat[][] }
  | { op: 'move'; before: Leg | null; after: Leg | null; via: LngLat }
  | { op: 'merge'; before: Leg; after: Leg }
);

export interface PlannerAnswers {
  snap: LngLat | null;
  propose: Leg[];
  move: [Leg | null, Leg | null];
  merge: Leg;
}

/** `too-far`: split the way with a point. `unavailable`: no network to follow (offline, not published). */
export type PlannerFailure = 'too-far' | 'unavailable';

export type PlannerReply<Op extends keyof PlannerAnswers = keyof PlannerAnswers> =
  | { ok: true; answer: PlannerAnswers[Op] }
  | { ok: false; failure: PlannerFailure };

const ends = (leg: Leg | null): LngLat[] => (leg ? [leg.line[0], leg.line[leg.line.length - 1]] : []);

export async function answerRequest(store: NetworkStore, request: PlannerRequest): Promise<PlannerReply> {
  try {
    const { sport } = request;
    switch (request.op) {
      case 'snap': {
        const graph = await store.graphFor([request.point], sport);
        return { ok: true, answer: snapToTrace(graph, request.point, request.reach) };
      }
      case 'propose': {
        const graph = await store.graphFor([request.from, request.to], sport);
        return { ok: true, answer: proposeLegs(graph, request.from, request.to, request.count, request.avoid) };
      }
      case 'move': {
        const { before, after, via } = request;
        const graph = await store.graphFor([...ends(before).slice(0, 1), via, ...ends(after).slice(1)], sport);
        return { ok: true, answer: moveBetween(graph, before, after, via) };
      }
      case 'merge': {
        const { before, after } = request;
        const graph = await store.graphFor([ends(before)[0], ends(before)[1], ends(after)[1]], sport);
        return { ok: true, answer: mergeLegs(graph, before, after) };
      }
    }
  } catch (error) {
    if (error instanceof TooFarError) return { ok: false, failure: 'too-far' };
    console.warn('[planner]', error);
    return { ok: false, failure: 'unavailable' };
  }
}
