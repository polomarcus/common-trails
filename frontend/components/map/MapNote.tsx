'use client';

import React from 'react';
import { useT } from '@/lib/i18n';

interface MapNoteProps {
  testId: string;
  text: string;
  onClose: () => void;
  /** Focus the close button: what the visitor was using has just gone. */
  takeFocus?: boolean;
}

/** One short message at the top of the map, up until the visitor closes it. */
export default function MapNote({ testId, text, onClose, takeFocus = false }: MapNoteProps) {
  const t = useT();
  return (
    <div
      data-testid={testId}
      role="status"
      style={{
        position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)',
        zIndex: 51, background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d',
        borderRadius: 8, padding: '6px 10px', fontSize: 12, maxWidth: 'calc(100vw - 32px)',
        display: 'flex', alignItems: 'center', gap: 8,
      }}
    >
      <span style={{ overflowWrap: 'anywhere' }}>{text}</span>
      <button
        type="button"
        autoFocus={takeFocus}
        onClick={onClose}
        aria-label={t('common.close')}
        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#92400e', fontSize: 14, padding: 0 }}
      >
        ×
      </button>
    </div>
  );
}
