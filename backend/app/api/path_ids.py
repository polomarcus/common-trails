"""Reject malformed ids in URL paths before any handler runs.

Every ``{..._id}`` path parameter of the API is the UUID primary key of a row.
Handlers receive it as ``str`` and pass it to PostgreSQL, which raises a
``DataError`` (HTTP 500) on anything that is not a UUID: ``/routes/1``,
``/collections/postman.json``… Such an id cannot match a row, so the answer is
the same 404 as for an unknown one.
"""
import re

from fastapi import HTTPException, Request

_UUID_RE = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE)


async def reject_malformed_path_ids(request: Request) -> None:
    """App-wide dependency: 404 when a ``*_id`` path parameter is not a UUID."""
    for name, value in request.path_params.items():
        if name.endswith("_id") and not _UUID_RE.fullmatch(str(value)):
            raise HTTPException(status_code=404, detail="Not found")
