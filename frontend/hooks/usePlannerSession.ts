'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { resolveTraceNetworkUrl } from '@/lib/cdn-cache';
import { startPlanner, type AskPlanner, type PlannerClient } from '@/lib/planner/client';
import { clearDraft, loadDraft, saveDraft } from '@/lib/planner/draft';
import { loadRouteToEdit } from '@/lib/planner/saved-routes';
import { contentOf, drawingKey, PlannerSession, readKey, type SavedRoute, type SessionContent, type SessionState } from '@/lib/planner/session';

export type OpeningStatus = 'loading' | 'ready' | 'missing' | 'error';

interface Engine {
  /** The network it reads, null for none. */
  url: string | null;
  client: PlannerClient;
}
const UNAVAILABLE = { ok: false, failure: 'unavailable' } as const;

/** One drawing: a new one (`drawing` null), a saved route, or a copy of one. Kept in the browser as it changes. */
export function usePlannerSession(drawing: string | null, copyName: (name: string) => string) {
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
  /** What this browser keeps, as this tab last read or wrote it. */
  const kept = useRef<{ key: string | null; content: SessionContent } | null>(null);
  const copyNameRef = useRef(copyName);
  copyNameRef.current = copyName;

  useEffect(() => {
    engine.current = resolveTraceNetworkUrl(window.location.origin).then((url) => ({ url, client: startPlanner(url) }));
    return () => { void engine.current?.then(({ client }) => client.close()); engine.current = null; };
  }, []);

  const open = useCallback(async (isCurrent: () => boolean) => {
    const ready = () => {
      const content = contentOf(session.getState());
      kept.current = { key: drawingKey(content), content };
      setOpening('ready');
    };
    const { routeId, keys } = drawing ? readKey(drawing) : { routeId: null, keys: [null] };
    let draft: SessionContent | null = null;
    for (const key of keys) draft ??= loadDraft(key);
    setRestored(!!draft);
    if (draft || !routeId) {
      if (draft) session.load(draft);
      ready();
      if (!draft?.route) return;
      const now = await loadRouteToEdit(draft.route.id, String);
      if (isCurrent() && now.status === 'ready' && now.content.route) session.setRoute(now.content.route);
      return;
    }
    setOpening('loading');
    const loaded = await loadRouteToEdit(routeId, (name) => copyNameRef.current(name));
    if (!isCurrent()) return;
    if (loaded.status !== 'ready') { setOpening(loaded.status); return; }
    session.load(loaded.content);
    ready();
  }, [drawing, session]);

  useEffect(() => {
    let current = true;
    void open(() => current);
    return () => { current = false; };
  }, [open]);

  // No network at all: better to know it before drawing.
  useEffect(() => {
    if (opening !== 'ready') return;
    const starting = engine.current;
    void starting?.then(({ url }) => { if (!url && engine.current === starting) session.warnUnavailable(); });
  }, [opening, session]);

  // Only what changed in this tab: another one may have saved the drawing, or gone further.
  const keep = useCallback(() => {
    const content = contentOf(session.getState());
    const last = kept.current;
    if (!last || (Object.keys(content) as (keyof SessionContent)[]).every((field) => content[field] === last.content[field])) return;
    const key = drawingKey(content);
    if (key !== last.key) clearDraft(last.key);
    saveDraft(key, content);
    kept.current = { key, content };
  }, [session]);
  useEffect(() => {
    if (opening !== 'ready') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = session.subscribe(() => { clearTimeout(timer); timer = setTimeout(keep, 400); });
    window.addEventListener('pagehide', keep);
    return () => { unsubscribe(); clearTimeout(timer); window.removeEventListener('pagehide', keep); keep(); };
  }, [opening, session, keep]);

  /** The drawing is now this route of the account. */
  const attach = useCallback((route: SavedRoute, plan: SessionState['plan']) => {
    session.markSaved(route, plan);
    setRestored(false);
    keep();
  }, [session, keep]);

  return { session, state, opening, restored, keep, attach, retry: () => { void open(() => true); } };
}
