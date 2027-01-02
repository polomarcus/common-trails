'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SaveState } from '@/components/planner/RoutePlanner';
import { ReliefProfile, SurfaceBar } from '@/components/planner/RouteProfile';
import EmailLoginForm from '@/components/EmailLoginForm';
import RouteSharePanel from '@/components/route/RouteSharePanel';
import { useKeyboardInset } from '@/hooks/useKeyboardInset';
import type { OpeningStatus } from '@/hooks/usePlannerSession';
import type { RouteFactsState } from '@/hooks/useRouteFacts';
import { bringIntoView } from '@/lib/bring-into-view';
import { ROUTE_COLOR, ROUTE_EDGE_COLOR } from '@/lib/constants';
import { formatDist } from '@/lib/format';
import { useT } from '@/lib/i18n';
import type { Visibility } from '@/lib/my-routes';
import { isLoop, lineMetres, offTraceMetres, otherWaysBack, planLine } from '@/lib/planner/plan';
import type { LineFacts } from '@/lib/planner/route-facts';
import { MAX_NAME } from '@/lib/planner/saved-routes';
import type { SessionState } from '@/lib/planner/session';
import { PILLS, isTicked, tapPill, type Ride } from '@/lib/planner/sports';
import type { PlannerSport } from '@/lib/planner/types';

export interface PlannerPanelProps {
  state: SessionState;
  facts: RouteFactsState;
  opening: OpeningStatus;
  /** The drawing was found again in this browser. */
  restored: boolean;
  /** Index of the selected point, -1 for none. */
  selected: number;
  suggestedName: string;
  save: SaveState;
  onRetry: () => void;
  onClose: () => void;
  onSport: (ride: Ride) => void;
  onFollow: (follow: boolean) => void;
  onPick: (option: number) => void;
  /** The last leg again, in another sport. */
  onRedoIn: (sport: PlannerSport) => void;
  onUndo: () => void;
  onRedo: () => void;
  /** Closes the loop by another way, or by the same one. */
  onBackToStart: () => void;
  onThereAndBack: () => void;
  onReverse: () => void;
  onClear: () => void;
  onRemoveSelected: () => void;
  onUnselect: () => void;
  /** The file waits for the altitudes. */
  downloading: boolean;
  onDownload: () => void;
  /** "Put it on my watch or GPS". */
  onHelp: () => void;
  onSave: (name: string) => void;
  /** Where the link of the sign-in email leads: back to this drawing. */
  loginReturn: string;
  onLoginLater: () => void;
  shareError: string | null;
  /** Resolves to false when the change was refused. */
  onVisibility: (visibility: Visibility) => Promise<boolean>;
}

/** Its riders go nearly everywhere the others do, and further. */
const WIDEST: PlannerSport = 'offroad';

/** Outlines, on a 24 × 24 grid. */
const ICONS = {
  undo: 'M9 14 4 9l5-5M4 9h10a5.5 5.5 0 0 1 0 11h-3',
  redo: 'm15 14 5-5-5-5M20 9H10a5.5 5.5 0 0 0 0 11h3',
  back: 'M20 12a8 8 0 1 1-2.5-5.8M20 3v5h-5',
  twice: 'M7 20V9a5 5 0 0 1 10 0v10M13 15l4 4 4-4',
  reverse: 'M8 4 4 8l4 4M4 8h15M16 12l4 4-4 4M20 16H5',
  clear: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  follow: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4M18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4M8 17h7a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h7',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 16.5v.1',
};

const Icon = ({ id, size = 18 }: { id: keyof typeof ICONS; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={ICONS[id]} />
  </svg>
);

const STYLE = `
/* Small screens: one sheet, figures then settings then what to do with the route. */
.planner {
  position: absolute; z-index: 25; left: 12px; top: 12px; width: 340px; box-sizing: border-box;
  --covered: max(var(--beta-banner-h, 0px), var(--keyboard, 0px)); /* by the banner, or the keyboard over it */
  max-height: calc(100% - var(--covered) - 24px); display: flex; flex-direction: column;
  overflow: hidden; overflow: clip; /* clip: nothing can scroll the head away */
  background: #fff; border-radius: 12px; box-shadow: 0 4px 24px rgba(0,0,0,0.18);
  font-size: 13px; color: #1f2937; line-height: 1.4;
}
/* Closing and saving are always on screen: only the settings scroll, then what a button of
   the dock has opened. The foot comes upwards: a question is above its button, and after
   it for the keyboard. */
.planner-card { display: contents; } /* as a box of its own, it would shrink under its head */
.planner-head { flex: none; display: flex; align-items: center; gap: 2px; padding: 6px 8px 0 12px; }
.planner-title { flex: 1; margin: 0; font-size: 15px; font-weight: 800; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.planner-body { flex: 0 999999 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 12px 8px; }
.planner-dock { flex: 0 1 auto; min-height: 0; display: flex; flex-direction: column; border-top: 1px solid #e5e7eb; }
.planner-foot { flex: 0 1 auto; min-height: 0; display: flex; flex-direction: column-reverse; padding-bottom: 8px; }
.planner-foot > .planner-row, .planner-foot > .planner-link { flex: none; }
.planner-foot > .planner-row { padding: 0 12px; }
.planner-question { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 12px 3px; }
.planner-question:empty { display: none; }
.planner input { font-size: 16px !important; } /* below, iOS zooms in and hides the button */
.planner button { font: inherit; cursor: pointer; }
.planner button:disabled { cursor: default; opacity: 0.4; }
.planner button:focus-visible, .planner-point:focus-visible { outline: 3px solid #1447e6; outline-offset: 2px; }
.planner svg { flex: none; }
.planner-row { display: flex; gap: 6px; }
.planner-block { margin-top: 8px; }
.planner .planner-block:empty { margin-top: 0; }
.planner-chip, .planner-tool, .planner-action, .planner-option {
  border: 1px solid #d1d5db; background: #fff; color: #1f2937; border-radius: 8px;
  min-height: 40px; padding: 4px; flex: 1 1 0; min-width: 0;
}
.planner-chip[aria-pressed="true"] { border-color: #1447e6; background: #eef2ff; color: #1447e6; font-weight: 700; }
/* The way chosen has the colours of its line on the map. */
.planner-option[aria-pressed="true"] { border-color: ${ROUTE_EDGE_COLOR}; box-shadow: inset 0 0 0 2.5px ${ROUTE_COLOR}; background: #fffbe0; color: ${ROUTE_EDGE_COLOR}; font-weight: 700; }
.planner .planner-chip { line-height: 1.2; } /* « Course à pied » takes two lines */
.planner .planner-tool { display: flex; align-items: center; justify-content: center; gap: 5px; font-size: 12px; min-height: 36px; padding: 4px 2px; }
.planner-icon { display: grid; place-items: center; width: 36px; height: 36px; padding: 0; border: none; border-radius: 8px; background: none; color: #374151; }
.planner-action { font-weight: 700; border-color: #1a4731; color: #1a4731; min-height: 44px; }
.planner-action.main { background: #1a4731; color: #fff; }
.planner-note { border-radius: 8px; padding: 8px 10px; background: #f3f4f6; }
.planner-note.warn { background: #fffbeb; color: #7c2d12; border: 1px solid #fcd34d; }
.planner-help { display: flex; gap: 8px; align-items: center; color: #4b5563; }
.planner .planner-option { font-size: 12px; line-height: 1.3; font-weight: 400; padding: 3px 1px; }
.planner-option strong { display: block; font-size: 13px; }
.planner-loop { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; min-height: 34px; margin-top: 5px; padding: 3px; border: 1.5px solid #1a4731; border-radius: 8px; background: #fff; color: #1a4731; }
.planner .planner-loop { font-weight: 700; }
.planner-link { background: none; border: none; color: #1447e6; font-weight: 700; padding: 10px 0 2px; width: 100%; text-align: center; }
.planner-setting { display: flex; gap: 8px; align-items: center; cursor: pointer; }
.planner-switch { appearance: none; position: relative; width: 36px; height: 20px; margin: 0 0 0 auto; border-radius: 10px; background: #6b7280; cursor: pointer; flex: none; }
.planner-switch::after { content: ''; position: absolute; left: 2px; top: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform 0.15s; }
.planner-switch:checked { background: #1447e6; }
.planner-switch:checked::after { transform: translateX(16px); }
.planner-switch:focus-visible { outline: 3px solid #1447e6; outline-offset: 2px; }
@media (forced-colors: active) { .planner-switch { appearance: auto; } .planner-switch::after { content: none; } }
.planner-profile { display: grid; grid-template-columns: auto 1fr; gap: 0 6px; }
.planner-profile svg { display: block; width: 100%; height: 36px; border-bottom: 1px solid #d1d5db; }
.planner-scale { display: flex; flex-direction: column; justify-content: space-between; text-align: right; font-size: 11px; line-height: 1; color: #4b5563; }
.planner-figures { display: none; }
.planner-stats { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; }
.planner-stats strong { font-size: 18px; }
.planner-climbs { display: flex; flex-wrap: wrap; gap: 0 8px; }
.planner-climbs > * { white-space: nowrap; }
/* The distance beside the icons, the rest on a line of its own, kept free until it comes. */
.planner.drawn .planner-head { flex-wrap: wrap; }
.planner-figures-top, .planner-figures-top > .planner-stats { display: contents; }
.planner-figures-top strong { flex: 1; }
.planner-figures-top .planner-climbs { order: 1; flex: 0 0 100%; min-height: 18px; line-height: 18px; }
.planner.drawn .planner-title { display: none; } /* the map comes first: the figures take its place */
.planner:not(.expanded) .planner-details, .planner-facts { display: none; }
.planner.answering:not(.expanded) .planner-body, .planner.answering:not(.expanded) .planner-history, .planner.answering:not(.expanded) .planner-climbs { display: none; }
.planner.naming .planner-foot > .planner-row, .planner.signing .planner-foot > .planner-row, .planner.naming .planner-to-device { display: none; }
.planner-point {
  width: 34px; height: 34px; padding: 0; border: none; border-radius: 50%; cursor: grab; touch-action: none;
  background: radial-gradient(circle, #fff 0 6px, ${ROUTE_EDGE_COLOR} 6.5px 9.5px, #fff 10px 11px, transparent 11.5px);
}
.planner-point-start { background: radial-gradient(circle, #15803d 0 9px, #fff 9.5px 12px, transparent 12.5px); }
.planner-point-end { background: radial-gradient(circle, #111827 0 9px, #fff 9.5px 12px, transparent 12.5px); }
.planner-point-selected { background: radial-gradient(circle, #f59e0b 0 9px, #fff 9.5px 13px, transparent 13.5px); }
@media (max-width: 640px) {
  .planner {
    left: 0; right: 0; top: auto; bottom: var(--covered); width: 100%; border-radius: 14px 14px 0 0;
    max-height: min(62%, calc(100% - var(--covered) - 8px)); padding-bottom: env(safe-area-inset-bottom, 0px);
  }
  .planner.answering { max-height: calc(100% - var(--covered) - 8px); }
  .planner-block { margin-top: 6px; }
}
/* On its side, the bars leave less than half of it: a question covers the one at the top, and spreads out. */
@media (max-height: 480px) {
  .planner.answering { position: fixed; z-index: 1100; max-height: calc(100dvh - var(--covered) - 8px); }
  .planner-head { padding-top: 2px; }
  .planner .planner-foot { padding-bottom: 6px; }
  .planner .planner-foot > .planner-row { margin-top: 5px; }
  .planner-action { min-height: 40px; }
  .planner-to-device { padding: 4px 0 0; }
  /* The name and its buttons side by side: with the keyboard, 150 px are left. */
  .planner-name-form { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 0 8px; }
  .planner-name-form > label, .planner-name-form > .planner-row { flex: 1 1 200px; }
  .planner-name-form > p { order: 1; flex-basis: 100%; }
}
@media (min-width: 641px) and (max-height: 480px) {
  .planner.answering { top: 4px; width: min(560px, 100% - 24px); }
}
/* With room for both: the settings in a small card, and the route along the bottom of the map.
   The bar has its full height from the start: growing later, it would cover the finish. */
@media (min-width: 901px) and (min-height: 481px), (min-width: 641px) and (min-height: 600px) {
  .map-page { --dock: 110px; }
  .map-page:has(.planner-dock) .maplibregl-ctrl-bottom-right { bottom: calc(var(--beta-banner-h, 0px) + var(--dock)); }
  .planner {
    left: 0; right: 0; top: 0; bottom: var(--covered); width: auto; max-height: none; justify-content: space-between;
    background: none; border-radius: 0; box-shadow: none; overflow: visible; pointer-events: none;
  }
  .planner-card, .planner-dock { pointer-events: auto; background: #fff; }
  .planner-card { display: flex; flex-direction: column; flex: 0 1 auto; min-height: 0; width: 340px; box-sizing: border-box; margin: 12px; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,0.18); overflow: clip; }
  .planner-icon { width: 32px; height: 32px; }
  .planner-expand, .planner-figures-top { display: none; }
  .planner.drawn .planner-title { display: -webkit-box; }
  .planner.drawn .planner-head { flex-wrap: nowrap; }
  .planner:not(.expanded) .planner-details { display: block; }
  .planner .planner-details.planner-ground { display: none; } /* in the bar */
  .planner:not(.expanded) .planner-details.planner-setting { display: flex; }
  .planner.answering:not(.expanded) .planner-body { display: block; }
  .planner.answering:not(.expanded) .planner-history { display: grid; }
  .planner.answering:not(.expanded) .planner-climbs { display: flex; }
  .planner.naming .planner-foot > .planner-row, .planner.signing .planner-foot > .planner-row { display: flex; }
  .planner.naming .planner-to-device { display: block; }
  .planner-dock { flex: none; min-height: var(--dock); box-sizing: border-box; flex-direction: row; align-items: stretch; gap: 20px; padding: 10px 16px; border: none; box-shadow: 0 -2px 12px rgba(0,0,0,0.14); }
  .planner-facts { flex: 1; min-width: 0; display: grid; grid-template-columns: 150px 1fr; align-items: center; gap: 20px; padding: 0; }
  .planner-figures { display: block; align-self: center; }
  .planner-profile svg { height: 56px; }
  .planner-foot { flex: 0 0 300px; justify-content: center; padding: 0; flex-direction: column; }
  .planner-foot > .planner-row { padding: 0; margin-top: 0; }
  .planner-link { padding: 8px 0 0; }
  .planner-question {
    position: absolute; right: 12px; bottom: calc(var(--dock) + 12px); box-sizing: border-box; padding: 4px 14px 14px;
    width: min(340px, 100% - 376px); max-height: calc(100% - var(--dock) - 24px); /* beside the card, under the toolbar */ background: #fff; border-radius: 12px; box-shadow: 0 4px 24px rgba(0,0,0,0.22);
  }
}
@media (min-width: 641px) and (max-width: 900px) and (min-height: 600px) {
  .map-page { --dock: 156px; }
  .planner-facts { grid-template-columns: 1fr; gap: 4px; align-content: start; }
  .planner-foot { flex-basis: 260px; }
}
`;

export default function PlannerPanel(props: PlannerPanelProps) {
  const t = useT();
  const { state, facts, opening, restored, selected, save } = props;
  const { plan, sport, follow, busy, notice } = state;
  /** Where the screen is small: a large one always shows everything. */
  const [expanded, setExpanded] = useState(false);
  const [naming, setNaming] = useState(false);
  /** With the file in hand, the next question is how to put it on a watch. */
  const [downloaded, setDownloaded] = useState(false);
  const [name, setName] = useState('');
  const [sharing, setSharing] = useState(false);
  const [changingShare, setChangingShare] = useState(false);
  useEffect(() => { if (['saved', 'login', 'changed', 'foreign'].includes(save)) setNaming(false); }, [save]);
  useEffect(() => { if (selected >= 0) setSharing(false); }, [selected]); // the point takes its place
  const signingIn = save === 'login';
  const panel = useRef<HTMLElement>(null);
  useKeyboardInset(panel);

  /** As the account has it: what a link shows is then what is on screen. */
  const saved = state.route && !state.dirty ? state.route : null;
  const changeVisibility = async (visibility: Visibility) => {
    setChangingShare(true);
    try { return await props.onVisibility(visibility); } finally { setChangingShare(false); }
  };

  const count = plan.points.length;
  const drawn = plan.legs.length > 0;

  /** What is asked under the drawing: its name, an address, who can see it. */
  if (naming && !drawn) setNaming(false); // or the next drawing would open on the question
  const question = !drawn ? null : naming ? 'name' : signingIn ? 'login' : saved && sharing ? 'share' : null;
  // Alone on a phone, until the rider goes on drawing: what the map then says must show, and stay.
  const [asked, setAsked] = useState({ question: null as typeof question, plan, notice, selected, alone: false });
  if (question !== asked.question) setAsked({ question, plan, notice, selected, alone: !!question });
  else if (asked.alone && (plan !== asked.plan || notice !== asked.notice || (selected >= 0 && selected !== asked.selected))) {
    setAsked({ ...asked, alone: false });
  }
  const answering = asked.alone;
  const total = lineMetres(planLine(plan));
  const offTrace = offTraceMetres(plan);
  const loop = isLoop(plan);
  const wayBack = useMemo(() => otherWaysBack(plan, { sport, follow })[0], [plan, sport, follow]);

  const relief = facts.whole?.relief;
  const figures = (
    <div className="planner-stats" data-testid="planner-stats">
      <strong data-testid="planner-distance">{formatDist(total)}</strong>
      <div className="planner-climbs">
      {relief && (
        <>
          <span data-testid="planner-climb" role="img" aria-label={t('planner.facts.climb', { n: Math.round(relief.ascentM) })} title={t('planner.facts.climb', { n: Math.round(relief.ascentM) })}>↗ {Math.round(relief.ascentM)} m</span>
          <span role="img" aria-label={t('planner.facts.descent', { n: Math.round(relief.descentM) })} title={t('planner.facts.descent', { n: Math.round(relief.descentM) })}>↘ {Math.round(relief.descentM)} m</span>
        </>
      )}
      {offTrace > 20 && (
        <span style={{ color: '#b45309' }} data-testid="planner-off-trace">
          {t('planner.offTrace', { distance: formatDist(offTrace) })}
        </span>
      )}
      </div>
    </div>
  );

  const icon = (id: 'undo' | 'redo' | 'clear', onClick: () => void, enabled: boolean): ReactNode => (
    <button type="button" className="planner-icon planner-history" data-testid={`planner-${id}`} aria-label={t(`planner.tool.${id}`)} title={t(`planner.tool.${id}`)} disabled={!enabled} onClick={onClick}>
      <Icon id={id} />
    </button>
  );

  const header = (
    <div className="planner-head">
      <h2 className="planner-title" title={state.route ? state.name : undefined}>
        {state.route ? t('planner.titleEdit', { name: state.name }) : t('planner.title')}
      </h2>
      {drawn && <div className="planner-figures-top">{figures}</div>}
      {opening === 'ready' && (count > 0 || state.canUndo) && !naming && (
        <>
          {icon('undo', props.onUndo, state.canUndo || busy)}
          {icon('redo', props.onRedo, state.canRedo && !busy)}
          {icon('clear', props.onClear, count > 0)}
        </>
      )}
      {opening === 'ready' && (
        <button
          type="button" className="planner-expand" data-testid="planner-expand" aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          style={{ background: 'none', border: 'none', color: '#1447e6', fontWeight: 700, padding: '8px 6px' }}
        >
          {t(expanded ? 'planner.less' : 'planner.more')}
        </button>
      )}
      <button
        type="button" className="planner-icon" data-testid="planner-close" aria-label={t('planner.close')} title={t('planner.close')} onClick={props.onClose}
        style={{ color: '#6b7280', fontSize: 18, lineHeight: 1 }}
      >✕</button>
    </div>
  );

  if (opening !== 'ready') {
    return (
      <section ref={panel} className="planner" data-testid="planner" aria-label={t('planner.title')}>
        <style>{STYLE}</style>
        <div className="planner-card">
        {header}
        <div className="planner-body">
        <p role={opening === 'loading' ? 'status' : 'alert'} style={{ margin: '8px 0 0' }}>
          {t(opening === 'loading' ? 'sharedRoute.loading' : opening === 'missing' ? 'sharedRoute.missing' : 'sharedRoute.error')}
        </p>
        {opening === 'error' && (
          <div className="planner-row planner-block">
            <button type="button" className="planner-action" onClick={props.onRetry}>{t('common.retry')}</button>
          </div>
        )}
        </div>
        </div>
      </section>
    );
  }

  const sports = (
    <div className="planner-row planner-block" role="group" aria-label={t('planner.sport')}>
      {PILLS.map((pill) => (
        <button
          key={pill} type="button" className="planner-chip" data-testid={`planner-sport-${pill}`}
          aria-pressed={isTicked(state, pill)} onClick={() => props.onSport(tapPill(state, pill))}
        >
          {/* A tick where two can go together: a second tap takes it off. */}
          {(pill === 'gravel' || pill === 'mtb') && isTicked(state, pill) && <span aria-hidden="true">✓ </span>}
          {t(`planner.sport.${pill}`)}
        </button>
      ))}
    </div>
  );

  // The distances of the proposals are those of one leg: say which.
  const choiceLabel = plan.choice
    ? t(plan.choice.leg === 0 ? 'planner.choice' : loop ? 'planner.choiceBack' : 'planner.choiceStep', { n: plan.choice.options.length })
    : undefined;

  const hint = selected >= 0 ? null
    : count === 0 ? t(!follow ? 'planner.hint.startStraight' : sport === 'running' ? 'planner.hint.startRunning' : 'planner.hint.start')
    : count === 1 ? t('planner.hint.next')
    : t('planner.hint.edit');

  const tool = (id: 'back' | 'twice' | 'reverse', onClick: () => void, enabled: boolean): ReactNode => (
    <button type="button" className="planner-tool" data-testid={`planner-${id}`} title={t(`planner.tool.${id}.how`)} disabled={!enabled} onClick={onClick}>
      <Icon id={id} size={14} />
      {t(`planner.tool.${id}`)}
    </button>
  );

  const startSaving = () => {
    setName(props.suggestedName);
    setNaming(true);
    setSharing(false);
  };

  return (
    <section
      ref={panel} data-testid="planner"
      className={`planner${expanded ? ' expanded' : ''}${drawn ? ' drawn' : ''}${answering ? ' answering' : ''}${naming ? ' naming' : ''}${signingIn ? ' signing' : ''}`}
      aria-label={t('planner.title')} aria-busy={busy}
    >
      <style>{STYLE}</style>
      <div className="planner-card">
      {header}
      <div className="planner-body" data-testid="planner-body">
      {drawn && <div className="planner-details planner-ground planner-block"><Ground facts={facts.whole} /></div>}
      {count === 0 ? sports : <div className="planner-details">{sports}</div>}

      <label className="planner-details planner-setting planner-block">
        <Icon id="follow" size={16} />
        <strong>{t('planner.follow')}</strong>
        <input type="checkbox" role="switch" className="planner-switch" data-testid="planner-follow" aria-describedby="planner-follow-how" checked={follow} onChange={(e) => props.onFollow(e.target.checked)} />
      </label>
      {/* Explained before the first line; then its name is enough. */}
      {(!drawn || !follow) && <div id="planner-follow-how" className="planner-details" style={{ color: '#4b5563', marginTop: 2 }}>{t(follow ? 'planner.followOn' : 'planner.followOff')}</div>}

      {restored && drawn && !busy && !state.canUndo && save === 'idle' && (
        <div className="planner-note planner-block" role="status" data-testid="planner-restored">{t('planner.restored')}</div>
      )}

      <div aria-live="polite" className="planner-block">
        {/* On a phone the sport is under "Details": it must not change without a word. */}
        {state.sportBefore && (
          <div className="planner-note" data-testid="planner-now-in" style={notice ? { marginBottom: 6 } : undefined}>
            {t('planner.nowIn', { sport: t(`planner.sport.${sport}`) })}
          </div>
        )}
        {notice ? (
          <div className="planner-note warn" data-testid={`planner-notice-${notice}`}>
            {t(`planner.notice.${notice}`, { sport: t(`planner.sport.${WIDEST}`) })}
            {state.onLast && sport !== WIDEST && (notice === 'no-trace' || notice === 'long-way') && (
              <button type="button" className="planner-link" data-testid="planner-redo-offroad" disabled={busy} onClick={() => props.onRedoIn(WIDEST)}>
                {t('planner.redoIn', { sport: t(`planner.sport.${WIDEST}`) })}
              </button>
            )}
          </div>
        ) : busy ? (
          <span data-testid="planner-busy" style={{ color: '#4b5563' }}>{t('planner.searching')}</span>
        ) : !plan.choice && !state.sportBefore && hint && !(restored && drawn && !state.canUndo) && (
          <div className="planner-note planner-help"><Icon id="help" size={16} /><span>{hint}</span></div>
        )}
      </div>

      {plan.choice && (
        <div role="status" style={{ marginTop: 6, fontWeight: 700 }}>{choiceLabel}</div>
      )}
      {plan.choice && (
        <div className="planner-row" style={{ marginTop: 6 }} role="group" aria-label={choiceLabel}>
          {plan.choice.options.map((leg, option) => (
            <button
              key={option} type="button" className="planner-option" data-testid={`planner-option-${option}`}
              aria-pressed={plan.choice!.picked === option} onClick={() => props.onPick(option)}
            >
              <strong>{formatDist(lineMetres(leg.line))}</strong>
              <OptionFacts facts={facts.options[option]} roadBike={sport === 'route' || state.sportBefore === 'route'} />
            </button>
          ))}
        </div>
      )}
      {/* Next to the ways it comes back by, and in place of the hint: the panel keeps its height. */}
      {plan.choice && !loop && (
        <button type="button" className="planner-loop" data-testid="planner-back" onClick={props.onBackToStart}>
          <Icon id="back" size={15} />
          {/* An edit on its way would change the length: none is promised. */}
          {wayBack && !busy ? t('planner.loop.total', { distance: formatDist(total + lineMetres(wayBack.line)) }) : t('planner.loop')}
        </button>
      )}
      {plan.choice && loop && selected < 0 && <div style={{ marginTop: 6, color: '#4b5563' }}>{t('planner.hint.detour')}</div>}

      {selected >= 0 && (
        <div ref={bringIntoView} className="planner-row planner-block" data-testid="planner-selected" style={{ alignItems: 'center' }}>
          <span style={{ flex: 1 }}>
            {selected === 0 ? t('planner.point.start') : selected === count - 1 ? t('planner.point.end') : t('planner.point.step', { n: selected })}
            {' · '}{t('planner.point.drag')}
          </span>
          <button type="button" className="planner-action" data-testid="planner-remove-point" style={{ flex: '0 0 auto' }} onClick={props.onRemoveSelected}>
            {t('planner.point.remove')}
          </button>
        </div>
      )}

      {drawn && (
        <div className="planner-row planner-block">
          {(!plan.choice || loop) && tool('back', props.onBackToStart, !loop)}
          {tool('twice', props.onThereAndBack, !loop && !busy)}
          {tool('reverse', props.onReverse, true)}
        </div>
      )}
      </div>
      </div>

      {drawn && (
      <div className="planner-dock">
      <div className="planner-facts">
        <div className="planner-figures">{figures}</div>
        <Ground facts={facts.whole} />
      </div>
      <div className="planner-foot" data-testid="planner-foot">
      <div className="planner-row planner-block">
        {saved ? (
          <button type="button" className="planner-action main" data-testid="planner-share" aria-expanded={sharing} onClick={() => setSharing((v) => !v)}>
            {t('routeCard.share')}
          </button>
        ) : (
          <button type="button" className="planner-action main" data-testid="planner-save" onClick={startSaving} disabled={busy || naming || signingIn}>
            {t('common.save')}
          </button>
        )}
        <button type="button" className="planner-action" data-testid="planner-gpx" onClick={() => { setDownloaded(true); props.onDownload(); }} disabled={busy || props.downloading}>
          {t(props.downloading ? 'planner.preparing' : 'sharedRoute.downloadGpx')}
        </button>
      </div>
      <button type="button" className={`planner-link planner-to-device${downloaded ? '' : ' planner-details'}`} data-testid="planner-to-device" onClick={props.onHelp}>
        {t('planner.toDevice')}
      </button>

      <div className="planner-question">
      {question === 'share' && saved && (
        <div ref={bringIntoView} className="planner-block">
          <RouteSharePanel route={{ id: saved.id, name: state.name, visibility: saved.visibility }} busy={changingShare} onVisibility={changeVisibility} />
          {props.shareError && <div role="alert" data-testid="planner-share-error" className="planner-note warn planner-block">{props.shareError}</div>}
        </div>
      )}

      {question === 'name' && (
        <form
          ref={bringIntoView} className="planner-block planner-name-form" data-testid="planner-save-form"
          onSubmit={(e) => { e.preventDefault(); if (name.trim()) props.onSave(name.trim()); }}
        >
          <label>
            <span style={{ fontWeight: 700 }}>{t('planner.name')}</span>
            <input
              data-testid="planner-name" value={name} maxLength={MAX_NAME} onChange={(e) => setName(e.target.value)} autoFocus
              style={{ width: '100%', boxSizing: 'border-box', padding: '9px 10px', fontSize: 16, border: '1.5px solid #d1d5db', borderRadius: 8, marginTop: 4 }}
            />
          </label>
          <p style={{ margin: '6px 0 0', color: '#4b5563' }}>
            {t(!state.route ? 'planner.savePrivate' : state.route.visibility === 'private' ? 'planner.saveOver' : 'planner.saveOverShared')}
          </p>
          <div className="planner-row" style={{ marginTop: 8 }}>
            <button type="submit" className="planner-action main" data-testid="planner-save-confirm" disabled={!name.trim() || save === 'saving'}>
              {t(save === 'saving' ? 'planner.saving' : 'common.save')}
            </button>
            <button type="button" className="planner-action" onClick={() => setNaming(false)}>{t('common.cancel')}</button>
          </div>
        </form>
      )}

      {question === 'login' && (
        <div ref={bringIntoView} className="planner-block" data-testid="planner-login">
          <EmailLoginForm variant="light" redirect={props.loginReturn} intro={
            <p style={{ margin: '0 0 8px' }}>
              <strong style={{ display: 'block' }}>{t('planner.login.title')}</strong>
              {t('planner.login.how')}
            </p>
          } />
          <button type="button" className="planner-link" data-testid="planner-login-later" onClick={props.onLoginLater}>{t('planner.login.later')}</button>
        </div>
      )}

      {(save === 'error' || save === 'full' || save === 'gone' || save === 'changed' || save === 'foreign') && (
        <div ref={bringIntoView} role="alert" className="planner-note warn planner-block" data-testid="planner-save-error">
          {t({ full: 'meRoutes.failed.full', gone: 'planner.saveGone', changed: 'planner.saveChanged', foreign: 'planner.saveForeign', error: 'planner.saveError' }[save])}
        </div>
      )}
      {save === 'saved' && !state.dirty && (
        <div ref={bringIntoView} role="status" className="planner-note planner-block" data-testid="planner-saved">
          {t('planner.savedNote')}{' '}
          <a href="/me/routes" style={{ color: '#1447e6', fontWeight: 700 }}>{t('planner.myRoutes')}</a>
        </div>
      )}
      </div>
      </div>
      </div>
      )}
    </section>
  );
}

/** What tells two proposals apart, besides the distance. */
function OptionFacts({ facts, roadBike }: { facts: LineFacts | undefined; roadBike: boolean }) {
  const t = useT();
  const { relief = null, surface = null } = facts ?? {};
  const offRoad = surface && surface.pct.unknown < 50 ? surface.pct.unpaved + surface.pct.trail : null;
  // Two lines from the start: a button must not grow under a finger about to tap it.
  return (
    <>
      <span style={{ display: 'block' }}>{relief ? `↗ ${Math.round(relief.ascentM)} m` : '\u00a0'}</span>
      {/* On a road bike this decides between two ways. */}
      <span style={{ display: 'block', ...(roadBike && offRoad !== null && offRoad >= 15 ? { color: '#b45309', fontWeight: 700 } : {}) }}>
        {offRoad === null ? '\u00a0' : t('planner.facts.offRoad', { n: offRoad })}
      </span>
    </>
  );
}

function Ground({ facts }: { facts: LineFacts | undefined }) {
  const t = useT();
  const muted = { color: '#4b5563' };
  if (!facts) return <span style={muted}>{t('planner.facts.looking')}</span>;
  const { relief, surface } = facts;
  if (!relief && !surface) return <span style={muted} data-testid="planner-no-facts">{t('planner.facts.unavailable')}</span>;
  return (
    <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
      {relief ? <ReliefProfile relief={relief} /> : <span style={muted}>{t('planner.facts.noRelief')}</span>}
      <div className="planner-details">
        {surface ? <SurfaceBar surface={surface} /> : <span style={muted}>{t('planner.facts.noSurface')}</span>}
      </div>
    </div>
  );
}
