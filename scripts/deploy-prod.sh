#!/usr/bin/env bash
#
# deploy-prod.sh — the SINGLE SOURCE OF TRUTH for a Common Trails prod deploy.
#
# WHY THIS EXISTS
#   Prod is deployed by the deploy-gcp.yml workflow (CD on EVERY push to main
#   since 2026-08-10, + manual workflow_dispatch; runs as the github-cd SA),
#   or by running THIS script locally. NOT terraform: its state
#   still references the DELETED old resources, so any `apply` recreates them
#   (the ~€65/mo trap). Do NOT hand-type `gcloud run deploy` and do NOT
#   `terraform apply`. Twice, a hand-typed
#   `gcloud run deploy --set-env-vars=...` dropped half the env — specifically
#   the Cloud Tasks wiring (CLOUD_TASKS_*_QUEUE, INTERNAL_*_HANDLER_URL) —
#   leaving a background path silently OFF. `--set-env-vars` REPLACES the
#   whole env set, so anything you forget to list is gone.
#
#   This script fixes that class of bug by being DECLARATIVE: it applies the
#   COMPLETE env set every time via `--env-vars-file` (authoritative full
#   replace) + `--set-secrets`, so a var can never silently persist-stale or
#   drop. The set below is the env set of the LIVE-GOOD revision
#   (common-trails-api-prod rev 00395, working in prod right now), captured
#   1:1 from `gcloud run services describe` — NOT terraform's superset. We
#   deliberately do NOT add speculative vars that main.tf declares but the
#   live revision doesn't carry (matview queue [dropped in 0055], export
#   queue, DB_POOL_SIZE, SKIP_OSM_FETCH, …): the
#   working revision is the SSOT, and adding env that live doesn't have IS
#   itself drift. Re-verify with the "describe" one-liner in docs/prod-deploy.md
#   whenever prod's env legitimately changes, and update this block to match.
#   It also syncs EVERY Cloud Run Job to the same image (stale job images on a
#   pre-migration schema caused `bigint = text` failures — see the JOBS list).
#
#   JOB ENV IS NOW ASSERTED TOO (audit gap #6, 2026-07-20). The env-vars-file
#   above only reaches the two SERVICES; a Cloud Run JOB runs the same api image
#   but carries its OWN env, set out-of-band, which DRIFTS. Tonight the drain job
#   common-trails-ingest-pending-archives-prod ran with a load-bearing var
#   ABSENT while the services correctly carried it; earlier a hand-typed
#   `--set-env-vars` had wiped its UPLOADS_BUCKET/BUILD_PMTILES_JOB_NAME. So the
#   JOBS loop below now DECLARATIVELY asserts the load-bearing env on the jobs
#   that need it via `--update-env-vars` (NEVER `--set-env-vars` — that replaces
#   the whole set, the exact trap documented above). Secrets (DATABASE_URL etc.)
#   are NOT touched here — jobs get those from their own --set-secrets at create.
#
#   MICROSERVICE SPLIT (2026-07-13): this script now deploys TWO Cloud Run
#   services from the SAME image with the SAME authoritative env — a light
#   512Mi public WEB and a scale-to-zero 2Gi WORKER that owns the heavy Cloud
#   Tasks /internal handlers (PMTiles rebuild, per-user heatmap files).
#   See the "MICROSERVICE SPLIT" topology block below + docs/prod-deploy.md §8.
#
# USAGE
#   scripts/deploy-prod.sh <IMAGE_TAG>              # e.g. prod-20260711-1710 or a git sha
#   # non-interactive: DEPLOY_YES=1 scripts/deploy-prod.sh <IMAGE_TAG>
#
#   The <IMAGE_TAG> must already be built+pushed to Artifact Registry, e.g.:
#     gcloud builds submit ...   OR the CI build step, OR:
#     docker build --platform=linux/amd64 -t "$REPO/api:<tag>" backend && docker push ...
#   (Frontend is baked into backend/static-frontend before the image build.)
#
# NEVER run this from an agent/CI against prod without Paul's go. It mutates
# live prod. `bash -n` / shellcheck is the repo-side validation.

set -euo pipefail

# ── Fixed prod topology (matches infra/terraform/main.tf) ────────────────────
PROJECT="common-trails"
REGION="europe-west1"
ENV="prod"
# ── MICROSERVICE SPLIT (2026-07-13) — light web + heavy worker ───────────────
# TWO Cloud Run services from the SAME image, running the SAME FastAPI app with
# the SAME env set. They differ ONLY in size + which traffic each receives:
#
#   • WEB  (${WEB_SERVICE:-common-trails-api-prod}) — public. Static frontend +
#     light API (auth, /imports, heatmap/export reads,
#     me_activities). Sized 512Mi so warm is cheap. Keeps the historical name,
#     so the domain mapping + its .run.app URL are UNCHANGED.
#
#   • WORKER (common-trails-worker-prod) — scale-to-zero, 2Gi. Owns the
#     Cloud Tasks handlers: POST /internal/artefacts/rebuild (fires one run of
#     the build-pmtiles JOB — the 8Gi job builds, never the worker) and
#     /internal/my-heatmap/rebuild (per-user PMTiles, tippecanoe). Cloud Tasks
#     POSTs to the WORKER's URL (INTERNAL_*_HANDLER_URL below), so the 2Gi
#     memory + heavy CPU live off the user-facing service.
#
# Both services carry the identical env-file; the split is realised purely by
# where the INTERNAL_*_HANDLER_URL vars point (worker) + the per-service memory
# knobs. Nothing routes public traffic to the worker; nothing enqueues heavy
# work to the web. The web's dormant /internal routes are never hit → harmless.
WEB_SERVICE="common-trails-api-${ENV}"
WORKER_SERVICE="common-trails-worker-${ENV}"
SERVICE="$WEB_SERVICE"  # back-compat alias for pre-flight / messages
REPO="${REGION}-docker.pkg.dev/${PROJECT}/${PROJECT}"
API_SA="common-trails-api@${PROJECT}.iam.gserviceaccount.com"
TASKS_INVOKER_SA="common-trails-tasks-invoker@${PROJECT}.iam.gserviceaccount.com"
# Runtime SA of the Cloud Run JOBS (drain, backfill CLI, …) — NOT the API SA.
JOBS_SA="common-trails-jobs@${PROJECT}.iam.gserviceaccount.com"
# Cloud SQL connection name = project:region:instance. The instance is the
# fresh (2026-07) db-f1-micro "common-trails-prod" (the old 200 GB one is dead).
CLOUDSQL_INSTANCE="${PROJECT}:${REGION}:common-trails-${ENV}"
# GCS data bucket (DFCI cache), mounted read-only at /data.
DATA_BUCKET="${PROJECT}-common-trails-data-${ENV}"
# USER-FACING origin (custom domain). Used ONLY for FRONTEND_URL — the URL a
# human hits (links in emails, post-login redirects).
PUBLIC_URL="https://chemins-communs.fr"
# MACHINE-TO-MACHINE origins (Cloud Run auto-assigned .run.app URLs). The
# INTERNAL_*_HANDLER_URL vars use THESE, because Cloud Tasks / Cloud Scheduler
# sign OIDC tokens whose `audience` must match the handler URL byte-for-byte —
# and the receiver (`verify_oidc_token`, internal_ingest.py) compares the
# token's `aud` claim against the SAME env var. Custom-domain here reintroduces
# the 2026-06-04 401 loop (token signed for one host, service expects the
# other).
#
# Cloud Run URLs in this project are the deterministic
# `{service}-{PROJECT_NUMBER}.{region}.run.app` form (project number
# 301616827398 — the WEB url below is VERIFIED against rev 00395). The WORKER
# url is the SAME pattern for the new service name; it resolves the moment the
# worker service exists (first deploy). ⚠️ If Cloud Run ever reassigns EITHER
# url, re-capture it from `describe` (docs/prod-deploy.md §1) AND re-issue the
# OIDC-token creators (the artefact Cloud Tasks queue targets the WORKER url).
PROJECT_NUMBER="301616827398"
RUN_URL="https://${WEB_SERVICE}-${PROJECT_NUMBER}.${REGION}.run.app"           # WEB (public)
WORKER_RUN_URL="https://${WORKER_SERVICE}-${PROJECT_NUMBER}.${REGION}.run.app" # WORKER (heavy /internal/*)
# The private worker's Cloud Run custom audiences = EXACTLY the
# INTERNAL_*_HANDLER_URL values of the env-file below (the OIDC audience the
# tasks are signed for and the app verifies). Pinned equal by
# test_deploy_worker_private.py — change both together.
WORKER_AUDIENCES="${WORKER_RUN_URL}/internal/artefacts/rebuild,${WORKER_RUN_URL}/internal/my-heatmap/rebuild"
# Community heatmap bucket + its first-party CDN origin. Shared by the services'
# env-file AND the jobs' job_env_for, so the two can never disagree.
HEATMAP_GCS_BUCKET="common-trails-heatmap-${ENV}"
HEATMAP_PUBLIC_BASE_URL="https://chemins-communs.fr/tiles"
# PRIVATE per-user "Ma heatmap" files (docs/ma-heatmap-fichier-prive.md). A
# DIFFERENT bucket from the public one above, on purpose: these traces are NOT
# endpoint-masked and start at users' homes. Never fronted by a CDN, never
# granted to allUsers; served only through the authenticated /me/heatmap proxy.
# Asserted in step 0b. ON by default since 2026-11-11 — it is live for every
# account, and the old "false" default meant a MANUAL deploy (without the env
# var deploy-gcp.yml sets) silently switched the feature off for everyone.
# MY_HEATMAP_FILES_ENABLED=false still turns it off (optionally
# MY_HEATMAP_FILES_USERS="<uuid>;<uuid>" for a staged rollout).
MY_HEATMAP_BUCKET_NAME="common-trails-my-heatmap-${ENV}"
MY_HEATMAP_FILES_ENABLED="${MY_HEATMAP_FILES_ENABLED:-true}"
MY_HEATMAP_FILES_USERS="${MY_HEATMAP_FILES_USERS:-}"

# ── Cloud Scheduler (2026-11-07 ops audit P0-1/P0-2) ─────────────────────────
# The daily/monthly backstops call the Cloud Run Admin API `…/jobs/<job>:run`
# with an OAuth token minted for TASKS_INVOKER_SA. That needs `run.jobs.run` ON
# THE JOB. The SA did not have it → the 3 live schedulers got PERMISSION_DENIED (403) on EVERY run
# since their creation: the drain/rebuild backstops never fired once.
# Least privilege = roles/run.invoker bound on each scheduled JOB (not the
# project): on a job resource it carries exactly run.jobs.run (its other perms,
# routes/instances.invoke, only apply to services). See job_scheduler_invoker_for.

# No required operator input: every value is either fixed topology (above) or a
# Secret Manager secret (SECRETS block below).

IMAGE_TAG="${1:-}"
if [[ -z "$IMAGE_TAG" ]]; then
  echo "ERROR: image tag required. Usage: scripts/deploy-prod.sh <IMAGE_TAG>" >&2
  exit 2
fi
IMAGE="${REPO}/api:${IMAGE_TAG}"

# ── ALL Cloud Run Jobs — synced to the SAME image as the service ─────────────
# A deploy must NEVER leave a job on a stale image: multiple jobs were pinned
# to git-sha 65251dfb (pre-migration-0056) and blew up with `bigint = text`
# when they ran against the new schema. Every job that shares the api image is
# listed EXPLICITLY here. Add new jobs to this list the moment they're created.
# ── MATCHED-ERA JOBS REMOVED (raw-trace pivot, 2026-07-29) ───────────────────
# The community heatmap is now built from RAW GPS traces read straight out of
# `activities`; the OSM substrate (osm_road_edges /
# osm_ways / heat_edges_agg) was DROPPED (migration 0072 drops the rest of the
# matched-era tables). Seven jobs that ONLY ever operated on
# that now-dead substrate were removed from this sync list — they are permanently
# defunct and re-syncing their images every deploy was pure waste:
#   import-osm, group-edges-osm, rebuild-heatmap, rebuild-heat-agg,
#   verify-heat-agg, migrate-edge-clustering, recompute-elevation-gain.
# The three Strava API sync jobs (import-strava, strava-subscribe,
# resync-strava) left this list with the Strava live-sync removal: their
# entrypoints no longer exist in the image. The Cloud Run Job resources are
# orphaned until deleted by hand (docs/prod-deploy.md).
# What remains below are the LIVE jobs of the raw pipeline.
JOBS=(
  "common-trails-build-pmtiles-${ENV}"          # heatmap-display.pmtiles from RAW activities (raw-trace pivot)
  "common-trails-ingest-pending-archives-${ENV}" # drain uploaded archives (signed-URL flow) → manual_upload activities
  "common-trails-resync-reminder-${ENV}"        # daily: the reminder emails that are due (archive, first upload, yearly re-sync), then the erasure of expired login links and of routes deleted over 30 days ago, and the private map files left out of date
)

# ── The COMPLETE, authoritative non-secret env set ───────────────────────────
# Written to a YAML and applied with `--env-vars-file` (full replace). Anything
# NOT here is removed from the service — that is the point. Secrets are applied
# separately via `--set-secrets` (also authoritative). Keep this in lockstep
# with the api `containers.env` block in infra/terraform/main.tf.
ENV_FILE="$(mktemp)"  # gcloud --env-vars-file parses by content, not extension
trap 'rm -f "$ENV_FILE"' EXIT
# ── EXACTLY the live-good revision 00395 env set (verified via `describe`) ────
# Literal vars below + the secrets (SECRETS, further down) = the whole env.
# (History since the rev 00395 baseline: −the Strava API sync vars and secrets
# when that feature was removed; +EMAIL_FROM +RESEND_API_KEY were added
# for the email-login feature — passwordless magic-link auth;
# +INGEST_ARCHIVES_JOB_NAME for the event-driven archive-drain trigger;
# +BUILD_PMTILES_JOB_NAME for the event-driven post-drain heatmap rebuild;
# +MAX_ARCHIVE_BYTES to admit real GB-scale Strava archives;
# −HEATMAP_DISPLAY_SOURCE −HEATMAP_KEEP_GRID_FALLBACK −HEATMAP_GRID_FALLBACK_MIN_UC
# −OVERPASS_ENABLED −CLOUD_TASKS_QUEUE −INTERNAL_HEAT_HANDLER_URL when the
# matched pipeline's code was deleted: nothing reads them any more.) Do not
# add/remove without re-verifying against live.
cat >"$ENV_FILE" <<YAML
TEST_MODE: "false"
# Legacy K floor. No longer filters the render (HEATMAP_MIN_USERS does): it is
# the value /export advertises as k_anonymity. Live is 1.
HEATMAP_K_ANONYMITY: "1"
# ── RAW-TRACE display ────────────────────────────────────────────────────────
# The community heatmap renders precise RAW GPS traces (manual_upload only),
# read by build_pmtiles straight from 'activities'. Privacy = endpoint masking
# + a distinct-user floor. See docs/raw-trace-cutover-runbook.md + the
# 'heatmap' skill.
#   • MIN_USERS=1          — show every trace incl. solo (K=1 beta; flip to 2
#                            at ~50 users — the "K=2 later" promise in one var).
#   • TRACE_MASK_METERS=200— trim home/work off both physical ends.
#   • RAW_BBOX (Europe)    — region clip that drops WHOLLY-corrupt traces (prod
#                            had two 8-point mid-Atlantic GPS spikes raw would
#                            draw verbatim; the embedded-spike median guard runs
#                            always-on). Widen/append if riding outside Europe.
HEATMAP_MIN_USERS: "1"
TRACE_MASK_METERS: "200"
HEATMAP_RAW_BBOX: "-12;34;32;62"
# Publish the raster XYZ pyramids (raster-bike/ + raster-<sport>/{z}/{x}/{y}.png + tiles.json)
# to the public heatmap bucket on every build so gpx.studio / VisuGPX can add the
# heatmap as a custom overlay ("calque") via one URL. Read by build_pmtiles.main,
# which runs only as the build-pmtiles job: the job's own env (job_env_for) is
# what counts. The services copy below is inert since /internal/artefacts/rebuild
# stopped building in-process (kept: harmless). z6-14, ~95k tiles of ~1 KB;
# an unchanged tile is not re-uploaded.
HEATMAP_RASTER_PYRAMID: "true"
DATA_DIR: "/app/data"
# User-facing origin — links in emails / post-login redirects default to
# localhost:3787 without it (config.py).
FRONTEND_URL: "${PUBLIC_URL}"
# Cloud Run Job dispatch (run_jobs.py reads GCP_PROJECT/GCP_REGION).
GCP_PROJECT: "${PROJECT}"
GCP_REGION: "${REGION}"
# ── Cloud Tasks queues + their /internal handler URLs (the wiring that got
#    DROPPED twice by hand-typed deploys). Queue names match the
#    google_cloud_tasks_queue resources; handler URLs are OIDC-audience-bound
#    to the .run.app origin — see the RUN_URL / WORKER_RUN_URL note above.
#    ── MICROSERVICE SPLIT ── the HEAVY handlers point at WORKER_RUN_URL:
#    Cloud Tasks signs 'audience = <this url>' and POSTs to it → the WORKER
#    (2Gi) fires the build-pmtiles job (artefact) or builds the per-user
#    PMTiles (my-heatmap), and
#    the WORKER verifies the same audience against this same env var. The web
#    (512Mi) only ENQUEUES (reads these vars to set the audience), never runs
#    the heavy work.
CLOUD_TASKS_LOCATION: "${REGION}"
CLOUD_TASKS_INVOKER_SA: "${TASKS_INVOKER_SA}"
CLOUD_TASKS_ARTEFACT_QUEUE: "common-trails-artefact-rebuild-${ENV}"
INTERNAL_ARTEFACT_HANDLER_URL: "${WORKER_RUN_URL}/internal/artefacts/rebuild"
# Per-user private "Ma heatmap" rebuilds reuse the artefact-rebuild queue (no
# new queue to create) with their own handler on the WORKER (tippecanoe).
INTERNAL_MY_HEATMAP_HANDLER_URL: "${WORKER_RUN_URL}/internal/my-heatmap/rebuild"
MY_HEATMAP_BUCKET: "${MY_HEATMAP_BUCKET_NAME}"
MY_HEATMAP_FILES_ENABLED: "${MY_HEATMAP_FILES_ENABLED}"
MY_HEATMAP_FILES_USERS: "${MY_HEATMAP_FILES_USERS}"
# Public heatmap bucket (the build-pmtiles JOB publishes there with its own
# copy, job_env_for) + canonical /export/heatmap redirect. BOTH point at the
# SAME bucket on live — /export/heatmap serves here, and my_heatmap_files
# refuses a MY_HEATMAP_BUCKET equal to either (a public bucket).
HEATMAP_GCS_BUCKET: "${HEATMAP_GCS_BUCKET}"
HEATMAP_ARTEFACTS_BUCKET: "${HEATMAP_GCS_BUCKET}"
# Public base URL under which the community heatmap artefacts are SERVED (single
# source of truth, read by build_pmtiles._public_base_url + email._heatmap_public_base_url).
# The web service itself relays the common-trails-heatmap-${ENV} bucket on this
# first-party path (app/api/public_tiles.py — it replaced the paid tiles load
# balancer; first-party because ad blockers / Firefox block storage.googleapis.com).
# On the SERVICES it makes email.py's "calque" URL; the freshness pointer's
# latest_url / raster tiles.json are set by the build-pmtiles JOB, which carries the
# same var (job_env_for). Unset → default is the direct GCS object URL.
HEATMAP_PUBLIC_BASE_URL: "${HEATMAP_PUBLIC_BASE_URL}"
# Legacy calque links (gpx.studio / VisuGPX) use https://tiles.chemins-communs.fr/…:
# that host is mapped to this service and its whole path space is the bucket.
TILES_HOST: "tiles.chemins-communs.fr"
# Destination for user-uploaded Strava archives (signed-URL direct-to-GCS, #455).
# The cold-start importer job streams the .zip from here. Bucket already exists.
UPLOADS_BUCKET: "${PROJECT}-common-trails-uploads-${ENV}"
# Event-driven drain: /imports/strava-archive/complete fires a best-effort
# jobs:run against this Cloud Run Job so an upload is ingested promptly instead
# of waiting for the daily backstop scheduler (run_jobs.trigger_ingest_archives_job).
INGEST_ARCHIVES_JOB_NAME: "common-trails-ingest-pending-archives-${ENV}"
# Event-driven heatmap freshness: after the archive drain ingests >=1 activity
# it fires a best-effort jobs:run against this Cloud Run Job so the static
# heatmap-display.pmtiles on GCS is rebuilt promptly (run_jobs.trigger_build_pmtiles_job).
# NOTE: for the ping to fire the DRAIN JOB (ingest-pending-archives) must ALSO
# carry BUILD_PMTILES_JOB_NAME/GCP_PROJECT/GCP_REGION + run.developer on the
# build-pmtiles job — set out-of-band on that job, not on the web service.
BUILD_PMTILES_JOB_NAME: "common-trails-build-pmtiles-${ENV}"
# Max size of an uploaded Strava archive. Default (512 MB) is too small — a real
# active athlete's export is easily 1 GB+. 2 GB admits those; the drain JOB is
# sized to match (8 Gi memory, MAX_ARCHIVE_BYTES set on the job too — the .zip is
# streamed into its tmpfs). The web only reads the object SIZE metadata (no
# download), so this cap costs the mini web service nothing.
MAX_ARCHIVE_BYTES: "2147483648"
# Passwordless magic-link login — the FROM identity for transactional email
# (Resend). Domain chemins-communs.fr verified in Resend 2026-07-14 (MX +
# SPF on 'send', DKIM at resend._domainkey — see docs/email-auth-dns.md), so
# we send from the real domain and deliver to any recipient. Revert to
# "Chemins Communs <onboarding@resend.dev>" only if the domain is unverified.
EMAIL_FROM: "Chemins Communs <no-reply@chemins-communs.fr>"
# Admin notification when a new account confirms its address (first login).
ADMIN_NOTIFY_EMAIL: "paul@epauler.fr"
# DB connection pool — the code default is 20+10=30 connections PER instance
# (backend/app/db/session.py). With two always-on services (WEB min=1 + WORKER)
# under concurrent beta + ingest load that risks exhausting Cloud SQL
# db-f1-micro's ~22 client-connection ceiling. 5+3=8/instance is the sizing the
# session module itself recommends for prod max_instances>=2 (16 total, leaving
# headroom for the Cloud SQL proxy, admin sessions, and migrations). Applied to
# BOTH services here (they share this env-vars-file).
DB_POOL_SIZE: "5"
DB_MAX_OVERFLOW: "3"
YAML

# Secrets (Secret Manager → env). Authoritative: --set-secrets. Secret ids
# match infra/terraform/main.tf.
SECRETS="JWT_SECRET=JWT_SECRET:latest"
SECRETS="${SECRETS},DATABASE_URL=DATABASE_URL:latest"
# Resend API key for transactional email (magic-link login). Already in Secret
# Manager (version 1). Unset → email.send_email() no-ops (safe, but no login
# email goes out).
SECRETS="${SECRETS},RESEND_API_KEY=RESEND_API_KEY:latest"
# Sentry DSN — error/perf observability (main.py inits sentry_sdk only when set).
# In Secret Manager (2026-08-07). Was previously absent → all capture_exception /
# set_tag across the app were silent no-ops. On the WEB + WORKER services here;
# the drain JOB gets it via job_secrets_for.
SECRETS="${SECRETS},SENTRY_DSN=SENTRY_DSN:latest"

# ── Pre-flight: show account/project + a live env-key DIFF, then confirm ─────
ACTIVE_ACCT="$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null || echo '?')"
CUR_PROJECT="$(gcloud config get-value project 2>/dev/null || echo '?')"

echo "──────────────────────────────────────────────────────────────────────"
echo " Common Trails — PROD deploy (SSOT) — light WEB + heavy WORKER split"
echo "   account : ${ACTIVE_ACCT}   (must be a common-trails deployer, NOT okeiro)"
echo "   project : ${CUR_PROJECT}   (target: ${PROJECT})"
echo "   web     : ${WEB_SERVICE}     512Mi min=1 (warm) @ ${REGION}"
echo "   worker  : ${WORKER_SERVICE}  2Gi   min=0 (scale-to-zero) @ ${REGION}"
echo "   image   : ${IMAGE}   (same image → both services)"
echo "   cloudsql: ${CLOUDSQL_INSTANCE}"
echo "   SA      : ${API_SA}"
echo "──────────────────────────────────────────────────────────────────────"

# Best-effort env-key diff vs each LIVE service — this is what surfaces a drop
# (e.g. live is missing CLOUD_TASKS_ARTEFACT_QUEUE). Non-fatal if the
# describe fails (first deploy / no read access — the worker won't exist on the
# very first split deploy, which is expected).
NEW_KEYS="$(grep -E '^[A-Z0-9_]+:' "$ENV_FILE" | cut -d: -f1 | sort)"
NEW_KEYS="$(printf '%s\n%s\n' "$NEW_KEYS" "$(echo "$SECRETS" | tr ',' '\n' | cut -d= -f1)" | sort -u)"
env_key_diff() {  # $1 = service name
  local svc="$1" live added removed
  if live="$(gcloud run services describe "$svc" --region="$REGION" \
        --format='value(spec.template.spec.containers[0].env[].name)' 2>/dev/null | tr ';' '\n' | tr -d ' ' | sort -u)"; then
    echo "Env-var key diff vs live ${svc}:"
    added="$(comm -23 <(echo "$NEW_KEYS") <(echo "$live") || true)"
    removed="$(comm -13 <(echo "$NEW_KEYS") <(echo "$live") || true)"
    [[ -n "$added" ]]   && echo "$added"   | sed 's/^/   + (adds)   /' || echo "   (no keys added)"
    [[ -n "$removed" ]] && echo "$removed" | sed 's/^/   - (removes) /' || echo "   (no keys removed)"
    echo "   NOTE: '+ adds' that are the Cloud Tasks wiring == the exact drift this script fixes."
  else
    echo "(could not describe ${svc} — skipping its env-key diff; expected if it does not exist yet)"
  fi
}
env_key_diff "$WEB_SERVICE"
env_key_diff "$WORKER_SERVICE"
echo "Full env set to be applied to BOTH services (authoritative):"
grep -E '^[A-Z0-9_]+:' "$ENV_FILE" | sed 's/^/   /'
echo "   + secrets: ${SECRETS}"
echo "──────────────────────────────────────────────────────────────────────"

if [[ "${DEPLOY_YES:-}" != "1" ]]; then
  read -r -p "Apply this deploy to PROD? [y/N] " ans
  [[ "$ans" == "y" || "$ans" == "Y" ]] || { echo "Aborted."; exit 1; }
fi

# ── 0. Assert the uploads bucket CORS (browser → GCS archive upload) ─────────
# The browser uploads archives STRAIGHT to the uploads bucket, cross-origin from
# ${PUBLIC_URL}: chunked PUTs to a GCS RESUMABLE session (Content-Range in,
# Range out on each 308) or, as a fallback, one signed PUT. Without this CORS
# the browser blocks them (or can't read Range → can't resume). It was set once
# by hand (live 2026-11-07: PUT+OPTIONS, header Content-Type; the JSON is a STRICT superset); it is
# now asserted declaratively from the checked-in scripts/uploads-bucket-cors.json
# on every deploy. `--cors-file` REPLACES the bucket's whole CORS list — the
# JSON is the complete SSOT, edit it there. Idempotent.
# Runs BEFORE the services roll so the new frontend never meets an old CORS. If
# the assertion fails (e.g. the deployer lacks storage.buckets.update) the
# deploy does NOT abort: the API is switched to the legacy single signed PUT
# (ARCHIVE_RESUMABLE_UPLOADS=false) so uploads keep working exactly as before.
UPLOADS_BUCKET_NAME="${PROJECT}-common-trails-uploads-${ENV}"
CORS_FILE="$(dirname "${BASH_SOURCE[0]}")/uploads-bucket-cors.json"
echo "[0/3] Asserting CORS on gs://${UPLOADS_BUCKET_NAME} from ${CORS_FILE} ..."
if gcloud storage buckets update "gs://${UPLOADS_BUCKET_NAME}" --project="$PROJECT" --cors-file="$CORS_FILE" >/dev/null 2>&1; then
  echo "   ✓ uploads bucket CORS asserted (resumable archive uploads ON)"
else
  echo "   ✗ uploads bucket CORS update FAILED — falling back to the single signed PUT (ARCHIVE_RESUMABLE_UPLOADS=false)" >&2
  echo 'ARCHIVE_RESUMABLE_UPLOADS: "false"' >> "$ENV_FILE"
fi

# ── 0b. Assert the PRIVATE "Ma heatmap" bucket ──────────────────────────────
# Per-user PMTiles of UNMASKED personal traces (docs/ma-heatmap-fichier-prive.md
# §3). Declarative + idempotent, like the CORS assertion above:
#   • create it if missing (region-local, uniform bucket-level access, public
#     access prevention ENFORCED from birth);
#   • re-assert UBLA + public-access-prevention on every deploy (GCS then
#     REFUSES any allUsers / allAuthenticatedUsers binding or object ACL);
#   • grant the runtime SA (web proxies Range reads, worker builds, both
#     delete) objectAdmin on THIS bucket only — no signed URLs, so no
#     signBlob / CORS needed;
#   • FAIL the deploy if prevention is not enforced or a public principal is
#     bound: shipping the feature against a public bucket would publish homes.
# Runs ONLY when MY_HEATMAP_FILES_ENABLED=true (the default). Flag OFF → the
# step is skipped entirely: no bucket or IAM call, prod infra untouched.
# No CDN, no lifecycle rule (the app deletes superseded versions itself), and
# GCS soft delete OFF: a GDPR-deleted (or superseded) file of home-start traces
# must not stay recoverable for the default 7 days.
echo "[0b/3] Asserting private bucket gs://${MY_HEATMAP_BUCKET_NAME} ..."
mh_fail() {  # only reached with the flag ON → abort (never ship against an unverified bucket)
  if [[ "${MY_HEATMAP_FILES_ENABLED}" == "true" ]]; then
    echo "   ✗ $1 — ABORT (MY_HEATMAP_FILES_ENABLED=true)" >&2
    exit 1
  fi
  echo "   ! $1 — continuing: MY_HEATMAP_FILES_ENABLED is off, the bucket is unused" >&2
  return 1
}
assert_my_heatmap_bucket() {
  if ! gcloud storage buckets describe "gs://${MY_HEATMAP_BUCKET_NAME}" --project="$PROJECT" >/dev/null 2>&1; then
    gcloud storage buckets create "gs://${MY_HEATMAP_BUCKET_NAME}" --project="$PROJECT" \
      --location="$REGION" --uniform-bucket-level-access --public-access-prevention --soft-delete-duration=0 \
      || { mh_fail "could not create gs://${MY_HEATMAP_BUCKET_NAME}"; return; }
    echo "   ✓ created (private)"
  fi
  gcloud storage buckets update "gs://${MY_HEATMAP_BUCKET_NAME}" --project="$PROJECT" \
    --uniform-bucket-level-access --public-access-prevention --clear-soft-delete >/dev/null \
    || { mh_fail "could not enforce public-access-prevention on gs://${MY_HEATMAP_BUCKET_NAME}"; return; }
  local pap
  pap="$(gcloud storage buckets describe "gs://${MY_HEATMAP_BUCKET_NAME}" --project="$PROJECT" \
    --format='value(public_access_prevention)' 2>/dev/null)"
  if [[ "$pap" != "enforced" ]]; then
    mh_fail "gs://${MY_HEATMAP_BUCKET_NAME}: public_access_prevention='${pap}' (expected enforced)"; return
  fi
  gcloud storage buckets add-iam-policy-binding "gs://${MY_HEATMAP_BUCKET_NAME}" --project="$PROJECT" \
    --member="serviceAccount:${API_SA}" --role="roles/storage.objectAdmin" >/dev/null \
    || { mh_fail "objectAdmin binding for ${API_SA} FAILED"; return; }
  if gcloud storage buckets get-iam-policy "gs://${MY_HEATMAP_BUCKET_NAME}" --project="$PROJECT" --format=json 2>/dev/null \
      | grep -Eq '"(allUsers|allAuthenticatedUsers)"'; then
    mh_fail "gs://${MY_HEATMAP_BUCKET_NAME} has a PUBLIC IAM member"; return
  fi
  echo "   ✓ private bucket asserted (UBLA, public_access_prevention=enforced, objectAdmin → ${API_SA})"
}
# The JOBS (archive drain after an import, `backfill --enqueue`) schedule the
# per-user rebuild on the worker through Cloud Tasks. They run as JOBS_SA, which
# needs — least privilege, resource-scoped, never project-wide:
#   • roles/cloudtasks.enqueuer ON the artefact-rebuild queue only;
#   • roles/iam.serviceAccountUser ON the tasks-invoker SA only (actAs, to mint
#     the task's OIDC token).
# Without them every enqueue from a job is a 403 swallowed as status=failed
# (2026-11-11: backfill 6/6 failed; the file then only heals at the owner's
# next visit). Idempotent + additive. NON-fatal: the web path self-heals, and
# the deployer may lack setIamPolicy on the SA — then it is a loud warning.
assert_my_heatmap_jobs_enqueue_iam() {
  local queue="common-trails-artefact-rebuild-${ENV}"
  if gcloud tasks queues add-iam-policy-binding "$queue" --project="$PROJECT" --location="$REGION" \
        --member="serviceAccount:${JOBS_SA}" --role="roles/cloudtasks.enqueuer" >/dev/null 2>&1; then
    echo "   ✓ ${JOBS_SA} → roles/cloudtasks.enqueuer on queue ${queue}"
  else
    echo "   ! enqueuer binding for ${JOBS_SA} on ${queue} FAILED — job-side rebuilds will be skipped (self-heal at next visit)" >&2
  fi
  if gcloud iam service-accounts get-iam-policy "$TASKS_INVOKER_SA" --project="$PROJECT" --format=json 2>/dev/null \
      | tr -d ' \n' | grep -Eq "\"members\":\[[^]]*serviceAccount:${JOBS_SA}\"[^]]*\],\"role\":\"roles/iam.serviceAccountUser\""; then
    echo "   ✓ ${JOBS_SA} → roles/iam.serviceAccountUser on ${TASKS_INVOKER_SA} (already bound)"
  elif gcloud iam service-accounts add-iam-policy-binding "$TASKS_INVOKER_SA" --project="$PROJECT" \
        --member="serviceAccount:${JOBS_SA}" --role="roles/iam.serviceAccountUser" >/dev/null 2>&1; then
    echo "   ✓ ${JOBS_SA} → roles/iam.serviceAccountUser on ${TASKS_INVOKER_SA}"
  else
    echo "   ! serviceAccountUser binding for ${JOBS_SA} on ${TASKS_INVOKER_SA} is MISSING and could not be added — job-side rebuilds will be skipped (self-heal at next visit)" >&2
  fi
}
if [[ "${MY_HEATMAP_FILES_ENABLED}" == "true" ]]; then
  assert_my_heatmap_bucket || true
  assert_my_heatmap_jobs_enqueue_iam
else
  # Flag OFF (explicit): ZERO bucket/IAM call — the deploy touches exactly the
  # infra it touched before this feature. The bucket is created/asserted by
  # the first deploy that turns the flag on.
  echo "   – skipped (MY_HEATMAP_FILES_ENABLED=false: feature off, bucket unused)"
fi

# ── Deploy one Cloud Run service ─────────────────────────────────────────────
# Shared knobs across both services (cost-tuned on db-f1-micro): min=0
# (cold-start accepted), max=1
# (the micro tier can't sustain more DB connections), gen2 (required for the GCS
# volume mount), 900s timeout (cold-start GPX upload + heavy worker tasks; the
# old 60s ceiling 504'd — 2026-05-18 incident), same image/env/secrets/SQL/
# volume. The ONLY per-service difference is --memory (arg $2).
#
# Access ($5):
#   • public  — the WEB: --allow-unauthenticated (it IS the site).
#   • private — the WORKER: --no-allow-unauthenticated. Only callers holding
#     roles/run.invoker on it get through Cloud Run's own IAM check, BEFORE our
#     code runs: the tasks-invoker SA (Cloud Tasks, bound in step 2) and the
#     deployer (run.admin, for the CD healthcheck). The app-layer
#     verify_oidc_token (audience + signer) stays as a second lock.
#     Cloud Tasks signs its OIDC token for the FULL handler URL (path included,
#     cloud_tasks.py) — Cloud Run only documents the service URL as a default
#     audience, so those exact handler URLs are declared as CUSTOM AUDIENCES
#     (WORKER_AUDIENCES). Nothing changes in the tokens or in the verifier.
deploy_service() {  # $1 = service name, $2 = memory (e.g. 512Mi | 2Gi), $3 = human label, $4 = min-instances (default 0), $5 = public|private
  local svc="$1" mem="$2" label="$3" min="${4:-0}" access="${5:-public}"
  local access_flags=()
  if [[ "$access" == "private" ]]; then
    access_flags=(--no-allow-unauthenticated "--set-custom-audiences=${WORKER_AUDIENCES}")
  else
    access_flags=(--allow-unauthenticated)
  fi
  echo "→ Deploying ${label} ${svc} (memory=${mem}, ${access}) → ${IMAGE} ..."
  gcloud run deploy "$svc" \
    --project="$PROJECT" \
    --region="$REGION" \
    --image="$IMAGE" \
    --platform=managed \
    --service-account="$API_SA" \
    "${access_flags[@]}" \
    --execution-environment=gen2 \
    --cpu=1 \
    --memory="$mem" \
    --min-instances="${min}" \
    --max-instances=1 \
    --concurrency=10 \
    --cpu-boost \
    --timeout=900 \
    --port=8787 \
    --add-cloudsql-instances="$CLOUDSQL_INSTANCE" \
    --add-volume="name=data-gcs,type=cloud-storage,bucket=${DATA_BUCKET},readonly=true" \
    --add-volume-mount="volume=data-gcs,mount-path=/data" \
    --env-vars-file="$ENV_FILE" \
    --set-secrets="$SECRETS" \
    --startup-probe="httpGet.path=/healthz,httpGet.port=8787,initialDelaySeconds=2,periodSeconds=5,failureThreshold=24" \
    --liveness-probe="httpGet.path=/healthz,httpGet.port=8787,timeoutSeconds=30,periodSeconds=60,failureThreshold=10"
}

# ── 1. Deploy the WEB (public, light 512Mi) service ──────────────────────────
# 512Mi is safe because every heavy in-request path is deferred off the web:
# the PMTiles rebuild runs on the
# WORKER via Cloud Tasks; large archive uploads go direct-to-GCS (signed URL,
# #455) + the cold-start ingest-pending-archives JOB. See the PR audit for the
# residual inline export-build path (a future worker candidate).
echo "[1/3] Deploying WEB service (512Mi) ..."
deploy_service "$WEB_SERVICE" "512Mi" "WEB (public, light)" 1 public  # min=1: warm (kills the ~43s cold-start on a cheap 512Mi instance)

# ── 2. Deploy the WORKER (heavy /internal/*, 2Gi, scale-to-zero) service ─────
# Same image + env; only the memory differs. Cloud Tasks (heat / artefact
# queues) POST here — the INTERNAL_*_HANDLER_URL vars in the env-file
# already point at this service's url, so the OIDC audience matches byte-for-
# byte on both the enqueue (web) and verify (worker) sides.
echo "[2/3] Deploying WORKER service (2Gi, scale-to-zero, private) ..."
# Grant the Cloud Tasks signer run.invoker FIRST (idempotent), so there is no
# window where the worker is private and the queue's tasks are refused. On a
# fresh project the worker does not exist yet: bind right after its creation.
grant_tasks_invoker() {
  gcloud run services add-iam-policy-binding "$WORKER_SERVICE" \
    --project="$PROJECT" --region="$REGION" \
    --member="serviceAccount:${TASKS_INVOKER_SA}" --role="roles/run.invoker" >/dev/null
  echo "   ✓ ${TASKS_INVOKER_SA} → roles/run.invoker on ${WORKER_SERVICE}"
}
if gcloud run services describe "$WORKER_SERVICE" --project="$PROJECT" --region="$REGION" \
     --format="value(metadata.name)" >/dev/null 2>&1; then
  grant_tasks_invoker
fi
deploy_service "$WORKER_SERVICE" "2Gi" "WORKER (heavy /internal/*)" 0 private  # min=0: scale-to-zero (heavy jobs only, no idle cost)
grant_tasks_invoker  # idempotent; the only grant on a freshly created worker
# Belt and braces: no public invoker may remain on the worker. (Policy captured
# first: `gcloud … | grep -q` under pipefail can report a match as a failure.)
worker_policy="$(gcloud run services get-iam-policy "$WORKER_SERVICE" --project="$PROJECT" --region="$REGION" --format=json)"
for public_member in allUsers allAuthenticatedUsers; do
  if grep -q "\"${public_member}\"" <<<"$worker_policy"; then
    gcloud run services remove-iam-policy-binding "$WORKER_SERVICE" \
      --project="$PROJECT" --region="$REGION" \
      --member="$public_member" --role="roles/run.invoker" >/dev/null
  fi
done
worker_policy="$(gcloud run services get-iam-policy "$WORKER_SERVICE" --project="$PROJECT" --region="$REGION" --format=json)"
if grep -qE '"(allUsers|allAuthenticatedUsers)"' <<<"$worker_policy"; then
  echo "   ✗ ${WORKER_SERVICE} is still publicly invokable (allUsers / allAuthenticatedUsers)" >&2
  exit 1
fi
echo "   ✓ ${WORKER_SERVICE} is private (no allUsers invoker)"

# ── Per-job load-bearing env assertion (audit gap #6) ────────────────────────
# A Cloud Run JOB runs the same api image as the services but carries its OWN
# env, set out-of-band → it DRIFTS. The --env-vars-file above only touches the
# two SERVICES, so we assert the env each job actually needs HERE, declaratively,
# with `--update-env-vars` (MERGE — leaves DATABASE_URL & friends untouched).
# NEVER `--set-env-vars` (full replace → wipes the rest, the trap this whole
# script exists to kill). Values MUST match the live env-vars-file block above.
#
# Implemented as a `case` (NOT a `declare -A` associative array) because the
# script's shebang resolves to whatever `env bash` finds — and macOS system
# bash is 3.2, which has no associative arrays. Echoes the comma-separated
# KEY=VALUE list to merge for $1, or empty for a job that carries no app env.
# Per-user "Ma heatmap" rebuild wiring for the jobs that ask for one (same values as
# the env-file; the allow-list uses ';' — ',' is --update-env-vars' separator).
# Empty while the flag is OFF: the jobs' env stays exactly as before.
MY_HEATMAP_JOB_ENV=",GCP_PROJECT=${PROJECT},MY_HEATMAP_FILES_ENABLED=${MY_HEATMAP_FILES_ENABLED},MY_HEATMAP_FILES_USERS=${MY_HEATMAP_FILES_USERS//,/;},MY_HEATMAP_BUCKET=${MY_HEATMAP_BUCKET_NAME},CLOUD_TASKS_ARTEFACT_QUEUE=common-trails-artefact-rebuild-${ENV},CLOUD_TASKS_LOCATION=${REGION},CLOUD_TASKS_INVOKER_SA=${TASKS_INVOKER_SA},INTERNAL_MY_HEATMAP_HANDLER_URL=${WORKER_RUN_URL}/internal/my-heatmap/rebuild"
[[ "${MY_HEATMAP_FILES_ENABLED}" == "true" ]] || MY_HEATMAP_JOB_ENV=""
job_env_for() {
  case "$1" in
    # The archive-drain worker: ingests the archive + fires the post-drain PMTiles
    # rebuild. It needs the uploads bucket to stream the .zip from, GCP
    # project/region for the jobs:run dispatch, the 2 GB archive cap, and the
    # build-pmtiles job name to ping. (DATABASE_URL etc. stay secrets, untouched.)
    "common-trails-ingest-pending-archives-${ENV}")
      # + the raw-display knobs (same values as the service env-file).
      # + EMAIL_FROM: the drain sends the "your traces are on the map" email
      # (render_archive_done_email). Without it, EMAIL_FROM defaults to Resend's
      # onboarding@resend.dev test sender (not our verified domain). The
      # RESEND_API_KEY SECRET is asserted separately in job_secrets_for.
      # + HEATMAP_PUBLIC_BASE_URL (2026-11-07 ops audit P2-1): the same email
      # builds the "calque" tile URL from email._heatmap_public_base_url(); unset
      # on the job, it fell back to storage.googleapis.com (blocked by ad-blockers
      # / Firefox — the very reason tiles.* exists). Same value as the services.
      # + MY_HEATMAP_JOB_ENV: per-user "Ma heatmap" rebuild wiring (empty when the flag is OFF).
      echo "UPLOADS_BUCKET=${PROJECT}-common-trails-uploads-${ENV}${MY_HEATMAP_JOB_ENV},GCP_PROJECT=${PROJECT},GCP_REGION=${REGION},MAX_ARCHIVE_BYTES=2147483648,BUILD_PMTILES_JOB_NAME=common-trails-build-pmtiles-${ENV},HEATMAP_MIN_USERS=1,TRACE_MASK_METERS=200,HEATMAP_RAW_BBOX=-12;34;32;62,EMAIL_FROM=Chemins Communs <no-reply@chemins-communs.fr>,HEATMAP_PUBLIC_BASE_URL=${HEATMAP_PUBLIC_BASE_URL}" ;;
    # The re-sync reminder emailer: EMAIL_FROM so the reminder is sent from our
    # verified domain (not Resend's onboarding sender). RESEND_API_KEY is a
    # SECRET (job_secrets_for).
    # FIRST_UPLOAD_REMINDER: the one email to confirmed accounts without any ride.
    # On since 2026-12-30 (Paul). Once per account, 50 a day at most; "false" stops
    # it. Who is due: run the job with `--dry-run` (docs/prod-deploy.md).
    # + MY_HEATMAP_JOB_ENV: it catches up on the "Ma heatmap" files left out of date.
    "common-trails-resync-reminder-${ENV}")
      echo "EMAIL_FROM=Chemins Communs <no-reply@chemins-communs.fr>,FIRST_UPLOAD_REMINDER=true${MY_HEATMAP_JOB_ENV}" ;;
    # The PMTiles builder MUST carry the raw-display knobs — the env-vars-file
    # above only reaches the SERVICES, and this JOB is what actually writes
    # heatmap-display.pmtiles to GCS. Same values as the service block.
    # + HEATMAP_PUBLIC_BASE_URL: this JOB writes the freshness pointer
    # (latest_url — the URL the client resolves the pmtiles THROUGH) AND the
    # raster tiles.json template. It MUST carry the tiles.* base so both become
    # the first-party CDN domain. The env-vars-file only reaches the SERVICES.
    # + HEATMAP_GCS_BUCKET (2026-11-07 ops audit P2-1): live carries it (set
    # out-of-band) but nothing asserted it. Without it the build SUCCEEDS yet
    # skips the GCS upload + raster pyramid ("HEATMAP_GCS_BUCKET unset →
    # skipping") — a silent no-op heatmap on any job recreate.
    # + HEATMAP_TRACE_NETWORK: false stops building the trace network
    # (itineraries); the heatmap is unaffected.
    "common-trails-build-pmtiles-${ENV}")
      echo "HEATMAP_MIN_USERS=1,TRACE_MASK_METERS=200,HEATMAP_RAW_BBOX=-12;34;32;62,HEATMAP_RASTER_PYRAMID=true,HEATMAP_TRACE_NETWORK=true,HEATMAP_PUBLIC_BASE_URL=${HEATMAP_PUBLIC_BASE_URL},HEATMAP_GCS_BUCKET=${HEATMAP_GCS_BUCKET}" ;;
    *)
      echo "" ;;
  esac
}

# ── Per-job memory assertion (audit gap: job memory was set out-of-band) ──────
# Job memory was only ever set with a one-off `gcloud run jobs update --memory`,
# so a job RECREATE (or any tool that rewrites the job spec) silently reverts it
# to the Cloud Run default. Assert the load-bearing size HERE, declaratively, so
# it is durable across recreates. Echoes the memory string for $1, or empty to
# leave a job at whatever it currently carries. Same `case` (not `declare -A`)
# reason as job_env_for: macOS system bash is 3.2, no associative arrays.
job_memory_for() {
  case "$1" in
    # The archive-drain worker: the ≤2 GB .zip (MAX_ARCHIVE_BYTES) streams into
    # the job's tmpfs = RAM, so it MUST stay large. 8Gi is justified/measured.
    "common-trails-ingest-pending-archives-${ENV}")
      echo "8Gi" ;;
    # The raw-trace PMTiles builder: 8Gi (was 4Gi) since 2026-09-05 — the 4Gi
    # ceiling OOM-killed the prod build (signal 9, execution 22mkq) once a heavy
    # contributor grew the corpus to 17.4k activities: the export child (lattice
    # + parse high-water) + the tmpfs geojsonl intermediates (/tmp = RAM on
    # Cloud Run, ~1.4 GB) + tippecanoe all share one cgroup. Measured green at
    # 8Gi (39-min build, 2026-09-05). ⚠️ This assertion runs on EVERY deploy —
    # lowering it here silently reverts any out-of-band bump and re-breaks the
    # rebuild (exactly how the first 8Gi bump got lost).
    "common-trails-build-pmtiles-${ENV}")
      echo "8Gi" ;;
    # The re-sync reminder emailer: one indexed query + N Resend POSTs, trivial.
    "common-trails-resync-reminder-${ENV}")
      echo "512Mi" ;;
    *)
      echo "" ;;
  esac
}

# ── Per-job timeout assertion ─────────────────────────────────────────────────
# The PMTiles build took 47 to 49 min in December 2026 for a limit of 60, and the
# trace network adds a few: cut short, it would leave the exports, the raster layer
# and the statistics of the previous build. Echoes the duration for $1, or empty.
job_timeout_for() {
  case "$1" in
    "common-trails-build-pmtiles-${ENV}")
      echo "5400s" ;;
    *)
      echo "" ;;
  esac
}

# ── Per-job SECRET assertion (audit gap 2026-08-06) ──────────────────────────
# Jobs get secrets at CREATE via --set-secrets and the sync loop only ever
# touched --image/--memory/--update-env-vars — so a secret NEEDED by a job but
# not set at create is silently absent. The drain job sends the "your traces are
# on the map" email (send_email) but had no RESEND_API_KEY → every send logged
# "RESEND_API_KEY unset" and no mail went out. Assert it here (MERGES with the
# job's existing DATABASE_URL secret; never replaces).
job_secrets_for() {
  case "$1" in
    "common-trails-ingest-pending-archives-${ENV}")
      # RESEND for the "traces on the map" email. SENTRY_DSN: every job reports
      # its crash and its ERROR lines (init_sentry_from_env).
      echo "RESEND_API_KEY=RESEND_API_KEY:latest,SENTRY_DSN=SENTRY_DSN:latest" ;;
    "common-trails-build-pmtiles-${ENV}")
      echo "SENTRY_DSN=SENTRY_DSN:latest" ;;
    # The re-sync reminder emailer sends via Resend → needs the key (else every
    # send logs "RESEND_API_KEY unset" and no mail goes out, like the drain bug).
    "common-trails-resync-reminder-${ENV}")
      echo "RESEND_API_KEY=RESEND_API_KEY:latest,SENTRY_DSN=SENTRY_DSN:latest" ;;
    *)
      echo "" ;;
  esac
}

# ── Per-job scheduler-invoker IAM assertion (2026-11-07 ops audit P0-1) ──────
# Jobs fired by Cloud Scheduler via `POST …/jobs/<job>:run` (oauthToken as
# TASKS_INVOKER_SA) need roles/run.invoker ON THE JOB for that SA — without it
# every scheduled run is PERMISSION_DENIED and nothing alerts (a job that never
# starts never logs). Echoes the member to bind for $1, or empty for a job no
# scheduler fires. `add-iam-policy-binding` is idempotent (re-adding an existing
# binding is a no-op), and it is ADDITIVE: it never removes other bindings
# (e.g. the api/jobs SAs' run.developer used by the event-driven triggers).
#   drain   ← common-trails-drain-archives-daily-prod     (0 3 * * *)
#   build   ← common-trails-rebuild-pmtiles-daily-prod    (0 11 * * 6 Paris — weekly, see §4)
#   reminder← common-trails-resync-reminder-monthly-prod  (0 9 * * * Paris — daily, see §4)
job_scheduler_invoker_for() {
  case "$1" in
    "common-trails-ingest-pending-archives-${ENV}"|"common-trails-build-pmtiles-${ENV}"|"common-trails-resync-reminder-${ENV}")
      echo "serviceAccount:${TASKS_INVOKER_SA}" ;;
    *)
      echo "" ;;
  esac
}

# ── 3. Sync EVERY job image to the same tag + assert its env ─────────────────
echo "[3/3] Syncing Cloud Run Job images to ${IMAGE_TAG} + asserting job env ..."
sync_failures=0
for job in "${JOBS[@]}"; do
  if ! gcloud run jobs describe "$job" --project="$PROJECT" --region="$REGION" >/dev/null 2>&1; then
    echo "   ! ${job}: does not exist yet — SKIPPED (create it, then it'll sync next deploy)"
    continue
  fi
  if gcloud run jobs update "$job" --project="$PROJECT" --region="$REGION" --image="$IMAGE" >/dev/null 2>&1; then
    echo "   ✓ ${job} (image)"
  else
    echo "   ✗ ${job}: image update FAILED" >&2
    sync_failures=$((sync_failures + 1))
  fi
  # Assert the job's memory so a recreate can't silently revert it to the Cloud
  # Run default (--memory only touches the size, never the env or secrets).
  job_mem="$(job_memory_for "$job")"
  if [[ -n "$job_mem" ]]; then
    if gcloud run jobs update "$job" --project="$PROJECT" --region="$REGION" --memory="$job_mem" >/dev/null 2>&1; then
      echo "     ↳ memory asserted: ${job_mem}"
    else
      echo "   ✗ ${job}: memory assertion FAILED (${job_mem})" >&2
      sync_failures=$((sync_failures + 1))
    fi
  fi
  job_timeout="$(job_timeout_for "$job")"
  if [[ -n "$job_timeout" ]]; then
    if gcloud run jobs update "$job" --project="$PROJECT" --region="$REGION" --task-timeout="$job_timeout" >/dev/null 2>&1; then
      echo "     ↳ timeout asserted: ${job_timeout}"
    else
      echo "   ✗ ${job}: timeout assertion FAILED (${job_timeout})" >&2
      sync_failures=$((sync_failures + 1))
    fi
  fi
  # Assert the load-bearing env for jobs that carry it (MERGE, never replace).
  job_env="$(job_env_for "$job")"
  if [[ -n "$job_env" ]]; then
    if gcloud run jobs update "$job" --project="$PROJECT" --region="$REGION" --update-env-vars="$job_env" >/dev/null 2>&1; then
      echo "     ↳ env asserted: ${job_env}"
    else
      echo "   ✗ ${job}: env assertion FAILED (${job_env})" >&2
      sync_failures=$((sync_failures + 1))
    fi
  fi
  # Assert secrets a job NEEDS but wasn't created with (MERGE via --update-secrets,
  # never --set-secrets which would wipe DATABASE_URL). e.g. the drain's RESEND_API_KEY.
  job_secrets="$(job_secrets_for "$job")"
  if [[ -n "$job_secrets" ]]; then
    if gcloud run jobs update "$job" --project="$PROJECT" --region="$REGION" --update-secrets="$job_secrets" >/dev/null 2>&1; then
      echo "     ↳ secrets asserted: ${job_secrets%%=*}"
    else
      echo "   ✗ ${job}: secret assertion FAILED (${job_secrets%%=*})" >&2
      sync_failures=$((sync_failures + 1))
    fi
  fi
  # Assert the scheduler SA can RUN this job (least privilege: run.invoker on
  # the job only). Needs run.jobs.setIamPolicy on the deployer (github-cd
  # has it via project roles/run.admin).
  job_invoker="$(job_scheduler_invoker_for "$job")"
  if [[ -n "$job_invoker" ]]; then
    if gcloud run jobs add-iam-policy-binding "$job" --project="$PROJECT" --region="$REGION" \
          --member="$job_invoker" --role="roles/run.invoker" >/dev/null 2>&1; then
      echo "     ↳ scheduler invoker asserted: ${job_invoker} → roles/run.invoker"
    else
      echo "   ✗ ${job}: scheduler invoker binding FAILED (${job_invoker})" >&2
      sync_failures=$((sync_failures + 1))
    fi
  fi
done

# ── 4. Heatmap rebuild backstop: WEEKLY, not daily (Paul 2026-11-07: cost) ───
# Uploads already ping the build job event-driven (drain → BUILD_PMTILES_JOB_NAME),
# so the scheduler is only a backstop. A full rebuild every day costs too much;
# Saturday 11:00 Paris is enough (daytime, so a failed run is spotted quickly). The resource keeps its historical "-daily-" name
# (renaming = delete + recreate). Idempotent; skipped if it doesn't exist.
assert_schedule() {  # <scheduler> <cron>, Paris time
  if ! gcloud scheduler jobs describe "$1" --project="$PROJECT" --location="$REGION" >/dev/null 2>&1; then
    echo "   ! scheduler $1: does not exist — SKIPPED"
  elif gcloud scheduler jobs update http "$1" --project="$PROJECT" --location="$REGION" \
        --schedule="$2" --time-zone="Europe/Paris" >/dev/null 2>&1; then
    echo "   ✓ scheduler $1: schedule asserted → $2"
  else
    echo "   ✗ scheduler $1: schedule update FAILED" >&2
    sync_failures=$((sync_failures + 1))
  fi
}
assert_schedule "common-trails-rebuild-pmtiles-daily-prod" "0 11 * * 6"
# Reminder emails: DAILY (historical "-monthly-" name kept, same reason). The date
# promised by the "remind me in 3 days" button depends on it; nobody gets more
# emails for it, each reminder is stamped on the account.
assert_schedule "common-trails-resync-reminder-monthly-prod" "0 9 * * *"

echo "──────────────────────────────────────────────────────────────────────"
if [[ "$sync_failures" -gt 0 ]]; then
  echo "DEPLOY DONE with ${sync_failures} job-sync failure(s) — investigate above." >&2
  exit 1
fi
echo "DEPLOY COMPLETE — ${WEB_SERVICE} (512Mi) + ${WORKER_SERVICE} (2Gi) + all jobs on ${IMAGE_TAG}."
echo "Verify web:    curl -fsS ${PUBLIC_URL}/healthz            (expect 200)"
echo "Verify worker: curl -s -o /dev/null -w '%{http_code}' ${WORKER_RUN_URL}/readyz   (expect 403 — the worker is PRIVATE)"
echo
echo "OIDC audience: the task's OIDC audience is set per-task by the WEB from"
echo "  INTERNAL_*_HANDLER_URL (the WORKER url), the WORKER's Cloud Run IAM accepts"
echo "  it as a custom audience (WORKER_AUDIENCES), and the app verifies it against"
echo "  the SAME env var. The tasks-invoker SA holds run.invoker on the WORKER and"
echo "  on the scheduled JOBS (both asserted above)."
echo "  Post-deploy end-to-end check: docs/prod-deploy.md §8 'Microservice split'."
