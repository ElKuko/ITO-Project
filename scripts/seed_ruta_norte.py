"""Ruta Centro/Norte (Michael Rivera Román): stores and route stops from
scripts/data/ruta_centro_norte.csv (columns: dia, orden, pueblo, tienda).

sync_ruta_centro_norte() makes the database match the sheet:
- stores are matched by town + name (ignoring accents, "Unión"/"Union", "Kash & Karry"/
  "Cash & Carry"); matches are renamed to the sheet's spelling, the rest are created
- the route's stops are replaced by the sheet's (day and order)
- stores no longer on the sheet are kept (with their history) but have no route stop

"Martes A" / "Martes B" alternate every other week (see backend/route_days.py).
Run by hand:  python -m scripts.seed_ruta_norte
"""

import csv
import os
import re
import unicodedata
from datetime import date

from backend.auth import hash_password
from backend.database import SessionLocal
from backend.models import Route, RouteStop, Store, User

CSV_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "ruta_centro_norte.csv")
ROUTE_NAME = "Centro/Norte"
OLD_ROUTE_NAMES = ("Norte",)
MERCHANDISER = {"username": "mrivera", "full_name": "Michael Rivera Román"}
# Martes 22 de diciembre de 2026 = Martes B, so the week of Monday 28 is an "A" week (changeable on Mapa)
FIRST_A_WEEK = date(2026, 12, 28)
PREVIOUS_DEFAULT_A_WEEK = date(2026, 12, 21)  # first default, before the business confirmed 22 Dec is B


def fix_alt_week(db):
    """Databases that already got the first default (22 Dec = A) get the confirmed one, unless an
    admin already chose the week on the Mapa."""
    route = db.query(Route).filter(Route.name == ROUTE_NAME).first()
    if route and route.alt_week_anchor in (None, PREVIOUS_DEFAULT_A_WEEK):
        route.alt_week_anchor = FIRST_A_WEEK
        db.commit()

CHAINS = [
    ("econo", "Econo"), ("selectos", "Selectos"), ("supermax", "SuperMax"), ("walmart", "Walmart"),
    ("sam's", "Sam's"), ("costco", "Costco"), ("mega fresh", "Mega Fresh"), ("mi gente", "Mi Gente"),
    ("centro ahorros", "Centro Ahorros"), ("amigo", "Amigo"), ("sylvia", "Sylvia Minimarket"),
    ("famcoop", "Famcoop"), ("carmelita", "Famcoop"), ("agranel", "Agranel"), ("mr. special", "Mr. Special"),
    ("jf montalvo", "JF Montalvo"), ("hatillo kash", "Hatillo Kash & Karry"),
    ("unión", "Cash & Carry"), ("union", "Cash & Carry"), ("cash & carry", "Cash & Carry"), ("pueblo", "Pueblo"),
]


def extract_chain(tienda: str):
    name = tienda.lower()
    for key, chain in CHAINS:
        if key in name:
            return chain
    return None


def norm(text: str) -> str:
    text = unicodedata.normalize("NFKD", (text or "").replace("’", "'")).encode("ascii", "ignore").decode().lower()
    text = text.replace("kash", "cash").replace("karry", "carry")
    return " ".join(re.sub(r"[^a-z0-9&]+", " ", text).split())


def read_sheet(path: str = CSV_PATH) -> list[dict]:
    with open(path, encoding="utf-8-sig") as f:
        return [{"day": r["dia"].strip(), "order": int(r["orden"]), "pueblo": r["pueblo"].strip(),
                 "tienda": r["tienda"].strip()} for r in csv.DictReader(f)]


def _store_key(store: Store):
    name, _, town = store.name.rpartition(" - ")
    if not name:
        name, town = store.name, store.pueblo or ""
    return norm(store.pueblo or town), norm(name)


def sync_ruta_centro_norte(db=None, verbose=True) -> dict:
    own = db is None
    db = db or SessionLocal()
    say = print if verbose else (lambda *a: None)
    rows = read_sheet()

    # Merchandiser
    user = db.query(User).filter(User.username == MERCHANDISER["username"]).first() \
        or db.query(User).filter(User.full_name.like("Michael Rivera%")).first()
    if not user:
        user = User(username=MERCHANDISER["username"], password_hash=hash_password("temp123"),
                    full_name=MERCHANDISER["full_name"], role="merchandiser", region="Norte",
                    must_change_password=True)
        db.add(user)
        db.flush()
        say(f"  Mercaderista creado: {user.full_name} (usuario {user.username})")
    elif user.full_name != MERCHANDISER["full_name"]:
        user.full_name = MERCHANDISER["full_name"]

    # Route
    route = db.query(Route).filter(Route.name == ROUTE_NAME).first() \
        or db.query(Route).filter(Route.name.in_(OLD_ROUTE_NAMES)).first() \
        or db.query(Route).filter(Route.merchandiser_id == user.id).first()
    if not route:
        route = Route(name=ROUTE_NAME)
        db.add(route)
        db.flush()
    route.name = ROUTE_NAME
    route.is_active = True
    db.query(Route).filter(Route.merchandiser_id == user.id, Route.id != route.id).update({"merchandiser_id": None})
    route.merchandiser_id = user.id
    if route.alt_week_anchor is None:
        route.alt_week_anchor = FIRST_A_WEEK

    # Stores
    index = {}
    for s in db.query(Store).all():
        index.setdefault(_store_key(s), s)
    created, renamed, store_for_row = 0, 0, []
    for r in rows:
        canonical = f"{r['tienda']} - {r['pueblo']}"
        store = index.get((norm(r["pueblo"]), norm(r["tienda"])))
        if store is None:
            store = Store(name=canonical, chain=extract_chain(r["tienda"]), pueblo=r["pueblo"], region="Norte")
            db.add(store)
            db.flush()
            index[_store_key(store)] = store
            created += 1
        else:
            if store.name != canonical:
                store.name = canonical
                renamed += 1
            store.pueblo = r["pueblo"]
            store.chain = store.chain or extract_chain(r["tienda"])
            store.is_active = True
        store_for_row.append(store)

    # Stops: replace with the sheet's
    db.query(RouteStop).filter(RouteStop.route_id == route.id).delete(synchronize_session=False)
    seen = set()
    for r, store in zip(rows, store_for_row):
        if store.id in seen:
            continue
        seen.add(store.id)
        db.add(RouteStop(route_id=route.id, store_id=store.id, day=r["day"], visit_order=r["order"]))
    db.commit()
    result = {"route_id": route.id, "stops": len(seen), "stores_created": created, "stores_renamed": renamed}
    say(f"  Ruta {ROUTE_NAME}: {len(seen)} paradas · {created} tiendas nuevas · {renamed} renombradas")
    if own:
        db.close()
    return result


# Used by scripts.seed_all_skus on a new database
def seed_ruta_norte():
    sync_ruta_centro_norte()


if __name__ == "__main__":
    print("Actualizando Ruta Centro/Norte desde", CSV_PATH)
    sync_ruta_centro_norte()
