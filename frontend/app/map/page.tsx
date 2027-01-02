'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { API_URL } from '@/lib/api-client';
import { getToken } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';
import { filterUserTraces } from '@/lib/user-traces-layers';
import { buildFilesConsentFields } from '@/lib/strava-archive-consent';
import { addMapSourcesAndLayers, wireMapEventHandlers } from '@/lib/init-map-layers';
import { trace as perfTrace } from '@/lib/perf-trace';
import { type GpxPreviewData, parseGpxFile } from '@/lib/gpx-utils';
import { BASEMAPS } from '@/lib/basemap-styles';
import { ImportModal } from '@/components/map/MapModals';
import ExportHeatmapModal from '@/components/ExportHeatmapModal';
import { sportLabel } from '@/lib/sport-label';
import MapToolbar from '@/components/map/MapToolbar';
import MapLegend from '@/components/map/MapLegend';
import MapNote from '@/components/map/MapNote';
import SelectedActivityCard from '@/components/map/SelectedActivityCard';
import SharedRouteCard from '@/components/map/SharedRouteCard';
import MapActivitiesNotice, { MAP_ACTIVITIES_LIMIT } from '@/components/map/MapActivitiesNotice';
import HeatmapUnavailableNotice from '@/components/map/HeatmapUnavailableNotice';
import { watchHeatmapAvailability } from '@/lib/heatmap-availability';
import ElevationProfile from '@/components/ElevationProfile';
import PublicRoutesPanel from '@/components/PublicRoutesPanel';
import { useLayerToggles } from '@/hooks/useLayerToggles';
import type { LayerToggles, WaymarkedToggles } from '@/hooks/useLayerToggles';
import { useHeatmapControl } from '@/hooks/useHeatmapControl';
import { useUserMenu } from '@/hooks/useUserMenu';
import { useMapLayerSync } from '@/hooks/useMapLayerSync';
import { useSharedRoute } from '@/hooks/useSharedRoute';
import { NORMAL, HIGH_CONTRAST } from '@/lib/routing-style';
import { withActivitySport } from '@/lib/activity-sport';
import DefaultSportNotice from '@/components/map/DefaultSportNotice';
import { applyDefaultSportChange, type DefaultSportChange } from '@/lib/default-sport';
import {
  fetchMyHeatmapManifest, loadMyHeatmapFile, summaryToActivityItems, setUserActivitiesSource,
} from '@/lib/my-heatmap-file';
import { getHeatmapAppearance } from '@/lib/heatmap-appearance';
import { homeViewCenter, HOME_VIEW_ZOOM } from '@/lib/home-view';
import { type ActivityItem, getTrackCenter, getTrackBbox, computeTraceMarkerPositions, lineParts } from '@/lib/map-utils';
import { loadMaplibre } from '@/lib/maplibre';

const Map = dynamic(() => import('@/components/Map'), { ssr: false });
// Loaded on demand: most visitors only look at the map.
const RoutePlanner = dynamic(() => import('@/components/planner/RoutePlanner'), { ssr: false });

const IS_OFFLINE = process.env.NEXT_PUBLIC_MAP_OFFLINE === 'true';

// Routes are drawn by components/planner (its own layers and gestures). The
// variants of the old router are gone: empty values feed the shared
// useMapLayerSync hook, which optional-chains every removed source.
const EMPTY_VARIANTS: never[] = [];
const EMPTY_VARIANT_IDS = new Set<string>();

/** `/map` query string with the drawing set or removed. The shown route or ride goes with it. */
function withTracer(search: string, tracer: string | null): string {
  const params = new URLSearchParams(search);
  for (const name of ['tracer', 'route', 'activity']) params.delete(name);
  if (tracer) params.set('tracer', tracer);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** The server refused the dropped .gpx for good: worded by `strava.reason.*`, no "retry". */
type GpxRefusal = 'out_of_scope' | 'too_dense' | 'unreadable';
/** Where the import of the dropped .gpx stands. 'undated' = stored, but private
 * only (no date → a planned route, see backend provenance.py). */
type GpxImport = 'idle' | 'importing' | 'done' | 'undated' | 'duplicate' | 'error' | GpxRefusal;

/** The address already says where to look: a position, or a route to fit. */
function opensOnAPlace(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.has('lat') || params.has('route');
}

export default function MapPage() {
  const { t, locale } = useI18n();
  // Shown above « Importer » and recorded as the consent: one value for both.
  const dropConsentText = t('strava.archive.consentLabel');
  const dateLocale = locale === 'en' ? 'en-GB' : 'fr-FR';
  const router = useRouter();

  // ── Layer toggles (heatmap / dfci / traces / cells / basemap) ───
  const {
    layers, setLayers, waymarked, setWaymarked,
    highContrast, setHighContrast,
    showLayersMenu, setShowLayersMenu, showMoreLayers, setShowMoreLayers,
    showBasemapMenu, setShowBasemapMenu, basemapKey, setBasemapKey,
    layersMenuRef, basemapMenuRef,
  } = useLayerToggles();

  const rv = highContrast ? HIGH_CONTRAST : NORMAL;

  // Backend readiness — single fetch with retries (non-blocking)
  const [backendReady, setBackendReady] = useState(false);
  const [backendEdges, setBackendEdges] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const fetchSummary = async () => {
      const delays = [0, 1500, 3000]; // immediate, then 1.5s, then 3s
      for (const delay of delays) {
        if (cancelled) return;
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        try {
          const res = await fetch(`${API_URL}/heatmap/summary`);
          if (res.ok) {
            const data = await res.json();
            if (!cancelled) { setBackendEdges(data.total_edges ?? 0); setBackendReady(true); }
            return;
          }
        } catch { /* backend not up yet */ }
      }
    };
    fetchSummary();
    return () => { cancelled = true; };
  }, []);

  // The map's "Import / Contribute" affordance is a thin signpost to the
  // single canonical import place (/strava) — no in-map upload form.
  const [showImportModal, setShowImportModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  // Community heatmap source failed (tiles host down) → small notice.
  const [heatmapUnavailable, setHeatmapUnavailable] = useState(false);

  // User menu — state + actions from useUserMenu hook
  const {
    showUserMenu, setShowUserMenu,
    userEmail, isAdmin,
    handleLogout,
  } = useUserMenu();

  // Trace hover popup
  const [tracePopup, setTracePopup] = useState<{
    x: number; y: number;
    name: string; sport: string; distance_m: number;
    elevation_gain_m: number; activity_date: string | null;
    actId: string;
  } | null>(null);
  const popupHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const exploreModeRef = useRef(false);

  // Map instance (received from Map.onMapReady)
  const [mapInstance, setMapInstance] = useState<unknown>(null);
  const mapInstanceRef = useRef<unknown>(null);

  // ── Heatmap control hook (routing/editor decommissioned → never in route mode) ──
  const {
    heatmapSport, setHeatmapSport,
    heatmapDays, setHeatmapDays,
    heatmapLoading, dfciCount,
    exploreMode, setExploreMode,
    exploreSport, setExploreSport,
    heatmapPopup, setHeatmapPopup,
    heatHover, setHeatHover,
    loadCommunityHeatmap, loadDfciTrails,
  } = useHeatmapControl(mapInstance, layers.heatmap, false, '');

  // Beta banner (dismissible, persisted in localStorage)
  const [betaDismissed, setBetaDismissed] = useState(false);
  useEffect(() => {
    if (localStorage.getItem('cc_beta_dismissed') === '1') setBetaDismissed(true);
  }, []);

  // GPX drag & drop preview (contribution path — parse a dropped .gpx, preview,
  // then upload to /gpx/upload). Independent of the removed route editor.
  // ``file`` is the dropped file itself: THAT is what gets uploaded, never a GPX
  // rebuilt from the preview (its dates are what puts a ride on the common map).
  const [gpxPreview, setGpxPreview] = useState<(GpxPreviewData & { file: File }) | null>(null);
  // In-map GPX-preview import feedback (was silent: no success/error, double-
  // submittable).
  const [gpxImport, setGpxImport] = useState<GpxImport>('idle');
  const gpxRefused = gpxImport === 'out_of_scope' || gpxImport === 'too_dense' || gpxImport === 'unreadable';
  // The file on screen NOW: another one can be dropped while an import is in
  // flight, and must not be shown (nor closed) as if it were the imported one.
  const gpxFileRef = useRef<File | null>(null);
  const [gpxDragOver, setGpxDragOver] = useState(false);
  // Sport of the dropped trace — REQUIRED, no preselection (a silent "VTT"
  // default mislabelled road rides in the common heatmap).
  const [gpxSport, setGpxSport] = useState<string | null>(null);
  // The message at the top of the map — one at a time, the latest wins.
  const [mapNote, setMapNote] = useState<{ testId: string; text: string; id?: string } | null>(null);

  const layersReady = useRef(false);
  const traceMarkersRef = useRef<any[]>([]);

  // ── Sidebar state ─────────────────────────────────────────────────────────
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  // Surface a personal-routes load failure instead of silently leaving the
  // sidebar empty (a 500 used to be swallowed → invisible blank). Non-fatal:
  // the rest of the map still works.
  const [activitiesError, setActivitiesError] = useState<boolean>(false);
  // null until /me/activities answered (never shown for logged-out visitors).
  const [activitiesReturned, setActivitiesReturned] = useState<number | null>(null);
  // Then the empty card says it: the message would hide its import button.
  const lastTraceDeleted = activitiesReturned === 0 && mapNote?.testId === 'activity-deleted';
  // True while /me/activities is in flight → "Chargement de tes traces…" on the
  // "Ma heatmap" row. Only ever set inside loadActivities (post-mount, token
  // present), so the static/first render stays identical (#418).
  const [activitiesLoading, setActivitiesLoading] = useState<boolean>(false);
  // True when "Ma heatmap" comes from the per-user PMTiles file (every
  // activity, no 5000 cap) rather than GET /me/activities.
  const [activitiesFromFile, setActivitiesFromFile] = useState<boolean>(false);
  const activitiesRef = useRef<ActivityItem[]>([]);
  // Last FeatureCollection pushed to the "Ma heatmap" source — kept so a sport
  // correction can patch one feature and re-set the source without a refetch.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const userActivitiesGeojsonRef = useRef<any>(null);
  const [selectedActivity, setSelectedActivity] = useState<ActivityItem | null>(null);
  const layersBeforeActivityRef = useRef<LayerToggles | null>(null);

  // Route opened from its link (?route=<id>) or from the public routes panel.
  const {
    status: routeStatus, route: viewedRoute, open: openSharedRoute, close: closeRoute, retry: retryRoute,
  } = useSharedRoute();
  // One card at a time: opening a route closes the ride, and the other way round.
  const openRoute = useCallback((id: string) => {
    setSelectedActivity(null);
    void openSharedRoute(id);
  }, [openSharedRoute]);
  useEffect(() => { if (selectedActivity) closeRoute(); }, [selectedActivity, closeRoute]);

  // ── Drawing a route: `?tracer=1` = a new one, `?tracer=<id>` = a saved one ──
  // Read after mount only: /map is a static export (React #418).
  const [tracer, setTracer] = useState<string | null>(null);
  const drawingRef = useRef(false);
  /** The map already shows what the visitor came for: don't jump to their home area. */
  const viewTakenRef = useRef(false);
  const takeView = useCallback(() => { viewTakenRef.current = true; }, []);
  /** What the visitor had on the map: given back when the drawing closes. */
  const beforeDrawing = useRef({ sport: 'all', heatmap: true, myTraces: true, explore: false });
  const setTracerAddress = useCallback((value: string | null) => {
    window.history.replaceState(null, '', `${window.location.pathname}${withTracer(window.location.search, value)}`);
  }, []);
  const startDrawing = useCallback((id: string) => {
    drawingRef.current = true;
    beforeDrawing.current = { sport: heatmapSport, heatmap: layers.heatmap, myTraces: layers.myTraces, explore: exploreMode };
    setTracePopup(null);
    setHeatmapPopup(null);
    setHeatHover(null);
    setSelectedActivity(null);
    setExploreMode(false);
    closeRoute();
    setLayers((prev) => ({ ...prev, heatmap: true }));
    setTracer(id);
  }, [heatmapSport, layers.heatmap, layers.myTraces, exploreMode, setHeatmapPopup, setHeatHover, setExploreMode, closeRoute, setLayers]);
  const stopDrawing = useCallback(() => {
    drawingRef.current = false;
    setTracer(null);
    setTracerAddress(null);
    const { sport, heatmap, myTraces, explore } = beforeDrawing.current;
    setHeatmapSport(sport);
    setExploreMode(explore);
    setLayers((prev) => ({ ...prev, heatmap, myTraces }));
  }, [setTracerAddress, setHeatmapSport, setExploreMode, setLayers]);
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get('tracer');
    if (asked) startDrawing(asked);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Layers hidden while a route is open, restored on close (useMapLayerSync).
  const layersBeforeRouteRef = useRef<LayerToggles | null>(null);
  const waymarkedBeforeRouteRef = useRef<WaymarkedToggles | null>(null);
  const viewedRouteProfileDataRef = useRef<any>(null);
  const routeTooltipRef = useRef<HTMLDivElement | null>(null);

  // Keep activitiesRef in sync so map event handlers can access current list
  useEffect(() => { activitiesRef.current = activities; }, [activities]);
  useEffect(() => { exploreModeRef.current = exploreMode; }, [exploreMode]);
  useEffect(() => { mapInstanceRef.current = mapInstance; }, [mapInstance]);

  /** Remove all trace DOM markers from the map. */
  const clearTraceMarkers = useCallback(() => {
    for (const m of traceMarkersRef.current) {
      try { m.remove(); } catch { /* ignore */ }
    }
    traceMarkersRef.current = [];
  }, []);

  /** Create DOM markers (start/end/km) on the map for a given trace. */
  const updateTraceMarkers = useCallback(async (map: any, coords: number[][]) => {
    clearTraceMarkers();
    const positions = computeTraceMarkerPositions(coords);
    if (positions.length === 0) return;

    const maplibregl = await loadMaplibre();

    for (const pos of positions) {
      const el = document.createElement('div');

      if (pos.type === 'start') {
        el.style.cssText = 'width:22px;height:22px;border-radius:50%;background:#27ae60;border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:700;cursor:default;';
        el.textContent = '▶';
      } else if (pos.type === 'end') {
        el.style.cssText = 'width:22px;height:22px;border-radius:50%;background:#1a1a1a;border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;font-size:13px;cursor:default;';
        el.textContent = '🏁';
      } else {
        // km marker
        el.style.cssText = 'min-width:24px;height:24px;border-radius:12px;background:#fff;border:2px solid #555;box-shadow:0 2px 6px rgba(0,0,0,0.25);display:flex;align-items:center;justify-content:center;color:#333;font-size:11px;font-weight:700;font-family:system-ui,sans-serif;padding:0 4px;cursor:default;';
        el.textContent = pos.label;
      }

      const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([pos.lon, pos.lat])
        .addTo(map);
      traceMarkersRef.current.push(marker);
    }
  }, [clearTraceMarkers]);

  // ── Map layer initialisation ──────────────────────────────────────────────
  const initMapLayers = useCallback((map: unknown) => {
    if (layersReady.current) return;
    const m = map as any;

    // Pure layer/source setup (view-only) — extracted to lib/init-map-layers.ts
    addMapSourcesAndLayers(m);
    // Right after the source is added: its PMTiles header load is async, so
    // a host-down error is caught here instead of failing silently.
    try {
      watchHeatmapAvailability(m, setHeatmapUnavailable);
    } catch (e) {
      console.error('[map] heatmap availability watch failed:', e);
    }

    // View-only event wiring (trace popup, activity select, heatmap inspect, photos).
    // Isolated: the INTERACTIONS are a bonus, the LAYERS are the product. A throw
    // here used to skip `layersReady = true` below, which left every layer stuck
    // on its initial `visibility: none` and made the Calques checkbox + `H`
    // shortcut inert — a blank map with no clue why.
    try {
      wireMapEventHandlers(m, {
        popupHideTimerRef,
        exploreModeRef,
        activitiesRef,
        drawingRef,
      }, {
        setTracePopup,
        setSelectedActivity,
        setHeatmapPopup,
        setHeatHover,
      });
    } catch (e) {
      console.error('[map] event wiring failed — layers still active, interactions degraded:', e);
    }

    // Finalize: mark ready
    layersReady.current = true;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sport correction from the selected-activity card ─────────────────────
  // Called optimistically with the new sport, and again with the old one on a
  // failed PATCH (rollback): keep the list, the selected card and the
  // "Ma heatmap" source (hover popup reads feature.properties.sport) in sync.
  // `sportIsDefault`: false on the optimistic call (the rider has now said what
  // this ride is), the PREVIOUS value on a rollback.
  const handleActivitySportChange = useCallback((activityId: string, sport: string, sportIsDefault = false) => {
    const patch = { sport, sport_is_default: sportIsDefault };
    setActivities((prev) => prev.map((a) => (a.id === activityId ? { ...a, ...patch } : a)));
    setSelectedActivity((prev) => (prev && prev.id === activityId ? { ...prev, ...patch } : prev));
    const next = withActivitySport(userActivitiesGeojsonRef.current, activityId, sport);
    if (next !== userActivitiesGeojsonRef.current) {
      userActivitiesGeojsonRef.current = next;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (mapInstanceRef.current as any)?.getSource('user-activities')?.setData(next);
    }
  }, []);

  // Bumped when the card's PATCH settles → the default-sport notice re-reads its count.
  const [defaultSportRefresh, setDefaultSportRefresh] = useState(0);
  const handleActivitySportSaved = useCallback(() => setDefaultSportRefresh((n) => n + 1), []);

  // ── Deletion from the selected-activity card ─────────────────────────────
  // Kept for the whole visit: a list or a tile file read just before a deletion
  // still holds the trace, and must not bring it back (see loadActivities).
  const deletedIdsRef = useRef<string[]>([]);
  // While a route is drawn, "Ma heatmap" follows its sport, like the community's.
  const mySport = tracer === null ? 'all' : heatmapSport;
  const mySportRef = useRef(mySport);
  const filterMyTraces = useCallback((map: unknown) => {
    filterUserTraces(map, { deleted: deletedIdsRef.current, sport: mySportRef.current });
  }, []);
  useEffect(() => {
    mySportRef.current = mySport;
    filterMyTraces(mapInstance);
  }, [mySport, mapInstance, filterMyTraces]);
  const handleActivityDeleted = useCallback((activityId: string) => {
    deletedIdsRef.current = [...deletedIdsRef.current, activityId];
    filterMyTraces(mapInstanceRef.current);
    const gone = activitiesRef.current.find((a) => a.id === activityId);
    setActivities((prev) => prev.filter((a) => a.id !== activityId));
    // At the cap, older traces are still missing: keep « 5000 most recent shown ».
    setActivitiesReturned((n) => (n === null || n === MAP_ACTIVITIES_LIMIT ? n : Math.max(0, n - 1)));
    setSelectedActivity((prev) => (prev?.id === activityId ? null : prev));
    setTracePopup(null);
    setDefaultSportRefresh((n) => n + 1);
    setMapNote({
      id: activityId,
      testId: 'activity-deleted',
      text: t(gone?.undated ? 'map.activity.deletedPrivate' : 'map.activity.deleted', {
        name: gone?.name ?? t('map.activityDefaultName'),
      }),
    });
  }, [t]);

  // ── Bulk re-classification from the default-sport panel ──────────────────
  const handleDefaultSportChanged = useCallback((change: DefaultSportChange) => {
    setActivities((prev) => applyDefaultSportChange(prev, change));
    setSelectedActivity((prev) => (prev ? applyDefaultSportChange([prev], change)[0] : prev));
    let next = userActivitiesGeojsonRef.current;
    for (const id of change.updatedIds) next = withActivitySport(next, id, change.sport);
    if (next !== userActivitiesGeojsonRef.current) {
      userActivitiesGeojsonRef.current = next;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (mapInstanceRef.current as any)?.getSource('user-activities')?.setData(next);
    }
  }, []);

  // ── Selected activity from the PMTiles path: its list entry carries no
  // coordinates (the file only ships tiles) → fetch them once on selection.
  useEffect(() => {
    if (!selectedActivity || selectedActivity.coords.length > 0) return;
    const id = selectedActivity.id;
    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch(`${API_URL}/me/activities/${encodeURIComponent(id)}`, { credentials: 'include' });
        if (!resp.ok) return;
        const feature = await resp.json();
        const parts = lineParts(feature.geometry);
        if (cancelled || parts.length === 0) return;
        const coords = parts.flat();
        const patch = { coords, parts: parts.length > 1 ? parts : undefined };
        setSelectedActivity((prev) => (prev && prev.id === id ? { ...prev, ...patch } : prev));
        setActivities((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
      } catch { /* the card still shows the metadata */ }
    })();
    return () => { cancelled = true; };
  }, [selectedActivity?.id, selectedActivity?.coords.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Visited z14 cells overlay (optional). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const loadUserCells = useCallback(async (m: any) => {
    try {
      const cellResp = await fetch(`${API_URL}/me/cells`, {
        credentials: 'include',
      });
      if (cellResp.ok) {
        const cellGeojson = await cellResp.json();
        m.getSource('user-cells')?.setData(cellGeojson);
      }
    } catch { /* cell layer is optional */ }
  }, []);

  // ── Load user activities from API ─────────────────────────────────────────
  const loadActivities = useCallback(async (map: unknown) => {
    const token = getToken();
    if (!token) return;
    const m = map as any;
    setActivitiesLoading(true);
    const notDeleted = (a: ActivityItem) => !deletedIdsRef.current.includes(a.id);
    try {
      // ① Per-user private PMTiles file, when the backend has a FRESH one
      //    (docs/ma-heatmap-fichier-prive.md): only the visible tiles are
      //    fetched, every activity is included (no 5000 cap). Anything else
      //    (flag off, missing/stale file, error) → ② the legacy JSON below.
      const manifest = await fetchMyHeatmapManifest(API_URL);
      const file = manifest ? await loadMyHeatmapFile(API_URL, manifest) : null;
      if (file) {
        setActivitiesError(false);
        setActivitiesFromFile(true);
        setActivitiesReturned(file.summary.total);
        const items = summaryToActivityItems(file.summary, t('map.activityDefaultName')).filter(notDeleted);
        userActivitiesGeojsonRef.current = null;
        setUserActivitiesSource(m, getHeatmapAppearance().myColor, file.tilesSourceUrl);
        setActivities(items);
        filterMyTraces(m);
        const actParam = new URLSearchParams(window.location.search).get('activity');
        if (actParam) {
          const target = items.find((a) => a.id === actParam);
          if (target) {
            setSelectedActivity(target);
            const [minLon, minLat, maxLon, maxLat] = target.bbox;
            m.fitBounds([[minLon, minLat], [maxLon, maxLat]], { padding: 60, maxZoom: 15 });
          }
        }
        const hasPositionParam = viewTakenRef.current || opensOnAPlace(window.location.search);
        // Open on the rider's home area (where most rides start), not on
        // the latest ride — see lib/home-view.ts.
        const home = homeViewCenter(file.summary.activities.map((a) => a.start));
        if (!actParam && !hasPositionParam && home) {
          m.jumpTo({ center: home, zoom: HOME_VIEW_ZOOM });
        }
        loadUserCells(m);
        return;
      }
      setActivitiesFromFile(false);
      setUserActivitiesSource(m, getHeatmapAppearance().myColor, null);

      const resp = await fetch(`${API_URL}/me/activities?limit=${MAP_ACTIVITIES_LIMIT}`, {
        credentials: 'include',
      });
      if (!resp.ok) {
        // Surface the failure — a 500 here used to leave the sidebar silently
        // empty with no signal. Keep it non-fatal (the map itself still works).
        console.error(`[map] /me/activities failed: HTTP ${resp.status}`);
        setActivitiesError(true);
        return;
      }
      setActivitiesError(false);
      const geojson = await resp.json();
      // Raw count returned by the API: 0 → empty-state card, = limit → "N most
      // recent shown" (MapActivitiesNotice).
      setActivitiesReturned(geojson.features?.length ?? 0);

      // Populate sidebar activity list
      // Geometry is a LineString, or a MultiLineString when the API broke the
      // trace at GPS gaps — flatten the parts for bbox/center/markers/profile.
      const items: ActivityItem[] = geojson.features.filter((f: any) => lineParts(f.geometry).length > 0).map((f: any) => {
        const parts = lineParts(f.geometry);
        const coords = parts.flat() as [number, number][];
        return {
          id: f.properties.id || '',
          name: f.properties.name || t('map.activityDefaultName'),
          sport: f.properties.sport || 'road',
          distance_m: f.properties.distance_m || 0,
          elevation_gain_m: f.properties.elevation_gain_m ?? null,
          center: getTrackCenter(coords),
          bbox: getTrackBbox(coords),
          activity_date: f.properties.activity_date ?? null,
          created_at: f.properties.created_at ?? null,
          coords,
          parts: parts.length > 1 ? parts : undefined,
          provider: f.properties.provider ?? 'file',
          provider_activity_id: f.properties.provider_activity_id ?? null,
          undated: f.properties.undated === true,
          sport_is_default: f.properties.sport_is_default === true,
        };
      }).filter(notDeleted);
      setActivities(items);
      filterMyTraces(m);

      // If ?activity=<id> is in the URL, select and fly to that activity
      const actParam = new URLSearchParams(window.location.search).get('activity');
      if (actParam) {
        const target = items.find((a) => a.id === actParam);
        if (target) {
          setSelectedActivity(target);
          const m2 = map as any;
          const [minLon, minLat, maxLon, maxLat] = target.bbox;
          m2.fitBounds([[minLon, minLat], [maxLon, maxLat]], { padding: 60, maxZoom: 15 });
        }
      }

      // No per-feature colour: "Ma heatmap" is painted in ONE cyan
      // (MY_TRACES_COLOR, set on the layer in init-map-layers) so it contrasts
      // with the community ramp instead of mimicking it with sport colours.
      userActivitiesGeojsonRef.current = geojson;
      m.getSource('user-activities')?.setData(geojson);

      loadUserCells(m);

      // Open on the rider's home area (only if no specific activity/position
      // requested) — see lib/home-view.ts.
      const hasPositionParam = viewTakenRef.current || opensOnAPlace(window.location.search);
      if (!actParam && !hasPositionParam) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const home = homeViewCenter(geojson.features.map((f: any) =>
          lineParts(f?.geometry)[0]?.[0] as [number, number] | undefined));
        if (home) m.jumpTo({ center: home, zoom: HOME_VIEW_ZOOM });
      }
    } catch (e) {
      // Non-fatal — the map still works — but no longer silent: surface it so a
      // real failure (network / 500) is visible rather than an empty sidebar.
      console.error('[map] /me/activities load error:', e);
      setActivitiesError(true);
    } finally {
      setActivitiesLoading(false);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Called once the MapLibre instance is ready ───────────────────────────
  const handleMapReady = useCallback(
    (map: unknown) => {
      perfTrace('init', 'map-ready');
      layersReady.current = false; // reset so initMapLayers re-runs on new map instance
      setMapInstance(map);
      // Expose map instance for E2E tests
      (window as any).__mapInstance = map;
      initMapLayers(map);
      perfTrace('init', 'init-map-layers done');
      // Apply ?lat=&lon=&zoom= URL params (shared map links)
      const params = new URLSearchParams(window.location.search);
      const lat = parseFloat(params.get('lat') || '');
      const lon = parseFloat(params.get('lon') || '');
      const z = parseFloat(params.get('zoom') || '');
      if (!isNaN(lat) && !isNaN(lon)) {
        (map as any).jumpTo({ center: [lon, lat], zoom: isNaN(z) ? 13 : z });
      }
      loadActivities(map);
    },
    [initMapLayers, loadActivities],
  );

  // ── Update URL with map position on move (shareable links) ────────────────
  useEffect(() => {
    if (!mapInstance) return;
    const m = mapInstance as any;
    let timeout: ReturnType<typeof setTimeout>;
    const onMoveEnd = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        const center = m.getCenter();
        const zoom = m.getZoom();
        const params = new URLSearchParams(window.location.search);
        params.set('lat', center.lat.toFixed(5));
        params.set('lon', center.lng.toFixed(5));
        params.set('zoom', zoom.toFixed(1));
        const url = `${window.location.pathname}?${params.toString()}`;
        window.history.replaceState(null, '', url);
      }, 500);
    };
    m.on('moveend', onMoveEnd);
    return () => { m.off('moveend', onMoveEnd); clearTimeout(timeout); };
  }, [mapInstance]);

  // ── Layer toggle/sync effects (extracted to useMapLayerSync hook) ──
  useMapLayerSync({
    mapInstance, layersReady, layers, setLayers, waymarked, setWaymarked,
    highContrast, rv, heatmapSport, heatmapDays,
    loadCommunityHeatmap, loadDfciTrails,
    selectedActivity, viewedRoute, editParentRoute: null,
    routeVariants: EMPTY_VARIANTS, visibleVariantIds: EMPTY_VARIANT_IDS,
    layersBeforeActivityRef, layersBeforeRouteRef, waymarkedBeforeRouteRef,
    updateTraceMarkers, clearTraceMarkers,
    viewedSurface: null, viewedRouteProfileDataRef, routeTooltipRef,
  });

  return (
    <div className="map-page" style={{ display: 'flex', flexDirection: 'column' }}>
      {/* CSS keyframes */}
      <style>{`@keyframes profHoverPulse{0%,100%{transform:scale(1);opacity:.4}50%{transform:scale(1.6);opacity:.1}}@keyframes pulse{0%,100%{opacity:1}50%{opacity:.6}}@keyframes shimmer{0%{background-position:-200px 0}100%{background-position:200px 0}}@keyframes spin{to{transform:rotate(360deg)}}`}</style>

      {/* Backend loading pill — non-blocking floating indicator */}
      {!backendReady && (
        <div style={{
          position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(45,106,79,0.9)', color: '#fff',
          padding: '6px 16px', borderRadius: 20,
          fontSize: 12, fontWeight: 600,
          display: 'flex', alignItems: 'center', gap: 8,
          zIndex: 1000, backdropFilter: 'blur(4px)',
          boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
          pointerEvents: 'none',
        }}>
          <span style={{
            width: 14, height: 14, border: '2px solid rgba(255,255,255,0.3)',
            borderTopColor: '#fff', borderRadius: '50%',
            animation: 'spin 0.8s linear infinite', flexShrink: 0,
          }} />
          {t('map.loadingCommunityTraces')}{backendEdges > 0 ? t('map.edgesSuffix', { count: backendEdges.toLocaleString(dateLocale) }) : ' ...'}
        </div>
      )}

      {/* Beta banner — dismissible, persisted in localStorage */}
      {!betaDismissed && tracer === null && (
        <div style={{
          background: 'linear-gradient(90deg, #1a4731, #2d6a4f)',
          color: '#fff',
          padding: '8px 20px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          fontSize: 13,
          zIndex: 999,
        }}>
          <span>
            {t('map.betaBanner')}
            <a href="/strava" style={{ color: '#90edb5', marginLeft: 6, fontWeight: 700, textDecoration: 'underline' }}>
              {t('map.betaImportLink')}
            </a>
          </span>
          <button
            onClick={() => { setBetaDismissed(true); localStorage.setItem('cc_beta_dismissed', '1'); }}
            style={{
              background: 'none', border: 'none', color: 'rgba(255,255,255,0.5)',
              fontSize: 16, cursor: 'pointer', padding: '0 4px', flexShrink: 0,
            }}
            aria-label={t('common.close')}
          >
            ✕
          </button>
        </div>
      )}

      {/* Personal-routes load failure — non-blocking, dismissible notice.
          Replaces the old silent `return` so a 500 is visible, not invisible. */}
      {activitiesError && (
        <div
          role="alert"
          style={{
            background: '#7a1f1f',
            color: '#fff',
            padding: '8px 20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            fontSize: 13,
            zIndex: 999,
          }}
        >
          <span style={{ fontSize: 15 }}>⚠️</span>
          <span>{t('map.activitiesLoadError')}</span>
          <button
            onClick={() => setActivitiesError(false)}
            style={{
              background: 'none', border: 'none', color: 'rgba(255,255,255,0.6)',
              fontSize: 16, cursor: 'pointer', padding: '0 4px', flexShrink: 0,
            }}
            aria-label={t('common.close')}
          >
            ✕
          </button>
        </div>
      )}

      {/* Heatmap loading pill */}
      {heatmapLoading && (
        <div style={{
          position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(45,106,79,0.9)', color: '#fff',
          padding: '6px 16px', borderRadius: 20,
          fontSize: 12, fontWeight: 600,
          display: 'flex', alignItems: 'center', gap: 8,
          zIndex: 50, backdropFilter: 'blur(4px)',
          boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
        }}>
          <span style={{
            width: 14, height: 14, border: '2px solid rgba(255,255,255,0.3)',
            borderTopColor: '#fff', borderRadius: '50%',
            animation: 'spin 0.8s linear infinite', flexShrink: 0,
          }} />
          {t('map.loadingHeatmap')}
        </div>
      )}

      {/* ── Toolbar (extracted to MapToolbar component) ── */}
      <MapToolbar
        layers={layers} setLayers={setLayers}
        waymarked={waymarked} setWaymarked={setWaymarked}
        highContrast={highContrast} setHighContrast={setHighContrast}
        showLayersMenu={showLayersMenu} setShowLayersMenu={setShowLayersMenu}
        showMoreLayers={showMoreLayers} setShowMoreLayers={setShowMoreLayers}
        showBasemapMenu={showBasemapMenu} setShowBasemapMenu={setShowBasemapMenu}
        basemapKey={basemapKey} setBasemapKey={setBasemapKey}
        layersMenuRef={layersMenuRef} basemapMenuRef={basemapMenuRef}
        heatmapSport={heatmapSport} setHeatmapSport={setHeatmapSport}
        heatmapDays={heatmapDays} setHeatmapDays={setHeatmapDays}
        dfciCount={dfciCount}
        exploreMode={exploreMode} setExploreMode={setExploreMode}
        drawing={tracer !== null}
        onDraw={() => {
          if (tracer !== null) { stopDrawing(); return; }
          startDrawing('1');
          setTracerAddress('1');
        }}
        showUserMenu={showUserMenu} setShowUserMenu={setShowUserMenu}
        userEmail={userEmail}
        handleLogout={handleLogout}
        setShowImportModal={setShowImportModal}
        setShowExportModal={setShowExportModal}
        activitiesCount={activities.length}
        activitiesLoading={activitiesLoading}
        isAdmin={isAdmin}
        mapInstance={mapInstance}
        dateLocale={dateLocale}
      />

      {/* ── Map + overlays ── */}
      <div
        data-testid="map-drop-zone"
        style={{ flex: 1, position: 'relative' }}
        onDragOver={(e) => {
          // Only react to OS file drags. Internal drags would otherwise paint
          // the overlay over the map and block panning. The "Files" type is
          // present on OS-originated file drops; absent for everything else.
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault(); e.stopPropagation();
          setGpxDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault(); e.stopPropagation();
          setGpxDragOver(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault(); e.stopPropagation(); setGpxDragOver(false);
          const dropped = Array.from(e.dataTransfer.files);
          const file = dropped.find((f) => f.name.toLowerCase().endsWith('.gpx'));
          const ignoredCount = dropped.length - (file ? 1 : 0);
          // The drop previews ONE .gpx: say so instead of silently dropping the
          // rest / a non-.gpx file.
          setMapNote(ignoredCount > 0
            ? { testId: 'gpx-drop-ignored', text: t('map.dropIgnored', { count: ignoredCount }) } : null);
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            const data = parseGpxFile(reader.result as string);
            if (!data) return;
            setGpxSport(null);
            setGpxImport('idle');
            gpxFileRef.current = file;
            setGpxPreview({ ...data, file });
            // Fit map to GPX bounds
            const m = mapInstance as any;
            if (m?.fitBounds) {
              m.fitBounds(
                [[data.bbox[0], data.bbox[1]], [data.bbox[2], data.bbox[3]]],
                { padding: 60, maxZoom: 15 },
              );
            }
          };
          reader.readAsText(file);
        }}
      >

        {/* GPX drag overlay */}
        {gpxDragOver && (
          <div data-testid="gpx-drop-overlay" style={{
            position: 'absolute', inset: 0, zIndex: 200,
            background: 'rgba(147, 51, 234, 0.12)', border: '3px dashed #9333ea',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            pointerEvents: 'none', borderRadius: 0,
          }}>
            <div style={{
              background: '#fff', borderRadius: 12, padding: '18px 28px',
              boxShadow: '0 4px 16px rgba(0,0,0,0.15)', fontSize: 15, fontWeight: 600, color: '#7c3aed',
            }}>
              {t('map.gpxDropHint')}
            </div>
          </div>
        )}

        <Map
          key={IS_OFFLINE ? 'offline' : basemapKey}
          offlineMode={IS_OFFLINE}
          styleUrl={IS_OFFLINE ? undefined : (process.env.NEXT_PUBLIC_MAP_STYLE_URL || BASEMAPS.find(b => b.key === basemapKey)?.style)}
          style={{ width: '100%', height: '100%' }}
          onMapReady={handleMapReady}
          data-testid="map"
        />

        {tracer !== null && (
          <RoutePlanner
            map={mapInstance}
            routeId={tracer === '1' ? null : tracer}
            onClose={stopDrawing}
            onViewTaken={takeView}
            onAddress={setTracerAddress}
            onSport={setHeatmapSport}
          />
        )}

        {/* The map belongs to the drawing while there is one. */}
        {tracer === null && (
          <>
            {/* Public routes panel — shows routes in current viewport */}
            <PublicRoutesPanel
              mapInstance={mapInstance}
              routeMode={false}
              viewedRouteId={viewedRoute?.id ?? null}
              onOpenRoute={openRoute}
            />

            {/* Map legend — contextual, shows only active layers */}
            <MapLegend layers={layers} waymarked={waymarked} />

            {/* Signed-in rider with 0 activities → import CTA; 5000 → cap note */}
            <MapActivitiesNotice
              count={activitiesReturned}
              uncapped={activitiesFromFile}
              note={lastTraceDeleted ? mapNote?.text : undefined}
              onNoteClose={() => setMapNote(null)}
            />

            {/* Bike rides left on "Route" by default at import → re-classify in bulk */}
            <DefaultSportNotice
              dateLocale={dateLocale}
              refreshKey={defaultSportRefresh}
              onChanged={handleDefaultSportChanged}
            />
          </>
        )}

        {/* Tiles host down → say so instead of a silent bare basemap */}
        <HeatmapUnavailableNotice unavailable={heatmapUnavailable} />

        {/* ── GPX Preview panel (dropped-file preview + contribute) ── */}
        {gpxPreview && (
          <div style={{
            position: 'absolute', bottom: 'calc(var(--beta-banner-h, 0px) + 16px)', left: '50%', transform: 'translateX(-50%)',
            zIndex: 50, background: '#fff', borderRadius: 12,
            boxShadow: '0 4px 20px rgba(0,0,0,0.15)', border: '1px solid #e5e7eb',
            padding: '14px 18px', maxWidth: 380, width: '90%',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 14, color: '#1f2937' }}>{gpxPreview.name}</div>
                <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>
                  {gpxPreview.distanceKm.toFixed(1)} km
                  {gpxPreview.elevGain > 0 && <> &middot; D+ {Math.round(gpxPreview.elevGain)} m</>}
                  {gpxPreview.elevLoss > 0 && <> &middot; D- {Math.round(gpxPreview.elevLoss)} m</>}
                </div>
              </div>
              <button
                onClick={() => setGpxPreview(null)}
                style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  fontSize: 18, color: '#9ca3af', padding: '0 4px', lineHeight: 1,
                }}
                title={t('map.closePreview')}
              >&times;</button>
            </div>
            <ElevationProfile coords={gpxPreview.coords as number[][]} width={340} height={64} />
            {gpxImport === 'undated' || gpxImport === 'duplicate' ? (
              // Nothing left to send. Stays up until closed: not a new trace on the common map.
              <p data-testid={`gpx-drop-${gpxImport}`} role="status" style={{ color: '#92400e', fontSize: 12, margin: '10px 0 0' }}>
                {t(gpxImport === 'undated' ? 'map.importedUndated' : 'map.importDuplicate')}
              </p>
            ) : (<>
              <div data-testid="gpx-drop-sport" style={{ marginTop: 10 }}>
                <div style={{ fontSize: 11.5, color: '#4b5563', fontWeight: 600, marginBottom: 5 }}>
                  {t('map.dropSportLabel')}
                </div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {(['road', 'gravel', 'mtb', 'offroad', 'running'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      data-testid={`gpx-drop-sport-${s}`}
                      aria-pressed={gpxSport === s}
                      onClick={() => setGpxSport(s)}
                      style={{
                        padding: '3px 10px', borderRadius: 14, fontSize: 11.5, cursor: 'pointer',
                        border: gpxSport === s ? '1px solid #7c3aed' : '1px solid #e5e7eb',
                        background: gpxSport === s ? '#7c3aed' : '#f9fafb',
                        color: gpxSport === s ? '#fff' : '#4b5563',
                        fontWeight: gpxSport === s ? 700 : 500,
                      }}
                    >
                      {t(`sport.${s}`)}
                    </button>
                  ))}
                </div>
              </div>
              {/* What importing agrees to — same text as the dropzone of /strava. */}
              <p data-testid="gpx-drop-consent" style={{ color: '#6b7280', fontSize: 11, lineHeight: 1.45, margin: '10px 0 0' }}>
                {dropConsentText}
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button
                  data-testid="gpx-drop-import"
                  disabled={gpxImport === 'importing' || gpxSport === null}
                  title={gpxSport === null ? t('map.dropSportRequired') : undefined}
                  onClick={async () => {
                    if (!gpxSport) return;
                    const tok = getToken();
                    if (!tok) {
                      router.push('/?redirect=/map');
                      return;
                    }
                    setGpxImport('importing');
                    const { file } = gpxPreview;
                    const show = (outcome: GpxImport) => {
                      if (gpxFileRef.current === file) setGpxImport(outcome);
                    };
                    const form = new FormData();
                    form.append('file', file);
                    form.append('sport', gpxSport);
                    form.append('contribute_heatmap', 'true');
                    // ODbL consent: importing IS the consent act. The backend records
                    // the wording shown above the button (no consent ⇒ ingested
                    // personal-only): send that one, never another.
                    const consentFields = buildFilesConsentFields(dropConsentText, locale, null);
                    for (const [k, v] of Object.entries(consentFields)) form.append(k, v);
                    try {
                      const res = await fetch(`${API_URL}/gpx/upload`, {
                        method: 'POST', credentials: 'include', body: form,
                      });
                      const answer = await res.json().catch(() => null);
                      if (res.ok && answer?.status === 'already_exists') {
                        // First: `undated` is about this file, not the stored row.
                        show('duplicate');
                      } else if (res.ok && answer?.undated === true) {
                        show('undated');
                      } else if (res.ok) {
                        // Show a brief "imported ✓" before closing so the import
                        // isn't a silent no-op (the panel used to just vanish).
                        show('done');
                        setTimeout(() => {
                          if (gpxFileRef.current === file) { setGpxPreview(null); setGpxImport('idle'); }
                        }, 1800);
                      } else if (answer?.detail?.code === 'GPX_TYPE_OUT_OF_SCOPE') {
                        show('out_of_scope');
                      } else if (res.status === 422) {
                        show('unreadable'); // the only other 422 this form can get
                      } else {
                        show(res.status === 413 ? 'too_dense' : 'error');
                      }
                    } catch { show('error'); }
                  }}
                  style={{
                    flex: 1, padding: '7px 0', borderRadius: 8, border: 'none',
                    background: gpxImport === 'done' ? '#16a34a' : gpxImport === 'error' || gpxRefused ? '#dc2626' : '#7c3aed',
                    color: '#fff', fontWeight: 600, fontSize: 12,
                    cursor: gpxImport === 'importing' ? 'wait' : gpxSport === null ? 'not-allowed' : 'pointer',
                    opacity: gpxImport === 'importing' ? 0.7 : gpxSport === null ? 0.45 : 1,
                  }}
                >
                  {gpxImport === 'importing' ? t('map.importing')
                    : gpxImport === 'done' ? `✓ ${t('map.imported')}`
                    : t('map.import')}
                </button>
              </div>
              {gpxSport === null && (
                <p data-testid="gpx-drop-sport-hint" style={{ color: '#b45309', fontSize: 11.5, margin: '6px 0 0', textAlign: 'center' }}>
                  {t('map.dropSportRequired')}
                </p>
              )}
              {(gpxImport === 'error' || gpxRefused) && (
                <p data-testid="gpx-drop-error" style={{ color: '#dc2626', fontSize: 11.5, margin: '8px 0 0', textAlign: 'center' }}>
                  {gpxRefused
                    ? t('map.importRefused', { reason: t(`strava.reason.${gpxImport}`) })
                    : t('map.importError')}
                </p>
              )}
            </>)}
          </div>
        )}

        {mapNote && !lastTraceDeleted && (
          <MapNote
            key={mapNote.id}
            testId={mapNote.testId}
            text={mapNote.text}
            // A deletion closes the card that had the focus: take it here.
            takeFocus={mapNote.id !== undefined}
            onClose={() => setMapNote(null)}
          />
        )}

        {/* Trace hover popup — cliquable, reste visible quand la souris s'y déplace */}
        {tracePopup && (
          <div
            onMouseEnter={() => {
              if (popupHideTimerRef.current) {
                clearTimeout(popupHideTimerRef.current);
                popupHideTimerRef.current = null;
              }
            }}
            onMouseLeave={() => {
              popupHideTimerRef.current = setTimeout(() => setTracePopup(null), 300);
            }}
            onClick={() => {
              // Select activity on map (show detail card) instead of navigating away
              const act = activities.find((a) => a.id === tracePopup.actId);
              if (act) setSelectedActivity(act);
              setTracePopup(null);
            }}
            style={{
              position: 'absolute',
              left: Math.min(tracePopup.x + 12, typeof window !== 'undefined' ? window.innerWidth - 240 : 500),
              top: tracePopup.y - 10,
              background: '#fff',
              borderRadius: 10,
              padding: '10px 14px',
              boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
              fontSize: 13,
              cursor: 'pointer',
              zIndex: 30,
              maxWidth: 220,
              lineHeight: 1.4,
            }}
          >
            <div style={{ fontWeight: 700, marginBottom: 3, fontSize: 14 }}>{tracePopup.name}</div>
            <div style={{ display: 'flex', gap: 8, color: '#555', fontSize: 12, marginBottom: 2 }}>
              {tracePopup.sport && (
                <span style={{ color: '#888', textTransform: 'uppercase', fontSize: 10, fontWeight: 600 }}>
                  {tracePopup.sport}
                </span>
              )}
              {tracePopup.activity_date && (
                <span style={{ color: '#999', fontSize: 11 }}>
                  {new Date(tracePopup.activity_date).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 10, color: '#333', fontSize: 12, fontWeight: 500 }}>
              {tracePopup.distance_m > 0 && (
                <span>{(tracePopup.distance_m / 1000).toFixed(1)} km</span>
              )}
              {tracePopup.elevation_gain_m > 0 && (
                <span>{Math.round(tracePopup.elevation_gain_m)} m D+</span>
              )}
            </div>
          </div>
        )}

        {/* ── Heatmap explore popup ── */}
        {heatmapPopup && (
          <div
            style={{
              position: 'absolute',
              left: Math.min(heatmapPopup.x + 14, (typeof window !== 'undefined' ? window.innerWidth - 260 : 500)),
              top: heatmapPopup.y - 10,
              background: '#fff',
              borderRadius: 12,
              padding: '14px 16px',
              boxShadow: '0 4px 20px rgba(0,0,0,0.22)',
              fontSize: 13,
              zIndex: 40,
              width: 240,
              lineHeight: 1.5,
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6, color: '#1a4731' }}>
              {t('map.segmentHeatmap')}
            </div>
            <div style={{ color: '#555', marginBottom: 4 }}>
              {t('map.contributors', { count: heatmapPopup.userCount, s: heatmapPopup.userCount > 1 ? 's' : '' })}
              {' '}&middot;{' '}
              {t('map.passes', { count: heatmapPopup.passCount, s: heatmapPopup.passCount > 1 ? 's' : '', es: heatmapPopup.passCount > 1 ? 'es' : '' })}
            </div>
            {heatmapPopup.sport && (
              <div style={{ fontSize: 11, color: '#888', textTransform: 'uppercase', marginBottom: 8 }}>
                {sportLabel(heatmapPopup.sport, t)}
              </div>
            )}
            {/* Direction display — gravel/mtb/offroad only, arrows oriented along path.
                Only shown when real per-direction counts exist (raw build fills
                forward_count/backward_count for mtb/gravel); never a fake 50/50. */}
            {['gravel', 'mtb', 'offroad'].includes(heatmapPopup.sport)
              && (heatmapPopup.forwardCount + heatmapPopup.backwardCount) > 0 && (() => {
              const total = heatmapPopup.forwardCount + heatmapPopup.backwardCount;
              const fwdPct = Math.round((heatmapPopup.forwardCount / total) * 100);
              const bwdPct = 100 - fwdPct;
              // Compute local bearing at the segment closest to the click point
              const ec = heatmapPopup.edgeCoords;
              let bearingDeg = 90; // default: east
              if (ec.length >= 2) {
                const [cLon, cLat] = heatmapPopup.lngLat;
                const cosLat = Math.cos(cLat * Math.PI / 180);
                // Find the nearest segment to the click
                let bestIdx = 0;
                let bestDist = Infinity;
                for (let i = 0; i < ec.length - 1; i++) {
                  // Project click onto segment [ec[i], ec[i+1]], measure squared distance
                  const ax = (ec[i][0] - cLon) * cosLat, ay = ec[i][1] - cLat;
                  const bx = (ec[i + 1][0] - cLon) * cosLat, by = ec[i + 1][1] - cLat;
                  const dx = bx - ax, dy = by - ay;
                  const t = Math.max(0, Math.min(1, ((-ax) * dx + (-ay) * dy) / (dx * dx + dy * dy || 1)));
                  const px = ax + t * dx, py = ay + t * dy;
                  const d2 = px * px + py * py;
                  if (d2 < bestDist) { bestDist = d2; bestIdx = i; }
                }
                // Bearing of that segment
                const [lon1, lat1] = ec[bestIdx];
                const [lon2, lat2] = ec[bestIdx + 1];
                const toRad = Math.PI / 180;
                const dLon = (lon2 - lon1) * toRad;
                const y = Math.sin(dLon) * Math.cos(lat2 * toRad);
                const x = Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) - Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos(dLon);
                bearingDeg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
              }
              // SVG arrow points right (90°), so rotate by bearing - 90
              const fwdRot = bearingDeg - 90;
              const bwdRot = fwdRot + 180;
              return (
                <div style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: '#555', marginBottom: 4 }}>
                    {t('map.directionOfTravel')}
                  </div>
                  {/* Forward bar */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                    <svg width="14" height="14" viewBox="0 0 14 14" style={{ flexShrink: 0, transform: `rotate(${fwdRot}deg)` }}>
                      <path d="M2 7 L10 7 M10 7 L7 4 M10 7 L7 10" stroke="#3b82f6" strokeWidth="1.8" strokeLinecap="round" fill="none" />
                    </svg>
                    <div style={{ flex: 1, height: 6, background: '#e5e7eb', borderRadius: 3, overflow: 'hidden' }}>
                      <div style={{ width: `${fwdPct}%`, height: '100%', background: '#3b82f6', borderRadius: 3 }} />
                    </div>
                    <span style={{ fontSize: 11, fontWeight: 600, color: '#3b82f6', minWidth: 56, textAlign: 'right' }}>{heatmapPopup.forwardCount} · {fwdPct}%</span>
                  </div>
                  {/* Backward bar */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <svg width="14" height="14" viewBox="0 0 14 14" style={{ flexShrink: 0, transform: `rotate(${bwdRot}deg)` }}>
                      <path d="M2 7 L10 7 M10 7 L7 4 M10 7 L7 10" stroke="#9ca3af" strokeWidth="1.8" strokeLinecap="round" fill="none" />
                    </svg>
                    <div style={{ flex: 1, height: 6, background: '#e5e7eb', borderRadius: 3, overflow: 'hidden' }}>
                      <div style={{ width: `${bwdPct}%`, height: '100%', background: '#9ca3af', borderRadius: 3 }} />
                    </div>
                    <span style={{ fontSize: 11, fontWeight: 600, color: '#9ca3af', minWidth: 56, textAlign: 'right' }}>{heatmapPopup.backwardCount} · {bwdPct}%</span>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* Heatmap hover tooltip (non-explore mode) */}
        {heatHover && !exploreMode && !heatmapPopup && (
          <div
            style={{
              position: 'absolute',
              left: heatHover.x + 12,
              top: heatHover.y - 36,
              background: 'rgba(255,255,255,0.95)',
              borderRadius: 8,
              padding: '5px 10px',
              boxShadow: '0 2px 8px rgba(0,0,0,0.18)',
              fontSize: 11,
              zIndex: 40,
              pointerEvents: 'none',
              whiteSpace: 'nowrap',
              backdropFilter: 'blur(4px)',
            }}
          >
            <span style={{ fontWeight: 600 }}>{t('map.contributors', { count: heatHover.totalUsers, s: heatHover.totalUsers > 1 ? 's' : '' })}</span>
            {heatHover.sports.length > 0 && (
              <div style={{ marginTop: 2, color: '#666', fontSize: 10 }}>
                {heatHover.sports.map((s, i) => (
                  <span key={s.sport}>
                    {i > 0 && ' · '}
                    {t('map.passes', { count: s.passCount, s: s.passCount > 1 ? 's' : '', es: s.passCount > 1 ? 'es' : '' })}{' '}
                    <span style={{ textTransform: 'uppercase' }}>{sportLabel(s.sport, t)}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── Explore mode floating sport filter ── */}
        {exploreMode && (
          <div
            data-testid="explore-sport-filter"
            style={{
              position: 'absolute',
              top: 52,
              left: '50%',
              transform: 'translateX(-50%)',
              display: 'flex',
              gap: 4,
              background: 'rgba(255,255,255,0.95)',
              backdropFilter: 'blur(8px)',
              borderRadius: 20,
              padding: '4px 8px',
              boxShadow: '0 2px 12px rgba(0,0,0,0.12)',
              zIndex: 30,
            }}
          >
            {([
              { value: 'all', label: t('map.sportFilter.all') },
              { value: 'road', label: t('sport.road') },
              { value: 'gravel', label: t('sport.gravel') },
              { value: 'mtb', label: t('sport.mtb') },
              { value: 'offroad', label: t('sport.offroad') },
              { value: 'running', label: t('map.sportFilter.running') },
            ] as { value: string; label: string }[]).map(({ value, label }) => (
              <button
                key={value}
                onClick={() => {
                  setExploreSport(value);
                  setHeatmapSport(value);
                }}
                style={{
                  padding: '3px 10px', borderRadius: 14, border: 'none',
                  background: exploreSport === value ? '#3b82f6' : 'transparent',
                  color: exploreSport === value ? '#fff' : '#555',
                  cursor: 'pointer', fontSize: 12, fontWeight: exploreSport === value ? 700 : 400,
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {/* Route opened from a shared link — GPX, gpx.studio, copy the link */}
        <SharedRouteCard status={routeStatus} route={viewedRoute} onClose={closeRoute} onRetry={retryRoute} />

        {/* Selected activity — floating detail card */}
        {selectedActivity && (
          <SelectedActivityCard
            activity={selectedActivity}
            dateLocale={dateLocale}
            onClose={() => setSelectedActivity(null)}
            onSportChange={handleActivitySportChange}
            onSportSaved={handleActivitySportSaved}
            // Drawing a route: a click on the map belongs to the drawing.
            onDeleted={tracer === null ? handleActivityDeleted : undefined}
          />
        )}
      </div>

      {/* ── Import modal (thin signpost → /strava) ── */}
      {showImportModal && (
        <ImportModal onClose={() => setShowImportModal(false)} />
      )}

      {/* ── Export heatmap modal (PRD #391, Phase 1 + Phase 2) ── */}
      {showExportModal && (
        <ExportHeatmapModal
          onClose={() => setShowExportModal(false)}
          returnFocusTo={() => document.querySelector<HTMLElement>('[data-testid="map-layers-btn"]')}
          initialBbox={(() => {
            // Seed the bbox-editor from the current viewport so the
            // MBTiles + GeoJSON formats default to "the area I'm looking at".
            const m = mapInstanceRef.current as { getBounds?: () => unknown } | null;
            if (!m?.getBounds) return null;
            const b = m.getBounds() as {
              getWest: () => number; getSouth: () => number;
              getEast: () => number; getNorth: () => number;
            } | null;
            if (!b) return null;
            return {
              minLon: b.getWest(),
              minLat: b.getSouth(),
              maxLon: b.getEast(),
              maxLat: b.getNorth(),
            };
          })()}
        />
      )}

    </div>
  );
}
