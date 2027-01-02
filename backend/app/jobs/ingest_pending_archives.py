"""Paced drain of the ``pending_archive_files`` queue.

A user's uploaded archive is stored member-by-member + enqueued by
:mod:`app.services.archive_intake` WITHOUT any coord parsing (see that
module + migration 0059 for the why). This job absorbs that backlog
PROGRESSIVELY — one member at a time, with a small pause between items —
so a multi-thousand-GPX archive is ingested over time instead of in a
single CPU/RAM spike that would OOM a db-f1-micro.

Same pacing philosophy as the Strava resync/backfill jobs. Each member:

    load raw bytes from per-user storage
      → parse (GPX/FIT, gunzip .gz with a streaming budget)
      → ingest_activity(source="manual_upload", contribute_heatmap=…)
      → mark the queue row done / skipped / failed

Idempotent + concurrency-safe: rows are claimed with
``FOR UPDATE SKIP LOCKED`` so two workers never grab the same member, and
a re-run only picks up rows still ``status='pending'``.

Run: ``python -m app.jobs.ingest_pending_archives [--limit N] [--pace SECS]``

FOLLOW-UP (not in this PR): wire a Cloud Scheduler → Cloud Run Job trigger
so this drains automatically in prod. Until then it is invoked manually /
by the caller in TEST_MODE.
"""
from __future__ import annotations

import argparse
import contextlib
import logging
import os
import time

from sqlalchemy import text as sa_text

from app.sentry_scrub import init_sentry_from_env
from app.services import archive_intake, garmin_connect, trace_files
from app.services import email as email_service
from app.services import gpx as gpx_service
from app.services import ingest as ingest_service
from app.services.gpx_archive import safe_filename
from app.services.run_jobs import trigger_build_pmtiles_job
from app.services.strava_utils import resolve_sport_cascade, resolve_sport_cascade_with_default

log = logging.getLogger(__name__)

# ── DB-gentleness knobs (2026-07-20 incident: ONE archive of a few thousand rides
#    pegged db-f1-micro for ~7 h → Cloud Run 429 → site DOWN) ────────────────

# Inter-member pacing — the drain's f1-micro breathing room. A fixed sleep was
# always a GUESS at the DB's speed: 1.0 s was tuned for the OSM-matching era
# (30 s–3 min of DB work per activity); a member ingest is now a
# light parse + dedup-SELECT + INSERT (measured ~2.5 ms on docker Postgres, more
# on a loaded f1-micro), so any fixed guess is either wasteful (a 16k-member
# Garmin archive spent HOURS asleep) or unsafe on a slow instance.
#
# ADAPTIVE pacing removes the guess: sleep proportional to the PREVIOUS member's
# REAL ingest wall-time (× DRAIN_PACE_RATIO, capped at DRAIN_PACE_MAX_SECONDS), so
# the drain self-throttles to whatever DB it's hitting. ratio 1.0 → sleep ≈ the
# work took → ~50 % DB duty cycle; a fast DB barely pauses, a slow/loaded one
# automatically gets proportionally MORE room.
# An explicit DRAIN_PACE_SECONDS (or a pace_seconds arg) pins a FIXED sleep
# instead — the ops escape hatch and how tests force pace=0.
_DEFAULT_PACE_SECONDS = 0.25   # legacy fixed fallback (only when adaptive is off)
_DEFAULT_PACE_RATIO = 1.0      # adaptive: sleep ≈ last ingest's wall-time
_DEFAULT_PACE_MAX_SECONDS = 1.0  # cap so one slow/stalled ingest can't sleep forever
_DEFAULT_STATEMENT_TIMEOUT_MS = 120_000

# A pending_archives row is claimed (status→'processing') then terminally
# transitioned (done/failed) by every code path EXCEPT a JOB KILL mid-drain
# (task-timeout / OOM / eviction — Cloud Run even reports the execution as
# "succeeded"). Such a row is stranded in 'processing'; the claim query re-picks
# it while attempts < _MAX_DRAIN_ATTEMPTS, but once it's crashed the job that
# many times it used to sit in 'processing' FOREVER — permanently consuming the
# per-user open-archive slot (MAX_OPEN_ARCHIVES_PER_USER) and never emailing the
# owner. The reaper (_reap_stuck_archives) terminally FAILS those rows.
_MAX_DRAIN_ATTEMPTS = int(os.environ.get("MAX_DRAIN_ATTEMPTS", "5"))
_STUCK_PROCESSING_HOURS = int(os.environ.get("ARCHIVE_STUCK_PROCESSING_HOURS", "3"))
# An `/init`'d archive whose browser PUT never happened stays 'awaiting_upload'
# forever: it counts against MAX_OPEN_ARCHIVES_PER_USER (5 abandoned inits and
# the user can never upload again) and the admin requeue 409s it. The reaper
# fails those after this TTL.
_AWAITING_UPLOAD_TTL_HOURS = int(
    os.environ.get("ARCHIVE_AWAITING_UPLOAD_TTL_HOURS", "48")
)

_statement_timeout_registered = False
_statement_timeout_listener = None  # kept for test cleanup (event.remove)


def _drain_pace_seconds() -> float:
    """Legacy FIXED inter-member pacing (``DRAIN_PACE_SECONDS``). Only consulted
    when adaptive pacing is disabled — see ``_resolve_pace_mode``. Kept as the
    fixed fallback + ops escape hatch."""
    try:
        return float(os.environ.get("DRAIN_PACE_SECONDS", _DEFAULT_PACE_SECONDS))
    except ValueError:
        return _DEFAULT_PACE_SECONDS


def _pace_ratio() -> float:
    """Adaptive pace multiplier (``DRAIN_PACE_RATIO``): sleep = last ingest's
    wall-time × ratio. 1.0 → ~50 % DB duty cycle; raise to back off harder on a
    struggling f1-micro, lower to drain faster."""
    try:
        return max(0.0, float(os.environ.get("DRAIN_PACE_RATIO", _DEFAULT_PACE_RATIO)))
    except ValueError:
        return _DEFAULT_PACE_RATIO


def _pace_cap_seconds() -> float:
    """Upper bound on any single adaptive sleep (``DRAIN_PACE_MAX_SECONDS``) so a
    one-off slow/stalled ingest can't translate into a multi-second pause."""
    try:
        return max(0.0, float(os.environ.get("DRAIN_PACE_MAX_SECONDS", _DEFAULT_PACE_MAX_SECONDS)))
    except ValueError:
        return _DEFAULT_PACE_MAX_SECONDS


def _resolve_pace_mode(explicit_pace: float | None) -> tuple[str, float]:
    """Decide FIXED vs ADAPTIVE pacing ONCE per drain run.

    - An explicit ``pace_seconds`` arg, or a set ``DRAIN_PACE_SECONDS`` env, pins
      a FIXED sleep → ``("fixed", seconds)`` (ops escape hatch; tests force 0).
    - Otherwise ADAPTIVE → ``("adaptive", ratio)``: the loop sleeps the previous
      member's real ingest time × ratio (capped), self-tuning to the live DB.
    """
    if explicit_pace is not None:
        return ("fixed", max(0.0, explicit_pace))
    env = os.environ.get("DRAIN_PACE_SECONDS")
    if env is not None and env.strip() != "":
        try:
            return ("fixed", max(0.0, float(env)))
        except ValueError:
            pass
    return ("adaptive", _pace_ratio())


def _next_pace(mode: str, value: float, last_work_s: float | None, cap: float) -> float:
    """The sleep to apply BEFORE the next member. Fixed mode → the pinned value;
    adaptive → ``last_work_s × ratio`` capped (0 for the first member, which has
    no prior measurement)."""
    if mode == "fixed":
        return value
    if last_work_s is None:
        return 0.0
    return min(cap, last_work_s * value)


def _apply_drain_statement_timeout() -> None:
    """Give EVERY connection this drain process opens a Postgres
    ``statement_timeout`` (env ``DRAIN_STATEMENT_TIMEOUT_MS``, default 120 s,
    ``0`` disables) so no single ingest query can camp on the shared DB.

    Registered as an engine ``connect`` listener + ``engine.dispose()`` so
    pre-existing pooled connections are recycled into budgeted ones — this
    covers the sessions ``ingest_activity`` opens internally, not just the
    drain's own. A timed-out statement raises inside the member's ingest and
    the existing per-member error isolation records the row ``failed``.
    Idempotent: registers once per process.
    """
    global _statement_timeout_registered, _statement_timeout_listener
    if _statement_timeout_registered:
        return
    try:
        timeout_ms = int(
            os.environ.get("DRAIN_STATEMENT_TIMEOUT_MS", _DEFAULT_STATEMENT_TIMEOUT_MS)
        )
    except ValueError:
        timeout_ms = _DEFAULT_STATEMENT_TIMEOUT_MS
    if timeout_ms <= 0:
        return

    from sqlalchemy import event

    from app.db.session import engine

    @event.listens_for(engine, "connect")
    def _set_statement_timeout(dbapi_conn, _record):  # noqa: ANN001
        cur = dbapi_conn.cursor()
        try:
            cur.execute(f"SET statement_timeout = {timeout_ms}")
        finally:
            cur.close()

    engine.dispose()
    _statement_timeout_listener = _set_statement_timeout
    _statement_timeout_registered = True
    log.info("drain statement_timeout set to %dms for all DB connections", timeout_ms)


def _ping_pmtiles_rebuild(imported: int, skip_heat_computation: bool) -> bool:
    """After a drain that ingested >=1 activity, fire a single best-effort
    PMTiles rebuild so the new contribution appears on the public heatmap (the
    small ``/imports/files`` path does the equivalent).

    Once per drain batch — NOT per activity — to avoid stampeding the rebuild.
    NEVER raises: the activities are already committed, so a failed ping must
    not fail the drain (the row stays ``done``); the next drain or an unrelated
    rebuild catches up. No-ops when ``skip_heat_computation`` is set (the
    caller opted out of the rebuild — tests / scale runs) or nothing was
    imported. Returns whether a
    build execution was actually requested (truthy ``jobs:run``).
    """
    if skip_heat_computation or imported < 1:
        return False
    try:
        fired = trigger_build_pmtiles_job()
        log.info(
            "pmtiles rebuild ping after drain: fired=%s (imported=%d)",
            fired, imported,
        )
        return bool(fired)
    except Exception:
        log.warning("pmtiles rebuild ping failed after drain", exc_info=True)
        return False


def _pmtiles_reping_seconds() -> float:
    """Minimum gap between two rebuild pings within ONE drain run
    (``DRAIN_PMTILES_REPING_S``, default 1800 s ≈ a full build-pmtiles run).
    Keeps THIS drain run from stacking overlapping builds — the build job has no
    concurrency guard, so two overlapping builds could finish out of order and
    publish the OLDER snapshot last. Per-run only: another drain execution or an
    ``/imports/files`` trigger can still start a build in parallel."""
    try:
        return max(0.0, float(os.environ.get("DRAIN_PMTILES_REPING_S", "1800")))
    except ValueError:
        return 1800.0


class _ArchiveRebuildPinger:
    """Per-ARCHIVE PMTiles rebuild ping for ``drain_pending_archives``.

    Bug (2026-11): the single ping fired only after the WHOLE
    batch (up to 5 archives, possibly hours), while each archive's "done" email
    went out as soon as THAT archive finished — the email arrived long before
    the traces reached the heatmap. Now ``archive_finished`` runs right after
    the archive's last member and BEFORE its terminal email:

    * first contributing archive of the run → ping immediately;
    * a later one → ping again only if the previous ping is older than
      ``_pmtiles_reping_seconds()`` (that build has likely already read the DB),
      otherwise DEFER it (the build in flight may miss this archive);
    * a deferred ping fires as soon as the window expires — ``tick`` is checked
      in the member loop (one ``time.monotonic()``) — and ``batch_finished``
      flushes whatever is still deferred. So no archive waits more than about
      one window + one build for its heatmap update.

    Fire-and-forget like ``_ping_pmtiles_rebuild`` (never raises); no-op when
    heat computation is skipped, the archive imported nothing, or the archive
    does NOT contribute to the heatmap (nothing new to display).
    """

    def __init__(self, skip_heat_computation: bool) -> None:
        self._skip = skip_heat_computation
        self._last_ping: float | None = None
        self._deferred = 0
        # Archives already counted — the done path can fall through to the
        # generic ``except`` (e.g. ``_finish_archive_now`` raising) and call
        # ``archive_finished`` a second time for the same archive.
        self._seen: set[str] = set()
        # A ping that did NOT fire keeps its count deferred; tick() retries it
        # at most once per _PING_RETRY_S, not on every member.
        self._retry_after = 0.0

    _PING_RETRY_S = 60.0

    def _window_open(self, now: float) -> bool:
        return self._last_ping is None or (now - self._last_ping) >= _pmtiles_reping_seconds()

    def _ping(self, imported: int, now: float) -> None:
        # ``_last_ping`` only moves when a build was REALLY requested — a failed
        # or disabled trigger must not open a window during which nothing runs.
        if _ping_pmtiles_rebuild(imported, False):
            self._last_ping = now
            self._deferred = 0
        else:
            self._deferred = imported
            self._retry_after = now + self._PING_RETRY_S

    def archive_finished(
        self, archive_id: str, imported: int, contribute_heatmap: bool = True
    ) -> None:
        if archive_id in self._seen:
            return
        self._seen.add(archive_id)
        if self._skip or imported < 1 or not contribute_heatmap:
            return
        now = time.monotonic()
        if self._window_open(now):
            self._ping(imported + self._deferred, now)
        else:
            self._deferred += imported

    def tick(self) -> None:
        """Fire a deferred ping once the re-ping window has expired."""
        if self._deferred:
            now = time.monotonic()
            if self._window_open(now) and now >= self._retry_after:
                self._ping(self._deferred, now)

    def batch_finished(self) -> None:
        if self._deferred:
            self._ping(self._deferred, time.monotonic())


def decompress_member(raw: bytes, filename: str) -> tuple[bytes, str]:
    """``(bytes, lower_name)`` exactly as the parser sees them: a ``.gz``
    member is gunzipped under the streaming budget and its suffix dropped.
    ``sha256`` of these bytes is the activity's ``file_hash`` (GPX and FIT
    parsers hash their input), which the route-cleanup CLI relies on."""
    low = filename.lower()
    if low.endswith(".gz"):
        raw = trace_files.gunzip_bounded(raw)
        low = low[:-3]
    return raw, low


def _parse_member(raw: bytes, filename: str) -> trace_files.ParsedTrace:
    """Parse one stored member into a parsed-activity dict.

    Decompresses ``.gz`` with the same streaming budget the ZIP parser
    uses (a 10 MB gzip of repeated bytes can expand to ~10 GB otherwise).
    """
    raw, low = decompress_member(raw, filename)
    # Runs in the 8 GiB archive job, one member at a time: no web parse
    # budget here (a 24 h / multi-day ride must import).
    return trace_files.parse_trace(raw, low, bounded=False)


def _effective_sport(
    parsed: dict, csv_sport: str | None, fallback_sport: str | None = None,
) -> str | None:
    """Sport cascade for the archive path (SSOT
    ``strava_utils.resolve_sport_cascade``): activities.csv → FIT
    sport/sub_sport → in-GPX ``<trk><type>`` → the user's explicit pick.

    The CSV ranks first: it is the type the user set (and possibly
    corrected) on Strava, while the original FIT inside a Strava export
    still says the device's generic "cycling". A generic CSV "Ride"
    (road) is still refined by a specific FIT/GPX gravel/mtb.

    ``fallback_sport`` (the sport the user EXPLICITLY picked for the zip —
    the UI sends none otherwise; or a legacy per-member queue row's stored
    sport) is a PURE last resort: used only when no CSV row and no file
    sport resolved, and it never refines a generic road (picking "VTT" for a
    Strava export must not turn every "Ride" into VTT). Nothing → None →
    the caller skips the member; there is no default.
    """
    return _effective_sport_with_default(parsed, csv_sport, fallback_sport)[0]


def _effective_sport_with_default(
    parsed: dict,
    csv_sport: str | None,
    fallback_sport: str | None = None,
    connect: garmin_connect.ConnectActivity | None = None,
) -> tuple[str | None, bool]:
    """``_effective_sport`` + ``is_default``: True when the sport is ``road``
    only because every source was a GENERIC bike ride (CSV "Ride" the name did
    not refine, FIT generic Bike profile, Connect "cycling") — stored as
    ``activities.sport_is_default`` so the rider is asked to classify it.

    The sport picked for the zip is ONE answer for hundreds of mixed rides: a
    "road" nobody else says stays a default (2027-01: a whole history filed as
    confirmed road, MTB rides possibly included, and nothing asked afterwards).
    A picked gravel / mtb / running is taken as is.

    ``connect`` (Garmin "Export all" archive: the member's row of Garmin
    Connect's summary, see :mod:`app.services.garmin_connect`): an EXPLICIT
    Connect type (road_biking, gravel_cycling, mountain_biking, running…) is
    the rider's latest word — re-typed after the ride — so it wins over the
    FIT device profile. A bare Connect "cycling" only joins the cascade AFTER
    the file's own sport (``hint``: generic road, or gravel/mtb from the
    Connect name), so the FIT discipline still decides when it has one."""
    if connect is not None and connect.sport is not None:
        return connect.sport, False
    sport, is_default = resolve_sport_cascade_with_default(
        csv_sport, parsed.get("sport"), parsed.get("sport_from_gpx"),
        connect.hint if connect is not None else None,
    )
    if sport is not None:
        return sport, is_default
    picked = resolve_sport_cascade(fallback_sport)
    return picked, picked == "road"


def _claim_batch(db, limit: int) -> list[dict]:
    """Claim up to ``limit`` pending rows (oldest first), locking them so a
    concurrent worker skips them. Marks them ``processing`` inside the txn.
    """
    rows = db.execute(sa_text("""
        SELECT id, user_id, storage_backend, storage_key, original_filename,
               sport, contribute_heatmap, source
        FROM pending_archive_files
        WHERE status = 'pending'
        ORDER BY created_at
        LIMIT :lim
        FOR UPDATE SKIP LOCKED
    """), {"lim": limit}).mappings().all()
    if rows:
        db.execute(sa_text("""
            UPDATE pending_archive_files
            SET status = 'processing', attempts = attempts + 1, updated_at = now()
            WHERE id = ANY(:ids)
        """), {"ids": [r["id"] for r in rows]})
    db.commit()
    return [dict(r) for r in rows]


# Third slot of an "imported" ``_ingest_member_bytes`` result: the activity has
# no date → personal-only (``provenance.community_eligible_conditions``).
UNDATED = "undated"


def _finish(db, row_id: str, status: str, *, activity_id: str | None = None, error: str | None = None) -> None:
    db.execute(sa_text("""
        UPDATE pending_archive_files
        SET status = :st, activity_id = :aid, last_error = :err, updated_at = now()
        WHERE id = :id
    """), {"st": status, "aid": activity_id, "err": (error or None), "id": row_id})
    db.commit()


def _ingest_member_bytes(
    *,
    user_id: str,
    filename: str,
    raw: bytes,
    resolved_sport: str | None,
    contribute_heatmap: bool,
    source: str | None,
    fallback_sport: str | None = None,
    fallback_date=None,
    stats: dict | None = None,
    connect_index: garmin_connect.ConnectIndex | None = None,
) -> tuple[str, str | None, str | None]:
    """Parse + ingest ONE archive member. Shared by both drains (per-member
    queue AND the whole-archive streaming drain) so provenance stamping +
    the sport cascade + #453 promotion can't drift between the two paths.
    (No ``db`` arg: ``ingest_activity`` opens its own short-lived session.)

    ``fallback_date``: the activities.csv ``Activity Date`` of this member,
    used ONLY when the file itself carries no timestamp (a CSV-listed activity
    is a real ride — a parser gap must not leave it undated, i.e. off the
    public heatmap).

    ``stats``: optional out-param; ``stats["imported_default_sport"]`` is
    incremented when the member created an activity whose sport is only a
    generic default (``sport_is_default``) — one sentence in the done email;
    ``stats["garmin_connect_matched"]`` counts members matched to a Garmin
    Connect summary row.

    ``connect_index``: the archive's Garmin Connect summary
    (:func:`garmin_connect.build_index`), joined on the file's start time. A
    matched row brings the type and name the rider set in Connect (see
    ``_effective_sport_with_default``); no row → exactly the old behaviour.

    Returns ``(outcome, activity_id, error)`` where ``outcome`` is
    ``"imported"`` (``created``/``promoted``) or ``"skipped"``. For an
    ``"imported"`` member the third slot is ``UNDATED`` when the stored
    activity has no date (kept in "Ma heatmap", never public — counted on its
    own line in the done email), else ``None``. Raises on a hard parse/ingest
    error (the caller records it as ``failed``).
    """
    parsed = _parse_member(raw, filename or "member.gpx")
    if parsed.get("skip_reason"):
        return "skipped", None, parsed["skip_reason"]

    # HUSK GUARD: a member that parses but yields ZERO usable coordinates
    # (e.g. a Garmin .fit with no GPS records, a trackless .gpx) must NOT
    # create an activity row — an empty husk renders nothing, camps in the
    # user's activity list, and its file_hash dedup makes a later real
    # re-import impossible. A 2026-08 recovery reported thousands
    # "imported" that were exactly such husks (no geometry, no
    # distance). Skip, never "import".
    if not parsed.get("geometry_geojson"):
        return "skipped", None, "no_geometry"

    connect = None
    if connect_index:
        connect = connect_index.lookup(parsed.get("start_time") or parsed.get("activity_date"))
        if connect is not None and stats is not None:
            stats["garmin_connect_matched"] = stats.get("garmin_connect_matched", 0) + 1
    if connect is not None and connect.skip:
        # Re-typed in Connect as indoor / virtual / swim…: skip beats pollute.
        return "skipped", None, "Garmin Connect activity type is out of scope for the community heatmap"

    # Unknown / ambiguous sport (no CSV row, FIT without a usable
    # sport/sub_sport, GPX typed only "cycling" or untyped) → SKIP. Never a
    # default layer: skip beats pollute.
    sport, sport_is_default = _effective_sport_with_default(
        parsed, resolved_sport, fallback_sport, connect,
    )
    if sport is None:
        return "skipped", None, "sport_unknown"

    activity_data = {
        "provider": "file",
        "provider_activity_id": None,
        "source": source or archive_intake.ARCHIVE_PROVENANCE,
        "sport": sport,
        "sport_is_default": sport_is_default,
        # The name the rider sees in Garmin Connect beats the FIT's "Cycling".
        "name": (connect.name if connect is not None and connect.name else None) or parsed.get("name"),
        "geometry_geojson": parsed.get("geometry_geojson"),
        "distance_m": parsed.get("distance_m"),
        "elevation_gain_m": parsed.get("elevation_gain_m"),
        "file_hash": parsed.get("file_hash"),
        # A file date from a wrong device clock (2030, FIT epoch…) is dropped
        # so the activities.csv date can take over.
        "activity_date": ingest_service.plausible_activity_date(parsed.get("activity_date")) or fallback_date,
    }
    result = ingest_service.ingest_activity(
        user_id=user_id,
        activity_data=activity_data,
        contribute_heatmap=contribute_heatmap,
    )
    # "promoted" (③): a manual-upload member that upgraded a pre-existing
    # Strava-API twin to the community layer — counts as a successful import.
    if result["status"] in ("created", "promoted"):
        if stats is not None and sport_is_default and result["status"] == "created":
            stats["imported_default_sport"] = stats.get("imported_default_sport", 0) + 1
        note = UNDATED if activity_data["activity_date"] is None else None
        return "imported", result["activity_id"], note
    return "skipped", result.get("activity_id"), None


def drain_pending(
    *,
    limit: int = 50,
    pace_seconds: float | None = None,
    skip_heat_computation: bool = False,
) -> dict:
    """Drain up to ``limit`` pending members, one at a time with ADAPTIVE pacing
    between them (sleep ≈ the previous member's real ingest time ×
    ``DRAIN_PACE_RATIO``, capped; a fixed ``pace_seconds`` / ``DRAIN_PACE_SECONDS``
    overrides). Returns a summary dict. Never raises on a single bad member.
    """
    import sentry_sdk

    from app.db.session import SessionLocal

    pace_mode, pace_value = _resolve_pace_mode(pace_seconds)
    pace_cap = _pace_cap_seconds()
    _apply_drain_statement_timeout()

    summary = {"processed": 0, "imported": 0, "skipped": 0, "failed": 0}
    db = SessionLocal()
    try:
        batch = _claim_batch(db, limit)
    finally:
        db.close()

    last_work_s: float | None = None
    for i, row in enumerate(batch):
        # Pace BEFORE this ingest, from the previous member's real cost.
        if i > 0:
            pace = _next_pace(pace_mode, pace_value, last_work_s, pace_cap)
            if pace > 0:
                time.sleep(pace)
        summary["processed"] += 1
        db = SessionLocal()
        _t0 = time.monotonic()
        try:
            raw = archive_intake.load_member(row["storage_backend"], row["storage_key"])
            # CSV sport ranks FIRST, the user's pick ("pick:" prefix) LAST —
            # see archive_intake.split_queued_sport.
            queued_csv, queued_pick = archive_intake.split_queued_sport(row["sport"])
            outcome, activity_id, error = _ingest_member_bytes(
                user_id=row["user_id"],
                filename=row["original_filename"] or "member.gpx",
                raw=raw,
                resolved_sport=queued_csv,
                fallback_sport=queued_pick,
                contribute_heatmap=bool(row["contribute_heatmap"]),
                source=row["source"],
            )
            if outcome == "imported":
                summary["imported"] += 1
                _finish(db, row["id"], "done", activity_id=activity_id)
            else:
                summary["skipped"] += 1
                _finish(db, row["id"], "skipped", activity_id=activity_id, error=error)
        except Exception as exc:
            summary["failed"] += 1
            sentry_sdk.capture_exception(exc)
            log.error("pending archive member %s failed", row.get("id"), exc_info=True)
            try:
                _finish(db, row["id"], "failed", error=str(exc)[:1000])
            except Exception:
                log.warning("could not mark pending row failed", exc_info=True)
        finally:
            db.close()
            last_work_s = time.monotonic() - _t0

    _ping_pmtiles_rebuild(summary["imported"], skip_heat_computation)
    log.info("drain_pending summary: %s", summary)
    return summary


# ── Whole-archive drain (signed-URL upload, migration 0060) ──────────────────


def _reap_stuck_archives(db) -> list[str]:
    """Terminally FAIL pending_archives stranded in 'processing' by a killed
    drain (job timeout/OOM/eviction — no except block ran to transition them)
    once they've exhausted retries. Without this they sit in 'processing'
    forever, permanently consuming the owner's open-archive slot and never
    notifying them. Returns the reaped-from-'processing' archive ids (the
    caller emails those owners — an upload DID happen).

    Also (same sweep) fails ABANDONED 'awaiting_upload' rows older than
    ``ARCHIVE_AWAITING_UPLOAD_TTL_HOURS`` (default 48 h): an `/init`'d archive
    whose browser PUT never completed otherwise camps on the per-user
    MAX_OPEN_ARCHIVES_PER_USER slot forever, and the admin requeue 409s it
    (it's neither failed nor stale-processing). Those ids are deliberately NOT
    returned — no upload ever happened, so no terminal email — and the
    (maybe never-created) bucket object is best-effort deleted.

    Best-effort — never raises (a reap hiccup must not block the drain)."""
    reaped: list[str] = []
    try:
        rows = db.execute(sa_text(f"""
            UPDATE pending_archives
            SET status = 'failed',
                last_error = 'drain exceeded {_MAX_DRAIN_ATTEMPTS} attempts '
                             '(job repeatedly killed/timed out mid-drain — the '
                             'archive is likely too large; split it into smaller .zip)',
                updated_at = now()
            WHERE status = 'processing'
              AND updated_at < now() - interval '{_STUCK_PROCESSING_HOURS} hours'
              AND attempts >= :maxa
            RETURNING id
        """), {"maxa": _MAX_DRAIN_ATTEMPTS}).mappings().all()
        db.commit()
        reaped = [str(r["id"]) for r in rows]
        if reaped:
            log.warning("reaped %d archive(s) stuck in 'processing' → failed: %s",
                        len(reaped), reaped)
    except Exception:  # noqa: BLE001 — reaping must never break the drain
        with contextlib.suppress(Exception):
            db.rollback()
        log.warning("reap of stuck archives failed", exc_info=True)

    # Abandoned 'awaiting_upload' rows — separate try so a hiccup here can't
    # undo/skip the 'processing' reap above (and vice versa).
    try:
        rows = db.execute(sa_text("""
            UPDATE pending_archives
            SET status = 'failed',
                last_error = 'upload never completed within '
                             || :ttl || 'h of init — slot released '
                             '(start a new upload to retry)',
                updated_at = now()
            WHERE status = 'awaiting_upload'
              AND updated_at < now() - make_interval(hours => :ttl)
            RETURNING id, storage_backend, bucket_key
        """), {"ttl": _AWAITING_UPLOAD_TTL_HOURS}).mappings().all()
        db.commit()
        if rows:
            log.warning(
                "reaped %d abandoned 'awaiting_upload' archive(s) → failed "
                "(no upload within %dh; slot released, no email): %s",
                len(rows), _AWAITING_UPLOAD_TTL_HOURS,
                [str(r["id"]) for r in rows],
            )
        for r in rows:
            # The PUT may have partially/fully landed without /complete ever
            # being called — free the object. delete_archive never raises.
            archive_intake.delete_archive(r["storage_backend"], r["bucket_key"])
    except Exception:  # noqa: BLE001 — reaping must never break the drain
        with contextlib.suppress(Exception):
            db.rollback()
        log.warning("reap of abandoned awaiting_upload archives failed", exc_info=True)

    return reaped


def _claim_archives(db, limit: int) -> list[dict]:
    """Claim up to ``limit`` drainable whole-archive rows (oldest first),
    locking them so a concurrent worker skips them. Marks them ``processing``.

    Drainable = ``uploaded`` OR a STALE ``processing`` row (no update for
    3 h): a job killed mid-drain (task-timeout / OOM / eviction) leaves its
    claimed rows stranded in ``processing`` forever — Cloud Run even reports
    the execution as successful on a timeout kill. Re-processing a partially
    drained archive is safe: per-member ``file_hash`` dedup + the #453
    cross-source promotion in ``ingest_activity`` make the re-run idempotent
    (already-ingested members dedup, the rest get their first pass). The
    ``attempts < 5`` guard stops a poison archive (crashes the job every
    time) from looping forever — it stays visibly stuck in ``processing``
    for the admin requeue path instead.
    """
    rows = db.execute(sa_text(f"""
        SELECT id, user_id, storage_backend, bucket_key, fallback_sport,
               contribute_heatmap, source, attempts
        FROM pending_archives
        WHERE status = 'uploaded'
           OR (status = 'processing'
               AND updated_at < now() - interval '{_STUCK_PROCESSING_HOURS} hours'
               AND attempts < :maxa)
        ORDER BY created_at
        LIMIT :lim
        FOR UPDATE SKIP LOCKED
    """), {"lim": limit, "maxa": _MAX_DRAIN_ATTEMPTS}).mappings().all()
    if rows:
        db.execute(sa_text("""
            UPDATE pending_archives
            SET status = 'processing', attempts = attempts + 1, updated_at = now()
            WHERE id = ANY(:ids)
        """), {"ids": [r["id"] for r in rows]})
    db.commit()
    return [dict(r) for r in rows]


def _finish_archive_now(archive_id: str, status: str, counts: dict, error: str | None = None) -> None:
    """``_finish_archive`` with a session opened ONLY for the terminal UPDATE.

    The archive drain used to open one session per archive BEFORE the member
    loop and first touch it here, hours later — the whole multi-hour drain
    pinned an idle connection out of db-f1-micro's tiny pool for one UPDATE.
    """
    from app.db.session import SessionLocal

    db = SessionLocal()
    try:
        _finish_archive(db, archive_id, status, counts, error)
    finally:
        db.close()


def _finish_archive(db, archive_id: str, status: str, counts: dict, error: str | None = None) -> None:
    db.execute(sa_text("""
        UPDATE pending_archives
        SET status = :st, members_total = :total, imported = :imp,
            skipped = :skp, failed = :fail, last_error = :err, updated_at = now()
        WHERE id = :id
    """), {
        "st": status,
        "total": counts.get("members_total", 0),
        "imp": counts.get("imported", 0),
        "skp": counts.get("skipped", 0),
        "fail": counts.get("failed", 0),
        "err": (error or None),
        "id": archive_id,
    })
    db.commit()


def _notify_archive_terminal(
    archive_id: str,
    status: str,
    counts: dict,
    error: str | None = None,
    *,
    contribute_heatmap: bool = True,
) -> None:
    """Email the archive's owner when the whole archive reaches a TERMINAL
    state (``done`` / ``failed``) — the only user feedback after the UI's
    "vos traces seront ajoutées progressivement" promise.

    Best-effort by construction: the row transition is already committed when
    this runs, and NOTHING here may undo it — every failure is swallowed into
    a log line. Skips silently for synthetic ``@strava.local`` addresses
    (Strava-OAuth accounts without a real email) and missing users. Locale
    comes from the consent row recorded at ``/init`` (FR default — the site is
    FR-first; ``pending_archives`` itself has no locale column, on purpose).

    One email per terminal TRANSITION: a requeued archive that finishes again
    sends again — acceptable, each drain completion is fresh news to the user.
    """
    try:
        contact = _archive_owner_contact(archive_id)
        if contact is None:
            return
        to, locale = contact
        if status == "done":
            subject, html = email_service.render_archive_done_email(
                map_view=_archive_map_view(archive_id),
                imported=counts.get("imported", 0),
                skipped=counts.get("skipped", 0),
                skipped_no_sport=counts.get("skipped_no_sport", 0),
                imported_undated=counts.get("imported_undated", 0),
                imported_default_sport=counts.get("imported_default_sport", 0),
                failed=counts.get("failed", 0),
                locale=locale,
                contribute_heatmap=contribute_heatmap,
            )
        else:
            subject, html = email_service.render_archive_failed_email(error, locale=locale)
        email_service.send_email(to, subject, html)
    except Exception:
        log.warning("terminal email for archive %s failed", archive_id, exc_info=True)


def _archive_map_view(archive_id: str) -> email_service.MapView | None:
    """Map view framing what the archive's owner imported since the archive
    was created — where the done email's "see the map" link opens. ``None``
    (bare map link) when there is nothing to frame or the lookup fails."""
    from app.db.session import SessionLocal
    from app.services.import_recap import import_map_view

    try:
        db = SessionLocal()
        try:
            row = db.execute(sa_text(
                "SELECT user_id, created_at FROM pending_archives WHERE id = :id"
            ), {"id": archive_id}).mappings().first()
            if row is None or row["created_at"] is None:
                return None
            return import_map_view(db, row["user_id"], row["created_at"])
        finally:
            db.close()
    except Exception:  # noqa: BLE001 — the link falls back to the bare map
        log.warning("map view for archive %s failed", archive_id, exc_info=True)
        return None


def _archive_owner_contact(archive_id: str) -> tuple[str, str] | None:
    """``(email, locale)`` of the archive's owner, or ``None`` when no email
    must be sent (missing user / synthetic ``@strava.local`` address). SSOT
    for BOTH archive emails (start + terminal) so their recipient rules can't
    drift. Locale comes from the consent row (FR default). May raise — the
    callers are best-effort and swallow."""
    from app.db.session import SessionLocal

    db = SessionLocal()
    try:
        row = db.execute(sa_text("""
            SELECT u.email AS email, cc.locale AS locale
            FROM pending_archives pa
            JOIN users u ON u.id::text = pa.user_id
            LEFT JOIN contribution_consents cc ON cc.id = pa.consent_id
            WHERE pa.id = :id
        """), {"id": archive_id}).mappings().first()
    finally:
        db.close()
    if row is None or not row["email"] or row["email"].endswith("@strava.local"):
        return None
    locale = "en" if (row["locale"] or "fr").lower().startswith("en") else "fr"
    return row["email"], locale


def estimate_archive_seconds(members: int) -> float:
    """Estimated drain wall-time for ``members`` ingestible members
    (per-member cost × count + fixed overhead, both from app.config)."""
    from app.config import (
        ARCHIVE_ESTIMATE_OVERHEAD_SECONDS,
        ARCHIVE_ESTIMATE_SECONDS_PER_MEMBER,
    )

    return ARCHIVE_ESTIMATE_OVERHEAD_SECONDS + max(0, members) * ARCHIVE_ESTIMATE_SECONDS_PER_MEMBER


def _notify_archive_started(arch: dict, zf) -> None:
    """Email the owner when the drain STARTS processing an archive, with an
    estimated duration ("Début de votre import, estimé à environ XX minutes").

    Sent once per archive: only on the FIRST claim (``attempts`` read by
    ``_claim_archives`` BEFORE its increment is 0). A drain killed mid-way and
    re-claimed, or an admin requeue (which never resets ``attempts``), does
    not re-send it. Skipped below ``ARCHIVE_START_EMAIL_MIN_SECONDS`` (a small
    archive is done before the email would be read; the end email suffices).

    Best-effort: never raises, never affects the drain.
    """
    from app.config import ARCHIVE_START_EMAIL_MIN_SECONDS

    if int(arch.get("attempts") or 0) != 0:
        return
    try:
        members = archive_intake.estimate_member_count(zf)
        seconds = estimate_archive_seconds(members)
        if members <= 0 or seconds < ARCHIVE_START_EMAIL_MIN_SECONDS:
            return
        contact = _archive_owner_contact(arch["id"])
        if contact is None:
            return
        to, locale = contact
        subject, html = email_service.render_archive_started_email(
            members=members, estimated_seconds=seconds, locale=locale,
        )
        email_service.send_email(to, subject, html)
    except Exception:  # noqa: BLE001 — a start email must never break the drain
        log.warning("start email for archive %s failed", arch.get("id"), exc_info=True)


def drain_pending_archives(
    *,
    limit: int = 5,
    pace_seconds: float | None = None,
    skip_heat_computation: bool = False,
) -> dict:
    """Drain up to ``limit`` ``uploaded`` whole archives, STREAMING each .zip
    from its bucket and ingesting every ingestible member (GPX / FIT / .gz).

    This is where the unzip + per-member parse happens — in the scale-to-zero
    8 Gi Cloud Run job, NEVER on the 512 Mi web instance. The archive is
    streamed to a temp file (``open_archive_zip``); ``ZipFile`` then reads one
    member into memory at a time, so the ~400 MB decompressed payload is never
    fully materialised.

    Members are ingested in ONE streaming pass, in iteration order. Inter-member pacing is ADAPTIVE by default
    (``_resolve_pace_mode`` / ``_next_pace``): each sleep is the previous member's
    real ingest wall-time × ``DRAIN_PACE_RATIO`` (capped), so the drain self-tunes
    to the live DB — trivial normally (~ms/member), backing off automatically
    on a slow/loaded instance. A fixed ``DRAIN_PACE_SECONDS`` overrides it.

    Idempotent + concurrency-safe: rows are claimed ``FOR UPDATE SKIP LOCKED``,
    and per-member ``file_hash`` dedup (+ the #453 cross-source promotion) in
    ``ingest_activity`` means a re-run of a partially-processed archive
    re-ingests members without creating duplicates.
    """
    import sentry_sdk

    from app.db.session import SessionLocal

    pace_mode, pace_value = _resolve_pace_mode(pace_seconds)
    pace_cap = _pace_cap_seconds()
    _apply_drain_statement_timeout()

    summary = {"archives": 0, "imported": 0, "skipped": 0, "failed": 0, "archives_failed": 0}
    # Self-heal rows a killed prior drain stranded in 'processing' (frees the
    # owner's open-archive slot + emails them) BEFORE claiming this batch.
    reap_db = SessionLocal()
    try:
        for reaped_id in _reap_stuck_archives(reap_db):
            _notify_archive_terminal(
                reaped_id, "failed", {},
                error="archive could not be processed after repeated attempts",
            )
    finally:
        reap_db.close()
    db = SessionLocal()
    try:
        batch = _claim_archives(db, limit)
    finally:
        db.close()

    pinger = _ArchiveRebuildPinger(skip_heat_computation)
    for arch in batch:
        summary["archives"] += 1
        counts = {"members_total": 0, "imported": 0, "skipped": 0, "failed": 0}
        # NO session is opened here: member ingests each use their own
        # short-lived session inside ingest_activity, and the terminal
        # transition opens one just-in-time (_finish_archive_now). The old
        # per-archive session sat IDLE for the whole multi-hour member loop,
        # pinning one of db-f1-micro's few connection slots.
        try:
            # Defense-in-depth size guard (SSOT ``MAX_ARCHIVE_BYTES``). ``/complete``
            # already re-checks size, but a race or a direct-bucket PUT that bypasses
            # ``/complete`` could still leave an oversize object marked ``uploaded``.
            # Check storage METADATA (no download) BEFORE ``open_archive_zip`` streams
            # it into the 2 Gi job's tmpfs — otherwise a multi-GB object OOMs the batch.
            size = archive_intake.archive_size(arch["storage_backend"], arch["bucket_key"])
            if size is not None and size > archive_intake.MAX_ARCHIVE_BYTES:
                raise ValueError(archive_intake.too_large_message(size))
            with archive_intake.open_archive_zip(
                arch["storage_backend"], arch["bucket_key"]
            ) as zf:
                # ONE pass — ingest each member straight from the bytes
                # iter_zip_members already yields (holds only ONE member at a
                # time; ``ZipFile.read`` is lazy).
                # One pass reads each member exactly once. Pace is ADAPTIVE —
                # each sleep is the PREVIOUS member's real ingest time × ratio
                # (capped), so the drain self-tunes to the DB; iter_zip_members
                # enforces the zip-bomb caps.
                # "Début de votre import, estimé à …" — once per archive, when
                # processing actually starts (not at upload: queue time would
                # skew the estimate).
                _notify_archive_started(arch, zf)
                # activities.csv dates, the fallback for a listed activity
                # whose file has no timestamp (best-effort, {} otherwise).
                csv_dates = archive_intake.csv_activity_dates(zf)
                # Garmin "Export all": the type + name the rider set in Garmin
                # Connect, by start time (best-effort, empty otherwise).
                connect_index = garmin_connect.build_index(zf)
                first = True
                ingested = 0
                reported: set[type[Exception]] = set()
                last_work_s: float | None = None
                for name, raw, csv_sport in archive_intake.iter_zip_members(zf):
                    # Deferred rebuild ping of a PREVIOUS archive: fire it as
                    # soon as the re-ping window expires, not at batch end.
                    pinger.tick()
                    counts["members_total"] += 1
                    if csv_sport is archive_intake._OVERSIZE:
                        counts["skipped"] += 1
                        continue
                    if csv_sport is None:
                        # activities.csv marked this out-of-scope (yoga/virtual/…).
                        counts["skipped"] += 1
                        continue
                    # activities.csv sport, or None (no CSV row). The archive's
                    # ``fallback_sport`` (the user's EXPLICIT pick, else the
                    # NO_SPORT_HINT marker) is passed as the LAST resort only —
                    # see _effective_sport. Unknown → the member is skipped.
                    resolved_sport = csv_sport if isinstance(csv_sport, str) else None
                    if not first:
                        pace = _next_pace(pace_mode, pace_value, last_work_s, pace_cap)
                        if pace > 0:
                            time.sleep(pace)
                    first = False
                    ingested += 1
                    # Heartbeat: a real archive is 1000s of members — without
                    # this a long drain is a silent black box and a timeout kill
                    # is indistinguishable from a hang.
                    if ingested % 100 == 0:
                        log.info(
                            "archive %s progress: %d ingested "
                            "(imported=%d skipped=%d failed=%d)",
                            arch["id"], ingested,
                            counts["imported"], counts["skipped"], counts["failed"],
                        )
                    _t0 = time.monotonic()
                    try:
                        outcome, _aid, _err = _ingest_member_bytes(
                            user_id=arch["user_id"],
                            filename=name,
                            raw=raw,
                            resolved_sport=resolved_sport,
                            fallback_sport=arch["fallback_sport"],
                            contribute_heatmap=bool(arch["contribute_heatmap"]),
                            source=arch["source"],
                            fallback_date=csv_dates.get(name),
                            stats=counts,
                            connect_index=connect_index,
                        )
                        counts[outcome] += 1
                        if outcome == "imported" and _err == UNDATED:
                            # Imported (in "Ma heatmap") but undated → never
                            # public; own line in the done email.
                            counts["imported_undated"] = counts.get("imported_undated", 0) + 1
                        if _err == "sport_unknown":
                            # Own line in the done email ("no identifiable
                            # sport — pick one and re-import"), not lumped
                            # with duplicates / out-of-scope.
                            counts["skipped_no_sport"] = counts.get("skipped_no_sport", 0) + 1
                    except Exception as exc:  # noqa: BLE001 — one bad member ≠ fail the archive
                        counts["failed"] += 1
                        # Sentry (an ERROR line goes there too): the first of each kind.
                        # A broken archive holds thousands, and the site shares the quota.
                        new_kind = type(exc) not in reported
                        reported.add(type(exc))
                        if new_kind:
                            sentry_sdk.capture_exception(exc)
                        log.log(logging.ERROR if new_kind else logging.WARNING,
                                "archive %s member %s failed", arch["id"],
                                safe_filename(name, allow_path=True), exc_info=True)
                    finally:
                        last_work_s = time.monotonic() - _t0
                if len(connect_index):
                    log.info(
                        "archive %s: %d member(s) matched a Garmin Connect summary row (of %d)",
                        arch["id"], counts.get("garmin_connect_matched", 0), len(connect_index),
                    )
            # Rebuild ping BEFORE the email: the email promises the heatmap
            # update within ~30 min, so the build must already be requested.
            pinger.archive_finished(arch["id"], counts["imported"], bool(arch["contribute_heatmap"]))
            _finish_archive_now(arch["id"], "done", counts)
            _notify_archive_terminal(
                arch["id"], "done", counts,
                contribute_heatmap=bool(arch["contribute_heatmap"]),
            )
        except archive_intake.StorageConfigError as exc:
            # OPS misconfiguration (e.g. the job env lost UPLOADS_BUCKET),
            # NOT a bad user archive. Do NOT burn the row as ``failed`` —
            # put it back to ``uploaded`` so it drains once ops fix the env
            # (2026-07 prod incident: a user archive was marked failed for
            # an env mistake). Sentry still fires so ops SEE the problem.
            summary["archives_failed"] += 1
            sentry_sdk.capture_exception(exc)
            log.error(
                "pending archive %s hit a storage CONFIG error — leaving the "
                "row 'uploaded' for retry after the ops fix: %s",
                arch.get("id"), exc, exc_info=True,
            )
            try:
                reset_db = SessionLocal()
                try:
                    reset_db.execute(sa_text("""
                        UPDATE pending_archives
                        SET status = 'uploaded', updated_at = now()
                        WHERE id = :id
                    """), {"id": arch["id"]})
                    reset_db.commit()
                finally:
                    reset_db.close()
            except Exception:
                log.warning("could not reset archive row to uploaded", exc_info=True)
        except gpx_service.ZipBombError as exc:
            # The archive tripped a hardened cap (uncompressed size / member
            # count / unsafe path). Mark it ``failed`` with a HUMAN-READABLE
            # reason — never leak the opaque exception class name — so it never
            # re-drains and the UI can tell the user to split their export.
            summary["archives_failed"] += 1
            reason = f"archive rejected: {exc}"
            log.warning("pending archive %s rejected: %s", arch.get("id"), exc)
            # Members ingested before the cap tripped are committed — they
            # still deserve their rebuild ping.
            pinger.archive_finished(arch["id"], counts["imported"], bool(arch["contribute_heatmap"]))
            try:
                _finish_archive_now(arch["id"], "failed", counts, error=reason[:1000])
            except Exception:
                log.warning("could not mark archive failed", exc_info=True)
            else:
                _notify_archive_terminal(arch["id"], "failed", counts, error=reason)
        except Exception as exc:
            summary["archives_failed"] += 1
            sentry_sdk.capture_exception(exc)
            log.error("pending archive %s failed", arch.get("id"), exc_info=True)
            # Partial drain: the already-ingested members are committed —
            # they still deserve their rebuild ping.
            pinger.archive_finished(arch["id"], counts["imported"], bool(arch["contribute_heatmap"]))
            try:
                _finish_archive_now(arch["id"], "failed", counts, error=str(exc)[:1000])
            except Exception:
                log.warning("could not mark archive failed", exc_info=True)
            else:
                _notify_archive_terminal(arch["id"], "failed", counts, error=str(exc))
        summary["imported"] += counts["imported"]
        summary["skipped"] += counts["skipped"]
        summary["failed"] += counts["failed"]

    pinger.batch_finished()
    log.info("drain_pending_archives summary: %s", summary)
    return summary


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description="Drain pending archive uploads (paced)")
    parser.add_argument("--limit", type=int, default=50, help="Max members per run (per-member queue).")
    parser.add_argument(
        "--pace", type=float, default=None,
        help="Fixed seconds between members. Omit for ADAPTIVE pacing "
             "(sleep ≈ last ingest's time × DRAIN_PACE_RATIO); DRAIN_PACE_SECONDS "
             "pins a fixed sleep instead.",
    )
    parser.add_argument("--archive-limit", type=int, default=5, help="Max whole archives per run.")
    args = parser.parse_args()
    # Drain BOTH queues: the whole-archive queue (signed-URL flow, migration
    # 0060) AND the legacy per-member queue (small-zip direct endpoint, 0059).
    drain_pending_archives(limit=args.archive_limit, pace_seconds=args.pace)
    drain_pending(limit=args.limit, pace_seconds=args.pace)


if __name__ == "__main__":
    init_sentry_from_env()
    main()
