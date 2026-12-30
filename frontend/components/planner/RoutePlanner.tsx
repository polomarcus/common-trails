'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import PlannerPanel from '@/components/planner/PlannerPanel';
import SendToDeviceHelp from '@/components/planner/SendToDeviceHelp';
import { usePlannerSession } from '@/hooks/usePlannerSession';
import { useRouteFacts } from '@/hooks/useRouteFacts';
import { getToken } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';
import { failureText, patchRoute, type Visibility } from '@/lib/my-routes';
import { gpxFileName, planToGpx } from '@/lib/planner/gpx';
import { PlannerMapView } from '@/lib/planner/map-view';
import { isLoop, lineMetres, planLine } from '@/lib/planner/plan';
import { factsWithin, type LineFacts } from '@/lib/planner/route-facts';
import { saveRoute, withAltitudes } from '@/lib/planner/saved-routes';
import type { LngLat, PlannerSport } from '@/lib/planner/types';

/** `login`: an account is needed; the drawing stays on screen and in this browser. */
export type SaveState = { status: 'idle' | 'saving' | 'saved' | 'error' | 'login' } | { status: 'refused'; reason: string };

interface RoutePlannerProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  map: any;
  /** The saved route to edit, null for a new drawing. */
  routeId: string | null;
  onClose: () => void;
  /** The map now shows the drawing: nothing else should move it. */
  onViewTaken: () => void;
  onSaved: (id: string) => void;
  onSport: (heatmapSport: string) => void;
}

const HEATMAP_SPORT: Record<PlannerSport, string> = { route: 'road', offroad: 'offroad', running: 'running' };

/** The "Tracer" mode of the map: draw a route by following the community's traces. */
export default function RoutePlanner({ map, routeId, onClose, onViewTaken, onSaved, onSport }: RoutePlannerProps) {
  const { t } = useI18n();
  const { session, state, opening, restored, keep, attach, retry } = usePlannerSession(
    routeId, (name) => t('planner.copyName', { name }));
  const { plan, sport } = state;
  const [selected, setSelected] = useState<number | null>(null);
  const [save, setSave] = useState<SaveState>({ status: 'idle' });
  const [shareError, setShareError] = useState<string | null>(null);
  const [helping, setHelping] = useState(false);
  const facts = useRouteFacts(plan, state.busy);
  const view = useRef<PlannerMapView | null>(null);

  // The heatmap shows the traces that the drawing can follow.
  useEffect(() => { onSport(HEATMAP_SPORT[sport]); }, [sport, onSport]);

  // ── The drawing on the map (rebuilt when the basemap changes) ────────────
  const label = useRef((index: number, count: number): string => String(index + 1) + count);
  label.current = (index, count) => (
    index === 0 ? t('planner.point.start') : index === count - 1 ? t('planner.point.end') : t('planner.point.step', { n: index }));
  useEffect(() => {
    if (!map || opening !== 'ready') return;
    const drawn = new PlannerMapView(map, {
      onAppend: (at, reach) => { setSelected(null); void session.append(at, reach); },
      onInsert: (at) => { void session.insert(at); },
      onMove: (id, at, reach) => { void session.move(id, at, reach); },
      onPull: (from, to, reach) => { void session.pull(from, to, reach); },
      onPick: (option) => session.pick(option),
      onSelect: (id) => setSelected((current) => (current === id ? null : id)),
    }, (index, count) => label.current(index, count));
    drawn.draw(session.getState().plan);
    view.current = drawn;
    return () => { drawn.close(); view.current = null; };
  }, [map, opening, session]);
  useEffect(() => { view.current?.draw(plan, selected); }, [plan, selected]);

  // A drawing that comes back, or a saved route: show it, unless the address says where to look.
  const fitted = useRef(false);
  useEffect(() => {
    if (!map || opening !== 'ready' || fitted.current) return;
    fitted.current = true;
    const line = planLine(session.getState().plan);
    if (line.length < 2) return;
    onViewTaken();
    if (new URLSearchParams(window.location.search).has('lat')) return;
    view.current?.reveal([line], { onlyIfHidden: false, animate: false });
  }, [map, opening, session, onViewTaken]);

  /** The ways to choose from, whole: after a zoom on the finish, the start is far off the screen. */
  const revealWays = useCallback(() => {
    const { plan: now } = session.getState();
    view.current?.reveal(now.choice ? now.choice.options.map((leg) => leg.line) : [planLine(now)]);
  }, [session]);
  // Once, when the first way appears. Later edits never move the map by themselves.
  const pointsBefore = useRef<number | null>(null);
  useEffect(() => {
    if (opening !== 'ready') return;
    const before = pointsBefore.current;
    pointsBefore.current = plan.points.length;
    if (before !== null && before < 2 && plan.points.length >= 2) revealWays();
  }, [opening, plan, revealWays]);

  // ── Keyboard ─────────────────────────────────────────────────────────────
  const removeSelected = useCallback(() => {
    if (selected !== null) void session.remove(selected);
    setSelected(null);
  }, [selected, session]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement | null)?.tagName ?? '')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) session.redo(); else session.undo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') removeSelected();
      else if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session, removeSelected]);

  // ── Taking it away ───────────────────────────────────────────────────────
  const km = Math.round(lineMetres(planLine(plan)) / 1000);
  const suggestedName = state.name || t(isLoop(plan) ? 'planner.loopName' : 'planner.defaultName', { km });

  /** Clicked before the altitudes came: worth a short wait, not a long one. */
  const factsNow = async (line: LngLat[]): Promise<LineFacts> => (
    facts.whole?.relief ? facts.whole : factsWithin(line, 4000));

  const downloadGpx = async () => {
    const line = planLine(plan);
    const { relief } = await factsNow(line);
    const file = new Blob([planToGpx(suggestedName, sport, withAltitudes(line, relief?.elevations ?? null))], { type: 'application/gpx+xml' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = gpxFileName(suggestedName);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  };

  const saveAs = async (name: string) => {
    if (!getToken()) {
      session.setName(name);
      keep(); // the link in the email opens another tab
      setSave({ status: 'login' });
      return;
    }
    setSave({ status: 'saving' });
    const content = { ...session.getState(), name };
    const result = await saveRoute(content, await factsNow(planLine(content.plan)));
    if (result.status === 'login') { session.setName(name); keep(); }
    if (result.status === 'saved') {
      attach(result.route, name, content.plan);
      onSaved(result.route.id);
    }
    setSave(result.status === 'refused' ? result : { status: result.status });
  };

  const share = async (visibility: Visibility): Promise<boolean> => {
    setShareError(null);
    try {
      session.setVisibility((await patchRoute(state.route!.id, { visibility })).visibility);
      return true;
    } catch (err) {
      setShareError(failureText(err, t));
      return false;
    }
  };

  return (
    <>
    <PlannerPanel
      state={state}
      facts={facts}
      opening={opening}
      restored={restored}
      selected={plan.points.findIndex((p) => p.id === selected)}
      suggestedName={suggestedName}
      save={save}
      onRetry={retry}
      onClose={() => { keep(); onClose(); }}
      onSport={(next) => session.setSport(next)}
      onFollow={(follow) => session.setFollow(follow)}
      onPick={(option) => { session.pick(option); revealWays(); }}
      onUndo={() => session.undo()}
      onRedo={() => session.redo()}
      onBackToStart={() => { void session.backToStart().then(revealWays); }}
      onReverse={() => { void session.reverse(); }}
      onClear={() => { setSelected(null); setSave({ status: 'idle' }); session.clear(); }}
      onRemoveSelected={removeSelected}
      onUnselect={() => setSelected(null)}
      onDownload={() => { void downloadGpx(); }}
      onHelp={() => setHelping(true)}
      onSave={saveAs}
      loginReturn={`/map?tracer=${state.route?.id ?? routeId ?? '1'}`}
      onLoginLater={() => setSave({ status: 'idle' })}
      shareError={shareError}
      onVisibility={share}
    />
    {helping && <SendToDeviceHelp onDownload={() => { void downloadGpx(); }} onClose={() => setHelping(false)} />}
    </>
  );
}
