/** [longitude, latitude], in degrees. */
export type LngLat = [number, number];

/** Families of sports that share the same paths (see `SPORT_GROUP` in the build). */
export type PlannerSport = 'route' | 'offroad' | 'running';

/** The way between two points of the plan. */
export interface Leg {
  line: LngLat[];
  /** Drawn as a straight line, on purpose or because no trace links the two points. */
  straight: boolean;
  /** The first / last segment only joins the point to the nearest trace. */
  gapStart: boolean;
  gapEnd: boolean;
}

export const straightLeg = (from: LngLat, to: LngLat): Leg => (
  { line: [from, to], straight: true, gapStart: false, gapEnd: false }
);
