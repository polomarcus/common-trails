'use client';

import React, { useState } from 'react';
import ElevationProfile from '@/components/ElevationProfile';
import RouteSharePanel from '@/components/route/RouteSharePanel';
import { useCopyLink } from '@/hooks/useCopyLink';
import type { SharedRouteStatus } from '@/hooks/useSharedRoute';
import { bringIntoView } from '@/lib/bring-into-view';
import { SPORT_COLORS, SPORT_ICONS } from '@/lib/constants';
import { formatDist, fmtElev } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { failureText, patchRoute, type Visibility } from '@/lib/my-routes';
import { gpxStudioUrl, routeEditUrl, routeGpxUrl, routeShareUrl, type SharedRoute } from '@/lib/shared-route';
import { sportLabel } from '@/lib/sport-label';

interface SharedRouteCardProps {
  status: SharedRouteStatus;
  route: SharedRoute | null;
  onClose: () => void;
  onRetry: () => void;
}

const action: React.CSSProperties = {
  padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer',
  textDecoration: 'none', textAlign: 'center', border: '1.5px solid #1a4731', boxSizing: 'border-box',
};
const primary: React.CSSProperties = { ...action, background: '#1a4731', color: '#fff' };
const secondary: React.CSSProperties = { ...action, background: '#fff', color: '#1a4731', padding: '8px 10px', flex: '1 1 auto' };

const box: React.CSSProperties = {
  position: 'absolute', bottom: 'calc(var(--beta-banner-h, 0px) + 16px)', left: 16,
  background: '#fff', borderRadius: 12, padding: '14px 18px', boxSizing: 'border-box',
  // Above the legend (16), which sits in the same corner.
  boxShadow: '0 4px 24px rgba(0,0,0,0.15)', zIndex: 20,
  maxWidth: 360, width: 'calc(100% - 32px)', maxHeight: 'calc(100% - var(--beta-banner-h, 0px) - 32px)', overflowY: 'auto',
  scrollPaddingTop: 48, // the header that stays: what is scrolled to must not hide under it
};

/** Stays in place when the card scrolls: the cross is always within reach. -14 = the card's own padding. */
const cardHeader: React.CSSProperties = {
  position: 'sticky', top: -14, zIndex: 1, background: '#fff', margin: '-14px -18px 0', padding: '14px 18px 6px',
  display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
};

/** The route opened from a link, and the ways to take it elsewhere. */
export default function SharedRouteCard({ status, route, onClose, onRetry }: SharedRouteCardProps) {
  const t = useT();

  if (status === 'idle') return null;

  const close = (
    <button
      type="button"
      onClick={onClose}
      data-testid="shared-route-close"
      aria-label={t('common.close')}
      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#767676', fontSize: 18, padding: '0 0 0 8px', lineHeight: 1 }}
    >✕</button>
  );

  if (status !== 'ready' || !route) {
    return (
      <div data-testid="shared-route-notice" role={status === 'loading' ? 'status' : 'alert'} style={{ ...box, fontSize: 13, color: '#333' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <span>{t(`sharedRoute.${status}`)}</span>
          {close}
        </div>
        {status === 'error' && (
          <button type="button" onClick={onRetry} style={{ ...secondary, marginTop: 10 }}>{t('common.retry')}</button>
        )}
      </div>
    );
  }

  return <OpenRoute key={route.id} route={route} close={close} />;
}

/** Gone while another route loads: what was opened or changed here goes with it. */
function OpenRoute({ route, close }: { route: SharedRoute; close: React.ReactNode }) {
  const t = useT();
  const shareUrl = routeShareUrl(route.id, window.location.origin);
  const { copied, copy } = useCopyLink(shareUrl);
  const [sharing, setSharing] = useState(false);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept here, not in `route`: a new `route` is one the map frames, hiding the layers again.
  const [visibility, setVisibility] = useState(route.visibility as Visibility);

  const changeVisibility = async (wanted: Visibility): Promise<boolean> => {
    setChanging(true);
    setError(null);
    try {
      setVisibility((await patchRoute(route.id, { visibility: wanted })).visibility);
      return true;
    } catch (err) {
      setError(failureText(err, t));
      return false;
    } finally {
      setChanging(false);
    }
  };

  const color = SPORT_COLORS[route.sport] ?? '#2d6a4f';
  const isPrivate = visibility === 'private';
  const hasTrace = route.coords.length >= 2;
  const elevation = fmtElev(route.elevation_gain_m ?? undefined);

  return (
    <section data-testid="shared-route-card" aria-label={route.name || t('common.noName')} style={box}>
      <div style={cardHeader}>
        <div style={{ display: 'flex', gap: 8, minWidth: 0 }}>
          <span aria-hidden="true" style={{ fontSize: 22 }}>{SPORT_ICONS[route.sport] ?? '🗺️'}</span>
          <h2 style={{ fontSize: 16, fontWeight: 800, color: '#1a1a1a', margin: 0, overflowWrap: 'anywhere' }}>
            {route.name || t('common.noName')}
          </h2>
        </div>
        {close}
      </div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 14, fontWeight: 700, margin: '0 0 10px' }}>
        <span style={{ color }}>{sportLabel(route.sport, t)}</span>
        {route.distance_m ? <span>{formatDist(route.distance_m)}</span> : null}
        {elevation && <span>{elevation}</span>}
      </div>

      {hasTrace ? (
        <>
          <ElevationProfile coords={route.coords} width={320} height={64} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
            <a href={routeGpxUrl(route.id)} download data-testid="shared-route-gpx" style={primary}>
              {t('sharedRoute.downloadGpx')}
            </a>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {!isPrivate && (
                <a
                  href={gpxStudioUrl(route.id, window.location.origin)}
                  target="_blank" rel="noopener noreferrer"
                  data-testid="shared-route-gpx-studio" style={secondary}
                >
                  {t('sharedRoute.openGpxStudio')}
                </a>
              )}
              {route.isMine ? (
                <button type="button" aria-expanded={sharing} onClick={() => { setError(null); setSharing((v) => !v); }} data-testid="shared-route-share" style={secondary}>
                  {t('routeCard.share')}
                </button>
              ) : !isPrivate && (
                <button type="button" onClick={copy} data-testid="shared-route-copy" style={secondary}>
                  {t(copied === 'yes' ? 'sharedRoute.copied' : 'sharedRoute.copyLink')}
                </button>
              )}
            </div>
            {sharing && (
              <div ref={bringIntoView} style={{ padding: '4px 0' }}>
                <RouteSharePanel route={{ id: route.id, name: route.name, visibility }} busy={changing} onVisibility={changeVisibility} />
                {error && <p ref={bringIntoView} role="alert" data-testid="shared-route-share-error" style={{ fontSize: 14, color: '#b42318', fontWeight: 600, margin: '8px 0 0' }}>{error}</p>}
              </div>
            )}
            {/* A plain link: the editor starts with the page, and this is already /map. */}
            <a href={routeEditUrl(route.id)} data-testid="shared-route-edit" style={secondary}>
              {t(route.isMine ? 'sharedRoute.edit' : 'sharedRoute.adapt')}
            </a>
          </div>
        </>
      ) : (
        <p style={{ fontSize: 13, color: '#555', margin: 0 }}>{t('sharedRoute.noTrace')}</p>
      )}
      {copied === 'blocked' && (
        <input
          readOnly value={shareUrl} aria-label={t('sharedRoute.copyLink')} onFocus={(e) => e.target.select()}
          style={{ width: '100%', boxSizing: 'border-box', marginTop: 8, fontSize: 12, padding: 6 }}
        />
      )}
      {isPrivate && (
        <p data-testid="shared-route-private" style={{ fontSize: 12, color: '#555', margin: '10px 0 0' }}>
          {t('sharedRoute.private')}
        </p>
      )}
    </section>
  );
}
