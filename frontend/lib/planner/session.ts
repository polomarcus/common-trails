import type { Visibility } from '@/lib/my-routes';
import type { AskPlanner } from '@/lib/planner/client';
import {
  EMPTY_PLAN, appendPoint, backToStart, insertPoint, movePoint, pickOption, redoLast, removePoint, reversePlan, thereAndBack,
  type EditContext, type Edited, type Plan, type PlanNotice,
} from '@/lib/planner/plan';
import type { Ride } from '@/lib/planner/sports';
import type { Bikes, LngLat, PlannerSport } from '@/lib/planner/types';

export interface SessionState {
  plan: Plan;
  sport: PlannerSport;
  bikes: Bikes;
  /** Follow the traces, or draw straight lines. */
  follow: boolean;
  /** A search is running. */
  busy: boolean;
  notice: PlanNotice;
  /** The notice is about the last leg, which can be drawn again in another sport. */
  onLast: boolean;
  /** The last leg was just drawn again, and the sport was this one before: to be said. */
  sportBefore: PlannerSport | null;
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

export interface SavedRoute {
  id: string;
  /** The one in the account. The drawing may have been renamed since. */
  name: string;
  visibility: Visibility;
  sport: string;
  /** The trace this drawing started from: the server refuses to replace another one. */
  revision?: string | null;
}

export type SessionContent = Pick<SessionState, 'plan' | 'sport' | 'bikes' | 'name' | 'route' | 'copiedFrom' | 'dirty'>;

/** What is worth keeping of a session: not a search under way, nor a message. */
export const contentOf = ({ plan, sport, bikes, name, route, copiedFrom, dirty }: SessionContent): SessionContent => (
  { plan, sport, bikes, name, route, copiedFrom, dirty });

/** Whose drawing it is. "Clear" starts another one, "undo" comes back to the first. */
type Identity = Pick<SessionState, 'name' | 'route' | 'copiedFrom' | 'dirty'>;
const NOBODYS: Identity = { name: '', route: null, copiedFrom: null, dirty: false };
/** One step of the history. `identity` and `sport`: when the step changed them. */
interface Step { plan: Plan; identity?: Identity; sport?: PlannerSport }
interface WaitingEdit { dropped: boolean; drop: () => void }

const HISTORY_LENGTH = 100;

const COPY = 'copy-';

/** Under which name a drawing is kept and found again: its route, or a copy of one. Null = a new one.
 *  A copy has its own: the route may be open, and changing, in another tab. */
export const drawingKey = ({ route, copiedFrom }: Identity): string | null => (
  route?.id ?? (copiedFrom && `${COPY}${copiedFrom}`));

/** The route of a key, and where its drawings may be kept, that key first. */
export function readKey(key: string): { routeId: string; keys: string[] } {
  const routeId = key.startsWith(COPY) ? key.slice(COPY.length) : key;
  return { routeId, keys: routeId === key ? [key, `${COPY}${key}`] : [key, routeId] };
}

/**
 * One drawing session. Edits run one after the other, each on the result of the
 * previous one: a quick rider never loses a click, and a slow answer never
 * lands on a plan that has changed since.
 */
export class PlannerSession {
  private state: SessionState = {
    plan: EMPTY_PLAN, sport: 'offroad', bikes: 'both', follow: true, busy: false, notice: null, onLast: false, sportBefore: null,
    canUndo: false, canRedo: false, name: '', route: null, copiedFrom: null, dirty: false,
  };
  private past: Step[] = [];
  private future: Step[] = [];
  private queue: Promise<void> = Promise.resolve();
  private waiting: WaitingEdit[] = [];
  /** Ways picked while an edit was running on the plan before them. */
  private picked: [Plan['choice'], number][] = [];
  /** Another number = another drawing: an answer about the first one is not for it. */
  drawing = 0;
  private listeners = new Set<() => void>();

  constructor(private readonly ask: AskPlanner) {}

  getState = (): SessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<SessionState>): void {
    const about = 'notice' in patch ? { onLast: false, sportBefore: null } : null; // they go with the notice
    this.state = { ...this.state, ...about, ...patch, canUndo: this.past.length > 0, canRedo: this.future.length > 0 };
    for (const listener of this.listeners) listener();
  }

  private identity(): Identity {
    const { name, route, copiedFrom, dirty } = this.state;
    return { name, route, copiedFrom, dirty };
  }

  /** Records a new plan as one step that "undo" takes back. */
  private commit(plan: Plan, notice: PlanNotice, onLast: boolean, sport?: PlannerSport): void {
    if (plan === this.state.plan) { this.set({ notice, onLast }); return; }
    const sportBefore = sport ? this.state.sport : null;
    this.past = [...this.past, { plan: this.state.plan, sport: sportBefore ?? undefined }].slice(-HISTORY_LENGTH);
    this.future = [];
    this.set({ plan, notice, onLast, sportBefore, dirty: true, ...(sport && { sport }) });
  }

  /** Runs an edit after the ones already waiting. `onLast`: it draws the last leg. `sport`: it changes it. */
  private edit(
    reach: number, run: (plan: Plan, ctx: EditContext) => Promise<Edited> | Edited,
    { onLast = false, sport: other }: { onLast?: boolean; sport?: PlannerSport } = {},
  ): Promise<void> {
    let stop = () => {};
    const stopped = new Promise<null>((resolve) => { stop = () => resolve(null); });
    const edit: WaitingEdit = { dropped: false, drop: () => { edit.dropped = true; stop(); } };
    this.waiting.push(edit);
    this.set({ busy: true });
    this.queue = this.queue.then(async () => {
      if (edit.dropped) return;
      const { follow, plan } = this.state;
      const sport = other ?? this.state.sport;
      this.picked = [];
      // Dropped while it runs: the next one does not wait for an answer nobody wants.
      const edited = await Promise.race([run(plan, { ask: this.ask, sport, follow, reach }), stopped]);
      if (!edited || edit.dropped) return;
      if (edited.plan === plan) this.set({ notice: edited.notice, onLast });
      else this.commit(this.picked.reduce((done, [choice, option]) => pickOption(done, option, choice), edited.plan), edited.notice, onLast, other);
    }).catch((error) => {
      console.error('[planner] edit failed:', error);
    }).finally(() => {
      this.waiting = this.waiting.filter((other) => other !== edit);
      this.set({ busy: this.searching });
    });
    return this.queue;
  }

  private get searching(): boolean { return this.waiting.some((edit) => !edit.dropped); }

  /** What is on its way belongs to the drawing that was here. */
  private startOver(): void {
    this.drawing++;
    for (const edit of this.waiting) edit.drop();
    this.set({ busy: false });
  }

  append(at: LngLat, reach: number) {
    return this.edit(reach, (plan, ctx) => appendPoint(plan, at, ctx), { onLast: true });
  }

  /** The last leg again, in another sport. One "undo" brings back the leg and the sport. */
  redoLastIn(sport: PlannerSport) {
    return this.edit(0, (plan, ctx) => (plan.legs.length ? redoLast(plan, ctx) : { plan, notice: null }), { onLast: true, sport });
  }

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
    return this.edit(0, (plan, ctx) => (plan.points.length > 1 ? backToStart(plan, ctx) : { plan, notice: null }), { onLast: true });
  }

  thereAndBack() { return this.edit(0, (plan) => ({ plan: thereAndBack(plan), notice: null })); }

  reverse() { return this.edit(0, (plan) => ({ plan: reversePlan(plan), notice: null })); }

  /** Choosing among the proposals is not a step of its own. */
  pick(option: number): void {
    const { choice } = this.state.plan;
    const plan = pickOption(this.state.plan, option);
    if (plan === this.state.plan) return;
    this.picked.push([choice, option]);
    this.set({ plan, dirty: true });
  }

  undo(): void {
    // A search is running: undoing means "not that one".
    const last = this.waiting.filter((edit) => !edit.dropped).pop();
    if (last) { last.drop(); this.set({ busy: this.searching }); return; }
    this.go(this.past, this.future);
  }

  redo(): void { if (!this.searching) this.go(this.future, this.past); }

  private go(from: Step[], to: Step[]): void {
    const step = from.pop();
    if (!step) return;
    const sportBefore = from === this.future ? this.state.sport : null; // done again: said again
    to.push({ plan: this.state.plan, identity: step.identity && this.identity(), sport: step.sport && this.state.sport });
    if (step.identity) this.drawing++;
    this.set({ plan: step.plan, notice: null, dirty: true, ...(step.sport && { sport: step.sport, sportBefore }), ...step.identity });
  }

  /** Starts another drawing. "Undo" brings this one back whole, with its route. */
  clear(): void {
    this.startOver();
    const { plan } = this.state;
    if (plan.points.length) this.past = [...this.past, { plan, identity: this.identity() }].slice(-HISTORY_LENGTH);
    this.future = [];
    this.set({ plan: { ...EMPTY_PLAN, nextId: plan.nextId }, notice: null, ...NOBODYS });
  }

  load(content: SessionContent): void {
    this.startOver();
    this.past = [];
    this.future = [];
    this.set({ ...content, notice: null });
  }

  /** `plan`: what was sent. Edits made while it was being sent are still to save. */
  markSaved(route: SavedRoute, plan: Plan): void {
    this.set({ route, name: route.name, copiedFrom: null, dirty: plan !== this.state.plan });
  }

  /** The route as the account has it now: it may have been renamed or shared elsewhere since.
   *  The trace on screen is still the one it started from. */
  setRoute(route: SavedRoute): void {
    const { route: before, name } = this.state;
    if (before?.id !== route.id) return;
    this.set({ route: { ...route, revision: before.revision }, name: name === before.name ? route.name : name });
  }

  /** The route is no longer in the account: this is a new drawing, to save as such. */
  forgetRoute(): void { this.set({ route: null, dirty: true }); }

  /** Another trace was saved for this route elsewhere: this one goes on as a copy, and both remain. */
  becomeCopy(name: string): void {
    this.set({ route: null, copiedFrom: this.state.route?.id ?? null, name, dirty: true });
  }

  setName(name: string): void { this.set({ name, dirty: true }); }

  setSport({ sport, bikes }: Ride): void {
    const { sport: before, bikes: bikesBefore, plan, dirty, follow } = this.state;
    if (sport === before) {
      // The other bike takes the same paths: nothing to say about the line.
      if (bikes !== bikesBefore) this.set({ bikes, dirty: dirty || plan.points.length > 0 });
      return;
    }
    // The line stays: it was chosen. But it may not be a way for this sport.
    this.set({ sport, bikes, dirty: dirty || plan.points.length > 0, notice: follow && plan.legs.length ? 'other-sport' : null });
  }

  setFollow(follow: boolean): void { this.set({ follow, notice: null }); }

  /** Known before the first click: the lines will be straight. */
  warnUnavailable(): void { this.set({ notice: 'unavailable' }); }
}
