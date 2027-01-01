"""Daily job: send the reminder emails that are due (``app.services.reminders``),
then erase the expired login links and the routes deleted too long ago to be
restored (``app.services.retention``), and ask again for the private map files
left out of date (``my_heatmap_files.schedule_overdue``).

The module keeps its historical name: the Cloud Run job runs it by that name.

- archive reminders and the yearly re-sync are always on;
- the first-upload reminder is sent only with ``FIRST_UPLOAD_REMINDER=true``, as
  in prod (scripts/deploy-prod.sh): once to every account that never brought a
  ride, ``FIRST_UPLOAD_PER_RUN`` a day.

Running it more often is harmless: each reminder is stamped on the account when
the send succeeds, and retried on the next run when it fails. One bad send never
stops the others. ``--dry-run`` reports who is due for the three, first upload
included, and how many links, routes and files are concerned, without sending,
stamping or deleting.
"""
from __future__ import annotations

import argparse
import logging
import os
from collections.abc import Callable
from dataclasses import dataclass

from sqlalchemy import text as sa_text
from sqlalchemy.orm import Session

from app.db.session import SessionLocal
from app.sentry_scrub import init_sentry_from_env
from app.services import my_heatmap_files, reminders, retention
from app.services.email import (
    mask_email,
    render_archive_reminder_email,
    render_first_upload_reminder_email,
    render_resync_reminder_email,
    send_email,
    unsubscribe_headers,
    unsubscribe_url,
)
from app.services.reminders import Recipient

log = logging.getLogger(__name__)

# First-upload emails per run, so per day. The mail provider's daily quota (100 on
# its free plan) is shared with the login links: a mass send must not block them.
FIRST_UPLOAD_PER_RUN = 50

# At most one re-sync reminder per contributor per year (Paul, 2026-11-11: every
# 6 months was too heavy).
DEFAULT_STALE_MONTHS = 12


@dataclass(frozen=True)
class ReminderReport:
    due: int = 0
    sent: int = 0
    failed: int = 0


@dataclass(frozen=True)
class _Kind:
    name: str
    render: Callable[[str], tuple[str, str]]  # unsubscribe link → (subject, html)
    stamp: str  # SET clause once sent


_ARCHIVE = _Kind(
    "archive", render_archive_reminder_email,
    # It also says how to bring rides: neither of the two others right after it.
    "archive_reminder_due_at = NULL, last_resync_reminder_at = now(), "
    "first_upload_reminder_at = COALESCE(first_upload_reminder_at, now())",
)
_FIRST_UPLOAD = _Kind("first-upload", render_first_upload_reminder_email, "first_upload_reminder_at = now()")
_RESYNC = _Kind("resync", render_resync_reminder_email, "last_resync_reminder_at = now()")


def _send(db, kind: _Kind, recipients: list[Recipient], *, dry_run: bool) -> ReminderReport:
    log.info("reminder %s: %d due (dry_run=%s)", kind.name, len(recipients), dry_run)
    sent = failed = 0
    for to in recipients:
        if dry_run:
            log.info("reminder %s DRY-RUN: would email %s", kind.name, mask_email(to.email))
            continue
        try:
            link = unsubscribe_url(reminders.unsubscribe_token(db, to.user_id))
            subject, html = kind.render(link)
            ok = send_email(to.email, subject, html, headers=unsubscribe_headers(link))
            if ok:
                db.execute(sa_text(f"UPDATE users SET {kind.stamp} WHERE id = :uid"), {"uid": to.user_id})
                db.commit()
        except Exception:
            db.rollback()
            log.exception("reminder %s: error for %s", kind.name, mask_email(to.email))
            ok = False
        if ok:
            sent += 1
        else:
            failed += 1
            log.warning("reminder %s: not sent to %s, retried on the next run", kind.name, mask_email(to.email))
    return ReminderReport(due=len(recipients), sent=sent, failed=failed)


def first_upload_enabled() -> bool:
    return os.environ.get("FIRST_UPLOAD_REMINDER", "false").strip().lower() == "true"


def send_reminders(*, stale_months: int = DEFAULT_STALE_MONTHS, dry_run: bool = False,
                   limit: int | None = None) -> dict[str, ReminderReport]:
    """Send what is due, by kind. ``limit`` caps each kind. Each list is read just
    before it is sent: an archive reminder rules out the two others."""
    with SessionLocal() as db:
        reports = {_ARCHIVE.name: _send(db, _ARCHIVE, reminders.due_archive(db)[:limit], dry_run=dry_run)}
        if dry_run or first_upload_enabled():
            due = reminders.due_first_upload(db)[:limit]
            reports[_FIRST_UPLOAD.name] = _send(
                db, _FIRST_UPLOAD, due if dry_run else due[:FIRST_UPLOAD_PER_RUN], dry_run=dry_run)
        reports[_RESYNC.name] = _send(
            db, _RESYNC, reminders.due_resync(db, stale_months)[:limit], dry_run=dry_run)
    log.info("reminders done: %s", reports)
    return reports


def _purge(what: str, erase: Callable[[Session], int], *, dry_run: bool) -> None:
    with SessionLocal() as db:
        erased = erase(db)
        if dry_run:
            db.rollback()
        else:
            db.commit()
    log.info("%s: %d erased (dry_run=%s)", what, erased, dry_run)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(
        description="Send the reminder emails that are due, then erase the expired login links and "
                    "the routes deleted too long ago to be restored, and catch up on the private map files")
    parser.add_argument("--stale-months", type=int, default=DEFAULT_STALE_MONTHS,
                        help="Re-sync: no upload in this many months (default 12).")
    parser.add_argument("--limit", type=int, default=None,
                        help="Cap the emails of each kind this run (default: no cap).")
    parser.add_argument("--dry-run", action="store_true",
                        help="Report what is due without sending, stamping or deleting.")
    args = parser.parse_args()
    send_reminders(stale_months=args.stale_months, dry_run=args.dry_run, limit=args.limit)
    _purge("expired login links", retention.purge_login_links, dry_run=args.dry_run)
    _purge("deleted routes", retention.purge_deleted_routes, dry_run=args.dry_run)
    overdue = my_heatmap_files.schedule_overdue(dry_run=args.dry_run)
    log.info("private map files out of date: %d (dry_run=%s)", overdue, args.dry_run)


if __name__ == "__main__":
    init_sentry_from_env()
    main()
