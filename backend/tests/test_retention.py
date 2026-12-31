"""What the daily job erases (``app.services.retention``): real routes, real rows,
real job; only the emails are replaced."""
import re
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text as sa_text

from app.db.models import MagicLinkToken, User
from app.db.session import SessionLocal
from app.jobs import resync_reminder
from app.services import reminders


@pytest.fixture
def db():
    with SessionLocal() as session:
        yield session


@pytest.fixture
def user(db):
    row = User(id=str(uuid.uuid4()), email=f"r{uuid.uuid4().hex[:10]}@example.com", username="r")
    db.add(row)
    db.commit()
    yield row
    db.rollback()
    db.execute(sa_text("DELETE FROM magic_link_tokens WHERE user_id = :u"), {"u": row.id})
    db.execute(sa_text("DELETE FROM users WHERE id::text = :u"), {"u": row.id})
    db.commit()


@pytest.fixture(autouse=True)
def no_email(monkeypatch):
    monkeypatch.setattr(resync_reminder, "send_email", lambda *a, **kw: True)


def _link(db, user: User, *, days_ago: float, used: bool, purpose: str = "magic_link") -> str:
    asked = datetime.now(UTC) - timedelta(days=days_ago)
    row = MagicLinkToken(
        jti=str(uuid.uuid4()), user_id=user.id, email=user.email, request_ip="10.1.2.3", purpose=purpose,
        created_at=asked, expires_at=asked + timedelta(minutes=15),
        consumed_at=asked + timedelta(minutes=1) if used else None,
    )
    db.add(row)
    db.commit()
    return row.jti


def _left(db, user: User) -> dict[str, str | None]:
    """{link: its IP address} of what is still stored for the account."""
    db.expire_all()
    return {t.jti: t.request_ip for t in db.query(MagicLinkToken).filter(MagicLinkToken.user_id == user.id)}


def _run_job(monkeypatch, *args: str) -> None:
    monkeypatch.setattr("sys.argv", ["resync_reminder", *args])
    resync_reminder.main()


def test_expired_links_go_but_the_proof_of_the_address_stays(db, user, monkeypatch):
    first = _link(db, user, days_ago=10, used=True)
    change = _link(db, user, days_ago=9, used=True, purpose="email_change")
    _link(db, user, days_ago=8, used=True)
    _link(db, user, days_ago=7, used=False)
    recent = _link(db, user, days_ago=0.5, used=False)

    _run_job(monkeypatch, "--dry-run")
    assert len(_left(db, user)) == 5

    _run_job(monkeypatch)
    # The rate limit no longer needs the address of the old ones.
    assert _left(db, user) == {first: None, change: None, recent: "10.1.2.3"}
    # Still known as an account somebody confirmed.
    assert user.id in {r.user_id for r in reminders.due_first_upload(db)}


def test_a_returning_rider_is_not_announced_as_new(client, db, monkeypatch):
    links: list[str] = []
    announced: list[str] = []
    monkeypatch.setattr("app.api.auth.send_email", lambda to, subject, html: links.append(html))
    monkeypatch.setattr("app.api.auth.notify_admin_new_account", announced.append)
    email = f"r{uuid.uuid4().hex[:10]}@example.com"

    def sign_in() -> None:
        assert client.post("/auth/email/request", json={"email": email}).status_code == 200
        token = re.search(r"token=([\w.-]+)", links[-1]).group(1)
        assert client.post("/auth/email/verify", json={"token": token}).status_code == 200

    for _ in range(2):
        sign_in()
    assert announced == [email]

    db.execute(sa_text("UPDATE magic_link_tokens SET created_at = created_at - interval '5 days', "
                       "expires_at = expires_at - interval '5 days', consumed_at = consumed_at - interval '5 days' "
                       "WHERE email = :e"), {"e": email})
    db.commit()
    _run_job(monkeypatch)
    assert db.query(MagicLinkToken).filter(MagicLinkToken.email == email).count() == 1

    sign_in()
    assert announced == [email]
