"""What the daily job (``app.jobs.resync_reminder``) erases once it no longer serves."""
from __future__ import annotations

from sqlalchemy import text as sa_text
from sqlalchemy.orm import Session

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
