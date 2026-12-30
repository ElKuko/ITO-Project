"""What the phone downloads to work a day without signal ("download the day")."""

from datetime import datetime

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session, joinedload

from ..auth import get_current_user
from ..database import get_db
from ..models import Route, RouteMember, RouteStop, SKU, Store, StoreNote, StoreSKUApproval, User
from ..quarters import effective_quarter
from ..schemas import SKUOut, StoreOut
from .routes import get_my_route_today
from .store_notes import _out as note_out
from .visits import SEGMENTS

router = APIRouter(prefix="/api/offline", tags=["offline"])


def _route_store_ids(db: Session, user: User) -> set:
    """Stores on the routes this user works (assigned or as a member)."""
    route_ids = {r.id for r in db.query(Route.id).filter(Route.merchandiser_id == user.id, Route.is_active == True)}
    route_ids |= {m.route_id for m in db.query(RouteMember.route_id).filter(RouteMember.user_id == user.id)}
    if not route_ids:
        return set()
    return {s.store_id for s in db.query(RouteStop.store_id).filter(RouteStop.route_id.in_(route_ids))}


def store_skus(db: Session, store_id: int) -> dict:
    """The SKUs a new visit to this store covers, per section (same as a visit's sku-report)."""
    quarter = effective_quarter(db, store_id)
    out = {seg: [] for seg in SEGMENTS}
    if quarter is None:
        return out
    rows = db.query(SKU).join(StoreSKUApproval).filter(
        StoreSKUApproval.store_id == store_id, StoreSKUApproval.quarter == quarter,
        SKU.is_active == True, SKU.section.in_(SEGMENTS),
    ).order_by(SKU.name).all()
    for sku in rows:
        out[sku.section].append(SKUOut.model_validate(sku).model_dump())
    return out


@router.get("/pack")
def offline_pack(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Everything a merchandiser needs to start and finish visits without signal:
    the store list, today's route, each route store's SKUs by section and its office notes.
    Stores not on the user's routes can still be visited offline, but without their SKUs
    (the phone asks for them when it has signal)."""
    stores = db.query(Store).filter(Store.is_active == True).order_by(Store.name).all()
    today = get_my_route_today(db=db, current_user=user)
    ids = _route_store_ids(db, user) | {s["store_id"] for s in today.get("stores", [])}
    notes = {}
    for n in db.query(StoreNote).options(joinedload(StoreNote.author), joinedload(StoreNote.editor)).filter(
            StoreNote.store_id.in_(ids), StoreNote.deleted_at.is_(None), StoreNote.published_at.isnot(None)):
        notes.setdefault(str(n.store_id), []).append(note_out(n))
    for lst in notes.values():
        lst.sort(key=lambda n: n.get("published_at") or "", reverse=True)
    return {
        "generated_at": datetime.utcnow().isoformat() + "Z",
        "user_id": user.id,
        "stores": [StoreOut.model_validate(s).model_dump(mode="json") for s in stores],
        "route_today": today,
        "store_skus": {str(i): store_skus(db, i) for i in sorted(ids)},
        "notes": notes,
    }
