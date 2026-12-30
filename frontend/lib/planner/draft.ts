import type { SessionContent } from '@/lib/planner/session';

// The drawing in progress, kept in this browser only: closing the tab, signing
// in or losing the network must not lose an hour of work.

const PREFIX = 'cc_planner:';
const VERSION = 1;

/** `null`: a new drawing. Otherwise the route being edited. */
const keyOf = (routeId: string | null) => `${PREFIX}${routeId ?? 'new'}`;

export function saveDraft(routeId: string | null, content: SessionContent): void {
  try {
    if (!content.plan.points.length || !content.dirty) { clearDraft(routeId); return; }
    const round = (n: number) => Math.round(n * 1e6) / 1e6;
    const plan = { ...content.plan, choice: null };
    localStorage.setItem(keyOf(routeId), JSON.stringify(
      { v: VERSION, content: { ...content, plan } },
      (_, value) => (typeof value === 'number' ? round(value) : value),
    ));
  } catch { /* storage full or refused: the drawing still works */ }
}

export function loadDraft(routeId: string | null): SessionContent | null {
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(routeId)) ?? 'null');
    const plan = saved?.content?.plan;
    if (saved?.v !== VERSION || !plan?.points?.length || plan.legs?.length !== plan.points.length - 1) return null;
    return saved.content as SessionContent;
  } catch {
    return null;
  }
}

export function clearDraft(routeId: string | null): void {
  try { localStorage.removeItem(keyOf(routeId)); } catch { /* nothing stored then */ }
}
