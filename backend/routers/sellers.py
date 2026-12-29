"""Sellers and seller communication.

After a visit is submitted, the SKUs with "cajas para ordenar" > 0 are grouped by the
distributor that handles them (by product type: congelados/refrigerados → Ballester Hermanos, Inc,
secos → Mendez & Co), and one Spanish message is generated per distributor. The merchandiser sends each message (WhatsApp, SMS or copy) and uploads a
screenshot as evidence; the visit is finalized once every seller has evidence.
"""

import json
import os
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..database import get_db
from ..models import Seller, SellerMessage, StoreVisit, User, VisitPhoto, VisitSKUAction
from ..schemas import OpenedIn
from ..storage import storage
from ..timeutil import to_pr

visit_router = APIRouter(prefix="/api/visits", tags=["seller-communication"])
followup_router = APIRouter(prefix="/api/follow-ups", tags=["follow-ups"])

MONTHS = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
          "septiembre", "octubre", "noviembre", "diciembre")


# ── Message generation ───────────────────────────────────────────────────

# Which distributor receives the replenishment request for a SKU, by product type.
# Congelados and refrigerados → Ballester Hermanos, Inc; secos → Mendez & Co.
DISTRIBUTOR_BY_CATEGORY = {
    "productos congelados": "Ballester Hermanos, Inc",
    "productos refrigerados": "Ballester Hermanos, Inc",
    "productos secos": "Mendez & Co",
}
DISTRIBUTOR_BY_SECTION = {  # fallback for SKUs without a category
    "congelados": "Ballester Hermanos, Inc",
    "produce": "Ballester Hermanos, Inc",
    "provisiones": "Mendez & Co",
}


def distributor_for(sku) -> str | None:
    if sku is None:
        return None
    return DISTRIBUTOR_BY_CATEGORY.get((sku.category or "").strip().lower()) \
        or DISTRIBUTOR_BY_SECTION.get(sku.section or "")


def _distributor_record(db: Session, name: str) -> Seller:
    """The Seller row standing for a distributor (created the first time it's needed)."""
    seller = db.query(Seller).filter(Seller.name == name, Seller.is_active == True).first()
    if not seller:
        seller = Seller(name=name, distributor=name)
        db.add(seller)
        db.flush()
    return seller


def _message_text(visit: StoreVisit, merchandiser: str, items: list[dict], total: int) -> str:
    when = to_pr(visit.end_time or datetime.utcnow())
    def line(i):
        ids = " · ".join(part for part in (
            f"UPC {i['upc']}" if i.get("upc") else "",
            f"BHI Item {i['bhi_item_id']}" if i.get("bhi_item_id") else "",
            f"Vendor {i['bhi_vendor_id']}" if i.get("bhi_vendor_id") else "",
        ) if part)
        agotado = " (agotado en tienda)" if i.get("agotado") else ""
        return f"- {i['sku_name']}: {i['cajas']} caja{'s' if i['cajas'] != 1 else ''}{agotado}" + (f"\n  {ids}" if ids else "")

    lines = "\n".join(line(i) for i in items)
    store = visit.store.name if visit.store else f"Tienda {visit.store_id}"
    return (
        "Saludos,\n\n"
        f"Durante la visita del {when.day} de {MONTHS[when.month - 1]} a {store}"
        f"{f' ({merchandiser})' if merchandiser else ''} se identificó la necesidad de ordenar los siguientes productos:\n\n"
        f"{lines}\n\n"
        f"*Total: {total} cajas para ordenar.*\n\n"
        "Esta solicitud no es una orden de compra.\nGracias."
    )


# Chains whose stores have no seller-messaging step: their visits finish on submission
# (cajas para ordenar are still recorded and reported). Status "no_aplica".
NO_MESSAGE_CHAINS = ("walmart", "sam's", "sams", "costco")


def skips_seller_messages(store) -> bool:
    if store is None:
        return False
    text = f"{store.chain or ''} {store.name or ''}".lower().replace("’", "'")
    return any(chain in text for chain in NO_MESSAGE_CHAINS)


def generate_seller_messages(db: Session, visit: StoreVisit) -> str:
    """Create the visit's seller messages (once) and set its communication status."""
    if db.query(SellerMessage).filter(SellerMessage.visit_id == visit.id).count():
        return visit.communication_status
    if skips_seller_messages(visit.store):
        visit.communication_status = "no_aplica"
        visit.finalized_at = visit.end_time or datetime.utcnow()
        db.commit()
        return visit.communication_status
    actions = db.query(VisitSKUAction).filter(
        VisitSKUAction.visit_id == visit.id,
        VisitSKUAction.segment != None,
        VisitSKUAction.work_item_id == None,
        VisitSKUAction.cajas_faltaron > 0,
    ).order_by(VisitSKUAction.segment, VisitSKUAction.sku_name).all()

    groups = {}  # seller id (None = sin distribuidor) -> (seller, items)
    for a in actions:  # one row per SKU per visit, so no duplicates across góndolas or sections
        name = distributor_for(a.sku)
        seller = _distributor_record(db, name) if name else None
        key = seller.id if seller else None
        groups.setdefault(key, (seller, []))[1].append({
            "sku_id": a.sku_id, "sku_code": a.sku_code, "sku_name": a.sku_name or (a.sku.name if a.sku else ""),
            "upc": a.sku_code or (a.sku.barcode if a.sku else None),
            "bhi_vendor_id": a.sku.bhi_vendor_id if a.sku else None,
            "bhi_item_id": a.sku.bhi_item_id if a.sku else None,
            "segment": a.segment, "cajas": a.cajas_faltaron, "agotado": bool(a.agotado),
        })

    merchandiser = visit.user.full_name if visit.user else ""
    for seller, items in groups.values():
        total = sum(i["cajas"] for i in items)
        db.add(SellerMessage(
            visit_id=visit.id, seller_id=seller.id if seller else None,
            seller_name=seller.name if seller else None, seller_phone=seller.phone if seller else None,
            distributor=seller.distributor if seller else None,
            items=json.dumps(items, ensure_ascii=False), total_cajas=total,
            message_text=_message_text(visit, merchandiser, items, total) if seller else None,
        ))
    needs_evidence = any(seller for seller, _ in groups.values())
    visit.communication_status = "pending" if needs_evidence else "none"
    if not needs_evidence:
        visit.finalized_at = visit.end_time or datetime.utcnow()
    db.commit()
    return visit.communication_status


# ── Visit communication ───────────────────────────────────────────────────

def _own_visit(db: Session, visit_id: int, user: User) -> StoreVisit:
    visit = db.query(StoreVisit).filter(StoreVisit.id == visit_id).first()
    if not visit:
        raise HTTPException(status_code=404, detail="Visit not found")
    if user.role == "merchandiser" and visit.user_id != user.id:
        raise HTTPException(status_code=403, detail="Access denied")
    return visit


def _iso(dt):
    return dt.isoformat() + "Z" if dt else None


def _communication_out(db: Session, visit: StoreVisit) -> dict:
    messages = db.query(SellerMessage).filter(SellerMessage.visit_id == visit.id).order_by(
        SellerMessage.seller_id == None, SellerMessage.seller_name).all()
    out = []
    for m in messages:
        out.append({
            "id": m.id,
            "seller_id": m.seller_id,
            "seller_name": m.seller_name,
            "seller_phone": m.seller_phone,
            "distributor": m.distributor,
            "items": json.loads(m.items),
            "total_cajas": m.total_cajas,
            "message_text": m.message_text,
            "opened_at": _iso(m.opened_at),
            "opened_channel": m.opened_channel,
            "evidence_url": m.evidence_photo.file_path if m.evidence_photo else None,
            "evidence_at": _iso(m.evidence_at),
            "response_url": m.response_photo.file_path if m.response_photo else None,
            "response_at": _iso(m.response_at),
        })
    sent = [m for m in out if m["seller_id"] is not None]
    return {
        "visit_id": visit.id,
        "store_name": visit.store.name if visit.store else None,
        "status": visit.communication_status,
        "finalized_at": _iso(visit.finalized_at),
        "messages": out,
        "with_evidence": sum(1 for m in sent if m["evidence_url"]),
        "required": len(sent),
    }


@visit_router.get("/{visit_id}/communication")
def get_communication(visit_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    from .chat import can_read_visit
    visit = db.query(StoreVisit).filter(StoreVisit.id == visit_id).first()
    if not visit:
        raise HTTPException(status_code=404, detail="Visit not found")
    if not can_read_visit(db, user, visit):
        raise HTTPException(status_code=403, detail="Access denied")
    return _communication_out(db, visit)


def _message(db: Session, visit: StoreVisit, message_id: int) -> SellerMessage:
    m = db.query(SellerMessage).filter(SellerMessage.id == message_id, SellerMessage.visit_id == visit.id).first()
    if not m or m.seller_id is None:
        raise HTTPException(status_code=404, detail="Mensaje no encontrado")
    return m


@visit_router.post("/{visit_id}/communication/{message_id}/opened")
def mark_opened(visit_id: int, message_id: int, req: OpenedIn,
                db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Records that the merchandiser opened WhatsApp/SMS or copied the message.
    Opening or copying is not proof of sending (that's the evidence)."""
    visit = _own_visit(db, visit_id, user)
    m = _message(db, visit, message_id)
    m.opened_at, m.opened_channel = datetime.utcnow(), req.channel[:20]
    db.commit()
    return {"detail": "ok"}


async def _store_screenshot(db: Session, visit: StoreVisit, file: UploadFile, photo_type: str) -> VisitPhoto:
    ext = os.path.splitext(file.filename or "captura.jpg")[1] or ".jpg"
    filename = f"{visit.id}_{photo_type}_{uuid.uuid4().hex}{ext}"
    url = await storage.upload(await file.read(), filename, file.content_type or "image/jpeg")
    photo = VisitPhoto(visit_id=visit.id, photo_type=photo_type, file_path=url, captured_at=datetime.utcnow())
    db.add(photo)
    db.flush()
    return photo


@visit_router.post("/{visit_id}/communication/{message_id}/evidence")
async def upload_evidence(visit_id: int, message_id: int, file: UploadFile = File(...),
                          db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Screenshot or photo showing the message was sent (from the photo library is fine).
    Once every seller has evidence, the visit is finalized."""
    visit = _own_visit(db, visit_id, user)
    if visit.communication_status not in ("pending", "done"):
        raise HTTPException(status_code=400, detail="Esta visita no tiene mensajes pendientes")
    m = _message(db, visit, message_id)
    photo = await _store_screenshot(db, visit, file, "communication_evidence")
    m.evidence_photo_id, m.evidence_at = photo.id, datetime.utcnow()
    db.flush()

    pending = db.query(SellerMessage).filter(
        SellerMessage.visit_id == visit.id, SellerMessage.seller_id != None,
        SellerMessage.evidence_photo_id == None,
    ).count()
    if not pending and visit.communication_status == "pending":
        visit.communication_status, visit.finalized_at = "done", datetime.utcnow()
    db.commit()
    return _communication_out(db, visit)


# ── Follow-ups ("Pendiente" tab): the distributor's reply ─────────────────

@visit_router.post("/{visit_id}/communication/{message_id}/response")
async def upload_response(visit_id: int, message_id: int, file: UploadFile = File(...),
                          db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Optional follow-up: a screenshot of the distributor's reply to a message that was sent."""
    visit = _own_visit(db, visit_id, user)
    m = _message(db, visit, message_id)
    if not m.evidence_photo_id:
        raise HTTPException(status_code=400, detail="Primero envíe el mensaje")
    photo = await _store_screenshot(db, visit, file, "communication_response")
    m.response_photo_id, m.response_at = photo.id, datetime.utcnow()
    db.commit()
    return _communication_out(db, visit)


@followup_router.get("/")
def list_follow_ups(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """The merchandiser's follow-up tasks: sent messages still waiting for the distributor's
    reply (oldest first), plus the most recently completed ones."""
    q = db.query(SellerMessage, StoreVisit).join(StoreVisit, SellerMessage.visit_id == StoreVisit.id).filter(
        SellerMessage.seller_id != None, SellerMessage.evidence_photo_id != None,
    )
    if user.role == "merchandiser":
        q = q.filter(StoreVisit.user_id == user.id)

    def out(m, v):
        return {
            "message_id": m.id,
            "visit_id": v.id,
            "store_name": v.store.name if v.store else None,
            "visit_date": _iso(v.start_time),
            "distributor": m.seller_name,
            "sku_count": len(json.loads(m.items)),
            "total_cajas": m.total_cajas,
            "message_text": m.message_text,
            "sent_at": _iso(m.evidence_at),
            "evidence_url": m.evidence_photo.file_path if m.evidence_photo else None,
            "response_url": m.response_photo.file_path if m.response_photo else None,
            "response_at": _iso(m.response_at),
        }

    pending = q.filter(SellerMessage.response_photo_id == None).order_by(SellerMessage.evidence_at).all()
    done = q.filter(SellerMessage.response_photo_id != None).order_by(SellerMessage.response_at.desc()).limit(10).all()
    return {"pending": [out(m, v) for m, v in pending], "done": [out(m, v) for m, v in done]}
