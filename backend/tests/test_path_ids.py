"""A malformed id in a URL answers 404, never a PostgreSQL DataError (500)."""
import re

import pytest

from app.main import app

_METHODS = {"get", "post", "put", "patch", "delete"}
_ROUTES_WITH_ID = sorted(
    (method.upper(), path)
    for path, operations in app.openapi()["paths"].items()
    if re.search(r"\{\w+_id\}", path)
    for method in operations
    if method in _METHODS
)


def test_routes_are_discovered():
    """Guards the parametrized test below against silently covering nothing."""
    assert ("GET", "/routes/{route_id}") in _ROUTES_WITH_ID
    assert ("GET", "/collections/{collection_id}") in _ROUTES_WITH_ID
    assert ("GET", "/trips/{trip_id}") in _ROUTES_WITH_ID


@pytest.mark.parametrize(("method", "path"), _ROUTES_WITH_ID)
def test_malformed_id_is_404(client, auth_headers, method, path):
    resp = client.request(method, re.sub(r"\{\w+\}", "1", path), headers=auth_headers)
    assert resp.status_code == 404


@pytest.mark.parametrize("bad_id", [
    "postman.json",
    "urn:uuid:00000000-0000-4000-8000-000000000000",
    "00000000-0000-4000-8000-000000000000%0A",
    "00000000-0000-4000-8000-000000000000%00",
])
def test_other_malformed_shapes_are_404(client, bad_id):
    assert client.get(f"/routes/{bad_id}").status_code == 404


def test_unknown_uuid_still_reaches_the_handler(client):
    resp = client.get("/routes/00000000-0000-4000-8000-000000000000")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Route not found"
