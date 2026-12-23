"""Recap email after a GPX / FIT drop, zoomed map link, plain-text part.

Before this, only a whole-archive import ended with an email. A rider who
dropped files through ``/imports/files`` got nothing once the page was closed,
every "see the map" link opened the map of France, and every email was
HTML-only.

The endpoint tests drive the REAL ``/imports/files`` handler; only
``send_email`` is replaced (no network).
"""
import datetime as dt
import itertools
import uuid

import gpxpy
import gpxpy.gpx
import pytest

from app.services import email as email_service
from app.services import import_recap

# A fictional spot, far from the other test fixtures.
LAT0, LON0 = 46.2, 2.1
_day = itertools.count()


def _gpx(lat0: float, lon0: float, *, dated: bool = True, n: int = 12) -> bytes:
    gpx = gpxpy.gpx.GPX()
    trk = gpxpy.gpx.GPXTrack(name="sortie")
    gpx.tracks.append(trk)
    seg = gpxpy.gpx.GPXTrackSegment()
    trk.segments.append(seg)
    # A different day per ride: two rides of one rider starting within five
    # minutes of each other with the same length are deduplicated as twins.
    start = dt.datetime(2026, 5, 1, 8, 0, tzinfo=dt.UTC) + dt.timedelta(days=next(_day))
    for i in range(n):
        seg.points.append(gpxpy.gpx.GPXTrackPoint(
            latitude=lat0 + i * 0.002,
            longitude=lon0 + i * 0.002,
            elevation=100 + i,
            time=start + dt.timedelta(seconds=30 * i) if dated else None,
        ))
    return gpx.to_xml().encode()


@pytest.fixture
def sent(monkeypatch):
    """Capture ``send_email`` calls as ``(to, subject, html)``."""
    calls: list[tuple[str, str, str]] = []

    def fake_send(to, subject, html, text=None):
        calls.append((to, subject, html))
        return True

    monkeypatch.setattr(email_service, "send_email", fake_send)
    return calls


def _drop(client, headers, files: list[bytes], *, locale: str = "fr", contribute: bool = True):
    """One batch the way the page sends it: one POST per file, consent on the
    first, ``rebuild_display`` on the last only."""
    consent_id = None
    for i, content in enumerate(files):
        data = {
            "sport": "road",
            "contribute_heatmap": str(contribute).lower(),
            "rebuild_display": str(i == len(files) - 1).lower(),
        }
        if consent_id is None:
            data |= {"consent_version": "v-test", "consent_text": "consent (ODbL)", "locale": locale}
        else:
            data["consent_id"] = consent_id
        resp = client.post(
            "/imports/files",
            headers=headers,
            data=data,
            files={"file": (f"{uuid.uuid4().hex}.gpx", content, "application/gpx+xml")},
        )
        assert resp.status_code == 202, resp.text
        assert resp.json()["imported"] == 1, resp.json()
        consent_id = resp.json()["consent_id"]


# ── The batch-end recap (real endpoint) ───────────────────────────────────────


def test_first_drop_sends_one_recap_with_a_link_framed_on_the_rides(client, auth_headers, sent):
    _drop(client, auth_headers, [_gpx(LAT0, LON0), _gpx(LAT0 + 0.05, LON0 + 0.05)])

    assert len(sent) == 1, "one email per batch, at its end — not one per file"
    to, subject, html = sent[0]
    assert to.endswith("@example.com")
    assert subject.startswith("2 sorties importées")
    assert "Bienvenue" in html
    assert "en général dans l'heure" in html
    # The link opens on the imported area, not on the bare map.
    assert "https://chemins-communs.fr/map?lat=46.2" in html
    assert "lon=2.1" in html and "zoom=" in html


def test_a_later_single_ride_sends_no_email(client, auth_headers, sent):
    _drop(client, auth_headers, [_gpx(LAT0, LON0)])
    assert len(sent) == 1, "the first contribution is the one that gets the recap"
    sent.clear()

    _drop(client, auth_headers, [_gpx(LAT0 + 0.3, LON0)])

    assert sent == [], "one ride after each outing must not mean one email each time"


def test_a_later_large_batch_sends_a_recap_without_the_welcome(client, auth_headers, sent, monkeypatch):
    monkeypatch.setattr(import_recap, "FILES_RECAP_MIN_IMPORTED", 3)
    _drop(client, auth_headers, [_gpx(LAT0, LON0)])
    sent.clear()

    _drop(client, auth_headers, [_gpx(LAT0 + 0.1 * k, LON0 + 0.3) for k in range(1, 4)], locale="en")

    assert len(sent) == 1
    _to, subject, html = sent[0]
    assert subject.startswith("3 rides imported")
    assert "Welcome" not in html
    assert "usually within the hour" in html


def test_a_drop_kept_private_never_promises_the_community_heatmap(client, auth_headers, sent):
    _drop(client, auth_headers, [_gpx(LAT0, LON0)], contribute=False)

    assert len(sent) == 1
    assert "Ma heatmap" in sent[0][2]
    assert "dans l'heure" not in sent[0][2]


def test_a_failing_mail_provider_never_fails_the_upload(client, auth_headers, monkeypatch):
    def boom(*_args, **_kwargs):
        raise RuntimeError("mail provider down")

    monkeypatch.setattr(email_service, "send_email", boom)

    _drop(client, auth_headers, [_gpx(LAT0, LON0)])  # asserts the 202 itself


def test_synthetic_addresses_get_no_recap(sent):
    assert import_recap.send_files_recap("someone", "123@strava.local", str(uuid.uuid4())) is False
    assert sent == []


# ── The rendered email ────────────────────────────────────────────────────────


def test_undated_rides_are_not_promised_to_the_public_map():
    _subject, html = email_service.render_files_done_email(imported=1, imported_undated=1)
    assert "sans date" in html
    assert "dans l'heure" not in html


def test_default_sport_rides_get_their_reclassify_line():
    _subject, html = email_service.render_files_done_email(imported=3, imported_default_sport=2)
    assert "<strong>2</strong> sorties vélo sans type précis" in html


def test_recap_points_to_the_calque_page_in_both_languages():
    for locale in ("fr", "en"):
        _subject, html = email_service.render_files_done_email(imported=1, locale=locale)
        assert 'href="https://chemins-communs.fr/calque"' in html


def test_archive_email_link_is_framed_when_a_view_is_known():
    view = email_service.MapView(lat=46.25, lon=2.15, zoom=10.5)
    _s, framed = email_service.render_archive_done_email(imported=2, skipped=0, failed=0, map_view=view)
    _s, bare = email_service.render_archive_done_email(imported=2, skipped=0, failed=0)
    assert 'href="https://chemins-communs.fr/map?lat=46.250&amp;lon=2.150&amp;zoom=10.5"' in framed
    assert 'href="https://chemins-communs.fr/map"' in bare


# ── Map framing ───────────────────────────────────────────────────────────────


def test_view_centres_on_the_box_and_zooms_out_as_it_grows():
    small = import_recap.view_for_extent(2.10, 46.20, 2.15, 46.25)
    wide = import_recap.view_for_extent(1.0, 45.0, 4.0, 48.0)
    assert (small.lat, small.lon) == (46.225, 2.125)
    assert small.zoom > wide.zoom


def test_a_single_point_does_not_open_at_street_level():
    assert import_recap.view_for_extent(2.1, 46.2, 2.1, 46.2).zoom == 13.0


def test_a_box_too_wide_to_frame_falls_back_to_the_bare_map():
    # Home rides plus one trip far away: the middle of the box is empty.
    assert import_recap.view_for_extent(-16.0, 28.0, 5.0, 49.0) is None
    assert email_service.map_url(None) == "https://chemins-communs.fr/map"


# ── Plain-text part ───────────────────────────────────────────────────────────


def test_plain_text_keeps_link_addresses_and_list_items():
    _subject, html = email_service.render_archive_done_email(
        imported=4, skipped=2, failed=0, imported_undated=1,
    )
    text = email_service.html_to_text(html)
    assert "<" not in text and "&amp;" not in text
    assert "Voir la carte (https://chemins-communs.fr/map)" in text
    assert "- 4 importées" in text
    assert "- 2 ignorées (hors-scope / doublons)" in text


def test_plain_text_never_rewrites_a_link_parameter_that_looks_like_an_entity():
    _subject, html = email_service.render_magic_link_email("https://example.org/v?t=abc&region=fr&copy=1")
    text = email_service.html_to_text(html)
    assert "Se connecter (https://example.org/v?t=abc&region=fr&copy=1)" in text


def test_every_email_goes_out_with_a_text_part(monkeypatch):
    posted: dict = {}

    class _Resp:
        status_code = 200
        text = ""

    def fake_post(_url, *, headers, json, timeout):
        posted.update(json)
        return _Resp()

    monkeypatch.setattr(email_service, "TEST_MODE", False)
    monkeypatch.setattr(email_service, "RESEND_API_KEY", "test-key")
    monkeypatch.setattr(email_service.httpx, "post", fake_post)

    subject, html = email_service.render_magic_link_email("https://chemins-communs.fr/auth/verify?t=abc")
    assert email_service.send_email("rider@example.com", subject, html) is True

    assert posted["html"] == html
    assert "Se connecter (https://chemins-communs.fr/auth/verify?t=abc)" in posted["text"]
    assert "<" not in posted["text"]
