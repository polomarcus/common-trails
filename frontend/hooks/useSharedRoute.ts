'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSharedRoute, withRouteParam, type SharedRoute } from '@/lib/shared-route';

export type SharedRouteStatus = 'idle' | 'loading' | 'ready' | 'missing' | 'error';

/**
 * The route shown on /map: the one of `?route=<id>` on arrival, then whichever
 * is opened from the page. The address follows, so it can be copied or reloaded.
 * The URL is read after mount only: /map is a static export (React #418).
 */
export function useSharedRoute() {
  const [status, setStatus] = useState<SharedRouteStatus>('idle');
  const [route, setRoute] = useState<SharedRoute | null>(null);
  const idRef = useRef<string | null>(null);
  // Only the last opened route may land: a slow answer must not replace it.
  const requestRef = useRef(0);

  const open = useCallback(async (id: string) => {
    const request = ++requestRef.current;
    idRef.current = id;
    window.history.replaceState(null, '', `${window.location.pathname}${withRouteParam(window.location.search, id)}`);
    setStatus('loading');
    const result = await fetchSharedRoute(id);
    if (request !== requestRef.current) return;
    setRoute(result.status === 'ready' ? result.route : null);
    setStatus(result.status);
  }, []);

  const close = useCallback(() => {
    requestRef.current++;
    if (idRef.current === null) return;
    idRef.current = null;
    window.history.replaceState(null, '', `${window.location.pathname}${withRouteParam(window.location.search, null)}`);
    setRoute(null);
    setStatus('idle');
  }, []);

  const retry = useCallback(() => { if (idRef.current) void open(idRef.current); }, [open]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('route');
    if (id) void open(id);
    return () => { requestRef.current++; };
  }, [open]);

  return { status, route, open, close, retry };
}
