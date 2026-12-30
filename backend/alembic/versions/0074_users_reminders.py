"""Reminder emails: what each account asked for, got, or refused.

- ``archive_reminder_due_at``: the rider clicked "remind me about my archive";
  NULL once sent, cancelled, or when the archive arrives.
- ``first_upload_reminder_at``: the one reminder to an account without any ride.
- ``reminders_off_at``: unsubscribed from every reminder.
- ``unsubscribe_token``: random, made with the first reminder; the link in the
  email carries it, so it works without a login and never expires.

Revision ID: 0074
Revises: 0073
"""

from alembic import op

revision = "0074"
down_revision = "0073"
branch_labels = None
depends_on = None

_COLUMNS = {
    "archive_reminder_due_at": "timestamptz",
    "first_upload_reminder_at": "timestamptz",
    "reminders_off_at": "timestamptz",
    "unsubscribe_token": "uuid",
}


def upgrade() -> None:
    # Nullable columns: no rewrite, but still an ACCESS EXCLUSIVE lock (see 0073).
    op.execute("SET LOCAL lock_timeout = '5s'")
    for name, kind in _COLUMNS.items():
        op.execute(f"ALTER TABLE users ADD COLUMN IF NOT EXISTS {name} {kind}")
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_users_unsubscribe_token ON users (unsubscribe_token)"
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    for name in _COLUMNS:
        op.execute(f"ALTER TABLE users DROP COLUMN IF EXISTS {name}")
