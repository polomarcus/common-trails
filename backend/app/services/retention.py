"""What the daily job (``app.jobs.resync_reminder``) erases once it no longer serves."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import text as sa_text
from sqlalchemy.orm import Session

# How long the owner can restore a deleted route (``POST /routes/{id}/restore``).
RESTORE_DAYS = 30

# An expired link opens nothing. The rate limit still counts it for 15 minutes.
_EXPIRED = "expires_at < now() - interval '1 day'"


def purge_login_links(db: Session) -> int:
    """Delete the expired login and address-change links; returns how many. The
    caller commits.

    The first link USED for each account, address and purpose stays: it is the only
    proof that somebody confirmed the address. Without it a returning rider is
    announced to the admin as a new one (``auth._is_first_login``), and the
    first-upload reminder reaches nobody (``reminders.due_first_upload``). It loses
    its IP address, which only served the rate limit.
    """
    deleted = db.execute(sa_text(f"""
        DELETE FROM magic_link_tokens
        WHERE {_EXPIRED}
          AND jti NOT IN (
              SELECT DISTINCT ON (user_id, lower(email), purpose) jti
              FROM magic_link_tokens
              WHERE consumed_at IS NOT NULL
              ORDER BY user_id, lower(email), purpose, consumed_at)
    """)).rowcount
    db.execute(sa_text(f"""
        UPDATE magic_link_tokens SET request_ip = NULL
        WHERE {_EXPIRED} AND request_ip IS NOT NULL
    """))
    return deleted


def purge_deleted_routes(db: Session) -> int:
    """Erase for good the routes their owner can no longer restore; returns how many.
    The caller commits.

    What hangs on them goes too (versions, annotations, suggestions, places in
    collections); a trip stage stays, without its trace. The copies made from them
    stay whole: they only stop naming the original, a link the database would
    otherwise refuse to break.
    """
    # Counted as the restore counts it: in SQL, 30 days can be an hour shorter.
    limit = datetime.now(UTC) - timedelta(days=RESTORE_DAYS)
    gone = db.execute(sa_text("SELECT id::text FROM routes WHERE deleted_at < :limit FOR UPDATE"),
                      {"limit": limit}).scalars().all()
    if not gone:
        return 0
    db.execute(sa_text("UPDATE routes SET forked_from_id = NULL "
                       "WHERE forked_from_id = ANY(CAST(:gone AS uuid[]))"), {"gone": gone})
    return db.execute(sa_text("DELETE FROM routes WHERE id = ANY(CAST(:gone AS uuid[]))"),
                      {"gone": gone}).rowcount
