"""Block vulnerability scanners as soon as they show themselves.

Nobody using the site asks for ``/.env``, ``/.git/config`` or ``/wp-login.php``.
Such a request is always refused (429), before routing or any database access,
and ``TRAPS_BEFORE_BAN`` DIFFERENT ones get the client refused on every path for
``BAN_SECONDS``. One is not enough to ban: an IP can be shared (mobile carrier,
office) and a single stray link must not cut everybody off. A scanner sends
dozens within seconds.

In memory on purpose: the web service runs a single instance with one worker,
and losing the list on a deploy costs nothing. 404/401 responses are NOT
counted: an anonymous visitor gets some in normal use, and a mobile carrier's
IP is shared by many people.
"""
import logging
import re
import time
from dataclasses import dataclass, field

from starlette.requests import Request
from starlette.responses import JSONResponse

from app.rate_limit import _get_real_ip

logger = logging.getLogger(__name__)

TRAPS_BEFORE_BAN = 3
BAN_SECONDS = 900  # also how long a trap request is remembered
MAX_CLIENTS = 10_000  # bounded memory: the oldest entry is dropped first

# Explicit names rather than "any dotfile": a bug on our side building
# "/x/.pmtiles" from an empty id must not ban a real visitor.
_TRAP_RE = re.compile(
    r"""
      /\.(?:env|git|svn|hg|ssh|aws|kube|docker|terraform|vscode|cursor|claude
           |npmrc|pypirc|netrc|s3cfg|ht(?:access|passwd)|bash_history)(?:[/._~-]|$)
    | /\.git-credentials$
    | \.(?:php\d?|aspx?|jsp|cgi|pem|key|sql|bak)$
    | /(?:wp-(?:admin|content|includes)|phpmyadmin|cgi-bin|actuator)(?:/|$)
    | /@fs/
    | /etc/passwd
    | /id_(?:rsa|dsa|ecdsa|ed25519)$
    """,
    re.VERBOSE | re.IGNORECASE,
)


@dataclass
class _Client:
    expires: float  # monotonic
    traps: set[int] = field(default_factory=set)  # hashes of the paths, at most TRAPS_BEFORE_BAN


_clients: dict[str, _Client] = {}  # by IP, oldest first


def is_trap(path: str) -> bool:
    return _TRAP_RE.search(path) is not None


def reset() -> None:
    _clients.clear()


def _current(ip: str) -> _Client | None:
    client = _clients.get(ip)
    if client is not None and time.monotonic() >= client.expires:
        del _clients[ip]
        return None
    return client


def _is_banned(ip: str) -> bool:
    client = _current(ip)
    return client is not None and len(client.traps) >= TRAPS_BEFORE_BAN


def _record_trap(ip: str, path: str) -> None:
    client = _current(ip)
    if client is None:
        while len(_clients) >= MAX_CLIENTS:
            del _clients[next(iter(_clients))]
        client = _clients[ip] = _Client(expires=time.monotonic() + BAN_SECONDS)
    client.traps.add(hash(path))
    if len(client.traps) >= TRAPS_BEFORE_BAN:
        client.expires = time.monotonic() + BAN_SECONDS
        logger.info("scan_guard: client blocked for %d s", BAN_SECONDS)


class ScanGuardMiddleware:
    """Pure ASGI, outermost: a banned client reaches nothing, tiles included."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        ip = _get_real_ip(request)
        if not _is_banned(ip):
            if not is_trap(scope["path"]):
                await self.app(scope, receive, send)
                return
            # Another site can make its visitors' browsers load our /.env
            # (<img>, link): refuse the request, but hold nothing against them.
            if request.headers.get("sec-fetch-site", "") not in ("cross-site", "same-site"):
                _record_trap(ip, scope["path"])
        response = JSONResponse(
            {"detail": "Trop de requêtes."},
            status_code=429,
            headers={
                "Retry-After": str(BAN_SECONDS),
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
            },
        )
        await response(scope, receive, send)
