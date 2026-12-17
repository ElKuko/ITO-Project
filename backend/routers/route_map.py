"""Route map for admins: every store with its location, route stops and recent activity,
plus saving route changes and exact store locations."""

import math
from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from ..auth import get_current_user
from ..database import get_db
from ..models import Route, RouteStop, SellerMessage, Store, StoreVisit, User, VisitSKUAction

router = APIRouter(prefix="/api/route-map", tags=["route-map"])

from ..route_days import ROUTE_DAYS as DAYS, anchor_for, pr_today, week_letter

# Approximate town centers (municipio downtowns), used until a store has an exact location
# or GPS from visits.
TOWN_CENTERS = {
    "adjuntas": (18.1627, -66.7222), "aguada": (18.3794, -67.1883), "aguadilla": (18.4274, -67.1541),
    "añasco": (18.2827, -67.1396), "arecibo": (18.4724, -66.7157), "barceloneta": (18.4505, -66.5385),
    "bayamón": (18.3989, -66.1557), "cabo rojo": (18.0866, -67.1457), "caguas": (18.2341, -66.0485),
    "camuy": (18.4839, -66.8449), "canóvanas": (18.3793, -65.9013), "carolina": (18.3808, -65.9574),
    "cataño": (18.4413, -66.1179), "cayey": (18.1119, -66.1660), "ciales": (18.3361, -66.4688),
    "corozal": (18.3411, -66.3168), "dorado": (18.4588, -66.2677), "fajardo": (18.3258, -65.6524),
    "florida": (18.3625, -66.5613), "guayama": (17.9841, -66.1138), "guaynabo": (18.3575, -66.1110),
    "gurabo": (18.2544, -65.9729), "hatillo": (18.4863, -66.8254), "humacao": (18.1497, -65.8272),
    "isabela": (18.5008, -67.0244), "jayuya": (18.2186, -66.5916), "juncos": (18.2275, -65.9210),
    "lares": (18.2947, -66.8771), "las piedras": (18.1830, -65.8663), "loíza": (18.4313, -65.8802),
    "manatí": (18.4277, -66.4922), "mayagüez": (18.2013, -67.1397), "moca": (18.3947, -67.1131),
    "morovis": (18.3258, -66.4066), "naranjito": (18.3008, -66.2449), "ponce": (18.0111, -66.6141),
    "quebradillas": (18.4738, -66.9385), "rincón": (18.3402, -67.2499), "río grande": (18.3802, -65.8313),
    "san germán": (18.0810, -67.0411), "san juan": (18.4655, -66.1057), "san sebastián": (18.3366, -66.9900),
    "toa alta": (18.3883, -66.2482), "toa baja": (18.4441, -66.2546), "trujillo alto": (18.3547, -66.0074),
    "utuado": (18.2655, -66.7005), "vega alta": (18.4122, -66.3313), "vega baja": (18.4444, -66.3876),
    "yauco": (18.0350, -66.8499),
    # Communities used as "pueblo" on route sheets
    "levittown": (18.4426, -66.1786), "hato tejas": (18.3957, -66.1845),
}
PR_BOUNDS = (17.8, 18.6, -67.4, -65.2)  # lat min/max, lng min/max: ignore GPS outside Puerto Rico


def _in_pr(lat, lng) -> bool:
    return lat is not None and lng is not None and PR_BOUNDS[0] <= lat <= PR_BOUNDS[1] and PR_BOUNDS[2] <= lng <= PR_BOUNDS[3]


def _admin(user: User):
    if user.role not in ("admin", "supervisor"):
        raise HTTPException(status_code=403, detail="Admin/supervisor access required")


def _spread(lat, lng, index, count):
    """Place stores sharing a town center on a small circle (~400 m) so pins don't stack."""
    if count <= 1:
        return lat, lng
    angle = 2 * math.pi * index / count
    return lat + 0.0036 * math.cos(angle), lng + 0.0036 * math.sin(angle) / math.cos(math.radians(lat))


@router.get("/")
def route_map(days: int = 30, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Stores (with location and how it was obtained), routes and their stops, and each
    store's activity over the last `days` days (submitted visits)."""
    _admin(current_user)
    since = datetime.utcnow() - timedelta(days=days)
    stores = db.query(Store).filter(Store.is_active == True).order_by(Store.name).all()

    gps = {sid: (lat, lng) for sid, lat, lng in db.query(
        StoreVisit.store_id, func.avg(StoreVisit.latitude), func.avg(StoreVisit.longitude)
    ).filter(StoreVisit.latitude != None, StoreVisit.longitude != None,
             StoreVisit.latitude.between(PR_BOUNDS[0], PR_BOUNDS[1]),
             StoreVisit.longitude.between(PR_BOUNDS[2], PR_BOUNDS[3])).group_by(StoreVisit.store_id)}

    submitted = (StoreVisit.status.in_(("submitted", "reviewed")))
    visits = {sid: (n, last) for sid, n, last in db.query(
        StoreVisit.store_id, func.count(StoreVisit.id), func.max(StoreVisit.start_time)
    ).filter(submitted, StoreVisit.start_time >= since).group_by(StoreVisit.store_id)}
    last_ever = dict(db.query(StoreVisit.store_id, func.max(StoreVisit.start_time)).filter(submitted).group_by(StoreVisit.store_id))
    boxes = {sid: (p or 0, f or 0) for sid, p, f in db.query(
        StoreVisit.store_id, func.sum(VisitSKUAction.cajas_puestas), func.sum(VisitSKUAction.cajas_faltaron)
    ).join(VisitSKUAction, VisitSKUAction.visit_id == StoreVisit.id).filter(
        submitted, StoreVisit.start_time >= since, VisitSKUAction.segment != None,
    ).group_by(StoreVisit.store_id)}
    replies = dict(db.query(StoreVisit.store_id, func.count(SellerMessage.id)).join(
        SellerMessage, SellerMessage.visit_id == StoreVisit.id).filter(
        SellerMessage.seller_id != None, SellerMessage.response_photo_id == None).group_by(StoreVisit.store_id))

    # Town-center fallback: spread the stores that share a town
    by_town = {}
    for s in stores:
        if not _in_pr(s.latitude, s.longitude) and s.id not in gps:
            by_town.setdefault((s.pueblo or "").strip().lower(), []).append(s.id)

    out_stores = []
    for s in stores:
        if _in_pr(s.latitude, s.longitude):
            lat, lng, source = s.latitude, s.longitude, "exacta"
        elif s.id in gps:
            (lat, lng), source = gps[s.id], "gps"
        else:
            town = (s.pueblo or "").strip().lower()
            center = TOWN_CENTERS.get(town)
            if center:
                group = by_town.get(town, [s.id])
                lat, lng = _spread(*center, group.index(s.id), len(group))
                source = "pueblo"
            else:
                lat = lng = None
                source = "sin_ubicacion"
        n, last = visits.get(s.id, (0, None))
        p, f = boxes.get(s.id, (0, 0))
        out_stores.append({
            "id": s.id, "name": s.name, "chain": s.chain, "pueblo": s.pueblo, "region": s.region,
            "lat": lat, "lng": lng, "location_source": source,
            "visits": n,
            "last_visit_at": (last_ever.get(s.id).isoformat() + "Z") if last_ever.get(s.id) else None,
            "cajas_puestas": int(p), "cajas_faltaron": int(f),
            "replies_pending": replies.get(s.id, 0),
        })

    routes = db.query(Route).options(joinedload(Route.merchandiser)).filter(Route.is_active == True).order_by(Route.name).all()
    stops = db.query(RouteStop).join(Route).filter(Route.is_active == True).all()
    return {
        "days": list(DAYS),
        "period_days": days,
        "routes": [{"id": r.id, "name": r.name, "merchandiser": r.merchandiser.full_name if r.merchandiser else None,
                    "this_week": week_letter(r.alt_week_anchor, pr_today())}
                   for r in routes],
        "stops": [{"route_id": st.route_id, "store_id": st.store_id, "day": st.day, "visit_order": st.visit_order}
                  for st in stops],
        "stores": out_stores,
    }


class StopIn(BaseModel):
    store_id: int
    day: str
    visit_order: int


class RouteStopsIn(BaseModel):
    stops: list[StopIn]


@router.put("/routes/{route_id}/stops")
def save_route_stops(route_id: int, req: RouteStopsIn, db: Session = Depends(get_db),
                     current_user: User = Depends(get_current_user)):
    """Replace a route's stops (store, day, order). Orders are renumbered 1..n per day."""
    _admin(current_user)
    route = db.query(Route).filter(Route.id == route_id).first()
    if not route:
        raise HTTPException(status_code=404, detail="Ruta no encontrada")
    bad_days = {s.day for s in req.stops} - set(DAYS)
    if bad_days:
        raise HTTPException(status_code=400, detail=f"Días inválidos: {sorted(bad_days)}")
    ids = [s.store_id for s in req.stops]
    if len(ids) != len(set(ids)):
        raise HTTPException(status_code=400, detail="Una tienda aparece más de una vez en la ruta")
    known = {sid for (sid,) in db.query(Store.id).filter(Store.id.in_(ids))} if ids else set()
    if set(ids) - known:
        raise HTTPException(status_code=400, detail=f"Tiendas no encontradas: {sorted(set(ids) - known)}")

    db.query(RouteStop).filter(RouteStop.route_id == route_id).delete(synchronize_session=False)
    for day in DAYS:
        day_stops = sorted((s for s in req.stops if s.day == day), key=lambda s: s.visit_order)
        for n, s in enumerate(day_stops, 1):
            db.add(RouteStop(route_id=route_id, store_id=s.store_id, day=day, visit_order=n))
    db.commit()
    return {"route_id": route_id, "stops": len(req.stops)}


class AltWeekIn(BaseModel):
    this_week: str  # "A" | "B"


@router.put("/routes/{route_id}/alt-week")
def set_alt_week(route_id: int, req: AltWeekIn, db: Session = Depends(get_db),
                 current_user: User = Depends(get_current_user)):
    """Say whether the current week is an "A" or a "B" week for days that alternate."""
    _admin(current_user)
    if req.this_week not in ("A", "B"):
        raise HTTPException(status_code=400, detail="Use A o B")
    route = db.query(Route).filter(Route.id == route_id).first()
    if not route:
        raise HTTPException(status_code=404, detail="Ruta no encontrada")
    route.alt_week_anchor = anchor_for(req.this_week, pr_today())
    db.commit()
    return {"route_id": route.id, "this_week": week_letter(route.alt_week_anchor, pr_today())}


class LocationIn(BaseModel):
    latitude: Optional[float] = None
    longitude: Optional[float] = None


@router.put("/stores/{store_id}/location")
def set_store_location(store_id: int, req: LocationIn, db: Session = Depends(get_db),
                       current_user: User = Depends(get_current_user)):
    """Set a store's exact location (e.g. by dragging its pin). Send nulls to clear it."""
    _admin(current_user)
    store = db.query(Store).filter(Store.id == store_id).first()
    if not store:
        raise HTTPException(status_code=404, detail="Tienda no encontrada")
    if req.latitude is not None and not _in_pr(req.latitude, req.longitude):
        raise HTTPException(status_code=400, detail="La ubicación debe estar en Puerto Rico")
    store.latitude, store.longitude = req.latitude, req.longitude
    db.commit()
    return {"id": store.id, "latitude": store.latitude, "longitude": store.longitude}
