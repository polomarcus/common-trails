'use client';

import { useEffect, useRef, useState } from 'react';
import { field, tapPrimary, tapQuiet, tapSecondary } from '@/components/route/tap-styles';
import { useCopyLink } from '@/hooks/useCopyLink';
import { useT } from '@/lib/i18n';
import type { MyRoute, Visibility } from '@/lib/my-routes';
import { routeShareUrl } from '@/lib/shared-route';

interface Props {
  route: Pick<MyRoute, 'id' | 'name' | 'visibility'>;
  busy: boolean;
  /** Resolves to false when the change was refused (the card says why). */
  onVisibility: (visibility: Visibility) => Promise<boolean>;
}

/**
 * Who can see a route: nobody else, or whoever has its link. `public` (listed on
 * the map) is not offered any more, but the routes that are public say so.
 */
export default function RouteSharePanel({ route, busy, onVisibility }: Props) {
  const t = useT();
  const [stopped, setStopped] = useState(false);
  const url = routeShareUrl(route.id, window.location.origin);
  const { copied, copy } = useCopyLink(url);
  const hasShareSheet = typeof navigator.share === 'function';

  // The button that shared is gone: the keyboard goes on from the link.
  const copyButton = useRef<HTMLButtonElement>(null);
  const justShared = useRef(false);
  useEffect(() => {
    if (justShared.current && route.visibility !== 'private') copyButton.current?.focus();
    justShared.current = false;
  }, [route.visibility]);

  // Closing the sheet rejects, and so does a browser that finds the tap too old:
  // the link and its buttons are on screen either way.
  const openShareSheet = () => navigator.share({ title: route.name, url }).catch(() => {});

  const share = async () => {
    setStopped(false);
    justShared.current = true;
    if (!(await onVisibility('unlisted'))) { justShared.current = false; return; }
    // Some phones refuse a copy made after the server's answer: the panel then says to tap.
    await copy();
    if (hasShareSheet) await openShareSheet();
  };
  const stop = async () => setStopped(await onVisibility('private'));

  const box: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14, lineHeight: 1.45, color: '#333' };

  if (route.visibility === 'private') {
    return (
      <div data-testid="route-share-panel" style={box}>
        {stopped && <p role="status" style={{ fontWeight: 700, color: '#1a4731' }}>{t('routeCard.shareStopped')}</p>}
        <p>{t('routeCard.shareIntro')}</p>
        <p><strong>{t('routeCard.shareWhole')}</strong> {t('routeCard.shareTrim')}</p>
        <button type="button" disabled={busy} onClick={share} data-testid="route-share-start" style={tapPrimary}>
          {t('routeCard.shareStart')}
        </button>
      </div>
    );
  }

  const isPublic = route.visibility === 'public';
  return (
    <div data-testid="route-share-panel" style={box}>
      <p>{t(isPublic ? 'routeCard.publicState' : 'routeCard.linkState')} <strong>{t('routeCard.shareWhole')}</strong></p>
      <input
        readOnly value={url} aria-label={t('routeCard.linkLabel')} data-testid="route-share-url"
        onFocus={(e) => e.currentTarget.select()} style={{ ...field, width: '100%', fontSize: 14 }}
      />
      {copied === 'blocked' && <p role="alert" style={{ color: '#b42318' }}>{t('routeCard.copyBlocked')}</p>}
      <div style={{ display: 'grid', gridTemplateColumns: hasShareSheet ? '1fr 1fr' : '1fr', gap: 8 }}>
        <button ref={copyButton} type="button" onClick={copy} data-testid="route-share-copy" style={tapPrimary}>
          <span aria-live="polite">{t(copied === 'yes' ? 'sharedRoute.copied' : 'sharedRoute.copyLink')}</span>
        </button>
        {hasShareSheet && (
          <button type="button" onClick={openShareSheet} data-testid="route-share-send" style={tapSecondary}>
            {t('routeCard.send')}
          </button>
        )}
      </div>
      {isPublic && (
        <button type="button" disabled={busy} onClick={() => onVisibility('unlisted')} data-testid="route-share-unlist" style={tapQuiet}>
          {t('routeCard.unlist')}
        </button>
      )}
      <button type="button" disabled={busy} onClick={stop} data-testid="route-share-stop" style={tapQuiet}>
        {t(isPublic ? 'routeCard.makePrivate' : 'routeCard.shareStop')}
      </button>
    </div>
  );
}
