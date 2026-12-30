# Production ingestion flow — how an upload becomes a heatmap update

Current flow (raw-trace display, the only mode in the code). The former matched
pipeline (Valhalla, `heat_edges`, matview refresh) is in [`archive/`](archive/).
System overview with diagram: [`architecture.md`](architecture.md).

## 1. Small files

### `POST /imports/files` — the dropzone

`backend/app/api/imports.py::import_files`. The frontend dropzone posts **one
file per request** (GPX, FIT or TCX, each also gzipped; the route also takes a
small `.zip` of them) with the consent fields (`contribute_heatmap`,
`consent_version`, …). The sport is optional: without it, a file that does not
say its own sport is skipped.

1. The activity is parsed and stored in `activities` (`source='manual_upload'`).
   A file that is not imported comes back with a reason code (`reasons`).
2. On the **last file of a batch** (`rebuild_display=True`), the web fires the
   build job directly (`run_jobs.trigger_build_pmtiles_job`), debounced per
   instance by `BUILD_PMTILES_DEBOUNCE_S` (600 s), then sends a recap email if it
   is the rider's first contribution or a batch of at least 5 rides
   (`backend/app/services/import_recap.py`).

### `POST /gpx/upload` — a GPX dropped on `/map`

`backend/app/api/gpx_upload.py`: one `.gpx`, sport required. When the request
stored a community-eligible, dated activity, the web calls
`request_community_rebuild()` (`backend/app/services/cloud_tasks.py`) →
`enqueue_artefact_rebuild()` → Cloud Task `artefact-rebuild-{window}`: one name per
`ARTEFACT_REBUILD_SCHEDULE_S` (300 s) window, scheduled just after it closes, so
the uploads of a burst collapse onto one task and a later upload gets its own.
When it fires, the **worker** `POST /internal/artefacts/rebuild` (private service,
OIDC) only calls `run_jobs.trigger_build_pmtiles_job()` → one run of the
`common-trails-build-pmtiles-prod` Cloud Run Job (8Gi); a failed trigger answers
503 so Cloud Tasks retries. The worker never builds in-process.

## 2. Archives — signed upload + drain job

1. `POST /imports/strava-archive/init` returns a resumable GCS session (or, when it
   cannot open one, a single signed PUT URL); the browser uploads the `.zip`
   (≤ `MAX_ARCHIVE_BYTES`, 2 GB in prod) **directly** to the uploads bucket
   (`UPLOADS_BUCKET`). An export dropped as a folder is zipped in the browser first
   (`frontend/lib/folder-zip.ts`). At most 5 archives in progress and 20 a day per user.
2. `POST /imports/strava-archive/complete` marks it uploaded and fires the
   `common-trails-ingest-pending-archives-prod` job
   (`run_jobs.trigger_ingest_archives_job`). Calling it again changes nothing
   (`enqueue: "already"`). Daily backstop: Cloud Scheduler
   `common-trails-drain-archives-daily-prod`, at 03:00 according to
   `scripts/deploy-prod.sh`, which does not assert its schedule.
3. The drain (`backend/app/jobs/ingest_pending_archives.py`, 8Gi job) streams
   the archive in one pass and ingests each member into `activities`, sleeping
   between two members about as long as the previous one took (1 s at most) to spare
   the database. A « Début de ton import » email gives an estimate.
4. **Per archive, before the "done" email**, `_ArchiveRebuildPinger.archive_finished`
   requests a build-pmtiles run: the first contributing archive pings at once;
   later ones re-ping only if the previous ping is older than
   `DRAIN_PMTILES_REPING_S` (1800 s), otherwise the ping is deferred and fired by
   `tick()` in the member loop or flushed by `batch_finished()`. No ping when the
   archive imported nothing or `contribute_heatmap=False`.
5. The email (`backend/app/services/email.py`, « Ton archive est importée 🚴 »)
   says the rides are visible immediately in **« Ma heatmap »** and, only if the
   user contributes, that the community heatmap will include them « en général
   dans l'heure ».

## 3. Legacy Strava API activities (personal only)

The Strava API sync (OAuth connect, webhook, import and resync jobs) is
removed. The activities it stored (`source='strava_api'`) stay in the
database: they show in « Ma heatmap » but **never** reach the community map
(provenance gate, `backend/app/services/provenance.py`).

## 4. Build and publish

`build-pmtiles` reads consented `manual_upload` activities, applies endpoint
masking and the `HEATMAP_MIN_USERS` floor, runs tippecanoe and publishes to the
`common-trails-heatmap-prod` bucket relayed by the web service at `https://chemins-communs.fr/tiles` (legacy host `tiles.chemins-communs.fr` too):
immutable snapshot and trace network (itineraries) → **pointer compare-and-set** on `heatmap-display.json`
(`snapshot_started_at`) → mutable copy → prune. Overlapping builds are safe;
an older build never overwrites a newer pointer. Details:
[`heatmap-pipeline.md`](heatmap-pipeline.md#pmtiles-versioning-convention-phase-3).

The only periodic run is a **weekly backstop**: Cloud Scheduler
`common-trails-rebuild-pmtiles-daily-prod` (historical name) runs the build job
every Saturday at 11:00 Europe/Paris (`0 11 * * 6`, asserted by
`scripts/deploy-prod.sh` §4). A missed or debounced trigger leaves the map
stale until the next trigger or that run. Manual run:
[`runbooks/heatmap-rebuild.md`](runbooks/heatmap-rebuild.md).

## 5. What the user sees

- **« Ma heatmap »**: the user's private file, rebuilt by the worker about a minute
  after the last change; until it is ready, `/map` reads `GET /me/activities`, so a
  ride shows immediately after ingest. See
  [`ma-heatmap-fichier-prive.md`](ma-heatmap-fichier-prive.md).
- **Community heatmap**: `/` and `/map` resolve the PMTiles through the pointer
  (`frontend/lib/cdn-cache.ts`, a new address every 5 min), so a new build appears
  on a page opened a few minutes after it publishes.
