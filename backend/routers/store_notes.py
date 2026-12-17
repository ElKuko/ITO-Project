"""Notas de Oficina Central: store-specific messages from admins to merchandisers.

Admins create (draft), publish, edit and delete notes per store. Merchandisers see the
store's published notes, read-only, on the visit's Secciones screen until deleted."""

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from ..auth import get_current_user, require_admin
from ..database import get_db
from ..models import Store, StoreNote, User

router = APIRouter(prefix="/api/store-notes", tags=["store-notes"])

MAX_LEN = 2000


class NoteIn(BaseModel):
    store_id: int | None = None
    text: str
    publish: bool = False


def _iso(dt):
    return dt.isoformat() + "Z" if dt else None


def _out(n: StoreNote) -> dict:
    return {
        "id": n.id,
        "store_id": n.store_id,
        "text": n.text,
        "status": "publicada" if n.published_at else "borrador",
        "author": n.author.full_name if n.author else None,
        "created_at": _iso(n.created_at),
        "published_at": _iso(n.published_at),
        "updated_at": _iso(n.updated_at),
        "updated_by": n.editor.full_name if n.editor else None,
    }


def _clean(text: str) -> str:
    text = (text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Escriba el mensaje.")
    if len(text) > MAX_LEN:
        raise HTTPException(status_code=400, detail=f"El mensaje es muy largo (máximo {MAX_LEN} caracteres).")
    return text


def _get(db: Session, note_id: int) -> StoreNote:
    n = db.query(StoreNote).options(joinedload(StoreNote.author), joinedload(StoreNote.editor)).filter(
        StoreNote.id == note_id, StoreNote.deleted_at.is_(None)).first()
    if not n:
        raise HTTPException(status_code=404, detail="La nota no existe o fue borrada.")
    return n


@router.get("/")
def list_notes(store_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """A store's notes, newest first. Merchandisers: published only. Admins: drafts too."""
    q = db.query(StoreNote).options(joinedload(StoreNote.author), joinedload(StoreNote.editor)).filter(
        StoreNote.store_id == store_id, StoreNote.deleted_at.is_(None))
    if user.role != "admin":
        q = q.filter(StoreNote.published_at.isnot(None))
    notes = q.all()
    # Drafts first (they need action), then published by publication date, newest first
    notes.sort(key=lambda n: (n.published_at is not None, -(n.published_at or n.created_at).timestamp()))
    return [_out(n) for n in notes]


@router.get("/summary")
def notes_summary(db: Session = Depends(get_db), _=Depends(require_admin)):
    """Per store: number of published notes and drafts (stores with none are omitted)."""
    rows = db.query(
        StoreNote.store_id,
        func.count(StoreNote.published_at),
        func.count(StoreNote.id),
    ).filter(StoreNote.deleted_at.is_(None)).group_by(StoreNote.store_id).all()
    return {str(sid): {"publicadas": pub, "borradores": total - pub} for sid, pub, total in rows}


@router.post("/")
def create_note(req: NoteIn, db: Session = Depends(get_db), user: User = Depends(require_admin)):
    if not req.store_id or not db.query(Store).filter(Store.id == req.store_id).first():
        raise HTTPException(status_code=404, detail="Tienda no encontrada.")
    now = datetime.utcnow()
    n = StoreNote(store_id=req.store_id, text=_clean(req.text), author_id=user.id, created_at=now,
                  published_at=now if req.publish else None)
    db.add(n)
    db.commit()
    return _out(_get(db, n.id))


@router.put("/{note_id}")
def edit_note(note_id: int, req: NoteIn, db: Session = Depends(get_db), user: User = Depends(require_admin)):
    """Change the text. publish=true also publishes a draft (a published note stays published)."""
    n = _get(db, note_id)
    text = _clean(req.text)
    if text != n.text:
        n.text = text
        n.updated_at, n.updated_by = datetime.utcnow(), user.id
    if req.publish and not n.published_at:
        n.published_at = datetime.utcnow()
    db.commit()
    return _out(_get(db, note_id))


@router.post("/{note_id}/publish")
def publish_note(note_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    n = _get(db, note_id)
    if not n.published_at:
        n.published_at = datetime.utcnow()
        db.commit()
    return _out(_get(db, note_id))


@router.delete("/{note_id}")
def delete_note(note_id: int, db: Session = Depends(get_db), user: User = Depends(require_admin)):
    n = _get(db, note_id)
    n.deleted_at, n.deleted_by = datetime.utcnow(), user.id
    db.commit()
    return {"detail": "Nota borrada"}
