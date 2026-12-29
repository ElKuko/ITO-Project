"""Report endpoints for admin users.

These endpoints provide aggregated data for business intelligence,
crowdsourced from merchandiser activities.
"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, joinedload
from sqlalchemy import func

from ..database import get_db
from ..models import StoreSKUApproval, Store, SKU, User
from ..auth import get_current_user

router = APIRouter(prefix="/api/reports", tags=["reports"])


@router.get("/approved-skus")
def get_approved_skus_report(
    quarter: str = None,
    chain: str = None,
    region: str = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Get a report of all stores with their approved SKUs.

    This data is valuable because supermarkets don't share it publicly -
    it's crowdsourced via merchandisers during their store visits.

    Returns list of stores with their approved SKU details.
    """
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")

    # Build query for approvals with related data
    q = db.query(StoreSKUApproval).options(
        joinedload(StoreSKUApproval.store),
        joinedload(StoreSKUApproval.sku),
    )

    if quarter:
        q = q.filter(StoreSKUApproval.quarter == quarter)

    # Apply store filters via subquery
    if chain or region:
        store_q = db.query(Store.id)
        if chain:
            store_q = store_q.filter(Store.chain == chain)
        if region:
            store_q = store_q.filter(Store.region == region)
        store_ids = [s[0] for s in store_q.all()]
        q = q.filter(StoreSKUApproval.store_id.in_(store_ids))

    approvals = q.all()

    # Group by store for the report
    stores_data = {}
    for approval in approvals:
        store = approval.store
        sku = approval.sku

        if store.id not in stores_data:
            stores_data[store.id] = {
                "store_id": store.id,
                "store_name": store.name,
                "chain": store.chain or "",
                "pueblo": store.pueblo or "",
                "region": store.region,
                "skus": []
            }

        stores_data[store.id]["skus"].append({
            "sku_id": sku.id,
            "sku_name": sku.name,
            "brand": sku.brand,
            "category": sku.category or "",
            "section": sku.section or "",
            "quarter": approval.quarter,
            "approved_at": approval.approved_at.isoformat() if approval.approved_at else None,
        })

    return {
        "report_name": "SKUs Aprobados en Tiendas",
        "filters": {
            "quarter": quarter,
            "chain": chain,
            "region": region,
        },
        "total_stores": len(stores_data),
        "total_approvals": len(approvals),
        "stores": list(stores_data.values()),
    }


@router.get("/approved-skus/flat")
def get_approved_skus_flat(
    quarter: str = None,
    chain: str = None,
    region: str = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Get approved SKUs in a flat format suitable for Excel export.
    Each row represents one store-SKU approval.
    """
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")

    q = db.query(StoreSKUApproval).options(
        joinedload(StoreSKUApproval.store),
        joinedload(StoreSKUApproval.sku),
    )

    if quarter:
        q = q.filter(StoreSKUApproval.quarter == quarter)

    if chain or region:
        store_q = db.query(Store.id)
        if chain:
            store_q = store_q.filter(Store.chain == chain)
        if region:
            store_q = store_q.filter(Store.region == region)
        store_ids = [s[0] for s in store_q.all()]
        q = q.filter(StoreSKUApproval.store_id.in_(store_ids))

    approvals = q.order_by(StoreSKUApproval.store_id, StoreSKUApproval.sku_id).all()

    rows = []
    for a in approvals:
        rows.append({
            "tienda": a.store.name,
            "cadena": a.store.chain or "",
            "pueblo": a.store.pueblo or "",
            "region": a.store.region,
            "sku": a.sku.name,
            "marca": a.sku.brand,
            "categoria": a.sku.category or "",
            "seccion": a.sku.section or "",
            "trimestre": a.quarter,
            "fecha_aprobacion": a.approved_at.strftime("%Y-%m-%d") if a.approved_at else "",
        })

    return {
        "columns": [
            {"key": "tienda", "label": "Tienda"},
            {"key": "cadena", "label": "Cadena"},
            {"key": "pueblo", "label": "Pueblo"},
            {"key": "region", "label": "Región"},
            {"key": "sku", "label": "SKU"},
            {"key": "marca", "label": "Marca"},
            {"key": "categoria", "label": "Categoría"},
            {"key": "seccion", "label": "Sección"},
            {"key": "trimestre", "label": "Trimestre"},
            {"key": "fecha_aprobacion", "label": "Fecha Aprobación"},
        ],
        "rows": rows,
    }


@router.get("/filter-options")
def get_report_filter_options(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get available filter options for reports (quarters, chains, regions)."""
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")

    quarters = db.query(StoreSKUApproval.quarter).distinct().order_by(
        StoreSKUApproval.quarter.desc()
    ).all()

    chains = db.query(Store.chain).filter(Store.chain.isnot(None)).distinct().order_by(
        Store.chain
    ).all()

    regions = db.query(Store.region).distinct().order_by(Store.region).all()

    return {
        "quarters": [q[0] for q in quarters],
        "chains": [c[0] for c in chains if c[0]],
        "regions": [r[0] for r in regions],
    }


# ── Box-count (cajas) analytics ──────────────────────────────────────────
#
# Built on one record per SKU per submitted visit (VisitSKUAction with a segment).
# Placement Opportunity = puestas + faltaron. Rates are null when it is zero.

CAJAS_GROUPS = ("store", "sku", "section", "merchandiser", "date", "visit")


def _cajas_query(db, store_id, sku_id, section, merchandiser_id, date_from, date_to, region=None,
                 include_not_bought=False):
    from datetime import timedelta
    from ..models import StoreVisit, VisitSKUAction

    q = db.query(VisitSKUAction, StoreVisit).join(StoreVisit, VisitSKUAction.visit_id == StoreVisit.id).filter(
        VisitSKUAction.segment != None,
        VisitSKUAction.work_item_id == None,
        StoreVisit.status.in_(("submitted", "reviewed")),
    )
    counted = (VisitSKUAction.cajas_puestas != None) & (VisitSKUAction.cajas_faltaron != None)
    # "No se compra" SKUs have no counts: only the granular records list them
    q = q.filter(counted | (VisitSKUAction.no_se_compra == True) if include_not_bought else counted)
    if store_id:
        q = q.filter(StoreVisit.store_id == store_id)
    if region:
        q = q.filter(StoreVisit.store.has(Store.region == region))
    if sku_id:
        q = q.filter(VisitSKUAction.sku_id == sku_id)
    if section:
        q = q.filter(VisitSKUAction.segment == section)
    if merchandiser_id:
        q = q.filter(StoreVisit.user_id == merchandiser_id)
    from ..timeutil import pr_midnight_utc
    try:
        if date_from:
            q = q.filter(StoreVisit.start_time >= pr_midnight_utc(date_from))
        if date_to:
            q = q.filter(StoreVisit.start_time < pr_midnight_utc(date_to) + timedelta(days=1))
    except ValueError:
        raise HTTPException(status_code=400, detail="Fechas deben ser YYYY-MM-DD")
    return q


def _communication_by_visit(db, visit_ids) -> dict:
    """{visit_id: {total, pending_send, pending_reply}} counting distributor messages
    (SKUs without a distributor need no message and aren't counted)."""
    from ..models import SellerMessage
    out = {}
    if not visit_ids:
        return out
    for m in db.query(SellerMessage).filter(SellerMessage.visit_id.in_(visit_ids), SellerMessage.seller_id != None):
        c = out.setdefault(m.visit_id, {"total": 0, "pending_send": 0, "pending_reply": 0})
        c["total"] += 1
        if m.evidence_photo_id is None:
            c["pending_send"] += 1
        if m.response_photo_id is None:  # no reply screenshot yet (sent or not)
            c["pending_reply"] += 1
    return out


def _encargado_cols(cache: dict, db, visit_id: int, segment: str) -> dict:
    from .visits import _encargado
    if (visit_id, segment) not in cache:
        cache[(visit_id, segment)] = _encargado(db, visit_id, segment)
    e = cache[(visit_id, segment)]
    return {"encargado_area": e["full"] or None, "encargado_nombre": e["nombre"] or None,
            "encargado_apellido": e["apellido"] or None}


def _rates(puestas: int, faltaron: int) -> dict:
    total = puestas + faltaron
    return {
        "cajas_puestas": puestas,
        "cajas_faltaron": faltaron,
        "placement_opportunity": total,
        "placement_completion_rate": round(puestas / total, 4) if total else None,
        "unfulfilled_placement_rate": round(faltaron / total, 4) if total else None,
    }


def _require_reports_access(user: User):
    if user.role not in ("admin", "supervisor"):
        raise HTTPException(status_code=403, detail="Admin access required")


@router.get("/cajas")
def get_cajas_report(
    group_by: str = "store",
    store_id: int = None,
    sku_id: int = None,
    section: str = None,
    merchandiser_id: int = None,
    date_from: str = None,
    date_to: str = None,
    region: str = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Totals and placement rates of submitted visits, grouped by store, SKU,
    section, merchandiser, date (Puerto Rico) or visit. Dates are YYYY-MM-DD, inclusive."""
    from ..timeutil import pr_date

    _require_reports_access(current_user)
    if group_by not in CAJAS_GROUPS:
        raise HTTPException(status_code=400, detail=f"group_by must be one of {CAJAS_GROUPS}")
    # "No se compra" records come along (no counts) so stores whose SKUs aren't bought still show
    rows = _cajas_query(db, store_id, sku_id, section, merchandiser_id, date_from, date_to, region,
                        include_not_bought=True).all()

    groups = {}
    for a, v in rows:
        key, label = {
            "store": (v.store_id, v.store.name if v.store else None),
            "sku": (a.sku_id, a.sku_name or (a.sku.name if a.sku else None)),
            "section": (a.segment, a.segment),
            "merchandiser": (v.user_id, v.user.full_name if v.user else None),
            "date": (pr_date(v.start_time), pr_date(v.start_time)),
            "visit": (v.id, f"{v.store.name if v.store else v.store_id} · {pr_date(v.start_time)}"),
        }[group_by]
        g = groups.setdefault(key, {"key": key, "label": label, "p": 0, "f": 0, "skus": 0, "visits": set(),
                                    "last": None, "region": v.store.region if v.store else None,
                                    "nsc": set(), "nsc_records": 0, "agotado": set(), "agotado_records": 0,
                                    "inv": None, "inv_at": None})
        if a.inventario is not None and (g["inv_at"] is None or v.start_time > g["inv_at"]):
            g["inv"], g["inv_at"] = a.inventario, v.start_time  # the latest visit's inventory count
        g["last"] = max(g["last"], v.start_time) if g["last"] else v.start_time
        g["visits"].add(v.id)
        if a.cajas_puestas is None or a.cajas_faltaron is None:  # marked "No se compra"
            g["nsc"].add((v.store_id, a.sku_id))
            g["nsc_records"] += 1
            continue
        if a.agotado:  # out of stock: counted (0 puestas, the boxes to order) and tracked
            g["agotado"].add((v.store_id, a.sku_id))
            g["agotado_records"] += 1
        g["p"] += a.cajas_puestas
        g["f"] += a.cajas_faltaron
        g["skus"] += 1

    comm = _communication_by_visit(db, {v.id for _, v in rows})

    def comm_counts(visit_ids):
        stats = [comm[v] for v in visit_ids if v in comm]
        return {
            # visits whose distributor messages still lack the "sent" screenshot
            "visits_pending_send": sum(1 for c in stats if c["pending_send"]),
            # visits with a message still waiting for the distributor's reply screenshot
            "visits_pending_reply": sum(1 for c in stats if c["pending_reply"]),
            "messages_pending_send": sum(c["pending_send"] for c in stats),
            "messages_pending_reply": sum(c["pending_reply"] for c in stats),
            "messages_total": sum(c["total"] for c in stats),
        }

    result = [
        {"key": g["key"], "label": g["label"], "visits": len(g["visits"]), "sku_records": g["skus"],
         "last_visit_at": g["last"].isoformat() + "Z" if g["last"] else None,
         **({"region": g["region"]} if group_by == "store" else {}),
         **comm_counts(g["visits"]),
         # distinct store–SKU pairs marked "No se compra" (for a SKU row: stores not buying it);
         # no_se_compra_records: how many times it was marked (one per visit)
         "no_se_compra": len(g["nsc"]), "no_se_compra_records": g["nsc_records"],
         # same for SKUs marked "Agotado" (carried but out of stock)
         "agotado": len(g["agotado"]), "agotado_records": g["agotado_records"],
         # inventory boxes counted at the latest visit that counted them (most useful per store + SKU)
         "inventario_ultimo": g["inv"],
         "inventario_ultimo_at": g["inv_at"].isoformat() + "Z" if g["inv_at"] else None,
         **_rates(g["p"], g["f"])}
        for g in groups.values()
    ]
    result.sort(key=lambda r: (str(r["key"]) if group_by == "date" else -r["placement_opportunity"]))
    total_p = sum(r["cajas_puestas"] for r in result)
    total_f = sum(r["cajas_faltaron"] for r in result)
    return {
        "group_by": group_by,
        "totals": {"visits": len({v.id for _, v in rows}),
                   "sku_records": sum(1 for a, _ in rows if a.cajas_puestas is not None and a.cajas_faltaron is not None),
                   "no_se_compra": len({(v.store_id, a.sku_id) for a, v in rows
                                        if a.cajas_puestas is None or a.cajas_faltaron is None}),
                   "agotado": len({(v.store_id, a.sku_id) for a, v in rows
                                   if a.agotado and a.cajas_puestas is not None}),
                   **comm_counts({v.id for _, v in rows}), **_rates(total_p, total_f)},
        "rows": result,
    }


@router.get("/cajas/records")
def get_cajas_records(
    format: str = "json",
    store_id: int = None,
    sku_id: int = None,
    section: str = None,
    merchandiser_id: int = None,
    date_from: str = None,
    date_to: str = None,
    region: str = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The most granular dataset: one row per SKU per submitted visit, newest visit first.

    Includes store and merchandiser details, the visit's arrival photo and submission
    times (minutes_in_store = arrival photo → submission), each count's last-entry
    time, the SKU's góndola (before/after photo pair) with its quality flags, and
    whether an admin corrected the SKU after submission. Times are UTC (ISO, "Z").
    format=csv downloads it as a spreadsheet-friendly file."""
    import csv
    import io
    from fastapi.responses import StreamingResponse
    from ..models import StoreVisit, VisitSKUAction, VisitPhoto, VisitSKUCountEvent
    from .visits import _segment_pairs, _pair_flags

    _require_reports_access(current_user)
    rows = _cajas_query(db, store_id, sku_id, section, merchandiser_id, date_from, date_to, region,
                        include_not_bought=True).order_by(
        StoreVisit.start_time.desc(), StoreVisit.id, VisitSKUAction.segment, VisitSKUAction.sku_name
    ).all()
    visit_ids = {v.id for _, v in rows}

    arrivals = {}
    corrected = set()
    if visit_ids:
        for p in db.query(VisitPhoto).filter(VisitPhoto.visit_id.in_(visit_ids), VisitPhoto.photo_type == "arrival_proof"):
            if p.visit_id not in arrivals or p.captured_at < arrivals[p.visit_id]:
                arrivals[p.visit_id] = p.captured_at
        corrected = {
            (e.visit_id, e.sku_id) for e in db.query(VisitSKUCountEvent).filter(
                VisitSKUCountEvent.visit_id.in_(visit_ids), VisitSKUCountEvent.after_submission == True)
        }

    from ..models import SellerMessage
    reply_by_sku = {}  # (visit_id, sku_id) -> (sent_at, response_at)
    if visit_ids:
        for m in db.query(SellerMessage).filter(SellerMessage.visit_id.in_(visit_ids), SellerMessage.seller_id != None):
            for item in __import__("json").loads(m.items):
                reply_by_sku[(m.visit_id, item["sku_id"])] = (m.seller_name, m.evidence_at, m.response_at)

    from .visits import _encargado
    encargados = {}

    pair_cache = {}

    def pair_of(visit_id, segment, sku_id):
        if (visit_id, segment) not in pair_cache:
            pair_cache[(visit_id, segment)] = _segment_pairs(db, visit_id, segment)
        return next((p for p in pair_cache[(visit_id, segment)] if sku_id in p["sku_ids"]), None)

    def iso(dt):
        return dt.isoformat() + "Z" if dt else None

    records = []
    for a, v in rows:
        arrival = arrivals.get(v.id)
        minutes = round((v.end_time - arrival).total_seconds() / 60, 1) if arrival and v.end_time else None
        pair = pair_of(v.id, a.segment, a.sku_id)
        records.append({
            "visit_sku_id": a.id,
            "visit_id": v.id,
            "store_id": v.store_id,
            "store_name": v.store.name if v.store else None,
            "chain": v.store.chain if v.store else None,
            "pueblo": v.store.pueblo if v.store else None,
            "region": v.store.region if v.store else None,
            "merchandiser_id": v.user_id,
            "merchandiser_name": v.user.full_name if v.user else None,
            "section_id": a.segment,
            **_encargado_cols(encargados, db, v.id, a.segment),
            "sku_id": a.sku_id,
            "sku_code": a.sku_code,
            "sku_name": a.sku_name or (a.sku.name if a.sku else None),
            "no_se_compra": bool(a.no_se_compra),
            "agotado": bool(a.agotado),
            "cajas_puestas": a.cajas_puestas,
            "cajas_faltaron": a.cajas_faltaron,
            "cajas_puestas_at": iso(a.cajas_puestas_at),
            "cajas_faltaron_at": iso(a.cajas_faltaron_at),
            "inventario": a.inventario,
            "inventario_at": iso(a.inventario_at),
            "updated_at": iso(a.updated_at),
            "gondola_number": pair["number"] if pair else None,
            "foto_antes_at": iso(pair["antes"].captured_at) if pair else None,
            "foto_despues_at": iso(pair["despues"].captured_at) if pair and pair["despues"] else None,
            "alerts": ",".join(_pair_flags(pair)) if pair else "",
            "corrected_by_admin": (v.id, a.sku_id) in corrected,
            "visit_started_at": iso(v.start_time),
            "arrival_photo_at": iso(arrival),
            "visit_submitted_at": iso(v.end_time),
            "minutes_in_store": minutes,
            "communication_status": v.communication_status,
            "distributor": reply_by_sku.get((v.id, a.sku_id), (None,))[0],
            "message_sent_at": iso(reply_by_sku.get((v.id, a.sku_id), (None, None))[1]),
            "distributor_response_at": iso(reply_by_sku.get((v.id, a.sku_id), (None, None, None))[2]),
            "visit_notes": v.notes,
        })
    if format != "csv":
        return records

    buf = io.StringIO()
    fields = list(records[0].keys()) if records else ["visit_sku_id"]
    writer = csv.DictWriter(buf, fieldnames=fields)
    writer.writeheader()
    writer.writerows(records)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=cajas_records.csv"},
    )
