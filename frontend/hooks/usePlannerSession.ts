'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { resolveTraceNetworkUrl } from '@/lib/cdn-cache';
import { startPlanner, type AskPlanner, type PlannerClient } from '@/lib/planner/client';
import { clearDraft, loadDraft, saveDraft } from '@/lib/planner/draft';
import { loadRouteToEdit } from '@/lib/planner/saved-routes';
import { PlannerSession, type SavedRoute, type SessionState } from '@/lib/planner/session';

export type OpeningStatus = 'loading' | 'ready' | 'missing' | 'error';

interface Engine {
  /** The network it reads, null for none. */
  url: string | null;
  client: PlannerClient;
}
const UNAVAILABLE = { ok: false, failure: 'unavailable' } as const;

/** One drawing: a new one (`routeId` null), or a saved route. Kept in the browser as it changes. */
export function usePlannerSession(routeId: string | null, copyName: (name: string) => string) {
  const engine = useRef<Promise<Engine> | null>(null);
  const [session] = useState(() => new PlannerSession((async (request) => {
    const starting = engine.current;
    if (!starting) return UNAVAILABLE;
    const { url, client } = await starting;
    const reply = await client.ask(request);
    if (reply.ok || reply.failure !== 'unavailable') return reply;
    // A build publishes a new file and deletes the old one: the page may have been
    // open for longer than that. Same address = nothing better to try.
    const fresh = await resolveTraceNetworkUrl(window.location.origin);
    if (!fresh || fresh === url || engine.current !== starting) return reply;
    client.close();
    const restarted = { url: fresh, client: startPlanner(fresh) };
    engine.current = Promise.resolve(restarted);
    return restarted.client.ask(request);
  }) as AskPlanner));
  const state: SessionState = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const [opening, setOpening] = useState<OpeningStatus>('loading');
  /** The drawing comes from this browser: say so, nobody expects it. */
  const [restored, setRestored] = useState(false);
  /** Under which name the draft is kept. */
  const draftId = useRef<string | null>(routeId);
  const copyNameRef = useRef(copyName);
  copyNameRef.current = copyName;

  useEffect(() => {
    engine.current = resolveTraceNetworkUrl(window.location.origin).then((url) => ({ url, client: startPlanner(url) }));
    return () => { void engine.current?.then(({ client }) => client.close()); engine.current = null; };
  }, []);

  const open = useCallback(async (isCurrent: () => boolean) => {
    const draft = loadDraft(draftId.current);
    if (draft || !draftId.current) {
      if (draft) session.load(draft);
      setRestored(!!draft);
      setOpening('ready');
      return;
    }
    setOpening('loading');
    const loaded = await loadRouteToEdit(draftId.current, (name) => copyNameRef.current(name));
    if (!isCurrent()) return;
    if (loaded.status === 'ready') session.load(loaded.content);
    setOpening(loaded.status);
  }, [session]);

  useEffect(() => {
    let current = true;
    void open(() => current);
    return () => { current = false; };
  }, [open]);

  const keep = useCallback(() => saveDraft(draftId.current, session.getState()), [session]);
  useEffect(() => {
    if (opening !== 'ready') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = session.subscribe(() => { clearTimeout(timer); timer = setTimeout(keep, 400); });
    window.addEventListener('pagehide', keep);
    return () => { unsubscribe(); clearTimeout(timer); window.removeEventListener('pagehide', keep); keep(); };
  }, [opening, session, keep]);

  /** The drawing is now this route of the account. */
  const attach = useCallback((route: SavedRoute, name: string, plan: SessionState['plan']) => {
    clearDraft(draftId.current);
    draftId.current = route.id;
    session.markSaved(route, name, plan);
    setRestored(false);
  }, [session]);

  return { session, state, opening, restored, keep, attach, retry: () => { void open(() => true); } };
}
