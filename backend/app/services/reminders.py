"""Reminder emails: who gets one, and how to stop them.

Three reminders, all sent by ``app.jobs.resync_reminder``:

- **archive**: the rider asked for it ("remind me in 3 days") while waiting for
  the export Strava or Garmin prepares;
- **first upload**: once, to a confirmed account that never tried to bring a ride;
- **re-sync**: at most once a year, to a contributor whose rides are getting old.

Every one of them carries an unsubscribe link (page + mail-client button) that
stops all three. Emails that answer an action (login link, import recap) are not
reminders and are not affected.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import text as sa_text
from sqlalchemy.orm import Session

from app.services.provenance import community_eligible_conditions

ARCHIVE_REMINDER_DAYS = 3
FIRST_UPLOAD_AFTER_DAYS = 3
_PARIS = ZoneInfo("Europe/Paris")

# Old Strava-login accounts have a made-up address that receives nothing.
_REAL_ADDRESS = "u.email NOT LIKE '%@strava.local'"


@dataclass(frozen=True)
class Recipient:
    user_id: str
    email: str


def _recipients(db: Session, sql: str, params: dict[str, object] | None = None) -> list[Recipient]:
    return [Recipient(str(r[0]), r[1]) for r in db.execute(sa_text(sql), params or {}).fetchall()]


# ── Who ──────────────────────────────────────────────────────────────────────


def due_archive(db: Session) -> list[Recipient]:
    """Asked for by the rider: sent even to someone who had unsubscribed before."""
    return _recipients(db, f"""
        SELECT u.id, u.email FROM users u
        WHERE u.archive_reminder_due_at <= now() AND {_REAL_ADDRESS}
        ORDER BY u.archive_reminder_due_at
    """)


def due_first_upload(db: Session) -> list[Recipient]:
    """Accounts whose address was confirmed a few days ago (a login link was used:
    anybody can type any address in the form), never reminded, not waiting for an
    archive reminder, and with no sign of a ride brought here:

    - no ride;
    - no archive received (one given up before the end of its upload does not
      count: the drain later marks it ``failed``, never having tried it);
    - no loose file sent, even if the rides were deleted since."""
    return _recipients(db, f"""
        SELECT u.id, u.email FROM users u
        WHERE {_REAL_ADDRESS}
          AND u.reminders_off_at IS NULL
          AND u.first_upload_reminder_at IS NULL
          AND u.archive_reminder_due_at IS NULL
          AND EXISTS (SELECT 1 FROM magic_link_tokens t
                      WHERE t.user_id = u.id::text
                        AND t.consumed_at < now() - make_interval(days => :days)
                        AND lower(t.email) = lower(u.email))
          AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.user_id = u.id::text)
          AND NOT EXISTS (SELECT 1 FROM pending_archives p
                          WHERE p.user_id = u.id::text AND p.status <> 'awaiting_upload'
                            AND (p.status <> 'failed' OR p.attempts > 0))
          AND NOT EXISTS (SELECT 1 FROM contribution_consents c
                          WHERE c.user_id = u.id::text
                            AND NOT EXISTS (SELECT 1 FROM pending_archives p WHERE p.consent_id = c.id))
        ORDER BY u.created_at
    """, {"days": FIRST_UPLOAD_AFTER_DAYS})


def due_resync(db: Session, stale_months: int) -> list[Recipient]:
    """Contributors whose last community upload is older than ``stale_months``,
    not reminded within the same period."""
    conds, params = community_eligible_conditions()
    return _recipients(db, f"""
        SELECT u.id, u.email
        FROM users u
        JOIN activities a ON a.user_id = u.id::text
        WHERE {" AND ".join(conds)}
          AND {_REAL_ADDRESS}
          AND u.reminders_off_at IS NULL
          AND u.archive_reminder_due_at IS NULL
          AND (u.last_resync_reminder_at IS NULL
               OR u.last_resync_reminder_at < now() - make_interval(months => :months))
        GROUP BY u.id, u.email
        HAVING MAX(a.created_at) < now() - make_interval(months => :months)
    """, {**params, "months": stale_months})


# ── The archive reminder, from the import page ───────────────────────────────


def archive_reminder_date(now: datetime | None = None) -> datetime:
    """Morning of the day it goes out, so the date shown is the date received
    (the job runs once a day, at 9:00 Paris time)."""
    day = (now or datetime.now(UTC)).astimezone(_PARIS).date() + timedelta(days=ARCHIVE_REMINDER_DAYS)
    return datetime.combine(day, time(8), tzinfo=_PARIS)


def set_archive_reminder(db: Session, user_id: str, due_at: datetime | None) -> None:
    db.execute(
        sa_text("UPDATE users SET archive_reminder_due_at = :due WHERE id = :uid"),
        {"due": due_at, "uid": user_id},
    )
    db.commit()


# ── Unsubscribe ──────────────────────────────────────────────────────────────


def unsubscribe_token(db: Session, user_id: str) -> str:
    """The account's token, made on first use."""
    token = db.execute(
        sa_text(
            "UPDATE users SET unsubscribe_token = COALESCE(unsubscribe_token, gen_random_uuid()) "
            "WHERE id = :uid RETURNING unsubscribe_token"
        ),
        {"uid": user_id},
    ).scalar_one()
    db.commit()
    return str(token)


def _normal(token: str) -> str | None:
    """None when it is no UUID: Postgres would refuse it with an error."""
    try:
        return str(uuid.UUID(token))
    except ValueError:
        return None


def reminders_enabled(db: Session, token: str) -> bool | None:
    """Whether an email may still come: an archive reminder asked for after
    unsubscribing counts. None when the token is nobody's."""
    row = db.execute(
        sa_text("SELECT reminders_off_at IS NULL OR archive_reminder_due_at IS NOT NULL "
                "FROM users WHERE unsubscribe_token = CAST(:t AS uuid)"),
        {"t": _normal(token)},
    ).first()
    return None if row is None else bool(row[0])


def set_reminders(db: Session, token: str, enabled: bool) -> bool:
    """False when the token is nobody's. Turning them off also drops an archive
    reminder still to come."""
    changed = db.execute(
        sa_text(
            "UPDATE users SET reminders_off_at = NULL WHERE unsubscribe_token = CAST(:t AS uuid)" if enabled else
            "UPDATE users SET reminders_off_at = COALESCE(reminders_off_at, now()), "
            "archive_reminder_due_at = NULL WHERE unsubscribe_token = CAST(:t AS uuid)"
        ),
        {"t": _normal(token)},
    ).rowcount
    db.commit()
    return changed == 1
