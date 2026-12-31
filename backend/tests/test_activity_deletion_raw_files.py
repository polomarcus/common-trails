"""Deleting an activity also deletes the raw file it was read from.

The row used to go and the original GPX used to stay in the uploads bucket, with
its un-masked start and end. Real endpoint, real DB; only Cloud Storage is faked
(an in-memory bucket behind the two clients the services use).
"""
import logging
import uuid

import pytest
from google.api_core.exceptions import Forbidden, NotFound

from app.db.models import Activity, PendingArchiveFile
from app.db.session import SessionLocal
from app.services import activity_deletion, archive_intake, gpx_archive, gpx_backup
from tests.test_me_activities_delete import (
    _make_gpx_bytes,
    _register_second_user,
    _row_counts,
    _unique_start,
    _upload,
)


class FakeBlob:
    def __init__(self, bucket: "FakeBucket", name: str):
        self.bucket, self.name = bucket, name

    def upload_from_string(self, content, content_type=None):
        self.bucket.objects[self.name] = content

    def exists(self) -> bool:
        return self.name in self.bucket.objects

    def delete(self):
        if self.bucket.refuses:
            raise Forbidden("storage.objects.delete denied")
        if self.name not in self.bucket.objects:
            raise NotFound(self.name)
        del self.bucket.objects[self.name]


class FakeBucket:
    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.refuses = False

    def blob(self, name: str) -> FakeBlob:
        return FakeBlob(self, name)

    def list_blobs(self, prefix: str = ""):
        return (FakeBlob(self, n) for n in sorted(self.objects) if n.startswith(prefix))


@pytest.fixture
def bucket(monkeypatch) -> FakeBucket:
    fake = FakeBucket()

    class Client:
        def bucket(self, _name: str) -> FakeBucket:
            return fake

    monkeypatch.setenv("UPLOADS_BUCKET", "uploads-test")
    monkeypatch.delenv("GPX_BACKUP_BUCKET", raising=False)
    monkeypatch.setattr(gpx_archive, "UPLOADS_BUCKET", "uploads-test")
    monkeypatch.setattr(archive_intake, "UPLOADS_BUCKET", "uploads-test")
    monkeypatch.setattr(gpx_archive, "_gcs_client", Client())
    monkeypatch.setattr("google.cloud.storage.Client", Client)
    return fake


def _activity(activity_id: str) -> Activity:
    db = SessionLocal()
    try:
        return db.query(Activity).filter(Activity.id == activity_id).one()
    finally:
        db.close()


def _uploaded(client, headers, bucket: FakeBucket, name: str) -> tuple[str, Activity]:
    """An imported ride, with its backup (not written in TEST_MODE) in place."""
    activity_id = _upload(client, headers, name, *_unique_start())
    act = _activity(activity_id)
    bucket.objects[f"{act.user_id}/{act.file_hash}.gpx"] = b"backup"
    return activity_id, act


def test_the_raw_files_go_with_the_activity(client, auth_headers, bucket):
    activity_id, act = _uploaded(client, auth_headers, bucket, "Raw Gone")
    folder = f"gpx-archive/{act.user_id}/{activity_id}/"
    assert any(n.startswith(folder) for n in bucket.objects), "the upload must archive its raw file"

    assert client.delete(f"/me/activities/{activity_id}", headers=auth_headers).status_code == 204

    assert bucket.objects == {}


def test_nothing_else_is_deleted(client, auth_headers, bucket):
    """Other rides, whole archives, other users: untouched."""
    activity_id, act = _uploaded(client, auth_headers, bucket, "Raw Mine")
    _uploaded(client, auth_headers, bucket, "Raw My Other Ride")
    _uploaded(client, _register_second_user(client), bucket, "Raw Someone Else")
    uid = act.user_id
    bucket.objects[f"gpx-archive/{uid}/bundle-0123456789abcdef/rides.zip"] = b"zip"
    bucket.objects[f"archive-intake/{uid}/{uuid.uuid4()}.zip"] = b"zip"
    mine = {n for n in bucket.objects if activity_id in n or act.file_hash in n}
    assert len(mine) == 2
    others = {n: c for n, c in bucket.objects.items() if n not in mine}

    assert client.delete(f"/me/activities/{activity_id}", headers=auth_headers).status_code == 204

    assert bucket.objects == others


def test_a_refused_deletion_deletes_no_file(client, auth_headers, bucket):
    activity_id, _ = _uploaded(client, auth_headers, bucket, "Raw Not Yours")
    before = dict(bucket.objects)
    stranger = _register_second_user(client)
    assert client.delete(f"/me/activities/{activity_id}", headers=stranger).status_code == 404
    assert bucket.objects == before


@pytest.mark.parametrize(("path", "test_mode"), [
    ("/gpx/upload", True),
    ("/gpx/upload", False),  # production: also stores the backup copy
    ("/imports/files", True),
])
def test_a_file_stored_after_the_deletion_does_not_stay(
    client, auth_headers, bucket, monkeypatch, path, test_mode,
):
    """The raw file is stored once the response is sent. A ride deleted in between
    had nothing to erase yet: the late file must not outlive it."""
    monkeypatch.setattr("app.config.TEST_MODE", test_mode)
    monkeypatch.setattr("app.api.gpx_upload.request_community_rebuild", lambda: "queued")
    backups = []
    backup = gpx_backup.backup_gpx

    async def backed_up(user_id, file_hash, content):
        backups.append(await backup(user_id, file_hash, content))

    monkeypatch.setattr(gpx_backup, "backup_gpx", backed_up)
    archived = []

    def deleted_just_before(user_id, activity_id, filename, content):
        assert client.delete(f"/me/activities/{activity_id}", headers=auth_headers).status_code == 204
        archive(user_id, activity_id, filename, content)
        archived.append((activity_id, dict(bucket.objects)))

    archive = gpx_archive.archive_gpx
    module = "gpx_upload" if path == "/gpx/upload" else "imports"
    monkeypatch.setattr(f"app.api.{module}.archive_gpx", deleted_just_before)
    resp = client.post(
        path, headers=auth_headers, data={"sport": "gravel"},
        files={"file": ("late.gpx", _make_gpx_bytes("Raw Late", *_unique_start()), "application/gpx+xml")},
    )
    assert resp.status_code < 300, resp.text

    [(activity_id, stored)] = archived
    assert any(activity_id in name for name in stored), "the late file was stored"
    assert backups == ([] if test_mode else [True])
    assert _row_counts(activity_id) == (0, 0)
    assert bucket.objects == {}


def test_the_late_backup_goes_too_and_a_living_ride_keeps_its_files(client, auth_headers, bucket):
    activity_id, act = _uploaded(client, auth_headers, bucket, "Raw Alive")
    before = dict(bucket.objects)
    activity_deletion.delete_raw_files_if_activity_gone(act.user_id, activity_id, act.file_hash)
    assert bucket.objects == before

    gone = str(uuid.uuid4())
    bucket.objects[f"{act.user_id}/hash-of-a-deleted-ride.gpx"] = b"late"
    activity_deletion.delete_raw_files_if_activity_gone(act.user_id, gone, "hash-of-a-deleted-ride")
    assert bucket.objects == before


def test_two_cleanings_of_the_same_folder_do_not_get_in_each_other_s_way(bucket, monkeypatch):
    """The deletion and the end of an upload may list the same files: the one that
    comes second finds some gone, and still deletes the others."""
    folder = gpx_archive.activity_prefix("user", "ride")
    bucket.objects.update({f"{folder}a.gpx": b"1", f"{folder}b.gpx": b"2"})
    listed = list(bucket.list_blobs(prefix=folder))
    monkeypatch.setattr(bucket, "list_blobs", lambda prefix: listed)
    del bucket.objects[f"{folder}a.gpx"]
    gpx_archive.delete_activity_files("user", "ride")
    assert bucket.objects == {}


def test_when_in_doubt_the_late_check_keeps_the_file(bucket, monkeypatch, caplog):
    """The database does not answer: nothing says the ride is gone."""
    def down():
        raise RuntimeError("database down")

    session = SessionLocal()
    monkeypatch.setattr(session, "query", lambda *_: down())
    monkeypatch.setattr(activity_deletion, "SessionLocal", lambda: session)
    activity_id = str(uuid.uuid4())
    bucket.objects[f"gpx-archive/user/{activity_id}/ride.gpx"] = b"raw"
    before = dict(bucket.objects)
    with caplog.at_level(logging.ERROR, logger="app.services.activity_deletion"):
        activity_deletion.delete_raw_files_if_activity_gone("user", activity_id)
    assert bucket.objects == before
    assert any(activity_id in r.getMessage() for r in caplog.records)


def test_the_backup_stays_while_another_activity_needs_it(client, auth_headers, bucket):
    activity_id, act = _uploaded(client, auth_headers, bucket, "Raw Shared")
    backup = f"{act.user_id}/{act.file_hash}.gpx"
    db = SessionLocal()
    try:
        twin = Activity(user_id=act.user_id, provider="file", sport="gravel", file_hash=act.file_hash)
        db.add(twin)
        db.commit()
        twin_id = twin.id
    finally:
        db.close()

    assert client.delete(f"/me/activities/{activity_id}", headers=auth_headers).status_code == 204
    assert set(bucket.objects) == {backup}
    assert client.delete(f"/me/activities/{twin_id}", headers=auth_headers).status_code == 204
    assert bucket.objects == {}


def test_files_of_the_retired_member_queue_go_too(client, auth_headers, bucket):
    activity_id, act = _uploaded(client, auth_headers, bucket, "Raw Member")
    member_id = str(uuid.uuid4())
    backend, key = archive_intake.store_member(act.user_id, member_id, "123.gpx", b"raw")
    assert f"archive-intake/{key}" in bucket.objects
    db = SessionLocal()
    try:
        db.add(PendingArchiveFile(
            id=member_id, user_id=act.user_id, storage_backend=backend, storage_key=key,
            original_filename="activities/123.gpx", status="done", activity_id=activity_id,
        ))
        db.commit()
    finally:
        db.close()

    assert client.delete(f"/me/activities/{activity_id}", headers=auth_headers).status_code == 204

    assert bucket.objects == {}
    db = SessionLocal()
    try:
        assert db.query(PendingArchiveFile).filter(PendingArchiveFile.id == member_id).count() == 0
    finally:
        db.close()


def test_a_storage_refusal_is_reported_not_swallowed(client, auth_headers, bucket, caplog):
    """The ride leaves the map anyway; the leftover is an ERROR (Sentry) that
    names every place to clean by hand."""
    activity_id, act = _uploaded(client, auth_headers, bucket, "Raw Refused")
    bucket.refuses = True
    with caplog.at_level(logging.ERROR, logger="app.services.activity_deletion"):
        resp = client.delete(f"/me/activities/{activity_id}", headers=auth_headers)
    assert resp.status_code == 204
    assert _row_counts(activity_id) == (0, 0)
    said = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert any(f"gpx-archive/{act.user_id}/{activity_id}/" in m for m in said)
    assert any(f"{act.user_id}/{act.file_hash}.gpx" in m for m in said)


def test_a_local_backup_is_deleted_too(client, auth_headers, monkeypatch, tmp_path):
    monkeypatch.setenv("GPX_BACKUP_BUCKET", str(tmp_path))
    activity_id = _upload(client, auth_headers, "Raw Local", *_unique_start())
    act = _activity(activity_id)
    stored = tmp_path / act.user_id / f"{act.file_hash}.gpx"
    stored.parent.mkdir(parents=True)
    stored.write_bytes(_make_gpx_bytes("x", 0, 0))
    assert client.delete(f"/me/activities/{activity_id}", headers=auth_headers).status_code == 204
    assert not stored.exists()
