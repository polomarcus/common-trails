# Prod deploy doctrine

Prod (chemins-communs.fr) runs on Cloud Run + a fresh db-f1-micro Cloud SQL
(`common-trails-prod`, reactivated 2026-07-10/11). This is the operational
contract for deploying it. **The rules below are load-bearing — each one
encodes an incident that already happened.**

## 1. Deploy ONLY via `scripts/deploy-prod.sh` — never hand-typed `gcloud`

**Normal path: merge to `main`.** `.github/workflows/deploy-gcp.yml` runs on
every push to `main` that touches more than `docs/**` or `.md` files (and on
manual `workflow_dispatch`): it builds the frontend static export in a job
without GCP access, bakes it into the backend image, pushes it, then runs
`DEPLOY_YES=1 scripts/deploy-prod.sh <sha>`. The CD logs in to GCP without a
stored key (`scripts/setup-github-cd-access.sh`). See [`ci.md`](ci.md). Run the
script by hand only for an out-of-band redeploy:

```bash
scripts/deploy-prod.sh <IMAGE_TAG>               # tag already built+pushed to Artifact Registry
```

**Why.** `gcloud run deploy --set-env-vars=…` *replaces the entire env set*.
Twice, a hand-typed deploy listed only a subset and silently dropped the
Cloud-Tasks wiring (`CLOUD_TASKS_*_QUEUE`, `INTERNAL_*_HANDLER_URL`), so a
background path went **off** with no error. The
script is the **single source of truth**: it applies the *complete* env set
declaratively (`--env-vars-file` + `--set-secrets`, both authoritative) so a
var can never persist-stale or drop. It prints an env-key **diff vs the live
service** and, when run by hand, waits for confirmation before applying (the CD
passes `DEPLOY_YES=1`) — an unexpected `+ adds`
line for the Cloud Tasks keys is precisely the drift being repaired.

The env set in `deploy-prod.sh` is the SSOT, NOT terraform's superset: never add
a var just because `infra/terraform/main.tf.archived` declares it (e.g. the
matview and export queues, `SKIP_OSM_FETCH`, `OVERPASS_ENABLED` — no code reads
them any more). The variables that matter are described in [`configuration.md`](configuration.md).
Host subtleties the script encodes: the heatmap display gate is
`HEATMAP_MIN_USERS=1` (distinct-user floor, K=1
during the beta) + `TRACE_MASK_METERS=200` (`HEATMAP_K_ANONYMITY=1` is only the
`k_anonymity` value `/export` advertises), and the `INTERNAL_*_HANDLER_URL` vars point at
a **`.run.app`** origin (their OIDC audience is bound to it), while the
user-facing `FRONTEND_URL` uses `chemins-communs.fr`.
Since the microservice split (§8) the handler URLs
(`INTERNAL_ARTEFACT_HANDLER_URL`, `INTERNAL_MY_HEATMAP_HANDLER_URL`) point at the **worker** `.run.app` — `deploy-prod.sh` derives it from the
project number.

Re-verify + update the block whenever prod's env legitimately changes:

```bash
gcloud run services describe common-trails-api-prod --region=europe-west1 \
  --format=json | python3 -c "import sys,json;d=json.load(sys.stdin);\
[print(e['name'],'=',e.get('value','[secret]')) for e in \
d['spec']['template']['spec']['containers'][0]['env']]"
```

**Migrations** run when a container starts (`backend/start-web.sh`: `alembic upgrade
head`, 5 tries, then the start fails and the previous revision keeps serving).
**Rolling back**: revert by PR, or, faster, `scripts/deploy-prod.sh <older sha>` from a
machine logged in to GCP (its image is still in Artifact Registry). **Never use the `tag`
input of the `deploy-gcp.yml` workflow for that**: it rebuilds the current code and pushes
it over the older image. The schema is not rolled back: an older image that finds a newer
schema skips the migrations and starts. Hence the rule of dropping columns or tables only in a
later deploy than the code that used them.

## 2. Every Cloud Run Job is synced to the SAME image as the service

`deploy-prod.sh` updates the image of **all 3** live jobs (`JOBS=(…)` —
build-pmtiles, ingest-pending-archives, resync-reminder) and asserts their memory, maximum
duration, env and secrets (`job_memory_for` / `job_timeout_for` / `job_env_for` /
`job_secrets_for`), the scheduler's right to start them (`job_scheduler_invoker_for`),
and two schedules: `build-pmtiles` on Saturday at 11:00 Paris, `resync-reminder`
daily at 9:00 Paris (`assert_schedule`; the drain's scheduler is not asserted). The seven
matched-era jobs (import-osm, group-edges-osm, rebuild-heatmap,
rebuild-heat-agg, verify-heat-agg, migrate-edge-clustering,
recompute-elevation-gain) were removed from the list at the raw-trace pivot,
and the three Strava API sync jobs with the removal of that feature (§3).
**Why.** Jobs were
left pinned to a pre-migration image (git-sha `65251dfb`, pre-0056) and threw
`bigint = text` when they ran against the new schema. A deploy must never leave
a job on a stale image. Add any new job to that list the moment it's created
(cross-check `gcloud run jobs list --region=europe-west1` after a deploy).

### Reminder emails

`common-trails-resync-reminder-prod` runs every day at 9:00 Paris (schedule asserted
by the deploy; the scheduler keeps its historical `-monthly-` name) and sends what
is due (`app/services/reminders.py`). The one to accounts without any ride goes
once to each, at most 50 a day (the login links share the mail provider's daily
quota). To stop it: `FIRST_UPLOAD_REMINDER=false` in `job_env_for`, then deploy.
The same run then erases the expired login links and the itineraries deleted more
than 30 days ago (`app/services/retention.py`), and asks the worker again for the
private "Ma heatmap" files left out of date (`my_heatmap_files.schedule_overdue`).
To see how many of each are due, without sending or deleting anything:

```bash
gcloud run jobs execute common-trails-resync-reminder-prod --region=europe-west1 \
  --account=<common-trails account> --project=common-trails --wait \
  --args="-m,app.jobs.resync_reminder,--dry-run"
```

## 3. Strava API sync is removed — orphaned prod resources

The product only ingests **files users upload**. The Strava OAuth connect, the
push webhook, the API sync jobs and the token storage are gone from the code
and from `deploy-prod.sh`. The deploy no longer touches the resources below;
they stay in the project until deleted **by hand** (nothing references them):

- Cloud Run Jobs `common-trails-import-strava-prod`,
  `common-trails-strava-subscribe-prod`, `common-trails-resync-strava-prod`
  (their entrypoints no longer exist in the image — a run would fail);
- Cloud Scheduler `strava-health-check-daily-prod` (now POSTs a route that
  no longer exists, so it fails every day until deleted);
- Cloud Tasks queue `common-trails-strava-webhook-prod`;
- Secret Manager `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`,
  `STRAVA_TOKEN_ENC_KEY`, `strava-webhook-verify-token`;
- GitHub Actions secret `STRAVA_WEBHOOK_SUBSCRIPTION_ID`;
- the Strava push subscription itself (Strava side; the API app is inactive).

Existing `provider='strava'` activities stay in the database and keep showing
in their owner's « Ma heatmap »; they never reach the community map
(provenance gate, `backend/app/services/provenance.py`).

## 4. The heatmap build is a Cloud Run Job (8Gi), not a DB tier bump

Since the raw-trace pivot, `build-pmtiles` reads `activities` directly
(`build_pmtiles.py`, raw branch of `main`) and the OSM substrate
(`osm_road_edges`, `heat_edges_agg`, …) is dropped in prod, so the old
"bump the Cloud SQL tier → rebuild `heat_edges` → downgrade" dance is gone.
The job runs on db-f1-micro; its memory is asserted at **8Gi** by
`deploy-prod.sh` (`job_memory_for`) because the export runs in a child process
(`_run_raw_export`, `HEATMAP_EXPORT_ISOLATED`) and shares one cgroup with the
tmpfs intermediates and tippecanoe. Lowering it there silently reverts any
out-of-band bump on the next deploy. Its maximum duration is asserted at
**90 min** (`job_timeout_for`; a build took 47 to 49 min in December 2026, before
the trace network was added). The trace network used by the route planner is built
in the same run, in its own child process, before the pointer is published; if it
fails, the heatmap is still published. Manual run + verification:
[`runbooks/heatmap-rebuild.md`](runbooks/heatmap-rebuild.md).

Anything on a **request or cron hot path** must stay bounded
(bbox filters, `LIMIT`; `/readyz` sets its own `statement_timeout`,
`READYZ_STATEMENT_TIMEOUT_MS`). On `/admin`, the freshness, heatmap and
database-size figures are fail-soft one by one: a failed one shows as empty instead
of breaking the page (`backend/app/api/admin.py`).

## 5. Terraform is retired — do NOT `apply`

`infra/terraform/*.tf` were renamed `*.tf.archived` (see
[`infra/terraform/README.md`](../infra/terraform/README.md)): terraform state
still references deleted resources, so any `apply` would recreate them. Prod is
deployed by `deploy-gcp.yml` → `deploy-prod.sh` (gcloud only). The archived
files remain a design reference, not a source of truth.

## 6. Post-deploy verify

After a deploy, confirm the two build-time artefacts the frontend + /admin
depend on are current:

- **Freshness pointer.** `curl -s https://chemins-communs.fr/tiles/heatmap-display.json`
  — `snapshot_started_at` / `captured_at` tell you when the live heatmap was
  built (details in [`runbooks/heatmap-rebuild.md`](runbooks/heatmap-rebuild.md)).

- **`stats.json` published (#446).** The `build-pmtiles` job computes the
  home-banner headline via `compute_community_stats(db, min_uc)` (the SSOT in
  `backend/app/jobs/build_pmtiles.py`) and `publish_stats_json` writes it next to
  the PMTiles in the public export bucket. The home banner reads that static
  file — not a live query. Verify after a rebuild:

  ```bash
  curl -s https://chemins-communs.fr/tiles/stats.json | python3 -m json.tool
  # expect contributors / traces / km to match the live heatmap
  ```

- **`heatmap_metrics` daily snapshot (#447).** Migration `0058_heatmap_metrics`
  adds the append-only `heatmap_metrics` time-series that drives the /admin
  freshness panel + evolution chart. One row is written per rebuild
  (`source='rebuild'`, inside `build_pmtiles`). The former once-a-day row
  (`source='daily'`) was piggybacked on the Strava health-check cron and
  stopped with it (§3). Numbers mirror `compute_community_stats` (same SSOT). Verify via
  the admin endpoint (see §7) or:

  ```sql
  SELECT captured_at, source, activities, contributors, network_km
  FROM heatmap_metrics ORDER BY captured_at DESC LIMIT 5;
  ```

  A stale-looking `captured_at` means no rebuild has fired recently.

## 7. Admin & monitoring — /admin, promote-admin, heatmap-metrics

**Prod has NO admin by default.** `main.py`'s lifespan seeds an `is_admin=True`
user ONLY under `TEST_MODE=true`; prod runs `TEST_MODE=false`, so no admin row
is ever created and the `/admin` dashboard (#443/#447) returns 403 for everyone
until you explicitly promote an account.

**Promote an account to admin** with the `promote_admin` CLI (idempotent —
re-running on an already-admin user is a no-op). Log in once with the
account's email link first (password register/login only exist under
`TEST_MODE`), then:

```bash
python -m app.cli.promote_admin paul@example.com
```

Run it with the prod `DATABASE_URL` in scope — locally against
`docker compose exec -T backend`, or in prod via a one-off Cloud Run Job on the
api image (any job in the `JOBS` list shares that image; override its command
with `--args` / `--command`) or through the Cloud SQL proxy from your machine.

The CLI resolves the identifier by email, prints the resolved user + the
`is_admin` before/after, is idempotent, and errors clearly on no-match. Source:
`backend/app/cli/promote_admin.py`.

**What /admin gives you.** `GET /admin/dashboard`, `/admin/users` (per-user
traces / per-sport), `/admin/activities/recent`, `/admin/routes/recent`,
`/admin/jobs/recent`, `/admin/archives` (+ `POST /admin/archives/{id}/requeue` to
retry one) and `/admin/heatmap-metrics` — the last one serves current
freshness (`_heatmap_freshness`) plus the last-N `heatmap_metrics` series that
render the dashboard's freshness panel + heatmap-size evolution chart.

## 8. Microservice split — light WEB (512Mi) + heavy WORKER (2Gi)

Since 2026-07-13 prod runs **two Cloud Run services from the SAME image**:

| Service | Memory | Scale | Serves |
|---|---|---|---|
| `common-trails-api-prod` (WEB) | **512Mi** | min=1 (warm), max=1 | static frontend + light API (auth, `/imports` init/complete, heatmap/export reads, `me_activities`, the public heatmap files relayed on `/tiles`) |
| `common-trails-worker-prod` (WORKER) | **2Gi** | min=0 (scale-to-zero), max=1 | the Cloud Tasks handlers: `POST /internal/artefacts/rebuild` (fires one run of the `build-pmtiles` job, 8Gi — the worker never builds the community map) and `POST /internal/my-heatmap/rebuild` (per-user private PMTiles) |

**Why.** The 2Gi + heavy CPU were forced by the in-request `/internal/*`
handlers on the single service. Moving them to a scale-to-zero worker lets the
public web drop to 512Mi (cheap enough to keep warm) while the heavy work only
spins up (and only bills) when Cloud Tasks has something to do.

**One image, one env, differs only by memory + traffic.** `deploy-prod.sh`
applies the *identical* env-file + secrets to both. The split is realised by
where `INTERNAL_ARTEFACT_HANDLER_URL` / `INTERNAL_MY_HEATMAP_HANDLER_URL`
point (the **worker** `.run.app`) — the
web only *enqueues* (uses those vars to set the Cloud Tasks OIDC `audience`),
the worker *receives + verifies* (compares the token `aud` against the SAME
env var). Because both sides read one value, they can never drift apart.

**The OIDC-audience trap (why this is safe).** The 2026-06-04 401 loop was a
token signed for one host hitting a service that expected another. Here the
task audience is set *per task* by the web from `INTERNAL_*_HANDLER_URL` and
verified by the worker against the *same* env var — there is **no queue-level
audience to change**.

**The worker is private (since 2026-12).** The web is `--allow-unauthenticated`
(it is the site); the worker is `--no-allow-unauthenticated`, so Cloud Run's own
IAM refuses any caller without `roles/run.invoker` before our code runs. Two
callers have it: the tasks-invoker SA (bound by `deploy-prod.sh` *before* the
worker deploy) and the deployer SA (`run.admin`, used by the CD healthcheck with
an ID token; the CD also asserts an anonymous request gets **403**). Cloud Tasks
signs its token for the full handler URL (path included), so `deploy-prod.sh`
declares those URLs as the worker's **custom audiences** (`WORKER_AUDIENCES`,
same variables as `INTERNAL_*_HANDLER_URL`). The app-layer `verify_oidc_token`
(signature + `aud` + signer email) stays as a second lock.

*Rollback if tasks are ever refused (401 or 403 on `/internal/*` in the worker request logs):* **revert
the PR** that made the worker private — the next deploy runs the old
`--allow-unauthenticated` and restores `allUsers` (the leftover custom audiences
and invoker binding are harmless). Stop-gap while the revert deploys:
`gcloud run services add-iam-policy-binding common-trails-worker-prod
--region=europe-west1 --member=allUsers --role=roles/run.invoker` — it only
lasts until the next deploy, which removes it again.
Refused tasks are NOT replayed for long: the artefact queue gives up after 3
attempts (60–600 s backoff). They are caught up by the next upload, the weekly
backstop rebuild, or (for "Ma heatmap") the user's next visit.

The only hard requirement is that `WORKER_RUN_URL` in
`deploy-prod.sh` equals the worker's real `.run.app` URL — it is derived from
the project number (`{service}-301616827398.europe-west1.run.app`), the same
deterministic form the live web URL already uses.

**Post-deploy end-to-end verification** (do this after the FIRST split deploy):

```bash
# 1. Both services healthy
curl -fsS https://chemins-communs.fr/healthz                                        # web  → 200
W=https://common-trails-worker-prod-301616827398.europe-west1.run.app
curl -s -o /dev/null -w '%{http_code}\n' "$W/readyz"                      # worker, anonymous → 403 (private)
curl -fsS -H "Authorization: Bearer $(gcloud auth print-identity-token)" "$W/readyz"  # → 200 (your account needs run.invoker; --audiences only works for a service account)

# 2. The Cloud Tasks handlers land on the WORKER, not the web.
#    Drop a dated GPX on /map (POST /gpx/upload; the upload page starts the build
#    job directly instead), wait ~5 min, then:
gcloud run services logs read common-trails-worker-prod --region=europe-west1 --limit=50 \
  | grep -E 'artefacts/rebuild|artefact-rebuild|my-heatmap/rebuild'   # expect handler logs HERE
gcloud run services logs read common-trails-api-prod    --region=europe-west1 --limit=50 \
  | grep -E 'artefacts/rebuild|my-heatmap/rebuild'      # expect NOTHING (handlers are off-web)

# 3. The worker only FIRED the build: the community map is rebuilt by the
#    build-pmtiles JOB — check its execution, then the pointer
#    (docs/runbooks/heatmap-rebuild.md §1 and §4):
gcloud run jobs executions list --job=common-trails-build-pmtiles-prod --region=europe-west1 --limit=3

# 4. No 401/403 on the worker's /internal/*. 403 = Cloud Run IAM: the caller
#    lacks run.invoker. 401 WITHOUT an app log line "OIDC verification failed" =
#    Cloud Run refused the token itself (audience not the service URL nor a
#    custom audience — check WORKER_AUDIENCES). 401 WITH that line = the app's
#    verify_oidc_token (audience / signer mismatch with INTERNAL_*_HANDLER_URL):
gcloud run services logs read common-trails-worker-prod --region=europe-west1 --limit=100 | grep -i 'OIDC\|401\|403' || echo "no OIDC/401/403 — good"
```

**Rollback.** The split is deploy-only — no schema/code change is required to
undo it. To revert to the single service, in `deploy-prod.sh` point the
heavy `INTERNAL_*_HANDLER_URL` back at `RUN_URL` (the web) and remove the
`deploy_service "$WORKER_SERVICE" …` call (or just stop routing to it), then
redeploy; the web goes back to 2Gi by setting the WEB memory to `2Gi`. The
idle worker costs ~nothing (scale-to-zero) so leaving it deployed but unwired is
also a valid, faster rollback. Cloud Tasks tasks already enqueued for the worker
drain normally; nothing needs draining to flip back.

**Warm web.** The WEB service runs `--min-instances=1` (`deploy-prod.sh`,
`deploy_service … 1`): at 512Mi a warm instance is cheap and kills the ~43 s
cold start. The WORKER stays min=0 (scale-to-zero is the whole point).

## Account

Deploy only as a **common-trails** deployer identity (project `common-trails`),
never a work account. The script prints the active account + project in its
pre-flight for a visual check; `make gcp-precheck` checks the expected one.
