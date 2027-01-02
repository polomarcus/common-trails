// @vitest-environment jsdom
/** A drawing session: edits in order, undo, and the draft kept in the browser. */
import { beforeEach, describe, expect, it } from 'vitest';
import { at, metresOf } from './helpers/trace-network';
import type { AskPlanner } from '@/lib/planner/client';
import { clearDraft, loadDraft, saveDraft } from '@/lib/planner/draft';
import { gpxFileName, planToGpx } from '@/lib/planner/gpx';
import { lineMetres, planLine } from '@/lib/planner/plan';
import type { PlannerRequest } from '@/lib/planner/service';
import { drawingKey, PlannerSession } from '@/lib/planner/session';
import type { Leg, LngLat } from '@/lib/planner/types';

/** An engine that joins two points through their middle, when told to. */
function slowEngine() {
  const waiting: (() => void)[] = [];
  const traced = (from: LngLat, to: LngLat): Leg => ({
    line: [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], to], straight: false, off: [] });
  const ask = ((request) => new Promise((resolve) => {
    if (request.op === 'snap') { resolve({ ok: true, answer: null } as never); return; }
    const answer = request.op === 'propose' ? [traced(request.from, request.to)]
      : request.op === 'move' ? [
        request.before && traced(request.before.line[0], request.via),
        request.after && traced(request.via, request.after.line[request.after.line.length - 1])]
      : null;
    waiting.push(() => resolve({ ok: true, answer } as never));
  })) as AskPlanner;
  const settle = async () => {
    for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 0)); waiting.shift()?.(); }
  };
  return { ask, settle };
}
const ROUTE = { id: 'r-1', name: 'Boucle', visibility: 'private' as const, sport: 'gravel' };
const norths = (session: PlannerSession) => session.getState().plan.points.map((p) => Math.round(metresOf(p.at)[1]));

describe('edits', () => {
  it('fast clicks are all kept, in order', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    for (const north of [0, 500, 900, 1300]) void session.append(at(0, north), 60);
    expect(session.getState().busy).toBe(true);
    await settle();
    expect(norths(session)).toEqual([0, 500, 900, 1300]);
    expect(session.getState()).toMatchObject({ busy: false, canUndo: true, dirty: true });
    expect(session.getState().plan.legs).toHaveLength(3);
  });

  it('undo during a search cancels that search only', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    void session.append(at(0, 0), 60);
    await settle();
    void session.append(at(0, 500), 60);
    session.undo();
    await settle();
    expect(norths(session)).toEqual([0]);
    expect(session.getState().busy).toBe(false);
  });

  it('the last leg drawn again in another sport: one undo brings back the leg and the sport', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    session.setSport({ sport: 'route', bikes: 'both' });
    void session.append(at(0, 0), 60);
    void session.append(at(0, 500), 60);
    await settle();
    const { plan } = session.getState();
    void session.redoLastIn('offroad');
    expect(session.getState().sport).toBe('route'); // not before there is something to show
    await settle();
    expect(session.getState()).toMatchObject({ sport: 'offroad', sportBefore: 'route' }); // to be said
    expect(session.getState().plan).not.toBe(plan);
    expect(norths(session)).toEqual([0, 500]);
    session.undo();
    expect(session.getState()).toMatchObject({ sport: 'route', sportBefore: null, plan });
    session.redo();
    expect(session.getState()).toMatchObject({ sport: 'offroad', sportBefore: 'route' }); // said again
    session.undo();
    session.undo(); // the steps before it are not touched
    expect(norths(session)).toEqual([0]);
    expect(session.getState().sport).toBe('route');
  });

  it('back off-road, the bikes are still the ones that were ticked', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    session.setSport({ sport: 'offroad', bikes: 'mtb' });
    session.setSport({ sport: 'route', bikes: 'mtb' });
    void session.append(at(0, 0), 60);
    void session.append(at(0, 500), 60);
    await settle();
    void session.redoLastIn('offroad');
    await settle();
    expect(session.getState()).toMatchObject({ sport: 'offroad', bikes: 'mtb' });
    session.undo();
    session.redo();
    expect(session.getState()).toMatchObject({ sport: 'offroad', bikes: 'mtb' });
  });

  it('undo and redo go through every step, and clearing can be undone', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    void session.append(at(0, 0), 60);
    void session.append(at(0, 500), 60);
    await settle();
    void session.pull(at(0, 250), at(300, 250), 60);
    await settle();
    expect(norths(session)).toEqual([0, 250, 500]);
    session.undo(); // the pull is one step: no stray point left on the line
    expect(norths(session)).toEqual([0, 500]);
    session.redo();
    expect(norths(session)).toEqual([0, 250, 500]);
    session.clear();
    expect(norths(session)).toEqual([]);
    session.undo();
    expect(norths(session)).toEqual([0, 250, 500]);
  });

  it('a change made while saving is still to save', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    void session.append(at(0, 0), 60);
    void session.append(at(0, 500), 60);
    await settle();
    const sent = session.getState().plan;
    session.markSaved(ROUTE, sent);
    expect(session.getState().dirty).toBe(false);
    void session.append(at(0, 900), 60);
    await settle();
    session.markSaved(ROUTE, sent);
    expect(session.getState().dirty).toBe(true);
  });

  it('undo during several searches cancels the last click, and does not wait for its answer', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    for (const north of [0, 500, 900, 1300]) void session.append(at(0, north), 60);
    session.undo();
    await settle();
    expect(norths(session)).toEqual([0, 500, 900]);
    // An engine that never answers holds nothing back once its edit is dropped.
    const mute = new PlannerSession(((request) => (request.op === 'snap'
      ? Promise.resolve({ ok: true, answer: null }) : new Promise(() => {}))) as AskPlanner);
    void mute.append(at(0, 0), 60);
    void mute.append(at(0, 500), 60);
    await settle();
    mute.undo();
    expect(mute.getState().busy).toBe(false);
    mute.setFollow(false);
    void mute.append(at(0, 900), 60);
    await settle();
    expect(norths(mute)).toEqual([0, 900]);
  });

  it('a way picked while the next one is searched stays picked', async () => {
    const { ask, settle } = slowEngine();
    const answers: Leg[][] = [];
    const session = new PlannerSession((async (request: PlannerRequest) => {
      const reply = await ask(request);
      if (request.op !== 'propose' || !reply.ok) return reply;
      const leg = (reply.answer as Leg[])[0];
      answers.push([leg, { ...leg, line: [leg.line[0], at(300, 1000), leg.line[2]] }]);
      return { ok: true, answer: answers[answers.length - 1] };
    }) as AskPlanner);
    void session.append(at(0, 0), 60);
    void session.append(at(0, 2000), 60);
    await settle();
    void session.append(at(0, 4000), 60);
    await new Promise((r) => setTimeout(r, 0)); // the search has started, on the first way
    expect(session.getState().busy).toBe(true);
    session.pick(1);
    expect(session.getState().plan.legs[0]).toBe(answers[0][1]); // at once
    await settle();
    expect(session.getState().plan.legs).toEqual([answers[0][1], answers[1][0]]);
    session.undo();
    expect(session.getState().plan.legs).toEqual([answers[0][1]]);
  });

  it('clearing a saved route starts another drawing, and undo brings the route back with it', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    void session.append(at(0, 0), 60);
    void session.append(at(0, 500), 60);
    await settle();
    session.markSaved(ROUTE, session.getState().plan);
    expect(drawingKey(session.getState())).toBe('r-1');
    const { drawing } = session;
    session.clear();
    expect(session.getState()).toMatchObject({ route: null, name: '', dirty: false });
    expect(drawingKey(session.getState())).toBeNull();
    expect(session.drawing).not.toBe(drawing);
    session.undo();
    expect(session.getState()).toMatchObject({ route: ROUTE, name: 'Boucle', dirty: false });
    session.redo();
    expect(session.getState()).toMatchObject({ route: null, name: '' });
  });

  it('another sport is a change to save, but not on an empty map', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    session.setSport({ sport: 'running', bikes: 'both' });
    expect(session.getState().dirty).toBe(false);
    void session.append(at(0, 0), 60);
    void session.append(at(0, 500), 60);
    await settle();
    session.markSaved(ROUTE, session.getState().plan);
    session.setSport({ sport: 'running', bikes: 'both' });
    expect(session.getState().dirty).toBe(false);
    session.setSport({ sport: 'route', bikes: 'both' });
    expect(session.getState().dirty).toBe(true);
  });

  it('a route renamed elsewhere takes its new name, unless it was renamed here too', () => {
    const session = new PlannerSession(slowEngine().ask);
    session.markSaved(ROUTE, session.getState().plan);
    session.setRoute({ ...ROUTE, name: 'Tour du lac', visibility: 'unlisted' });
    expect(session.getState()).toMatchObject({ name: 'Tour du lac', route: { visibility: 'unlisted' } });
    session.setName('Le mien');
    session.setRoute({ ...ROUTE, name: 'Encore un autre' });
    expect(session.getState().name).toBe('Le mien');
  });
});

describe('the draft', () => {
  beforeEach(() => localStorage.clear());

  it('gives the drawing back, and one drawing never replaces another', async () => {
    const { ask, settle } = slowEngine();
    const session = new PlannerSession(ask);
    void session.append(at(0, 0), 60);
    void session.append(at(0, 500), 60);
    await settle();
    saveDraft(null, session.getState());
    expect(loadDraft('r-1')).toBeNull();
    const again = new PlannerSession(ask);
    again.load(loadDraft(null)!);
    expect(norths(again)).toEqual([0, 500]);
    expect(lineMetres(planLine(again.getState().plan))).toBeCloseTo(500, 0);
    void again.append(at(0, 900), 60); // and it can go on
    await settle();
    expect(new Set(again.getState().plan.points.map((p) => p.id)).size).toBe(3);
    clearDraft(null);
    expect(loadDraft(null)).toBeNull();
  });

  it('keeps nothing of an empty or already saved drawing', async () => {
    const session = new PlannerSession(slowEngine().ask);
    saveDraft(null, session.getState());
    expect(localStorage).toHaveLength(0);
  });

  it.each(['{', '{"v":1}', '{"v":2,"content":{}}', '{"v":1,"content":{"plan":{"points":[1,2],"legs":[]}}}'])('ignores a damaged one: %s', (raw) => {
    localStorage.setItem('cc_planner:new', raw);
    expect(loadDraft(null)).toBeNull();
  });
});

describe('the GPX', () => {
  it('is valid whatever the name, with the altitudes when they are known', () => {
    const gpx = planToGpx('Garrigue & <vignes> "\u0007"', { sport: 'running', bikes: 'both' }, [[3, 43, 12.5], [3.1, 43.1]]);
    const doc = new DOMParser().parseFromString(gpx, 'application/xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.querySelector('trk > name')!.textContent).toBe('Garrigue & <vignes> ""');
    expect(doc.querySelector('trk > type')!.textContent).toBe('running');
    const [first, second] = [...doc.querySelectorAll('trkpt')];
    expect([first.getAttribute('lat'), first.getAttribute('lon'), first.textContent]).toEqual(['43', '3', '12.5']);
    expect(second.querySelector('ele')).toBeNull();
  });

  it('has a file name that every device accepts', () => {
    expect(gpxFileName('Boucle des Cévennes : été / n°2')).toBe('Boucle-des-Cevennes-ete-n-2.gpx');
    expect(gpxFileName('🚴')).toBe('itineraire.gpx');
  });
});
