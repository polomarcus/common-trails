"""What the daily job erases (``app.services.retention``): real routes, real rows,
real job; only the emails are replaced."""
import json
import re
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text as sa_text

from app.db.models import MagicLinkToken, Route, RouteVersion, User
from app.db.session import SessionLocal
from app.jobs import resync_reminder
from app.services import my_heatmap_files, reminders
from app.services.retention import RESTORE_DAYS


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


LINE = json.dumps({"type": "LineString", "coordinates": [[3.0, 43.0], [3.1, 43.1], [3.2, 43.2]]})


@pytest.fixture
def other_headers(client) -> dict[str, str]:
    name = f"other_{uuid.uuid4().hex[:8]}"
    resp = client.post("/auth/register", json={
        "email": f"{name}@example.com", "password": "testpass123", "username": name,
    })
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _post(client, headers, path: str, **body) -> dict:
    resp = client.post(path, json=body, headers=headers)
    assert resp.status_code == 201, resp.text
    return resp.json()


def _route(client, headers) -> str:
    return _post(client, headers, "/routes", name="R", visibility="public", geometry_geojson=LINE)["id"]


def _delete(client, db, headers, route_id: str, *, days_ago: float) -> None:
    assert client.delete(f"/routes/{route_id}", headers=headers).status_code == 204
    db.execute(sa_text("UPDATE routes SET deleted_at = :at WHERE id = :id"),
               {"at": datetime.now(UTC) - timedelta(days=days_ago), "id": route_id})
    db.commit()


def _stored(db, *route_ids: str) -> set[str]:
    db.expire_all()
    return {row.id for row in db.query(Route.id).filter(Route.id.in_(route_ids))}


def test_a_route_is_erased_once_it_cannot_be_restored(client, db, auth_headers, other_headers, monkeypatch):
    kept, restorable, gone = (_route(client, auth_headers) for _ in range(3))
    _delete(client, db, auth_headers, restorable, days_ago=RESTORE_DAYS - 0.1)
    _delete(client, db, auth_headers, gone, days_ago=RESTORE_DAYS + 0.1)

    _run_job(monkeypatch, "--dry-run")
    assert _stored(db, kept, restorable, gone) == {kept, restorable, gone}

    _run_job(monkeypatch)
    assert _stored(db, kept, restorable, gone) == {kept, restorable}
    assert db.query(RouteVersion).filter(RouteVersion.route_id == gone).count() == 0
    # What the owner still sees in the recycle bin does come back.
    assert client.post(f"/routes/{restorable}/restore", headers=auth_headers).status_code == 200
    assert client.post(f"/routes/{gone}/restore", headers=auth_headers).status_code == 404
    # Its link stays dead: nobody who kept it can put a route of theirs behind it.
    draft = {"name": "D", "geometry_geojson": LINE}
    assert client.put(f"/me/drafts/{gone}", json=draft, headers=other_headers).status_code == 404
    assert _stored(db, gone) == set()


def test_what_others_made_from_an_erased_route_stays(client, db, auth_headers, other_headers, monkeypatch):
    original = _route(client, auth_headers)
    version = client.get(f"/routes/{original}/versions", headers=auth_headers).json()[0]["id"]
    _post(client, auth_headers, f"/routes/{original}/tags", tag="v1", version_id=version)
    _post(client, auth_headers, f"/routes/{original}/annotations", lon=3.0, lat=43.0)

    copy, copy_also_gone = (_post(client, other_headers, f"/routes/{original}/fork")["id"] for _ in range(2))
    _post(client, other_headers, f"/routes/{original}/suggestions", title="S")
    collection = _post(client, other_headers, "/me/collections", name="C")["id"]
    for route_id in (original, copy):
        _post(client, other_headers, f"/me/collections/{collection}/routes", route_id=route_id)
    trip = _post(client, other_headers, "/trips", name="T")["id"]
    _post(client, other_headers, f"/trips/{trip}/stages", route_id=original, title="Jour 1")

    before = client.get(f"/routes/{copy}", headers=other_headers).json()
    assert before["forked_from_id"] == original
    _delete(client, db, auth_headers, original, days_ago=RESTORE_DAYS + 1)
    _delete(client, db, other_headers, copy_also_gone, days_ago=RESTORE_DAYS + 1)

    _run_job(monkeypatch)

    assert _stored(db, original, copy, copy_also_gone) == {copy}
    # The same copy, "last changed" included: it only stops naming the original.
    assert client.get(f"/routes/{copy}", headers=other_headers).json() == {**before, "forked_from_id": None}
    assert client.get(f"/routes/{copy}/gpx", headers=other_headers).status_code == 200
    routes = client.get(f"/me/collections/{collection}", headers=other_headers).json()["routes"]
    assert [r["id"] for r in routes] == [copy]
    stage, = client.get(f"/trips/{trip}", headers=other_headers).json()["stages"]
    assert (stage["title"], stage["route_id"]) == ("Jour 1", None)


@pytest.mark.parametrize("args", [(), ("--dry-run",)])
def test_the_daily_job_asks_for_the_private_map_files_out_of_date(db, user, monkeypatch, tmp_path, args):
    """A rebuild that failed after a deletion leaves the ride in the file; the
    owner may never open the map again."""
    monkeypatch.setenv("MY_HEATMAP_FILES_ENABLED", "true")
    monkeypatch.setenv("MY_HEATMAP_LOCAL_DIR", str(tmp_path))
    asked: list[tuple[str, str]] = []
    monkeypatch.setattr(my_heatmap_files, "_recorder", asked)
    db.execute(sa_text("INSERT INTO my_heatmap_files (user_id, data_rev, built_rev, version) "
                       "VALUES (:u, 2, 1, 'r1-0000000000000000')"), {"u": user.id})
    db.commit()
    try:
        _run_job(monkeypatch, *args)
        assert asked == ([] if args else [(str(user.id), "daily")])
    finally:
        db.execute(sa_text("DELETE FROM my_heatmap_files WHERE user_id = :u"), {"u": user.id})
        db.commit()
