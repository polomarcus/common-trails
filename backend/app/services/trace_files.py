"""Which files are activity traces, and which parser reads them.

One place for the two questions every import path asks (``/imports/files``,
the zip parser, the archive job): is this name a trace we can read, and what
does it contain. Adding a format here adds it everywhere.

No import of the parsers at module level: ``app.services.gpx`` uses this module.
"""
from __future__ import annotations

import gzip
import io
from datetime import datetime
from typing import TypedDict

# Extensions of a readable activity file. Each may also come gzipped
# (``.fit.gz``): that is how Strava ships the original files of an export.
TRACE_EXTENSIONS: tuple[str, ...] = (".gpx", ".fit", ".tcx")


class UnzippedTooLargeError(ValueError):
    """A gzipped trace larger than the single-file cap once decompressed."""


class ParsedTrace(TypedDict, total=False):
    """What the GPX, FIT and TCX parsers return for one activity."""

    name: str
    geometry_geojson: str | None
    distance_m: float | None
    elevation_gain_m: float | None
    file_hash: str
    coord_count: int
    invalid_point_count: int
    activity_date: datetime | None
    start_time: datetime | None
    # Sport written by the device (FIT session, TCX ``Sport``).
    sport: str | None
    # Sport read from the GPX ``<trk><type>``, and that raw value.
    sport_from_gpx: str | None
    track_type: str | None
    # Set when the file must not be imported: a reason for humans, a stable
    # code for the callers.
    skip_reason: str
    skip_code: str
    skip_track_type: str


def trace_extension(filename: str | None) -> str | None:
    """``".gpx"`` / ``".fit"`` / ``".tcx"`` for a readable trace, gzipped or
    not; ``None`` for anything else."""
    low = (filename or "").strip().lower().removesuffix(".gz")
    return next((ext for ext in TRACE_EXTENSIONS if low.endswith(ext)), None)


def gunzip_bounded(raw: bytes) -> bytes:
    """Decompress under a hard read budget: a 10 MB gzip of repeated bytes can
    expand to ~10 GB, so never decompress before knowing the size.

    Raises ``UnzippedTooLargeError`` above the single-file cap, and
    ``OSError`` / ``EOFError`` on a corrupted stream."""
    from app.services import gpx as gpx_service

    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as gz:
        content = gz.read(gpx_service.MAX_GPX_SIZE + 1)
    if len(content) > gpx_service.MAX_GPX_SIZE:
        raise UnzippedTooLargeError(f"decompressed size > {gpx_service.MAX_GPX_SIZE} bytes")
    return content


def parse_trace(content: bytes, filename: str, *, bounded: bool = True) -> ParsedTrace:
    """Parse one (already decompressed) activity file with the parser of its
    extension. ``bounded``: see :func:`app.services.gpx.parse_gpx`."""
    ext = trace_extension(filename)
    if ext == ".fit":
        from app.services.fit_parser import parse_fit

        return parse_fit(content, bounded=bounded)
    if ext == ".tcx":
        from app.services.tcx_parser import parse_tcx

        return parse_tcx(content, bounded=bounded)
    from app.services.gpx import parse_gpx

    return parse_gpx(content, bounded=bounded)
