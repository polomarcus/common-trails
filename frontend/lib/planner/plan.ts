import type { AskPlanner } from '@/lib/planner/client';
import { cumulativeMetres, evenPlaces } from '@/lib/planner/line';
import type { PlannerFailure } from '@/lib/planner/service';
import {
  glue, metresBetween, part, reversedLeg, straightLeg, straightOn, type Leg, type LngLat, type PlannerSport,
} from '@/lib/planner/types';

// The plan being drawn: points, and one leg between each pair. Every edit
// returns a new plan and touches only the legs next to the point: what the
// rider already drew never moves on its own.

export interface PlanPoint {
  id: number;
  at: LngLat;
  /** Put on the line and still there: without it, the line is the same. */
  onLine?: boolean;
  /** The leg it was put on: taking the point away brings it back. */
  without?: Leg;
}

export interface Plan {
  points: PlanPoint[];
  /** `legs[i]` goes from `points[i]` to `points[i + 1]`. */
  legs: Leg[];
  /** Other ways found for one leg, until something else is edited. */
  choice: { leg: number; options: Leg[]; picked: number; sport?: PlannerSport } | null;
  nextId: number;
}

export const EMPTY_PLAN: Plan = { points: [], legs: [], choice: null, nextId: 1 };

/**
 * `no-trace`: nobody went that way in this sport, (part of) the leg is a straight line.
 * `long-way`: every way proposed is a long detour.
 * `neither`: nor in the sport just tried, the drawing has not changed.
 */
export type PlanNotice = 'no-trace' | 'long-way' | 'neither' | 'other-sport' | PlannerFailure | null;

export interface Edited { plan: Plan; notice: PlanNotice }

export interface EditContext {
  ask: AskPlanner;
  sport: PlannerSport;
  /** Off = straight lines, as in "manual" mode. */
  follow: boolean;
  /** Metres that a finger covers on the map: a click this close to a trace means it. */
  reach: number;
}

/** Shorter than this, other ways are not worth a choice. */
const CHOICE_FROM_M = 1500;
const PROPOSALS = 3;
/** A straight join to the traces longer than this is worth a word. */
const LONG_JOIN_M = 300;
/** So many times the crow's way is worth a word: one trip out of eight on a road bike. */
const LONG_WAY = 1.7;

/**
 * An edit redraws at most this much of the way on each side of the point, plus
 * so many times the length of the gesture. The rest stays exactly as it is.
 */
const LOOSE_M = 1000;
const LOOSE_PER_M = 4;
/** Two ways this close are one: the two sides of a road, a track and the path along it. */
const SAME_WAY_M = 40;
/** Two ends this close are one place. */
const SAME_PLACE_M = 2;

const done = (plan: Plan, notice: PlanNotice = null): Edited => ({ plan, notice });
const noticeOf = (legs: Leg[]): PlanNotice => (
  legs.some((leg) => planPieces([leg]).some((piece) => !piece.onTrace && lineMetres(piece.line) > LONG_JOIN_M)) ? 'no-trace' : null);
const lastPoint = (plan: Plan): PlanPoint | undefined => plan.points[plan.points.length - 1];

async function snapped(at: LngLat, ctx: EditContext): Promise<LngLat> {
  if (!ctx.follow) return at;
  const reply = await ctx.ask({ op: 'snap', sport: ctx.sport, point: at, reach: ctx.reach });
  return (reply.ok && reply.answer) || at;
}

/** Adds a point at the end, with up to three ways to get there. */
export async function appendPoint(plan: Plan, at: LngLat, ctx: EditContext, avoid: LngLat[][] = []): Promise<Edited> {
  const to = await snapped(at, ctx);
  const from = lastPoint(plan)?.at;
  const points = [...plan.points, { id: plan.nextId, at: to }];
  const next = { ...plan, points, choice: null, nextId: plan.nextId + 1 };
  if (!from) return done(next);
  if (metresBetween(from, to) < 1) return done(plan); // double click
  if (!ctx.follow) return done({ ...next, legs: [...plan.legs, straightLeg(from, to)] });
  const count = metresBetween(from, to) >= CHOICE_FROM_M ? PROPOSALS : 1;
  const reply = await ctx.ask({ op: 'propose', sport: ctx.sport, from, to, count, avoid });
  if (!reply.ok && reply.failure === 'too-far') return done(plan, 'too-far');
  const options = reply.ok ? reply.answer : [];
  if (!options.length) {
    return done({ ...next, legs: [...plan.legs, straightLeg(from, to)] }, reply.ok ? 'no-trace' : reply.failure);
  }
  return done({
    ...next,
    legs: [...plan.legs, options[0]],
    choice: options.length > 1 ? { leg: plan.legs.length, options, picked: 0, sport: ctx.sport } : null,
  }, noticeOf(options) ?? (count > 1 && isLongWay(options) ? 'long-way' : null));
}

const isLongWay = (options: Leg[]) => options.every(({ line }) => (
  lineMetres(line) > LONG_WAY * metresBetween(line[0], line[line.length - 1])));

/** Draws the last leg again: `ctx` has another sport. Nothing changes when its traces do not lead there. */
export async function redoLast(plan: Plan, ctx: EditContext): Promise<Edited> {
  const end = lastPoint(plan)!;
  const before = { ...plan, points: plan.points.slice(0, -1), legs: plan.legs.slice(0, -1), choice: null };
  const { plan: drawn, notice } = await (isLoop(plan) ? backToStart(before, ctx) : appendPoint(before, end.at, ctx));
  if (notice === 'too-far' || notice === 'unavailable') return done(plan, notice);
  if (drawn.legs[drawn.legs.length - 1].straight) return done(plan, 'neither');
  // Still the same point: it may be selected.
  return done({ ...drawn, points: drawn.points.map((p, i) => (i === before.points.length ? { ...p, id: end.id } : p)) }, notice);
}

/**
 * The ways proposed and not taken, the other way round, when they make a loop rather than
 * an out-and-back: nothing to search. Only from the very first leg, still in its sport.
 */
export function otherWaysBack(plan: Plan, { sport, follow }: Pick<EditContext, 'sport' | 'follow'>): Leg[] {
  const { choice, legs: [out, ...more] } = plan;
  if (!choice || !out || more.length || !follow || choice.sport !== sport) return [];
  return choice.options.filter((way) => way !== out && inCommon(way.line, out.line) < 0.5).map(reversedLeg);
}

/** How much of a way runs along another one, from 0 to 1. */
function inCommon(way: LngLat[], other: LngLat[]): number {
  const places = evenPlaces(way, cumulativeMetres(way), 50, 200);
  return places.filter(({ lngLat }) => nearestOn([other], lngLat)!.metres < SAME_WAY_M).length / places.length;
}

/** Closes the loop, by another way when there is one. */
export async function backToStart(plan: Plan, ctx: EditContext): Promise<Edited> {
  const ways = otherWaysBack(plan, ctx);
  if (ways.length) {
    return done({
      points: [...plan.points, { id: plan.nextId, at: plan.points[0].at }],
      legs: [...plan.legs, ways[0]],
      choice: ways.length > 1 ? { leg: 1, options: ways, picked: 0, sport: ctx.sport } : null,
      nextId: plan.nextId + 1,
    }, noticeOf(ways));
  }
  return appendPoint(plan, plan.points[0].at, ctx, plan.legs.filter((leg) => !leg.straight).map((leg) => leg.line));
}

/** Takes another of the ways found. `choice`: the one on screen, when the plan has gone further since. */
export function pickOption(plan: Plan, picked: number, choice = plan.choice): Plan {
  const other = choice?.options[picked];
  if (!choice || !other) return plan;
  const drawn = choice.options[choice.picked];
  if (plan.choice !== choice && !plan.legs.includes(drawn)) return plan;
  return {
    ...plan,
    legs: plan.legs.map((leg) => (leg === drawn ? other : leg)),
    choice: plan.choice === choice ? { ...choice, picked } : plan.choice,
  };
}

/** Start and end at the same place, with something in between. */
export function isLoop(plan: Plan): boolean {
  const end = lastPoint(plan);
  return plan.points.length > 2 && metresBetween(plan.points[0].at, end!.at) < SAME_PLACE_M;
}

/** Moves a point: only the legs on its two sides change, and only near it. A loop stays a loop. */
export async function movePoint(plan: Plan, index: number, at: LngLat, ctx: EditContext): Promise<Edited> {
  const via = await snapped(at, ctx);
  const end = plan.points.length - 1;
  if (!isLoop(plan) || (index !== 0 && index !== end)) return moveOne(plan, index, via, ctx);
  const start = await moveOne(plan, 0, via, ctx);
  if (start.plan === plan) return start;
  const both = await moveOne(start.plan, end, via, ctx);
  return both.plan === start.plan ? done(plan, both.notice) : { plan: both.plan, notice: both.notice ?? start.notice };
}

async function moveOne(plan: Plan, index: number, via: LngLat, ctx: EditContext): Promise<Edited> {
  const moved = metresBetween(plan.points[index].at, via);
  const drawn = await redraw(plan.legs[index - 1] ?? null, plan.legs[index] ?? null, via, moved, ctx);
  if ('failure' in drawn) return done(plan, drawn.failure);
  const [before, after] = drawn.legs;
  return done({
    ...plan,
    choice: null,
    points: plan.points.map((p, i) => (i === index ? { ...p, at: via, onLine: false } : p)),
    legs: plan.legs.map((leg, i) => (i === index - 1 ? before! : i === index ? after! : leg)),
  }, drawn.notice);
}

/** The leg up to `loose` metres before its end (null: all of it is closer), and the rest. */
function cut(leg: Leg, loose: number): [Leg | null, Leg] {
  let left = 0;
  for (let i = leg.line.length - 2; i > 0; i--) {
    left += metresBetween(leg.line[i], leg.line[i + 1]);
    if (left >= loose) return [part(leg, 0, i), part(leg, i)];
  }
  return [null, leg];
}

const reversed = (leg: Leg | null) => leg && reversedLeg(leg);
const joined = (a: Leg | null, b: Leg | null) => (a && b ? glue(a, b) : a ?? b);

type Redrawn = { legs: [Leg | null, Leg | null]; notice: PlanNotice } | { failure: PlannerFailure };

/** The legs that reach and leave a point, once it has gone `moved` metres to `via`. */
async function redraw(before: Leg | null, after: Leg | null, via: LngLat, moved: number, ctx: EditContext): Promise<Redrawn> {
  const loose = LOOSE_M + LOOSE_PER_M * moved;
  const [start, reach] = before ? cut(before, loose) : [null, null];
  const [end, leave] = after ? cut(reversedLeg(after), loose).map(reversed) : [null, null];
  const legs = (sides: [Leg | null, Leg | null]): [Leg | null, Leg | null] => [joined(start, sides[0]), joined(sides[1], end)];
  // Straight lines stay straight, wherever the switch is; nothing to compute.
  if (!ctx.follow || ((!before || before.straight) && (!after || after.straight))) {
    // Between two legs the change is as wide as the gesture: no going there and back.
    const spare = before && after ? moved : 0;
    return {
      legs: legs([reach && straightOn(reach, via, spare), leave && reversedLeg(straightOn(reversedLeg(leave), via, spare))]),
      notice: null,
    };
  }
  const reply = await ctx.ask({ op: 'move', sport: ctx.sport, before: reach, after: leave, via });
  if (!reply.ok) return { failure: reply.failure };
  // A leg that was drawn straight on purpose needs no word.
  const followed = reply.answer.filter((leg, side): leg is Leg => !!leg && !(side ? after : before)!.straight);
  return { legs: legs(reply.answer), notice: noticeOf(followed) };
}

/** Puts a point on the line, without changing the line. */
export function insertPoint(plan: Plan, at: LngLat): { plan: Plan; index: number } | null {
  const spot = nearestOnPlan(plan, at);
  if (!spot) return null;
  const { leg: index, segment, at: here } = spot;
  const leg = plan.legs[index];
  // On a stretch off the traces, both sides are.
  const half = (from: LngLat, to: LngLat): Leg => ({ line: [from, to], straight: leg.straight, off: leg.off.includes(segment) ? [0] : [] });
  const before = glue(part(leg, 0, segment), half(leg.line[segment], here));
  const after = glue(half(here, leg.line[segment + 1]), part(leg, segment + 1));
  return {
    index: index + 1,
    plan: {
      ...plan,
      points: [
        ...plan.points.slice(0, index + 1),
        { id: plan.nextId, at: here, onLine: true, without: leg },
        ...plan.points.slice(index + 1)],
      legs: [...plan.legs.slice(0, index), before, after, ...plan.legs.slice(index + 1)],
      choice: null,
      nextId: plan.nextId + 1,
    },
  };
}

export async function removePoint(plan: Plan, index: number, ctx: EditContext): Promise<Edited> {
  const point = plan.points[index];
  const [before, after] = [plan.legs[index - 1], plan.legs[index]];
  const next = { ...plan, points: plan.points.filter((_, i) => i !== index), choice: null };
  if (!before || !after) return done({ ...next, legs: plan.legs.filter((leg) => leg !== (before ?? after)) });
  // A loop without the only place it goes to: the start is left.
  if (isLoop(plan) && plan.points.length === 3) return done({ ...next, points: [plan.points[0]], legs: [] });
  const replace = (leg: Leg, notice: PlanNotice = null) => done({
    ...next, legs: [...plan.legs.slice(0, index - 1), leg, ...plan.legs.slice(index + 1)] }, notice);

  const { without } = point;
  const [from, to] = [before.line[0], after.line[after.line.length - 1]];
  const same = (a: LngLat, b: LngLat) => a[0] === b[0] && a[1] === b[1];
  if (without && same(without.line[0], from) && same(without.line[without.line.length - 1], to)) return replace(without);
  if (before.straight && after.straight) return replace(straightLeg(from, to));
  if (point.onLine) return replace(glue(before, after));
  if (before.straight || after.straight) {
    // The leg on the traces goes on to the far end of the other one.
    const goal = before.straight ? from : to;
    const drawn = await redraw(
      before.straight ? null : before, before.straight ? after : null, goal, metresBetween(point.at, goal), ctx);
    return 'failure' in drawn ? done(plan, drawn.failure) : replace((drawn.legs[0] ?? drawn.legs[1])!, drawn.notice);
  }
  const loose = LOOSE_M + LOOSE_PER_M * nearestOn([[from, to]], point.at)!.metres;
  const [start, reach] = cut(before, loose);
  const [end, leave] = cut(reversedLeg(after), loose).map(reversed);
  const reply = await ctx.ask({ op: 'merge', sport: ctx.sport, before: reach, after: leave! });
  if (!reply.ok) return done(plan, reply.failure);
  return replace(joined(joined(start, reply.answer), end)!, noticeOf([reply.answer]));
}

/** Back to the start by the way already drawn. */
export function thereAndBack(plan: Plan): Plan {
  if (!plan.legs.length || isLoop(plan)) return plan;
  // In one leg, a straight stretch is off the traces.
  const onOne = plan.legs.every((leg) => leg.straight) ? plan.legs
    : plan.legs.map((leg): Leg => (leg.straight ? { ...leg, straight: false, off: leg.line.slice(1).map((_, i) => i) } : leg));
  return {
    points: [...plan.points, { id: plan.nextId, at: plan.points[0].at }],
    legs: [...plan.legs, reversedLeg(onOne.reduce(glue))],
    choice: null,
    nextId: plan.nextId + 1,
  };
}

/** Same line, other way round. */
export function reversePlan(plan: Plan): Plan {
  const points = [...plan.points].reverse().map((p) => (p.without ? { ...p, without: reversedLeg(p.without) } : p));
  return { ...plan, points, legs: [...plan.legs].reverse().map(reversedLeg), choice: null };
}

/** The plan as saved: a line, and the points on it, in order. The line is cut back at the points. */
export function planFromLine(line: LngLat[], points: LngLat[]): Plan {
  if (line.length < 2) return EMPTY_PLAN;
  const same = (a: LngLat, b: LngLat) => Math.abs(a[0] - b[0]) < 2e-5 && Math.abs(a[1] - b[1]) < 2e-5;
  const cuts = [0];
  for (const point of points.slice(1, -1)) {
    const from = cuts[cuts.length - 1] + 1;
    const found = line.findIndex((p, i) => i >= from && i < line.length - 1 && same(p, point));
    if (found > 0) cuts.push(found);
  }
  // A loop needs a place to go to: the farthest one.
  if (cuts.length === 1 && line.length > 2 && metresBetween(line[0], line[line.length - 1]) < SAME_PLACE_M) {
    const away = line.map((p) => metresBetween(line[0], p));
    cuts.push(away.indexOf(Math.max(...away)));
  }
  cuts.push(line.length - 1);
  return {
    points: cuts.map((cut, i) => ({ id: i + 1, at: line[cut] })),
    legs: cuts.slice(1).map((cut, i) => readLeg(line.slice(cuts[i], cut + 1))),
    choice: null,
    nextId: cuts.length + 1,
  };
}

/** Traces have a point every 20 m: a longer jump is a straight line drawn off them. */
const TRACE_STEP_M = 45;

function readLeg(line: LngLat[]): Leg {
  const off = line.slice(1).flatMap((p, i) => (metresBetween(line[i], p) > TRACE_STEP_M ? [i] : []));
  if (line.length === 2) return { line, straight: off.length > 0, off };
  // A line drawn elsewhere has long steps all along: they say nothing.
  const inside = off.filter((i) => i > 0 && i < line.length - 2).length;
  return { line, straight: false, off: inside > line.length / 20 ? [] : off };
}

export function planLine(plan: Plan): LngLat[] {
  return plan.legs.flatMap((leg, i) => (i ? leg.line.slice(1) : leg.line));
}

export function lineMetres(line: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += metresBetween(line[i - 1], line[i]);
  return total;
}

/** Pieces of the plan, on a trace or not: drawn plain or dashed. */
export function planPieces(legs: Leg[]): { line: LngLat[]; onTrace: boolean }[] {
  return legs.flatMap((leg) => {
    const pieces: { line: LngLat[]; onTrace: boolean }[] = [];
    const off = new Set(leg.off);
    for (let i = 0; i < leg.line.length - 1; i++) {
      const onTrace = !off.has(i);
      const last = pieces[pieces.length - 1];
      if (last?.onTrace === onTrace) last.line.push(leg.line[i + 1]);
      else pieces.push({ line: [leg.line[i], leg.line[i + 1]], onTrace });
    }
    return pieces;
  });
}

export function offTraceMetres(plan: Plan): number {
  return planPieces(plan.legs).reduce((sum, piece) => sum + (piece.onTrace ? 0 : lineMetres(piece.line)), 0);
}

export interface Spot { leg: number; segment: number; at: LngLat; metres: number }

/** The place of the plan closest to a position. */
export const nearestOnPlan = (plan: Plan, at: LngLat): Spot | null => nearestOn(plan.legs.map((leg) => leg.line), at);

/** The closest place of some lines, `leg` being the index of the line. */
export function nearestOn(lines: LngLat[][], at: LngLat): Spot | null {
  const k = Math.cos((at[1] * Math.PI) / 180);
  let best: Omit<Spot, 'metres'> | null = null;
  let least = Infinity; // on a flat map in degrees: only the winner is measured
  lines.forEach((line, leg) => {
    for (let segment = 0; segment < line.length - 1; segment++) {
      const [a, b] = [line[segment], line[segment + 1]];
      const [dx, dy] = [(b[0] - a[0]) * k, b[1] - a[1]];
      const [px, py] = [(at[0] - a[0]) * k, at[1] - a[1]];
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      const off = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (off < least) {
        least = off;
        best = { leg, segment, at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] };
      }
    }
  });
  const spot = best as Omit<Spot, 'metres'> | null;
  return spot && { ...spot, metres: metresBetween(at, spot.at) };
}
