"""GDPR activity deletion — remove one activity, its raw file, and its trace on
the community map.

1. DELETE the activity row — ``activity_cells`` cascades at the DB level
   (FK ``ON DELETE CASCADE``).
2. Request the community rebuild (best-effort) so the deleted trace actually
   LEAVES the published files. The build reads consented ``activities`` live, so
   a deleted activity drops out on the next rebuild — but the only periodic
   rebuild is the WEEKLY backstop (Saturday 11:00 Europe/Paris), so without this
   request the deletion could stay VISIBLE on the public map for up to a week.
   Same windowed Cloud Task as the uploads: somebody deleting ten rides in a row
   asks for one build, not ten (a full one takes about an hour).
3. Delete the raw file(s) this activity was read from, in the uploads bucket:
   ``gpx-archive/<user>/<activity>/`` (``gpx_archive``), ``<user>/<hash>.gpx``
   (``gpx_backup``) and the member files of the retired per-member archive queue.

What stays: a whole ``.zip`` (``archive-intake/<user>/<uuid>.zip``,
``gpx-archive/<user>/bundle-…/``) holds the user's OTHER rides, so deleting one
ride never touches it. The privacy page says so.
"""
import logging
from collections.abc import Callable

from sqlalchemy.orm import Session

from app.db.models import Activity, PendingArchiveFile
from app.db.session import SessionLocal
from app.services import archive_intake, gpx_archive, gpx_backup
from app.services.provenance import is_community_eligible

logger = logging.getLogger(__name__)

# (where it is stored — for the logs —, how to delete it)
RawFile = tuple[str, Callable[[], None]]


def delete_user_activity(
    db: Session, user_id: str, activity_id: str, *, trigger_rebuild: bool = True,
) -> bool:
    """Delete ``activity_id`` if it belongs to ``user_id``.

    ``trigger_rebuild=False`` skips the rebuild request (step 2) — ONLY for a
    batch caller that asks for ONE build itself after its last deletion (e.g.
    ``app.cli.purge_strava_route_activities``).

    Synchronous network calls (Cloud Tasks, Cloud Storage): never call it from
    the event loop.

    Returns False when the activity doesn't exist OR belongs to another
    user (the caller answers 404 either way — no existence leak).
    """
    act = (
        db.query(Activity)
        .filter(Activity.id == activity_id, Activity.user_id == user_id)
        .first()
    )
    if act is None:
        return False

    # Everything steps 2 and 3 need is read BEFORE the commit: the row is gone
    # after it, and no DB connection is held during the network calls.
    act_id = str(act.id)
    on_community_map = is_community_eligible(
        source=act.source,
        contribute_heatmap=act.contribute_heatmap,
        has_geometry=bool(act.geometry_geojson),
        activity_date=act.activity_date,
    )
    raw_files = _raw_file_deletions(db, act)

    db.delete(act)
    db.commit()

    if trigger_rebuild and on_community_map:
        _request_community_rebuild()

    _delete_files(raw_files)

    logger.info("activity deleted: id=%s user=%s", act_id, user_id)
    return True


def delete_raw_files_if_activity_gone(
    user_id: str, activity_id: str, file_hash: str | None = None,
) -> None:
    """LAST background task of an upload, after the ones that store its raw file.

    They run once the response is sent, so the user may have deleted the ride in
    between: that deletion found no file to erase, and the file landed after it.

    Never raises, like the tasks it follows."""
    db = SessionLocal()
    try:
        if db.query(Activity.id).filter(Activity.id == activity_id).first():
            return
        copies = _upload_copies(db, user_id, activity_id, file_hash)
    except Exception:
        # Unknown = keep: never delete the file of a ride that may still exist.
        logger.error("raw file of an upload not checked: activity=%s", activity_id, exc_info=True)
        return
    finally:
        db.close()
    _delete_files(copies)


def _delete_files(files: list[RawFile]) -> None:
    for where, delete in files:
        try:
            delete()
        except Exception:
            # The activity itself is gone: don't fail the request, but don't
            # lose the leftover either. ERROR → Sentry; ``where`` is what the
            # operator deletes by hand (docs/gdpr-deletion-runbook.md, step 3).
            logger.error("raw file NOT deleted with its activity: %s", where, exc_info=True)


def _upload_copies(
    db: Session, user_id: str, act_id: str, file_hash: str | None,
) -> list[RawFile]:
    """The two places an upload stores the raw file of one activity."""
    deletions: list[RawFile] = [(
        gpx_archive.activity_prefix(user_id, act_id),
        lambda: gpx_archive.delete_activity_files(user_id, act_id),
    )]

    # The backup is keyed by content: keep it while another activity of the
    # same user was read from the very same file.
    shared = file_hash and (
        db.query(Activity.id)
        .filter(Activity.user_id == user_id, Activity.file_hash == file_hash, Activity.id != act_id)
        .first()
    )
    if file_hash and not shared:
        deletions.append((
            gpx_backup.backup_key(user_id, file_hash),
            lambda: gpx_backup.delete_backup(user_id, file_hash),
        ))
    return deletions


def _raw_file_deletions(db: Session, act: Activity) -> list[RawFile]:
    """Every place a raw file of ``act`` may be stored.

    Also stages the deletion of its rows in the retired per-member queue: they
    carry the original file name and point to the stored file."""
    deletions = _upload_copies(db, act.user_id, str(act.id), act.file_hash)
    members = (
        db.query(PendingArchiveFile)
        .filter(PendingArchiveFile.activity_id == act.id, PendingArchiveFile.user_id == act.user_id)
        .all()
    )
    for member in members:
        backend, key = member.storage_backend, member.storage_key
        deletions.append((
            archive_intake.member_object_path(key),
            lambda backend=backend, key=key: archive_intake.delete_member(backend, key),
        ))
        db.delete(member)
    return deletions


def _request_community_rebuild() -> None:
    """One windowed rebuild task; the job directly when no task could be created
    (a failed request must not leave the trace public until Saturday). Never
    raises; no-op locally / in TEST_MODE (see ``run_jobs._is_enabled``)."""
    try:
        from app.services import cloud_tasks, run_jobs

        if cloud_tasks.request_community_rebuild() != "queued":
            run_jobs.trigger_build_pmtiles_job()
    except Exception:  # pragma: no cover - defense in depth
        logger.warning("community rebuild request failed after activity deletion", exc_info=True)
