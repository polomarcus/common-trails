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
import { MAX_NAME, saveRoute, withAltitudes, type SaveResult } from '@/lib/planner/saved-routes';
import { drawingKey } from '@/lib/planner/session';
import { heatmapSportOf } from '@/lib/planner/sports';
import type { LngLat } from '@/lib/planner/types';

/** `login`: an account is needed; the drawing stays on screen and in this browser. */
export type SaveState = 'idle' | 'saving' | SaveResult['status'];

interface RoutePlannerProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  map: any;
  /** The saved route to edit, null for a new drawing. */
  routeId: string | null;
  onClose: () => void;
  /** The map now shows the drawing: nothing else should move it. */
  onViewTaken: () => void;
  /** What `?tracer=` has to say to come back to this drawing. */
  onAddress: (tracer: string) => void;
  onSport: (heatmapSport: string) => void;
}

/** How long a file waits for the altitudes: 200 km of them take some 5 seconds. */
const RELIEF_WAIT_MS = 12_000;
const SURFACE_WAIT_MS = 4_000;

/** The "Tracer" mode of the map: draw a route by following the community's traces. */
export default function RoutePlanner({ map, routeId, onClose, onViewTaken, onAddress, onSport }: RoutePlannerProps) {
  const { t } = useI18n();
  const { session, state, opening, restored, keep, attach, retry } = usePlannerSession(
    routeId, (name) => t('planner.copyName', { name }));
  const { plan } = state;
  const [selected, setSelected] = useState<number | null>(null);
  const [save, setSave] = useState<SaveState>('idle');
  const [shareError, setShareError] = useState<string | null>(null);
  const [helping, setHelping] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const facts = useRouteFacts(plan, state.busy);
  const view = useRef<PlannerMapView | null>(null);

  // The heatmap shows the traces that the drawing can follow.
  const shown = heatmapSportOf(state);
  useEffect(() => { onSport(shown); }, [shown, onSport]);

  const address = drawingKey(state) ?? '1';
  useEffect(() => { if (opening === 'ready') onAddress(address); }, [opening, address, onAddress]);

  // ── The drawing on the map (rebuilt when the basemap changes) ────────────
  const label = useRef((index: number, count: number): string => String(index + 1) + count);
  label.current = (index, count) => (
    index === 0 ? t('planner.point.start') : index === count - 1 ? t('planner.point.end') : t('planner.point.step', { n: index }));
  useEffect(() => {
    if (!map || opening !== 'ready') return;
    const drawn = new PlannerMapView(map, {
      onAppend: (at, reach) => { setSelected(null); void session.append(at, reach); },
      onInsert: (at) => { void session.insert(at); },
      onMove: (id, at, reach) => { void session.move(id, at, reach).then(() => drawn.settle()); },
      onPull: (from, to, reach) => { void session.pull(from, to, reach); },
      onPick: (option) => session.pick(option),
      onSelect: (id) => setSelected((current) => (current === id ? null : id)),
    }, (index, count) => label.current(index, count));
    drawn.draw(session.getState().plan);
    view.current = drawn;
    return () => { drawn.close(); view.current = null; };
  }, [map, opening, session]);
  useEffect(() => { view.current?.draw(plan, selected); }, [plan, selected]);

  // Nothing else moves the map once there is something on it.
  const started = plan.points.length > 0;
  useEffect(() => { if (started) onViewTaken(); }, [started, onViewTaken]);

  // A drawing that comes back, or a saved route: show it. When the address says
  // where to look, only if nothing of the line is there.
  const fitted = useRef(false);
  useEffect(() => {
    if (!map || opening !== 'ready' || fitted.current) return;
    fitted.current = true;
    const line = planLine(session.getState().plan);
    const placed = new URLSearchParams(window.location.search).has('lat');
    view.current?.reveal([line], { unless: placed ? 'part' : 'all', animate: false });
  }, [map, opening, session]);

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
    if (helping) return; // the window in front has the keyboard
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
  }, [session, removeSelected, helping]);

  // ── Taking it away ───────────────────────────────────────────────────────
  const km = Math.round(lineMetres(planLine(plan)) / 1000);
  const suggestedName = state.name || t(isLoop(plan) ? 'planner.loopName' : 'planner.defaultName', { km });

  /** Clicked before the altitudes came: worth a wait, not an endless one. */
  const factsNow = async (line: LngLat[]): Promise<LineFacts> => (
    facts.whole?.relief ? facts.whole : factsWithin(line, RELIEF_WAIT_MS, SURFACE_WAIT_MS));

  const downloadGpx = async () => {
    const line = planLine(plan);
    setDownloading(true);
    const { relief } = await factsNow(line).finally(() => setDownloading(false));
    const file = new Blob([planToGpx(suggestedName, state, withAltitudes(line, relief?.elevations ?? null))], { type: 'application/gpx+xml' });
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
      setSave('login');
      return;
    }
    setSave('saving');
    const { drawing } = session;
    const content = { ...session.getState(), name };
    const result = await saveRoute(content, await factsNow(planLine(content.plan)));
    // Cleared in the meantime: what is on screen now is not what was saved.
    if (session.drawing !== drawing) return;
    if (result.status === 'saved') attach(result.route, content.plan);
    else session.setName(name);
    if (result.status === 'gone') session.forgetRoute();
    if (result.status === 'changed' || result.status === 'foreign') session.becomeCopy(t('planner.copyName', { name }).slice(0, MAX_NAME));
    keep();
    setSave(result.status);
  };

  const share = async (visibility: Visibility): Promise<boolean> => {
    setShareError(null);
    try {
      session.setRoute({ ...state.route!, visibility: (await patchRoute(state.route!.id, { visibility })).visibility });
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
      onRedoIn={(other) => { void session.redoLastIn(other).then(revealWays); }}
      onUndo={() => session.undo()}
      onRedo={() => session.redo()}
      onBackToStart={() => { void session.backToStart().then(revealWays); }}
      onThereAndBack={() => { void session.thereAndBack().then(revealWays); }}
      onReverse={() => { void session.reverse(); }}
      onClear={() => { setSelected(null); setSave('idle'); session.clear(); }}
      onRemoveSelected={removeSelected}
      onUnselect={() => setSelected(null)}
      downloading={downloading}
      onDownload={() => { void downloadGpx(); }}
      onHelp={() => setHelping(true)}
      onSave={saveAs}
      loginReturn={`/map?tracer=${address}`}
      onLoginLater={() => setSave('idle')}
      shareError={shareError}
      onVisibility={share}
    />
    {helping && <SendToDeviceHelp onDownload={() => { void downloadGpx(); }} onClose={() => setHelping(false)} returnFocusTo={() => document.querySelector('[data-testid="planner-to-device"]')} />}
    </>
  );
}
