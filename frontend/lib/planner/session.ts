import type { Visibility } from '@/lib/my-routes';
import type { AskPlanner } from '@/lib/planner/client';
import {
  EMPTY_PLAN, appendPoint, backToStart, insertPoint, movePoint, pickOption, removePoint, reversePlan,
  type EditContext, type Edited, type Plan, type PlanNotice,
} from '@/lib/planner/plan';
import type { LngLat, PlannerSport } from '@/lib/planner/types';

export interface SessionState {
  plan: Plan;
  sport: PlannerSport;
  /** Follow the traces, or draw straight lines. */
  follow: boolean;
  /** A search is running. */
  busy: boolean;
  notice: PlanNotice;
  canUndo: boolean;
  canRedo: boolean;
  name: string;
  /** The route in the rider's account, null for a new drawing. */
  route: SavedRoute | null;
  /** The route this drawing started from, when it belongs to someone else. */
  copiedFrom: string | null;
  /** Changed since it was loaded or saved. */
  dirty: boolean;
}

export interface SavedRoute { id: string; visibility: Visibility; sport: string }

export type SessionContent = Pick<SessionState, 'plan' | 'sport' | 'name' | 'route' | 'copiedFrom' | 'dirty'>;

const HISTORY_LENGTH = 100;

/**
 * One drawing session. Edits run one after the other, each on the result of the
 * previous one: a quick rider never loses a click, and a slow answer never
 * lands on a plan that has changed since.
 */
export class PlannerSession {
  private state: SessionState = {
    plan: EMPTY_PLAN, sport: 'offroad', follow: true, busy: false, notice: null,
    canUndo: false, canRedo: false, name: '', route: null, copiedFrom: null, dirty: false,
  };
  private past: Plan[] = [];
  private future: Plan[] = [];
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  /** Bumped to drop the edits still waiting. */
  private generation = 0;
  private listeners = new Set<() => void>();

  constructor(private readonly ask: AskPlanner) {}

  getState = (): SessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch, canUndo: this.past.length > 0, canRedo: this.future.length > 0 };
    for (const listener of this.listeners) listener();
  }

  /** Records a new plan as one step that "undo" takes back. */
  private commit(plan: Plan, notice: PlanNotice): void {
    if (plan === this.state.plan) { this.set({ notice }); return; }
    this.past = [...this.past, this.state.plan].slice(-HISTORY_LENGTH);
    this.future = [];
    this.set({ plan, notice, dirty: true });
  }

  /** Runs an edit after the ones already waiting. */
  private edit(reach: number, run: (plan: Plan, ctx: EditContext) => Promise<Edited> | Edited): Promise<void> {
    const { generation } = this;
    this.pending++;
    this.set({ busy: true });
    this.queue = this.queue.then(async () => {
      if (generation !== this.generation) return;
      const { sport, follow, plan } = this.state;
      const edited = await run(plan, { ask: this.ask, sport, follow, reach });
      if (generation === this.generation) this.commit(edited.plan, edited.notice);
    }).catch((error) => {
      console.error('[planner] edit failed:', error);
    }).finally(() => {
      this.pending--;
      this.set({ busy: this.pending > 0 });
    });
    return this.queue;
  }

  private dropPending(): void { this.generation++; }

  append(at: LngLat, reach: number) { return this.edit(reach, (plan, ctx) => appendPoint(plan, at, ctx)); }

  move(id: number, at: LngLat, reach: number) {
    return this.edit(reach, (plan, ctx) => {
      const index = plan.points.findIndex((p) => p.id === id);
      return index < 0 ? { plan, notice: null } : movePoint(plan, index, at, ctx);
    });
  }

  remove(id: number) {
    return this.edit(0, (plan, ctx) => {
      const index = plan.points.findIndex((p) => p.id === id);
      return index < 0 ? { plan, notice: null } : removePoint(plan, index, ctx);
    });
  }

  /** A point on the line: the line does not change. */
  insert(at: LngLat) {
    return this.edit(0, (plan) => ({ plan: insertPoint(plan, at)?.plan ?? plan, notice: null }));
  }

  /** Pulls the line from one place to another: one gesture, one "undo". */
  pull(from: LngLat, to: LngLat, reach: number) {
    return this.edit(reach, async (plan, ctx) => {
      const inserted = insertPoint(plan, from);
      if (!inserted) return { plan, notice: null };
      const moved = await movePoint(inserted.plan, inserted.index, to, ctx);
      // Refused: do not leave a stray point behind.
      return moved.plan === inserted.plan ? { plan, notice: moved.notice } : moved;
    });
  }

  backToStart() {
    return this.edit(0, (plan, ctx) => (plan.points.length > 1 ? backToStart(plan, ctx) : { plan, notice: null }));
  }

  reverse() { return this.edit(0, (plan) => ({ plan: reversePlan(plan), notice: null })); }

  /** Choosing among the proposals is not a step of its own. */
  pick(option: number): void {
    const plan = pickOption(this.state.plan, option);
    if (plan !== this.state.plan) this.set({ plan, dirty: true });
  }

  undo(): void {
    // A search is running: undoing means "not that one".
    if (this.pending > 0) { this.dropPending(); return; }
    const previous = this.past.pop();
    if (!previous) return;
    this.future.push(this.state.plan);
    this.set({ plan: previous, notice: null, dirty: true });
  }

  redo(): void {
    if (this.pending > 0) return;
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.state.plan);
    this.set({ plan: next, notice: null, dirty: true });
  }

  /** Starts over. "Undo" brings the drawing back, not the link with the saved route. */
  clear(): void {
    this.dropPending();
    if (this.state.plan.points.length) this.commit({ ...EMPTY_PLAN, nextId: this.state.plan.nextId }, null);
    this.set({ name: '', route: null, copiedFrom: null, dirty: false });
  }

  load(content: SessionContent): void {
    this.dropPending();
    this.past = [];
    this.future = [];
    this.set({ ...content, notice: null });
  }

  /** `plan`: what was sent. Edits made while it was being sent are still to save. */
  markSaved(route: SavedRoute, name: string, plan: Plan): void {
    this.set({ route, name, copiedFrom: null, dirty: plan !== this.state.plan });
  }

  /** Changed on the server already: sharing is not an edit of the drawing. */
  setVisibility(visibility: Visibility): void {
    if (this.state.route) this.set({ route: { ...this.state.route, visibility } });
  }

  setName(name: string): void { this.set({ name, dirty: true }); }

  setSport(sport: PlannerSport): void { this.set({ sport }); }

  setFollow(follow: boolean): void { this.set({ follow, notice: null }); }

  dismissNotice(): void { this.set({ notice: null }); }
}
