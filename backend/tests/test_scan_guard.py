"""Vulnerability scanners are blocked after a few trap requests."""
import pytest

from app import scan_guard
from app.main import app

SCANNER = {"X-Forwarded-For": "203.0.113.7"}
VISITOR = {"X-Forwarded-For": "198.51.100.4"}


@pytest.mark.parametrize("path", [
    "/.env", "/.env.production", "/api/.env", "/.env_1", "/.git/HEAD", "/.git-credentials",
    "/.ssh/id_rsa", "/.aws/credentials", "/.claude/settings.json", "/xmlrpc.php", "/server.pem",
    "/private.key", "/dump.sql", "/config.yml.bak", "/wp-admin/", "/actuator/env",
    "/@fs/etc/passwd", "/.htaccess.bak",
])
def test_trap_paths(path):
    assert scan_guard.is_trap(path)


@pytest.mark.parametrize("path", [
    "/", "/map", "/robots.txt", "/sitemap.xml", "/openapi.json", "/.well-known/security.txt",
    "/me/heatmap/.pmtiles", "/tiles/heatmap-display.pmtiles", "/s/token/8/130/93.png",
    "/_next/static/chunks/0cz1d0mv5g_q7.js", "/environment", "/keys", "/routes/x/tags/v1.0/gpx",
])
def test_legitimate_paths(path):
    assert not scan_guard.is_trap(path)


def test_no_api_route_is_a_trap():
    assert [p for p in app.openapi()["paths"] if scan_guard.is_trap(p)] == []


def _scan(client, headers):
    for path in ("/.env", "/.git/HEAD", "/wp-login.php"):
        resp = client.get(path, headers=headers)
        assert resp.status_code == 429
        assert resp.headers["retry-after"] == str(scan_guard.BAN_SECONDS)


def test_scanner_is_blocked_everywhere_and_others_are_not(client):
    assert client.get("/health", headers=SCANNER).status_code == 200
    _scan(client, SCANNER)
    assert client.get("/health", headers=SCANNER).status_code == 429
    assert client.get("/tiles/x.json", headers=SCANNER).status_code == 429
    assert client.get("/health", headers=VISITOR).status_code == 200


def test_one_stray_path_even_repeated_does_not_ban(client):
    """An IP can be shared by a whole mobile carrier."""
    for _ in range(5):
        assert client.get("/.env", headers=VISITOR).status_code == 429
    assert client.get("/health", headers=VISITOR).status_code == 200


def test_spoofed_leading_hop_cannot_ban_someone_else(client):
    _scan(client, {"X-Forwarded-For": "198.51.100.4, 203.0.113.7"})
    assert client.get("/health", headers=VISITOR).status_code == 200
    assert client.get("/health", headers=SCANNER).status_code == 429


def test_ban_expires(client, monkeypatch):
    _scan(client, SCANNER)
    later = scan_guard.time.monotonic() + scan_guard.BAN_SECONDS + 1
    monkeypatch.setattr(scan_guard.time, "monotonic", lambda: later)
    assert client.get("/health", headers=SCANNER).status_code == 200


def test_another_site_cannot_get_its_visitors_banned(client):
    _scan(client, {**VISITOR, "Sec-Fetch-Site": "cross-site"})
    assert client.get("/health", headers=VISITOR).status_code == 200


def test_memory_is_bounded(monkeypatch):
    monkeypatch.setattr(scan_guard, "MAX_CLIENTS", 3)
    for i in range(5):
        scan_guard._record_trap(f"192.0.2.{i}", "/.env")
    assert list(scan_guard._clients) == ["192.0.2.2", "192.0.2.3", "192.0.2.4"]
