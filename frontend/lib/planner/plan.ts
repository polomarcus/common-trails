import { computeDistance } from '@/lib/elevation';
import type { AskPlanner } from '@/lib/planner/client';
import type { PlannerFailure } from '@/lib/planner/service';
import { straightLeg, type Leg, type LngLat, type PlannerSport } from '@/lib/planner/types';

// The plan being drawn: points, and one leg between each pair. Every edit
// returns a new plan and touches only the legs next to the point: what the
// rider already drew never moves on its own.

export interface PlanPoint { id: number; at: LngLat }

export interface Plan {
  points: PlanPoint[];
  /** `legs[i]` goes from `points[i]` to `points[i + 1]`. */
  legs: Leg[];
  /** Other ways found for one leg, until something else is edited. */
  choice: { leg: number; options: Leg[]; picked: number } | null;
  nextId: number;
}

export const EMPTY_PLAN: Plan = { points: [], legs: [], choice: null, nextId: 1 };

/** `no-trace`: nobody went that way in this sport, (part of) the leg is a straight line. */
export type PlanNotice = 'no-trace' | PlannerFailure | null;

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

const metres = (a: LngLat, b: LngLat) => computeDistance(a[0], a[1], b[0], b[1]);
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
  if (metres(from, to) < 1) return done(plan); // double click
  if (!ctx.follow) return done({ ...next, legs: [...plan.legs, straightLeg(from, to)] });
  const count = metres(from, to) >= CHOICE_FROM_M ? PROPOSALS : 1;
  const reply = await ctx.ask({ op: 'propose', sport: ctx.sport, from, to, count, avoid });
  if (!reply.ok && reply.failure === 'too-far') return done(plan, 'too-far');
  const options = reply.ok ? reply.answer : [];
  if (!options.length) {
    return done({ ...next, legs: [...plan.legs, straightLeg(from, to)] }, reply.ok ? 'no-trace' : reply.failure);
  }
  return done({
    ...next,
    legs: [...plan.legs, options[0]],
    choice: options.length > 1 ? { leg: plan.legs.length, options, picked: 0 } : null,
  }, noticeOf(options));
}

/** Closes the loop, by another way when there is one. */
export function backToStart(plan: Plan, ctx: EditContext): Promise<Edited> {
  return appendPoint(plan, plan.points[0].at, ctx, plan.legs.filter((leg) => !leg.straight).map((leg) => leg.line));
}

export function pickOption(plan: Plan, picked: number): Plan {
  if (!plan.choice?.options[picked]) return plan;
  const { leg, options } = plan.choice;
  return { ...plan, legs: plan.legs.map((l, i) => (i === leg ? options[picked] : l)), choice: { leg, options, picked } };
}

/** Start and end at the same place, with something in between. */
export function isLoop(plan: Plan): boolean {
  const [first, last] = [plan.points[0]?.at, lastPoint(plan)?.at];
  return plan.points.length > 2 && !!first && !!last && first[0] === last[0] && first[1] === last[1];
}

/** Moves a point: only the legs on its two sides change, and only near it. A loop stays a loop. */
export async function movePoint(plan: Plan, index: number, at: LngLat, ctx: EditContext): Promise<Edited> {
  const end = plan.points.length - 1;
  if (!isLoop(plan) || (index !== 0 && index !== end)) return moveOne(plan, index, at, ctx);
  const start = await moveOne(plan, 0, at, ctx);
  if (start.plan === plan) return start;
  const both = await moveOne(start.plan, end, start.plan.points[0].at, ctx);
  return both.plan === start.plan ? done(plan, both.notice) : { plan: both.plan, notice: both.notice ?? start.notice };
}

async function moveOne(plan: Plan, index: number, at: LngLat, ctx: EditContext): Promise<Edited> {
  const via = await snapped(at, ctx);
  const before = plan.legs[index - 1] ?? null;
  const after = plan.legs[index] ?? null;
  const points = plan.points.map((p, i) => (i === index ? { ...p, at: via } : p));
  const withLegs = (sides: [Leg | null, Leg | null]): Plan => ({
    ...plan, points, choice: null,
    legs: plan.legs.map((leg, i) => (i === index - 1 ? sides[0] ?? leg : i === index ? sides[1] ?? leg : leg)),
  });
  const straight = (): [Leg | null, Leg | null] => [
    before && straightLeg(before.line[0], via), after && straightLeg(via, after.line[after.line.length - 1])];
  // Straight lines stay straight, wherever the switch is; nothing to compute.
  if ((!before || before.straight) && (!after || after.straight)) return done(withLegs(straight()));
  if (!ctx.follow) return done(withLegs(straight()));
  const reply = await ctx.ask({ op: 'move', sport: ctx.sport, before, after, via });
  if (!reply.ok) return done(plan, reply.failure);
  // A leg that was drawn straight on purpose needs no word.
  const followed = reply.answer.filter((leg, side): leg is Leg => !!leg && !(side ? after : before)!.straight);
  return done(withLegs(reply.answer), noticeOf(followed));
}

/** Puts a point on the line, without changing the line. */
export function insertPoint(plan: Plan, at: LngLat): { plan: Plan; index: number } | null {
  const spot = nearestOnPlan(plan, at);
  if (!spot) return null;
  const { leg: index, segment, at: here } = spot;
  const leg = plan.legs[index];
  const before: Leg = { ...leg, line: [...leg.line.slice(0, segment + 1), here], gapEnd: false };
  const after: Leg = { ...leg, line: [here, ...leg.line.slice(segment + 1)], gapStart: false };
  // On the straight join between a point and the traces, both sides keep the mark.
  if (leg.gapStart && segment === 0) after.gapStart = true;
  if (leg.gapEnd && segment === leg.line.length - 2) before.gapEnd = true;
  return {
    index: index + 1,
    plan: {
      ...plan,
      points: [...plan.points.slice(0, index + 1), { id: plan.nextId, at: here }, ...plan.points.slice(index + 1)],
      legs: [...plan.legs.slice(0, index), before, after, ...plan.legs.slice(index + 1)],
      choice: null,
      nextId: plan.nextId + 1,
    },
  };
}

export async function removePoint(plan: Plan, index: number, ctx: EditContext): Promise<Edited> {
  const points = plan.points.filter((_, i) => i !== index);
  const before = plan.legs[index - 1];
  const after = plan.legs[index];
  const next = { ...plan, points, choice: null };
  if (!before || !after) return done({ ...next, legs: plan.legs.filter((leg) => leg !== (before ?? after)) });
  const replace = (leg: Leg): Plan => ({
    ...next, legs: [...plan.legs.slice(0, index - 1), leg, ...plan.legs.slice(index + 1)] });
  const straight = straightLeg(before.line[0], after.line[after.line.length - 1]);
  if (!ctx.follow || (before.straight && after.straight)) return done(replace(straight));
  const reply = await ctx.ask({ op: 'merge', sport: ctx.sport, before, after });
  if (!reply.ok) return done(plan, reply.failure);
  return done(replace(reply.answer), noticeOf([reply.answer]));
}

/** Same line, other way round. */
export function reversePlan(plan: Plan): Plan {
  const legs = [...plan.legs].reverse().map((leg): Leg => (
    { line: [...leg.line].reverse(), straight: leg.straight, gapStart: leg.gapEnd, gapEnd: leg.gapStart }));
  return { ...plan, points: [...plan.points].reverse(), legs, choice: null };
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
  const long = (i: number) => metres(line[i], line[i + 1]) > TRACE_STEP_M;
  if (line.length === 2) return { line, straight: long(0), gapStart: false, gapEnd: false };
  // A line drawn elsewhere has long jumps all along: they say nothing.
  const inside = line.slice(1, -2).some((_, i) => long(i + 1));
  return { line, straight: false, gapStart: !inside && long(0), gapEnd: !inside && long(line.length - 2) };
}

export function planLine(plan: Plan): LngLat[] {
  return plan.legs.flatMap((leg, i) => (i ? leg.line.slice(1) : leg.line));
}

export function lineMetres(line: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += metres(line[i - 1], line[i]);
  return total;
}

/** Pieces of the plan, on a trace or not: drawn plain or dashed. */
export function planPieces(legs: Leg[]): { line: LngLat[]; onTrace: boolean }[] {
  return legs.flatMap((leg) => {
    if (leg.straight) return [{ line: leg.line, onTrace: false }];
    const start = leg.gapStart ? 1 : 0;
    const end = leg.line.length - (leg.gapEnd ? 1 : 0);
    return [
      { line: leg.line.slice(0, start + 1), onTrace: false },
      { line: leg.line.slice(start, end), onTrace: true },
      { line: leg.line.slice(end - 1), onTrace: false },
    ].filter((piece) => piece.line.length > 1);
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
  return spot && { ...spot, metres: metres(at, spot.at) };
}
