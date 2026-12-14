"""End-to-end API test of the cajas (box count) visit workflow.

Run from the project root:  python -m pytest tests/
Uses its own throwaway SQLite database.
"""

import os
import tempfile

_tmp = tempfile.mkdtemp()
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp}/test.db"
os.environ["UPLOAD_DIR"] = f"{_tmp}/uploads"

from fastapi.testclient import TestClient  # noqa: E402

from backend.database import SessionLocal  # noqa: E402
from backend.main import app  # noqa: E402
from backend.models import SKU, Store, StoreSKUApproval  # noqa: E402
from backend.routers.visits import _current_quarter  # noqa: E402

client = TestClient(app)


def login(username, password):
    r = client.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": "Bearer " + r.json()["access_token"]}


PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de"
    "0000000c4944415408d763f8ffff3f0005fe02fea7d6a4b30000000049454e44ae426082"
)


def foto_antes(visit, headers, segment, sku_ids, expect=200, **extra):
    r = client.post(
        f"/api/visits/{visit}/photo-pairs", headers=headers, files={"file": ("p.png", PNG, "image/png")},
        data={"segment": segment, "sku_ids": ",".join(map(str, sku_ids)), **extra},
    )
    assert r.status_code == expect, r.text
    return r.json()


def foto_despues(visit, headers, group_id, kind="despues", expect=200, **extra):
    r = client.post(f"/api/visits/{visit}/photo-pairs/{group_id}/{kind}", headers=headers,
                    files={"file": ("p.png", PNG, "image/png")}, data=extra)
    assert r.status_code == expect, r.text
    return r.json()


def approve_skus(store_id):
    """Approve 2 Produce and 2 Provisiones SKUs; Congelados gets none."""
    db = SessionLocal()
    db.query(StoreSKUApproval).filter_by(store_id=store_id).delete()
    by_section = {}
    for section in ("produce", "provisiones"):
        for sku in db.query(SKU).filter_by(section=section, is_active=True).limit(2):
            db.add(StoreSKUApproval(store_id=store_id, sku_id=sku.id, quarter=_current_quarter()))
            by_section.setdefault(section, []).append(sku.id)
    db.commit()
    db.close()
    return by_section


def test_cajas_workflow():
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    store_id = db.query(Store).first().id
    db.close()
    skus = approve_skus(store_id)
    p1, p2 = skus["produce"]

    visit = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch).json()["visit_id"]

    def status():
        r = client.get(f"/api/visits/{visit}/sku-report/summary", headers=merch).json()
        return {s["segment"]: s["status"] for s in r}

    def save(segment, items, headers=merch):
        return client.put(f"/api/visits/{visit}/sku-report", json={"segment": segment, "items": items}, headers=headers)

    # Sections start pending; a section with no approved SKUs doesn't apply
    assert status() == {"produce": "pendiente", "provisiones": "pendiente", "congelados": "no_aplica"}
    report = client.get(f"/api/visits/{visit}/sku-report?segment=produce", headers=merch).json()
    assert [s["cajas_puestas"] for s in report["skus"]] == [None, None]  # blank, not 0

    # Photo gate: no counting until every SKU has a foto antes (or is marked "no se compra")
    r = save("produce", [{"sku_id": p1, "cajas_puestas": 4, "cajas_faltaron": 3}])
    assert r.status_code == 400 and "foto antes" in r.json()["detail"]
    pair1 = foto_antes(visit, merch, "produce", [p1])
    assert pair1["number"] == 1 and pair1["despues"] is None
    assert save("produce", [{"sku_id": p1, "cajas_puestas": 4, "cajas_faltaron": 3}]).status_code == 400  # p2 pending

    def no_se_compra(sku_id, value, segment="produce", expect=200):
        r = client.put(f"/api/visits/{visit}/sku-report/no-se-compra", headers=merch,
                       json={"segment": segment, "sku_id": sku_id, "no_se_compra": value})
        assert r.status_code == expect, r.text
        return r.json()

    summary = no_se_compra(p2, True)
    assert summary["skus_pending_photo"] == 0 and summary["skus_no_se_compra"] == 1
    foto_antes(visit, merch, "produce", [p2], expect=400)  # a "no se compra" SKU can't go in a góndola
    no_se_compra(p1, True, expect=400)  # p1 is in Góndola 1

    # Gate open: validation of counts (non-negative, both together, only the section's SKUs)
    assert save("produce", [{"sku_id": p1, "cajas_puestas": -1, "cajas_faltaron": 0}]).status_code == 422
    assert save("produce", [{"sku_id": p1, "cajas_puestas": 1}]).status_code == 400
    assert save("produce", [{"sku_id": skus["provisiones"][0], "cajas_puestas": 1, "cajas_faltaron": 0}]).status_code == 400
    assert save("produce", [{"sku_id": p2, "cajas_puestas": 1, "cajas_faltaron": 0}]).status_code == 400  # no se compra
    assert save("produce", [{"sku_id": p1, "cajas_puestas": 4, "cajas_faltaron": 3}]).json()["status"] == "en_progreso"
    r = client.put(f"/api/visits/{visit}/complete", json={}, headers=merch)
    assert r.status_code == 400  # sections incomplete

    # Undo "no se compra": p2 needs a góndola again before it can be counted
    assert no_se_compra(p2, False)["skus_pending_photo"] == 1
    assert save("produce", [{"sku_id": p1, "cajas_puestas": 4, "cajas_faltaron": 3},
                            {"sku_id": p2, "cajas_puestas": 0, "cajas_faltaron": 0}]).status_code == 400
    pair1 = client.put(f"/api/visits/{visit}/photo-pairs/{pair1['group_id']}", json={"sku_ids": [p1, p2]}, headers=merch).json()
    assert pair1["sku_ids"] == sorted([p1, p2])

    # 0/0 is a valid, explicit entry
    save("produce", [{"sku_id": p1, "cajas_puestas": 4, "cajas_faltaron": 2},
                     {"sku_id": p2, "cajas_puestas": 0, "cajas_faltaron": 0}])
    # A photo from the library (file much older than the upload) is flagged
    old_ms = str(int((__import__("time").time() - 3600) * 1000))
    pair2 = foto_antes(visit, merch, "provisiones", skus["provisiones"], file_modified_at=old_ms)
    save("provisiones", [{"sku_id": i, "cajas_puestas": 1, "cajas_faltaron": 1} for i in skus["provisiones"]])

    # Counts alone don't complete a section: every góndola needs its foto después
    assert status() == {"produce": "en_progreso", "provisiones": "en_progreso", "congelados": "no_aplica"}
    r = client.put(f"/api/visits/{visit}/complete", json={}, headers=merch)
    assert r.status_code == 400 and "sin completar" in r.json()["detail"]

    pair1 = foto_despues(visit, merch, pair1["group_id"])
    assert pair1["despues"] and pair1["sku_ids"] == sorted([p1, p2])  # después inherits antes' SKUs
    assert "despues_rapida" in pair1["flags"]  # taken seconds apart
    # Once después exists the SKUs are locked and antes can't be retaken
    assert client.put(f"/api/visits/{visit}/photo-pairs/{pair1['group_id']}", json={"sku_ids": [p1]}, headers=merch).status_code == 400
    foto_despues(visit, merch, pair1["group_id"], kind="antes", expect=400)
    retaken = foto_despues(visit, merch, pair1["group_id"])  # retaking después replaces it
    assert retaken["despues"]["id"] != pair1["despues"]["id"]

    pair2 = foto_despues(visit, merch, pair2["group_id"])
    assert "foto_no_reciente" in pair2["flags"]
    assert status() == {"produce": "completado", "provisiones": "completado", "congelados": "no_aplica"}
    pairs = client.get(f"/api/visits/{visit}/sku-report?segment=produce", headers=merch).json()["pairs"]
    assert len(pairs) == 1 and pairs[0]["antes"] and pairs[0]["despues"]
    # SKU photos can't bypass the pair rules through the generic upload
    r = client.post(f"/api/visits/{visit}/photos", headers=merch, files={"file": ("p.png", PNG, "image/png")},
                    data={"photo_type": "sku_photo_after", "segment": "produce", "sku_ids": str(p1)})
    assert r.status_code == 400

    # Arrival photo starts the time-in-store clock (server time, whatever the phone sends)
    r = client.post(f"/api/visits/{visit}/photos", headers=merch, files={"file": ("p.png", PNG, "image/png")},
                    data={"photo_type": "arrival_proof", "captured_at": "2001-01-01T00:00:00Z"})
    assert r.status_code == 200 and r.json()["captured_at"].startswith(str(__import__("datetime").date.today().year))

    # Submission is idempotent
    first = client.put(f"/api/visits/{visit}/complete", json={"notes": "ok"}, headers=merch)
    again = client.put(f"/api/visits/{visit}/complete", json={"notes": "dup"}, headers=merch)
    assert first.status_code == again.status_code == 200
    assert again.json()["notes"] == "ok" and again.json()["end_time"] == first.json()["end_time"]

    # Only admins edit after submission; a partial save doesn't drop other SKUs
    assert save("produce", [{"sku_id": p1, "cajas_puestas": 9, "cajas_faltaron": 2}]).status_code == 400
    assert save("produce", [{"sku_id": p1, "cajas_puestas": 5, "cajas_faltaron": 2}], admin).status_code == 200
    # Photos are locked after submission
    assert client.delete(f"/api/visits/{visit}/photo-pairs/{pair1['group_id']}", headers=merch).status_code == 400
    assert status()["produce"] == "completado"

    # Catalog changes don't alter submitted history
    db = SessionLocal()
    original = db.query(SKU).get(p1).name
    db.query(SKU).filter_by(id=p1).update({"name": "RENAMED"})
    db.commit()
    db.close()
    names = [s["name"] for s in client.get(f"/api/visits/{visit}/sku-report?segment=produce", headers=admin).json()["skus"]]
    assert original in names and "RENAMED" not in names

    # Every change is in the history, including the admin correction
    history = client.get(f"/api/visits/{visit}/sku-report/history", headers=admin).json()
    p1_puestas = [(e["old_value"], e["new_value"], e["after_submission"])
                  for e in history if e["sku_id"] == p1 and e["field"] == "cajas_puestas"]
    assert p1_puestas == [(None, 4, False), (4, 5, True)]

    # Reporting
    rep = client.get("/api/reports/cajas?group_by=section", headers=admin).json()
    assert rep["totals"]["cajas_puestas"] == 7 and rep["totals"]["cajas_faltaron"] == 4
    assert rep["totals"]["placement_completion_rate"] == round(7 / 11, 4)
    by_store = client.get("/api/reports/cajas?group_by=store", headers=admin).json()["rows"]
    assert by_store[0]["cajas_puestas"] == 7 and by_store[0]["region"] and by_store[0]["last_visit_at"]
    assert client.get("/api/reports/cajas?group_by=store&region=NoExiste", headers=admin).json()["rows"] == []
    records = client.get("/api/reports/cajas/records", headers=admin).json()
    assert len(records) == 4 and all(r["gondola_number"] == 1 and r["foto_despues_at"] for r in records)
    p1_row = next(r for r in records if r["sku_id"] == p1)
    assert p1_row["corrected_by_admin"] is True and "despues_rapida" in p1_row["alerts"]
    assert all(r["minutes_in_store"] is not None and 0 <= r["minutes_in_store"] < 5 for r in records)
    assert all(r["arrival_photo_at"] and r["visit_submitted_at"] for r in records)
    csv = client.get("/api/reports/cajas/records?format=csv", headers=admin).text
    assert csv.startswith("visit_sku_id,visit_id,store_id") and len(csv.strip().splitlines()) == 5
    assert client.get("/api/reports/cajas", headers=merch).status_code == 403


def test_approvals_carry_forward_from_earlier_quarter():
    """Approvals saved in a past quarter still apply until a newer list is saved."""
    from backend.quarters import current_quarter

    merch = login("merch1", "merch123")
    db = SessionLocal()
    store_id = db.query(Store).order_by(Store.id.desc()).first().id
    db.query(StoreSKUApproval).filter_by(store_id=store_id).delete()
    produce = [s.id for s in db.query(SKU).filter_by(section="produce", is_active=True).limit(3)]
    for sku_id in produce:
        db.add(StoreSKUApproval(store_id=store_id, sku_id=sku_id, quarter="2020-Q1"))
    db.add(StoreSKUApproval(store_id=store_id, sku_id=produce[0], quarter="2099-Q1"))  # future: ignored
    db.commit()
    db.close()

    tab = client.get(f"/api/approvals/?store_id={store_id}&effective=true", headers=merch).json()
    assert sorted(a["sku_id"] for a in tab) == sorted(produce)

    visit = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch).json()["visit_id"]
    report = client.get(f"/api/visits/{visit}/sku-report?segment=produce", headers=merch).json()
    assert sorted(s["id"] for s in report["skus"]) == sorted(produce)

    # Saving a new list for the current quarter replaces the carried-forward one
    r = client.put("/api/approvals/bulk", headers=merch,
                   json={"store_id": store_id, "quarter": current_quarter(), "sku_ids": produce[:1]})
    assert r.status_code == 200
    report = client.get(f"/api/visits/{visit}/sku-report?segment=produce", headers=merch).json()
    assert [s["id"] for s in report["skus"]] == produce[:1]


def test_no_se_compra_completes_without_photos_or_counts():
    """SKUs the store isn't buying need no photos or counts, and stay out of the cajas totals."""
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    store_id = db.query(Store).order_by(Store.id.desc()).offset(1).first().id
    db.query(StoreSKUApproval).filter_by(store_id=store_id).delete()
    produce = [s.id for s in db.query(SKU).filter_by(section="produce", is_active=True).limit(2)]
    for sku_id in produce:
        db.add(StoreSKUApproval(store_id=store_id, sku_id=sku_id, quarter=_current_quarter()))
    db.commit()
    db.close()
    visit = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch).json()["visit_id"]
    for sku_id in produce:
        r = client.put(f"/api/visits/{visit}/sku-report/no-se-compra", headers=merch,
                       json={"segment": "produce", "sku_id": sku_id, "no_se_compra": True})
        assert r.status_code == 200
    assert r.json()["status"] == "completado"
    assert client.put(f"/api/visits/{visit}/complete", json={}, headers=merch).status_code == 200

    rows = [r for r in client.get(f"/api/reports/cajas/records?store_id={store_id}", headers=admin).json()]
    assert len(rows) == 2 and all(r["no_se_compra"] and r["cajas_puestas"] is None for r in rows)
    assert client.get(f"/api/reports/cajas?group_by=store&store_id={store_id}", headers=admin).json()["rows"] == []
    # Locked after submission
    r = client.put(f"/api/visits/{visit}/sku-report/no-se-compra", headers=merch,
                   json={"segment": "produce", "sku_id": produce[0], "no_se_compra": False})
    assert r.status_code == 400


def _complete_produce_visit(merch, store_id, counts):
    """Start a visit at a store whose only section is produce and submit it with the given
    {sku_id: (puestas, para_ordenar)} counts. Returns (visit id, complete response)."""
    db = SessionLocal()
    db.query(StoreSKUApproval).filter_by(store_id=store_id).delete()
    for sku_id in counts:
        db.add(StoreSKUApproval(store_id=store_id, sku_id=sku_id, quarter=_current_quarter()))
    db.commit()
    db.close()
    visit = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch).json()["visit_id"]
    pair = foto_antes(visit, merch, "produce", list(counts))
    r = client.put(f"/api/visits/{visit}/sku-report", headers=merch, json={"segment": "produce", "items": [
        {"sku_id": k, "cajas_puestas": p, "cajas_faltaron": f} for k, (p, f) in counts.items()]})
    assert r.status_code == 200, r.text
    foto_despues(visit, merch, pair["group_id"])
    r = client.put(f"/api/visits/{visit}/complete", json={}, headers=merch)
    assert r.status_code == 200, r.text
    return visit, r.json()


def test_seller_communication():
    from backend.models import Seller, SellerAssignment
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    stores = db.query(Store).order_by(Store.id.desc()).offset(2).limit(3).all()
    produce = [s.id for s in db.query(SKU).filter_by(section="produce", is_active=True).limit(4)]
    db.close()

    # Admin: sellers. Only one "applies to all" default at a time; merchandisers can't manage sellers.
    assert client.post("/api/sellers/", json={"name": "X", "phone": "1", "applies_to_all": True}, headers=merch).status_code == 403
    a = client.post("/api/sellers/", headers=admin,
                    json={"name": "Vendedor A", "phone": "(787) 555-0101", "distributor": "Dist 1", "applies_to_all": True}).json()
    b = client.post("/api/sellers/", headers=admin, json={"name": "Vendedor B", "phone": "787-555-0202"}).json()
    assert a["applies_to_all"] and not b["applies_to_all"]
    # B handles one SKU at one store (more specific than A's default)
    db = SessionLocal()
    db.add(SellerAssignment(seller_id=b["id"], store_id=stores[0].id, sku_id=produce[1]))
    # BHI IDs come from scripts/data/bhi_items.csv on startup, matched by UPC
    recaito = db.query(SKU).filter_by(barcode="850049005012").first()
    assert (recaito.bhi_vendor_id, recaito.bhi_item_id) == ("213358D", "358010")
    p0_sku = db.query(SKU).get(produce[0])
    p0_sku.barcode, p0_sku.bhi_vendor_id, p0_sku.bhi_item_id = "850049999999", "213358D", "999001"
    db.commit()
    db.close()

    # Visit with replenishment needs split across two sellers
    p0, p1, p2, p3 = produce
    visit, done = _complete_produce_visit(merch, stores[0].id, {p0: (4, 5), p1: (2, 7), p2: (6, 0), p3: (1, 3)})
    assert done["status"] == "submitted" and done["communication_status"] == "pending" and done["finalized_at"] is None
    comm = client.get(f"/api/visits/{visit}/communication", headers=merch).json()
    assert comm["required"] == 2 and comm["with_evidence"] == 0
    by_seller = {m["seller_name"]: m for m in comm["messages"]}
    assert [i["sku_id"] for i in by_seller["Vendedor A"]["items"]] == sorted([p0, p3], key=lambda i: next(
        x["sku_name"] for x in by_seller["Vendedor A"]["items"] if x["sku_id"] == i))
    assert by_seller["Vendedor A"]["total_cajas"] == 8 and by_seller["Vendedor B"]["total_cajas"] == 7
    text = by_seller["Vendedor A"]["message_text"]
    assert "Total: 8 cajas para ordenar" in text and stores[0].name in text and "no es una orden de compra" in text
    assert ": 4 cajas" not in text  # cajas puestas never appear; p2 (0 para ordenar) is left out
    assert "UPC 850049999999 · BHI Item 999001 · Vendor 213358D" in text
    assert by_seller["Vendedor A"]["phone_digits"] == "7875550101"

    # Opening isn't evidence; each seller needs their own evidence before the visit is finalized
    mid_a, mid_b = by_seller["Vendedor A"]["id"], by_seller["Vendedor B"]["id"]
    assert client.post(f"/api/visits/{visit}/communication/{mid_a}/opened", json={"channel": "whatsapp"}, headers=merch).status_code == 200
    up = lambda mid: client.post(f"/api/visits/{visit}/communication/{mid}/evidence", headers=merch,
                                 files={"file": ("captura.png", PNG, "image/png")})
    after_a = up(mid_a).json()
    assert after_a["status"] == "pending" and after_a["with_evidence"] == 1
    after_b = up(mid_b).json()
    assert after_b["status"] == "done" and after_b["finalized_at"]
    pending = client.get("/api/visits/?communication=pending", headers=merch).json()
    assert visit not in [v["id"] for v in pending]

    # Nothing to order: no messages, finalized right away
    visit2, done2 = _complete_produce_visit(merch, stores[1].id, {p0: (3, 0), p1: (0, 0)})
    assert done2["communication_status"] == "none" and done2["finalized_at"]
    assert client.get(f"/api/visits/{visit2}/communication", headers=merch).json()["messages"] == []

    # No seller assigned: SKUs are listed for admins, no evidence needed, visit finalizes
    client.delete(f"/api/sellers/{a['id']}", headers=admin)
    visit3, done3 = _complete_produce_visit(merch, stores[2].id, {p0: (1, 2)})
    assert done3["communication_status"] == "none"
    msgs = client.get(f"/api/visits/{visit3}/communication", headers=admin).json()["messages"]
    assert len(msgs) == 1 and msgs[0]["seller_id"] is None and msgs[0]["total_cajas"] == 2
    assert [s["name"] for s in client.get("/api/sellers/", headers=admin).json()] == ["Vendedor B"]
    # The phone is optional: messages open WhatsApp/SMS without a recipient
    c = client.post("/api/sellers/", headers=admin, json={"name": "Vendedor C", "applies_to_all": True})
    assert c.status_code == 200 and c.json()["phone"] is None and c.json()["applies_to_all"]
    assert client.post("/api/sellers/", headers=admin, json={"name": " "}).status_code == 400
