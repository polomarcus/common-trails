"""Pytest configuration and shared fixtures."""
import os
import subprocess
import tempfile
from pathlib import Path

import pytest
import sentry_sdk
from fastapi.testclient import TestClient
from sentry_sdk.transport import Transport
from sqlalchemy import create_engine
from sqlalchemy import text as sa_text
from sqlalchemy.engine import make_url

# Force test mode before importing anything
os.environ["TEST_MODE"] = "true"
os.environ["DFCI_ENABLED"] = "false"  # no Overpass calls for DFCI in tests
os.environ["DFCI_HERAULT_ENABLED"] = "false"  # no API calls for DFCI Hérault in tests
os.environ["SKIP_BACKGROUND_LOAD"] = "true"  # skip entire _background_data_load in TestClient lifespan
os.environ["RATELIMIT_ENABLED"] = "false"  # disable rate limiting in tests (test_security.py re-enables explicitly)
os.environ.setdefault("JWT_SECRET", "test-secret-do-not-use-in-prod-32-bytes-or-more")
os.environ.setdefault(
    "DATABASE_URL",
    "postgresql://postgres:postgres@db:5432/common_trails",
)

# A folder of its own: one test drops an index.html there, which would change what
# "/" answers to the tests of another worker.
os.environ["FRONTEND_DIR"] = tempfile.mkdtemp(prefix="ct-static-")


def _create_database(name: str, template: str = "template1") -> None:
    admin = create_engine(_SHARED_DB, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.execute(sa_text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        conn.execute(sa_text(f'CREATE DATABASE "{name}" TEMPLATE "{template}"'))
    admin.dispose()


# ``pytest -n N``: every worker has its own database, and every test FILE starts on
# a freshly migrated one (``_fresh_database``). Files land on the workers in any
# order: in a shared database, one that counts rows, scans a whole table or replays
# a migration would pass or fail depending on its neighbours.
_WORKER = os.environ.get("PYTEST_XDIST_WORKER")
_SHARED_DB = make_url(os.environ["DATABASE_URL"])
_OWN_DB = f"{_SHARED_DB.database}_{_WORKER}"
if _WORKER:
    _create_database(f"{_OWN_DB}_migrated")
    subprocess.run(
        ["alembic", "upgrade", "head"], cwd=Path(__file__).resolve().parents[1], check=True,
        stdout=subprocess.DEVNULL,
        env={**os.environ, "DATABASE_URL": _SHARED_DB.set(
            database=f"{_OWN_DB}_migrated").render_as_string(hide_password=False)},
    )
    # Already there when the files are loaded: some check it then, and skip without it.
    _create_database(_OWN_DB, template=f"{_OWN_DB}_migrated")
    os.environ["DATABASE_URL"] = _SHARED_DB.set(database=_OWN_DB).render_as_string(hide_password=False)

from app import scan_guard  # noqa: E402
from app.db.session import engine  # noqa: E402
from app.main import app  # noqa: E402
from app.rate_limit import limiter  # noqa: E402
from app.sentry_scrub import init_sentry  # noqa: E402

# Force-disable rate limiting after import (module-level flag may differ from env var)
limiter.enabled = False


@pytest.fixture(scope="module", autouse=True)
def _fresh_database() -> None:
    if _WORKER:
        engine.dispose()
        _create_database(_OWN_DB, template=f"{_OWN_DB}_migrated")


@pytest.fixture(scope="session")
def client() -> TestClient:
    """FastAPI test client (synchronous)."""
    return TestClient(app, raise_server_exceptions=True)


@pytest.fixture(autouse=True)
def _reset_rate_limiter_and_cookies(client):
    """Ensure rate limiter is disabled and cookies are cleared before each test."""
    limiter.enabled = False
    scan_guard.reset()
    client.cookies.clear()
    yield
    limiter.enabled = False


@pytest.fixture
def auth_headers(client: TestClient) -> dict[str, str]:
    """Register a fresh test user and return Authorization headers."""
    import uuid

    email = f"test_{uuid.uuid4().hex[:8]}@example.com"
    resp = client.post(
        "/auth/register",
        json={"email": email, "password": "testpass123", "username": f"user_{uuid.uuid4().hex[:6]}"},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def sentry_events():
    """What the backend would really send to Sentry, after the filter."""
    events: list[dict] = []

    class Kept(Transport):
        def capture_envelope(self, envelope) -> None:
            events.append({"header": envelope.headers.get("trace")})
            events.extend(i.payload.json for i in envelope.items if i.payload.json)

    init_sentry("https://key@example.invalid/1", release="test", environment="test",
                traces_sample_rate=1.0, transport=Kept)
    yield events
    sentry_sdk.get_global_scope().set_client(None)
