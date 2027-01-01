'use client';

import React, { useRef, useState } from 'react';
import { deleteActivity } from '@/lib/activity-delete';
import { useT } from '@/lib/i18n';

interface DeleteActivityProps {
  id: string;
  name: string;
  /** Undated traces never are on the community map: don't talk about it. */
  undated: boolean;
  onDeleted: (id: string) => void;
}

const button: React.CSSProperties = {
  padding: '7px 14px', borderRadius: 8, fontSize: 12, fontWeight: 600, border: 'none', cursor: 'pointer',
};

/**
 * « Supprimer cette trace », then a confirmation in the card that says what
 * happens next. Mount it with `key={id}`: another trace starts from scratch.
 */
export default function DeleteActivity({ id, name, undated, onDeleted }: DeleteActivityProps) {
  const t = useT();
  const [step, setStep] = useState<'idle' | 'confirm' | 'deleting' | 'error'>('idle');
  const cancelled = useRef(false);

  if (step === 'idle') {
    return (
      <button
        type="button"
        autoFocus={cancelled.current} // back from the confirmation
        data-testid="activity-delete"
        onClick={() => setStep('confirm')}
        style={{ ...button, background: '#fff', color: '#c0392b', border: '1px solid #e6b8b3' }}
      >
        {t('map.activity.delete')}
      </button>
    );
  }

  // `aria-disabled`, not `disabled`: a disabled button loses the keyboard focus,
  // and a failed deletion would leave the visitor nowhere.
  const deleting = step === 'deleting';
  const cancel = () => {
    if (deleting) return;
    cancelled.current = true;
    setStep('idle');
  };
  const confirm = async () => {
    if (deleting) return;
    setStep('deleting');
    try {
      await deleteActivity(id);
    } catch {
      setStep('error');
      return;
    }
    onDeleted(id);
  };

  return (
    <div
      role="alertdialog"
      aria-labelledby="activity-delete-title"
      aria-describedby="activity-delete-text"
      data-testid="activity-delete-confirm"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } }}
      style={{ flexBasis: '100%', background: '#fdf3f2', borderRadius: 8, padding: '10px 12px', fontSize: 12, color: '#333', lineHeight: 1.45 }}
    >
      <div id="activity-delete-title" style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
        {t('map.activity.deleteTitle', { name })}
      </div>
      <p id="activity-delete-text" style={{ margin: '4px 0 10px' }}>
        {t(undated ? 'map.activity.deleteTextPrivate' : 'map.activity.deleteText')}
      </p>
      {step === 'error' && (
        <p role="alert" data-testid="activity-delete-error" style={{ margin: '0 0 10px', color: '#c0392b' }}>
          {t('map.activity.deleteError')}
        </p>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          data-testid="activity-delete-yes"
          aria-disabled={deleting}
          onClick={() => { void confirm(); }}
          style={{ ...button, background: '#c0392b', color: '#fff', opacity: deleting ? 0.7 : 1, cursor: deleting ? 'wait' : 'pointer' }}
        >
          {t(deleting ? 'map.activity.deleting' : 'map.activity.deleteYes')}
        </button>
        <button
          type="button"
          autoFocus // the safe answer: Enter alone deletes nothing
          data-testid="activity-delete-no"
          aria-disabled={deleting}
          onClick={cancel}
          style={{ ...button, background: '#f0f0f0', color: '#555' }}
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
