'use client';

import { useEffect, useRef, useState } from 'react';
import { useModalFocus } from '@/hooks/useModalFocus';
import { useI18n } from '@/lib/i18n';

export interface SendToDeviceHelpProps {
  /** Downloads the GPX file of the route on screen. */
  onDownload: () => void;
  onClose: () => void;
  /** Where the focus goes on closing when the opening button is gone (see `useModalFocus`). */
  returnFocusTo?: () => HTMLElement | null;
}

/** How to do it from one place: text keys `planner.device.<brand>.<block>.s<n>`. */
interface Block {
  id: string;
  /** Its heading, when the brand has more than one way: `planner.device.on.<heading>`. */
  heading: 'phone' | 'computer' | 'thenPhone' | 'wahooNew' | 'wahooOld';
  steps: number;
}

interface Brand {
  id: string;
  /** Brands are not translated; null for « just my phone ». */
  name: string | null;
  blocks: Block[];
  /** `planner.device.<brand>.note`, before the steps. */
  note?: boolean;
  /** The maker's own help, in the language it exists in. */
  help: { fr?: string; en: string };
}

/**
 * Every step comes from the maker's help, read in December 2026. When a help
 * page only gives the English name of a menu, the text keeps it. What no page
 * describes is not made up: the steps stop there and point to the help.
 */
export const BRANDS: Brand[] = [
  {
    // Import: https://support.garmin.com/en-US/?faq=wKuZXCaZRP4mWPX5aRz5h5
    // Send:   https://support.garmin.com/en-US/?faq=C4mcn2I4cGAL7vkq3qTCMA
    // French menu names: Forerunner 255 and Edge 1040 manuals on www8.garmin.com
    id: 'garmin', name: 'Garmin',
    blocks: [{ id: 'phone', heading: 'phone', steps: 4 }, { id: 'computer', heading: 'computer', steps: 4 }],
    help: { en: 'https://support.garmin.com/en-US/?faq=wKuZXCaZRP4mWPX5aRz5h5' },
  },
  {
    // ACE, BOLT 3, ROAM 3: https://support.wahoofitness.com/hc/en-us/articles/25936827245970
    // Before: https://support.wahoofitness.com/hc/en-us/articles/20582927265042
    // (the last step, from the ELEMNT app to the computer, is not detailed there)
    id: 'wahoo', name: 'Wahoo',
    blocks: [{ id: 'new', heading: 'wahooNew', steps: 3 }, { id: 'old', heading: 'wahooOld', steps: 2 }],
    help: { en: 'https://support.wahoofitness.com/hc/en-us/articles/20582927265042-Import-and-delete-routes-to-ELEMNT-computers' },
  },
  {
    // https://www.suunto.com/fr-fr/Assistance/faq-articles/suunto-app/comment-puis-je-importer-un-fichier-.gpx-dans-lappli-suunto-pour-ios
    // (same steps on the Android page) and, for « Utiliser dans la montre »,
    // …/suunto-app/comment-utiliser-les-cartes-et-les-itineraires-avec-lappli-suunto/
    id: 'suunto', name: 'Suunto',
    blocks: [{ id: 'phone', heading: 'phone', steps: 4 }],
    help: {
      fr: 'https://www.suunto.com/fr-fr/Assistance/faq-articles/suunto-app/comment-utiliser-les-cartes-et-les-itineraires-avec-lappli-suunto/',
      en: 'https://www.suunto.com/en-us/Support/faq-articles/suunto-app/how-do-i-use-maps-and-routes-with-the-suunto-app/',
    },
  },
  {
    // https://support.coros.com/hc/en-us/articles/24181489692436-Downloading-and-Using-Routes
    id: 'coros', name: 'Coros',
    blocks: [{ id: 'phone', heading: 'phone', steps: 4 }],
    help: { en: 'https://support.coros.com/hc/en-us/articles/24181489692436-Downloading-and-Using-Routes' },
  },
  {
    // Import (web only): https://support.polar.com/fr/how-to-import-route
    // To the watch: https://support.polar.com/fr/manage-favorites-and-training-targets-in-polar-flow
    id: 'polar', name: 'Polar', note: true,
    blocks: [{ id: 'computer', heading: 'computer', steps: 3 }, { id: 'phone', heading: 'thenPhone', steps: 3 }],
    help: { fr: 'https://support.polar.com/fr/how-to-import-route', en: 'https://support.polar.com/en/how-to-import-route' },
  },
  {
    // Phone: https://support.hammerhead.io/hc/en-us/articles/25476943333275-Companion-App-Uploads-and-Syncing
    // Computer: https://support.hammerhead.io/hc/en-us/articles/360004171654-Dashboard-Importing-a-GPX-File
    // then https://support.hammerhead.io/hc/en-us/articles/25656541387035-Karoo-OS-Syncing-Routes
    id: 'karoo', name: 'Hammerhead Karoo',
    blocks: [{ id: 'phone', heading: 'phone', steps: 3 }, { id: 'computer', heading: 'computer', steps: 3 }],
    help: { en: 'https://support.hammerhead.io/hc/en-us/articles/25476943333275-Companion-App-Uploads-and-Syncing' },
  },
  {
    // The two manuals below, « Importer des itinéraires à partir de plateformes
    // tierces » and « Import Trails (.GPX) from 3rd-Party Platforms »
    id: 'bryton', name: 'Bryton',
    blocks: [{ id: 'phone', heading: 'phone', steps: 4 }],
    help: {
      fr: 'https://www.brytonsport.com/download/Manual/UM/RiderS800/RiderS800-UM_FR.pdf',
      en: 'https://www.brytonsport.com/download/Manual/UM/Rider420/Rider_420%20UM_EN_210624.pdf',
    },
  },
  {
    // https://organicmaps.app/fr/faq/bookmarks/comment-importer-des-signets/
    // OsmAnd: https://osmand.net/docs/user/personal/tracks/manage-tracks
    id: 'phone', name: null,
    blocks: [{ id: 'phone', heading: 'phone', steps: 4 }],
    help: {
      fr: 'https://organicmaps.app/fr/faq/bookmarks/comment-importer-des-signets/',
      en: 'https://organicmaps.app/faq/bookmarks/how-to-import/',
    },
  },
];

const GREEN = '#1a4731';

/** « Put the route on my watch or GPS »: short steps per brand. */
export default function SendToDeviceHelp({ onDownload, onClose, returnFocusTo }: SendToDeviceHelpProps) {
  const { t, locale } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const stepsRef = useRef<HTMLDivElement>(null);
  useModalFocus(panelRef, onClose, returnFocusTo);
  const [chosen, setChosen] = useState<string | null>(null);
  const brand = BRANDS.find((b) => b.id === chosen);
  const nameOf = (b: Brand) => b.name ?? t('planner.device.justPhone');

  // On a phone the steps open below the buttons, often out of sight.
  useEffect(() => { if (chosen) stepsRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [chosen]);

  return (
    <div
      role="dialog" aria-modal="true" aria-labelledby="send-to-device-title" data-testid="send-to-device"
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 100,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <div
        ref={panelRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}
        style={{
          background: '#fff', color: '#1f2937', borderRadius: 12, padding: '16px 18px', boxSizing: 'border-box',
          width: 440, maxWidth: 'calc(100% - 24px)', maxHeight: '90%', overflowY: 'auto', overscrollBehavior: 'contain',
          fontSize: 14, lineHeight: 1.5, boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <h2 id="send-to-device-title" style={{ flex: 1, fontSize: 17, fontWeight: 800, color: GREEN, margin: '6px 0 0' }}>
            {t('planner.device.title')}
          </h2>
          <button
            type="button" onClick={onClose} aria-label={t('common.close')} data-testid="send-to-device-close"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6b7280', fontSize: 18, lineHeight: 1, minWidth: 44, minHeight: 44, margin: '-4px -10px 0 0' }}
          >✕</button>
        </div>

        <h3 style={heading}>{t('planner.device.first')}</h3>
        <button
          type="button" onClick={onDownload} data-testid="send-to-device-gpx"
          style={{ width: '100%', minHeight: 44, border: 'none', borderRadius: 8, background: GREEN, color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
        >
          {t('sharedRoute.downloadGpx')}
        </button>
        <p style={{ margin: '6px 0 0', fontSize: 13, color: '#4b5563' }}>{t('planner.device.file')}</p>

        <h3 style={heading} id="send-to-device-brands">{t('planner.device.second')}</h3>
        <div role="group" aria-labelledby="send-to-device-brands" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {BRANDS.map((b) => {
            const on = b.id === chosen;
            return (
              <button
                key={b.id} type="button" aria-pressed={on} data-testid={`send-to-device-${b.id}`} onClick={() => setChosen(b.id)}
                style={{
                  minHeight: 44, borderRadius: 8, fontSize: 14, padding: '4px 8px', cursor: 'pointer',
                  border: `1.5px solid ${on ? '#1447e6' : '#d1d5db'}`, background: on ? '#eef2ff' : '#fff',
                  color: on ? '#1447e6' : '#1f2937', fontWeight: on ? 700 : 500,
                }}
              >
                {nameOf(b)}
              </button>
            );
          })}
        </div>

        {brand && (
          <div ref={stepsRef} role="region" aria-label={nameOf(brand)} data-testid="send-to-device-steps">
            {brand.note && <p style={{ margin: '14px 0 0' }}>{t(`planner.device.${brand.id}.note`)}</p>}
            {brand.blocks.map((block) => (
              <div key={block.id}>
                <h3 style={heading}>{t(`planner.device.on.${block.heading}`)}</h3>
                <ol style={{ margin: 0, paddingLeft: 22 }}>
                  {stepKeys(brand, block).map((key) => <li key={key} style={{ marginBottom: 4 }}>{t(key)}</li>)}
                </ol>
              </div>
            ))}
            <p style={{ margin: '12px 0 0', fontSize: 13, color: '#4b5563' }}>
              {t('planner.device.menus')}{' '}
              <a
                href={(locale === 'fr' && brand.help.fr) || brand.help.en} target="_blank" rel="noopener noreferrer"
                data-testid="send-to-device-help" style={{ color: '#1447e6', fontWeight: 700 }}
              >
                {t(locale === 'fr' && !brand.help.fr ? 'planner.device.helpEnglish' : 'planner.device.help')}
              </a>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

const heading = { fontSize: 14, fontWeight: 700, margin: '14px 0 6px' } as const;

export const stepKeys = (brand: Brand, block: Block): string[] => (
  Array.from({ length: block.steps }, (_, i) => `planner.device.${brand.id}.${block.id}.s${i + 1}`)
);
