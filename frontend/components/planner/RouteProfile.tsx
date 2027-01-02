'use client';

import { ROUTE_COLOR, ROUTE_EDGE_COLOR } from '@/lib/constants';
import { useT } from '@/lib/i18n';
import type { ElevationResult } from '@/lib/planner/elevation';
import type { SurfaceKind, SurfaceResult } from '@/lib/planner/surface';

export const SURFACE_COLOR: Record<SurfaceKind, string> = {
  paved: '#475569', unpaved: '#c2703a', trail: '#8a9a3b', unknown: '#d1d5db',
};
const KINDS: SurfaceKind[] = ['paved', 'unpaved', 'trail', 'unknown'];
const [W, H] = [312, 40];

/** The climbs of the route. A flat ride must look flat: at least 100 m of height. */
export function ReliefProfile({ relief }: { relief: ElevationResult }) {
  const t = useT();
  const { samples, minM, maxM } = relief;
  const length = samples.length ? samples[samples.length - 1].distM : 0;
  if (!length) return null;
  const span = Math.max(100, maxM - minM);
  const at = (distM: number, ele: number) => `${((distM / length) * W).toFixed(1)} ${(H - 2 - ((ele - minM) / span) * (H - 6)).toFixed(1)}`;
  // Unknown altitudes leave a gap instead of a drop to zero.
  const runs: string[][] = [[]];
  for (const { distM, ele } of samples) {
    if (ele === null) { if (runs[runs.length - 1].length) runs.push([]); } else runs[runs.length - 1].push(at(distM, ele));
  }
  return (
    <figure style={{ margin: 0 }} data-testid="planner-profile">
      <svg
        viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" style={{ display: 'block', width: '100%', height: H }}
        aria-label={t('planner.facts.profile', { min: Math.round(minM), max: Math.round(maxM) })}
      >
        {runs.filter((run) => run.length > 1).map((run, i) => (
          <g key={i}>
            <path d={`M${run[0].split(' ')[0]} ${H}L${run.join('L')}L${run[run.length - 1].split(' ')[0]} ${H}Z`} fill={ROUTE_COLOR} />
            <path d={`M${run.join('L')}`} fill="none" stroke={ROUTE_EDGE_COLOR} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      <figcaption style={{ display: 'flex', justifyContent: 'space-between', color: '#4b5563', fontSize: 12 }}>
        <span>{t('planner.facts.altitudes', { min: Math.round(minM), max: Math.round(maxM) })}</span>
        {!relief.complete && <span>{t('planner.facts.partial')}</span>}
      </figcaption>
    </figure>
  );
}

/** What the wheels or shoes will meet. */
export function SurfaceBar({ surface }: { surface: SurfaceResult }) {
  const t = useT();
  const kinds = KINDS.filter((kind) => surface.pct[kind] > 0);
  return (
    <div data-testid="planner-surface">
      <div aria-hidden="true" style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', gap: 1 }}>
        {kinds.map((kind) => <span key={kind} style={{ width: `${surface.pct[kind]}%`, background: SURFACE_COLOR[kind] }} />)}
      </div>
      <ul style={{ listStyle: 'none', margin: '4px 0 0', padding: 0, display: 'flex', flexWrap: 'wrap', gap: '0 12px', fontSize: 12 }}>
        {kinds.map((kind) => (
          <li key={kind}>
            <span aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: SURFACE_COLOR[kind], marginRight: 5 }} />
            {t(`planner.facts.${kind}`)} {surface.pct[kind]} %
          </li>
        ))}
      </ul>
    </div>
  );
}
