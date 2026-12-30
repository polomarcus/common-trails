'use client';

import { memo, useState } from 'react';
import Link from 'next/link';
import RouteSharePanel from '@/components/route/RouteSharePanel';
import { field, tapDanger, tapPrimary, tapQuiet, tapSecondary } from '@/components/route/tap-styles';
import { SPORT_COLORS, SPORT_ICONS } from '@/lib/constants';
import { SURFACE_FR, surfaceSummary } from '@/lib/explain';
import { formatDist, fmtDate, fmtElev } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import {
  deleteRoute, duplicateRoute, failureText, patchRoute, restoreRoute, trashDeadline,
  type MyRoute, type Visibility,
} from '@/lib/my-routes';
import { routeEditUrl, routeGpxUrl } from '@/lib/shared-route';
import { sportLabel } from '@/lib/sport-label';

interface Props {
  route: MyRoute;
  /** Deleted a moment ago, from this page: the card stays in place with its undo. */
  justDeleted?: boolean;
  /** The route as it is once an action succeeded. */
  onChange: (route: MyRoute) => void;
  onCopied: (copy: MyRoute) => void;
}

const VISIBILITY_ICONS: Record<Visibility, string> = { private: '🔒', unlisted: '🔗', public: '🌍' };

const badge: React.CSSProperties = { fontSize: 12, fontWeight: 700, padding: '3px 8px', borderRadius: 8, background: '#f0f0ec', color: '#444' };

/** One of the rider's own routes, and everything they can do with it. */
export default memo(function RouteCard({ route, justDeleted, onChange, onCopied }: Props) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState<'share' | 'more' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<MyRoute | null>(null);

  /** Runs one action, then `done`; a refusal shows here, next to the button that was tapped. */
  const run = async <T,>(action: Promise<T>, done: (result: T) => void): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setCopy(null);
    try {
      const result = await action;
      setBusy(false);
      done(result);
      return true;
    } catch (err) {
      setBusy(false);
      setError(failureText(err, t));
      return false;
    }
  };

  const errorLine = error && (
    <p role="alert" data-testid="route-card-error" style={{ fontSize: 14, color: '#b42318', fontWeight: 600 }}>{error}</p>
  );
  const box: React.CSSProperties = {
    background: '#fff', borderRadius: 14, border: '1px solid #e6e8e2', borderTop: `4px solid ${SPORT_COLORS[route.sport] ?? '#2d6a4f'}`,
    padding: 14, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0,
  };

  if (route.deleted_at) {
    const date = fmtDate(trashDeadline(route.deleted_at).toISOString(), locale === 'en' ? 'en-GB' : 'fr-FR');
    return (
      <section data-testid="route-card" aria-label={route.name} style={{ ...box, borderTopColor: '#ccc' }}>
        <p style={{ fontSize: 14, color: '#333', overflowWrap: 'anywhere' }}>{t('routeCard.deleted', { date, name: route.name })}</p>
        {errorLine}
        <button
          type="button" disabled={busy} data-testid="route-card-restore" style={tapSecondary}
          // The button that had the focus is gone: keyboards continue from here.
          autoFocus={justDeleted}
          onClick={() => run(restoreRoute(route.id), () => onChange({ ...route, deleted_at: null }))}
        >
          {t(justDeleted ? 'routeCard.undo' : 'common.restore')}
        </button>
      </section>
    );
  }

  const elevation = fmtElev(route.elevation_gain_m ?? undefined);
  const surface = (() => {
    try {
      return surfaceSummary(JSON.parse(route.surface_pct ?? 'null') ?? undefined, (key) => (SURFACE_FR[key] ? t(`surface.${key}`) : key));
    } catch { return ''; }
  })();
  const toggle = (panel: 'share' | 'more') => { setError(null); setOpen((o) => (o === panel ? null : panel)); };

  const setVisibility = (visibility: Visibility) => (
    run(patchRoute(route.id, { visibility }), () => onChange({ ...route, visibility }))
  );
  const rename = async (e: React.FormEvent) => {
    e.preventDefault();
    const wanted = name.trim();
    if (!wanted) return;
    if (wanted === route.name || await run(patchRoute(route.id, { name: wanted }), () => onChange({ ...route, name: wanted }))) {
      setOpen(null);
    }
  };
  const duplicate = () => run(
    duplicateRoute(route.id, t('routeCard.copyName', { name: route.name.slice(0, 240) })),
    (created) => { setCopy(created); onCopied(created); },
  );
  const remove = () => run(deleteRoute(route.id), () => onChange({ ...route, deleted_at: new Date().toISOString() }));

  return (
    <section data-testid="route-card" aria-label={route.name} style={box}>
      {open === 'rename' ? (
        <form onSubmit={rename} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <input
            autoFocus value={name} maxLength={255} onChange={(e) => setName(e.target.value)}
            aria-label={t('routeCard.nameLabel')} data-testid="route-card-name-input" style={{ ...field, gridColumn: '1 / -1' }}
          />
          <button type="submit" disabled={busy || !name.trim()} data-testid="route-card-name-save" style={tapPrimary}>{t('common.save')}</button>
          <button type="button" onClick={() => { setError(null); setOpen(null); }} style={tapQuiet}>{t('common.cancel')}</button>
        </form>
      ) : (
        <h2 style={{ fontSize: 17, fontWeight: 800, color: '#1a1a1a', lineHeight: 1.3, overflowWrap: 'anywhere' }}>
          <span aria-hidden="true">{SPORT_ICONS[route.sport] ?? '🗺️'}</span> {route.name || t('common.noName')}
        </h2>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: 14, fontWeight: 600, color: '#444' }}>
        <span>{sportLabel(route.sport, t)}</span>
        {route.distance_m ? <span>{formatDist(route.distance_m)}</span> : null}
        {elevation && <span>{elevation}</span>}
        {surface && <span data-testid="route-card-surface">{surface}</span>}
      </div>
      {route.description && <p style={{ fontSize: 14, color: '#555', overflowWrap: 'anywhere' }}>{route.description}</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <span data-testid="route-card-visibility" style={badge}>
          {VISIBILITY_ICONS[route.visibility]} {t(`routeCard.visibility.${route.visibility}`)}
        </span>
        {route.status === 'draft' && <span style={badge}>{t('routeCard.draft')}</span>}
        {route.forked_from_id && <span style={badge}>{t('routeCard.forkedFrom')}</span>}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Link href={`/map?route=${route.id}`} style={{ ...tapPrimary, gridColumn: '1 / -1' }}>{t('routeCard.openMap')}</Link>
        <Link href={routeEditUrl(route.id)} data-testid="route-card-edit" style={tapSecondary}>{t('routeCard.edit')}</Link>
        <button type="button" aria-expanded={open === 'share'} onClick={() => toggle('share')} data-testid="route-card-share" style={tapSecondary}>
          {t('routeCard.share')}
        </button>
        <a href={routeGpxUrl(route.id)} download data-testid="route-card-gpx" style={tapSecondary}>{t('sharedRoute.downloadGpx')}</a>
        <button type="button" aria-expanded={open === 'more'} onClick={() => toggle('more')} data-testid="route-card-more" style={tapSecondary}>
          {t('routeCard.more')} {open === 'more' ? '▴' : '▾'}
        </button>
        {open === 'more' && (
          <>
            <button
              type="button" disabled={busy} data-testid="route-card-rename" style={tapQuiet}
              onClick={() => { setError(null); setName(route.name); setOpen('rename'); }}
            >
              {t('routeCard.rename')}
            </button>
            <button type="button" disabled={busy} onClick={duplicate} data-testid="route-card-duplicate" style={tapQuiet}>{t('routeCard.duplicate')}</button>
            <button type="button" disabled={busy} onClick={remove} data-testid="route-card-delete" style={{ ...tapDanger, gridColumn: '1 / -1' }}>{t('common.delete')}</button>
          </>
        )}
      </div>

      {errorLine}
      {copy && (
        <p role="status" data-testid="route-card-copied" style={{ fontSize: 14, color: '#333', overflowWrap: 'anywhere' }}>
          {t('routeCard.duplicated', { name: copy.name })}{' '}
          <Link href={routeEditUrl(copy.id)} style={{ fontWeight: 700, textDecoration: 'underline' }}>{t('routeCard.editCopy')}</Link>
        </p>
      )}
      {open === 'share' && <RouteSharePanel route={route} busy={busy} onVisibility={setVisibility} />}
    </section>
  );
});
