"""File import API — supports .gpx, .fit, .tcx (gzipped or not) and .zip of them.

POST /imports/files — multipart upload with sport + contribute_heatmap.
Activities are stored immediately; the community map (static PMTiles) is
rebuilt out-of-band — ONE debounced rebuild request per upload burst
(the batch-end build-pmtiles job trigger), nothing in TEST_MODE.
"""
import logging
import os
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.api.auth import AuthenticatedUser, get_current_user, get_uploading_user
from app.config import VALID_SPORTS
from app.rate_limit import limiter, user_or_ip_key
from app.services import gpx as gpx_service
from app.services import ingest as ingest_service
from app.services import trace_files
from app.services.activity_deletion import delete_raw_files_if_activity_gone
from app.services.archive_intake import MAX_CONSENT_TEXT_CHARS, MAX_LOCALE_CHARS
from app.services.gpx_archive import archive_bundle, archive_gpx
from app.services.provenance import COMMUNITY_SOURCE
from app.services.run_jobs import trigger_ingest_archives_job
from app.services.strava_utils import resolve_sport_cascade, resolve_sport_cascade_with_default
from app.services.tcx_parser import SKIP_PLANNED, SKIP_SEVERAL

router = APIRouter(tags=["imports"])
log = logging.getLogger(__name__)

MAX_FILE_SIZE = int(os.environ.get("MAX_IMPORT_FILE_SIZE", str(50 * 1024 * 1024)))  # 50 MB

# Per-USER upload throttle (keyed by the session user, not the IP — an abuser
# can't dodge it by rotating IPs). Each accepted upload costs a parse + DB
# write, so this bounds the per-user cost of loop-uploading;
# the EXPENSIVE PMTiles rebuild is throttled separately (debounced), so this
# limit only needs to catch a runaway loop, not gate normal batches. The
# default is deliberately WELL ABOVE a realistic loose-file batch: the frontend
# ContributionDropzone loops ONE POST per loose file (multiple + drag-drop), so
# a user dropping a whole unzipped Garmin/Komoot/Strava folder of GPX/FIT can
# legitimately fire >100 requests — a 20/h default would false-429 that core
# path. 200/h/user still stops abuse. slowapi scopes limits PER ENDPOINT, so
# /imports/files and /gpx/upload each get their own independent 200/h bucket.
# Env-overridable via UPLOAD_RATE_LIMIT (slowapi syntax); read via a callable so
# the override takes effect at runtime (slowapi evaluates the provider per req).
def _upload_rate_limit() -> str:
    return os.environ.get("UPLOAD_RATE_LIMIT", "200/hour")

# Per-user quotas on the signed-URL archive flow (HIGH 3). Each /init mints a
# signed PUT URL + a PendingArchive row; without a cap a user can spam /init to
# create unbounded pending rows / drain-job triggers. Env-overridable.
MAX_OPEN_ARCHIVES_PER_USER = int(os.environ.get("MAX_OPEN_ARCHIVES_PER_USER", "5"))
MAX_ARCHIVE_INITS_PER_DAY = int(os.environ.get("MAX_ARCHIVE_INITS_PER_DAY", "20"))


# Parser ``skip_code`` → reason code, when it is not a matter of sport.
_SKIP_REASONS = {SKIP_PLANNED: "planned_route", SKIP_SEVERAL: "several_activities"}


class ImportReason(BaseModel):
    """Why one file (or zip member) was not imported — a stable CODE the UI
    translates, next to the free-text ``errors`` kept for older clients.

    ``duplicate`` | ``out_of_scope`` | ``unknown_sport`` | ``no_track`` |
    ``planned_route`` | ``several_activities`` (skipped) ·
    ``unreadable`` | ``too_dense`` | ``server_error`` (failed)."""
    file: str
    code: str


class ImportResult(BaseModel):
    imported: int
    skipped: int
    failed: int
    errors: list[str]
    reasons: list[ImportReason] = []
    activity_ids: list[str]
    heatmap_status: str  # "queued" | "inline" | "skipped" | "done"
    # ODbL contribution-consent audit row backing THIS upload (gap #7).
    # None when the caller sent no consent fields (backward compat).
    consent_id: str | None = None


class ArchiveInitRequest(BaseModel):
    """Body of ``POST /imports/strava-archive/init``. No file — the archive
    is PUT straight to the bucket via the returned signed URL."""
    # Sent ONLY when the user explicitly picked a sport (never a default).
    # Last-resort fallback for members with no activities.csv row and no
    # FIT/GPX sport of their own; absent → such members are skipped.
    sport: str | None = None
    consent: bool = False
    consent_version: str
    # Bounded (422 above): stored verbatim in the consent audit row.
    consent_text: str = Field(max_length=MAX_CONSENT_TEXT_CHARS)
    locale: str | None = Field(default=None, max_length=MAX_LOCALE_CHARS)
    filename: str | None = None  # informational (original .zip name)
    # Declared .zip size in bytes. Over MAX_ARCHIVE_BYTES → 413 right here,
    # before any upload. On the gcs backend it also unlocks the RESUMABLE mode:
    # the session binds this exact total. Absent (older client) → signed PUT.
    size: int | None = Field(default=None, ge=0)
    # Resumable → single-PUT fallback: re-issue THIS still-'awaiting_upload'
    # archive (same row, key and consent) instead of creating a second one.
    reuse_archive_id: str | None = None


class ArchiveInitResult(BaseModel):
    """Result of ``init``: everything the browser needs to PUT the .zip
    directly to storage, then call ``complete``."""
    archive_id: str
    consent_id: str
    bucket_key: str
    upload_url: str          # signed GCS URL (gcs) or backend path (local)
    upload_method: str       # "PUT"
    content_type: str        # required on the PUT (bound into the signature)
    max_bytes: int
    storage_backend: str     # "gcs" | "local" — local ⇒ send the auth header
    # "put" = ONE PUT of the whole .zip to upload_url (local, or gcs fallback);
    # "resumable" = chunked Content-Range PUTs to session_url (GCS session).
    upload_mode: str = "put"
    session_url: str | None = None


class ArchiveCompleteRequest(BaseModel):
    archive_id: str
    key: str  # the bucket_key returned by init (ownership re-checked)


class ArchiveCompleteResult(BaseModel):
    archive_id: str
    status: str  # "uploaded" (or the current status of an in-flight archive)
    # "triggered" (job kicked now) | "scheduled" (daily backstop) |
    # "already" (a retry: the archive was completed before, no new job)
    enqueue: str


# Statuses a repeated /complete answers 202 for (the first call went through).
_ARCHIVE_IN_FLIGHT = frozenset({"uploaded", "processing", "done"})


@router.post("/imports/files", response_model=ImportResult, status_code=202)
@limiter.limit(_upload_rate_limit, key_func=user_or_ip_key)
async def import_files(
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_uploading_user)],
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    # The user's EXPLICIT sport for a loose file (optional: most FIT files
    # carry their own). No default: a file whose own data can't tell its sport
    # and that comes without one is skipped, never filed under a guessed layer. For a .zip
    # it is only a last resort (mixed sports — see the cascade below), and a
    # "road" picked that way leaves the ride flagged ``sport_is_default``.
    sport: str | None = Form(None),
    # The same ``sport`` was picked once for several files (the frontend sends
    # one request per file): a "road" only the pick says stays to be checked.
    sport_for_many: bool = Form(False),
    contribute_heatmap: bool = Form(False),
    consent_version: str | None = Form(None),
    consent_text: str | None = Form(None),
    locale: str | None = Form(None),
    consent_id: str | None = Form(None),
    rebuild_display: bool = Form(True),
) -> ImportResult:
    """Upload and import one activity file (.gpx, .fit, .tcx) or a .zip of them.

    Activities are stored immediately. Heatmap contribution runs
    out-of-band via Cloud Tasks (one task per activity).

    ODbL consent audit trail (gap #7): the loose GPX/FIT path must leave the
    same ``contribution_consents`` record as the archive path. The frontend
    loops one POST per file, so the design is a consent_id ROUND-TRIP —
    ONE row per upload batch, not per file:

    * first request carries ``consent_version`` + ``consent_text`` (+
      ``locale``) → ONE consent row is recorded, its id returned in
      ``ImportResult.consent_id``;
    * subsequent requests carry ``consent_id`` → ownership is re-checked
      and the SAME row is reused (nothing new recorded).

    All fields optional — a bare upload (CLI, older clients) still works and
    simply records no consent (``consent_id=None`` in the response).
    """
    if sport is not None and sport not in VALID_SPORTS:
        raise HTTPException(status_code=422, detail=f"Invalid sport: {sport}")

    # Record/resolve the consent audit row FIRST (mirrors the archive path:
    # the trail must exist even if the subsequent parse/ingest partially
    # fails — consent was given for the batch, not per parsed file). SSOT
    # resolver shared with /gpx/upload — no drift.
    from app.db.session import SessionLocal
    from app.services import archive_intake

    db = SessionLocal()
    try:
        recorded_consent_id = archive_intake.resolve_or_record_consent(
            db,
            user_id=current_user.user_id,
            consent_id=consent_id,
            consent_version=consent_version,
            consent_text=consent_text,
            locale=locale,
        )
    except archive_intake.ConsentError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        db.close()

    # No community write without a consent row (ODbL audit coupling). If the
    # caller asks to contribute but recorded no consent (a bare API call / older
    # client — the real frontend ALWAYS sends consent), ingest the activity as
    # PERSONAL instead of publishing it to the community ODbL layer. Nothing
    # changes for real users; this closes the hole where contribute_heatmap=true
    # published with no consent audit row.
    community_ok = contribute_heatmap and recorded_consent_id is not None
    if contribute_heatmap and not community_ok:
        log.warning(
            "imports/files: contribute_heatmap set without a consent row "
            "(user=%s) — ingesting as PERSONAL, not publishing to the community layer",
            current_user.user_id,
        )

    content = await file.read()
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File too large (max 50 MB)")

    filename = (file.filename or "").lower()
    is_zip = filename.endswith(".zip")
    parsed_list: list[dict] = []
    errors: list[str] = []
    reasons: list[ImportReason] = []
    upload_label = file.filename or "upload"

    def _why(code: str, label: str | None = None) -> None:
        reasons.append(ImportReason(file=label or upload_label, code=code))

    # Dense-coordinate DoS cap — same as /gpx/upload. Applied per parsed
    # item, regardless of source format (single file, or
    # any zip member). Without this cap a 49 MB .gpx with 10M trkpts at
    # /imports/files parses into hundreds of MB of Python tuples. The
    # parsers also bound points / records on the raw bytes BEFORE parsing
    # (TraceTooDenseError); this post-parse check stays as a backstop.
    MAX_COORDS_PER_FILE = gpx_service.MAX_GPX_COORDS

    def _check_coord_cap(parsed: dict, label: str) -> bool:
        """Return True if under cap, else append error and return False."""
        cc = parsed.get("coord_count", 0)
        if cc > MAX_COORDS_PER_FILE:
            errors.append(
                f"{label}: too many coordinates ({cc} > {MAX_COORDS_PER_FILE}); "
                "split or simplify the trace",
            )
            _why("too_dense", label)
            return False
        return True

    # Per-file byte-size cap. The outer MAX_FILE_SIZE (50 MB) bounds the
    # whole upload; this cap matches `/gpx/upload`'s 10 MB so a single
    # trace can't allocate ~hundreds-of-MB of parser state before the
    # coord-cap kicks in post-parse. Same constant the HTTP single-file
    # path uses. ZIP archives have their own per-member cap inside
    # `parse_zip_of_gpx`. Audit 2026-05-29 GPX-S1.2.
    # What is archived below must match its name: a .gz is stored decompressed.
    raw_name = file.filename or "upload.bin"
    extension = trace_files.trace_extension(filename)
    if extension is not None:
        kind = extension[1:].upper()
        if len(content) > gpx_service.MAX_GPX_SIZE:
            raise HTTPException(
                status_code=413,
                detail=f"{kind} file too large ({len(content)} > {gpx_service.MAX_GPX_SIZE} bytes); "
                "split or simplify the trace",
            )
        # Parsers run off the event loop, one slot per process (parse_slot).
        try:
            if filename.endswith(".gz"):
                content = await run_in_threadpool(trace_files.gunzip_bounded, content)
                raw_name = raw_name.strip()[:-len(".gz")]
            parsed = await run_in_threadpool(trace_files.parse_trace, content, filename)
            if _check_coord_cap(parsed, filename):
                parsed_list.append(parsed)
        except ImportError:
            raise HTTPException(status_code=422, detail="FIT file support not installed (pip install fitparse)") from None
        except trace_files.UnzippedTooLargeError as exc:
            raise HTTPException(
                status_code=413, detail=f"{kind} file too large ({exc}); split or simplify the trace",
            ) from exc
        except gpx_service.TraceTooDenseError as exc:
            errors.append(f"{filename}: {exc}")
            _why("too_dense")
        except gpx_service.ParserBusyError as exc:
            raise HTTPException(status_code=503, detail=str(exc), headers={"Retry-After": "10"}) from exc
        except Exception:
            log.info("imports/files: %s parse failed (user=%s)", kind, current_user.user_id, exc_info=True)
            errors.append(f"{kind} parse error: invalid or corrupted file")
            _why("unreadable")

    elif filename.endswith(".zip"):
        try:
            parsed_list_raw = await run_in_threadpool(gpx_service.parse_zip_of_gpx, content)
        except gpx_service.ZipBombError as exc:
            # 413: payload too large / suspicious — caller should split.
            raise HTTPException(status_code=413, detail=str(exc)) from exc
        except gpx_service.ParserBusyError as exc:
            raise HTTPException(status_code=503, detail=str(exc), headers={"Retry-After": "10"}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        for item in parsed_list_raw:
            label = item.get("source_file", "?")
            if "error" in item:
                errors.append(f"{label}: {item['error']}")
                _why("unreadable", label)
                continue
            if _check_coord_cap(item, label):
                parsed_list.append(item)
    else:
        raise HTTPException(status_code=422, detail="Supported formats: .gpx, .fit, .tcx, .zip")

    # In test mode: run synchronously for deterministic test results
    from app.config import TEST_MODE
    sync_mode = TEST_MODE

    imported = 0
    skipped = 0
    failed = 0
    activity_ids: list[str] = []
    created_activity_ids: list[str] = []  # community-eligible → rebuild request

    for parsed in parsed_list:
        try:
            # Skip-out-of-scope short-circuit. `parse_gpx` stamps
            # `skip_reason` when `<trk><type>` is in `GPX_TRACK_TYPE_SKIP`
            # (yoga, swim, ski, treadmill, virtual ride…) AND
            # `parse_zip_of_gpx` stamps `skip_reason` when the matching
            # Strava activities.csv row says the sport is out-of-scope.
            # Either way, drop BEFORE touching the cascade — falling
            # back to the form-supplied sport would pollute the wrong
            # heatmap. See [[feedback_skip_beats_pollute_heatmap]].
            if parsed.get("skip_reason"):
                skipped += 1
                member = parsed.get("source_file") or upload_label
                errors.append(f"{member}: {parsed['skip_reason']}")
                _why(_SKIP_REASONS.get(parsed.get("skip_code", ""), "out_of_scope"), member)
                continue

            # A file without a single position (indoor trainer, watch without
            # GPS) has nothing to put on a map: an activity without geometry
            # would only block a later, complete copy. Same rule as the archive
            # job (``no_geometry``).
            if not parsed.get("geometry_geojson"):
                skipped += 1
                member = parsed.get("source_file") or upload_label
                errors.append(f"{member}: no GPS track")
                _why("no_track", member)
                continue

            # Sport cascade — SSOT `strava_utils.resolve_sport_cascade`
            # (most → least authoritative; a generic "road" is refined by a
            # later gravel/mtb):
            #   1. Strava activities.csv (ZIP only) — the type the user set
            #      on Strava; the original FIT inside the export still says
            #      the device's generic "cycling".
            #   2. FIT sport + sub_sport (parsed["sport"]) / GPX
            #      <trk><type> (parsed["sport_from_gpx"]).
            #   3. The user's explicit choice. For a loose file it may refine
            #      a generic road (FIT "Bike" profile → the user's gravel).
            #      For a ZIP (mixed sports) it is a PURE last resort: only
            #      for members nothing else classifies, never overriding or
            #      refining a CSV / file sport.
            #   Nothing → SKIP (never a default layer).
            own_sources = (
                parsed.get("sport_from_csv"),
                parsed.get("sport"),
                parsed.get("sport_from_gpx"),
            )
            own_sport, own_is_generic = resolve_sport_cascade_with_default(*own_sources)
            if is_zip:
                effective_sport = own_sport or resolve_sport_cascade(sport)
            else:
                effective_sport = resolve_sport_cascade(*own_sources, sport)
            # ``sport_is_default``: road, and the file itself does not say so
            # (CSV "Ride", FIT Bike profile, no type). Picking "road" for ONE
            # file is a real classification; picked once for a zip or a batch
            # it is not, and the rider is asked (same rule as the archive job).
            picked_for_this_file = sport == "road" and not (is_zip or sport_for_many)
            sport_is_default = (
                effective_sport == "road"
                and (own_sport is None or own_is_generic)
                and not picked_for_this_file
            )
            if effective_sport is None:
                skipped += 1
                errors.append(
                    f"{parsed.get('source_file') or file.filename or '?'}: "
                    "sport inconnu — choisissez le sport de cette trace "
                    "(unknown sport: pick one)",
                )
                _why("unknown_sport", parsed.get("source_file"))
                continue

            activity_data = {
                "provider": "file",
                "provider_activity_id": None,
                # User's own uploaded file (folder / ZIP / single GPX) →
                # community-eligible provenance. Feeds the ODbL heatmap.
                "source": COMMUNITY_SOURCE,
                "sport": effective_sport,
                "sport_is_default": sport_is_default,
                "name": parsed.get("name"),
                "geometry_geojson": parsed.get("geometry_geojson"),
                "distance_m": parsed.get("distance_m"),
                "elevation_gain_m": parsed.get("elevation_gain_m"),
                "file_hash": parsed.get("file_hash"),
                "activity_date": parsed.get("activity_date"),
            }
            # Sync ingest offloaded to threadpool so a 1400-file ZIP
            # doesn't block the event loop and starve every other request
            # on this Cloud Run instance. The pool itself is bounded
            # (default 40 threads in starlette) — the bottleneck shifts
            # to the DB pool (5+3 on db-f1-micro) which now has matching
            # short-lived sessions from the recent ingest refactors.
            result = await run_in_threadpool(
                ingest_service.ingest_activity,
                user_id=current_user.user_id,
                activity_data=activity_data,
                contribute_heatmap=community_ok,
            )
            activity_ids.append(result["activity_id"])
            # "promoted" (③): a manual upload that upgraded a pre-existing
            # Strava-API twin to the community layer — counts as imported and
            # needs a community rebuild like a fresh create.
            if result["status"] in ("created", "promoted"):
                imported += 1
                if community_ok:
                    created_activity_ids.append(result["activity_id"])
            else:
                # ``already_exists``: same file hash, or the same ride already
                # there. The most common skip — say so instead of a bare count.
                skipped += 1
                _why("duplicate", parsed.get("source_file"))
        except Exception:
            failed += 1
            # Details (DB / ingest internals) stay in the server logs.
            log.warning("imports/files: ingest failed (user=%s)", current_user.user_id, exc_info=True)
            errors.append(
                f"{parsed.get('source_file') or file.filename or '?'}: import failed (server error)",
            )
            _why("server_error", parsed.get("source_file"))

    # Archive raw upload to uploads bucket (safety net for heatmap rebuild).
    # For single-file uploads, key by the activity_id (one file, one row).
    # For bundles (ZIP), key by content hash via archive_bundle so the
    # archival isn't disconnected from N-1 of the activities the way the
    # previous code was (which used activity_ids[0] only).
    if activity_ids:
        is_bundle = filename.endswith(".zip")
        if is_bundle:
            import hashlib
            bundle_hash = hashlib.sha256(content).hexdigest()
            background_tasks.add_task(
                archive_bundle, current_user.user_id, bundle_hash,
                file.filename or "upload.zip", content,
            )
        else:
            background_tasks.add_task(
                archive_gpx, current_user.user_id, activity_ids[0],
                raw_name, content,
            )
            background_tasks.add_task(
                delete_raw_files_if_activity_gone, current_user.user_id, activity_ids[0],
            )

    # ONE community rebuild per batch: the batch-end trigger below. No
    # per-file ``artefact-rebuild`` Cloud Task on top of it — that task now
    # runs the build-pmtiles JOB too, so both would launch two full 8 GiB
    # builds for every contribution. In dev / TEST_MODE ``ingest_activity``
    # already ran inline; we report ``done``. A non-final file of a batch
    # reports ``deferred`` (its batch's last file asks for the rebuild).
    heatmap_status = "skipped"
    if sync_mode:
        if created_activity_ids:
            heatmap_status = "done"
    elif created_activity_ids and not rebuild_display:
        heatmap_status = "deferred"

    # Event-driven display refresh (best-effort). Without this, a loose GPX/FIT
    # contribution ingests into ``activities`` but never reaches the static
    # ``heatmap-display.pmtiles`` on GCS until an unrelated rebuild — the
    # contributor uploads, consents, and sees NOTHING on the map (the exact gap
    # the archive /complete path already closes via trigger_build_pmtiles_job).
    # The frontend loops ONE POST per file and sets ``rebuild_display=True`` only
    # on the LAST file of a batch, so a 20-file drop fires ONE rebuild, not 20.
    # We fire on the batch-end signal ALONE (not on this request's ``imported``
    # count): each request only sees its own file, so gating on a per-request
    # count would MISS a batch whose last file happens to be a duplicate while
    # earlier files created activities. A wasted rebuild on an all-duplicate
    # batch is rare, idempotent, and cheap. Never raises (best-effort); no-ops
    # locally / in TEST_MODE. ⚠️ A missed/failed trigger leaves the display
    # STALE until the next trigger (the ``artefact-rebuild`` task above, a
    # later upload, an archive drain that imports something) or the WEEKLY
    # backstop scheduler (Saturday 11:00 Europe/Paris). The build-pmtiles job
    # runs on db-f1-micro with no tier bump.
    # Debounced (cost control): an abusive user looping tiny uploads must not
    # fire N expensive build-pmtiles JOBS. The FIRST trigger per cooldown
    # window fires; the rest are suppressed — a suppressed trigger delays the
    # rebuild until the next trigger after the cooldown (or the weekly
    # backstop). See run_jobs.build_pmtiles_debounce_ok.
    if rebuild_display:
        trigger = "failed"
        try:
            from app.services.run_jobs import (
                build_pmtiles_debounce_ok,
                trigger_build_pmtiles_job,
            )
            if build_pmtiles_debounce_ok():
                trigger = "queued" if trigger_build_pmtiles_job() else "failed"
            else:
                trigger = "debounced"
                log.info("build-pmtiles trigger debounced (cooldown active)")
        except Exception as exc:  # pragma: no cover - defense in depth
            log.warning("build-pmtiles trigger failed after /imports/files: %s", exc)
        if not sync_mode and created_activity_ids:
            heatmap_status = trigger

        # Batch end: recap email (first contribution / large batch only).
        # Awaited here, not a background task: CPU is only guaranteed while a
        # request is open and this is the batch's last one. Never raises; a
        # batch that does not qualify costs two small queries.
        from app.services.import_recap import send_files_recap

        await run_in_threadpool(
            send_files_recap, current_user.user_id, current_user.email, recorded_consent_id,
        )

    return ImportResult(
        imported=imported,
        skipped=skipped,
        failed=failed,
        errors=errors,
        reasons=reasons,
        activity_ids=activity_ids,
        heatmap_status=heatmap_status,
        consent_id=recorded_consent_id,
    )


def _validate_consent(
    consent: bool, consent_version: str, consent_text: str, sport: str | None,
    locale: str | None = None,
) -> None:
    """Consent + sport gate of the signed-URL archive flow. ``sport`` is
    optional (and only a last resort downstream) for archives."""
    from app.services import archive_intake

    if not consent:
        raise HTTPException(
            status_code=422,
            detail="Consent is required to contribute your archive to the community heatmap.",
        )
    if sport is not None and sport not in VALID_SPORTS:
        raise HTTPException(status_code=422, detail=f"Invalid sport: {sport}")
    if not consent_version.strip() or not consent_text.strip():
        raise HTTPException(status_code=422, detail="Missing consent version/text.")
    try:
        archive_intake.check_consent_fields(consent_text, locale)
    except archive_intake.ConsentError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _reuse_archive_as_put(user_id: str, archive_id: str) -> "ArchiveInitResult | None":
    """Re-issue an EXISTING ``awaiting_upload`` archive as a single-PUT upload
    (same archive_id / bucket_key / consent). ``None`` when the row isn't
    reusable (unknown, not this user's, already uploaded)."""
    import uuid
    from datetime import UTC, datetime

    from app.db.models import PendingArchive
    from app.db.session import SessionLocal
    from app.services import archive_intake

    try:
        uuid.UUID(archive_id)  # junk id → fresh init, never a DB DataError
    except ValueError:
        return None
    db = SessionLocal()
    try:
        row = db.get(PendingArchive, archive_id)
        if (
            row is None
            or row.user_id != user_id
            or row.status != "awaiting_upload"
            or not archive_intake.owns_key(user_id, row.bucket_key)
        ):
            return None
        backend, bucket_key, consent_id = row.storage_backend, row.bucket_key, row.consent_id
        row.updated_at = datetime.now(UTC)  # fresh lease vs the awaiting_upload reaper
        db.add(row)
        db.commit()
    finally:
        db.close()

    if backend == "gcs":
        try:
            upload_url = archive_intake.generate_signed_put_url(bucket_key)
        except Exception as exc:  # noqa: BLE001 — surface a clear 503, don't 500
            log.error("signed URL generation failed", exc_info=True)
            raise HTTPException(
                status_code=503,
                detail="Upload URL unavailable (storage signer misconfigured).",
            ) from exc
    else:
        upload_url = f"/imports/strava-archive/upload/{archive_id}"
    return ArchiveInitResult(
        archive_id=archive_id,
        consent_id=consent_id or "",
        bucket_key=bucket_key,
        upload_url=upload_url,
        upload_method="PUT",
        content_type=archive_intake.ARCHIVE_CONTENT_TYPE,
        max_bytes=archive_intake.MAX_ARCHIVE_BYTES,
        storage_backend=backend,
        upload_mode="put",
        session_url=None,
    )


def _upload_origin() -> str:
    """Site origin bound into a GCS resumable session (``scheme://host[:port]``
    of FRONTEND_URL — chemins-communs.fr in prod). GCS only answers CORS on the
    session URL for the origin given at creation, so it must be the page the
    browser uploads from, not this API's own host."""
    from urllib.parse import urlparse

    from app.config import FRONTEND_URL

    p = urlparse(FRONTEND_URL)
    return f"{p.scheme}://{p.netloc}"


@router.post("/imports/strava-archive/init", response_model=ArchiveInitResult, status_code=201)
async def init_strava_archive(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    body: ArchiveInitRequest,
) -> ArchiveInitResult:
    """Begin a consented WHOLE-archive upload via a signed direct-to-storage URL.

    Why not POST the .zip? A REAL Strava export is ~70 MB zipped / ~400 MB
    unzipped — it can't route through Cloud Run (~32 MB request cap) and must
    never be buffered on the 512 Mi web instance (the old one-shot multipart
    endpoint is gone for that reason). So the browser PUTs it STRAIGHT to a per-user bucket
    key via the signed URL returned here; the unzip happens later in the 2 Gi
    importer job. Nothing is stored/parsed on THIS request beyond the consent
    row + a tiny ``pending_archives`` bookkeeping row.

    Consent is REQUIRED — no consent → 422, nothing recorded.

    Upload modes: when the client declares ``size`` on the gcs backend, init
    opens a GCS RESUMABLE session bound to that size (``upload_mode=
    "resumable"``, chunked + resumable after a blip or a tab reload); otherwise
    — local dev, an older client, or a session-creation failure — it returns
    the single signed PUT (``upload_mode="put"``). A declared size over
    ``MAX_ARCHIVE_BYTES`` is a 413 before anything is created.

    Per-user quota (HIGH 3, abuse/cost): each ``init`` mints a signed PUT URL
    and creates a ``PendingArchive`` row whose ``/complete`` fires the drain
    JOB, so unbounded ``init`` spam is a cost + storage vector. Reject with 429
    when the caller already has ``MAX_OPEN_ARCHIVES_PER_USER`` archives
    in-flight (not yet drained) OR has called ``init`` more than
    ``MAX_ARCHIVE_INITS_PER_DAY`` times in the last 24 h. Both env-overridable.
    """
    _validate_consent(body.consent, body.consent_version, body.consent_text, body.sport, body.locale)

    from datetime import UTC, datetime, timedelta

    from app.db.models import PendingArchive
    from app.db.session import SessionLocal
    from app.services import archive_intake

    # Declared-size cap BEFORE anything else (quota, consent row, upload
    # session): a too-big export is refused up front, not after GBs of upload.
    # Same SSOT reason as /complete so the client maps it to `too_large`.
    if body.size is not None and body.size > archive_intake.MAX_ARCHIVE_BYTES:
        raise HTTPException(
            status_code=413, detail=archive_intake.too_large_message(body.size),
        )

    # Client-side fallback from a resumable session that never persisted a
    # byte (e.g. the browser can't reach the session URL): REUSE that archive
    # row + its consent row and hand back a single signed PUT for the SAME key
    # — no second pending_archives row left orphaned in 'awaiting_upload'
    # (which would hold a MAX_OPEN_ARCHIVES_PER_USER slot until the 48 h
    # reaper). Only an own, still-'awaiting_upload' row qualifies; anything
    # else falls through to a normal fresh init.
    if body.reuse_archive_id:
        reused = _reuse_archive_as_put(current_user.user_id, body.reuse_archive_id)
        if reused is not None:
            return reused

    # Quota gate FIRST — fail fast before minting a signed URL / recording
    # consent. Open = still consuming a slot (not yet terminal done/failed).
    quota_db = SessionLocal()
    try:
        open_count = (
            quota_db.query(PendingArchive)
            .filter(
                PendingArchive.user_id == current_user.user_id,
                PendingArchive.status.in_(
                    ("awaiting_upload", "uploaded", "processing")
                ),
            )
            .count()
        )
        if open_count >= MAX_OPEN_ARCHIVES_PER_USER:
            raise HTTPException(
                status_code=429,
                detail=(
                    f"Too many archives in progress ({open_count}). Wait for the "
                    "current uploads to finish importing before starting another."
                ),
            )
        day_ago = datetime.now(UTC) - timedelta(days=1)
        day_count = (
            quota_db.query(PendingArchive)
            .filter(
                PendingArchive.user_id == current_user.user_id,
                PendingArchive.created_at >= day_ago,
            )
            .count()
        )
        if day_count >= MAX_ARCHIVE_INITS_PER_DAY:
            raise HTTPException(
                status_code=429,
                detail=(
                    "Daily archive-upload limit reached "
                    f"({MAX_ARCHIVE_INITS_PER_DAY}/day). Try again tomorrow."
                ),
            )
    finally:
        quota_db.close()

    backend, bucket_key = archive_intake.new_archive_key(current_user.user_id)

    # GCS: open the resumable session / mint the signed PUT URL up front (fail
    # fast before we record consent if storage is misconfigured). Local: the URL
    # keys off archive_id, set after the row is created.
    signed_url = ""
    session_url = ""
    if (
        backend == "gcs"
        and archive_intake.RESUMABLE_UPLOADS_ENABLED
        and body.size  # needs the declared total; 0/None → plain PUT
    ):
        try:
            session_url = archive_intake.create_resumable_session(
                bucket_key, body.size, _upload_origin(),
            )
        except Exception:  # noqa: BLE001 — degrade to the single signed PUT
            log.warning("resumable session creation failed; falling back to signed PUT", exc_info=True)
    if backend == "gcs" and not session_url:
        try:
            signed_url = archive_intake.generate_signed_put_url(bucket_key)
        except Exception as exc:  # noqa: BLE001 — surface a clear 503, don't 500
            log.error("signed URL generation failed", exc_info=True)
            raise HTTPException(
                status_code=503,
                detail="Upload URL unavailable (storage signer misconfigured).",
            ) from exc

    db = SessionLocal()
    try:
        consent_id = archive_intake.record_consent(
            db,
            user_id=current_user.user_id,
            consent_version=body.consent_version.strip()[:100],
            consent_text=body.consent_text.strip(),
            locale=(body.locale or None),
            source=archive_intake.ARCHIVE_PROVENANCE,
        )
        row = PendingArchive(
            user_id=current_user.user_id,
            consent_id=consent_id,
            source=archive_intake.ARCHIVE_PROVENANCE,
            storage_backend=backend,
            bucket_key=bucket_key,
            # The user's EXPLICIT pick (the UI sends none otherwise), used by
            # the drain only as a last resort (see _effective_sport). The
            # column is NOT NULL: no pick → the no-hint marker.
            fallback_sport=body.sport or archive_intake.NO_SPORT_HINT,
            contribute_heatmap=True,
            status="awaiting_upload",
        )
        db.add(row)
        db.commit()
        archive_id = row.id
    finally:
        db.close()

    # Local/dev stand-in: the browser PUTs to a backend endpoint (keyed by
    # archive_id) that lands the bytes under ARCHIVE_INTAKE_DIR (mirrors #451's
    # local fallback). Prod uses the direct-to-GCS signed URL.
    if session_url:
        upload_url = session_url
    elif backend == "gcs":
        upload_url = signed_url
    else:
        upload_url = f"/imports/strava-archive/upload/{archive_id}"

    return ArchiveInitResult(
        archive_id=archive_id,
        consent_id=consent_id,
        bucket_key=bucket_key,
        upload_url=upload_url,
        upload_method="PUT",
        content_type=archive_intake.ARCHIVE_CONTENT_TYPE,
        max_bytes=archive_intake.MAX_ARCHIVE_BYTES,
        storage_backend=backend,
        upload_mode="resumable" if session_url else "put",
        session_url=session_url or None,
    )


@router.put("/imports/strava-archive/upload/{archive_id}", status_code=200)
async def upload_strava_archive_local(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    archive_id: str,
    request: Request,
) -> dict:
    """LOCAL/DEV ONLY stand-in for the signed-URL PUT.

    In prod the browser PUTs to GCS directly and this endpoint is never hit.
    Locally there is no bucket, so the browser PUTs the .zip here and we land
    it under ARCHIVE_INTAKE_DIR. Buffering the body on the web is acceptable
    ONLY here because dev has no Cloud Run request cap / 512 Mi limit.
    """
    from app.db.models import PendingArchive
    from app.db.session import SessionLocal
    from app.services import archive_intake

    db = SessionLocal()
    try:
        row = db.get(PendingArchive, archive_id)
        if row is None or row.user_id != current_user.user_id:
            raise HTTPException(status_code=404, detail="Unknown archive.")
        if row.storage_backend != "local":
            raise HTTPException(status_code=400, detail="This archive uses direct-to-storage upload.")
        bucket_key = row.bucket_key
    finally:
        db.close()

    content = await request.body()
    if len(content) > archive_intake.MAX_ARCHIVE_BYTES:
        raise HTTPException(status_code=413, detail="Archive too large.")
    archive_intake.store_archive_local(bucket_key, content)
    return {"stored": len(content)}


# Per-user cap on /complete calls (slowapi, keyed by the session user). A real
# upload completes once; the bound only stops a loop. Env-overridable.
def _complete_rate_limit() -> str:
    return os.environ.get("ARCHIVE_COMPLETE_RATE_LIMIT", "20/hour")


@router.post("/imports/strava-archive/complete", response_model=ArchiveCompleteResult, status_code=202)
@limiter.limit(_complete_rate_limit, key_func=user_or_ip_key)
async def complete_strava_archive(
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    body: ArchiveCompleteRequest,
) -> ArchiveCompleteResult:
    """Finalise a signed-URL upload: verify the object landed + belongs to this
    user, flip the row ``awaiting_upload`` → ``uploaded``, and kick the
    importer to drain it.

    Only that one transition fires the job. Idempotent for a retry (the 202
    got lost on the network, the browser calls again): a row already
    ``uploaded`` / ``processing`` / ``done`` answers 202 with its current
    status and ``enqueue="already"`` — no second job. A ``failed`` row (or a
    missing upload) answers 409.

    The importer is a scale-to-zero 2 Gi Cloud Run JOB, NOT a Cloud Tasks → web
    handler: the unzip of a ~400 MB payload must run on the 2 Gi job, never on
    the 512 Mi web instance. So ``complete`` only marks the row ready then fires
    a best-effort ``jobs:run`` (``enqueue="triggered"``). If the trigger can't
    run (unconfigured / transient failure), ``enqueue`` stays ``"scheduled"``
    and the daily backstop scheduler drains the row.
    """
    from app.db.models import PendingArchive, User
    from app.db.session import SessionLocal
    from app.services import archive_intake

    # Ownership: the key must sit under THIS user's archive-intake prefix.
    if not archive_intake.owns_key(current_user.user_id, body.key):
        raise HTTPException(status_code=403, detail="Key does not belong to you.")

    db = SessionLocal()
    try:
        row = db.get(PendingArchive, body.archive_id)
        if row is None or row.user_id != current_user.user_id:
            raise HTTPException(status_code=404, detail="Unknown archive.")
        if row.bucket_key != body.key:
            raise HTTPException(status_code=400, detail="Key does not match this archive.")
        if row.status in _ARCHIVE_IN_FLIGHT:
            return ArchiveCompleteResult(archive_id=body.archive_id, status=row.status, enqueue="already")
        if row.status != "awaiting_upload":
            raise HTTPException(status_code=409, detail=f"Archive is not awaiting an upload (status: {row.status}).")
        if not archive_intake.archive_exists(row.storage_backend, row.bucket_key):
            raise HTTPException(status_code=409, detail="Upload not found in storage yet.")
        # Size guard (SSOT MAX_ARCHIVE_BYTES). The signed PUT URL binds the
        # content-TYPE but NOT the size, so a user could PUT a multi-GB object.
        # Re-check from storage METADATA (no download) BEFORE flipping to
        # 'uploaded': an oversize object would otherwise be streamed into the
        # 2 Gi importer's tmpfs and OOM the whole drain batch. Reject 413, mark
        # the row 'failed' so it NEVER drains, and free the bucket object.
        size = archive_intake.archive_size(row.storage_backend, row.bucket_key)
        if size is not None and size > archive_intake.MAX_ARCHIVE_BYTES:
            reason = archive_intake.too_large_message(size)
            row.status = "failed"
            row.last_error = reason
            db.add(row)
            db.commit()
            archive_intake.delete_archive(row.storage_backend, row.bucket_key)
            raise HTTPException(status_code=413, detail=reason)
        # Conditional flip: of two concurrent calls only one moves the row
        # (and triggers the job below); the other answers like a retry.
        flipped = (
            db.query(PendingArchive)
            .filter(PendingArchive.id == row.id, PendingArchive.status == "awaiting_upload")
            .update({PendingArchive.status: "uploaded"}, synchronize_session=False)
        )
        if flipped == 1:
            # The archive is here: the reminder to drop it has no object left.
            db.query(User).filter(User.id == current_user.user_id).update(
                {User.archive_reminder_due_at: None}, synchronize_session=False)
        db.commit()
        if flipped != 1:
            db.expire_all()
            current = db.get(PendingArchive, body.archive_id)
            if current is not None and current.status in _ARCHIVE_IN_FLIGHT:
                return ArchiveCompleteResult(archive_id=body.archive_id, status=current.status, enqueue="already")
            raise HTTPException(status_code=409, detail="Archive is not awaiting an upload.")
    finally:
        db.close()

    # Event-driven kick (best-effort): fire the ingest-pending-archives job so
    # the upload is drained promptly. Defense-in-depth try/except on top of the
    # helper's own never-raise contract — a trigger failure must never fail the
    # request; the daily backstop scheduler catches anything missed.
    enqueue = "scheduled"
    try:
        if trigger_ingest_archives_job():
            enqueue = "triggered"
    except Exception as exc:
        log.warning("ingest-archives job trigger failed: %s", exc)

    return ArchiveCompleteResult(archive_id=body.archive_id, status="uploaded", enqueue=enqueue)
