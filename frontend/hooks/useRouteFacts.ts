'use client';

import { useEffect, useMemo, useState } from 'react';
import { planLine, type Plan } from '@/lib/planner/plan';
import { fetchFacts, type LineFacts } from '@/lib/planner/route-facts';
import type { LngLat } from '@/lib/planner/types';

/** `undefined` while they are being looked up. */
export interface RouteFactsState {
  whole: LineFacts | undefined;
  /** One per proposal of `plan.choice`. */
  options: (LineFacts | undefined)[];
}

/** Editing goes fast, the services do not: wait for a pause. */
const PAUSE_MS = 500;

/** Climbing and ground of the drawing and of the ways proposed. */
export function useRouteFacts(plan: Plan, paused: boolean): RouteFactsState {
  // The object of the line tells whether what we know is about what is drawn.
  const line = useMemo(() => planLine(plan), [plan]);
  const options = plan.choice?.options;
  const [known, setKnown] = useState<Map<LngLat[], LineFacts>>(new Map());

  useEffect(() => {
    if (paused || line.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      for (const wanted of [line, ...(options ?? []).map((leg) => leg.line)]) {
        void fetchFacts(wanted, controller.signal).then((facts) => {
          if (!controller.signal.aborted) setKnown((before) => new Map([...before].slice(-7)).set(wanted, facts));
        });
      }
    }, PAUSE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [line, options, paused]);

  return { whole: known.get(line), options: (options ?? []).map((leg) => known.get(leg.line)) };
}
