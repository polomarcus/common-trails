'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import RouteCard from '@/components/RouteCard';
import { field, select, tapPrimary, tapSecondary } from '@/components/route/tap-styles';
import EmailLoginForm from '@/components/EmailLoginForm';
import TopNav from '@/components/TopNav';
import { ApiError } from '@/lib/api-client';
import { isAuthenticated } from '@/lib/auth';
import { useTraceNetwork } from '@/hooks/useTraceNetwork';
import { useT } from '@/lib/i18n';
import { fetchMyRoutes, type MyRoute } from '@/lib/my-routes';
import { NEW_ROUTE_URL } from '@/lib/shared-route';
import { sportLabel } from '@/lib/sport-label';

type SortMode = 'opened' | 'created' | 'distance';

const time = (iso?: string | null) => (iso ? new Date(iso).getTime() : 0);
const SORTS: Record<SortMode, (r: MyRoute) => number> = {
  opened: (r) => time(r.last_accessed_at ?? r.created_at),
  created: (r) => time(r.created_at),
  distance: (r) => r.distance_m ?? 0,
};

/** Below this, a list is read at a glance: no search field, no filters. */
const FILTERS_FROM = 6;

const grid: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))', gap: 14, alignItems: 'start',
};
const panel: React.CSSProperties = {
  background: '#fff', borderRadius: 14, padding: '32px 20px', textAlign: 'center', color: '#444', fontSize: 15, lineHeight: 1.5,
  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16,
};

export default function MeRoutesPage() {
  const t = useT();
  const [state, setState] = useState<'loading' | 'signedOut' | 'error' | 'ready'>('loading');
  const [routes, setRoutes] = useState<MyRoute[]>([]);
  // Deleted from this page: they keep their place in the list, with an undo.
  const [justDeleted, setJustDeleted] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState('');
  const [sport, setSport] = useState('');
  const [sort, setSort] = useState<SortMode>('opened');

  const load = useCallback(async () => {
    if (!isAuthenticated()) { setState('signedOut'); return; }
    setState('loading');
    try {
      setRoutes(await fetchMyRoutes());
      setState('ready');
    } catch (err) {
      setState(err instanceof ApiError && err.status === 401 ? 'signedOut' : 'error');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const handleChange = useCallback((route: MyRoute) => {
    setRoutes((all) => all.map((r) => (r.id === route.id ? route : r)));
    if (route.deleted_at) setJustDeleted((ids) => new Set(ids).add(route.id));
  }, []);
  const handleCopied = useCallback((copy: MyRoute) => setRoutes((all) => [copy, ...all]), []);

  const listed = useMemo(() => routes.filter((r) => !r.deleted_at || justDeleted.has(r.id)), [routes, justDeleted]);
  const trash = useMemo(() => routes.filter((r) => r.deleted_at && !justDeleted.has(r.id)), [routes, justDeleted]);
  const sports = useMemo(() => [...new Set(listed.map((r) => r.sport))].sort(), [listed]);
  const shown = useMemo(() => {
    const wanted = search.trim().toLowerCase();
    return listed
      .filter((r) => (!sport || r.sport === sport) && r.name.toLowerCase().includes(wanted))
      .sort((a, b) => SORTS[sort](b) - SORTS[sort](a));
  }, [listed, search, sport, sort]);

  const canDraw = useTraceNetwork();
  const drawLink = canDraw && (
    <Link href={NEW_ROUTE_URL} data-testid="me-routes-draw" style={{ ...tapPrimary, padding: '10px 18px' }}>{t('meRoutes.draw')}</Link>
  );

  return (
    <div style={{ minHeight: '100vh', background: '#f5f5f0' }}>
      <TopNav activeHref="/me/routes" />

      <main style={{ maxWidth: 1100, margin: '0 auto', padding: '20px clamp(12px, 4vw, 24px) 80px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#1a1a1a' }}>{t('meRoutes.title')}</h1>
          {drawLink}
        </div>

        {state === 'loading' && <p role="status" style={{ textAlign: 'center', padding: 48, color: '#666' }}>{t('common.loading')}</p>}

        {state === 'signedOut' && (
          <div data-testid="me-routes-signed-out" style={panel}>
            {/* Here, and not on the home page: that one takes an expired session for a valid one. */}
            <EmailLoginForm variant="light" redirect="/me/routes" intro={<p style={{ marginBottom: 12 }}>{t('meRoutes.loginRequired')}</p>} />
          </div>
        )}

        {state === 'error' && (
          <div role="alert" data-testid="me-routes-error" style={panel}>
            <p>{t('meRoutes.loadError')}</p>
            <button type="button" onClick={load} style={{ ...tapSecondary, padding: '10px 18px' }}>{t('common.retry')}</button>
          </div>
        )}

        {state === 'ready' && listed.length === 0 && (
          <div data-testid="me-routes-empty" style={panel}>
            <p><strong>{t('meRoutes.empty')}</strong>{canDraw && <><br />{t('meRoutes.emptyHint')}</>}</p>
            {drawLink}
          </div>
        )}

        {state === 'ready' && listed.length > 0 && (
          <>
            {listed.length >= FILTERS_FROM && (
              <div data-testid="me-routes-filters" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                <input
                  type="search" value={search} onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('meRoutes.search')} aria-label={t('meRoutes.search')} data-testid="me-routes-search"
                  style={{ ...field, flex: '1 1 100%' }}
                />
                {sports.length > 1 && (
                  <select value={sport} onChange={(e) => setSport(e.target.value)} aria-label={t('meRoutes.sport')} style={{ ...select, flex: '1 1 140px' }}>
                    <option value="">{t('meRoutes.allSports')}</option>
                    {sports.map((s) => <option key={s} value={s}>{sportLabel(s, t)}</option>)}
                  </select>
                )}
                <select value={sort} onChange={(e) => setSort(e.target.value as SortMode)} aria-label={t('meRoutes.sort')} style={{ ...select, flex: '1 1 140px' }}>
                  <option value="opened">{t('meRoutes.sortLastAccessed')}</option>
                  <option value="created">{t('meRoutes.sortCreatedAt')}</option>
                  <option value="distance">{t('meRoutes.sortDistance')}</option>
                </select>
              </div>
            )}
            {shown.length === 0 && <p role="status" style={{ textAlign: 'center', padding: 32, color: '#666' }}>{t('meRoutes.noMatch')}</p>}
            <div data-testid="me-routes-list" style={grid}>
              {shown.map((r) => (
                <RouteCard key={r.id} route={r} justDeleted={justDeleted.has(r.id)} onChange={handleChange} onCopied={handleCopied} />
              ))}
            </div>
          </>
        )}

        {state === 'ready' && trash.length > 0 && (
          <details data-testid="me-routes-trash" style={{ marginTop: 24 }}>
            <summary style={{ minHeight: 44, padding: '10px 0', cursor: 'pointer', fontSize: 15, fontWeight: 700, color: '#555' }}>
              {t('meRoutes.trash', { count: trash.length })}
            </summary>
            <div style={grid}>
              {trash.map((r) => <RouteCard key={r.id} route={r} onChange={handleChange} onCopied={handleCopied} />)}
            </div>
          </details>
        )}
      </main>
    </div>
  );
}
