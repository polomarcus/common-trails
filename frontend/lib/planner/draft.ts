import type { SessionContent } from '@/lib/planner/session';
import { rideOf } from '@/lib/planner/sports';

// The drawing in progress, kept in this browser only: closing the tab, signing
// in or losing the network must not lose an hour of work.

const PREFIX = 'cc_planner:';
const VERSION = 1;

/** See `drawingKey`. */
const keyOf = (drawing: string | null) => `${PREFIX}${drawing ?? 'new'}`;

/** What this tab last read or wrote under each key: anything else there belongs to another tab. */
const seen = new Map<string, string | null>();

export function saveDraft(drawing: string | null, content: SessionContent): void {
  try {
    if (!content.plan.points.length || !content.dirty) { clearDraft(drawing); return; }
    const round = (n: number) => Math.round(n * 1e6) / 1e6;
    const { choice: _, points, ...rest } = content.plan;
    // Without the lines that only serve to take a point away: the storage is small.
    const plan = { ...rest, choice: null, points: points.map(({ without: __, ...point }) => point) };
    const text = JSON.stringify(
      { v: VERSION, content: { ...content, plan } },
      (_, value) => (typeof value === 'number' ? round(value) : value),
    );
    localStorage.setItem(keyOf(drawing), text);
    seen.set(keyOf(drawing), text);
  } catch { /* storage full or refused: the drawing still works */ }
}

export function loadDraft(drawing: string | null): SessionContent | null {
  try {
    const text = localStorage.getItem(keyOf(drawing));
    seen.set(keyOf(drawing), text);
    const saved = JSON.parse(text ?? 'null');
    const plan = saved?.content?.plan;
    if (saved?.v !== VERSION || !plan?.points?.length || plan.legs?.length !== plan.points.length - 1) return null;
    // Kept before gravel and mountain bike were told apart: as its route says, or both.
    return { bikes: rideOf(saved.content.route?.sport ?? 'offroad').bikes, ...saved.content } as SessionContent;
  } catch {
    return null;
  }
}

/** On leaving the account: the next person on this browser starts with nothing. */
export function clearAllDrafts(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  } catch { /* nothing stored then */ }
}

/** Forgets what this tab kept, not what another one has put there since. */
export function clearDraft(drawing: string | null): void {
  const key = keyOf(drawing);
  try { if (localStorage.getItem(key) === seen.get(key)) localStorage.removeItem(key); } catch { /* nothing stored then */ }
}
