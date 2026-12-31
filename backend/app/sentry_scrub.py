"""Sentry setup and scrubbing — no email, no place, no link token leaves the process.

Dropped at the source (:func:`init_sentry`): local variables of every stack
frame (they held the email, the trace, the SQL parameters) and request bodies.

Everything else goes through one rule, whatever the field (:func:`_redact`):

- an email address becomes ``[email]``;
- two coordinates side by side become a hash of their region (0.1°, 11 km), still
  good for grouping ("this region always fails"); one alone becomes ``[coord]``;
- a share or login token becomes ``[token]``;
- the name of a ride's file becomes ``[file]``: Garmin puts the address in it,
  people a place or a name;
- the values PostgreSQL quotes in its errors become ``[row]``.

A coordinate to 4 decimals is an 11 m square, often somebody's home.
"""
from __future__ import annotations

import hashlib
import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import sentry_sdk
from sentry_sdk.transport import Transport

from app.config import APP_VERSION

# Every pattern below is bounded: this runs on the event loop, on text a visitor
# can make as long as they like.

# Two numbers with 2 decimals or more side by side. A single decimal is a
# duration or a ratio, not a place.
_COORD_PAIR_RE = re.compile(
    r"(?<![\d.])(-?\d{1,3}\.\d{2,20})(?:[,;|/\s]|%2C|%20){1,4}(-?\d{1,3}\.\d{2,20})(?![\d.])", re.IGNORECASE
)
# A coordinate on its own: 4 decimals or more, whatever is around it. A clock
# time matches first, to be kept.
_CLOCK_OR_COORD_RE = re.compile(r"\d{2}:\d{2}:\d{2}\.\d+|(?<![\d.])-?\d{1,3}\.\d{4,}")
# lat=43.6, "lon": 3.87, longitude 3.8…: named, so removed at any precision.
_NAMED_COORD_RE = re.compile(
    r"((?<![a-z])(?:lat|lon|lng|latitude|longitude)[\"']?\s{0,3}(?:[=:]|%3D|\s)\s{0,3}[\"']?)-?\d{1,3}\.\d{1,20}",
    re.IGNORECASE,
)
_PLACE_KEY_RE = re.compile(r"lat|lon|lng", re.IGNORECASE)

# The end of an address; its beginning is read backwards from there (a pattern
# for the whole would try again from every letter of a long text). ``%40`` = @,
# ``%2540`` = the same encoded twice.
_AT_DOMAIN_RE = re.compile(r"(?:@|%(?:25)?40)(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}", re.IGNORECASE)
_LOCAL_PART_MAX = 64
# ``*``: the logs write ``j***@example.org`` (``email.mask_email``), and a domain
# of one's own is a name too.
_LOCAL_PART_PUNCTUATION = frozenset("._%+-*")

# The end of a ride's file name; its beginning is read backwards, like an address.
# ``.gz`` alone: ``safe_filename`` may cut the extension before it. Not the modules
# ``app.services.gpx…``, ``app.api.gpx…`` and ``gpxpy.gpx``.
_RIDE_FILE_RE = re.compile(
    r"(?<!app\.services)(?<!app\.api)(?<!gpxpy)\.(?:gpx|fit|tcx|kml|zip|gz)(?:\.gz)?(?![a-z0-9])", re.IGNORECASE
)
_FILE_NAME_MAX = 300
# "DETAIL:  Failing row contains (…)", "LINE 1: …VALUES ('Tour from home', …": the
# title of a ride, the start of its trace. A description in the row has line breaks.
_SQL_VALUES_RE = re.compile(
    r"\b(DETAIL|CONTEXT):.*?(?=\n(?:HINT|CONTEXT|\[SQL|\(Background)|\Z)|\b(LINE \d{1,6}):[^\n]*", re.DOTALL
)

# Shared "Ma heatmap" links: /s/{token}/… — the token IS the credential.
_SHARE_TOKEN_RE = re.compile(r"/s/[A-Za-z0-9_-]{16,}")
# The login link, in the address of the page that calls the API (Referer).
_TOKEN_PARAM_RE = re.compile(r"(token(?:=|%3D))[\w.%-]+", re.IGNORECASE)
# A bare share token: token_urlsafe(24) = exactly 32 URL-safe base64 characters.
# Not 32 hexadecimal ones: those are Sentry's own event and trace ids, without
# which it cannot file the error.
_BARE_TOKEN_RE = re.compile(r"^'?(?![0-9a-f]{32}'?$)[A-Za-z0-9_-]{32}'?$")
_TOKEN_KEYS = {"token", "share_token"}
# Sentry's own draw for the sampling, "0.678241": it reads it back as a number.
_SENTRY_KEYS = {"sample_rand"}


def hashed_bbox(*coords: float) -> str:
    """Stable 8-char identifier for one or more points, binned to 0.1°."""
    binned = ",".join(f"{round(c, 1):.1f}" for c in coords)
    return hashlib.sha256(binned.encode()).hexdigest()[:8]


def _hash_pair(m: re.Match[str]) -> str:
    a, b = float(m.group(1)), float(m.group(2))
    return f"bbox={hashed_bbox(a, b)}" if abs(a) <= 180 and abs(b) <= 180 else m.group(0)


def _drop_emails(s: str) -> str:
    kept, done = [], 0
    for m in _AT_DOMAIN_RE.finditer(s):
        start, limit = m.start(), max(done, m.start() - _LOCAL_PART_MAX)
        while start > limit and (s[start - 1].isalnum() or s[start - 1] in _LOCAL_PART_PUNCTUATION):
            start -= 1
        if start < m.start():
            kept += [s[done:start], "[email]"]
            done = m.end()
    return "".join([*kept, s[done:]])


def _drop_file_names(s: str) -> str:
    kept, done, seen = [], 0, 0
    for m in _RIDE_FILE_RE.finditer(s):
        # A quoted name may hold spaces.
        ends = s[m.end():m.end() + 1]
        stops = ends if ends and ends in "'\"" else " \t\n'\""
        start, limit = m.start(), max(seen, m.start() - _FILE_NAME_MAX)
        seen = m.end()
        while start > limit and s[start - 1] not in stops:
            start -= 1
        name = s[start:m.start()]
        if name.startswith("/") or "://" in name:
            start += name.rfind("/") + 1  # an address of the site: keep the page
        if start < m.start():
            kept += [s[done:start], "[file]", m.group()]
            done = m.end()
    return "".join([*kept, s[done:]])


def _redact_text(s: str) -> str:
    if "DETAIL:" in s or "CONTEXT:" in s or "LINE " in s:
        s = _SQL_VALUES_RE.sub(r"\1\2: [row]", s)
    if "@" in s or "40" in s:
        s = _drop_emails(s)
    if "." in s:
        s = _drop_file_names(s)
        s = _NAMED_COORD_RE.sub(r"\1[coord]", s)
        s = _COORD_PAIR_RE.sub(_hash_pair, s)
        s = _CLOCK_OR_COORD_RE.sub(lambda m: m.group(0) if ":" in m.group(0) else "[coord]", s)
    if "/s/" in s:
        s = _SHARE_TOKEN_RE.sub("/s/[token]", s)
    return _TOKEN_PARAM_RE.sub(r"\1[token]", s) if "token" in s.lower() else s


def _redact(value: Any, place: bool = False) -> Any:
    """``value`` without anything personal, keys included. ``place``: the number
    is in a list (a trace) or under a name like ``lat``, so round it to 11 km
    even when it has few decimals. Numbers stay numbers."""
    if isinstance(value, str):
        return "[token]" if _BARE_TOKEN_RE.match(value) else _redact_text(value)
    if isinstance(value, float):
        return round(value, 1) if abs(value) <= 180 and (place or round(value, 3) != value) else value
    if isinstance(value, dict):
        return {
            (_redact_text(k) if isinstance(k, str) else k):
                v if k in _SENTRY_KEYS
                else "[token]" if k in _TOKEN_KEYS and v
                else _redact(v, isinstance(k, str) and bool(_PLACE_KEY_RE.search(k)))
            for k, v in value.items()
        }
    if isinstance(value, (list, tuple)):
        return type(value)(_redact(v, True) for v in value)
    return value


def before_send(event: dict, hint: dict) -> dict | None:  # noqa: ARG001
    """Sentry ``before_send`` hook, for errors and for performance transactions."""
    return _redact(event)


def init_sentry(
    dsn: str, *, release: str, environment: str, traces_sample_rate: float,
    transport: type[Transport] | None = None,
) -> None:
    """Start Sentry with the settings the privacy page promises: an error says
    what broke and where, not whose email or which place."""
    sentry_sdk.init(
        dsn=dsn,
        release=release,
        environment=environment,
        traces_sample_rate=traces_sample_rate,
        send_default_pii=False,
        include_local_variables=False,
        max_request_body_size="never",
        before_send=before_send,
        before_send_transaction=before_send,
        transport=transport,
    )


def init_sentry_from_env() -> None:
    """Start Sentry when ``SENTRY_DSN`` is set. For every process: the web app, the
    worker and each job of ``app/jobs`` (its ``__main__`` block)."""
    dsn = os.environ.get("SENTRY_DSN", "")
    if dsn:
        init_sentry(
            dsn,
            release=APP_VERSION,
            environment=os.environ.get("ENV", "production"),
            traces_sample_rate=float(os.environ.get("SENTRY_TRACES_SAMPLE_RATE", "0.1")),
        )


@contextmanager
def child_process_errors() -> Iterator[None]:
    """For the body of a ``multiprocessing`` child: it starts without Sentry, and
    ends without sending what is pending. Its parent only sees an exit code."""
    init_sentry_from_env()
    try:
        yield
    except Exception as exc:
        sentry_sdk.capture_exception(exc)
        sentry_sdk.flush()
        raise
