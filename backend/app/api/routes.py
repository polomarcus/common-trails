"""GitHub-like routes API.

Endpoints:
  POST   /routes                      create route
  GET    /routes                      list routes
  GET    /routes/{id}                 get route
  GET    /routes/batch?ids=a,b,c      batch fetch (max 4)
  PUT    /routes/{id}                 update route
  PATCH  /routes/{id}                 partial update route
  DELETE /routes/{id}                 soft delete route
  POST   /routes/{id}/restore         restore soft-deleted route
  POST   /routes/{id}/fork            fork route
  GET    /routes/{id}/versions        list versions (owner only)
  GET    /routes/{id}/forks           list forks
  GET    /me/routes                   list user's routes
  GET    /me/drafts                   list user's drafts
  POST   /routes/{id}/suggestions     create suggestion (local PR)
  GET    /routes/{id}/suggestions     list suggestions (owner: all, others: their own)
  POST   /routes/{id}/tags            create tag (DEPRECATED)
  GET    /routes/{id}/tags            list tags
  GET    /routes/{id}/gpx             export GPX
"""
import gzip
import hashlib
import io
import json
import threading
import uuid
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from shapely.geometry import LineString
from sqlalchemy import ColumnElement, func, or_, text
from sqlalchemy.orm import Query, Session
from starlette.requests import Request

from app.api.auth import AuthenticatedUser, get_current_user, get_current_user_optional
from app.db.models import Route, RouteAnnotation, RouteFork, RouteTag, RouteVersion, Suggestion
from app.db.session import get_db
from app.rate_limit import limiter
from app.services.route_gpx import RouteWaypoint, build_route_gpx, gpx_content_disposition

router = APIRouter(tags=["routes"])


# ── Limits ────────────────────────────────────────────────────────────────────
# The web service is one small instance and the public list holds every public
# route in memory: what ONE account can store must stay far below its RAM.

MAX_COORDS = 50_000  # per geometry
MAX_WAYPOINTS = 5_000  # per route
MAX_ANNOTATIONS_PER_ROUTE = 200
MAX_ROUTES_PER_USER = 500
MAX_HISTORY_PER_USER = 2_000  # versions + suggestions
MAX_ROUTE_BYTES_PER_USER = 5_000_000  # geometries + waypoints of the user's routes
MAX_HISTORY_BYTES_PER_USER = 5_000_000  # geometries of versions + suggestions
RESTORE_DAYS = 30

# Bounds what gets parsed: 50,000 points with elevation at full precision fit.
GeometryText = Annotated[str, Field(max_length=3_000_000)]
WaypointsText = Annotated[str, Field(max_length=500_000)]
NameText = Annotated[str, Field(max_length=255)]
MessageText = Annotated[str, Field(max_length=500)]
DescriptionText = Annotated[str, Field(max_length=2_000)]
SurfaceText = Annotated[str, Field(max_length=500)]

# The values of the database enums: any other one is a 422 naming these, instead
# of a DataError (500) once it reaches PostgreSQL.
Sport = Literal["road", "gravel", "mtb", "offroad", "running"]
Visibility = Literal["public", "unlisted", "private"]


# ── Schemas ───────────────────────────────────────────────────────────────────

class RouteCreate(BaseModel):
    name: NameText
    description: DescriptionText | None = None
    sport: Sport = "road"
    visibility: Visibility = "public"
    status: str = "published"  # "draft" | "published"
    geometry_geojson: GeometryText | None = None
    waypoints_json: WaypointsText | None = None  # JSON array [[lon,lat],…] — editor waypoints
    distance_m: float | None = None
    elevation_gain_m: float | None = None
    forked_from_id: str | None = None
    surface_pct: SurfaceText | None = None  # JSON {"asphalt": 72.5, …}
    # PUT only: the ``revision`` the editor started from. 412 if the trace changed since.
    based_on: Annotated[str, Field(max_length=64)] | None = None


class RouteOut(BaseModel):
    id: str
    owner_id: str | None  # null for everyone but the owner
    name: str
    description: str | None
    sport: str
    visibility: str
    status: str = "published"
    forked_from_id: str | None
    current_version_id: str | None
    distance_m: float | None = None
    elevation_gain_m: float | None = None
    geometry_geojson: str | None = None
    waypoints_json: str | None = None  # JSON array [[lon,lat],…] — editor waypoints
    surface_pct: str | None = None  # JSON {"asphalt": 72.5, …}
    fork_count: int = 0
    center: list[float] | None = None
    created_at: str | None = None
    revision: str | None = None  # of the trace, for its owner's editor (see ``based_on``)


class MyRouteOut(RouteOut):
    last_accessed_at: str | None = None
    deleted_at: str | None = None


class RouteUpdate(BaseModel):
    name: NameText | None = None
    description: DescriptionText | None = None
    visibility: Visibility | None = None
    sport: Sport | None = None


class VersionCreate(BaseModel):
    message: MessageText | None = None
    geometry_geojson: GeometryText | None = None
    distance_m: float | None = None
    elevation_gain_m: float | None = None


class SuggestionCreate(BaseModel):
    title: NameText
    description: DescriptionText | None = None
    geometry_geojson: GeometryText | None = None


class ForkCreate(BaseModel):
    name: NameText | None = None
    description: DescriptionText | None = None


class TagCreate(BaseModel):
    tag: str = Field(max_length=100)
    version_id: str
    message: MessageText | None = None


class AnnotationCreate(BaseModel):
    lon: float
    lat: float
    dist_m: float | None = None
    icon: str = "info"
    text: str | None = Field(default=None, max_length=1000)


class AnnotationOut(BaseModel):
    id: str
    route_id: str
    author_id: str
    lon: float
    lat: float
    dist_m: float | None
    icon: str
    text: str | None
    created_at: str | None = None


class VersionOut(BaseModel):
    id: str
    route_id: str
    author_id: str
    message: str | None
    geometry_geojson: str | None
    distance_m: float | None
    elevation_gain_m: float | None


class SuggestionOut(BaseModel):
    id: str
    route_id: str
    author_id: str
    title: str
    description: str | None
    geometry_geojson: str | None
    status: str


class TagOut(BaseModel):
    id: str
    route_id: str
    version_id: str
    tag: str
    message: str | None


# ── Helpers ───────────────────────────────────────────────────────────────────

def _compute_center(geometry_geojson: str | None) -> list[float] | None:
    """Compute midpoint coordinate from a GeoJSON geometry."""
    if not geometry_geojson:
        return None
    try:
        geom = json.loads(geometry_geojson)
        coords = geom.get("coordinates", [])
        if geom.get("type") == "MultiLineString":
            coords = coords[len(coords) // 2]
        mid = coords if geom.get("type") == "Point" else coords[len(coords) // 2]
        # float(): a stored value that is no number must not break the whole list.
        return [float(mid[0]), float(mid[1])]
    except Exception:
        return None


def _route_to_out(r: Route, db: Session | None = None) -> RouteOut:
    fork_count = 0
    if db:
        fork_count = db.query(func.count(Route.id)).filter(
            Route.forked_from_id == r.id,
            Route.deleted_at.is_(None),
        ).scalar() or 0
    return RouteOut(
        id=r.id,
        owner_id=r.owner_id,
        name=r.name,
        description=r.description,
        sport=r.sport,
        visibility=r.visibility,
        status=r.status or "published",
        forked_from_id=r.forked_from_id,
        current_version_id=r.current_version_id,
        distance_m=r.distance_m,
        elevation_gain_m=r.elevation_gain_m,
        geometry_geojson=r.geometry_geojson,
        waypoints_json=r.waypoints_json,
        surface_pct=r.surface_pct,
        fork_count=fork_count,
        center=_compute_center(r.geometry_geojson),
        created_at=r.created_at.isoformat() if r.created_at else None,
    )


def _revision(geometry_geojson: str | None, waypoints_json: str | None) -> str:
    """Identifies a trace: two tabs or devices editing one route must notice each other."""
    return hashlib.sha256(f"{geometry_geojson or ''}\n{waypoints_json or ''}".encode()).hexdigest()[:16]


def _route_to_owner_out(route: Route, db: Session) -> RouteOut:
    """The complete route, as its owner's editor needs it."""
    out = _route_to_out(route, db)
    out.geometry_geojson = current_geometry(db, route)
    out.revision = _revision(out.geometry_geojson, route.waypoints_json)
    return out


def _hide_from_others(out: RouteOut) -> None:
    """What only the owner may read."""
    out.owner_id = None
    out.forked_from_id = None  # the id of an unlisted route is its link


def _route_to_my_out(r: Route, db: Session) -> MyRouteOut:
    base = _route_to_out(r, db)
    # As in GET /routes: the page shows no trace, and full ones are megabytes on a phone.
    base.geometry_geojson = _light_geometry(base.geometry_geojson)
    base.waypoints_json = None
    return MyRouteOut(
        **base.model_dump(),
        last_accessed_at=r.last_accessed_at.isoformat() if r.last_accessed_at else None,
        deleted_at=r.deleted_at.isoformat() if r.deleted_at else None,
    )


def _version_to_out(v: RouteVersion) -> VersionOut:
    return VersionOut(
        id=v.id,
        route_id=v.route_id,
        author_id=v.author_id,
        message=v.message,
        geometry_geojson=v.geometry_geojson,
        distance_m=v.distance_m,
        elevation_gain_m=v.elevation_gain_m,
    )


def _suggestion_to_out(s: Suggestion) -> SuggestionOut:
    return SuggestionOut(
        id=s.id,
        route_id=s.route_id,
        author_id=s.author_id,
        title=s.title,
        description=s.description,
        geometry_geojson=s.geometry_geojson,
        status=s.status,
    )


def _tag_to_out(t: RouteTag) -> TagOut:
    return TagOut(
        id=t.id,
        route_id=t.route_id,
        version_id=t.version_id,
        tag=t.tag,
        message=t.message,
    )


def _is_number(value: Any) -> bool:
    # The bounds also refuse NaN, Infinity and integers too big for a float.
    return isinstance(value, int | float) and not isinstance(value, bool) and -1e9 <= value <= 1e9


def _validate_point(pt: Any) -> None:
    """[lon, lat] or [lon, lat, elevation]; a missing elevation may be null."""
    if not isinstance(pt, list) or not 2 <= len(pt) <= 4:
        raise HTTPException(400, "Coordinate must be [lon, lat] or [lon, lat, elevation]")
    if not (_is_number(pt[0]) and _is_number(pt[1])):
        raise HTTPException(400, "Coordinate must be numeric")
    if not all(value is None or _is_number(value) for value in pt[2:]):
        raise HTTPException(400, "Elevation must be numeric")
    lon, lat = pt[0], pt[1]
    if not (-180 <= lon <= 180) or not (-90 <= lat <= 90):
        raise HTTPException(400, f"Coordinate out of bounds: [{lon}, {lat}]")


def _parse_json(raw: str, error: str) -> Any:
    try:
        return json.loads(raw)
    except (ValueError, RecursionError):
        raise HTTPException(400, error) from None


def _clean_waypoints(waypoints_json: str | None) -> str | None:
    """Checked [[lon, lat], …], rewritten compactly."""
    if not waypoints_json:
        return waypoints_json
    points = _parse_json(waypoints_json, "Invalid waypoints")
    if not isinstance(points, list) or len(points) > MAX_WAYPOINTS:
        raise HTTPException(400, f"Waypoints must be a list of at most {MAX_WAYPOINTS} points")
    for pt in points:
        _validate_point(pt)
    return json.dumps(points, separators=(",", ":"))


def _clean_geometry(geometry_geojson: str | None) -> str | None:
    """Check shape, bounds and size. EVERY endpoint storing a geometry calls it.

    Returns a compact rewrite holding only type and coordinates: the client's
    own text (extra keys, whitespace) is never stored.
    """
    if not geometry_geojson:
        return geometry_geojson
    geom = _parse_json(geometry_geojson, "Invalid GeoJSON string")
    if not isinstance(geom, dict):
        raise HTTPException(400, "Invalid GeoJSON string")
    geom_type = geom.get("type")
    if geom_type not in ("LineString", "MultiLineString", "Point"):
        raise HTTPException(400, "Unsupported geometry type")
    coords = geom.get("coordinates", [])
    clean = json.dumps({"type": geom_type, "coordinates": coords}, separators=(",", ":"))
    if geom_type == "Point":
        _validate_point(coords)
        return clean
    lines = [coords] if geom_type == "LineString" else coords
    if not isinstance(lines, list) or not all(isinstance(line, list) for line in lines):
        raise HTTPException(400, "Coordinates must be a list of points")
    if geom_type == "MultiLineString" and not all(lines):
        raise HTTPException(400, "Empty line")
    total = sum(len(line) for line in lines)
    if total > MAX_COORDS:
        raise HTTPException(400, f"Too many coordinates ({total} > {MAX_COORDS})")
    for line in lines:
        for pt in line:
            _validate_point(pt)
    return clean


def _stored_bytes(*texts: str | None) -> int:
    return sum(len(value.encode()) for value in texts if value)


def _counted() -> ColumnElement[bool]:
    """A deleted route counts for as long as it can be restored."""
    return or_(Route.deleted_at.is_(None), Route.deleted_at > datetime.now(UTC) - timedelta(days=RESTORE_DAYS))


def _check_route_quota(db: Session, user_id: str, added_bytes: int, replaced: Route | None = None) -> None:
    """409 when a new route (or a bigger ``replaced`` one) exceeds the account's share."""
    if replaced is not None and added_bytes <= _stored_bytes(replaced.geometry_geojson, replaced.waypoints_json):
        return  # an account over the limit can still edit and shrink its routes
    q = db.query(
        func.count(Route.id),
        func.coalesce(func.sum(
            func.coalesce(func.octet_length(Route.geometry_geojson), 0)
            + func.coalesce(func.octet_length(Route.waypoints_json), 0)
        ), 0),
    ).filter(Route.owner_id == user_id, _counted())
    if replaced is not None:
        q = q.filter(Route.id != replaced.id)
    count, stored = q.one()
    if replaced is None and count >= MAX_ROUTES_PER_USER:
        raise HTTPException(409, f"Limite atteinte : {MAX_ROUTES_PER_USER} itinéraires par compte")
    if stored + added_bytes > MAX_ROUTE_BYTES_PER_USER:
        raise HTTPException(409, "Limite atteinte : tes itinéraires occupent trop de place. "
                                 f"Un itinéraire supprimé libère la sienne après {RESTORE_DAYS} jours.")


def _check_history_quota(db: Session, user_id: str, geometry_geojson: str | None) -> None:
    """409 when one more version or suggestion exceeds the account's share."""
    count = 0
    stored = _stored_bytes(geometry_geojson)
    for model in (RouteVersion, Suggestion):
        rows, size = db.query(
            func.count(model.id), func.coalesce(func.sum(func.octet_length(model.geometry_geojson)), 0),
        ).join(Route, Route.id == model.route_id).filter(model.author_id == user_id, _counted()).one()
        count += rows
        stored += size
    if count >= MAX_HISTORY_PER_USER or stored > MAX_HISTORY_BYTES_PER_USER:
        raise HTTPException(409, "Limite atteinte : trop de versions ou de suggestions enregistrées")


def _get_route_or_404(db: Session, route_id: str, include_deleted: bool = False) -> Route:
    q = db.query(Route).filter(Route.id == route_id)
    if not include_deleted:
        q = q.filter(Route.deleted_at.is_(None))
    r = q.first()
    if not r:
        raise HTTPException(status_code=404, detail="Route not found")
    return r


def _require_owner(route: Route, user_id: str) -> None:
    if route.owner_id != user_id:
        raise HTTPException(status_code=403, detail="Not the owner")


def _readable_origin(db: Session, route_id: str | None, user_id: str) -> str | None:
    """The route a new one is a copy of, or None if the user cannot read it (any
    more): a mention of the original is never worth losing the trace over."""
    try:
        origin = db.query(Route).filter(Route.id == str(uuid.UUID(route_id or "")), Route.deleted_at.is_(None)).first()
    except ValueError:
        return None
    if origin is None or (origin.visibility == "private" and origin.owner_id != user_id):
        return None
    return origin.id


def current_geometry(db: Session, route: Route) -> str | None:
    """The route's geometry, from its current version when it carries none itself."""
    if route.geometry_geojson or not route.current_version_id:
        return route.geometry_geojson
    version = db.query(RouteVersion).filter(RouteVersion.id == route.current_version_id).first()
    return version.geometry_geojson if version else None


def _forget_trace(route: Route) -> None:
    """Before a new trace: what described the old one goes with it. The editor
    would rebuild the old trace from its waypoints, and the figures would be
    those of another ride."""
    route.waypoints_json = route.distance_m = route.elevation_gain_m = route.surface_pct = None


def _sync_current_version(db: Session, route: Route) -> None:
    """The current version is a copy of the route's trace: call it after changing one.

    Rewritten in place, not stacked. Riders see no history, and one version per
    save would fill the account's share of it (MAX_HISTORY_*), after which no
    route can be created. A tagged version keeps its file: the route then simply
    has no current version, its trace being its own.
    """
    if not route.current_version_id:
        return
    if db.query(RouteTag.id).filter(RouteTag.version_id == route.current_version_id).first():
        route.current_version_id = None
        return
    db.query(RouteVersion).filter(RouteVersion.id == route.current_version_id).update({
        RouteVersion.geometry_geojson: route.geometry_geojson,
        RouteVersion.distance_m: route.distance_m,
        RouteVersion.elevation_gain_m: route.elevation_gain_m,
    })


def _refuse_if_changed(db: Session, route: Route, body: RouteCreate) -> None:
    """412 when the trace is no longer the one the editor started from. The row stays
    locked until the end of the transaction, which the caller must end at once: another
    save waits for it inside the event loop, where nothing else runs meanwhile."""
    db.execute(text("SET LOCAL lock_timeout = '5s'"))
    db.refresh(route, with_for_update=True)
    geometry = current_geometry(db, route)
    # The very trace being sent is fine: a save whose answer got lost, sent again.
    sent = _revision(
        geometry if body.geometry_geojson is None else body.geometry_geojson,
        route.waypoints_json if body.waypoints_json is None else body.waypoints_json,
    )
    if _revision(geometry, route.waypoints_json) not in (body.based_on, sent):
        raise HTTPException(412, "Route changed since it was opened")


# ── CRUD ──────────────────────────────────────────────────────────────────────

@router.post("/routes", response_model=RouteOut, status_code=201)
async def create_route(
    body: RouteCreate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> RouteOut:
    route_id = str(uuid.uuid4())
    version_id: str | None = None

    body.geometry_geojson = _clean_geometry(body.geometry_geojson)
    body.waypoints_json = _clean_waypoints(body.waypoints_json)
    _check_route_quota(db, current_user.user_id, _stored_bytes(body.geometry_geojson, body.waypoints_json))
    if body.geometry_geojson:
        _check_history_quota(db, current_user.user_id, body.geometry_geojson)
        version_id = str(uuid.uuid4())
        db.add(RouteVersion(
            id=version_id,
            route_id=route_id,
            author_id=current_user.user_id,
            message="Initial version",
            geometry_geojson=body.geometry_geojson,
            distance_m=body.distance_m,
            elevation_gain_m=body.elevation_gain_m,
        ))

    route_status = body.status if body.status in ("draft", "published") else "published"
    route = Route(
        id=route_id,
        owner_id=current_user.user_id,
        name=body.name,
        description=body.description,
        sport=body.sport,
        visibility=body.visibility,
        status=route_status,
        forked_from_id=_readable_origin(db, body.forked_from_id, current_user.user_id),
        current_version_id=version_id,
        distance_m=body.distance_m,
        elevation_gain_m=body.elevation_gain_m,
        geometry_geojson=body.geometry_geojson,
        waypoints_json=body.waypoints_json,
        surface_pct=body.surface_pct,
    )
    db.add(route)
    db.commit()
    db.refresh(route)
    return _route_to_owner_out(route, db)


# ── Route list ────────────────────────────────────────────────────────────────

# The list feeds the overview lines of the map panel: ~5 m of simplification is
# invisible there. Full traces were 99 % of a 12 MB response. GET /routes/{id}
# and the GPX export keep the complete geometry, elevation included.
_LIST_SIMPLIFY_DEG = 0.00005


def _light_geometry(geometry_geojson: str | None) -> str | None:
    """2D, simplified, 5-decimal LineString. Any other shape is left as is."""
    if not geometry_geojson:
        return geometry_geojson
    try:
        geom = json.loads(geometry_geojson)
        if geom["type"] != "LineString":
            return geometry_geojson
        line = LineString([point[:2] for point in geom["coordinates"]])
        simplified = line.simplify(_LIST_SIMPLIFY_DEG, preserve_topology=False)
        coordinates = [[round(x, 5), round(y, 5)] for x, y in simplified.coords]
    except Exception:  # malformed stored geometry: the list must still answer
        return geometry_geojson
    return json.dumps({"type": "LineString", "coordinates": coordinates}, separators=(",", ":"))


def _routes_to_list_out(routes: Query, db: Session) -> list[RouteOut]:
    """Serialize many routes with three queries in all (never one per route).

    Rows are streamed: only the light geometries of the whole list are ever in
    memory together, not the complete ones.
    """
    fork_counts: dict[str, int] = {
        parent_id: count
        for parent_id, count in db.query(Route.forked_from_id, func.count(Route.id))
        .filter(Route.forked_from_id.isnot(None), Route.deleted_at.is_(None))
        .group_by(Route.forked_from_id)
    }
    version_geometries: dict[str, str | None] = {
        version_id: _light_geometry(geometry)
        for version_id, geometry in routes.with_entities(RouteVersion.id, RouteVersion.geometry_geojson)
        .filter(RouteVersion.id == Route.current_version_id)
        .filter(or_(Route.geometry_geojson.is_(None), Route.geometry_geojson == ""))
        .yield_per(20)
    }
    results: list[RouteOut] = []
    for r in routes.yield_per(20):
        out = _route_to_out(r)
        out.fork_count = fork_counts.get(r.id, 0)
        out.waypoints_json = None  # editor data: GET /routes/{id} has it
        _hide_from_others(out)
        geometry = r.geometry_geojson or version_geometries.get(r.current_version_id)
        out.center = out.center or _compute_center(geometry)
        out.geometry_geojson = _light_geometry(geometry)
        results.append(out)
    return results


@dataclass(frozen=True)
class _ListedRoute:
    sport: str
    name: str
    body: bytes  # serialized RouteOut


@dataclass(frozen=True)
class _PublicList:
    fingerprint: tuple[int, int]
    routes: list[_ListedRoute]
    gzipped: bytes


def _json_array(items: Iterable[bytes]) -> Iterator[bytes]:
    """JSON array of serialized items, sent piece by piece: a big response is
    never copied whole, and concurrent ones share the cached bytes."""
    yield b"["
    for i, item in enumerate(items):
        yield b"," + item if i else item
    yield b"]"


_public_list: _PublicList | None = None
_public_list_lock = threading.Lock()


def _routes_fingerprint(db: Session) -> tuple[int, int]:
    """Changes whenever a listed route, or a fork counted in the list, changes.

    ``xmin`` is the transaction that last wrote the row, so a route made private
    or deleted leaves the cached list at once, whoever wrote it (API, CLI, SQL).
    Private routes and drafts do not count: autosaving one rebuilds nothing.
    """
    listed, forks = db.execute(text("""
        SELECT coalesce(sum(hashtext(id::text || xmin::text)) FILTER (
                   WHERE visibility = 'public' AND status <> 'draft' AND deleted_at IS NULL), 0),
               coalesce(sum(hashtext(id::text || forked_from_id::text)) FILTER (
                   WHERE deleted_at IS NULL), 0)
        FROM routes
    """)).one()
    return int(listed), int(forks)


def _get_public_list(db: Session) -> _PublicList:
    # Authentication already checked a connection out. Give it back before
    # waiting: requests queued on the lock must not drain the small pool.
    db.rollback()
    try:
        return _cached_or_built_list(db)
    finally:
        db.rollback()  # nor may a client slowly reading the response


def _cached_or_built_list(db: Session) -> _PublicList:
    global _public_list
    with _public_list_lock:  # concurrent misses build it once
        # Read BEFORE the rows: a write in between only causes one more rebuild.
        fingerprint = _routes_fingerprint(db)
        if _public_list is None or _public_list.fingerprint != fingerprint:
            listed = [
                _ListedRoute(out.sport, out.name.casefold(), out.model_dump_json().encode())
                for out in _routes_to_list_out(_public_routes_query(db), db)
            ]
            buffer = io.BytesIO()
            with gzip.GzipFile(fileobj=buffer, mode="wb", compresslevel=6) as zipped:
                for piece in _json_array(r.body for r in listed):
                    zipped.write(piece)
            _public_list = _PublicList(fingerprint, listed, buffer.getvalue())
        return _public_list


def _public_routes_query(db: Session) -> Query:
    return db.query(Route).filter(
        Route.visibility == "public",
        Route.status != "draft",
        Route.deleted_at.is_(None),
    )


# Plain ``def``: runs in the threadpool, so building the list does not freeze
# the event loop of the single web instance.
@router.get("/routes", response_model=list[RouteOut])
@limiter.limit("20/minute")
def list_routes(
    request: Request,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
    sport: Sport | None = None,
    visibility: Visibility = "public",
    search: str | None = None,
) -> Any:
    """List routes, with SIMPLIFIED 2D geometries (complete one: GET /routes/{id})."""
    # H6: only public routes are listed for everyone. "private" and "unlisted"
    # require auth and list the caller's OWN routes only (an unlisted route is
    # reachable by its link, never enumerable).
    if visibility in ("private", "unlisted"):
        if not current_user:
            raise HTTPException(status_code=401, detail=f"Authentication required to list {visibility} routes")
        q = db.query(Route).filter(
            Route.owner_id == current_user.user_id,
            Route.visibility == visibility,
            Route.status != "draft",
            Route.deleted_at.is_(None),
        )
        if sport:
            q = q.filter(Route.sport == sport)
        if search:
            q = q.filter(Route.name.ilike(f"%{search}%"))
        return _routes_to_list_out(q, db)

    cached = _get_public_list(db)
    if sport or search:
        wanted = (search or "").casefold()
        return StreamingResponse(
            _json_array(r.body for r in cached.routes if (not sport or r.sport == sport) and wanted in r.name),
            media_type="application/json",
        )
    headers = {"Vary": "Accept-Encoding"}
    if "gzip" in request.headers.get("accept-encoding", "").lower():
        # Already compressed: GZipMiddleware leaves it alone.
        return Response(cached.gzipped, media_type="application/json",
                        headers={**headers, "Content-Encoding": "gzip"})
    return StreamingResponse(_json_array(r.body for r in cached.routes), media_type="application/json", headers=headers)


@router.get("/routes/batch", response_model=list[RouteOut])
async def batch_routes(
    ids: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> list[RouteOut]:
    """Fetch multiple routes in one call. ids = comma-separated UUIDs, max 4."""
    id_list = [i.strip() for i in ids.split(",") if i.strip()]
    if len(id_list) > 4:
        raise HTTPException(400, "Maximum 4 routes per batch request")
    # Validate UUIDs
    valid_ids: list[str] = []
    for rid in id_list:
        try:
            uuid.UUID(rid)
            valid_ids.append(rid)
        except ValueError:
            continue
    if not valid_ids:
        return []
    routes = db.query(Route).filter(
        Route.id.in_(valid_ids),
        or_(Route.visibility == "public", Route.visibility == "unlisted"),
        Route.deleted_at.is_(None),
    ).all()
    results = []
    for r in routes:
        out = _route_to_out(r, db)
        out.geometry_geojson = current_geometry(db, r)
        _hide_from_others(out)
        results.append(out)
    return results


@router.get("/routes/{route_id}", response_model=RouteOut)
async def get_route(
    route_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
) -> RouteOut:
    route = _get_route_or_404(db, route_id)
    # C1: visibility check — private routes only visible to owner
    if route.visibility == "private" and (not current_user or route.owner_id != current_user.user_id):
        raise HTTPException(status_code=404, detail="Route not found")
    # Track last_accessed_at for owner
    if current_user is not None and current_user.user_id == route.owner_id:
        route.last_accessed_at = datetime.now(UTC)
        db.commit()
        return _route_to_owner_out(route, db)
    out = _route_to_out(route, db)
    out.geometry_geojson = current_geometry(db, route)
    _hide_from_others(out)
    return out


@router.put("/routes/{route_id}", response_model=RouteOut)
async def update_route(
    route_id: str,
    body: RouteCreate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> RouteOut:
    """Save a route from the editor. A field that is not sent is left alone."""
    route = _get_route_or_404(db, route_id)
    _require_owner(route, current_user.user_id)
    body.geometry_geojson = _clean_geometry(body.geometry_geojson)
    body.waypoints_json = _clean_waypoints(body.waypoints_json)
    _check_route_quota(db, current_user.user_id, _stored_bytes(
        route.geometry_geojson if body.geometry_geojson is None else body.geometry_geojson,
        route.waypoints_json if body.waypoints_json is None else body.waypoints_json,
    ), replaced=route)
    try:
        if body.based_on is not None:
            _refuse_if_changed(db, route, body)
        _apply_editor_save(db, route, body)
        db.commit()
    except BaseException:
        db.rollback()  # the lock goes now: closing the session needs the event loop
        raise
    db.refresh(route)
    return _route_to_owner_out(route, db)


def _apply_editor_save(db: Session, route: Route, body: RouteCreate) -> None:
    # The schema's defaults are those of a creation (public, road).
    for field in body.model_fields_set & {"name", "description", "sport", "visibility"}:
        setattr(route, field, getattr(body, field))
    if "status" in body.model_fields_set and body.status in ("draft", "published"):
        route.status = body.status
    if body.geometry_geojson is not None:
        if body.geometry_geojson != current_geometry(db, route):
            _forget_trace(route)
        route.geometry_geojson = body.geometry_geojson
    if body.waypoints_json is not None:
        route.waypoints_json = body.waypoints_json
    if body.distance_m is not None:
        route.distance_m = body.distance_m
    if body.elevation_gain_m is not None:
        route.elevation_gain_m = body.elevation_gain_m
    if body.surface_pct is not None:
        route.surface_pct = body.surface_pct
    if body.geometry_geojson is not None:
        _sync_current_version(db, route)


@router.patch("/routes/{route_id}", response_model=RouteOut)
async def patch_route(
    route_id: str,
    body: RouteUpdate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> RouteOut:
    """Partial update of a route (name, description, visibility, sport)."""
    route = _get_route_or_404(db, route_id)
    _require_owner(route, current_user.user_id)
    if body.name is not None:
        route.name = body.name
    if body.description is not None:
        route.description = body.description
    if body.visibility is not None:
        route.visibility = body.visibility
    if body.sport is not None:
        route.sport = body.sport
    db.commit()
    db.refresh(route)
    return _route_to_out(route, db)


@router.delete("/routes/{route_id}", status_code=204)
async def delete_route(
    route_id: str,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> None:
    route = _get_route_or_404(db, route_id)
    _require_owner(route, current_user.user_id)
    route.deleted_at = datetime.now(UTC)
    db.commit()


@router.post("/routes/{route_id}/restore", status_code=200)
async def restore_route(
    route_id: str,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> RouteOut:
    """Restore a soft-deleted route (within 30 days)."""
    route = _get_route_or_404(db, route_id, include_deleted=True)
    _require_owner(route, current_user.user_id)
    if not route.deleted_at:
        raise HTTPException(400, "Route is not deleted")
    if datetime.now(UTC) - route.deleted_at > timedelta(days=RESTORE_DAYS):
        raise HTTPException(410, f"Route was deleted more than {RESTORE_DAYS} days ago")
    route.deleted_at = None
    db.commit()
    db.refresh(route)
    return _route_to_out(route, db)


# ── Fork ──────────────────────────────────────────────────────────────────────

@router.post("/routes/{route_id}/fork", response_model=RouteOut, status_code=201)
async def fork_route(
    route_id: str,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
    body: ForkCreate | None = None,
) -> RouteOut:
    parent = _get_route_or_404(db, route_id)
    if parent.visibility == "private" and parent.owner_id != current_user.user_id:
        raise HTTPException(status_code=404, detail="Route not found")

    geometry = current_geometry(db, parent)
    _check_route_quota(db, current_user.user_id, _stored_bytes(geometry, parent.waypoints_json))
    fork_id = str(uuid.uuid4())
    fork_ver_id: str | None = None

    # The trace as it is now: never the parent's older versions.
    if geometry:
        _check_history_quota(db, current_user.user_id, geometry)
        fork_ver_id = str(uuid.uuid4())
        db.add(RouteVersion(
            id=fork_ver_id,
            route_id=fork_id,
            author_id=current_user.user_id,
            message="Forked from parent",
            geometry_geojson=geometry,
            distance_m=parent.distance_m,
            elevation_gain_m=parent.elevation_gain_m,
        ))

    fork = Route(
        id=fork_id,
        owner_id=current_user.user_id,
        name=(body.name if body and body.name else None) or f"{parent.name[:240]} (variante)",
        description=(body.description if body and body.description else None) or parent.description,
        sport=parent.sport,
        visibility="private",
        status="published",
        forked_from_id=route_id,
        current_version_id=fork_ver_id,
        distance_m=parent.distance_m,
        elevation_gain_m=parent.elevation_gain_m,
        geometry_geojson=geometry,
        waypoints_json=parent.waypoints_json,
        surface_pct=parent.surface_pct,
    )
    db.add(fork)

    db.add(RouteFork(
        id=str(uuid.uuid4()),
        parent_route_id=route_id,
        fork_route_id=fork_id,
        forked_by_id=current_user.user_id,
    ))

    db.commit()
    db.refresh(fork)
    return _route_to_out(fork, db)


# ── Versions ──────────────────────────────────────────────────────────────────

@router.get("/routes/{route_id}/versions", response_model=list[VersionOut])
async def list_versions(
    route_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
) -> Any:
    route = _get_route_or_404(db, route_id)
    # Whatever the visibility: sharing a route shows it as it is now.
    if not current_user or route.owner_id != current_user.user_id:
        raise HTTPException(status_code=404, detail="Route not found")
    versions = db.query(RouteVersion).filter(RouteVersion.route_id == route_id).yield_per(20)
    items = [_version_to_out(v).model_dump_json().encode() for v in versions]
    db.rollback()  # a client slowly reading the response must not hold a connection
    return StreamingResponse(_json_array(items), media_type="application/json")


@router.post("/routes/{route_id}/versions", status_code=201)
async def create_version(
    route_id: str,
    body: VersionCreate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> VersionOut:
    route = _get_route_or_404(db, route_id)
    _require_owner(route, current_user.user_id)
    body.geometry_geojson = _clean_geometry(body.geometry_geojson)
    _check_history_quota(db, current_user.user_id, body.geometry_geojson)
    if body.geometry_geojson:
        _check_route_quota(db, current_user.user_id, _stored_bytes(body.geometry_geojson), replaced=route)
        if body.geometry_geojson != current_geometry(db, route):
            _forget_trace(route)
        route.geometry_geojson = body.geometry_geojson
        route.distance_m = body.distance_m if body.distance_m is not None else route.distance_m
        route.elevation_gain_m = body.elevation_gain_m if body.elevation_gain_m is not None else route.elevation_gain_m

    version = RouteVersion(
        id=str(uuid.uuid4()),
        route_id=route_id,
        author_id=current_user.user_id,
        message=body.message,
        geometry_geojson=body.geometry_geojson,
        distance_m=body.distance_m,
        elevation_gain_m=body.elevation_gain_m,
    )
    db.add(version)
    route.current_version_id = version.id
    db.commit()
    return _version_to_out(version)


# ── Suggestions (local PRs) ───────────────────────────────────────────────────

@router.post("/routes/{route_id}/suggestions", status_code=201)
async def create_suggestion(
    route_id: str,
    body: SuggestionCreate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> SuggestionOut:
    route = _get_route_or_404(db, route_id)
    if route.visibility == "private" and route.owner_id != current_user.user_id:
        raise HTTPException(status_code=404, detail="Route not found")
    body.geometry_geojson = _clean_geometry(body.geometry_geojson)
    _check_history_quota(db, current_user.user_id, body.geometry_geojson)
    sug = Suggestion(
        id=str(uuid.uuid4()),
        route_id=route_id,
        author_id=current_user.user_id,
        title=body.title,
        description=body.description,
        geometry_geojson=body.geometry_geojson,
        status="open",
    )
    db.add(sug)
    db.commit()
    return _suggestion_to_out(sug)


@router.get("/routes/{route_id}/suggestions")
async def list_suggestions(
    route_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
) -> list[SuggestionOut]:
    route = _get_route_or_404(db, route_id)
    if route.visibility == "private" and (not current_user or route.owner_id != current_user.user_id):
        raise HTTPException(status_code=404, detail="Route not found")
    user_id = current_user.user_id if current_user else None
    q = db.query(Suggestion).filter(Suggestion.route_id == route_id)
    if route.owner_id != user_id:
        q = q.filter(Suggestion.author_id == user_id)  # nobody: none
    return [_suggestion_to_out(s) for s in q.all()]


# ── Tags ──────────────────────────────────────────────────────────────────────

@router.post("/routes/{route_id}/tags", status_code=201)
async def create_tag(
    route_id: str,
    body: TagCreate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> TagOut:
    route = _get_route_or_404(db, route_id)
    _require_owner(route, current_user.user_id)

    # Check tag uniqueness
    existing = db.query(RouteTag).filter(
        RouteTag.route_id == route_id, RouteTag.tag == body.tag
    ).first()
    if existing:
        raise HTTPException(status_code=409, detail="Tag already exists")

    version = db.query(RouteVersion).filter(
        RouteVersion.id == body.version_id, RouteVersion.route_id == route_id,
    ).first()
    if not version:
        raise HTTPException(status_code=404, detail="Version not found")

    tag = RouteTag(
        id=str(uuid.uuid4()),
        route_id=route_id,
        version_id=body.version_id,
        tag=body.tag,
        message=body.message,
    )
    db.add(tag)
    db.commit()
    return _tag_to_out(tag)


@router.get("/routes/{route_id}/forks", response_model=list[RouteOut])
async def list_forks(
    route_id: str,
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> list[RouteOut]:
    """Return all public forks (variants) of a route."""
    route = _get_route_or_404(db, route_id)
    if route.visibility == "private" and (current_user is None or route.owner_id != current_user.user_id):
        raise HTTPException(status_code=404, detail="Route not found")
    forks = db.query(Route).filter(
        Route.forked_from_id == route_id,
        Route.visibility == "public",
        Route.deleted_at.is_(None),
    ).all()
    results = [_route_to_out(r, db) for r in forks]
    for out in results:
        out.owner_id = None
    return results


# ── My Routes ─────────────────────────────────────────────────────────────

@router.get("/me/routes", response_model=list[MyRouteOut])
async def list_my_routes(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
    sport: Sport | None = None,
    search: str | None = None,
    min_distance_m: float | None = None,
    max_distance_m: float | None = None,
    sort: str = "last_accessed",
    include_deleted: bool = False,
    limit: int = 200,
) -> list[MyRouteOut]:
    """List current user's routes (drafts included)."""
    q = db.query(Route).filter(Route.owner_id == current_user.user_id)
    if not include_deleted:
        q = q.filter(Route.deleted_at.is_(None))
    if sport:
        q = q.filter(Route.sport == sport)
    if search:
        q = q.filter(Route.name.ilike(f"%{search}%"))
    if min_distance_m is not None:
        q = q.filter(Route.distance_m >= min_distance_m)
    if max_distance_m is not None:
        q = q.filter(Route.distance_m <= max_distance_m)
    if sort == "distance_m":
        q = q.order_by(Route.distance_m.desc().nullslast())
    elif sort == "created_at":
        q = q.order_by(Route.created_at.desc())
    else:  # last_accessed
        q = q.order_by(Route.last_accessed_at.desc().nullslast(), Route.created_at.desc())
    q = q.limit(max(1, min(limit, MAX_ROUTES_PER_USER)))
    return [_route_to_my_out(r, db) for r in q.all()]


# ── Drafts ─────────────────────────────────────────────────────────────────


class DraftUpsert(BaseModel):
    name: NameText = "Brouillon"
    sport: Sport = "road"
    geometry_geojson: GeometryText | None = None
    waypoints_json: WaypointsText | None = None
    distance_m: float | None = None
    elevation_gain_m: float | None = None
    forked_from_id: str | None = None
    surface_pct: SurfaceText | None = None


@router.get("/me/drafts", response_model=list[RouteOut])
async def list_my_drafts(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> list[RouteOut]:
    """Return current user's draft routes."""
    drafts = db.query(Route).filter(
        Route.owner_id == current_user.user_id,
        Route.status == "draft",
        Route.deleted_at.is_(None),
    ).all()
    return [_route_to_out(r, db) for r in drafts]


@router.put("/me/drafts/{route_id}", response_model=RouteOut)
async def upsert_draft(
    route_id: str,
    body: DraftUpsert,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> RouteOut:
    """Upsert a draft route. Creates if new, updates if exists.

    Always sets status="draft" and visibility="private".
    """
    existing = db.query(Route).filter(Route.id == route_id).first()
    if existing:
        # Update existing — must be owner, and not deleted
        _require_owner(existing, current_user.user_id)
        if existing.deleted_at is not None:
            raise HTTPException(status_code=404, detail="Route not found")
    body.geometry_geojson = _clean_geometry(body.geometry_geojson)
    body.waypoints_json = _clean_waypoints(body.waypoints_json)
    _check_route_quota(
        db, current_user.user_id, _stored_bytes(body.geometry_geojson, body.waypoints_json), replaced=existing,
    )
    if existing:
        existing.name = body.name
        existing.sport = body.sport
        existing.status = "draft"
        existing.visibility = "private"
        existing.geometry_geojson = body.geometry_geojson
        existing.waypoints_json = body.waypoints_json
        existing.distance_m = body.distance_m
        existing.elevation_gain_m = body.elevation_gain_m
        existing.surface_pct = body.surface_pct
        _sync_current_version(db, existing)
        db.commit()
        db.refresh(existing)
        return _route_to_out(existing, db)
    else:
        # Create new draft
        route = Route(
            id=route_id,
            owner_id=current_user.user_id,
            name=body.name,
            description=None,
            sport=body.sport,
            visibility="private",
            status="draft",
            forked_from_id=_readable_origin(db, body.forked_from_id, current_user.user_id),
            current_version_id=None,
            distance_m=body.distance_m,
            elevation_gain_m=body.elevation_gain_m,
            geometry_geojson=body.geometry_geojson,
            waypoints_json=body.waypoints_json,
            surface_pct=body.surface_pct,
        )
        db.add(route)
        db.commit()
        db.refresh(route)
        return _route_to_out(route, db)


def route_gpx_response(db: Session, route: Route) -> Response:
    """The route as a GPX download. The caller has checked who may read it."""
    geometry = current_geometry(db, route)
    if not geometry:
        raise HTTPException(status_code=404, detail="No geometry for this route")
    waypoints = [
        RouteWaypoint(lon=a.lon, lat=a.lat, icon=a.icon, text=a.text) for a in _route_annotations(db, route)
    ]
    return Response(
        content=build_route_gpx(route.name, geometry, waypoints),
        media_type="application/gpx+xml",
        headers={"Content-Disposition": gpx_content_disposition(route.name)},
    )


@router.get("/routes/{route_id}/gpx")
async def export_route_gpx(
    route_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
) -> Response:
    """Export a route's current geometry as GPX."""
    route = _get_route_or_404(db, route_id)
    # C2: visibility check — private routes only exportable by owner
    if route.visibility == "private" and (not current_user or route.owner_id != current_user.user_id):
        raise HTTPException(status_code=404, detail="Route not found")
    return route_gpx_response(db, route)


@router.get("/routes/{route_id}/tags")
async def list_tags(
    route_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
) -> list[TagOut]:
    route = _get_route_or_404(db, route_id)
    if route.visibility == "private" and (not current_user or route.owner_id != current_user.user_id):
        raise HTTPException(status_code=404, detail="Route not found")
    tags = db.query(RouteTag).filter(RouteTag.route_id == route_id).all()
    return [_tag_to_out(t) for t in tags]


# ── Route Annotations ──────────────────────────────────────────────────────────

ANNOTATION_ICONS = {"water", "food", "viewpoint", "danger", "info", "photo", "shelter", "bike-shop"}


def _route_annotations(db: Session, route: Route) -> list[RouteAnnotation]:
    """Points shown on a route: its owner's only, whoever else stored one on it."""
    return (
        db.query(RouteAnnotation)
        .filter(RouteAnnotation.route_id == route.id, RouteAnnotation.author_id == route.owner_id)
        .order_by(RouteAnnotation.dist_m.asc().nullslast())
        .limit(MAX_ANNOTATIONS_PER_ROUTE)
        .all()
    )


def check_annotation_allowed(db: Session, route: Route, user_id: str) -> None:
    """A point on a route shows on its page and in its GPX: owner only, bounded."""
    if route.owner_id != user_id:
        raise HTTPException(status_code=403, detail="Only the route owner can add annotations")
    count = db.query(func.count(RouteAnnotation.id)).filter(
        RouteAnnotation.route_id == route.id, RouteAnnotation.author_id == route.owner_id,
    ).scalar() or 0
    if count >= MAX_ANNOTATIONS_PER_ROUTE:
        raise HTTPException(409, f"Route cannot exceed {MAX_ANNOTATIONS_PER_ROUTE} annotations")


def _annotation_to_out(ann: RouteAnnotation) -> AnnotationOut:
    return AnnotationOut(
        id=str(ann.id),
        route_id=str(ann.route_id),
        author_id=str(ann.author_id),
        lon=ann.lon,
        lat=ann.lat,
        dist_m=ann.dist_m,
        icon=ann.icon,
        text=ann.text,
        created_at=ann.created_at.isoformat() if ann.created_at else None,
    )


@router.get("/routes/{route_id}/annotations")
async def list_annotations(
    route_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> list[AnnotationOut]:
    route = _get_route_or_404(db, route_id)
    if route.visibility == "private":
        raise HTTPException(status_code=404, detail="Route not found")
    annotations = _route_annotations(db, route)
    return [_annotation_to_out(a) for a in annotations]


@router.post("/routes/{route_id}/annotations", status_code=201)
async def create_annotation(
    route_id: str,
    body: AnnotationCreate,
    db: Annotated[Session, Depends(get_db, scope="function")],
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
) -> AnnotationOut:
    route = _get_route_or_404(db, route_id)
    check_annotation_allowed(db, route, user.user_id)
    if body.icon not in ANNOTATION_ICONS:
        raise HTTPException(status_code=422, detail=f"Invalid icon: {body.icon}")
    ann = RouteAnnotation(
        route_id=route_id,
        author_id=str(user.user_id),
        lon=body.lon,
        lat=body.lat,
        dist_m=body.dist_m,
        icon=body.icon,
        text=body.text,
    )
    db.add(ann)
    db.commit()
    db.refresh(ann)
    return _annotation_to_out(ann)


@router.delete("/routes/{route_id}/annotations/{annotation_id}", status_code=204)
async def delete_annotation(
    route_id: str,
    annotation_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
) -> None:
    ann = db.query(RouteAnnotation).filter(
        RouteAnnotation.id == annotation_id,
        RouteAnnotation.route_id == route_id,
    ).first()
    if not ann:
        raise HTTPException(status_code=404, detail="Annotation not found")
    if str(ann.author_id) != str(user.user_id):
        raise HTTPException(status_code=403, detail="Only the author can delete this annotation")
    db.delete(ann)
    db.commit()
