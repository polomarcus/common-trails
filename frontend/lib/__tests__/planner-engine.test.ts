/**
 * The drawing engine, on an invented network. The promise made to riders: a
 * proposed way only uses paths that someone took in that sport, and an edit
 * never moves what was drawn elsewhere.
 */
import { describe, expect, it, vi } from 'vitest';
import { at, EXTENT, metresOf, networkTile, Z, type Way } from './helpers/trace-network';
import { buildGraph, type Graph } from '@/lib/planner/network-graph';
import { proposeLegs, snapToTrace } from '@/lib/planner/routing';
import { answerRequest } from '@/lib/planner/service';
import type { NetworkStore } from '@/lib/planner/network-store';
import {
  appendPoint, backToStart, EMPTY_PLAN, insertPoint, isLoop, lineMetres, movePoint, offTraceMetres, otherWaysBack, thereAndBack,
  pickOption, planFromLine, planLine, planPieces, redoLast, removePoint, reversePlan, type EditContext, type Plan,
} from '@/lib/planner/plan';
import type { AskPlanner } from '@/lib/planner/client';
import type { Leg, LngLat, PlannerSport } from '@/lib/planner/types';

const graph = (ways: Way[], sport: PlannerSport = 'offroad') => buildGraph([networkTile(ways)], Z, EXTENT, sport);

/** The editing functions on the real engine, without the worker. */
function editing(ways: Way[], sport: PlannerSport = 'offroad'): EditContext {
  const built = new Map<PlannerSport, Graph>();
  const graphFor = async (_: LngLat[], s: PlannerSport) => built.get(s) ?? built.set(s, graph(ways, s)).get(s)!;
  const store = { graphFor } as unknown as NetworkStore;
  const ask = ((request) => answerRequest(store, request)) as AskPlanner;
  return { ask, sport, follow: true, reach: 60 };
}

const draw = async (ctx: EditContext, ...points: [number, number][]) => {
  let plan: Plan = EMPTY_PLAN;
  for (const [east, north] of points) plan = (await appendPoint(plan, at(east, north), ctx)).plan;
  return plan;
};
/** Farthest north and south reached, in metres. */
const northOf = (line: LngLat[]) => {
  const norths = line.map((p) => metresOf(p)[1]);
  return [Math.min(...norths), Math.max(...norths)];
};

// A straight path west to east, and a detour to the north of it.
const DIRECT: Way = { through: [[-3000, 0], [3000, 0]], offroad: 9 };
const NORTH: Way = { through: [[-2000, 0], [-2000, 600], [2000, 600], [2000, 0]], offroad: 7 };

describe('proposals', () => {
  it('follow the traces, the best first, and really differ', () => {
    const ways = proposeLegs(graph([DIRECT, NORTH]), at(-3000, 0), at(3000, 0), 3);
    expect(ways).toHaveLength(2);
    expect(lineMetres(ways[0].line)).toBeGreaterThan(5900);
    expect(lineMetres(ways[0].line)).toBeLessThan(6100);
    expect(northOf(ways[1].line)[1]).toBeGreaterThan(580);
    expect(ways.every((w) => !w.straight && !w.off.length)).toBe(true);
  });

  it('never turn where two paths cross without anyone turning (a bridge)', () => {
    const over: Way = { through: [[0, -2000], [0, 2000]], offroad: 9, bridge: true };
    expect(proposeLegs(graph([DIRECT, over]), at(-2000, 0), at(0, 2000), 3)).toEqual([]);
    // The same crossing, once someone has turned there.
    expect(proposeLegs(graph([DIRECT, { ...over, bridge: false }]), at(-2000, 0), at(0, 2000), 3)).toHaveLength(1);
  });

  it('say nothing where nobody went, even next door', () => {
    const elsewhere: Way = { through: [[-3000, 2500], [3000, 2500]], offroad: 9 };
    expect(proposeLegs(graph([DIRECT, elsewhere]), at(0, 0), at(0, 2500), 3)).toEqual([]);
  });

  it('do not go against a busy one-way path when there is another', () => {
    const oneWay: Way = { ...DIRECT, through: [[3000, 0], [-3000, 0]], oneWay: true, offroad: 12 };
    const [against] = proposeLegs(graph([oneWay, NORTH]), at(-2000, 0), at(2000, 0), 1);
    expect(northOf(against.line)[1]).toBeGreaterThan(580);
    const [along] = proposeLegs(graph([oneWay, NORTH]), at(2000, 0), at(-2000, 0), 1);
    expect(northOf(along.line)[1]).toBeLessThan(30);
  });

  it('keep to the paths of the sport', () => {
    const trail: Way = { ...DIRECT, offroad: 12 };
    const road: Way = { ...NORTH, offroad: 0, route: 9 };
    const roadWay = proposeLegs(graph([trail, road], 'route'), at(-2000, 0), at(2000, 0), 3);
    expect(roadWay).toHaveLength(1);
    expect(northOf(roadWay[0].line)[1]).toBeGreaterThan(580);
    expect(proposeLegs(graph([trail, road], 'running'), at(-2000, 0), at(2000, 0), 3)).toEqual([]);
    // Off-road riders do take a road to link two paths.
    const linked = [{ ...trail, through: [[-3000, 0], [-2000, 0]] } as Way, road];
    expect(proposeLegs(graph(linked, 'offroad'), at(-3000, 0), at(2000, 600), 1)).toHaveLength(1);
  });

  // As many road rides on both; the direct one is loved by gravel bikes too: likely a track.
  const TRACK: Way = { ...DIRECT, route: 5, offroad: 9 };
  const roadAt = (north: number): Way => ({ through: [[-2000, 0], [-2000, north], [2000, north], [2000, 0]], route: 5 });

  it('keep a road bike off a path that is mostly ridden off-road, unless it is the only one', () => {
    const [way] = proposeLegs(graph([TRACK, roadAt(300)], 'route'), at(-2000, 0), at(2000, 0), 1);
    expect(northOf(way.line)[1]).toBeGreaterThan(280);
    expect(proposeLegs(graph([TRACK], 'route'), at(-2000, 0), at(2000, 0), 1)).toHaveLength(1);
  });

  it('a busy way that is too long does not hide a quiet shorter one', () => {
    const busy: Way = { ...roadAt(1700), route: 15 };
    const quiet: Way = { ...roadAt(-900), route: 1 };
    const ways = proposeLegs(graph([{ ...DIRECT, route: 9, offroad: 0 }, busy, quiet], 'route'), at(-2000, 0), at(2000, 0), 3);
    expect(ways.map((way) => Math.round(northOf(way.line)[way === ways[0] ? 1 : 0] / 100))).toEqual([0, -9]);
  });

  it('but not at any price: gravel bikes ride good roads too', () => {
    // 30 % longer: the direct way comes first, the other one is still offered.
    const ways = proposeLegs(graph([TRACK, roadAt(600)], 'route'), at(-2000, 0), at(2000, 0), 3);
    expect(ways.map((way) => Math.round(northOf(way.line)[1] / 100))).toEqual([0, 6]);
    // Also when it is over 1.5 times as long, which rules out any other way: tracks cost up to 2 times more.
    const far = proposeLegs(graph([TRACK, roadAt(1500)], 'route'), at(-2000, 0), at(2000, 0), 3);
    expect(far.map((way) => Math.round(northOf(way.line)[1] / 100))).toEqual([0, 15]);
  });

  it('take off-road riders along the path rather than the road beside it', () => {
    const road: Way = { ...DIRECT, offroad: 5, route: 9 };
    const path: Way = { through: [[-2000, 0], [-2000, 250], [2000, 250], [2000, 0]], offroad: 5 };
    const [way] = proposeLegs(graph([road, path]), at(-2000, 0), at(2000, 0), 1);
    expect(northOf(way.line)[1]).toBeGreaterThan(230);
  });

  it('mark the join when the click is away from the traces', () => {
    const [leg] = proposeLegs(graph([DIRECT]), at(-2000, 250), at(2000, 0), 1);
    expect(leg.off).toEqual([0]);
  });
});

it('a click next to a trace is put on it, a click far from any stays', () => {
  const g = graph([DIRECT]);
  expect(Math.abs(metresOf(snapToTrace(g, at(500, 40))!)[1])).toBeLessThan(2);
  expect(snapToTrace(g, at(500, 400))).toBeNull();
});

describe('edits', () => {
  // Rungs every km between the direct path and its northern twin.
  const LADDER: Way[] = [
    { through: [[-3000, 0], [3000, 0]], offroad: 9 }, { through: [[-3000, 600], [3000, 600]], offroad: 7 },
    ...[-3000, -2000, -1000, 0, 1000, 2000, 3000].map((east): Way => ({ through: [[east, 0], [east, 600]], offroad: 7 })),
  ];

  it('a point put on the line does not change the line', async () => {
    const plan = await draw(editing(LADDER), [-3000, 0], [3000, 0]);
    const edited = insertPoint(plan, at(500, 5))!;
    expect(edited.index).toBe(1);
    expect(edited.plan.points).toHaveLength(3);
    expect(lineMetres(planLine(edited.plan))).toBeCloseTo(lineMetres(planLine(plan)), 0);
  });

  it('moving it changes the way near it, and only there', async () => {
    const ctx = editing(LADDER);
    const plan = await draw(ctx, [-3000, 0], [3000, 0]);
    const inserted = insertPoint(plan, at(500, 0))!;
    const { plan: moved, notice } = await movePoint(inserted.plan, 1, at(500, 600), ctx);
    expect(notice).toBeNull();
    const line = planLine(moved);
    expect(northOf(line)[1]).toBeGreaterThan(580);
    const far = line.map(metresOf).filter(([east]) => Math.abs(east - 500) > 1600);
    expect(far.length).toBeGreaterThan(100);
    expect(Math.max(...far.map(([, north]) => Math.abs(north)))).toBeLessThan(3);
    // Without the point, the way is what it was.
    const { plan: back } = await removePoint(moved, 1, ctx);
    expect(back.points).toHaveLength(2);
    expect(lineMetres(planLine(back))).toBeLessThan(1.02 * lineMetres(planLine(plan)));
  });

  it('keeps the detour the rider chose, even when a shorter way exists', async () => {
    const ctx = editing([DIRECT, NORTH]);
    const detour = pickOption(await draw(ctx, [-3000, 0], [3000, 0]), 1);
    const inserted = insertPoint(detour, at(1900, 600))!;
    const { plan: moved } = await movePoint(inserted.plan, 1, at(2500, 0), ctx);
    const west = planLine(moved).map(metresOf).filter(([east]) => Math.abs(east) < 1500);
    expect(west.length).toBeGreaterThan(100);
    expect(Math.min(...west.map(([, north]) => north))).toBeGreaterThan(580);
  });

  it('a place off the traces: follows them as near as they go, then straight, and says so', async () => {
    const ctx = editing([DIRECT]);
    const start = await appendPoint(EMPTY_PLAN, at(-3000, 0), ctx);
    const { plan, notice } = await appendPoint(start.plan, at(2500, 1800), ctx);
    expect(notice).toBe('no-trace');
    expect(offTraceMetres(plan)).toBeGreaterThan(1750);
    expect(offTraceMetres(plan)).toBeLessThan(2000);
    // The traces would be the longer part off them: straight there.
    const near = await appendPoint(start.plan, at(-2000, 1800), ctx);
    expect(near).toMatchObject({ notice: 'no-trace', plan: { legs: [{ straight: true }] } });
    // A short join (a car park beside the path) needs no warning.
    expect((await appendPoint(start.plan, at(2500, 200), ctx)).notice).toBeNull();
  });

  // Off-road goes straight there; the road goes all the way round.
  const ROUND: Way[] = [
    { ...DIRECT }, { through: [[-2000, 0], [-2000, 2500], [2000, 2500], [2000, 0]], route: 9 }];

  it('a long way round is said, and drawing the last leg in another sport shortens it', async () => {
    const start = [[-2000, 0], [2000, 0]] as const;
    const road = editing(ROUND, 'route');
    const from = (await appendPoint(EMPTY_PLAN, at(...start[0]), road)).plan;
    const long = await appendPoint(from, at(...start[1]), road);
    expect(long.notice).toBe('long-way');
    expect(lineMetres(planLine(long.plan))).toBeGreaterThan(8500);
    const again = await redoLast(long.plan, editing(ROUND));
    expect(again.notice).toBeNull();
    expect(lineMetres(planLine(again.plan))).toBeLessThan(4100);
    expect(again.plan.points).toEqual(long.plan.points); // the same points: one may be selected
  });

  it('a long way is only said when every way proposed is long, on a leg worth a choice', async () => {
    const between = async (ways: Way[], half = 2000) => {
      const ctx = editing(ways, 'route');
      return appendPoint((await appendPoint(EMPTY_PLAN, at(-half, 0), ctx)).plan, at(half, 0), ctx);
    };
    const round = (north: number, route: number, half = 2000): Way => (
      { through: [[-half, 0], [-half, north], [half, north], [half, 0]], route });
    expect((await between([round(1100, 9)])).notice).toBeNull(); // 1.55 times the crow's way
    expect((await between([round(1700, 9)])).notice).toBe('long-way'); // 1.85
    // The busiest first, but a quiet one is much shorter: the rider sees it, nothing to say.
    const both = await between([round(1700, 13), { ...round(-1100, 1) }]);
    expect(both.plan.choice!.options.map((leg) => Math.round(lineMetres(leg.line) / 100))).toEqual([74, 62]);
    expect(both.notice).toBeNull();
    // 1 km apart: going round a block is no news.
    expect((await between([round(700, 9, 500)], 500)).notice).toBeNull();
  });

  it('a loop drawn again stays a loop, and does not come back by the way out', async () => {
    const ways: Way[] = [{ ...DIRECT, running: 9 }, NORTH];
    const run = editing(ways, 'running');
    const loop = (await backToStart(await draw(run, [-3000, 0], [0, 0], [3000, 0]), run)).plan;
    expect(northOf(loop.legs[2].line)[1]).toBeLessThan(30);
    const again = (await redoLast(loop, editing(ways))).plan;
    expect(isLoop(again)).toBe(true);
    expect(again.legs.slice(0, 2)).toEqual(loop.legs.slice(0, 2));
    expect(northOf(again.legs[2].line)[1]).toBeGreaterThan(580);
  });

  it('nobody there in the other sport either: nothing changes', async () => {
    const plan = await draw(editing(ROUND, 'running'), [-2000, 5000], [2000, 5000]);
    const again = await redoLast(plan, editing(ROUND));
    expect(again.notice).toBe('neither');
    expect(again.plan).toBe(plan);
  });

  it('when the traces do not answer, the last leg stays as it was', async () => {
    const plan = await draw(editing(ROUND, 'route'), [-2000, 0], [2000, 0]);
    const down = { ...editing(ROUND), ask: (async () => ({ ok: false, failure: 'unavailable' })) as unknown as AskPlanner };
    expect(await redoLast(plan, down)).toEqual({ plan, notice: 'unavailable' });
  });

  it('moving a point where nobody went says so, and keeps the drawing joined', async () => {
    const ctx = editing(LADDER);
    const plan = insertPoint(await draw(ctx, [-3000, 0], [3000, 0]), at(500, 0))!.plan;
    const { plan: moved, notice } = await movePoint(plan, 1, at(500, 3500), ctx);
    expect(notice).toBe('no-trace');
    expect(offTraceMetres(moved)).toBeGreaterThan(2000);
    for (let i = 0; i < moved.legs.length; i++) {
      const { line } = moved.legs[i];
      expect(line[0]).toEqual(moved.points[i].at);
      expect(line[line.length - 1]).toEqual(moved.points[i + 1].at);
    }
  });

  it('a loop comes back another way, and stays closed when its start moves', async () => {
    const ctx = editing(LADDER);
    const { plan } = await backToStart(await draw(ctx, [-3000, 0], [3000, 0]), ctx);
    expect(isLoop(plan)).toBe(true);
    expect(northOf(plan.legs[1].line)[1]).toBeGreaterThan(580);
    const { plan: moved } = await movePoint(plan, 0, at(-3000, 600), ctx);
    expect(isLoop(moved)).toBe(true);
    expect(metresOf(moved.points[0].at)[1]).toBeGreaterThan(580);
  });

  describe('coming back by a way that was proposed and not taken', () => {
    const SOUTH: Way = { through: [[-2000, 0], [-2000, -700], [2000, -700], [2000, 0]], offroad: 6 };
    const silent = (ctx: EditContext) => ({ ...ctx, ask: vi.fn() as unknown as AskPlanner });

    it('needs no search, and offers each of them', async () => {
      const ctx = editing([DIRECT, NORTH, SOUTH]);
      const out = await draw(ctx, [-3000, 0], [3000, 0]);
      expect(out.choice!.options).toHaveLength(3);
      const mute = silent(ctx);
      const { plan, notice } = await backToStart(out, mute);
      expect(mute.ask).not.toHaveBeenCalled();
      expect(notice).toBeNull();
      expect(isLoop(plan)).toBe(true);
      expect(plan.legs[0]).toBe(out.legs[0]); // the way out has not moved
      expect(plan.legs[1]).toEqual(otherWaysBack(out, ctx)[0]);
      expect(plan.legs[1].line[0]).toEqual(out.points[1].at);
      expect(plan.legs[1].line.at(-1)).toEqual(out.points[0].at);
      expect(plan.choice).toMatchObject({ leg: 1, picked: 0 });
      const sides = plan.choice!.options.map((way) => Math.round(northOf(way.line)[1] / 100) || Math.round(northOf(way.line)[0] / 100));
      expect(sides.sort((a, b) => a - b)).toEqual([-7, 6]);
    });

    it('is by the first way proposed when the rider took another one', async () => {
      const ctx = editing([DIRECT, NORTH]);
      const out = pickOption(await draw(ctx, [-3000, 0], [3000, 0]), 1);
      const { plan } = await backToStart(out, silent(ctx));
      expect(northOf(plan.legs[0].line)[1]).toBeGreaterThan(580);
      expect(northOf(plan.legs[1].line)[1]).toBeLessThan(30);
      expect(plan.choice).toBeNull(); // the only one
    });

    it('is not by one that mostly follows the way out', async () => {
      const ctx = editing([DIRECT, NORTH]);
      const drawn = await draw(ctx, [-3000, 0], [3000, 0]);
      const leavesFor = (metres: number) => ({
        ...drawn.legs[0], line: [[-3000, 0], [-metres / 2, 0], [-metres / 2, 500], [metres / 2, 500], [metres / 2, 0], [3000, 0]].map(([x, y]) => at(x, y)),
      });
      const among = (way: Leg): Plan => ({ ...drawn, choice: { ...drawn.choice!, options: [drawn.legs[0], way] } });
      expect(otherWaysBack(among(leavesFor(4000)), ctx)).toHaveLength(1);
      const out = among(leavesFor(1000));
      expect(otherWaysBack(out, ctx)).toEqual([]);
      expect(isLoop((await backToStart(out, ctx)).plan)).toBe(true); // searched for, as before
    });

    it('is searched for, as before, after another step, in another sport, or in straight lines', async () => {
      const ctx = editing([DIRECT, NORTH]);
      const out = await draw(ctx, [-3000, 0], [3000, 0]);
      expect(otherWaysBack(out, ctx)).toHaveLength(1);
      expect(otherWaysBack(out, { ...ctx, sport: 'route' })).toEqual([]);
      expect(otherWaysBack(out, { ...ctx, follow: false })).toEqual([]);
      expect(otherWaysBack(await draw(ctx, [-3000, 0], [-2900, 0], [3000, 0]), ctx)).toEqual([]);
      const { plan } = await backToStart(out, { ...ctx, follow: false });
      expect(plan.legs[1].straight).toBe(true);
    });
  });

  describe('there and back', () => {
    it('comes back along the very same line, in one more step', async () => {
      const out = await draw(editing([DIRECT, NORTH]), [-3000, 0], [-2900, 0], [3000, 0]);
      const plan = thereAndBack(out);
      const line = planLine(out);
      expect(isLoop(plan)).toBe(true);
      expect(plan.points).toHaveLength(out.points.length + 1);
      expect(plan.choice).toBeNull();
      expect(plan.legs.slice(0, -1)).toEqual(out.legs);
      expect(plan.legs.at(-1)!.line).toEqual([...line].reverse());
      expect(lineMetres(planLine(plan))).toBeCloseTo(2 * lineMetres(line), 3);
      expect(thereAndBack(plan)).toBe(plan); // already back
      expect(thereAndBack(EMPTY_PLAN)).toBe(EMPTY_PLAN);
    });

    it('is as much off the traces on the way back', async () => {
      const out = await draw(editing([DIRECT]), [-3000, 0], [3000, 0], [3000, 4000]);
      expect(offTraceMetres(out)).toBeGreaterThan(3000);
      expect(offTraceMetres(thereAndBack(out))).toBeCloseTo(2 * offTraceMetres(out), 3);
      const straight = await draw({ ...editing([DIRECT]), follow: false }, [-3000, 0], [0, 500], [3000, 0]);
      expect(offTraceMetres(thereAndBack(straight))).toBeCloseTo(2 * offTraceMetres(straight), 3);
      expect(thereAndBack(straight).legs.at(-1)!.straight).toBe(true);
    });
  });

  it('a proposal is chosen without touching the rest', async () => {
    const ctx = editing([DIRECT, NORTH]);
    const plan = await draw(ctx, [-3000, 0], [3000, 0]);
    expect(plan.choice!.options).toHaveLength(2);
    const other = pickOption(plan, 1);
    expect(northOf(planLine(other))[1]).toBeGreaterThan(580);
    expect(other.points).toBe(plan.points);
    expect(pickOption(plan, 7)).toBe(plan);
  });

  it('draws a straight line, and says why, when it cannot do better', async () => {
    const ctx = editing([DIRECT]);
    const start = await appendPoint(EMPTY_PLAN, at(0, 3000), ctx);
    expect(await appendPoint(start.plan, at(1000, 4500), ctx)).toMatchObject({ notice: 'no-trace', plan: { legs: [{ straight: true }] } });
    const silent = { ...ctx, ask: (async () => ({ ok: false, failure: 'unavailable' })) as unknown as AskPlanner };
    expect(await appendPoint(start.plan, at(1000, 0), silent)).toMatchObject({ notice: 'unavailable', plan: { legs: [{ straight: true }] } });
    // Too far in one go: nothing is drawn rather than a 100 km straight line.
    const far = { ...ctx, ask: (async () => ({ ok: false, failure: 'too-far' })) as unknown as AskPlanner };
    expect(await appendPoint(start.plan, at(1000, 0), far)).toEqual({ plan: start.plan, notice: 'too-far' });
    // An edit that fails leaves everything in place.
    const drawn = await draw(ctx, [-2000, 0], [0, 0], [2000, 0]);
    expect(await movePoint(drawn, 1, at(0, 50), silent)).toEqual({ plan: drawn, notice: 'unavailable' });
    expect(await removePoint(drawn, 1, silent)).toEqual({ plan: drawn, notice: 'unavailable' });
  });

  // The way everybody takes, and the quiet one that the rider picked.
  const BUSY: Way = { through: [[-6000, 0], [6000, 0]], offroad: 12 };
  const QUIET: Way = { through: [[-5000, 0], [-5000, 1500], [5000, 1500], [5000, 0]], offroad: 1 };
  const quietWay = async (ctx: EditContext) => pickOption(await draw(ctx, [-6000, 0], [6000, 0]), 1);
  /** Metres of the first line that the second one leaves by more than 30 m. */
  const lost = (before: LngLat[], after: LngLat[]) => {
    const [a, b] = [before.map(metresOf), after.map(metresOf)];
    return a.slice(1).reduce((sum, p, i) => (
      b.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 30) ? sum : sum + Math.hypot(p[0] - a[i][0], p[1] - a[i][1])), 0);
  };

  it('a small move never gives back the busy way instead of the quiet one that was picked', async () => {
    const ctx = editing([BUSY, QUIET]);
    const plan = await quietWay(ctx);
    const line = planLine(plan);
    expect(northOf(line)[1]).toBeGreaterThan(1480);
    for (const [index, to] of [[1, at(5900, 0)], [0, at(-5900, 0)]] as const) {
      expect(lost(line, planLine((await movePoint(plan, index, to, ctx)).plan))).toBeLessThan(150);
    }
    const inserted = insertPoint(plan, at(4000, 1500))!;
    const { plan: slid } = await movePoint(inserted.plan, inserted.index, at(4300, 1500), ctx);
    expect(lost(line, planLine(slid))).toBeLessThan(50);
  });

  it('a point put on the line then taken away leaves the line as it was, moved in between or not', async () => {
    const ctx = editing([BUSY, QUIET]);
    const plan = await quietWay(ctx);
    const { plan: put, index } = insertPoint(plan, at(0, 1500))!;
    expect((await removePoint(put, index, ctx)).plan.legs).toEqual(plan.legs);
    const { plan: moved } = await movePoint(put, index, at(0, 0), ctx);
    expect(planLine(moved)).not.toEqual(planLine(put));
    expect((await removePoint(moved, index, ctx)).plan.legs).toEqual(plan.legs);
    // Turned round in the meantime.
    const { plan: back } = await removePoint(reversePlan(put), 1, ctx);
    expect(back.legs).toEqual(reversePlan(plan).legs);
    // The start has moved since: the line cannot come back whole, but the way does not change.
    const { plan: shorter } = await movePoint(put, 0, at(-5500, 0), ctx);
    const { plan: gone } = await removePoint(shorter, 1, ctx);
    expect(planLine(gone)).toEqual(planLine(shorter));
  });

  it('a point between a trace and a straight line: the trace stays', async () => {
    const ctx = editing([BUSY, QUIET]);
    const { plan } = await appendPoint(await quietWay(ctx), at(6000, 300), { ...ctx, follow: false });
    for (const c of [ctx, { ...ctx, follow: false }]) {
      const { plan: after } = await removePoint(plan, 1, c);
      expect(after.legs).toHaveLength(1);
      expect(lost(planLine(plan), planLine(after))).toBeLessThan(400);
      const { plan: other } = await removePoint(reversePlan(plan), 1, c);
      expect(lost(planLine(plan), planLine(other))).toBeLessThan(400);
    }
  });

  it('a point between two paths that nothing links: without it, the hole still shows', async () => {
    const ctx = editing([{ through: [[-6000, 0], [-500, 0]], offroad: 9 }, { through: [[500, 0], [6000, 0]], offroad: 9 }]);
    const plan = await draw(ctx, [-5000, 0], [0, 0], [5000, 0]);
    expect(offTraceMetres(plan)).toBeCloseTo(1000, -1);
    const { plan: after, notice } = await removePoint(plan, 1, ctx);
    expect(after.legs).toHaveLength(1);
    expect(offTraceMetres(after)).toBeCloseTo(1000, -1);
    expect(notice).toBe('no-trace');
    // Saved and opened again too.
    expect(offTraceMetres(planFromLine(planLine(after), []))).toBeCloseTo(1000, -1);
  });

  it('straight lines: moving a point redraws no more than the gesture', async () => {
    const ctx = editing([{ through: [[-3000, 0], [-3000, 900], [3000, 900], [3000, 0]], offroad: 9 }]);
    const { plan, index } = insertPoint(await draw(ctx, [-3000, 0], [3000, 0]), at(0, 900))!;
    const { plan: moved } = await movePoint(plan, index, at(0, 1100), { ...ctx, follow: false });
    expect(offTraceMetres(moved)).toBeGreaterThan(400);
    expect(offTraceMetres(moved)).toBeLessThan(700);
    expect(lineMetres(planLine(moved))).toBeLessThan(lineMetres(planLine(plan)) + 200);
    expect(lost(planLine(plan), planLine(moved))).toBeLessThan(450);
  });

  it('a loop opened again is still one, even without its points, and its start can move', async () => {
    const ctx = editing(LADDER);
    const { plan } = await backToStart(await draw(ctx, [-3000, 0], [3000, 0]), ctx);
    for (const points of [plan.points.map((p) => p.at), []]) {
      const again = planFromLine(planLine(plan), points);
      expect(isLoop(again)).toBe(true);
      const { plan: moved } = await movePoint(again, 0, at(-2800, 25), ctx);
      expect(isLoop(moved)).toBe(true);
      expect(moved.points[0].at).toEqual(moved.points[2].at);
      expect(lineMetres(planLine(moved))).toBeGreaterThan(0.8 * lineMetres(planLine(plan)));
    }
    // Without the only place it goes to, there is nowhere to go.
    expect((await removePoint(plan, 1, ctx)).plan).toMatchObject({ points: [plan.points[0]], legs: [] });
  });

  it('straight lines ask nothing of the engine', async () => {
    const mute = { ...editing([DIRECT]), follow: false, ask: (() => { throw new Error('asked'); }) as unknown as AskPlanner };
    const plan = await draw(mute, [-1000, 10], [0, 900], [1000, 10]);
    expect(plan.legs.every((leg) => leg.straight)).toBe(true);
    const { plan: moved } = await movePoint(plan, 1, at(0, 500), mute);
    expect(moved.legs[0].line[1]).toEqual(at(0, 500));
    expect((await removePoint(moved, 1, mute)).plan.legs).toHaveLength(1);
  });

  it('reversed twice is unchanged', async () => {
    const plan = await draw(editing([DIRECT]), [-2000, 250], [0, 0], [2000, 0]);
    const reversed = reversePlan(plan);
    expect(planLine(reversed)).toEqual([...planLine(plan)].reverse());
    expect(reversed.legs[1].off).toEqual([reversed.legs[1].line.length - 2]);
    expect(planLine(reversePlan(reversed))).toEqual(planLine(plan));
  });

  it('saved and opened again, it is the same drawing', async () => {
    const ctx = editing([DIRECT]);
    let plan = await draw(ctx, [-2000, 250], [0, 0], [2000, 0]);
    plan = (await appendPoint(plan, at(2000, 1500), { ...ctx, follow: false })).plan;
    plan = (await appendPoint(plan, plan.points[0].at, { ...ctx, follow: false })).plan;
    const again = planFromLine(planLine(plan), plan.points.map((p) => p.at));
    expect(again.points.map((p) => p.at)).toEqual(plan.points.map((p) => p.at));
    expect(again.legs).toEqual(plan.legs);
    expect(planPieces(again.legs)).toEqual(planPieces(plan.legs));
  });

  it('a route drawn elsewhere opens without a word about its long straight parts', () => {
    const line = [at(0, 0), at(400, 0), at(900, 300), at(1500, 300)];
    const plan = planFromLine(line, []);
    expect(plan.points).toHaveLength(2);
    expect(offTraceMetres(plan)).toBe(0);
  });
});
