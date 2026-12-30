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


def send_all_messages(visit, headers):
    """Upload the "sent" evidence for every distributor message of a submitted visit."""
    comm = client.get(f"/api/visits/{visit}/communication", headers=headers).json()
    for m in comm["messages"]:
        if m["seller_id"] is not None and not m["evidence_url"]:
            r = client.post(f"/api/visits/{visit}/communication/{m['id']}/evidence", headers=headers,
                            files={"file": ("captura.png", PNG, "image/png")})
            assert r.status_code == 200, r.text
    return client.get(f"/api/visits/{visit}/communication", headers=headers).json()


def set_encargado(visit, headers, segment, nombre="Pedro", apellido="Martínez"):
    r = client.put(f"/api/visits/{visit}/sku-report/encargado", headers=headers,
                   json={"segment": segment, "nombre": nombre, "apellido": apellido})
    assert r.status_code == 200, r.text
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

    # The after photo needs every SKU of the góndola counted first (p2 has no counts yet)
    r = client.post(f"/api/visits/{visit}/photo-pairs/{pair1['group_id']}/despues", headers=merch,
                    files={"file": ("p.png", PNG, "image/png")})
    assert r.status_code == 400 and "antes de tomar la foto después" in r.json()["detail"]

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
    # Every SKU done, but "¿Quién es el encargado del área?" is still unanswered
    assert status() == {"produce": "en_progreso", "provisiones": "en_progreso", "congelados": "no_aplica"}
    r = client.put(f"/api/visits/{visit}/complete", json={}, headers=merch)
    assert r.status_code == 400 and "encargado" in r.json()["detail"]
    # First AND last name are required, each at least 2 letters, no digits
    for nombre, apellido in (("  ", "  "), ("Pedro", ""), ("", "Martínez"), ("P", "M"), ("Pedro2", "Martínez")):
        assert set_encargado(visit, merch, "produce", nombre, apellido)["status"] == "en_progreso", (nombre, apellido)
    done = set_encargado(visit, merch, "produce", " José-Luis ", "O'Neill Peña")
    assert done["status"] == "completado" and done["encargado"] == "José-Luis O'Neill Peña"
    set_encargado(visit, merch, "provisiones", "Ana", "Rivera")
    assert status() == {"produce": "completado", "provisiones": "completado", "congelados": "no_aplica"}
    rep_ = client.get(f"/api/visits/{visit}/sku-report?segment=provisiones", headers=merch).json()
    assert (rep_["encargado_nombre"], rep_["encargado_apellido"]) == ("Ana", "Rivera")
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
    # This visit has cajas para ordenar: sending the distributor messages is required before another visit
    assert first.json()["communication_status"] == "pending"
    # While no message has been sent the merchandiser can reopen it to make corrections
    assert client.post(f"/api/visits/{visit}/reopen", headers=admin).status_code == 403
    r = client.post(f"/api/visits/{visit}/reopen", headers=merch)
    assert r.status_code == 200 and r.json()["status"] == "in_progress" and r.json()["communication_status"] is None
    assert client.get(f"/api/visits/{visit}/communication", headers=merch).json()["messages"] == []
    assert save("produce", [{"sku_id": p1, "cajas_puestas": 4, "cajas_faltaron": 2},
                            {"sku_id": p2, "cajas_puestas": 0, "cajas_faltaron": 0}]).status_code == 200
    first = client.put(f"/api/visits/{visit}/complete", json={"notes": "ok"}, headers=merch)
    assert first.json()["status"] == "submitted" and first.json()["communication_status"] == "pending"
    assert len(client.get(f"/api/visits/{visit}/communication", headers=merch).json()["messages"]) >= 1
    r = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch)
    assert r.status_code == 400 and "Primero envíe los mensajes" in r.json()["detail"]
    send_all_messages(visit, merch)
    r = client.post(f"/api/visits/{visit}/reopen", headers=merch)  # messages sent / finalized: locked
    assert r.status_code == 400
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
    # (only the office edits approvals)
    r = client.put("/api/approvals/bulk", headers=merch,
                   json={"store_id": store_id, "quarter": current_quarter(), "sku_ids": produce[:1]})
    assert r.status_code == 403
    r = client.put("/api/approvals/bulk", headers=login("admin", "admin123"),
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
    assert r.json()["status"] == "en_progreso"  # needs the encargado del área
    assert set_encargado(visit, merch, "produce")["status"] == "completado"
    assert client.put(f"/api/visits/{visit}/complete", json={}, headers=merch).status_code == 200

    rows = [r for r in client.get(f"/api/reports/cajas/records?store_id={store_id}", headers=admin).json()]
    assert len(rows) == 2 and all(r["no_se_compra"] and r["cajas_puestas"] is None for r in rows)
    # The store shows on the dashboard with its "No se compra" SKUs and no boxes
    rep = client.get(f"/api/reports/cajas?group_by=store&store_id={store_id}", headers=admin).json()
    (row,) = rep["rows"]
    assert (row["no_se_compra"], row["cajas_puestas"], row["cajas_faltaron"], row["sku_records"]) == (2, 0, 0, 0)
    assert (rep["totals"]["no_se_compra"], rep["totals"]["sku_records"]) == (2, 0)
    by_sku = client.get(f"/api/reports/cajas?group_by=sku&store_id={store_id}", headers=admin).json()["rows"]
    assert sorted(r["key"] for r in by_sku if r["no_se_compra"]) == sorted(produce)
    # A date range without that visit: nothing
    assert client.get(f"/api/reports/cajas?group_by=store&store_id={store_id}&date_from=2000-01-01&date_to=2000-01-02",
                      headers=admin).json()["totals"]["no_se_compra"] == 0
    # Locked after submission
    r = client.put(f"/api/visits/{visit}/sku-report/no-se-compra", headers=merch,
                   json={"segment": "produce", "sku_id": produce[0], "no_se_compra": False})
    assert r.status_code == 400


def _complete_visit(merch, store_id, counts_by_segment):
    """Start a visit at a store approved for exactly the given SKUs and submit it with
    {segment: {sku_id: (puestas, para_ordenar)}}. Returns (visit id, complete response)."""
    db = SessionLocal()
    db.query(StoreSKUApproval).filter_by(store_id=store_id).delete()
    for counts in counts_by_segment.values():
        for sku_id in counts:
            db.add(StoreSKUApproval(store_id=store_id, sku_id=sku_id, quarter=_current_quarter()))
    db.commit()
    db.close()
    visit = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch).json()["visit_id"]
    for segment, counts in counts_by_segment.items():
        pair = foto_antes(visit, merch, segment, list(counts))
        r = client.put(f"/api/visits/{visit}/sku-report", headers=merch, json={"segment": segment, "items": [
            {"sku_id": k, "cajas_puestas": p, "cajas_faltaron": f} for k, (p, f) in counts.items()]})
        assert r.status_code == 200, r.text
        foto_despues(visit, merch, pair["group_id"])
        set_encargado(visit, merch, segment)
    r = client.put(f"/api/visits/{visit}/complete", json={}, headers=merch)
    assert r.status_code == 200, r.text
    return visit, r.json()


def test_seller_communication():
    """Congelados and refrigerados go to Ballester Hermanos, Inc, secos to Mendez & Co:
    one message per distributor, only cajas para ordenar, evidence per distributor."""
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    stores = [(st.id, st.name) for st in db.query(Store).order_by(Store.id.desc()).offset(2).limit(2)]
    refrig = [s.id for s in db.query(SKU).filter_by(category="Productos Refrigerados", is_active=True).limit(2)]
    secos = [s.id for s in db.query(SKU).filter_by(category="Productos Secos", is_active=True).limit(2)]
    congel = db.query(SKU).filter_by(category="Productos Congelados", is_active=True).first().id
    # BHI IDs come from scripts/data/bhi_items.csv on startup, matched by UPC
    recaito = db.query(SKU).filter_by(barcode="850049005012").first()
    assert (recaito.bhi_vendor_id, recaito.bhi_item_id) == ("213358D", "358010")
    r0 = db.query(SKU).get(refrig[0])
    r0.barcode, r0.bhi_vendor_id, r0.bhi_item_id = "850049999999", "213358D", "999001"
    db.commit()
    db.close()

    visit, done = _complete_visit(merch, stores[0][0], {
        "produce": {refrig[0]: (4, 5), refrig[1]: (6, 0)},
        "congelados": {congel: (1, 3)},
        "provisiones": {secos[0]: (2, 7), secos[1]: (0, 0)},
    })
    assert done["status"] == "submitted" and done["communication_status"] == "pending" and done["finalized_at"] is None
    comm = client.get(f"/api/visits/{visit}/communication", headers=merch).json()
    assert comm["required"] == 2 and comm["with_evidence"] == 0
    by_name = {m["seller_name"]: m for m in comm["messages"]}
    assert set(by_name) == {"Ballester Hermanos, Inc", "Mendez & Co"}
    ballester, mendez = by_name["Ballester Hermanos, Inc"], by_name["Mendez & Co"]
    assert sorted(i["sku_id"] for i in ballester["items"]) == sorted([refrig[0], congel])  # refrigerados + congelados
    assert [i["sku_id"] for i in mendez["items"]] == [secos[0]]
    assert ballester["total_cajas"] == 8 and mendez["total_cajas"] == 7
    text = ballester["message_text"]
    assert "Total: 8 cajas para ordenar" in text and stores[0][1] in text and "no es una orden de compra" in text
    assert ": 4 cajas" not in text  # cajas puestas never appear; SKUs with 0 para ordenar are left out
    assert "UPC 850049999999 · BHI Item 999001 · Vendor 213358D" in text

    # Opening isn't evidence; each distributor needs its own evidence before the visit is finalized
    assert client.post(f"/api/visits/{visit}/communication/{ballester['id']}/opened", headers=merch,
                       json={"channel": "whatsapp"}).status_code == 200
    up = lambda mid: client.post(f"/api/visits/{visit}/communication/{mid}/evidence", headers=merch,
                                 files={"file": ("captura.png", PNG, "image/png")})
    store_row = lambda: next(r for r in client.get("/api/reports/cajas?group_by=store", headers=admin).json()["rows"]
                             if r["key"] == stores[0][0])
    assert (store_row()["visits_pending_send"], store_row()["messages_pending_send"]) == (1, 2)
    after = up(ballester["id"]).json()
    assert after["status"] == "pending" and after["with_evidence"] == 1
    assert (store_row()["visits_pending_send"], store_row()["visits_pending_reply"]) == (1, 1)
    after = up(mendez["id"]).json()
    assert after["status"] == "done" and after["finalized_at"]
    assert visit not in [v["id"] for v in client.get("/api/visits/?communication=pending", headers=merch).json()]

    # Follow-up ("Pendiente"): each sent message waits for evidence of the distributor's reply
    fu = client.get("/api/follow-ups/", headers=merch).json()
    mine = [f for f in fu["pending"] if f["visit_id"] == visit]
    assert sorted(f["distributor"] for f in mine) == ["Ballester Hermanos, Inc", "Mendez & Co"]
    assert all(f["sent_at"] and f["evidence_url"] for f in mine)
    r = client.post(f"/api/visits/{visit}/communication/{ballester['id']}/response", headers=merch,
                    files={"file": ("respuesta.png", PNG, "image/png")})
    assert r.status_code == 200
    fu = client.get("/api/follow-ups/", headers=merch).json()
    assert [f["distributor"] for f in fu["pending"] if f["visit_id"] == visit] == ["Mendez & Co"]
    assert any(f["message_id"] == ballester["id"] and f["response_url"] for f in fu["done"])
    rows = client.get(f"/api/reports/cajas/records?store_id={stores[0][0]}", headers=admin).json()
    by_sku = {r["sku_id"]: r for r in rows}
    assert by_sku[refrig[0]]["distributor"] == "Ballester Hermanos, Inc" and by_sku[refrig[0]]["distributor_response_at"]
    assert by_sku[secos[0]]["message_sent_at"] and by_sku[secos[0]]["distributor_response_at"] is None
    # Dashboard: per store, visits with messages still to send / still waiting for a reply
    row = next(r for r in client.get("/api/reports/cajas?group_by=store", headers=admin).json()["rows"] if r["key"] == stores[0][0])
    assert (row["visits_pending_send"], row["visits_pending_reply"]) == (0, 1)
    assert (row["messages_total"], row["messages_pending_reply"]) == (2, 1)
    # Another merchandiser doesn't see these follow-ups
    other = login("merch2", "merch123")
    assert all(f["visit_id"] != visit for f in client.get("/api/follow-ups/", headers=other).json()["pending"])

    # Nothing to order: no messages, finalized right away
    visit2, done2 = _complete_visit(merch, stores[1][0], {"produce": {refrig[0]: (3, 0), refrig[1]: (0, 0)}})
    assert done2["communication_status"] == "none" and done2["finalized_at"]
    assert client.get(f"/api/visits/{visit2}/communication", headers=merch).json()["messages"] == []

    # The seller admin endpoints are gone
    assert client.get("/api/sellers/", headers=admin).status_code in (404, 405)


def test_distributor_rule_falls_back_to_section():
    from backend.routers.sellers import distributor_for

    class Sku:
        def __init__(self, category, section):
            self.category, self.section = category, section

    assert distributor_for(Sku("Productos Congelados", "congelados")) == "Ballester Hermanos, Inc"
    assert distributor_for(Sku("productos refrigerados ", "produce")) == "Ballester Hermanos, Inc"
    assert distributor_for(Sku("Productos Secos", "provisiones")) == "Mendez & Co"
    assert distributor_for(Sku(None, "provisiones")) == "Mendez & Co"
    assert distributor_for(Sku("Otra", "congelados")) == "Ballester Hermanos, Inc"
    assert distributor_for(Sku("Beverages", None)) is None


def test_route_chat_members_and_visit_route():
    from backend.models import Route, RouteStop
    merch1, merch2, admin = login("merch1", "merch123"), login("merch2", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    route = db.query(Route).filter_by(name="Centro/Norte").first()
    route_id = route.id
    m1 = db.query(__import__("backend.models", fromlist=["User"]).User).filter_by(username="merch1").first().id
    m2 = db.query(__import__("backend.models", fromlist=["User"]).User).filter_by(username="merch2").first().id
    route.merchandiser_id = m1
    visited = {v.store_id for v in db.query(__import__("backend.models", fromlist=["StoreVisit"]).StoreVisit)}
    stop_store = next(st.store_id for st in db.query(RouteStop).filter_by(route_id=route_id) if st.store_id not in visited)
    db.commit()
    db.close()

    # merch2 isn't in the route: no access until added as a member
    assert route_id not in [r["id"] for r in client.get("/api/chat/routes", headers=merch2).json()]
    assert client.get(f"/api/chat/routes/{route_id}/messages", headers=merch2).status_code == 403
    assert client.put(f"/api/routes/{route_id}/members", json={"user_ids": [m2]}, headers=merch1).status_code == 403
    assert client.put(f"/api/routes/{route_id}/members", json={"user_ids": [m2]}, headers=admin).status_code == 200
    chats = {r["id"]: r for r in client.get("/api/chat/routes", headers=merch2).json()}
    assert route_id in chats and {m["id"] for m in chats[route_id]["members"]} == {m1, m2}

    # Messages: the admin asks about a visit; members see it with unread counts
    r = client.post("/api/visits/start", json={"store_id": stop_store}, headers=merch1)
    assert r.status_code == 200, r.text
    visit = r.json()["visit_id"]
    assert client.get(f"/api/chat/visit-route/{visit}", headers=admin).json()["route_id"] == route_id
    r = client.post(f"/api/chat/routes/{route_id}/messages", headers=admin, json={
        "route_id": route_id, "text": "¿Por qué quedaron 5 cajas para ordenar?", "message_type": "TAGGED_REFERENCE",
        "reference": {"visit_id": visit, "store_id": stop_store, "store_name": "Tienda"}})
    assert r.status_code == 200, r.text
    msg_id = r.json()["id"]
    assert r.json()["ref_visit_merchandiser"] and r.json()["ref_visit_started_at"]
    # A route member can open the visit being talked about (read-only), even if it isn't theirs
    assert client.get(f"/api/visits/{visit}", headers=merch2).status_code == 200
    assert client.get(f"/api/visits/{visit}/sku-report/summary", headers=merch2).status_code == 200
    assert client.get(f"/api/visits/{visit}/communication", headers=merch2).status_code == 200
    assert client.put(f"/api/visits/{visit}/notes", json={"notes": "x"}, headers=merch2).status_code == 403
    # Someone outside the route can't
    client.put(f"/api/routes/{route_id}/members", json={"user_ids": []}, headers=admin)
    assert client.get(f"/api/visits/{visit}", headers=merch2).status_code == 403
    client.put(f"/api/routes/{route_id}/members", json={"user_ids": [m2]}, headers=admin)
    assert chats[route_id]["unread"] + 1 == next(x for x in client.get("/api/chat/routes", headers=merch2).json() if x["id"] == route_id)["unread"]
    client.post(f"/api/chat/routes/{route_id}/read?last_message_id={msg_id}", headers=merch2)
    assert next(x for x in client.get("/api/chat/routes", headers=merch2).json() if x["id"] == route_id)["unread"] == 0
    # merch1's unread is separate
    assert next(x for x in client.get("/api/chat/routes", headers=merch1).json() if x["id"] == route_id)["unread"] >= 1
    assert client.post(f"/api/chat/routes/{route_id}/messages", headers=merch2,
                       json={"route_id": route_id, "text": "Faltó inventario", "message_type": "TEXT"}).status_code == 200


def test_route_map_and_editing():
    from backend.models import Route
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    assert client.get("/api/route-map/", headers=merch).status_code == 403
    data = client.get("/api/route-map/", headers=admin).json()
    norte = next(r for r in data["routes"] if r["name"] == "Centro/Norte")
    stops = [s for s in data["stops"] if s["route_id"] == norte["id"]]
    assert len(stops) > 10
    stores = {s["id"]: s for s in data["stores"]}
    # Every routed store gets a location: exact, visit GPS or town center
    assert all(stores[s["store_id"]]["lat"] for s in stops)
    assert {stores[s["store_id"]]["location_source"] for s in stops} <= {"exacta", "gps", "pueblo"}

    # Exact location from the map (must be in Puerto Rico)
    sid = stops[0]["store_id"]
    assert client.put(f"/api/route-map/stores/{sid}/location", headers=admin, json={"latitude": 40.7, "longitude": -74.0}).status_code == 400
    assert client.put(f"/api/route-map/stores/{sid}/location", headers=admin, json={"latitude": 18.45, "longitude": -66.39}).status_code == 200
    s = next(x for x in client.get("/api/route-map/", headers=admin).json()["stores"] if x["id"] == sid)
    assert (s["lat"], s["location_source"]) == (18.45, "exacta")

    # Move the first Lunes stop to Viernes (orders renumbered)
    moved = [dict(x) for x in stops]
    lunes = sorted([x for x in moved if x["day"] == "Lunes"], key=lambda x: x["visit_order"])
    lunes[0]["day"], lunes[0]["visit_order"] = "Viernes", 999
    r = client.put(f"/api/route-map/routes/{norte['id']}/stops", headers=admin,
                   json={"stops": [{"store_id": x["store_id"], "day": x["day"], "visit_order": x["visit_order"]} for x in moved]})
    assert r.status_code == 200, r.text
    after = [x for x in client.get("/api/route-map/", headers=admin).json()["stops"] if x["route_id"] == norte["id"]]
    assert sorted(x["visit_order"] for x in after if x["day"] == "Lunes") == list(range(1, len(lunes)))
    v = sorted([x for x in after if x["day"] == "Viernes"], key=lambda x: x["visit_order"])
    assert v[-1]["store_id"] == lunes[0]["store_id"] and v[-1]["visit_order"] == len(v)
    # Bad input is rejected
    bad = client.put(f"/api/route-map/routes/{norte['id']}/stops", headers=admin,
                     json={"stops": [{"store_id": sid, "day": "Domingo", "visit_order": 1}]})
    assert bad.status_code == 400
    dup = client.put(f"/api/route-map/routes/{norte['id']}/stops", headers=admin,
                     json={"stops": [{"store_id": sid, "day": "Lunes", "visit_order": 1}, {"store_id": sid, "day": "Martes", "visit_order": 1}]})
    assert dup.status_code == 400


def test_import_approvals_add_only():
    import io
    import openpyxl
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    stores = db.query(Store).filter(Store.is_active == True, Store.name.like("% - %")).order_by(Store.id).all()
    s1, s2, s3 = stores[10], stores[11], stores[12]
    skus = db.query(SKU).filter(SKU.is_active == True, SKU.barcode.isnot(None)).order_by(SKU.id).all()
    k1, k2, k3 = skus[0], skus[1], skus[2]
    # s1 already has k1, approved in an earlier quarter (carried forward)
    db.query(StoreSKUApproval).filter(StoreSKUApproval.store_id.in_([s1.id, s2.id, s3.id])).delete(synchronize_session=False)
    db.add(StoreSKUApproval(store_id=s1.id, sku_id=k1.id, quarter="2020-Q1"))
    db.commit()

    def xlsx(rows):
        wb = openpyxl.Workbook()
        for r in rows:
            wb.active.append(r)
        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue()

    base1 = s1.name.split(" - ")[0]
    # List layout: Tienda + Pueblo separate, products by UPC (with dashes), name, and one unknown
    content = xlsx([
        ["Tienda", "Pueblo", "UPC", "Producto"],
        [base1, s1.pueblo, k2.barcode, ""],
        [s1.name, "", "", k1.name],
        [s2.name.upper(), "", k3.barcode.replace("-", ""), ""],
        ["Tienda Que No Existe", "Ponce", k1.barcode, ""],
        [s2.name, "", "", "Producto Inventado XYZ"],
    ])
    up = lambda c, apply, h=admin, name="a.xlsx": client.post(f"/api/approvals/import?apply={'true' if apply else 'false'}",
                                                            headers=h, files={"file": (name, c)})
    assert up(content, False, merch).status_code == 403
    prev = up(content, False).json()
    assert prev["new_approvals"] == 2 and prev["already_approved"] == 1 and prev["stores_matched"] == 2
    assert [x["label"] for x in prev["unmatched_stores"]] == ["Tienda Que No Existe · Ponce"]
    assert [x["label"] for x in prev["unmatched_skus"]] == ["Producto Inventado XYZ"]
    assert db.query(StoreSKUApproval).filter(StoreSKUApproval.store_id == s2.id).count() == 0  # preview saves nothing
    done = up(content, True).json()
    assert done["applied"] and done["new_approvals"] == 2
    eff = lambda sid: {a["sku_id"] for a in client.get(f"/api/approvals/?store_id={sid}&effective=true", headers=admin).json()}
    assert eff(s1.id) == {k1.id, k2.id}  # k1 carried forward, not lost
    assert eff(s2.id) == {k3.id}
    assert up(content, False).json()["new_approvals"] == 0  # importing again adds nothing

    # Grid layout (stores down, products across by UPC), as CSV; blanks never remove
    csv_text = f"Tienda,{k1.barcode},{k2.barcode}\n{s2.name},X,\n{s3.name},,sí\n{s1.name},,\n"
    done = up(csv_text.encode(), True, name="g.csv").json()
    assert done["new_approvals"] == 2
    assert eff(s1.id) == {k1.id, k2.id} and eff(s2.id) == {k1.id, k3.id} and eff(s3.id) == {k2.id}

    # Grid layout transposed (products down, stores across)
    content = xlsx([["UPC", "Producto", s3.name], [k3.barcode, k3.name, 1], [k1.barcode, k1.name, None]])
    assert up(content, True).json()["new_approvals"] == 1
    assert eff(s3.id) == {k2.id, k3.id}

    assert up(b"hola", False, name="x.pdf").status_code == 400
    db.close()


def test_store_notes():
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    sid = db.query(Store).filter(Store.is_active == True).order_by(Store.id).first().id
    other = db.query(Store).filter(Store.is_active == True).order_by(Store.id.desc()).first().id
    db.close()
    lst = lambda h, s=sid: client.get(f"/api/store-notes/?store_id={s}", headers=h).json()

    # Only admins create, edit, publish, delete
    assert client.post("/api/store-notes/", headers=merch, json={"store_id": sid, "text": "x", "publish": True}).status_code == 403
    assert client.post("/api/store-notes/", headers=admin, json={"store_id": sid, "text": "   ", "publish": True}).status_code == 400
    a = client.post("/api/store-notes/", headers=admin, json={"store_id": sid, "text": "Verificar espacio para congelados", "publish": True}).json()
    b = client.post("/api/store-notes/", headers=admin, json={"store_id": sid, "text": "Borrador interno", "publish": False}).json()
    c = client.post("/api/store-notes/", headers=admin, json={"store_id": sid, "text": "Seguimiento Produce", "publish": True}).json()
    assert a["status"] == "publicada" and a["author"] == "Carlos Rivera (President)" and a["published_at"].endswith("Z")
    assert b["status"] == "borrador" and b["published_at"] is None

    # Merchandiser: published only (several coexist), newest first, read-only; other stores unaffected
    assert [n["id"] for n in lst(merch)] == [c["id"], a["id"]]
    assert [n["id"] for n in lst(admin)] == [b["id"], c["id"], a["id"]]  # drafts first for admins
    assert lst(merch, other) == []
    assert client.put(f"/api/store-notes/{a['id']}", headers=merch, json={"text": "hack"}).status_code == 403
    assert client.delete(f"/api/store-notes/{a['id']}", headers=merch).status_code == 403

    # Edit keeps it published and records the edit; publishing a draft makes it visible
    e = client.put(f"/api/store-notes/{a['id']}", headers=admin, json={"text": "Verificar espacio adicional para congelados"}).json()
    assert e["status"] == "publicada" and e["updated_at"] and e["published_at"] == a["published_at"]
    assert client.post(f"/api/store-notes/{b['id']}/publish", headers=admin).json()["status"] == "publicada"
    assert len(lst(merch)) == 3
    assert client.get("/api/store-notes/summary", headers=admin).json()[str(sid)] == {"publicadas": 3, "borradores": 0}

    # Delete: gone for everyone, can't be edited
    assert client.delete(f"/api/store-notes/{c['id']}", headers=admin).status_code == 200
    assert c["id"] not in [n["id"] for n in lst(merch)] + [n["id"] for n in lst(admin)]
    assert client.put(f"/api/store-notes/{c['id']}", headers=admin, json={"text": "x"}).status_code == 404


def test_ruta_centro_norte_and_alternating_tuesdays(monkeypatch):
    from collections import Counter
    from datetime import date
    import backend.route_days as rd
    from backend.models import Route, RouteStop, User

    db = SessionLocal()
    route = db.query(Route).filter_by(name="Centro/Norte").one()
    mrivera = db.query(User).filter_by(username="mrivera").one()
    assert mrivera.full_name == "Michael Rivera Román"
    previous_owner = route.merchandiser_id  # other tests reassign the route
    route.merchandiser_id = mrivera.id
    db.commit()
    days = Counter(s.day for s in db.query(RouteStop).filter_by(route_id=route.id))
    # (the route map test moves one Lunes stop to Viernes)
    assert sum(days.values()) == 99 and (days["Martes A"], days["Martes B"], days["Miércoles"]) == (16, 17, 18)
    names = {s.store.name for s in db.query(RouteStop).filter_by(route_id=route.id)}
    assert {"Costco - Hato Tejas", "Unión Vega Baja Cash & Carry - Vega Baja", "Hatillo Kash & Karry - Camuy"} <= names
    merch = login("mrivera", "temp123")
    # Michael's account starts with a temporary password: he must choose his own first
    assert client.get("/api/routes/my-route/today", headers=merch).json()["detail"] == "password_change_required"
    r = client.post("/api/auth/change-password", headers=merch,
                    json={"current_password": "temp123", "new_password": "ruta-centro-2027"})
    assert r.status_code == 200, r.text
    admin = login("admin", "admin123")

    def today_route(day):
        monkeypatch.setattr(rd, "pr_today", lambda: day)
        return client.get("/api/routes/my-route/today", headers=merch).json()

    b = today_route(date(2026, 12, 22))   # 22 Dec 2026 is Martes B (confirmed by the business)
    a = today_route(date(2026, 12, 29))   # next Tuesday: A
    a2 = today_route(date(2027, 1, 12))   # alternates: 5 Jan B, 12 Jan A
    assert (a["day"], a["total_count"], a["stores"][0]["name"]) == ("Martes A", 16, "Selectos - Moca")
    assert (b["day"], b["total_count"], b["stores"][0]["name"]) == ("Martes B", 17, "Famcoop - Ciales")
    assert a2["day"] == "Martes A"
    assert today_route(date(2026, 12, 23))["total_count"] == 18  # Miércoles every week

    # Admin says the current week is B → it flips
    monkeypatch.setattr(rd, "pr_today", lambda: date(2026, 12, 22))
    import backend.routers.route_map as rm
    monkeypatch.setattr(rm, "pr_today", lambda: date(2026, 12, 22))
    rid = next(r["id"] for r in client.get("/api/route-map/", headers=admin).json()["routes"] if r["name"] == "Centro/Norte")
    assert client.put(f"/api/route-map/routes/{rid}/alt-week", headers=admin, json={"this_week": "A"}).json()["this_week"] == "A"
    assert today_route(date(2026, 12, 22))["day"] == "Martes A"
    client.put(f"/api/route-map/routes/{rid}/alt-week", headers=admin, json={"this_week": "B"})

    # The map accepts the alternating days
    stops = [s for s in client.get("/api/route-map/", headers=admin).json()["stops"] if s["route_id"] == rid]
    assert client.put(f"/api/route-map/routes/{rid}/stops", headers=admin,
                      json={"stops": [{k: s[k] for k in ("store_id", "day", "visit_order")} for s in stops]}).status_code == 200
    route = db.query(Route).filter_by(name="Centro/Norte").one()
    route.merchandiser_id = previous_owner
    db.commit()
    db.close()


def test_agotado_skips_photos_and_needs_boxes_to_order():
    """"No está en la foto" → Agotado: no photo needed, 0 puestas, at least 1 caja para ordenar."""
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    from backend.models import StoreVisit
    visited = {v.store_id for v in db.query(StoreVisit.store_id)}
    store_id = next(st.id for st in db.query(Store).order_by(Store.id) if st.id not in visited)
    db.query(StoreSKUApproval).filter_by(store_id=store_id).delete()
    shown, agotado, nsc = [s.id for s in db.query(SKU).filter_by(section="produce", is_active=True).limit(3)]
    for sku_id in (shown, agotado, nsc):
        db.add(StoreSKUApproval(store_id=store_id, sku_id=sku_id, quarter=_current_quarter()))
    db.commit()
    db.close()
    r = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch)
    assert r.status_code == 200, r.text
    visit = r.json()["visit_id"]
    base = f"/api/visits/{visit}/sku-report"

    def sin_foto(sku_id, motivo, expect=200):
        r = client.put(f"{base}/sin-foto", headers=merch, json={"segment": "produce", "sku_id": sku_id, "motivo": motivo})
        assert r.status_code == expect, r.text
        return r.json()

    def save(items, expect=200):
        r = client.put(base, headers=merch, json={"segment": "produce", "items": [
            {"sku_id": k, "cajas_puestas": p, "cajas_faltaron": f} for k, (p, f) in items.items()]})
        assert r.status_code == expect, r.text
        return r.json()

    pair = foto_antes(visit, merch, "produce", [shown])
    # The leftover SKUs are tagged without another photo; that opens the photo gate
    assert sin_foto(agotado, "agotado")["skus_pending_photo"] == 1
    sin_foto(nsc, "no_se_compra")
    s = sin_foto(nsc, "agotado")  # change of mind…
    assert (s["skus_agotado"], s["skus_no_se_compra"]) == (2, 0)
    s = sin_foto(nsc, "no_se_compra")
    assert (s["skus_pending_photo"], s["skus_agotado"], s["skus_no_se_compra"]) == (0, 1, 1)
    # A SKU in a góndola can't be marked, and an agotado SKU can't go in a góndola
    sin_foto(shown, "agotado", expect=400)
    foto_antes(visit, merch, "produce", [agotado], expect=400)

    rows = {s["id"]: s for s in client.get(f"{base}?segment=produce", headers=merch).json()["skus"]}
    assert rows[agotado]["agotado"] and not rows[agotado]["no_se_compra"]
    # Agotado: puestas must be 0; 0 para ordenar saves but the section isn't complete
    save({shown: (2, 0), agotado: (1, 3)}, expect=400)
    s = save({shown: (2, 0), agotado: (0, 0)})
    foto_despues(visit, merch, pair["group_id"])
    set_encargado(visit, merch, "produce")
    s = client.get(f"{base}/summary", headers=merch).json()
    produce = next(x for x in s if x["segment"] == "produce")
    assert (produce["status"], produce["skus_agotado_sin_cajas"]) == ("en_progreso", 1)
    assert client.put(f"/api/visits/{visit}/complete", json={}, headers=merch).status_code == 400
    s = save({shown: (2, 0), agotado: (0, 4)})
    assert (s["status"], s["skus_complete"], s["cajas_faltaron"]) == ("completado", 3, 4)
    # Clearing the counts keeps the mark
    save({shown: (2, 0), agotado: (None, None)})
    rows = {s["id"]: s for s in client.get(f"{base}?segment=produce", headers=merch).json()["skus"]}
    assert rows[agotado]["agotado"] and rows[agotado]["cajas_faltaron"] is None
    save({shown: (2, 0), agotado: (0, 4)})
    assert client.put(f"/api/visits/{visit}/complete", json={}, headers=merch).status_code == 200

    # Agotado boxes go to the seller and into the para ordenar totals
    comm = client.get(f"/api/visits/{visit}/communication", headers=merch).json()
    items = [i for m in comm["messages"] for i in m["items"]]
    assert [i["cajas"] for i in items if i["sku_id"] == agotado] == [4]
    assert next(i for i in items if i["sku_id"] == agotado)["agotado"]
    texts = [m["message_text"] for m in comm["messages"] if any(i["sku_id"] == agotado for i in m["items"])]
    assert all(t is None or "(agotado en tienda)" in t for t in texts)
    rep = client.get(f"/api/reports/cajas?group_by=store&store_id={store_id}", headers=admin).json()
    (row,) = rep["rows"]
    assert (row["agotado"], row["no_se_compra"], row["cajas_puestas"], row["cajas_faltaron"]) == (1, 1, 2, 4)
    assert rep["totals"]["agotado"] == 1
    records = client.get(f"/api/reports/cajas/records?store_id={store_id}", headers=admin).json()
    assert [r["sku_id"] for r in records if r["agotado"]] == [agotado]
    # Locked after submission
    sin_foto(agotado, None, expect=400)
    send_all_messages(visit, merch)  # so merch1 can start the next visit


def test_inventario_is_optional():
    """Inventory is an optional box count per SKU: it never blocks completion and shows in the reports."""
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    from backend.models import StoreVisit
    visited = {v.store_id for v in db.query(StoreVisit.store_id)}
    store_id = next(st.id for st in db.query(Store).order_by(Store.id) if st.id not in visited)
    db.query(StoreSKUApproval).filter_by(store_id=store_id).delete()
    a, b = [s.id for s in db.query(SKU).filter_by(section="produce", is_active=True).limit(2)]
    for sku_id in (a, b):
        db.add(StoreSKUApproval(store_id=store_id, sku_id=sku_id, quarter=_current_quarter()))
    db.commit()
    db.close()
    r = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch)
    assert r.status_code == 200, r.text
    visit = r.json()["visit_id"]
    base = f"/api/visits/{visit}/sku-report"

    def save(items):
        r = client.put(base, headers=merch, json={"segment": "produce", "items": [
            {"sku_id": k, "cajas_puestas": p, "cajas_faltaron": f, "inventario": i} for k, (p, f, i) in items.items()]})
        assert r.status_code == 200, r.text
        return r.json()

    def skus():
        return {s["id"]: s for s in client.get(f"{base}?segment=produce", headers=merch).json()["skus"]}

    pair = foto_antes(visit, merch, "produce", [a, b])
    # Inventory before the counts doesn't register the SKU
    s = save({a: (None, None, 7), b: (None, None, None)})
    assert s["skus_reported"] == 0 and skus()[a]["inventario"] == 7 and skus()[a]["cajas_puestas"] is None
    s = save({a: (2, 1, 5), b: (0, 0, None)})  # b: no inventory counted
    assert s["skus_reported"] == 2
    assert (skus()[a]["inventario"], skus()[b]["inventario"]) == (5, None)
    foto_despues(visit, merch, pair["group_id"])
    set_encargado(visit, merch, "produce")
    assert client.put(f"/api/visits/{visit}/complete", json={}, headers=merch).status_code == 200

    records = {r["sku_id"]: r for r in client.get(f"/api/reports/cajas/records?store_id={store_id}", headers=admin).json()}
    assert (records[a]["inventario"], records[b]["inventario"]) == (5, None)
    by_sku = {r["key"]: r for r in client.get(f"/api/reports/cajas?group_by=sku&store_id={store_id}", headers=admin).json()["rows"]}
    assert (by_sku[a]["inventario_ultimo"], by_sku[b]["inventario_ultimo"]) == (5, None)
    history = client.get(f"{base}/history", headers=admin).json()
    assert [e["new_value"] for e in history if e["field"] == "inventario" and e["sku_id"] == a] == [7, 5]
    send_all_messages(visit, merch)  # so merch1 can start the next visit


def test_catalogo_from_productos_por_tienda():
    """The sheet is the source of truth: 60 active products with codes, approvals = Trabajan + Orden solicitada."""
    from scripts.sync_catalogo import sync_catalogo
    db = SessionLocal()
    report = sync_catalogo(db, verbose=False)
    assert report["approvals"] == 1200 and report["stores_unmatched"] == []
    active = db.query(SKU).filter(SKU.is_active == True).all()
    assert len(active) == 60 and all(s.code for s in active)
    assert {s.code for s in active} == {f"P{i:02d}" for i in range(1, 63)} - {"P31", "P32"}  # P31/P32 inactive
    p01 = db.query(SKU).filter_by(code="P01").one()
    assert (p01.name, p01.section, p01.barcode) == ("Peppers & Onions Fajita Mix 32 oz", "congelados", "850049006989")
    assert db.query(SKU).filter_by(code="P51").one().section == "provisiones"
    store = db.query(Store).filter_by(code="barceloneta-econo").one()
    codes = {a.sku.code for a in db.query(StoreSKUApproval).filter_by(store_id=store.id)}
    assert {"P01", "P02", "P04"} <= codes and "P03" not in codes  # P03 is "No trabajan" there
    carmelita = db.query(Store).filter_by(code="vega-alta-famcoop-carmelita").first() or \
        db.query(Store).filter(Store.name.like("%Carmelita%")).one()
    assert carmelita.code and not db.query(StoreSKUApproval).filter_by(store_id=carmelita.id).count()
    # Running it again changes nothing
    again = sync_catalogo(db, verbose=False)
    assert (again["approvals"], again["skus_created"]) == (1200, 0)
    db.close()


def test_import_understands_productos_por_tienda_sheet():
    """Store ID + P-code columns; "No trabajan" is not an approval; metadata columns are ignored."""
    import csv as _csv
    import io as _io
    admin = login("admin", "admin123")
    db = SessionLocal()
    store = db.query(Store).filter_by(code="barceloneta-econo").one()
    p03 = db.query(SKU).filter_by(code="P03").one()
    db.query(StoreSKUApproval).filter_by(store_id=store.id, sku_id=p03.id).delete()
    db.commit()
    db.close()
    buf = _io.StringIO()
    w = _csv.writer(buf)
    w.writerow(["Store ID", "Merchandiser", "Día", "Pueblo", "Tienda", "Cadena", "Notas",
                "P01 Peppers & Onions Fajita Mix 32 oz", "P03 Peppers & Onions Sofrito Mix 16 oz", "P05 Masa de Alcapurrias 2 lb"])
    w.writerow(["barceloneta-econo", "Michael Rivera Román", "Lunes", "Barceloneta", "Econo", "Econo", "",
                "Trabajan", "Orden solicitada", "No trabajan"])
    r = client.post("/api/approvals/import?apply=false", headers=admin,
                    files={"file": ("surtido.csv", buf.getvalue().encode(), "text/csv")})
    assert r.status_code == 200, r.text
    out = r.json()
    assert (out["new_approvals"], out["already_approved"]) == (1, 1)  # P03 is new; P01 already; P05 "No trabajan"
    assert out["unmatched_skus"] == [] and out["unmatched_stores"] == []


def test_no_seller_messages_for_walmart_sams_costco():
    """Walmart / Sam's / Costco visits finish on submission: no seller messages, boxes still reported."""
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    from backend.models import SellerMessage, StoreVisit
    visited = {v.store_id for v in db.query(StoreVisit.store_id)}
    walmart = next(s.id for s in db.query(Store).filter(Store.chain == "Walmart") if s.id not in visited)
    econo = next(s.id for s in db.query(Store).filter(Store.chain == "Econo") if s.id not in visited)
    produce = [s.id for s in db.query(SKU).filter_by(section="produce", is_active=True).limit(2)]
    db.close()

    visit, out = _complete_visit(merch, walmart, {"produce": {produce[0]: (1, 3), produce[1]: (0, 2)}})
    assert out["communication_status"] == "no_aplica"
    comm = client.get(f"/api/visits/{visit}/communication", headers=merch).json()
    assert (comm["status"], comm["messages"], comm["required"]) == ("no_aplica", [], 0)
    db = SessionLocal()
    assert db.query(SellerMessage).filter_by(visit_id=visit).count() == 0
    db.close()
    rep = client.get(f"/api/reports/cajas?group_by=store&store_id={walmart}", headers=admin).json()
    assert rep["rows"][0]["cajas_faltaron"] == 5 and rep["rows"][0]["visits_pending_reply"] == 0

    # Other chains keep the messaging step (and the merchandiser can start it right away)
    visit, out = _complete_visit(merch, econo, {"produce": {produce[0]: (1, 3)}})
    assert out["communication_status"] == "pending"
    send_all_messages(visit, merch)


# ── Security ──────────────────────────────────────────────────────────────────

def test_passwords_are_salted_and_old_hashes_upgrade_at_login():
    import hashlib
    from backend.auth import hash_password, verify_password
    from backend.models import User
    a, b = hash_password("una-clave-larga"), hash_password("una-clave-larga")
    assert a.startswith("scrypt$") and a != b  # salted: same password, different hash
    assert verify_password("una-clave-larga", a) and not verify_password("otra", a)
    db = SessionLocal()
    db.add(User(username="legacy", full_name="Legacy", role="merchandiser",
                password_hash=hashlib.sha256(b"vieja-clave-1").hexdigest()))
    db.commit()
    login("legacy", "vieja-clave-1")  # an account from before the change still logs in…
    db.expire_all()
    assert db.query(User).filter_by(username="legacy").one().password_hash.startswith("scrypt$")  # …and is upgraded
    db.close()
    login("legacy", "vieja-clave-1")


def test_secret_key_is_required_in_production(monkeypatch):
    import pytest
    from backend import config
    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    for value in ("", "dev-secret-change-in-production", "short"):
        monkeypatch.setenv("SECRET_KEY", value)
        with pytest.raises(RuntimeError):
            config._load_secret_key()
    monkeypatch.setenv("SECRET_KEY", "x" * 40)
    assert config._load_secret_key() == "x" * 40
    # A development machine gets a random key, never the old known default
    assert config.SECRET_KEY != "dev-secret-change-in-production" and len(config.SECRET_KEY) >= 32


def test_temporary_and_default_passwords_must_be_changed(monkeypatch):
    from backend.routers import auth as auth_router
    admin = login("admin", "admin123")
    r = client.post("/api/users/", headers=admin, json={"username": "nuevo", "password": "temporal1",
                                                       "full_name": "Nuevo", "role": "merchandiser"})
    assert r.status_code == 200, r.text
    r = client.post("/api/auth/login", json={"username": "nuevo", "password": "temporal1"})
    assert r.json()["must_change_password"] is True
    h = {"Authorization": "Bearer " + r.json()["access_token"]}
    assert client.get("/api/stores/", headers=h).status_code == 403  # nothing else until it's changed
    for bad in ("corta", "temporal1", "nuevo"):
        assert client.post("/api/auth/change-password", headers=h,
                           json={"current_password": "temporal1", "new_password": bad}).status_code == 400
    assert client.post("/api/auth/change-password", headers=h,
                       json={"current_password": "mal", "new_password": "una-buena-clave"}).status_code == 400
    assert client.post("/api/auth/change-password", headers=h,
                       json={"current_password": "temporal1", "new_password": "una-buena-clave"}).status_code == 200
    assert client.get("/api/stores/", headers=h).status_code == 200
    assert login("nuevo", "una-buena-clave")
    # In production, logging in with a password the app shipped with forces a change
    monkeypatch.setattr(auth_router, "IS_PRODUCTION", True)
    r = client.post("/api/auth/login", json={"username": "merch2", "password": "merch123"})
    assert r.json()["must_change_password"] is True


def test_photos_are_private_and_uploads_must_be_images():
    from fastapi.testclient import TestClient
    from backend.models import StoreVisit
    merch = login("merch1", "merch123")
    db = SessionLocal()
    visited = {v.store_id for v in db.query(StoreVisit.store_id)}
    store_id = next(s.id for s in db.query(Store).order_by(Store.id) if s.id not in visited)
    db.close()
    visit = client.post("/api/visits/start", json={"store_id": store_id}, headers=merch).json()["visit_id"]

    # Anything that isn't really an image is refused, whatever its name or declared type
    html = b"<html><script>alert(document.cookie)</script></html>"
    r = client.post(f"/api/visits/{visit}/photos", headers=merch, files={"file": ("p.jpg", html, "image/jpeg")},
                    data={"photo_type": "arrival_proof"})
    assert r.status_code == 400 and "no es una foto" in r.json()["detail"]
    r = client.post(f"/api/visits/{visit}/photos", headers=merch, files={"file": ("x.html", PNG, "text/html")},
                    data={"photo_type": "arrival_proof"})
    assert r.status_code == 200
    url = r.json()["file_path"]
    assert url.startswith("/uploads/") and url.endswith(".png")  # extension from the content

    anon = TestClient(app)
    assert anon.get(url).status_code == 401  # no login, no photo
    owner = TestClient(app)
    owner.post("/api/auth/login", json={"username": "merch1", "password": "merch123"})
    got = owner.get(url)
    assert got.status_code == 200 and got.content == PNG and got.headers["content-type"] == "image/png"
    assert got.headers["x-content-type-options"] == "nosniff"
    from backend.auth import hash_password
    from backend.models import User
    db = SessionLocal()
    db.add(User(username="intruso", full_name="Sin Ruta", role="merchandiser", password_hash=hash_password("clave-intruso")))
    db.commit()
    db.close()
    other = TestClient(app)
    other.post("/api/auth/login", json={"username": "intruso", "password": "clave-intruso"})
    assert other.get(url).status_code == 404  # a merchandiser of another route
    office = TestClient(app)
    office.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert office.get(url).status_code == 200
    assert office.get("/uploads/..%2Fbackend%2F.secret_key").status_code == 404

    # Annotations: only people who can see the visit
    m2 = login("intruso", "clave-intruso")
    photo_id = client.get(f"/api/visits/{visit}", headers=merch).json()["photos"][0]["id"]
    r = client.post("/api/annotations/", headers=m2, json={"photo_id": photo_id, "visit_id": visit,
                                                         "photo_type": "arrival_proof", "annotation_data": "{}"})
    assert r.status_code == 404
    admin = login("admin", "admin123")
    r = client.post("/api/annotations/", headers=admin, json={"photo_id": photo_id, "visit_id": visit,
                                                            "photo_type": "arrival_proof", "annotation_data": "{}"})
    assert r.status_code == 200, r.text
    ann = r.json()["id"]
    assert client.get(f"/api/annotations/{ann}", headers=m2).status_code == 404
    bad = client.post(f"/api/annotations/{ann}/preview", headers=admin,
                      json={"image_data": "data:image/png;base64," + __import__("base64").b64encode(html).decode()})
    assert bad.status_code == 400
    ok = client.post(f"/api/annotations/{ann}/preview", headers=admin,
                     json={"image_data": "data:image/png;base64," + __import__("base64").b64encode(PNG).decode()})
    assert ok.status_code == 200 and owner.get(ok.json()["preview_path"]).status_code == 200


def test_office_only_endpoints():
    merch, admin = login("merch1", "merch123"), login("admin", "admin123")
    db = SessionLocal()
    store_id = db.query(Store.id).first()[0]
    sku_id = db.query(SKU.id).first()[0]
    db.close()
    for method, path, body in (
        ("post", "/api/approvals/", {"store_id": store_id, "sku_id": sku_id, "quarter": "2099-Q4"}),
        ("put", "/api/approvals/bulk", {"store_id": store_id, "quarter": "2099-Q4", "sku_ids": []}),
        ("delete", "/api/approvals/1", None),
        ("get", "/api/approvals/audit", None),
        ("get", "/api/dashboard/summary", None),
        ("get", "/api/dashboard/by-store", None),
        ("get", "/api/dashboard/incidents", None),
    ):
        kw = {"json": body} if body is not None else {}
        assert getattr(client, method)(path, headers=merch, **kw).status_code == 403, path
        assert getattr(client, method)(path, headers=admin, **kw).status_code in (200, 404), path
    # Merchandisers still read the list their visits use
    assert client.get(f"/api/approvals/?store_id={store_id}&effective=true", headers=merch).status_code == 200


# ── Offline outbox (server side) ─────────────────────────────────────────────

def test_offline_replay_is_safe_and_keeps_phone_times():
    """Changes sent later from the phone's outbox: never applied twice, and they keep the
    time they happened (when believable)."""
    import uuid
    from datetime import datetime, timedelta
    from backend.models import StoreVisit, VisitPhoto
    merch = login("merch1", "merch123")
    db = SessionLocal()
    visited = {v.store_id for v in db.query(StoreVisit.store_id)}
    def produce_of(store_id):
        return [a.sku_id for a in db.query(StoreSKUApproval).join(SKU).filter(
            StoreSKUApproval.store_id == store_id, SKU.section == "produce", SKU.is_active == True)]
    store = next(s for s in db.query(Store).order_by(Store.id.desc()) if s.id not in visited and produce_of(s.id))
    produce = produce_of(store.id)
    db.close()

    # The day pack has the store's SKUs as a new visit would show them
    pack = client.get("/api/offline/pack", headers=merch).json()
    assert pack["stores"] and "route_today" in pack

    started = (datetime.utcnow() - timedelta(minutes=40)).isoformat() + "Z"
    op = {"X-Client-Op-Id": str(uuid.uuid4()), **merch}
    body = {"store_id": store.id, "started_at": started, "offline": True}
    first = client.post("/api/visits/start", json=body, headers=op)
    again = client.post("/api/visits/start", json=body, headers=op)  # the phone retried
    assert first.status_code == again.status_code == 200
    assert first.json() == again.json() and again.headers.get("x-client-op-replayed") == "1"
    visit = first.json()["visit_id"]
    db = SessionLocal()
    assert db.query(StoreVisit).filter_by(store_id=store.id, user_id=db.query(StoreVisit).get(visit).user_id).count() == 1
    v = db.query(StoreVisit).get(visit)
    assert v.started_offline and abs((v.start_time - datetime.fromisoformat(started[:-1])).total_seconds()) < 1
    db.close()

    # A góndola with the phone's id and time, sent twice
    gid = str(uuid.uuid4())
    taken = (datetime.utcnow() - timedelta(minutes=30)).isoformat() + "Z"
    op = {"X-Client-Op-Id": str(uuid.uuid4()), **merch}
    for _ in range(2):
        r = client.post(f"/api/visits/{visit}/photo-pairs", headers=op, files={"file": ("p.png", PNG, "image/png")},
                        data={"segment": "produce", "sku_ids": ",".join(map(str, produce)), "group_id": gid, "taken_at": taken})
        assert r.status_code == 200, r.text
        assert r.json()["group_id"] == gid
    # …and even without the op id (answer lost before it was saved), the same góndola isn't duplicated
    r = client.post(f"/api/visits/{visit}/photo-pairs", headers=merch, files={"file": ("p.png", PNG, "image/png")},
                    data={"segment": "produce", "sku_ids": ",".join(map(str, produce)), "group_id": gid})
    assert r.status_code == 200
    db = SessionLocal()
    photos = db.query(VisitPhoto).filter_by(visit_id=visit, gondola_group_id=gid).all()
    assert len(photos) == 1
    assert abs((photos[0].captured_at - datetime.fromisoformat(taken[:-1])).total_seconds()) < 1
    assert photos[0].received_at > photos[0].captured_at
    db.close()

    # Unbelievable phone times fall back to the server's time
    r = client.post(f"/api/visits/{visit}/photos", headers=merch, files={"file": ("p.png", PNG, "image/png")},
                    data={"photo_type": "arrival_proof", "captured_at": "2030-01-01T00:00:00Z"})
    assert abs((datetime.fromisoformat(r.json()["captured_at"].rstrip("Z")) - datetime.utcnow()).total_seconds()) < 60
    r = client.post(f"/api/visits/{visit}/photos", headers=merch, files={"file": ("p.png", PNG, "image/png")},
                    data={"photo_type": "arrival_proof",
                          "captured_at": (datetime.utcnow() - timedelta(hours=2)).isoformat() + "Z"})  # before the visit
    assert abs((datetime.fromisoformat(r.json()["captured_at"].rstrip("Z")) - datetime.utcnow()).total_seconds()) < 60
