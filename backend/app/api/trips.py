"""Trip Collections API — bikepacking multi-day journeys.

Endpoints:
  POST   /trips                         create trip
  GET    /trips                         list trips (public + own)
  GET    /trips/{id}                    detail with stages + POIs
  PUT    /trips/{id}                    update trip metadata
  DELETE /trips/{id}                    delete trip (cascade)
  POST   /trips/{id}/fork              deep copy trip
  POST   /trips/{id}/stages            add stage
  PUT    /trips/{id}/stages/{sid}       update stage
  DELETE /trips/{id}/stages/{sid}       remove stage
  PUT    /trips/{id}/stages/reorder     reorder stages
  POST   /trips/{id}/pois              add POI
  PUT    /trips/{id}/pois/{pid}         update POI
  DELETE /trips/{id}/pois/{pid}         remove POI
  GET    /trips/{id}/gpx               merged GPX (all stages)
  GET    /trips/{id}/gpx/zip           ZIP with one GPX per stage
"""
import io
import json
import uuid
import zipfile
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Annotated, Literal
from xml.sax.saxutils import escape as xml_escape

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import ColumnElement, func, or_
from sqlalchemy.orm import Session

from app.api.auth import AuthenticatedUser, get_current_user, get_current_user_optional
from app.db.models import Route, RouteVersion, Trip, TripPOI, TripStage
from app.db.session import get_db
from app.services.gpx import geojson_to_gpx

router = APIRouter(tags=["trips"])

SportType = Literal["road", "gravel", "mtb", "offroad", "running"]
VisibilityType = Literal["public", "unlisted", "private"]
StatusType = Literal["draft", "planned", "completed"]
LodgingType = Literal["camping", "hotel", "refuge", "free", "none"]
POIType = Literal["water", "food", "camp", "shelter", "shop", "train", "viewpoint", "custom"]

VALID_SPORTS: set[str] = {"road", "gravel", "mtb", "offroad", "running"}  # type: ignore[assignment]
VALID_VISIBILITIES: set[str] = {"public", "unlisted", "private"}  # type: ignore[assignment]
VALID_STATUSES: set[str] = {"draft", "planned", "completed"}  # type: ignore[assignment]
VALID_LODGING: set[str] = {"camping", "hotel", "refuge", "free", "none"}  # type: ignore[assignment]
VALID_POI_TYPES: set[str] = {"water", "food", "camp", "shelter", "shop", "train", "viewpoint", "custom"}  # type: ignore[assignment]

# ── Limits ────────────────────────────────────────────────────────────────────
# The web service is one small instance, and a trip repeats the geometry of its
# routes in every stage: what ONE trip can return must stay far below its RAM.

MAX_TRIPS_PER_USER = 100
MAX_STAGES_PER_TRIP = 100
MAX_POIS_PER_TRIP = 200
MAX_TRIP_GEOMETRY_BYTES = 5_000_000  # all stages together, repeats included

NameText = Annotated[str, Field(max_length=255)]
UrlText = Annotated[str, Field(max_length=1024)]
TagsText = Annotated[str, Field(max_length=1_000)]
DescriptionText = Annotated[str, Field(max_length=2_000)]
NotesText = Annotated[str, Field(max_length=1_000)]
SourceText = Annotated[str, Field(max_length=50)]


# ── Schemas ───────────────────────────────────────────────────────────────────

class TripCreate(BaseModel):
    name: NameText
    description: DescriptionText | None = None
    sport: SportType = "road"
    visibility: VisibilityType = "private"
    status: StatusType = "draft"
    region: NameText | None = None
    tags_json: TagsText | None = None
    cover_image_url: UrlText | None = None


class TripUpdate(BaseModel):
    name: NameText | None = None
    description: DescriptionText | None = None
    sport: SportType | None = None
    visibility: VisibilityType | None = None
    status: StatusType | None = None
    region: NameText | None = None
    tags_json: TagsText | None = None
    cover_image_url: UrlText | None = None


class StageCreate(BaseModel):
    route_id: str | None = None
    day_index: int = 0
    title: NameText | None = None
    description: DescriptionText | None = None
    estimated_time_min: int | None = None
    lodging_type: LodgingType | None = None
    is_rest_day: bool = False


class StageUpdate(BaseModel):
    route_id: str | None = None
    day_index: int | None = None
    title: NameText | None = None
    description: DescriptionText | None = None
    estimated_time_min: int | None = None
    lodging_type: LodgingType | None = None
    is_rest_day: bool | None = None


class StageReorder(BaseModel):
    stage_ids: list[str] = Field(max_length=1_000)


class POICreate(BaseModel):
    type: POIType = "custom"
    lon: float
    lat: float
    name: NameText | None = None
    notes: NotesText | None = None
    stage_id: str | None = None
    source: SourceText = "user"


class POIUpdate(BaseModel):
    type: POIType | None = None
    lon: float | None = None
    lat: float | None = None
    name: NameText | None = None
    notes: NotesText | None = None
    stage_id: str | None = None


# ── Output Models ────────────────────────────────────────────────────────────

class POIOut(BaseModel):
    model_config = {"from_attributes": True}

    id: str
    trip_id: str
    stage_id: str | None
    type: str
    lon: float
    lat: float
    name: str | None
    notes: str | None
    source: str | None
    created_at: str | None

    @classmethod
    def from_orm_instance(cls, p: TripPOI) -> "POIOut":
        return cls(
            id=p.id,
            trip_id=p.trip_id,
            stage_id=p.stage_id,
            type=p.type,
            lon=p.lon,
            lat=p.lat,
            name=p.name,
            notes=p.notes,
            source=p.source,
            created_at=p.created_at.isoformat() if p.created_at else None,
        )


class StageOut(BaseModel):
    model_config = {"from_attributes": True}

    id: str
    trip_id: str
    route_id: str | None
    day_index: int | None
    title: str | None
    description: str | None
    estimated_time_min: int | None
    lodging_type: str | None
    is_rest_day: bool | None
    created_at: str | None
    updated_at: str | None
    # Enriched route fields
    route_name: str | None = None
    route_sport: str | None = None
    route_distance_m: float | None = None
    route_elevation_gain_m: float | None = None
    route_geometry_geojson: str | None = None

    @classmethod
    def from_orm_instance(cls, s: TripStage, route_data: dict | None = None) -> "StageOut":
        rd = route_data or {}
        return cls(
            id=s.id,
            trip_id=s.trip_id,
            route_id=s.route_id,
            day_index=s.day_index,
            title=s.title,
            description=s.description,
            estimated_time_min=s.estimated_time_min,
            lodging_type=s.lodging_type,
            is_rest_day=s.is_rest_day,
            created_at=s.created_at.isoformat() if s.created_at else None,
            updated_at=s.updated_at.isoformat() if s.updated_at else None,
            route_name=rd.get("route_name"),
            route_sport=rd.get("route_sport"),
            route_distance_m=rd.get("route_distance_m"),
            route_elevation_gain_m=rd.get("route_elevation_gain_m"),
            route_geometry_geojson=rd.get("route_geometry_geojson"),
        )


class TripOut(BaseModel):
    model_config = {"from_attributes": True}

    id: str
    owner_id: str
    name: str
    slug: str | None
    description: str | None
    cover_image_url: str | None
    sport: str
    visibility: str
    status: str
    region: str | None
    tags_json: str | None
    total_distance_m: float | None
    total_dplus_m: float | None
    forked_from_id: str | None
    created_at: str | None
    updated_at: str | None
    stages_count: int = 0
    days_count: int = 0
    stages: list[StageOut] | None = None
    pois: list[POIOut] | None = None

    @classmethod
    def from_orm_instance(
        cls,
        t: Trip,
        stages_count: int = 0,
        days_count: int = 0,
        stages: list[StageOut] | None = None,
        pois: list[POIOut] | None = None,
    ) -> "TripOut":
        return cls(
            id=t.id,
            owner_id=t.owner_id,
            name=t.name,
            slug=t.slug,
            description=t.description,
            cover_image_url=t.cover_image_url,
            sport=t.sport,
            visibility=t.visibility,
            status=t.status,
            region=t.region,
            tags_json=t.tags_json,
            total_distance_m=t.total_distance_m,
            total_dplus_m=t.total_dplus_m,
            forked_from_id=t.forked_from_id,
            created_at=t.created_at.isoformat() if t.created_at else None,
            updated_at=t.updated_at.isoformat() if t.updated_at else None,
            stages_count=stages_count,
            days_count=days_count,
            stages=stages,
            pois=pois,
        )


# ── Helpers ───────────────────────────────────────────────────────────────────

def _release(db: Session) -> None:
    """Give the connection back before the response is sent, once all is read.

    Otherwise a few slow clients hold the whole (small) pool, and the next
    request blocks the event loop waiting for a connection. Objects loaded
    before are expired: reading them again would take a connection again.
    """
    db.rollback()


def _get_trip_or_404(db: Session, trip_id: str) -> Trip:
    t = db.query(Trip).filter(Trip.id == trip_id).first()
    if not t:
        raise HTTPException(status_code=404, detail="Trip not found")
    return t


def _require_trip_owner(trip: Trip, user_id: str) -> None:
    if trip.owner_id != user_id:
        raise HTTPException(status_code=403, detail="Not the trip owner")


def _route_visible_to(route: Route | None, user_id: str) -> bool:
    """Same rule as GET /routes/{id}: a live (not deleted) route that is
    public / unlisted, or owned by ``user_id``."""
    if route is None or route.deleted_at is not None:
        return False
    return route.visibility in ("public", "unlisted") or route.owner_id == user_id


def _require_stage_route(db: Session, route_id: str, user_id: str) -> None:
    """A stage may only reference a route its trip owner can see (404 otherwise,
    like GET /routes/{id}: the existence of a private route is not revealed)."""
    try:
        uuid.UUID(route_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Route not found") from None
    route = db.query(Route).filter(Route.id == route_id).first()
    if not _route_visible_to(route, user_id):
        raise HTTPException(status_code=404, detail="Route not found")


def _visible_routes_filter(trip_owner_id: str) -> ColumnElement[bool]:
    """SQL form of ``_route_visible_to``."""
    return Route.deleted_at.is_(None) & (
        Route.visibility.in_(("public", "unlisted")) | (Route.owner_id == trip_owner_id)
    )


def _geometry_text() -> ColumnElement[str]:
    """The route's geometry, else its current version's (needs the outer join)."""
    return func.coalesce(func.nullif(Route.geometry_geojson, ""), RouteVersion.geometry_geojson)


def _geometry_sizes(db: Session, route_ids: set[str], trip_owner_id: str) -> dict[str, int]:
    """Bytes of each visible route's geometry, measured without loading it."""
    if not route_ids:
        return {}
    rows = (
        db.query(Route.id, func.coalesce(func.octet_length(_geometry_text()), 0))
        .outerjoin(RouteVersion, RouteVersion.id == Route.current_version_id)
        .filter(Route.id.in_(route_ids), _visible_routes_filter(trip_owner_id))
    )
    return {route_id: size for route_id, size in rows}


@dataclass(frozen=True)
class _TripGeometries:
    """Geometries of a trip's stages, at most MAX_TRIP_GEOMETRY_BYTES in all."""
    by_stage: dict[str, str]  # stage id → GeoJSON
    complete: bool  # False when a stage was left out to stay under the limit


def _load_geometries(db: Session, stages: list[TripStage], trip_owner_id: str) -> _TripGeometries:
    """Checked on every read: a linked route can grow after being attached.

    Stages sharing a route share one string. A stage that does not fit is left
    out, in trip order.
    """
    sizes = _geometry_sizes(db, {s.route_id for s in stages if s.route_id}, trip_owner_id)
    kept: dict[str, str] = {}  # stage id → route id
    total = 0
    complete = True
    for s in stages:
        size = sizes.get(s.route_id, 0) if s.route_id else 0
        if not size:
            continue
        if total + size > MAX_TRIP_GEOMETRY_BYTES:
            complete = False
            continue
        total += size
        kept[s.id] = s.route_id
    texts: dict[str, str] = {}
    if kept:
        texts = {
            route_id: geometry
            for route_id, geometry in db.query(Route.id, _geometry_text())
            .outerjoin(RouteVersion, RouteVersion.id == Route.current_version_id)
            .filter(Route.id.in_(set(kept.values())))
        }
    return _TripGeometries(
        by_stage={sid: texts[rid] for sid, rid in kept.items() if texts.get(rid)},
        complete=complete,
    )


def _trip_stages(db: Session, trip_id: str) -> list[TripStage]:
    return (
        db.query(TripStage).filter(TripStage.trip_id == trip_id)
        .order_by(TripStage.day_index, TripStage.id)  # id: same order on every read
        .all()
    )


def _check_trip_count(db: Session, user_id: str) -> None:
    if db.query(func.count(Trip.id)).filter(Trip.owner_id == user_id).scalar() >= MAX_TRIPS_PER_USER:
        raise HTTPException(409, f"Limite atteinte : {MAX_TRIPS_PER_USER} voyages par compte")


def _canonical_id(value: str) -> str:
    """The database's spelling of an id (clients may send upper case)."""
    try:
        return str(uuid.UUID(value))
    except ValueError:
        return value


def _check_trip_geometry(db: Session, trip: Trip, route_id: str, replaced: TripStage | None = None) -> None:
    """409 when a stage on ``route_id`` makes the trip too heavy to return.

    A trip already over the limit can still swap a route for a lighter one.
    """
    route_id = _canonical_id(route_id)
    stages = _trip_stages(db, trip.id)
    old_id = replaced.route_id if replaced else None
    linked = [s.route_id for s in stages if s.route_id and (replaced is None or s.id != replaced.id)]
    sizes = _geometry_sizes(db, {*linked, route_id} | ({old_id} if old_id else set()), trip.owner_id)
    added = sizes.get(route_id, 0)
    if added <= (sizes.get(old_id, 0) if old_id else 0):
        return
    if sum(sizes.get(rid, 0) for rid in linked) + added > MAX_TRIP_GEOMETRY_BYTES:
        raise HTTPException(409, "Limite atteinte : les tracés de ce voyage sont trop lourds")


def _recompute_trip_stats(db: Session, trip: Trip) -> None:
    """Recompute total_distance_m and total_dplus_m from linked routes (single JOIN query)."""
    db.flush()  # ensure pending adds/deletes are visible to the query
    rows = (
        db.query(Route.distance_m, Route.elevation_gain_m)
        .join(TripStage, TripStage.route_id == Route.id)
        .filter(
            TripStage.trip_id == trip.id,
            TripStage.is_rest_day == False,  # noqa: E712
            # Only routes the trip owner can see (same rule as _route_visible_to).
            _visible_routes_filter(trip.owner_id),
        )
        .all()
    )
    trip.total_distance_m = sum(r.distance_m or 0 for r in rows)
    trip.total_dplus_m = sum(r.elevation_gain_m or 0 for r in rows)


def _stage_outs(db: Session, stages: list[TripStage], trip_owner_id: str) -> list[StageOut]:
    """Stages enriched with their route's data (nothing for a route the trip
    owner can no longer see: made private by its author, deleted)."""
    route_ids = {s.route_id for s in stages if s.route_id}
    routes: dict[str, dict] = {}
    if route_ids:
        # Columns only: loading whole routes would load every geometry.
        rows = db.query(
            Route.id, Route.name, Route.sport, Route.distance_m, Route.elevation_gain_m,
        ).filter(Route.id.in_(route_ids), _visible_routes_filter(trip_owner_id))
        routes = {
            r.id: {
                "route_name": r.name,
                "route_sport": r.sport,
                "route_distance_m": r.distance_m,
                "route_elevation_gain_m": r.elevation_gain_m,
            }
            for r in rows
        }
    geometries = _load_geometries(db, stages, trip_owner_id).by_stage
    return [
        StageOut.from_orm_instance(
            s, route_data={**routes.get(s.route_id, {}), "route_geometry_geojson": geometries.get(s.id)},
        )
        for s in stages
    ]


def _build_stage_out(db: Session, stage: TripStage, trip_owner_id: str) -> StageOut:
    """Build a StageOut with enriched route data."""
    return _stage_outs(db, [stage], trip_owner_id)[0]


def _trip_out(db: Session, trip: Trip, include_children: bool = False) -> TripOut:
    """Build trip output, optionally with stages and POIs."""
    if not include_children:
        count, last_day = db.query(
            func.count(TripStage.id), func.max(func.coalesce(TripStage.day_index, 0)),
        ).filter(TripStage.trip_id == trip.id).one()
        return TripOut.from_orm_instance(trip, stages_count=count, days_count=last_day + 1 if count else 0)
    stages = _trip_stages(db, trip.id)
    pois = db.query(TripPOI).filter(TripPOI.trip_id == trip.id).all()
    return TripOut.from_orm_instance(
        trip,
        stages_count=len(stages),
        days_count=max((s.day_index or 0 for s in stages), default=-1) + 1,
        stages=_stage_outs(db, stages, trip.owner_id),
        pois=[POIOut.from_orm_instance(p) for p in pois],
    )


@dataclass(frozen=True)
class _ExportStage:
    day_index: int
    title: str | None
    geojson: str


def _export_stages(db: Session, trip: Trip) -> list[_ExportStage]:
    """Stages of a GPX export. 409 rather than a file silently missing stages.

    Ends the session's transaction (see ``_release``).
    """
    stages = [s for s in _trip_stages(db, trip.id) if not s.is_rest_day]
    geometries = _load_geometries(db, stages, trip.owner_id)
    export = [
        _ExportStage(s.day_index or 0, s.title, geometries.by_stage[s.id])
        for s in stages if s.id in geometries.by_stage
    ]
    _release(db)
    if not geometries.complete:
        raise HTTPException(409, "Voyage trop lourd pour un seul fichier : exportez ses étapes une par une")
    return export


def _track_xml(stage: _ExportStage) -> str | None:
    """One <trk>, or None when the stored geometry is not a usable line."""
    try:
        coords = json.loads(stage.geojson).get("coordinates", [])
        trkpts = "\n".join(
            f'      <trkpt lat="{pt[1]}" lon="{pt[0]}">'
            + (f"<ele>{pt[2]}</ele>" if len(pt) > 2 else "")
            + "</trkpt>"
            for pt in coords
        )
    except Exception:
        return None
    if not trkpts:
        return None
    track_name = xml_escape(stage.title or f"Jour {stage.day_index + 1}")
    return f"""  <trk>
    <name>{track_name}</name>
    <trkseg>
{trkpts}
    </trkseg>
  </trk>"""


async def _merged_gpx(stages: list[_ExportStage]) -> AsyncIterator[str]:
    """Sent track by track: the whole file (several times the size of the
    geometries) is never in memory. Async on purpose: concurrent exports then
    parse one track at a time between them, not one each."""
    yield '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="CHEMINS COMMUNS">\n'
    first = True
    for stage in stages:
        track = _track_xml(stage)
        if track is None:
            continue
        yield track if first else "\n" + track
        first = False
    yield "\n</gpx>"


# ── Trip CRUD ─────────────────────────────────────────────────────────────────

@router.post("/trips", status_code=201)
async def create_trip(
    body: TripCreate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> TripOut:
    if body.sport not in VALID_SPORTS:
        raise HTTPException(status_code=422, detail=f"Invalid sport: {body.sport}")
    if body.visibility not in VALID_VISIBILITIES:
        raise HTTPException(status_code=422, detail=f"Invalid visibility: {body.visibility}")
    if body.status not in VALID_STATUSES:
        raise HTTPException(status_code=422, detail=f"Invalid status: {body.status}")
    _check_trip_count(db, current_user.user_id)

    trip = Trip(
        id=str(uuid.uuid4()),
        owner_id=current_user.user_id,
        name=body.name,
        slug=None,
        description=body.description,
        cover_image_url=body.cover_image_url,
        sport=body.sport,
        visibility=body.visibility,
        status=body.status,
        region=body.region,
        tags_json=body.tags_json,
        total_distance_m=0,
        total_dplus_m=0,
        forked_from_id=None,
    )
    db.add(trip)
    db.commit()
    db.refresh(trip)
    return _trip_out(db, trip)


@router.get("/trips")
async def list_trips(
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)],
    db: Annotated[Session, Depends(get_db, scope="function")],
    visibility: str | None = None,
    sport: str | None = None,
    status: str | None = None,
) -> list[TripOut]:
    user_id = current_user.user_id if current_user else None
    q = db.query(Trip)

    # Visibility: non-owners can only see public/unlisted non-draft trips
    if user_id:
        q = q.filter(
            or_(
                Trip.owner_id == user_id,
                (Trip.visibility != "private") & (Trip.status != "draft"),
            )
        )
    else:
        q = q.filter(Trip.visibility != "private", Trip.status != "draft")

    # Optional filters
    if visibility:
        if user_id:
            # Owner can see their own regardless of visibility filter
            q = q.filter(or_(Trip.visibility == visibility, Trip.owner_id == user_id))
        else:
            q = q.filter(Trip.visibility == visibility)
    if sport:
        q = q.filter(Trip.sport == sport)
    if status:
        q = q.filter(Trip.status == status)

    out = [_trip_out(db, t) for t in q.all()]
    _release(db)
    return out


@router.get("/trips/{trip_id}")
async def get_trip(
    trip_id: str,
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> TripOut:
    trip = _get_trip_or_404(db, trip_id)
    user_id = current_user.user_id if current_user else None
    is_owner = user_id and trip.owner_id == user_id
    if trip.visibility == "private" and not is_owner:
        raise HTTPException(status_code=404, detail="Trip not found")
    out = _trip_out(db, trip, include_children=True)
    _release(db)
    return out


@router.put("/trips/{trip_id}")
async def update_trip(
    trip_id: str,
    body: TripUpdate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> TripOut:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)

    if body.name is not None:
        trip.name = body.name
    if body.description is not None:
        trip.description = body.description
    if body.sport is not None:
        if body.sport not in VALID_SPORTS:
            raise HTTPException(status_code=422, detail=f"Invalid sport: {body.sport}")
        trip.sport = body.sport
    if body.visibility is not None:
        if body.visibility not in VALID_VISIBILITIES:
            raise HTTPException(status_code=422, detail=f"Invalid visibility: {body.visibility}")
        trip.visibility = body.visibility
    if body.status is not None:
        if body.status not in VALID_STATUSES:
            raise HTTPException(status_code=422, detail=f"Invalid status: {body.status}")
        trip.status = body.status
    if body.region is not None:
        trip.region = body.region
    if body.tags_json is not None:
        trip.tags_json = body.tags_json
    if body.cover_image_url is not None:
        trip.cover_image_url = body.cover_image_url
    db.commit()
    db.refresh(trip)
    out = _trip_out(db, trip, include_children=True)
    _release(db)
    return out


@router.delete("/trips/{trip_id}", status_code=204)
async def delete_trip(
    trip_id: str,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> None:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)
    # Cascade delete stages and POIs
    db.query(TripPOI).filter(TripPOI.trip_id == trip_id).delete()
    db.query(TripStage).filter(TripStage.trip_id == trip_id).delete()
    db.delete(trip)
    db.commit()


# ── Fork ──────────────────────────────────────────────────────────────────────

@router.post("/trips/{trip_id}/fork", status_code=201)
async def fork_trip(
    trip_id: str,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> TripOut:
    trip = _get_trip_or_404(db, trip_id)
    user_id = current_user.user_id
    if trip.visibility == "private" and trip.owner_id != user_id:
        raise HTTPException(status_code=403, detail="Impossible de créer une variante d'un voyage privé")
    _check_trip_count(db, user_id)
    stages = _trip_stages(db, trip_id)
    pois = db.query(TripPOI).filter(TripPOI.trip_id == trip_id).all()
    if len(stages) > MAX_STAGES_PER_TRIP or len(pois) > MAX_POIS_PER_TRIP:
        raise HTTPException(409, "Voyage trop grand pour en créer une variante")

    new_trip = Trip(
        id=str(uuid.uuid4()),
        owner_id=user_id,
        name=trip.name,
        slug=None,
        description=trip.description,
        cover_image_url=trip.cover_image_url,
        sport=trip.sport,
        visibility="private",
        status="draft",
        region=trip.region,
        tags_json=trip.tags_json,
        total_distance_m=trip.total_distance_m,
        total_dplus_m=trip.total_dplus_m,
        forked_from_id=trip_id,
    )
    db.add(new_trip)

    # Deep copy stages
    stage_id_map: dict[str, str] = {}
    for s in stages:
        new_sid = str(uuid.uuid4())
        stage_id_map[s.id] = new_sid
        db.add(TripStage(
            id=new_sid,
            trip_id=new_trip.id,
            route_id=s.route_id,
            day_index=s.day_index,
            title=s.title,
            description=s.description,
            estimated_time_min=s.estimated_time_min,
            lodging_type=s.lodging_type,
            is_rest_day=s.is_rest_day,
        ))

    # Deep copy POIs
    for p in pois:
        db.add(TripPOI(
            id=str(uuid.uuid4()),
            trip_id=new_trip.id,
            stage_id=stage_id_map.get(p.stage_id) if p.stage_id else None,
            type=p.type,
            lon=p.lon,
            lat=p.lat,
            name=p.name,
            notes=p.notes,
            source=p.source,
        ))

    _recompute_trip_stats(db, new_trip)
    db.commit()
    db.refresh(new_trip)
    out = _trip_out(db, new_trip, include_children=True)
    _release(db)
    return out


# ── Stages ────────────────────────────────────────────────────────────────────

@router.post("/trips/{trip_id}/stages", status_code=201)
async def add_stage(
    trip_id: str,
    body: StageCreate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> StageOut:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)

    if body.lodging_type and body.lodging_type not in VALID_LODGING:
        raise HTTPException(status_code=422, detail=f"Invalid lodging_type: {body.lodging_type}")
    if db.query(func.count(TripStage.id)).filter(TripStage.trip_id == trip_id).scalar() >= MAX_STAGES_PER_TRIP:
        raise HTTPException(409, f"Limite atteinte : {MAX_STAGES_PER_TRIP} étapes par voyage")
    if body.route_id:
        _require_stage_route(db, body.route_id, current_user.user_id)
        _check_trip_geometry(db, trip, body.route_id)

    stage = TripStage(
        id=str(uuid.uuid4()),
        trip_id=trip_id,
        route_id=body.route_id,
        day_index=body.day_index,
        title=body.title,
        description=body.description,
        estimated_time_min=body.estimated_time_min,
        lodging_type=body.lodging_type,
        is_rest_day=body.is_rest_day,
    )
    db.add(stage)
    _recompute_trip_stats(db, trip)
    db.commit()
    db.refresh(stage)
    out = _build_stage_out(db, stage, trip.owner_id)
    _release(db)
    return out


@router.put("/trips/{trip_id}/stages/reorder")
async def reorder_stages(
    trip_id: str,
    body: StageReorder,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> list[StageOut]:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)

    stages = {s.id: s for s in _trip_stages(db, trip_id)}
    for i, sid in enumerate(body.stage_ids):
        stage = stages.get(_canonical_id(sid))
        if not stage:
            raise HTTPException(status_code=404, detail=f"Stage {sid} not found in this trip")
        stage.day_index = i
    db.commit()

    out = _stage_outs(db, _trip_stages(db, trip_id), trip.owner_id)
    _release(db)
    return out


@router.put("/trips/{trip_id}/stages/{stage_id}")
async def update_stage(
    trip_id: str,
    stage_id: str,
    body: StageUpdate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> StageOut:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)
    stage = db.query(TripStage).filter(
        TripStage.id == stage_id, TripStage.trip_id == trip_id
    ).first()
    if not stage:
        raise HTTPException(status_code=404, detail="Stage not found")

    if body.lodging_type is not None and body.lodging_type not in VALID_LODGING:
        raise HTTPException(status_code=422, detail=f"Invalid lodging_type: {body.lodging_type}")
    if body.route_id is not None and body.route_id != stage.route_id:
        _require_stage_route(db, body.route_id, current_user.user_id)
        _check_trip_geometry(db, trip, body.route_id, replaced=stage)

    for field in ("route_id", "day_index", "title", "description", "estimated_time_min", "lodging_type", "is_rest_day"):
        val = getattr(body, field, None)
        if val is not None:
            setattr(stage, field, val)
    _recompute_trip_stats(db, trip)
    db.commit()
    db.refresh(stage)
    out = _build_stage_out(db, stage, trip.owner_id)
    _release(db)
    return out


@router.delete("/trips/{trip_id}/stages/{stage_id}", status_code=204)
async def remove_stage(
    trip_id: str,
    stage_id: str,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> None:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)
    stage = db.query(TripStage).filter(
        TripStage.id == stage_id, TripStage.trip_id == trip_id
    ).first()
    if not stage:
        raise HTTPException(status_code=404, detail="Stage not found")
    db.delete(stage)
    _recompute_trip_stats(db, trip)
    db.commit()


# ── POIs ──────────────────────────────────────────────────────────────────────

@router.post("/trips/{trip_id}/pois", status_code=201)
async def add_poi(
    trip_id: str,
    body: POICreate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> POIOut:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)

    if body.type not in VALID_POI_TYPES:
        raise HTTPException(status_code=422, detail=f"Invalid POI type: {body.type}")

    if db.query(func.count(TripPOI.id)).filter(TripPOI.trip_id == trip_id).scalar() >= MAX_POIS_PER_TRIP:
        raise HTTPException(409, f"Limite atteinte : {MAX_POIS_PER_TRIP} points par voyage")

    poi = TripPOI(
        id=str(uuid.uuid4()),
        trip_id=trip_id,
        stage_id=body.stage_id,
        type=body.type,
        lon=body.lon,
        lat=body.lat,
        name=body.name,
        notes=body.notes,
        source=body.source,
    )
    db.add(poi)
    db.commit()
    db.refresh(poi)
    return POIOut.from_orm_instance(poi)


@router.put("/trips/{trip_id}/pois/{poi_id}")
async def update_poi(
    trip_id: str,
    poi_id: str,
    body: POIUpdate,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> POIOut:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)
    poi = db.query(TripPOI).filter(
        TripPOI.id == poi_id, TripPOI.trip_id == trip_id
    ).first()
    if not poi:
        raise HTTPException(status_code=404, detail="POI not found")

    if body.type is not None and body.type not in VALID_POI_TYPES:
        raise HTTPException(status_code=422, detail=f"Invalid POI type: {body.type}")

    for field in ("type", "lon", "lat", "name", "notes", "stage_id"):
        val = getattr(body, field, None)
        if val is not None:
            setattr(poi, field, val)
    db.commit()
    db.refresh(poi)
    return POIOut.from_orm_instance(poi)


@router.delete("/trips/{trip_id}/pois/{poi_id}", status_code=204)
async def remove_poi(
    trip_id: str,
    poi_id: str,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> None:
    trip = _get_trip_or_404(db, trip_id)
    _require_trip_owner(trip, current_user.user_id)
    poi = db.query(TripPOI).filter(
        TripPOI.id == poi_id, TripPOI.trip_id == trip_id
    ).first()
    if not poi:
        raise HTTPException(status_code=404, detail="POI not found")
    db.delete(poi)
    db.commit()


# ── GPX Export ────────────────────────────────────────────────────────────────

@router.get("/trips/{trip_id}/stages/{stage_id}/gpx")
async def stage_gpx(
    trip_id: str,
    stage_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
) -> Response:
    """Download a single stage as GPX."""
    trip = _get_trip_or_404(db, trip_id)
    user_id = current_user.user_id if current_user else None
    if trip.visibility == "private" and (not user_id or trip.owner_id != user_id):
        raise HTTPException(status_code=404, detail="Trip not found")
    stage = db.query(TripStage).filter(
        TripStage.id == stage_id, TripStage.trip_id == trip_id
    ).first()
    if not stage:
        raise HTTPException(status_code=404, detail="Stage not found")

    geometries = _load_geometries(db, [stage], trip.owner_id)
    geojson_str = geometries.by_stage.get(stage.id)
    stage_title = stage.title or f"etape_{(stage.day_index or 0) + 1}"
    _release(db)
    if not geometries.complete:
        raise HTTPException(409, "Tracé trop lourd pour être exporté")
    if not geojson_str:
        raise HTTPException(status_code=404, detail="Stage has no geometry")

    gpx_xml = geojson_to_gpx(geojson_str, name=stage_title)
    safe_title = stage_title.replace(" ", "_").lower()[:40]
    return Response(
        content=gpx_xml,
        media_type="application/gpx+xml",
        headers={"Content-Disposition": f'attachment; filename="{safe_title}.gpx"'},
    )


@router.get("/trips/{trip_id}/gpx")
async def trip_gpx(
    trip_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
) -> Response:
    """Merged GPX — one <trk> per stage."""
    trip = _get_trip_or_404(db, trip_id)
    user_id = current_user.user_id if current_user else None
    if trip.visibility == "private" and (not user_id or trip.owner_id != user_id):
        raise HTTPException(status_code=404, detail="Trip not found")
    safe_name = trip.name.replace(" ", "_").lower()[:40]
    stages = _export_stages(db, trip)
    return StreamingResponse(
        _merged_gpx(stages),
        media_type="application/gpx+xml",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.gpx"'},
    )


@router.get("/trips/{trip_id}/gpx/zip")
async def trip_gpx_zip(
    trip_id: str,
    db: Annotated[Session, Depends(get_db, scope="function")],
    current_user: Annotated[AuthenticatedUser | None, Depends(get_current_user_optional)] = None,
) -> Response:
    """ZIP archive with one GPX per stage."""
    trip = _get_trip_or_404(db, trip_id)
    user_id = current_user.user_id if current_user else None
    if trip.visibility == "private" and (not user_id or trip.owner_id != user_id):
        raise HTTPException(status_code=404, detail="Trip not found")
    safe_name = trip.name.replace(" ", "_").lower()[:40]
    stages = _export_stages(db, trip)

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for s in stages:
            stage_title = s.title or "etape"
            safe_title = stage_title.replace(" ", "_").lower()[:30]
            filename = f"jour_{s.day_index + 1}_{safe_title}.gpx"
            zf.writestr(filename, geojson_to_gpx(s.geojson, name=stage_title))

    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}_stages.zip"'},
    )
