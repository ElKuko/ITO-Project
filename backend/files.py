"""Photo uploads: what is accepted, and who may see a stored photo.

Accepted: real JPEG, PNG, WebP or HEIC images (recognised by their content, never by the name
or type the phone reports), up to MAX_UPLOAD_BYTES. The stored file's extension comes from the
detected type, so nothing else can be stored, and photos are served with headers that stop a
browser from running anything in them.

Served from /uploads/<name> only to a logged-in user allowed to see the visit the photo belongs
to (admins/supervisors, the visit's merchandiser, members of its route chat). The login comes
from the session cookie set at login (an <img> can't send the Authorization header)."""

import mimetypes
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
from fastapi.responses import Response
from sqlalchemy.orm import Session

from .auth import SESSION_COOKIE, user_from_token
from .config import MAX_UPLOAD_BYTES
from .database import get_db
from .models import ImageAnnotation, StoreVisit

NOT_AN_IMAGE = "El archivo no es una foto (se aceptan JPG, PNG, WebP o HEIC)."
HEIF_BRANDS = {b"heic", b"heix", b"hevc", b"heim", b"heis", b"hevm", b"hevs", b"mif1", b"msf1"}


def sniff_image(data: bytes) -> Optional[tuple]:
    """(extension, content type) of an image, from its first bytes; None if it isn't one."""
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg", "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png", "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp", "image/webp"
    if data[4:8] == b"ftyp" and data[8:12] in HEIF_BRANDS:
        return ".heic", "image/heic"
    return None


async def read_image(file: UploadFile) -> tuple:
    """(bytes, extension, content type) of an uploaded photo; 400/413 if it isn't an
    accepted image or is too big."""
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail=f"La foto es muy grande (máximo {MAX_UPLOAD_BYTES // (1024 * 1024)} MB).")
    kind = sniff_image(data)
    if kind is None:
        raise HTTPException(status_code=400, detail=NOT_AN_IMAGE)
    return data, kind[0], kind[1]


def check_image_bytes(data: bytes, allowed=(".png", ".jpg", ".webp")) -> tuple:
    """Same checks for an image that arrives as base64 (annotation previews)."""
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="La imagen es muy grande.")
    kind = sniff_image(data)
    if kind is None or kind[0] not in allowed:
        raise HTTPException(status_code=400, detail=NOT_AN_IMAGE)
    return kind


# ── Serving ──────────────────────────────────────────────────────────────────

router = APIRouter(tags=["files"])
SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,200}$")
VISIT_FILE = re.compile(r"^(\d+)_")
ANNOTATION_FILE = re.compile(r"^annotation_(\d+)_")
IMAGE_TYPES = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
               ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heif", ".gif": "image/gif"}


def _visit_of_file(db: Session, name: str) -> Optional[StoreVisit]:
    m = ANNOTATION_FILE.match(name)
    if m:
        ann = db.query(ImageAnnotation).filter(ImageAnnotation.id == int(m.group(1))).first()
        return ann and db.query(StoreVisit).filter(StoreVisit.id == ann.visit_id).first()
    m = VISIT_FILE.match(name)
    if m:
        return db.query(StoreVisit).filter(StoreVisit.id == int(m.group(1))).first()
    return None


@router.get("/uploads/{name}")
async def get_upload(name: str, request: Request, db: Session = Depends(get_db)):
    from .routers.chat import can_read_visit
    from .storage import storage

    token = request.cookies.get(SESSION_COOKIE)
    auth = request.headers.get("authorization", "")
    if not token and auth.lower().startswith("bearer "):
        token = auth.split(" ", 1)[1]
    user = user_from_token(db, token)
    if user is None:
        raise HTTPException(status_code=401, detail="Not authenticated")
    if not SAFE_NAME.match(name) or ".." in name:
        raise HTTPException(status_code=404, detail="Not found")
    if user.role not in ("admin", "supervisor"):
        visit = _visit_of_file(db, name)
        if visit is None or not can_read_visit(db, user, visit):
            raise HTTPException(status_code=404, detail="Not found")

    data = await storage.read(name)
    if data is None:
        raise HTTPException(status_code=404, detail="Not found")
    ext = ("." + name.rsplit(".", 1)[-1].lower()) if "." in name else ""
    headers = {
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, max-age=86400",  # names are unique: a photo never changes
    }
    media_type = IMAGE_TYPES.get(ext)
    if media_type is None:
        # Something stored before uploads were checked: download it, never display it.
        media_type = "application/octet-stream"
        headers["Content-Disposition"] = "attachment"
    return Response(content=data, media_type=media_type, headers=headers)
