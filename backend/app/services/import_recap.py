"""Recap email after a loose GPX / FIT drop, and the "zoom on what you just
imported" map link shared with the archive email.

A whole-archive import has always ended with an email (the drain's terminal
email). A file drop through ``/imports/files`` ended with nothing: the rider
read "imported" on screen, saw nothing on the community map (it is rebuilt by
a job, usually within the hour) and never came back. This module closes that
loop without turning every single-file drop into an email:

* the recap goes out for a rider's FIRST contribution batch (the onboarding
  moment), and for any batch of at least ``FILES_RECAP_MIN_IMPORTED`` rides;
* a rider who drops one ride after each outing gets no email for those.

Everything here is derived SERVER-side from ``activities`` (never from counts
the client could send): the batch is "this user's manual uploads created since
the batch's consent row". Known approximations, all on the quiet side or
harmless: an archive draining for the same user in the same minutes is counted
in; a dropped file that only PROMOTES an older synced ride (same ride, kept
``created_at``) is not counted; the recap rides on the batch's last request, so
a batch whose last file is refused (413 / 429 / network) gets none.

Best-effort by construction: nothing here may fail the upload request. It
runs INSIDE the batch's last request, not as a background task: the web
service's CPU is only guaranteed while a request is open, and this request is
the last one of the batch.
"""
from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import text as sa_text

from app.config import FILES_RECAP_MIN_IMPORTED
from app.services import email as email_service
from app.services.provenance import COMMUNITY_SOURCE

log = logging.getLogger(__name__)

_MIN_ZOOM = 6.0
_MAX_ZOOM = 13.0


@dataclass(frozen=True)
class BatchRecap:
    """What one file-drop batch added, read back from ``activities``."""

    imported: int
    undated: int
    default_sport: int
    contributing: int
    earlier_uploads: int
    locale: str
    since: datetime


def view_for_extent(
    min_lon: float, min_lat: float, max_lon: float, max_lat: float
) -> email_service.MapView | None:
    """Centre + zoom that frame a bounding box on ``/map``.

    One degree of span reads well around zoom 8.5 and each halving of the span
    adds one zoom level, capped so a single short ride does not open at street
    level. ``None`` when the box is too wide to frame at the heatmap's lowest
    zoom (6): the middle of "home plus one trip abroad", or of a box stretched
    by one stray GPS point, is likely empty sea — the bare map link is better.
    The centre is rounded to ~100 m: it goes into a link.
    """
    lat = (min_lat + max_lat) / 2
    lon = (min_lon + max_lon) / 2
    lon_span = (max_lon - min_lon) * max(0.1, math.cos(math.radians(lat)))
    span = max(max_lat - min_lat, lon_span, 1e-6)
    zoom = min(_MAX_ZOOM, 8.5 - math.log2(span))
    if zoom < _MIN_ZOOM:
        return None
    return email_service.MapView(lat=round(lat, 3), lon=round(lon, 3), zoom=round(zoom, 1))


def import_map_view(db, user_id: str, since: datetime) -> email_service.MapView | None:
    """Map view framing the rides ``user_id`` imported since ``since``, or
    ``None`` when there is nothing to frame."""
    row = db.execute(sa_text("""
        SELECT ST_XMin(e) AS min_lon, ST_YMin(e) AS min_lat,
               ST_XMax(e) AS max_lon, ST_YMax(e) AS max_lat
        FROM (
            SELECT ST_Extent(geometry) AS e
            FROM activities
            WHERE user_id = :uid AND source = :source
              AND created_at >= :since AND geometry IS NOT NULL
        ) AS extent
    """), {"uid": user_id, "since": since, "source": COMMUNITY_SOURCE}).mappings().first()
    if row is None or row["min_lon"] is None:
        return None
    return view_for_extent(row["min_lon"], row["min_lat"], row["max_lon"], row["max_lat"])


def load_batch_recap(db, user_id: str, consent_id: str) -> BatchRecap | None:
    """Counts for the batch recorded under ``consent_id`` (owned by
    ``user_id``), or ``None`` when the consent row is not theirs."""
    consent = db.execute(sa_text("""
        SELECT created_at, locale FROM contribution_consents
        WHERE id = :cid AND user_id = :uid
    """), {"cid": consent_id, "uid": user_id}).mappings().first()
    if consent is None:
        return None
    since = consent["created_at"]
    row = db.execute(sa_text("""
        SELECT
          count(*) FILTER (WHERE created_at >= :since) AS imported,
          count(*) FILTER (WHERE created_at >= :since AND activity_date IS NULL) AS undated,
          count(*) FILTER (WHERE created_at >= :since AND sport_is_default) AS default_sport,
          count(*) FILTER (WHERE created_at >= :since AND contribute_heatmap) AS contributing,
          count(*) FILTER (WHERE created_at < :since) AS earlier_uploads
        FROM activities
        WHERE user_id = :uid AND source = :source
    """), {"uid": user_id, "since": since, "source": COMMUNITY_SOURCE}).mappings().first()
    locale = "en" if (consent["locale"] or "fr").lower().startswith("en") else "fr"
    return BatchRecap(
        imported=int(row["imported"] or 0),
        undated=int(row["undated"] or 0),
        default_sport=int(row["default_sport"] or 0),
        contributing=int(row["contributing"] or 0),
        earlier_uploads=int(row["earlier_uploads"] or 0),
        locale=locale,
        since=since,
    )


def should_send(recap: BatchRecap) -> bool:
    """First contribution, or a batch large enough to be worth an email."""
    if recap.imported <= 0:
        return False
    return recap.earlier_uploads == 0 or recap.imported >= FILES_RECAP_MIN_IMPORTED


def send_files_recap(user_id: str, to: str, consent_id: str | None) -> bool:
    """Email the recap of a finished file-drop batch. Returns True when an
    email was handed to the sender. Never raises."""
    if not consent_id or not to or to.endswith("@strava.local"):
        return False
    try:
        from app.db.session import SessionLocal

        db = SessionLocal()
        try:
            recap = load_batch_recap(db, user_id, consent_id)
            if recap is None or not should_send(recap):
                return False
            view = import_map_view(db, user_id, recap.since)
        finally:
            db.close()
        subject, html = email_service.render_files_done_email(
            imported=recap.imported,
            imported_undated=recap.undated,
            imported_default_sport=recap.default_sport,
            contribute_heatmap=recap.contributing > 0,
            first_contribution=recap.earlier_uploads == 0,
            locale=recap.locale,
            map_view=view,
        )
        return email_service.send_email(to, subject, html)
    except Exception:  # noqa: BLE001 — a recap must never break the upload
        log.warning("file-import recap email failed", exc_info=True)
        return False
