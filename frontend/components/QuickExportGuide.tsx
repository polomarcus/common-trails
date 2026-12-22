'use client';

import { useState } from 'react';
import { useI18n } from '@/lib/i18n';

/**
 * "The fast path" on the contribution page: export a FEW recent rides as
 * GPX/FIT from the platform you already use and drop them — two minutes, no
 * waiting. The full-history archive (Strava emails it hours to days later) is
 * the "go further" path below it, not the headline.
 *
 * Help only: no picker, no upload — the one dropzone below does that.
 */
export const QUICK_EXPORT_PLATFORMS = ['strava', 'garmin', 'komoot', 'other'] as const;
export type QuickExportPlatform = (typeof QUICK_EXPORT_PLATFORMS)[number];

/** Number of steps per platform (i18n keys `strava.quick.<platform>.s<n>`). */
export const QUICK_EXPORT_STEPS: Record<QuickExportPlatform, number> = {
  strava: 3,
  garmin: 3,
  komoot: 3,
  other: 2,
};

const ACCENT = '#2ecc71';

export default function QuickExportGuide() {
  const { t } = useI18n();
  const [platform, setPlatform] = useState<QuickExportPlatform>('strava');
  const steps = Array.from(
    { length: QUICK_EXPORT_STEPS[platform] },
    (_, i) => t(`strava.quick.${platform}.s${i + 1}`),
  );

  return (
    <section
      data-testid="quick-export-guide"
      style={{
        background: 'rgba(46,204,113,0.07)',
        border: '1px solid rgba(46,204,113,0.28)',
        borderRadius: 12, padding: '14px 16px', marginBottom: 14,
      }}
    >
      <p style={{ color: '#fff', fontSize: 15, fontWeight: 800, margin: '0 0 2px' }}>
        <span aria-hidden="true">⚡</span> {t('strava.quick.title')}
      </p>
      <p style={{ color: 'rgba(255,255,255,0.55)', fontSize: 12.5, lineHeight: 1.5, margin: '0 0 12px' }}>
        {t('strava.quick.sub')}
      </p>

      <div role="tablist" aria-label={t('strava.quick.tabsLabel')} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {QUICK_EXPORT_PLATFORMS.map((p) => {
          const on = p === platform;
          return (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={on}
              data-testid={`quick-export-tab-${p}`}
              onClick={() => setPlatform(p)}
              style={{
                padding: '6px 12px', borderRadius: 16, fontSize: 12, cursor: 'pointer',
                background: on ? 'rgba(45,106,79,0.35)' : 'rgba(255,255,255,0.04)',
                color: on ? ACCENT : 'rgba(255,255,255,0.6)',
                border: on ? '1px solid rgba(46,204,113,0.5)' : '1px solid rgba(255,255,255,0.1)',
                fontWeight: on ? 700 : 500,
              }}
            >
              {t(`strava.quick.${p}.name`)}
            </button>
          );
        })}
      </div>

      {/* The panel is a wrapper, so the <ol> keeps its list semantics. */}
      <div role="tabpanel" aria-label={t(`strava.quick.${platform}.name`)}>
        <ol
          data-testid="quick-export-steps"
          style={{ margin: 0, paddingLeft: 20, color: 'rgba(255,255,255,0.78)', fontSize: 12.5, lineHeight: 1.6 }}
        >
          {steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
      </div>
    </section>
  );
}
