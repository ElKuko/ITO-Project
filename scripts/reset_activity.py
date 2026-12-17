"""Clear the test activity before going live, keeping the set-up.

Deletes: visits and everything recorded in them (box counts, photos and their files,
góndola markings, encargados, distributor messages and replies, follow-ups),
notifications, and the route chat.

Keeps: users, stores (and map locations), SKUs, routes and their stops, chat members,
distributors, and — unless you ask otherwise — the SKUs approved per store and the
Notas de Oficina Central.

After this, the Dashboard's weekly chart starts at the week of the first real visit.

Run from the project folder, with the server stopped:

    python -m scripts.reset_activity                 # only shows what would be deleted
    python -m scripts.reset_activity --yes           # deletes it
    python -m scripts.reset_activity --yes --notes --approvals   # also clears those

Make a backup first (for SQLite, copy the database file).
"""

import argparse
import asyncio
import sys

from backend.config import DATABASE_URL
from backend.database import SessionLocal
from backend.models import (
    ApprovalAuditLog, ChatMessage, ChatReadMarker, ImageAnnotation, Notification, PhotoSKULink,
    SellerMessage, StoreNote, StoreSKUApproval, StoreVisit, VisitPhoto, VisitSection,
    VisitSKUAction, VisitSKUCountEvent, WorkItem,
)

# Children before parents
ACTIVITY = [
    ("Chat de rutas", ChatMessage),
    ("Marcas de leído del chat", ChatReadMarker),
    ("Marcas en fotos", ImageAnnotation),
    ("SKUs en fotos", PhotoSKULink),
    ("Mensajes al distribuidor", SellerMessage),
    ("Conteos (historial)", VisitSKUCountEvent),
    ("Conteos de cajas por SKU", VisitSKUAction),
    ("Tareas de visita", WorkItem),
    ("Secciones (encargados)", VisitSection),
    ("Notificaciones", Notification),
    ("Fotos", VisitPhoto),
    ("Visitas", StoreVisit),
]


def main():
    parser = argparse.ArgumentParser(description="Borra la actividad de prueba antes de empezar.")
    parser.add_argument("--yes", action="store_true", help="borrar de verdad (sin esto solo muestra los números)")
    parser.add_argument("--notes", action="store_true", help="también borrar las Notas de Oficina Central")
    parser.add_argument("--approvals", action="store_true", help="también borrar los SKUs aprobados por tienda")
    args = parser.parse_args()

    tables = list(ACTIVITY)
    if args.notes:
        tables.append(("Notas de Oficina Central", StoreNote))
    if args.approvals:
        tables += [("Historial de aprobaciones", ApprovalAuditLog), ("SKUs aprobados por tienda", StoreSKUApproval)]

    db = SessionLocal()
    print(f"Base de datos: {DATABASE_URL.split('@')[-1]}\n")
    counts = [(label, model, db.query(model).count()) for label, model in tables]
    for label, _, n in counts:
        print(f"  {label:<32} {n:>7}")
    files = [p for (p,) in db.query(VisitPhoto.file_path).all()] + \
            [p for (p,) in db.query(ImageAnnotation.preview_path).filter(ImageAnnotation.preview_path.isnot(None)).all()]
    print(f"  {'Archivos de fotos':<32} {len(files):>7}")
    print("\nSe conservan: usuarios, tiendas, SKUs, rutas, distribuidores"
          + ("" if args.approvals else ", SKUs aprobados") + ("" if args.notes else ", notas de oficina") + ".")

    if not args.yes:
        print("\nNo se borró nada. Para borrar, repita con --yes (haga una copia de la base de datos antes).")
        return
    if input("\nEscriba BORRAR para confirmar: ").strip() != "BORRAR":
        print("Cancelado.")
        sys.exit(1)

    for label, model, _ in counts:
        db.query(model).delete(synchronize_session=False)
    db.commit()
    db.close()

    from backend.storage import storage

    async def remove_files():
        removed = 0
        for path in files:
            try:
                if await storage.delete(path.rsplit("/", 1)[-1]):
                    removed += 1
            except Exception:
                pass
        return removed

    removed = asyncio.run(remove_files())
    print(f"\nListo. Actividad borrada; {removed} archivo(s) de fotos eliminados.")


if __name__ == "__main__":
    main()
