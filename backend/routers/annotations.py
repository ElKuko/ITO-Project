"""Annotation router for image markup on visit photos."""

import os
import uuid
import json
import base64
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..database import get_db
from ..files import check_image_bytes
from ..models import ImageAnnotation, VisitPhoto, StoreVisit, User
from ..schemas import AnnotationCreate, AnnotationOut
from ..storage import storage
from .auth import get_current_user
from .chat import can_read_visit

router = APIRouter(prefix="/api/annotations", tags=["annotations"])


def _readable_visit(db: Session, visit_id: int, user: User) -> StoreVisit:
    """The visit, if this user may see it (404 otherwise, so ids can't be probed)."""
    visit = db.query(StoreVisit).filter(StoreVisit.id == visit_id).first()
    if not visit or not can_read_visit(db, user, visit):
        raise HTTPException(status_code=404, detail="Visit not found")
    return visit


@router.post("/", response_model=AnnotationOut)
async def create_annotation(
    data: AnnotationCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Create an annotation on a visit photo."""
    # The photo must belong to the visit, and the user must be allowed to see that visit
    _readable_visit(db, data.visit_id, current_user)
    photo = db.query(VisitPhoto).filter(VisitPhoto.id == data.photo_id,
                                        VisitPhoto.visit_id == data.visit_id).first()
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")

    # Create annotation record
    annotation = ImageAnnotation(
        photo_id=data.photo_id,
        visit_id=data.visit_id,
        photo_type=data.photo_type,
        gondola_group_id=data.gondola_group_id,
        annotation_data=data.annotation_data,
        created_by=current_user.id,
    )
    db.add(annotation)
    db.commit()
    db.refresh(annotation)

    return annotation


@router.post("/{annotation_id}/preview")
async def save_annotation_preview(
    annotation_id: int,
    preview_data: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Save the flattened annotation preview image (base64 encoded)."""
    annotation = db.query(ImageAnnotation).filter(ImageAnnotation.id == annotation_id).first()
    if not annotation:
        raise HTTPException(status_code=404, detail="Annotation not found")
    if annotation.created_by != current_user.id and current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Solo quien hizo la marca puede guardar su imagen")

    # Decode base64 image data
    image_data = preview_data.get("image_data", "")
    if not image_data:
        raise HTTPException(status_code=400, detail="No image data provided")

    # Remove data URL prefix if present
    if "," in image_data:
        image_data = image_data.split(",")[1]

    try:
        image_bytes = base64.b64decode(image_data)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 image data")

    # Only a real image is stored, in the same (private) storage as the photos
    ext, content_type = check_image_bytes(image_bytes)
    filename = f"annotation_{annotation_id}_{uuid.uuid4().hex[:8]}{ext}"
    annotation.preview_path = await storage.upload(image_bytes, filename, content_type)
    db.commit()
    db.refresh(annotation)

    return {"preview_path": annotation.preview_path}


@router.get("/{annotation_id}", response_model=AnnotationOut)
async def get_annotation(
    annotation_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get an annotation by ID."""
    annotation = db.query(ImageAnnotation).filter(ImageAnnotation.id == annotation_id).first()
    if not annotation:
        raise HTTPException(status_code=404, detail="Annotation not found")
    _readable_visit(db, annotation.visit_id, current_user)
    return annotation


@router.get("/photo/{photo_id}", response_model=list[AnnotationOut])
async def get_photo_annotations(
    photo_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get all annotations for a specific photo."""
    photo = db.query(VisitPhoto).filter(VisitPhoto.id == photo_id).first()
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")
    _readable_visit(db, photo.visit_id, current_user)
    annotations = (
        db.query(ImageAnnotation)
        .filter(ImageAnnotation.photo_id == photo_id)
        .order_by(ImageAnnotation.created_at.desc())
        .all()
    )
    return annotations
