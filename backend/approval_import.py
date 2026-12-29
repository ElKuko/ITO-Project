"""Import store ↔ SKU approvals from an Excel (.xlsx) or CSV file. Add-only.

Two sheet layouts are understood:

* List: one row per store/product, with a store column (Tienda / Store / Cliente,
  optionally a separate Pueblo column) and a product column (UPC, BHI Item,
  Código or Producto / Descripción).
* Grid: stores down the first column and products across the header row (or the
  other way round); a cell marked X, 1, Sí, ✓ … means "approved".

Nothing is ever removed: rows only add approvals that aren't there yet. A store
whose list is carried forward from an earlier quarter gets that list copied into
the current quarter first, so the visit screen keeps every product it had.
"""

import csv
import io
import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field

from sqlalchemy.orm import Session

from .models import SKU, ApprovalAuditLog, Store, StoreSKUApproval
from .quarters import current_quarter, effective_quarter

STORE_HEADERS = {"tienda", "store", "cliente", "customer", "nombre tienda", "nombre de tienda", "establecimiento", "punto de venta", "account"}
PUEBLO_HEADERS = {"pueblo", "municipio", "ciudad", "town", "city"}
STORE_ID_HEADERS = {"store id", "id tienda", "tienda id"}
UPC_HEADERS = {"upc", "codigo de barra", "codigo de barras", "barcode", "ean"}
ITEM_HEADERS = {"bhi item", "bhi item id", "item", "item id", "item #", "item no", "codigo", "code", "sku", "sku id", "numero de item"}
NAME_HEADERS = {"producto", "product", "descripcion", "description", "nombre producto", "nombre del producto", "articulo"}
# "No trabajan" (Productos por Tienda sheet) = not approved; "Trabajan" / "Orden solicitada" = approved
MARK_FALSE = {"", "0", "no", "n", "false", "-", "no trabajan", "no trabaja", "no se trabaja",
              "no aprobado", "no aprobada", "x no"}
# Columns of the Productos por Tienda sheet that are neither a store nor a product
IGNORE_HEADERS = {"merchandiser", "mercaderista", "zona", "dia", "parada", "cadena", "ultimo reporte", "visit id",
                  "notas", "nota", "productos agregados", "nota de ruta", "esperados codigos", "observaciones matriz",
                  "observaciones", "region"}
PRODUCT_CODE = re.compile(r"^\s*([A-Za-z]\d{1,4})\b")  # P01, "P01 Peppers & Onions Fajita Mix 32 oz"
PREFERRED_SHEETS = ("surtido actual", "surtido")


def norm(value) -> str:
    """Lower-case, no accents, punctuation as spaces."""
    text = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode()
    text = re.sub(r"[^a-z0-9#]+", " ", text.lower())
    return " ".join(text.split())


def digits(value) -> str:
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return re.sub(r"\D", "", str(value or ""))


def is_marked(value) -> bool:
    if value is None:
        return False
    if isinstance(value, (int, float)):
        return value != 0
    return norm(value) not in {norm(v) for v in MARK_FALSE}


def read_rows(filename: str, content: bytes) -> list[list]:
    """All non-empty rows of the first sheet (Excel) or of the CSV."""
    name = (filename or "").lower()
    if name.endswith(".csv") or name.endswith(".txt"):
        text = content.decode("utf-8-sig", errors="replace")
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t") if text.strip() else csv.excel
        rows = list(csv.reader(io.StringIO(text), dialect))
    elif name.endswith(".xlsx") or name.endswith(".xlsm"):
        try:
            import openpyxl
        except ImportError:
            raise ValueError("El servidor necesita el paquete openpyxl para leer Excel. "
                             "En la Mac: pip install openpyxl (o guarde el archivo como CSV).")
        wb = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        # The Productos por Tienda workbook keeps the store × product grid in "Surtido actual"
        ws = next((w for w in wb.worksheets if norm(w.title) in PREFERRED_SHEETS), wb.worksheets[0])
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
    elif name.endswith(".xls"):
        raise ValueError("Formato .xls antiguo: en Excel use Guardar como → Libro de Excel (.xlsx).")
    else:
        raise ValueError("Suba un archivo .xlsx o .csv.")
    return [r for r in rows if any(c not in (None, "") for c in r)]


@dataclass
class Matcher:
    stores: list
    skus: list
    store_keys: dict = field(default_factory=lambda: defaultdict(set))
    sku_keys: dict = field(default_factory=lambda: defaultdict(set))

    def __post_init__(self):
        self.store_codes = {norm(s.code): s.id for s in self.stores if getattr(s, "code", None)}
        for s in self.stores:
            base = s.name.split(" - ")[0] if " - " in s.name else s.name
            keys = {norm(s.name), norm(f"{s.name} {s.pueblo or ''}"), norm(base)}  # base alone: unique names resolve, shared ones report ambiguous
            if s.pueblo:
                keys |= {norm(f"{base} {s.pueblo}"), norm(f"{s.pueblo} {base}")}
            for k in keys:
                if k:
                    self.store_keys[k].add(s.id)
        for sku in self.skus:
            if sku.barcode and len(digits(sku.barcode)) >= 6:
                d = digits(sku.barcode)
                self.sku_keys["upc:" + d].add(sku.id)
                self.sku_keys["upc:" + d.lstrip("0")].add(sku.id)
                self.sku_keys["upc:" + d[:-1].lstrip("0")].add(sku.id)  # same code without the check digit
            if sku.bhi_item_id:
                self.sku_keys["item:" + digits(sku.bhi_item_id).lstrip("0")].add(sku.id)
            self.sku_keys["name:" + norm(sku.name)].add(sku.id)
            if getattr(sku, "code", None):
                self.sku_keys["code:" + norm(sku.code)].add(sku.id)

    def store(self, name, pueblo=None, store_id=None):
        """Returns (store_id or None, problem or None)."""
        if store_id not in (None, ""):
            if norm(store_id) in self.store_codes:  # the sheet's Store ID (e.g. "barceloneta-econo")
                return self.store_codes[norm(store_id)], None
            if not str(store_id).strip().isdigit():
                return None, "no existe en la app"
            sid = int(digits(store_id) or 0)
            return (sid, None) if any(s.id == sid for s in self.stores) else (None, "no existe")
        candidates = []
        if pueblo:
            candidates += [norm(f"{name} {pueblo}"), norm(f"{name} - {pueblo}")]
        candidates.append(norm(name))
        for key in candidates:
            ids = self.store_keys.get(key)
            if ids and len(ids) == 1:
                return next(iter(ids)), None
            if ids:
                return None, "ambigua (varias tiendas con ese nombre: añada el pueblo)"
        return None, "no encontrada"

    def sku(self, upc=None, item=None, name=None):
        tries = []
        for value in (item, name, upc):  # a product code (P01) first: it never changes
            code = PRODUCT_CODE.match(str(value or ""))
            if code:
                tries.append("code:" + norm(code.group(1)))
        d = digits(upc)
        if len(d) >= 6:
            tries += ["upc:" + d, "upc:" + d.lstrip("0"), "upc:" + d[:-1].lstrip("0")]
        if digits(item):
            tries.append("item:" + digits(item).lstrip("0"))
        if name:
            tries.append("name:" + norm(name))
            if len(digits(name)) >= 10 and not re.search(r"[a-zA-Z]", str(name)):  # a UPC typed in a name column
                tries.append("upc:" + digits(name).lstrip("0"))
        ambiguous = False
        for key in tries:
            ids = self.sku_keys.get(key)
            if ids and len(ids) == 1:
                return next(iter(ids)), None
            if ids:
                ambiguous = True
        return None, ("ambiguo (varios productos con ese nombre: use el UPC)" if ambiguous else "no encontrado")


def _find(header: list, names: set):
    for i, h in enumerate(header):
        if norm(h) in names:
            return i
    return None


def parse(rows: list[list], m: Matcher):
    """→ (pairs {(store_id, sku_id)}, problems {"stores": {label: why}, "skus": {label: why}}, layout)"""
    pairs, bad_stores, bad_skus = set(), {}, {}
    # The header row: first of the top 10 rows naming a store column (list or grid layout).
    header_idx = None
    for i, row in enumerate(rows[:10]):
        if _find(row, STORE_HEADERS | STORE_ID_HEADERS) is not None or _find(row, UPC_HEADERS | ITEM_HEADERS | NAME_HEADERS) is not None:
            header_idx = i
            break
    if header_idx is None:
        header_idx = 0
    header = rows[header_idx] if rows else []
    body = rows[header_idx + 1:]
    c_store, c_pueblo, c_sid = _find(header, STORE_HEADERS), _find(header, PUEBLO_HEADERS), _find(header, STORE_ID_HEADERS)
    c_upc, c_item, c_name = _find(header, UPC_HEADERS), _find(header, ITEM_HEADERS), _find(header, NAME_HEADERS)
    cell = lambda r, c: (r[c] if c is not None and c < len(r) else None)

    has_store = c_store is not None or c_sid is not None
    has_product = any(c is not None for c in (c_upc, c_item, c_name))

    if has_store and has_product:  # List layout
        for r in body:
            store_label = " · ".join(str(x) for x in (cell(r, c_store), cell(r, c_pueblo)) if x not in (None, ""))
            if not store_label and cell(r, c_sid) in (None, ""):
                continue
            sid, why = m.store(cell(r, c_store), cell(r, c_pueblo), cell(r, c_sid))
            if not sid:
                bad_stores[store_label or str(cell(r, c_sid))] = why
                continue
            product_label = next((str(x) for x in (cell(r, c_name), cell(r, c_upc), cell(r, c_item)) if x not in (None, "")), "")
            if not product_label:
                continue
            kid, why = m.sku(cell(r, c_upc), cell(r, c_item), cell(r, c_name))
            if not kid:
                bad_skus[product_label] = why
                continue
            pairs.add((sid, kid))
        return pairs, {"stores": bad_stores, "skus": bad_skus}, "lista"

    if has_store:  # Grid: stores down, products across the header
        data_cols = [c for c in range(len(header)) if c not in (c_store, c_pueblo, c_sid)
                     and header[c] not in (None, "") and norm(header[c]) not in IGNORE_HEADERS]
        col_sku = {}
        for c in data_cols:
            kid, why = m.sku(header[c], header[c], header[c])
            if kid:
                col_sku[c] = kid
            else:
                bad_skus[str(header[c])] = why
        for r in body:
            sid, why = m.store(cell(r, c_store), cell(r, c_pueblo), cell(r, c_sid))
            if not sid:
                label = " · ".join(str(x) for x in (cell(r, c_store), cell(r, c_pueblo)) if x not in (None, ""))
                if label:
                    bad_stores[label] = why
                continue
            for c, kid in col_sku.items():
                if is_marked(cell(r, c)):
                    pairs.add((sid, kid))
        return pairs, {"stores": bad_stores, "skus": bad_skus}, "cuadrícula (tiendas en filas)"

    if has_product:  # Grid: products down, stores across the header
        id_cols = {c_upc, c_item, c_name} - {None}
        data_cols = [c for c in range(len(header)) if c not in id_cols and header[c] not in (None, "")]
        col_store = {}
        for c in data_cols:
            sid, why = m.store(header[c])
            if sid:
                col_store[c] = sid
            elif norm(header[c]) not in PUEBLO_HEADERS:
                bad_stores[str(header[c])] = why
        for r in body:
            if not any(is_marked(cell(r, c)) for c in col_store):
                continue
            label = next((str(x) for x in (cell(r, c_name), cell(r, c_upc), cell(r, c_item)) if x not in (None, "")), "")
            kid, why = m.sku(cell(r, c_upc), cell(r, c_item), cell(r, c_name))
            if not kid:
                if label:
                    bad_skus[label] = why
                continue
            for c, sid in col_store.items():
                if is_marked(cell(r, c)):
                    pairs.add((sid, kid))
        return pairs, {"stores": bad_stores, "skus": bad_skus}, "cuadrícula (productos en filas)"

    raise ValueError("No se encontró una columna de tienda ni de producto. La primera fila debe tener encabezados "
                     "como Tienda, Pueblo, UPC o Producto.")


def import_approvals(db: Session, filename: str, content: bytes, user_id: int, apply: bool) -> dict:
    rows = read_rows(filename, content)
    if len(rows) < 2:
        raise ValueError("El archivo no tiene filas con datos.")
    stores = db.query(Store).filter(Store.is_active == True).all()
    skus = db.query(SKU).filter(SKU.is_active == True).all()
    m = Matcher(stores, skus)
    pairs, problems, layout = parse(rows, m)

    quarter = current_quarter()
    by_store = defaultdict(set)
    for sid, kid in pairs:
        by_store[sid].add(kid)
    store_names = {s.id: s.name for s in stores}

    summary, total_new, total_existing = [], 0, 0
    for sid, kids in by_store.items():
        eff = effective_quarter(db, sid)
        existing = {a.sku_id for a in db.query(StoreSKUApproval).filter(
            StoreSKUApproval.store_id == sid, StoreSKUApproval.quarter == eff).all()} if eff else set()
        new = kids - existing
        total_new += len(new)
        total_existing += len(kids & existing)
        summary.append({"store_id": sid, "store": store_names[sid], "nuevos": len(new), "ya_aprobados": len(kids & existing),
                        "total_despues": len(existing | kids)})
        if apply and new:
            if eff and eff != quarter:  # carry the current list into this quarter so nothing is lost
                for kid in existing:
                    db.add(StoreSKUApproval(store_id=sid, sku_id=kid, quarter=quarter, approved_by=user_id))
            for kid in new:
                db.add(StoreSKUApproval(store_id=sid, sku_id=kid, quarter=quarter, approved_by=user_id))
                db.add(ApprovalAuditLog(store_id=sid, user_id=user_id, action="added", sku_id=kid, quarter=quarter))
    if apply:
        db.commit()
    summary.sort(key=lambda x: (-x["nuevos"], x["store"]))
    return {
        "applied": apply,
        "layout": layout,
        "quarter": quarter,
        "rows": len(rows) - 1,
        "stores_matched": len(by_store),
        "new_approvals": total_new,
        "already_approved": total_existing,
        "stores": summary,
        "unmatched_stores": [{"label": k, "reason": v} for k, v in sorted(problems["stores"].items())],
        "unmatched_skus": [{"label": k, "reason": v} for k, v in sorted(problems["skus"].items())],
    }
