"""Product catalog and store assortment from the "Productos por Tienda" sheet.

scripts/data/productos.csv          the Productos tab (P01…P62) plus, where the product was already
                                    in the app under another name, that SKU's UPC and BHI codes
                                    (column "vinculo": exacto | probable | revisar | nuevo)
scripts/data/surtido_centro_norte.csv  the Surtido actual tab for the Centro/Norte stores, one row per
                                    store + product marked "Trabajan" or "Orden solicitada" (stores with none: one row, no code)

sync_catalogo() makes the database match the sheet:
- each product is found by UPC (or by code) and gets the sheet's code, name and family;
  products the sheet doesn't list are deactivated (their visit history is kept)
- every store-SKU approval is replaced by the sheet's ("No trabajan" = not approved)
- stores get the sheet's Store ID
Run by hand:  python -m scripts.sync_catalogo
"""

import csv
import os

from backend.database import SessionLocal
from backend.models import SKU, Store, StoreSKUApproval
from scripts.seed_ruta_norte import norm

DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
FAMILY = {  # sheet family -> (app section, category; the category picks the distributor)
    "Congelado": ("congelados", "Productos Congelados"),
    "Refrigerado": ("produce", "Productos Refrigerados"),
    "Seco": ("provisiones", "Productos Secos"),
}


def _read(name):
    with open(os.path.join(DATA, name), encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def _quarter():
    from backend.routers.visits import _current_quarter
    return _current_quarter()


def _words(text):
    """Store names compared as a set of words, so "Famcoop Carmelita" = "Carmelita Famcoop"."""
    return frozenset(norm(text).split())


def sync_catalogo(db=None, verbose=True) -> dict:
    own = db is None
    db = db or SessionLocal()
    report = {"skus_linked": 0, "skus_created": 0, "skus_deactivated": 0,
              "approvals": 0, "stores_matched": 0, "stores_unmatched": []}
    try:
        # ── products
        skus_by_code = {}
        for row in _read("productos.csv"):
            sku = None
            if row["upc"]:
                sku = db.query(SKU).filter(SKU.barcode == row["upc"]).first()
            if sku is None:
                sku = db.query(SKU).filter(SKU.code == row["codigo"]).first()
            if sku is None:
                sku = SKU(brand="Ito", barcode=row["upc"] or None)
                db.add(sku)
                report["skus_created"] += 1
            else:
                report["skus_linked"] += 1
            section, category = FAMILY[row["familia"]]
            sku.code = row["codigo"]
            sku.name = f"{row['producto']} {row['tamano']}".strip()
            sku.section, sku.category, sku.brand = section, category, sku.brand or "Ito"
            sku.bhi_vendor_id = row["bhi_vendor_id"] or sku.bhi_vendor_id
            sku.bhi_item_id = row["bhi_item_id"] or sku.bhi_item_id
            sku.is_active = row["activo"].strip().lower() in ("sí", "si", "yes", "1")
            skus_by_code[row["codigo"]] = sku
        db.flush()
        keep = {s.id for s in skus_by_code.values()}
        for sku in db.query(SKU).filter(SKU.is_active == True):
            if sku.id not in keep:
                sku.is_active = False
                report["skus_deactivated"] += 1

        # ── stores: by Store ID, else by town + name
        stores = db.query(Store).all()
        by_code = {s.code: s for s in stores if s.code}
        by_name = {}
        for s in stores:
            name, _, town = s.name.rpartition(" - ")
            if not name:
                name, town = s.name, s.pueblo or ""
            by_name.setdefault((norm(s.pueblo or town), _words(name)), s)

        # ── approvals: the sheet replaces everything
        db.query(StoreSKUApproval).delete()
        quarter = _quarter()
        seen = set()
        for row in _read("surtido_centro_norte.csv"):
            store = by_code.get(row["store_id"]) or by_name.get((norm(row["pueblo"]), _words(row["tienda"])))
            if store is None:
                if row["store_id"] not in report["stores_unmatched"]:
                    report["stores_unmatched"].append(row["store_id"])
                continue
            if not store.code:
                store.code = row["store_id"]
                by_code[store.code] = store
                report["stores_matched"] += 1
            if not row["codigo"]:
                continue  # a store with no approved products
            sku = skus_by_code.get(row["codigo"])
            if sku is None or not sku.is_active or (store.id, sku.id) in seen:
                continue
            seen.add((store.id, sku.id))
            db.add(StoreSKUApproval(store_id=store.id, sku_id=sku.id, quarter=quarter))
            report["approvals"] += 1
        db.commit()
        if verbose:
            print("Catálogo:", report)
        return report
    finally:
        if own:
            db.close()


if __name__ == "__main__":
    sync_catalogo()
