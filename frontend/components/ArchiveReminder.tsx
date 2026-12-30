'use client';

/**
 * "Remind me in 3 days" for the archive Strava or Garmin is preparing: people
 * ask for it, leave the site, and nothing brought them back when it arrived.
 * One email, dropped as soon as the archive is uploaded (backend
 * `app/api/reminders.py`). Logged-in riders only: we need the address.
 */
import { useEffect, useState } from 'react';
import { API_URL } from '@/lib/api-client';
import { ARCHIVE_ACCEPTED_EVENT } from '@/lib/archive-pending';
import { useI18n } from '@/lib/i18n';

type State = { dueAt: string | null } | 'loading' | 'unavailable';

async function call(method: 'GET' | 'POST' | 'DELETE'): Promise<{ dueAt: string | null }> {
  const resp = await fetch(`${API_URL}/me/archive-reminder`, { method, credentials: 'include' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return { dueAt: (await resp.json()).due_at };
}

export default function ArchiveReminder() {
  const { t, locale } = useI18n();
  const [state, setState] = useState<State>('loading');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    const read = () => {
      call('GET').then((s) => { if (!gone) setState(s); }, () => { if (!gone) setState('unavailable'); });
    };
    read();
    // The server drops the reminder when the archive arrives: say so here too.
    window.addEventListener(ARCHIVE_ACCEPTED_EVENT, read);
    return () => { gone = true; window.removeEventListener(ARCHIVE_ACCEPTED_EVENT, read); };
  }, []);

  const change = async (method: 'POST' | 'DELETE') => {
    setBusy(true);
    setFailed(false);
    try { setState(await call(method)); } catch { setFailed(true); }
    setBusy(false);
  };

  if (typeof state === 'string') return null;
  const date = state.dueAt && new Date(state.dueAt).toLocaleDateString(
    locale === 'en' ? 'en-GB' : 'fr-FR',
    { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Paris' },
  );
  return (
    <div data-testid="archive-reminder" style={{
      marginTop: 12, padding: '12px 14px', borderRadius: 10,
      background: 'rgba(46,204,113,0.06)', border: '1px solid rgba(46,204,113,0.2)',
      display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10,
    }}>
      <p role="status" style={{ flex: '1 1 220px', margin: 0, color: 'rgba(255,255,255,0.75)', fontSize: 12.5, lineHeight: 1.5 }}>
        {date ? t('strava.reminder.set', { date }) : t('strava.reminder.offer')}
      </p>
      <button
        type="button"
        data-testid={date ? 'archive-reminder-cancel' : 'archive-reminder-ask'}
        disabled={busy}
        onClick={() => change(date ? 'DELETE' : 'POST')}
        style={{
          padding: '9px 14px', borderRadius: 10, fontSize: 12.5, fontWeight: 700,
          cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.6 : 1,
          background: date ? 'transparent' : 'rgba(46,204,113,0.16)',
          color: date ? 'rgba(255,255,255,0.6)' : '#2ecc71',
          border: date ? '1px solid rgba(255,255,255,0.18)' : '1px solid rgba(46,204,113,0.4)',
        }}
      >
        {t(date ? 'strava.reminder.cancel' : 'strava.reminder.ask')}
      </button>
      {failed && (
        <p role="alert" style={{ flexBasis: '100%', margin: 0, color: '#fca5a5', fontSize: 12 }}>
          {t('strava.reminder.failed')}
        </p>
      )}
    </div>
  );
}
