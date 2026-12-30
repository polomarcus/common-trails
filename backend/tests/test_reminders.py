"""Reminder emails: the archive one asked for on the import page, the one to an
account without any ride, and the unsubscribe link of all three. Real routes, real
queries, real job; only the send is replaced. (Yearly re-sync: ``test_resync_reminder.py``.)
"""
import re
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text as sa_text

from app.db.models import PendingArchive, User
from app.db.session import SessionLocal
from app.jobs import resync_reminder
from app.services import archive_intake, reminders
from app.services import email as email_service


@pytest.fixture
def db():
    with SessionLocal() as session:
        yield session


@pytest.fixture
def make_user(db):
    ids: list[str] = []

    def make(*, days_old: float = 10, confirmed_days_ago: float | None = 10,
             domain: str = "example.com", **columns) -> User:
        user = User(
            id=str(uuid.uuid4()), email=f"r{uuid.uuid4().hex[:10]}@{domain}", username="r",
            created_at=datetime.now(UTC) - timedelta(days=days_old), **columns,
        )
        db.add(user)
        ids.append(user.id)
        db.flush()
        db.execute(
            sa_text("INSERT INTO magic_link_tokens (jti, user_id, email, expires_at, created_at, consumed_at) "
                    "VALUES (gen_random_uuid(), :u, :e, now(), now(), :c)"),
            {"u": user.id, "e": user.email, "c": None if confirmed_days_ago is None
             else datetime.now(UTC) - timedelta(days=confirmed_days_ago)},
        )
        db.commit()
        return user

    yield make
    db.rollback()
    for table, col in (("activities", "user_id"), ("pending_archives", "user_id"),
                       ("contribution_consents", "user_id"),
                       ("magic_link_tokens", "user_id"), ("users", "id")):
        db.execute(sa_text(f"DELETE FROM {table} WHERE {col}::text = ANY(:ids)"), {"ids": ids})
    db.commit()


@pytest.fixture
def outbox(monkeypatch):
    """{address: [(subject, html, headers)]} of what the job sends."""
    sent: dict[str, list[tuple[str, str, dict]]] = {}

    def fake(to, subject, html, headers):
        sent.setdefault(to, []).append((subject, html, headers))
        return True

    monkeypatch.setattr(resync_reminder, "send_email", fake)
    return sent


def _me(db, auth_headers, client) -> User:
    return db.get(User, client.get("/auth/me", headers=auth_headers).json()["user_id"])


# ── "Remind me about my archive" ─────────────────────────────────────────────


def test_the_date_shown_is_the_morning_of_the_third_day():
    # 23:30 in Paris is still that day there, though 22:30 in UTC.
    due = reminders.archive_reminder_date(datetime(2027, 1, 4, 22, 30, tzinfo=UTC))
    assert due.isoformat() == "2027-01-07T08:00:00+01:00"


def test_ask_then_receive_once(client, auth_headers, db, outbox):
    user = _me(db, auth_headers, client)
    assert client.get("/me/archive-reminder", headers=auth_headers).json() == {"due_at": None}
    due = client.post("/me/archive-reminder", headers=auth_headers).json()["due_at"]
    assert client.get("/me/archive-reminder", headers=auth_headers).json()["due_at"] is not None
    assert datetime.fromisoformat(due) > datetime.now(UTC) + timedelta(days=2)

    resync_reminder.send_reminders()
    assert user.email not in outbox  # not yet

    reminders.set_archive_reminder(db, user.id, datetime.now(UTC) - timedelta(minutes=1))
    resync_reminder.send_reminders()
    resync_reminder.send_reminders()
    [(subject, html, _)] = outbox[user.email]
    assert "archive" in subject
    assert 'href="https://chemins-communs.fr/strava"' in html
    assert client.get("/me/archive-reminder", headers=auth_headers).json() == {"due_at": None}


def test_cancel(client, auth_headers):
    client.post("/me/archive-reminder", headers=auth_headers)
    assert client.delete("/me/archive-reminder", headers=auth_headers).json() == {"due_at": None}
    assert client.get("/me/archive-reminder", headers=auth_headers).json() == {"due_at": None}


def test_needs_an_account(client):
    assert client.post("/me/archive-reminder").status_code == 401


def test_dropping_the_archive_cancels_the_reminder(client, auth_headers, db, monkeypatch):
    user = _me(db, auth_headers, client)
    client.post("/me/archive-reminder", headers=auth_headers)
    key = f"archive-intake/{user.id}/{uuid.uuid4()}.zip"
    row = PendingArchive(id=str(uuid.uuid4()), user_id=user.id, storage_backend="local", bucket_key=key,
                         status="awaiting_upload")
    db.add(row)
    db.commit()
    monkeypatch.setattr(archive_intake, "owns_key", lambda uid, k: True)
    monkeypatch.setattr(archive_intake, "archive_exists", lambda *a: True)
    monkeypatch.setattr(archive_intake, "archive_size", lambda *a: 10)
    resp = client.post("/imports/strava-archive/complete", headers=auth_headers,
                       json={"archive_id": row.id, "key": key})
    assert resp.status_code == 202, resp.text
    assert client.get("/me/archive-reminder", headers=auth_headers).json() == {"due_at": None}
    db.delete(row)
    db.commit()


# ── Account without any ride ─────────────────────────────────────────────────


def _archive(db, user: User, status: str, *, attempts: int = 0) -> None:
    db.add(PendingArchive(id=str(uuid.uuid4()), user_id=user.id, storage_backend="local", bucket_key="k",
                          status=status, attempts=attempts,
                          consent_id=archive_intake.record_consent(
                              db, user_id=user.id, source="manual_upload", consent_version="v",
                              consent_text="t", locale="fr")))
    db.commit()


def test_first_upload_goes_only_to_confirmed_empty_accounts(make_user, db, monkeypatch, outbox):
    monkeypatch.setenv("FIRST_UPLOAD_REMINDER", "true")
    empty, gave_up, gave_up_reaped = make_user(), make_user(), make_user()
    _archive(db, gave_up, "awaiting_upload")
    _archive(db, gave_up_reaped, "failed")
    others = {
        "too recent": make_user(days_old=1, confirmed_days_ago=1),
        "old address confirmed a moment ago": make_user(days_old=100, confirmed_days_ago=0),
        "address never confirmed": make_user(confirmed_days_ago=None),
        "no real address": make_user(domain="strava.local"),
        "unsubscribed": make_user(reminders_off_at=datetime.now(UTC)),
        "waiting for its archive": make_user(archive_reminder_due_at=datetime.now(UTC) + timedelta(days=2)),
        "has a ride": make_user(),
        "archive being imported": make_user(),
        "archive that could not be read": make_user(),
        "sent files, then deleted the rides": make_user(),
    }
    db.execute(
        sa_text("INSERT INTO activities (id, user_id, provider, sport, distance_m) "
                "VALUES (gen_random_uuid(), :u, 'test', 'road', 1)"), {"u": others["has a ride"].id})
    _archive(db, others["archive being imported"], "uploaded")
    _archive(db, others["archive that could not be read"], "failed", attempts=1)
    archive_intake.record_consent(
        db, user_id=others["sent files, then deleted the rides"].id, source="manual_upload",
        consent_version="v", consent_text="t", locale="fr")

    resync_reminder.send_reminders()
    resync_reminder.send_reminders()
    assert [len(outbox[u.email]) for u in (empty, gave_up, gave_up_reaped)] == [1, 1, 1]  # once, ever
    assert [why for why, u in others.items() if u.email in outbox] == []


def test_first_upload_is_spread_over_days(make_user, monkeypatch, outbox):
    """The login links share the mail provider's daily quota."""
    monkeypatch.setenv("FIRST_UPLOAD_REMINDER", "true")
    monkeypatch.setattr(resync_reminder, "FIRST_UPLOAD_PER_RUN", 2)
    resync_reminder.send_reminders()  # whatever the rest of the suite left
    users = [make_user() for _ in range(3)]
    assert resync_reminder.send_reminders(dry_run=True)["first-upload"].due >= 3
    assert resync_reminder.send_reminders()["first-upload"].sent == 2
    while resync_reminder.send_reminders()["first-upload"].sent:
        pass
    assert [len(outbox[u.email]) for u in users] == [1, 1, 1]


def test_first_upload_is_off_by_default_but_counted_by_a_dry_run(make_user, monkeypatch, outbox):
    monkeypatch.delenv("FIRST_UPLOAD_REMINDER", raising=False)
    user = make_user()
    assert "first-upload" not in resync_reminder.send_reminders()
    assert resync_reminder.send_reminders(dry_run=True)["first-upload"].due >= 1
    assert user.email not in outbox


def test_archive_reminder_replaces_the_first_upload_one(make_user, monkeypatch, outbox):
    monkeypatch.setenv("FIRST_UPLOAD_REMINDER", "true")
    user = make_user(archive_reminder_due_at=datetime.now(UTC) - timedelta(hours=1))
    resync_reminder.send_reminders()
    resync_reminder.send_reminders()
    assert len(outbox[user.email]) == 1
    assert "archive" in outbox[user.email][0][0]


def test_archive_reminder_replaces_the_yearly_one(make_user, db, outbox):
    """The rider who re-exports every year got both the same morning."""
    user = make_user(archive_reminder_due_at=datetime.now(UTC) - timedelta(hours=1))
    db.execute(
        sa_text("INSERT INTO activities (id, user_id, provider, source, contribute_heatmap, sport, distance_m, "
                "activity_date, geometry_geojson, created_at) VALUES (gen_random_uuid(), :u, 'manual_upload', "
                "'manual_upload', true, 'road', 1, now() - interval '2 years', :g, now() - interval '2 years')"),
        {"u": user.id, "g": '{"type":"LineString","coordinates":[[1,45],[1.01,45]]}'})
    db.commit()
    resync_reminder.send_reminders()
    resync_reminder.send_reminders()
    assert len(outbox[user.email]) == 1


def test_one_failure_does_not_stop_the_others_and_is_retried(make_user, monkeypatch, outbox):
    past = datetime.now(UTC) - timedelta(hours=1)
    bad, good = make_user(archive_reminder_due_at=past - timedelta(hours=1)), make_user(archive_reminder_due_at=past)
    ok = resync_reminder.send_email

    def flaky(to, *args, **kwargs):
        if to == bad.email:
            raise RuntimeError("boom")
        return ok(to, *args, **kwargs)

    monkeypatch.setattr(resync_reminder, "send_email", flaky)
    assert resync_reminder.send_reminders()["archive"].failed == 1
    assert good.email in outbox
    monkeypatch.setattr(resync_reminder, "send_email", ok)
    resync_reminder.send_reminders()
    assert len(outbox[bad.email]) == len(outbox[good.email]) == 1


# ── Unsubscribe ──────────────────────────────────────────────────────────────


def _path(link: str) -> str:
    return link.removeprefix("https://chemins-communs.fr")


def test_every_reminder_can_be_stopped_from_the_email(make_user, client, db, outbox):
    user = make_user(archive_reminder_due_at=datetime.now(UTC) - timedelta(hours=1))
    resync_reminder.send_reminders()
    [(_, html, headers)] = outbox[user.email]
    link = headers["List-Unsubscribe"].strip("<>")
    assert headers["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
    assert html.count(f'href="{link}"') == 2  # French and English

    # Opening the link (a mail scanner does it too) changes nothing.
    page = client.get(_path(link))
    assert page.status_code == 200 and "Ne plus recevoir" in page.text
    db.refresh(user)
    assert user.reminders_off_at is None

    # The mail client's button: a bare POST, no session.
    reminders.set_archive_reminder(db, user.id, datetime.now(UTC))
    done = client.post(_path(link), data={"List-Unsubscribe": "One-Click"})
    assert done.status_code == 200 and "plus de rappels" in done.text
    db.refresh(user)
    assert user.reminders_off_at is not None and user.archive_reminder_due_at is None

    # And the page's own button brings them back.
    again = re.search(r'action="([^"]+)"', done.text).group(1).replace("&amp;", "&")
    client.post(again)
    db.refresh(user)
    assert user.reminders_off_at is None


def test_the_page_tells_of_an_archive_reminder_still_to_come(make_user, client, db):
    """Unsubscribed, then asked for one: "no more reminders" was wrong."""
    user = make_user(reminders_off_at=datetime.now(UTC), archive_reminder_due_at=datetime.now(UTC) + timedelta(days=2))
    link = f"/email/unsubscribe?token={reminders.unsubscribe_token(db, user.id)}"
    assert "Ne plus recevoir" in client.get(link).text
    assert "plus de rappels" in client.post(link).text
    assert "plus de rappels" in client.get(link).text


def test_the_same_link_works_from_an_older_email(make_user, db):
    user = make_user()
    assert reminders.unsubscribe_token(db, user.id) == reminders.unsubscribe_token(db, user.id)


@pytest.mark.parametrize("token", ["", "x", '"><script>', "urn:uuid:00000000-0000-0000-0000-000000000000"])
def test_unknown_link(client, token):
    for resp in (client.get("/email/unsubscribe", params={"token": token}),
                 client.post("/email/unsubscribe", params={"token": token})):
        assert resp.status_code == 404
        assert "<script>" not in resp.text and "plus valable" in resp.text


def test_page_language(client):
    assert "no longer works" in client.get("/email/unsubscribe", headers={"Accept-Language": "en-GB,en"}).text


@pytest.mark.parametrize("render", [
    email_service.render_archive_reminder_email,
    email_service.render_first_upload_reminder_email,
    email_service.render_resync_reminder_email,
])
def test_emails_are_bilingual_and_readable_as_text(render):
    subject, html = render("https://chemins-communs.fr/email/unsubscribe?token=t")
    text = email_service.html_to_text(html)
    assert " / " in subject
    assert "Ne plus recevoir de rappels" in text and "Stop these reminders" in text
    assert "https://chemins-communs.fr/email/unsubscribe?token=t" in text


def test_headers_reach_the_mail_provider(monkeypatch):
    calls = []

    class Ok:
        status_code = 200

    monkeypatch.setattr(email_service, "TEST_MODE", False)
    monkeypatch.setattr(email_service, "RESEND_API_KEY", "k")
    monkeypatch.setattr(email_service.httpx, "post", lambda url, **kw: calls.append(kw["json"]) or Ok())
    headers = email_service.unsubscribe_headers("https://chemins-communs.fr/email/unsubscribe?token=t")
    assert email_service.send_email("a@example.com", "s", "<p>x</p>", headers=headers)
    assert email_service.send_email("a@example.com", "s", "<p>x</p>")
    assert calls[0]["headers"] == headers and "headers" not in calls[1]
