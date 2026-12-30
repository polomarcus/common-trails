# Heatmap Creation Pipeline

## Overview

**Raw-trace display** is the only mode in the code
(`backend/app/services/raw_trace_display.py`). The heatmap is drawn from the
precise GPS traces of consented `manual_upload` activities, read straight from
`activities`:

```
activities (manual_upload, consented) → build_pmtiles (raw export: endpoint masking,
glitch guards, HEATMAP_MIN_USERS per-cell floor) → tippecanoe (`trails` + `heat_points`)
→ heatmap-display-<version>.pmtiles + trace-network-<version>.bin
  + pointer heatmap-display.json (GCS, relayé sur chemins-communs.fr/tiles)
→ MapLibre (/ and /map)
```

The former matched pipeline (map-matching to OSM → `heat_edges` → by-way
aggregation) and its live MVT endpoint are gone from the code and the database
(migration `0072`). The on-demand exports have no endpoint any more; their table
(`export_requests`) and some dead code remain. Their design is in
[`archive/ingestion-pipeline-explained.md`](archive/ingestion-pipeline-explained.md),
[`archive/heatmap-map-matching-plan.md`](archive/heatmap-map-matching-plan.md) and
[`archive/heatmap-export-prd.md`](archive/heatmap-export-prd.md). Overall architecture:
[`architecture.md`](architecture.md); manual rebuild:
[`runbooks/heatmap-rebuild.md`](runbooks/heatmap-rebuild.md).

## Current: raw pipeline

- **Build entry point:** `backend/app/jobs/build_pmtiles.py` → `main()`; it
  calls `_run_raw_export()` (a spawned child process, except under
  pytest or with `HEATMAP_EXPORT_ISOLATED=false`) which streams activities through
  `backend/app/services/raw_trace_display.py`.
- **Privacy:** extrémités masquées (`TRACE_MASK_METERS`, 200 m —
  `backend/app/services/trace_privacy.py`) + distinct-user floor
  `HEATMAP_MIN_USERS` (`raw_trace_display.min_users()`, 1 in prod). Provenance:
  only `source = 'manual_upload'` (`backend/app/services/provenance.py`). The
  `--min-uc` CLI flag no longer filters anything (stamped into `stats.json`).
- **Region clip:** `HEATMAP_RAW_BBOX` drops the points outside the region
  (corrupt traces).
- **Output layers** (z6–15, `--min-zoom` / `--max-zoom`): `trails` (one LineString
  per masked piece of a ride, with `sport`, `user_count`, `pass_count`,
  `heat_score`, direction fields) and `heat_points` (weighted points, built for a
  density heatmap the frontend no longer draws — see below).
- **Trace network** (`HEATMAP_TRACE_NETWORK`, on by default): a second child process
  (`backend/app/jobs/build_trace_network.py`, at most 4 GiB and 8 min) turns the
  same masked runs into the graph of ridden paths used to draw itineraries. It never
  blocks the heatmap: on failure the pointer has no `network_url`.
- **Secondary files:** GeoJSONL gzipped (all sports + one per sport), raster XYZ
  pyramids of the calques (`HEATMAP_RASTER_PYRAMID=true` in prod), `stats.json`
  (home banner).
- **Publication:** see [PMTiles versioning convention](#pmtiles-versioning-convention-phase-3)
  below (immutable snapshot → pointer compare-and-set → mutable copy → prune).
- **Frontend layers** (`frontend/lib/community-heatmap-layers.ts`): source
  `community-trails` (vector, z6–14, overzoomed beyond) → `community-trails-line`
  (thin lines over `trails`, single-hue ramp light = rare → dark = frequent),
  `community-trails-arrows` (one-way direction symbols, z13+, mtb and gravel) and
  `community-trails-hit` (invisible, z11+: tooltip and click). No layer reads
  `heat_points`: its halos merged into a solid mat up to z13. The build still
  emits it — dropping it is a separate decision. The PMTiles URL is
  resolved through the pointer by `frontend/lib/cdn-cache.ts`.
- **Triggers:** event-driven, every one ending in a `jobs:run` on the
  `common-trails-build-pmtiles-prod` Cloud Run Job (`run_jobs.trigger_build_pmtiles_job`):
  - `/gpx/upload` → Cloud Task `artefact-rebuild-{window}` (one name per
    5-min window, scheduled when it closes, so a burst collapses onto one
    task) → worker `POST /internal/artefacts/rebuild`,
    which only fires the job (503 → Cloud Tasks retries);
  - `/imports/files` batch end and sport changes → the job directly, debounced
    per instance by `BUILD_PMTILES_DEBOUNCE_S`;
  - archive drain, deletions, account merges → the job directly.

  Weekly backstop: Cloud Scheduler `common-trails-rebuild-pmtiles-daily-prod`
  (historical name) runs the job every Saturday at 11:00 Europe/Paris
  (`0 11 * * 6`, asserted by `scripts/deploy-prod.sh` §4). The build never
  runs inside the web or worker services. See [`architecture.md`](architecture.md).

## Serving the tiles

One static file holds every vector tile. MapLibre reads it by HTTP range requests
through the `pmtiles://` protocol; there is no API tile fallback.

```
MapLibre (pmtiles://) → GET chemins-communs.fr/tiles/<object>, Range: bytes=…
  → web service, PublicTilesMiddleware (app/api/public_tiles.py): no database
  → one byte-range read of the public bucket (object metadata cached 10 s)
  → 206; the browser keeps an immutable snapshot for a year
```

- No CDN and no load balancer in front. A body over 16 MiB (`MAX_RELAY_BYTES`: a
  full download) is a 302 to `storage.googleapis.com`: Cloud Run caps an HTTP/1
  response at 32 MiB.
- Same path for the pointer, the trace network, `stats.json`, the GeoJSONL and the
  raster pyramids. The calques' MapLibre style, vector tiles and z15–20 raster tiles
  are computed on request (`backend/app/api/calque_tiles.py`).
- All sports are in one file; the sport chip is a client-side filter
  (`applyCommunityHeatSportFilter`; `offroad` = `mtb` + `offroad` + `gravel`).

### Local PMTiles rebuild workflow

The PMTiles file is **bundled into the frontend Docker image at build time** (Next.js `output: 'export'` copies `frontend/public/*` into `/app/out/`). When you change the data on disk in `frontend/public/heatmap-display.pmtiles`, the running container *won't* see it unless you either rebuild the image or override the file at runtime.

`docker-compose.yml` solves this with a bind mount for the frontend service:

```yaml
volumes:
  - ./frontend/public/heatmap-display.pmtiles:/app/out/heatmap-display.pmtiles:ro
```

So the host file always wins, and the workflow is:

```bash
# 1. Build in the backend container (it has PostGIS access + tippecanoe), then
#    write heatmap-display.pmtiles, stats.json and trace-network.bin into
#    frontend/public/.
make pmtiles
# NEVER `docker compose cp` onto the host file: it replaces the inode and the
# frontend bind mount keeps serving the OLD bytes. `make pmtiles` writes in place
# (`cat … > frontend/public/heatmap-display.pmtiles`).

# 2. Hard-reload the browser. No frontend restart needed — the bind
#    mount means MapLibre fetches the new file on the next range
#    request.
```

The trace network is not mounted (Docker makes a directory of a missing file):
`make pmtiles` also copies it into the running frontend container.

**Gotcha** — on a fresh clone the PMTiles file does not exist (it's in `.gitignore`):
create it empty with `touch frontend/public/heatmap-display.pmtiles` *before*
`docker compose up`, or Docker makes a directory in its place. Already done? See trap 4
of [`local-testing.md`](local-testing.md).

## Heatmap export — public download

Pre-built files only, under ODbL-1.0 (`backend/app/api/export.py`). Consumer doc:
[`heatmap-third-party-integration.md`](heatmap-third-party-integration.md).

- `GET /export/heatmap` — discovery JSON: license, attribution, `k_anonymity`,
  `generated_at` and a `formats` list (`pmtiles`, `raster`, `geojsonl`).
- `GET /export/heatmap.pmtiles` and `GET /export/heatmap.geojsonl` — 302 to the
  files.

On the site, `frontend/components/ExportHeatmapModal.tsx` (« Calques » menu of `/map`)
gives the calque URL to everyone and the two downloads to signed-in users; the URLs
themselves are public. `HEATMAP_GCS_BUCKET` unset (local dev) → the discovery and the
PMTiles redirect point at `HEATMAP_DEV_PMTILES_URL`.

### PMTiles versioning convention (Phase 3)

`build_pmtiles` writes these objects per build:

| Object | Mutability | Cache | Purpose |
|---|---|---|---|
| `heatmap-display.pmtiles` | mutable alias | `public, max-age=86400` | Stable name for third parties; fallback of the site when the pointer cannot be read. |
| `heatmap-display-v{H}-{sha8}.pmtiles` | **immutable** per-build | `public, max-age=31536000, immutable` | Snapshot pinning. `H` is the epoch-hour integer + an 8-char sha256 prefix of the bytes; identical bytes within the same hour collapse onto one blob (idempotent re-upload), distinct bytes always get distinct names so the `immutable` cache contract holds across intra-day rebuilds. |
| `trace-network-v{H}-{sha8}.bin` | **immutable** per-build | `public, max-age=31536000, immutable` | Trace network the browser proposes itineraries on (graph of ridden paths, read by ranges). Best effort: a failure publishes the heatmap without it. |
| `heatmap-display.json` | pointer | `no-store` on the tmp blob | `{latest, latest_url, mutable_url, size_bytes, captured_at, snapshot_started_at, k_anonymity, network_url?, license, license_url, attribution}`. `network_url` is this build's trace network, absent when it has none. Written AFTER the snapshot via compare-and-set (below). `k_anonymity` reports the gate the render actually used (`HEATMAP_MIN_USERS` in raw mode). |

**Publication order and overlapping builds** (`_upload_to_export_bucket` /
`_publish_pointer_cas` in `backend/app/jobs/build_pmtiles.py`). Builds can
overlap (archive drain, upload triggers, Cloud Tasks retries, weekly
scheduler, manual runs), so:

1. Upload the immutable snapshot `heatmap-display-<version>.pmtiles`, then the
   trace network of the same build.
2. **Pointer compare-and-set:** publish only if our `snapshot_started_at`
   (recorded before the export query) is strictly newer than the live
   pointer's. Per-run unique tmp blob `heatmap-display.json.tmp-<uuid>` +
   `rewrite(if_generation_match=<generation read>)`; one retry on a
   precondition failure; success if the pointer already carries our snapshot
   (lost response + client auto-retry).
3. **Mutable copy** `heatmap-display.pmtiles`, only if the pointer is still ours
   (re-checked just before the rewrite).
4. **Prune** old pinned snapshots and trace networks (even when this build has no
   network), only if the pointer is still ours: re-reads
   the pointer, keeps ours + those the pointer references + any created after
   our start, never deletes an object with unknown `time_created`.

A build that loses the race deletes nothing (not even its own snapshot — the
next build's prune cleans real orphans). The raster pyramids, the GeoJSONL and
`stats.json` are not guarded (last writer wins until the next build).

Discovery payload (`GET /export/heatmap`) reads the pointer (via a
60 s in-process cache so a hot endpoint doesn't hammer GCS) and
exposes the pinned snapshot to clients:

```
formats:
  - format: pmtiles
    url: https://.../heatmap-display.pmtiles  # mutable
    pinned_url: https://.../heatmap-display-v494544-deadbeef.pmtiles  # immutable
    version: v494544-deadbeef
    captured_at: 2026-06-02T00:00:00+00:00
    size_bytes: 200000000
    pointer_url: https://storage.googleapis.com/<bucket>/heatmap-display.json
```

Retention: pinned snapshots are **pruned at the next successful build**
(step 4 above — GDPR: a deleted trace must not survive in an old snapshot).
No lifecycle rule is set on the bucket by the deploy script. Consumers who need a snapshot must
download it.

## DFCI fire-prevention tracks

```
GET /heatmap/dfci
  → FastAPI → PostGIS query → gzip JSON → response (1-hour cache in memory)
  → Safety limit: max 100K features
```
With the standard IGN + Hérault imports (~52K edges), response is ~380KB gzipped.

## Timing logs in the browser (opt-in via `?trace=1` or `localStorage.cc_perf_trace=1`)

Development builds only: `frontend/lib/perf-trace.ts` is compiled out in production.

- `frontend/app/map/page.tsx` → `[init] map-ready`, `[init] init-map-layers done`
- `frontend/lib/init-map-layers.ts` → `[heatmap] source-add (PMTiles)`,
  `[heatmap] source-upgrade (pointer)`
- `frontend/hooks/useHeatmapControl.ts` → `[heatmap] source-loaded / first-tile / first-paint`

`e2e/tests/heatmap-ready-time.spec.ts` does not read them: it checks that the source and
the line layer stand up on their own within a time budget.

## Privacy gate

Prod gate: extrémités masquées (`TRACE_MASK_METERS`, 200 m) + per-cell
distinct-user floor `HEATMAP_MIN_USERS` (**1** during the beta, 2 planned) + provenance (`manual_upload` only). This is a per-cell floor,
not route-level anonymisation — see [`privacy-model.md`](privacy-model.md).
