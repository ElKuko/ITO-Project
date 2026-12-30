"""Ito Merchandising App — FastAPI entry point."""

import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from sqlalchemy import inspect, text

from .database import engine, Base, SessionLocal
from .models import SKU, User, Store
from . import files
from .routers import auth, stores, skus, approvals, visits, dashboard, users, routes, notifications, chat, annotations, reports, work_items, sellers, route_map, store_notes, offline

# Create all tables
Base.metadata.create_all(bind=engine)


def add_missing_columns():
    """create_all() never alters existing tables, so add any column the models define
    that an older database is missing (e.g. a local ito.db created by an earlier version).
    Columns are added as nullable; existing rows get NULL or the column's simple default."""
    inspector = inspect(engine)
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            if not inspector.has_table(table.name):
                continue
            existing = {c["name"] for c in inspector.get_columns(table.name)}
            for column in table.columns:
                if column.name in existing:
                    continue
                col_type = column.type.compile(dialect=engine.dialect)
                default = ""
                if isinstance(column.default.arg if column.default is not None else None, (bool, int, float, str)):
                    value = column.default.arg
                    default = f" DEFAULT {int(value) if isinstance(value, bool) else repr(value)}"
                conn.execute(text(f'ALTER TABLE {table.name} ADD COLUMN "{column.name}" {col_type}{default}'))
                print(f"Added missing column {table.name}.{column.name}")


def relax_stale_not_null():
    """Older databases can have NOT NULL on columns the models now leave optional
    (e.g. visit_sku_actions.action_type, which box-count rows don't use), making
    inserts fail. Drop those constraints so the database matches the models."""
    inspector = inspect(engine)
    for table in Base.metadata.sorted_tables:
        if not inspector.has_table(table.name):
            continue
        db_cols = {c["name"]: c for c in inspector.get_columns(table.name)}
        stale = [
            col.name for col in table.columns
            if col.nullable and not col.primary_key
            and col.name in db_cols and not db_cols[col.name]["nullable"]
        ]
        if not stale:
            continue
        print(f"Making optional in {table.name}: {', '.join(stale)}")
        if engine.dialect.name != "sqlite":
            with engine.begin() as conn:
                for name in stale:
                    conn.execute(text(f'ALTER TABLE {table.name} ALTER COLUMN "{name}" DROP NOT NULL'))
            continue
        # SQLite can't alter a column: rebuild the table from the model and copy the rows over.
        shared = [c.name for c in table.columns if c.name in db_cols]
        cols = ", ".join(f'"{c}"' for c in shared)
        old = f"{table.name}__old"
        with engine.begin() as conn:
            conn.execute(text("PRAGMA foreign_keys=OFF"))
            for (index,) in conn.execute(text(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=:t AND sql IS NOT NULL"
            ), {"t": table.name}).fetchall():
                conn.execute(text(f'DROP INDEX "{index}"'))
            conn.execute(text(f'ALTER TABLE {table.name} RENAME TO "{old}"'))
            table.create(conn)
            conn.execute(text(f'INSERT INTO {table.name} ({cols}) SELECT {cols} FROM "{old}"'))
            conn.execute(text(f'DROP TABLE "{old}"'))
            conn.execute(text("PRAGMA foreign_keys=ON"))


add_missing_columns()
relax_stale_not_null()


def seed_if_empty():
    """Auto-seed database if it's empty (no users)."""
    db = SessionLocal()
    try:
        user_count = db.query(User).count()
        if user_count == 0:
            from .config import IS_PRODUCTION, ADMIN_USERNAME, ADMIN_PASSWORD
            if IS_PRODUCTION:
                # Never create the demo accounts (known passwords) on the internet.
                if not (ADMIN_USERNAME and ADMIN_PASSWORD):
                    print("Database empty: set ADMIN_USERNAME and ADMIN_PASSWORD to create the first admin.")
                    return
                from .auth import MIN_PASSWORD_LENGTH, KNOWN_DEFAULT_PASSWORDS, hash_password
                if len(ADMIN_PASSWORD) < 12 or ADMIN_PASSWORD in KNOWN_DEFAULT_PASSWORDS:
                    raise RuntimeError("ADMIN_PASSWORD must be at least 12 characters.")
                print(f"Database empty — creating admin '{ADMIN_USERNAME}' and the catalog...")
                db.add(User(username=ADMIN_USERNAME, password_hash=hash_password(ADMIN_PASSWORD),
                            full_name="Administrador", role="admin"))
                db.commit()
            else:
                print("Database empty — seeding demo users, stores, and SKUs...")
                # First seed users, stores, demo SKUs
                from backend.seed import seed
                seed()
            # Then seed the real Ito product SKUs
            from scripts.seed_all_skus import seed_all
            seed_all()
    except RuntimeError:
        raise
    except Exception as e:
        print(f"Auto-seed check failed: {e}")
    finally:
        db.close()


# Run auto-seed on startup
seed_if_empty()


def fill_bhi_ids():
    """Add the BHI products missing from the catalog, then fill each SKU's BHI vendor/item IDs
    from scripts/data/bhi_items.csv, matching by UPC.
    Only fills SKUs that have neither ID yet, so admin edits are never overwritten. When the
    list has two BHI items for one UPC (two pack sizes), the first one listed is used."""
    import csv
    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts", "data", "bhi_items.csv")
    if not os.path.exists(path):
        return
    by_upc = {}
    with open(path, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            by_upc.setdefault(row["upc"].strip(), row)
    db = SessionLocal()
    try:
        # BHI products that weren't in the catalog yet (scripts/data/bhi_new_skus.csv): create once, by UPC
        new_path = os.path.join(os.path.dirname(path), "bhi_new_skus.csv")
        if os.path.exists(new_path) and db.query(User).count():  # after the initial seed
            existing = {"".join(ch for ch in (b or "") if ch.isdigit()) for (b,) in db.query(SKU.barcode)}
            with open(new_path, encoding="utf-8") as f:
                for row in csv.DictReader(f):
                    upc = row["upc"].strip()
                    if upc not in existing and upc in by_upc:
                        db.add(SKU(name=row["name"].strip(), brand="Ito", category=row["category"].strip(),
                                   section=row["section"].strip(), barcode=upc))
                        print(f"SKU added from BHI list: {row['name'].strip()} ({upc})")
            db.flush()
        filled = 0
        for sku in db.query(SKU).filter(SKU.bhi_vendor_id == None, SKU.bhi_item_id == None):
            row = by_upc.get("".join(ch for ch in (sku.barcode or "") if ch.isdigit()))
            if row:
                sku.bhi_vendor_id, sku.bhi_item_id = row["bhi_vendor_id"].strip(), row["bhi_item_id"].strip()
                filled += 1
        db.commit()
        if filled:
            print(f"BHI IDs filled for {filled} SKUs")
    finally:
        db.close()


fill_bhi_ids()


def apply_data_updates():
    """One-time data changes (e.g. a new route sheet): each runs once per database, so later
    edits made in the app (e.g. on the Mapa) are not overwritten on the next restart."""
    from .models import DataUpdate
    updates = [
        ("ruta_centro_norte_2026_12", lambda db: __import__("scripts.seed_ruta_norte", fromlist=["x"]).sync_ruta_centro_norte(db)),
        ("ruta_centro_norte_22dic_es_martes_b", lambda db: __import__("scripts.seed_ruta_norte", fromlist=["x"]).fix_alt_week(db)),
        ("catalogo_productos_por_tienda_2026_12", lambda db: __import__("scripts.sync_catalogo", fromlist=["x"]).sync_catalogo(db)),
    ]
    db = SessionLocal()
    try:
        if not db.query(User).count():
            return
        for name, run in updates:
            if db.get(DataUpdate, name):
                continue
            print(f"Applying data update: {name}")
            run(db)
            db.add(DataUpdate(name=name))
            db.commit()
    except Exception as e:
        db.rollback()
        print(f"Data update failed: {e}")
    finally:
        db.close()


apply_data_updates()

from .config import IS_PRODUCTION

app = FastAPI(
    title="Ito Merchandising API",
    description="Shelf audit and store visit management for Ito merchandisers in Puerto Rico",
    version="0.1.0",
    # The API manual is a map of every endpoint: only on development machines.
    docs_url=None if IS_PRODUCTION else "/docs",
    redoc_url=None if IS_PRODUCTION else "/redoc",
    openapi_url=None if IS_PRODUCTION else "/openapi.json",
)

# The app's pages are served by this same server, so no other website needs to call the API.
# ALLOWED_ORIGINS (comma-separated) opens it to specific sites if that's ever needed.
_allowed_origins = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o.strip()]
if _allowed_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_allowed_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )


from .offline_sync import ClientOpMiddleware
app.add_middleware(ClientOpMiddleware)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    if proto.split(",")[0].strip() == "https":
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
    return response


@app.middleware("http")
async def revalidate_app_files(request: Request, call_next):
    """Make browsers check for a newer app.js/style.css/index.html on every load
    (cheap: unchanged files come back as 304), so phones don't keep running old code."""
    response = await call_next(request)
    path = request.url.path
    if not path.startswith(("/api/", "/uploads/")):
        response.headers["Cache-Control"] = "no-cache"
    return response


# ── API Routers ───────────────────────────────────────────────────────────
app.include_router(auth.router)
app.include_router(stores.router)
app.include_router(skus.router)
app.include_router(approvals.router)
app.include_router(visits.router)
app.include_router(dashboard.router)
app.include_router(users.router)
app.include_router(routes.router)
app.include_router(notifications.router)
app.include_router(chat.router)
app.include_router(annotations.router)
app.include_router(reports.router)
app.include_router(work_items.router)
app.include_router(sellers.visit_router)
app.include_router(sellers.followup_router)
app.include_router(route_map.router)
app.include_router(store_notes.router)
app.include_router(files.router)
app.include_router(offline.router)

@app.get("/api/health")
def health_check():
    return {"status": "ok", "app": "ito-merchandising", "version": "0.1.0"}

if not IS_PRODUCTION:
    @app.get("/api/my-ip")
    def get_client_ip(request: Request):
        """Returns the client's IP address (useful for finding your phone's local IP)."""
        client_ip = request.client.host if request.client else "unknown"
        return {"ip": client_ip}


# ── Static file serving (must be AFTER all API routes) ───────────────────
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Photos are served by files.router (/uploads/<name>), only to users allowed to see them.

frontend_dir = os.path.join(BASE_DIR, "frontend")
if os.path.isdir(frontend_dir):
    app.mount("/", StaticFiles(directory=frontend_dir, html=True), name="frontend")
