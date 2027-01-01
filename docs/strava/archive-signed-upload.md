# Large-archive upload — signed-URL direct-to-GCS + cold-start importer

> In prod. Makes a REAL export archive contributable (a typical Strava one: ~70 MB
> zipped / ~400 MB unzipped, up to 2 GiB accepted) WITHOUT routing the bytes
> through Cloud Run (~32 MB request cap) or OOMing the 512 Mi web instance.

## Why not a plain POST

Cloud Run caps the request body at ~32 MB, and holding the file would OOM the
512 Mi web instance. **The web instance must never hold the archive bytes.**

## The architecture (browser → GCS direct → importer job)

1. **`POST /imports/strava-archive/init`** — body (JSON):
   `{sport?, consent, consent_version, consent_text, locale?, filename?, size?, reuse_archive_id?}`.
   `sport` is sent only when the user picked one, and is used only for files that
   don't carry theirs. A declared `size` over the limit → 413 before any upload.
   Requires consent (422 if absent); records a `ContributionConsent` audit row
   FIRST; creates ONE `pending_archives` row (`status=awaiting_upload`). Per user:
   5 archives in progress, 20 `init` a day (429 beyond). Returns `201`:
   ```json
   {
     "archive_id": "...", "consent_id": "...",
     "bucket_key": "archive-intake/<user_id>/<uuid>.zip",
     "upload_url": "<V4 signed PUT URL | /imports/strava-archive/upload/<archive_id>>",
     "upload_method": "PUT", "content_type": "application/zip",
     "max_bytes": 2147483648, "storage_backend": "gcs" | "local",
     "upload_mode": "resumable" | "put", "session_url": "..." | null
   }
   ```
2. **Browser sends the `.zip` directly to storage** — to GCS in prod (bypasses
   Cloud Run entirely): in chunks to `session_url` in resumable mode (see CORS
   below), else in one PUT to `upload_url` (`Content-Type: application/zip` is
   bound into the V4 signature). Progress is shown client-side (XHR
   `upload.onprogress`). An upload never completed is given up after 48 h.
3. **`POST /imports/strava-archive/complete`** — body `{archive_id, key}`.
   Verifies the key sits under `archive-intake/<user_id>/` (403 otherwise), that
   it matches the row (400), and that the object exists in the bucket (409 if the
   PUT hasn't landed). Checks the size again (413 + row `failed` + object deleted).
   Flips the row `awaiting_upload` → `uploaded` and starts the importer job.
   Returns `202` `{archive_id, status, enqueue}` with `enqueue` = `triggered` (job
   started), `scheduled` (start failed: the daily scheduler will drain it) or
   `already` (a retry: archive already received, no second job). A `failed` row →
   409. Per-user limit `ARCHIVE_COMPLETE_RATE_LIMIT` (20/hour).
4. **Cold-start importer** `python -m app.jobs.ingest_pending_archives` — for
   each `uploaded` `pending_archives` row (claimed `FOR UPDATE SKIP LOCKED`),
   STREAMS the `.zip` from the bucket to a temp file, opens it with `zipfile`
   (reads one member into memory at a time — the ~400 MB decompressed payload is
   never fully materialised), walks GPX/FIT/TCX members (gzipped or not), and
   ingests each via the existing ingest core tagging `source="manual_upload"`. An
   email tells the user the result. **The unzip + per-member parse happen in the
   job, never on the web.** The `.zip` stays in the bucket after the import
   ([`../privacy-model.md`](../privacy-model.md) §8).

> ⚠️ **Not Cloud Tasks → an `/internal` HTTP handler.** That handler would hold a
> service request during the whole unzip. The trigger MUST be the Cloud Run JOB:
> `jobs:run` fired by `complete`, with a daily Cloud Scheduler as a backstop.

### Other paths
- Loose files (`.gpx`/`.fit`/`.tcx`, gzipped or not) go to `POST /imports/files`,
  50 MB at most each.
- The importer drains BOTH the `pending_archives` (whole-zip) queue AND the legacy
  `pending_archive_files` (per-member) queue.
- Local/dev (no `UPLOADS_BUCKET`): `init` returns a backend upload path; the
  browser PUTs to `PUT /imports/strava-archive/upload/<archive_id>` (auth'd)
  which lands the bytes under `ARCHIVE_INTAKE_DIR`. Buffering on the web is
  acceptable ONLY here (dev has no Cloud Run cap / 512 Mi limit).

## Deploy wiring

`common-trails-ingest-pending-archives-${ENV}` is in the `JOBS` array of
`scripts/deploy-prod.sh` — every `deploy-prod.sh` re-syncs it to the api image and
asserts its env, its secrets and its memory: **8 Gi**, because the `.zip` (2 GiB at
most) lands in the job's `/tmp`, which is RAM. The job itself was created once by
hand; the script updates it, it does not create it.

### Trigger
`complete` starts the job (`trigger_ingest_archives_job`,
`backend/app/services/run_jobs.py`). Backstop: the Cloud Scheduler
`common-trails-drain-archives-daily-prod`, once a day. By hand (a prod
action, only when asked): `gcloud run jobs execute common-trails-ingest-pending-archives-prod
--region=europe-west1 --project=common-trails --account=<prod account>`.

### GCS bucket CORS — REQUIRED for the browser upload
The direct browser→GCS upload is cross-origin; without CORS the browser blocks it.
`scripts/deploy-prod.sh` (step `[0/3]`) asserts `scripts/uploads-bucket-cors.json`
on every deploy (origin `https://chemins-communs.fr`, methods
PUT/OPTIONS/POST/GET, headers `Content-Type`, `Content-Range`, `Range`,
`X-Goog-Resumable`). On failure it deploys with `ARCHIVE_RESUMABLE_UPLOADS=false`
(single signed PUT).

Resumable mode: when the client declares `size`, `init` opens a GCS
resumable session bound to that size and to the site's origin, and returns
`upload_mode: "resumable"` + `session_url`; the browser sends 16 MiB
`Content-Range` chunks, resumes from the 308 `Range` offset after a blip, and
remembers the session in localStorage so re-dropping the same file after a reload
resumes it.

### Signer IAM
`generate_signed_url(version="v4")` needs signing creds. On Cloud Run the runtime
SA signs via the IAM `signBlob` API — grant it
`roles/iam.serviceAccountTokenCreator` **on itself**. Missing → `init` returns
503 (`storage signer misconfigured`), never a 500.

## Env vars
| var | default | purpose |
|---|---|---|
| `UPLOADS_BUCKET` | `""` | GCS bucket for archive objects; unset ⇒ local backend |
| `ARCHIVE_SIGNED_URL_TTL_MIN` | `30` | signed PUT URL TTL (minutes) |
| `ARCHIVE_RESUMABLE_UPLOADS` | `true` | `false` = kill switch → always the single signed PUT (set by deploy-prod.sh if the CORS assertion fails) |
| `MAX_ARCHIVE_UPLOAD_BYTES` (legacy alias `MAX_ARCHIVE_BYTES`) | `512 MiB` (prod: 2 GiB) | sanity ceiling on one archive, mirrored in `frontend/lib/strava-archive-upload.ts` — checked at `init`, re-checked at `/complete` (413 + row `failed` + delete) AND in the job (skip oversize from metadata, no download). Keep `<=` the importer job's tmpfs. |
| `ARCHIVE_INTAKE_DIR` | tmp | local fallback root (dev/tests) |
