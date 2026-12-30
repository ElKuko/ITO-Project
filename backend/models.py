"""SQLAlchemy ORM models for the Ito merchandising app."""

import datetime

from sqlalchemy import (
    Column, Integer, String, Float, Text, Date, DateTime, Boolean, ForeignKey, UniqueConstraint
)
from sqlalchemy.orm import relationship

from .database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(50), unique=True, nullable=False, index=True)
    password_hash = Column(String(128), nullable=False)
    full_name = Column(String(100), nullable=False)
    role = Column(String(20), nullable=False, default="merchandiser")  # merchandiser | supervisor | admin
    region = Column(String(100), nullable=True)
    is_active = Column(Boolean, default=True)
    # Set when an admin gives the user a temporary password: they must choose their own
    # before using the app.
    must_change_password = Column(Boolean, default=False)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

    visits = relationship("StoreVisit", back_populates="user")
    route = relationship("Route", back_populates="merchandiser", uselist=False)


class Route(Base):
    """A weekly route assigned to a merchandiser."""
    __tablename__ = "routes"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False, unique=True)  # e.g., "Norte", "Sur", "Metro"
    merchandiser_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)
    # For days that alternate weekly ("Martes A" / "Martes B"): the Monday of an "A" week
    alt_week_anchor = Column(Date, nullable=True)

    merchandiser = relationship("User", back_populates="route")
    stops = relationship("RouteStop", back_populates="route", cascade="all, delete-orphan")


class Store(Base):
    __tablename__ = "stores"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(200), nullable=False)
    chain = Column(String(100), nullable=True)  # e.g., "Pueblo", "Econo", "Selectos"
    pueblo = Column(String(100), nullable=True)  # Town: Vega Baja, Arecibo, etc.
    region = Column(String(100), nullable=False)  # Broader region: Norte, Sur, Metro
    address = Column(Text, nullable=True)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    notes = Column(Text, nullable=True)  # Admin notes about the store
    # Store ID from the "Productos por Tienda" sheet (e.g. "barceloneta-econo"), used to match files
    code = Column(String(100), nullable=True, index=True)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

    approvals = relationship("StoreSKUApproval", back_populates="store")
    visits = relationship("StoreVisit", back_populates="store")
    route_stops = relationship("RouteStop", back_populates="store")


class SKU(Base):
    __tablename__ = "skus"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(200), nullable=False)
    brand = Column(String(100), nullable=False)
    category = Column(String(100), nullable=True)
    # Store section: produce | provisiones | congelados
    section = Column(String(50), nullable=True, index=True)
    barcode = Column(String(50), nullable=True, unique=True)  # UPC
    # Product code from the "Productos por Tienda" sheet (P01…), the key used to match files
    code = Column(String(20), nullable=True, index=True)
    # Distributor (BHI) identifiers, shown in seller messages
    bhi_vendor_id = Column(String(20), nullable=True)
    bhi_item_id = Column(String(20), nullable=True)
    image_url = Column(String(500), nullable=True)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

    approvals = relationship("StoreSKUApproval", back_populates="sku")


class StoreSKUApproval(Base):
    """Approved SKUs for a store (maintained quarterly by merchandisers)."""
    __tablename__ = "store_sku_approvals"

    id = Column(Integer, primary_key=True, index=True)
    store_id = Column(Integer, ForeignKey("stores.id"), nullable=False)
    sku_id = Column(Integer, ForeignKey("skus.id"), nullable=False)
    quarter = Column(String(10), nullable=False)  # e.g. "2026-Q1"
    approved_at = Column(DateTime, default=datetime.datetime.utcnow)
    approved_by = Column(Integer, ForeignKey("users.id"), nullable=True)

    store = relationship("Store", back_populates="approvals")
    sku = relationship("SKU", back_populates="approvals")


class ApprovalAuditLog(Base):
    """Audit trail for changes to store SKU approvals."""
    __tablename__ = "approval_audit_log"

    id = Column(Integer, primary_key=True, index=True)
    store_id = Column(Integer, ForeignKey("stores.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    action = Column(String(20), nullable=False)  # added | removed
    sku_id = Column(Integer, ForeignKey("skus.id"), nullable=False)
    quarter = Column(String(10), nullable=False)
    timestamp = Column(DateTime, default=datetime.datetime.utcnow)

    store = relationship("Store")
    user = relationship("User")
    sku = relationship("SKU")


class StoreVisit(Base):
    """A single store visit by a merchandiser."""
    __tablename__ = "store_visits"

    id = Column(Integer, primary_key=True, index=True)
    store_id = Column(Integer, ForeignKey("stores.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)

    # Timestamps
    start_time = Column(DateTime, nullable=False, default=datetime.datetime.utcnow)
    end_time = Column(DateTime, nullable=True)
    # The visit was started on the phone without signal and reached the server later
    started_offline = Column(Boolean, default=False)

    # GPS from arrival
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    gps_accuracy = Column(Float, nullable=True)  # meters

    # Condition checks (legacy - single values for whole visit)
    prices_on_gondola = Column(Boolean, nullable=True)  # Estan todos los precios?
    pop_material_present = Column(Boolean, nullable=True)  # Esta todo el material PoP?
    product_presentable = Column(Boolean, nullable=True)  # Esta limpio y presentable?
    gondola_space_gained = Column(Boolean, nullable=True)  # Lograste coger mas espacio en la gondola?
    condition_notes = Column(Text, nullable=True)  # Optional notes if any "No"

    # Condition checks per section (JSON)
    # Format: {"produce": {"prices": true, "pop": true, "presentable": true, "notes": ""}, ...}
    section_conditions = Column(Text, nullable=True)

    notes = Column(Text, nullable=True)
    status = Column(String(20), default="submitted")  # in_progress (draft) | submitted | reviewed
    # Seller communication after submission: none (nothing to order) | pending | done.
    # A submitted visit is "finalizada" once this is none or done.
    communication_status = Column(String(20), nullable=True)
    finalized_at = Column(DateTime, nullable=True)
    flags = Column(Text, nullable=True)  # JSON: missing photos, GPS issues, etc.

    store = relationship("Store", back_populates="visits")
    user = relationship("User", back_populates="visits")
    sku_actions = relationship("VisitSKUAction", back_populates="visit", cascade="all, delete-orphan")
    photos = relationship("VisitPhoto", back_populates="visit", cascade="all, delete-orphan")
    work_items = relationship("WorkItem", back_populates="visit", cascade="all, delete-orphan")


class WorkItem(Base):
    """A photo-based work unit within a segment during a visit."""
    __tablename__ = "work_items"

    id = Column(Integer, primary_key=True, index=True)
    visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=False)
    segment = Column(String(30), nullable=False, index=True)  # produce | provisiones | congelados

    # Photos
    before_photo_id = Column(Integer, ForeignKey("visit_photos.id"), nullable=True)
    after_photo_id = Column(Integer, ForeignKey("visit_photos.id"), nullable=True)

    # Status: created | in_progress | completed
    status = Column(String(20), nullable=False, default="created")

    # Condition checks (yes/no questions per work item)
    prices_on_gondola = Column(Boolean, nullable=True)
    pop_material_present = Column(Boolean, nullable=True)
    product_presentable = Column(Boolean, nullable=True)
    gondola_space_gained = Column(Boolean, nullable=True)
    condition_notes = Column(Text, nullable=True)

    created_at = Column(DateTime, default=datetime.datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.datetime.utcnow, onupdate=datetime.datetime.utcnow)

    visit = relationship("StoreVisit", back_populates="work_items")
    before_photo = relationship("VisitPhoto", foreign_keys=[before_photo_id])
    after_photo = relationship("VisitPhoto", foreign_keys=[after_photo_id])
    sku_actions = relationship("VisitSKUAction", back_populates="work_item", cascade="all, delete-orphan")


class VisitSKUAction(Base):
    """Status/action for each approved SKU within a work item."""
    __tablename__ = "visit_sku_actions"

    id = Column(Integer, primary_key=True, index=True)
    visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=False)
    work_item_id = Column(Integer, ForeignKey("work_items.id"), nullable=True)  # New: link to work item
    sku_id = Column(Integer, ForeignKey("skus.id"), nullable=False)

    # Per-SKU box report (segment-level reporting, no work item)
    segment = Column(String(30), nullable=True, index=True)
    cajas_puestas = Column(Integer, nullable=True)  # Boxes moved from store inventory to the shelf
    cajas_faltaron = Column(Integer, nullable=True)  # "Cajas para ordenar": fit on the shelf but no inventory
    # Approved for the store, but the store isn't buying it: no photos or counts needed
    no_se_compra = Column(Boolean, nullable=True)
    # The store carries it but there's no inventory, so it isn't in any photo:
    # no photos needed, 0 cajas puestas and at least 1 caja para ordenar
    agotado = Column(Boolean, nullable=True)
    # Optional: boxes of the SKU in the store's inventory (null = not counted)
    inventario = Column(Integer, nullable=True)
    inventario_at = Column(DateTime, nullable=True)  # UTC, last time inventario was entered/changed
    cajas_puestas_at = Column(DateTime, nullable=True)  # UTC, last time cajas_puestas was entered/changed
    cajas_faltaron_at = Column(DateTime, nullable=True)  # UTC, last time cajas_faltaron was entered/changed
    updated_at = Column(DateTime, nullable=True)  # UTC, last change to either count
    # Snapshot at the time of the visit so later catalog/approval changes don't rewrite history
    store_id = Column(Integer, ForeignKey("stores.id"), nullable=True, index=True)
    sku_name = Column(String(200), nullable=True)
    sku_code = Column(String(50), nullable=True)

    # Legacy field (for backwards compatibility)
    action_type = Column(String(30), nullable=True)

    # New fields for redesigned workflow
    estado_gondola = Column(String(20), nullable=True)  # llena | semi | agotada
    trabajo = Column(String(20), nullable=True)  # organice | rellene | ordene

    # Ordené-specific fields
    orden_cantidad_cajas = Column(Integer, nullable=True)  # Number of boxes ordered
    orden_fecha_llegada = Column(DateTime, nullable=True)  # Expected arrival date

    facings_count = Column(Integer, nullable=True)  # Optional quantity
    notes = Column(Text, nullable=True)

    visit = relationship("StoreVisit", back_populates="sku_actions")
    work_item = relationship("WorkItem", back_populates="sku_actions")
    sku = relationship("SKU")


class VisitSKUCountEvent(Base):
    """Append-only history of every change to a box count (entry, edit, or removal)."""
    __tablename__ = "visit_sku_count_events"

    id = Column(Integer, primary_key=True, index=True)
    visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=False, index=True)
    store_id = Column(Integer, ForeignKey("stores.id"), nullable=False)
    segment = Column(String(30), nullable=False)
    sku_id = Column(Integer, ForeignKey("skus.id"), nullable=False, index=True)
    field = Column(String(20), nullable=False)  # cajas_puestas | cajas_faltaron
    old_value = Column(Integer, nullable=True)  # null = not entered before
    new_value = Column(Integer, nullable=True)  # null = entry removed
    changed_by = Column(Integer, ForeignKey("users.id"), nullable=False)
    changed_at = Column(DateTime, nullable=False, default=datetime.datetime.utcnow)
    after_submission = Column(Boolean, nullable=False, default=False)  # admin correction

    user = relationship("User")


class VisitPhoto(Base):
    """Photos captured during a store visit."""
    __tablename__ = "visit_photos"

    id = Column(Integer, primary_key=True, index=True)
    visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=False)

    # Photo type: arrival_proof | gondola_before | gondola_after | work_item_before | work_item_after | sku_photo
    photo_type = Column(String(30), nullable=False, default="shelf")
    file_path = Column(String(500), nullable=False)

    # Segment this photo belongs to (for new workflow)
    segment = Column(String(30), nullable=True, index=True)  # produce | provisiones | congelados

    # Gondola grouping - links before/after photos for the same gondola
    # Client generates a UUID when taking before photo, reuses for after photo
    gondola_group_id = Column(String(36), nullable=True, index=True)

    # Metadata captured at photo time
    captured_at = Column(DateTime, default=datetime.datetime.utcnow)
    # When the image file itself was created, as reported by the phone (camera shots are
    # brand new; an older value means the picture came from the photo library)
    file_modified_at = Column(DateTime, nullable=True)
    # When the server received it (captured_at is when it was taken; they differ for photos
    # taken without signal and uploaded later)
    received_at = Column(DateTime, nullable=True, default=datetime.datetime.utcnow)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    gps_accuracy = Column(Float, nullable=True)

    # CV processing
    cv_processed = Column(Boolean, default=False)
    cv_results = Column(Text, nullable=True)  # JSON string

    visit = relationship("StoreVisit", back_populates="photos")
    sku_links = relationship("PhotoSKULink", back_populates="photo", cascade="all, delete-orphan")


class PhotoSKULink(Base):
    """Links photos to the SKUs they represent (for gondola before/after photos)."""
    __tablename__ = "photo_sku_links"

    id = Column(Integer, primary_key=True, index=True)
    photo_id = Column(Integer, ForeignKey("visit_photos.id"), nullable=False)
    sku_id = Column(Integer, ForeignKey("skus.id"), nullable=False)

    photo = relationship("VisitPhoto", back_populates="sku_links")
    sku = relationship("SKU")


class RouteStop(Base):
    """A store stop within a weekly route."""
    __tablename__ = "route_stops"

    id = Column(Integer, primary_key=True, index=True)
    route_id = Column(Integer, ForeignKey("routes.id"), nullable=False)
    store_id = Column(Integer, ForeignKey("stores.id"), nullable=False)
    day = Column(String(20), nullable=False)  # Lunes, Martes, Miércoles, Jueves, Viernes
    visit_order = Column(Integer, nullable=False)  # Order to visit on that day

    route = relationship("Route", back_populates="stops")
    store = relationship("Store", back_populates="route_stops")


class Notification(Base):
    """Real-time notifications for visit events."""
    __tablename__ = "notifications"

    id = Column(Integer, primary_key=True, index=True)

    # Event type: visit_completed | photos_submitted | visit_started | issue_flagged
    event_type = Column(String(30), nullable=False)

    # Route association (for filtering by route panel)
    route_id = Column(Integer, ForeignKey("routes.id"), nullable=True)
    route_name = Column(String(100), nullable=True)  # Denormalized for quick display

    # Visit reference
    visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=False)

    # Store info (denormalized for quick display)
    store_id = Column(Integer, ForeignKey("stores.id"), nullable=False)
    store_name = Column(String(200), nullable=False)

    # Merchandiser info (denormalized)
    merchandiser_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    merchandiser_name = Column(String(100), nullable=False)

    # Summary data (JSON string)
    # e.g., {"photo_groups_complete": 5, "photo_groups_total": 5, "sku_actions": 12}
    summary_data = Column(Text, nullable=True)

    # Timestamps
    event_time = Column(DateTime, nullable=False)  # When the event occurred
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

    # Notification states
    is_read = Column(Boolean, default=False)  # Has been seen
    read_at = Column(DateTime, nullable=True)
    is_acknowledged = Column(Boolean, default=False)  # Admin marked as reviewed
    acknowledged_at = Column(DateTime, nullable=True)
    acknowledged_by = Column(Integer, ForeignKey("users.id"), nullable=True)

    # Relationships
    route = relationship("Route")
    visit = relationship("StoreVisit")
    store = relationship("Store")
    merchandiser = relationship("User", foreign_keys=[merchandiser_id])
    acknowledger = relationship("User", foreign_keys=[acknowledged_by])


class ChatMessage(Base):
    """Route chat messages between admin and merchandiser."""
    __tablename__ = "chat_messages"

    id = Column(Integer, primary_key=True, index=True)
    route_id = Column(Integer, ForeignKey("routes.id"), nullable=False, index=True)
    sender_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)

    # Message type: TEXT | TAGGED_REFERENCE
    message_type = Column(String(30), nullable=False, default="TEXT")
    text = Column(Text, nullable=False)

    # Tagged reference fields (nullable, used when message_type is TAGGED_REFERENCE)
    ref_visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=True)
    ref_store_id = Column(Integer, ForeignKey("stores.id"), nullable=True)
    ref_store_name = Column(String(200), nullable=True)
    ref_photo_id = Column(Integer, ForeignKey("visit_photos.id"), nullable=True)
    ref_photo_type = Column(String(30), nullable=True)  # BEFORE | AFTER
    ref_gondola_group_id = Column(String(36), nullable=True)
    ref_photo_url = Column(String(500), nullable=True)  # thumbnail URL
    ref_captured_at = Column(DateTime, nullable=True)

    # Annotation reference (for ANNOTATED_REFERENCE messages)
    ref_annotation_id = Column(Integer, ForeignKey("image_annotations.id"), nullable=True)
    ref_annotation_preview_url = Column(String(500), nullable=True)

    # Timestamps
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

    # Read status (for the recipient)
    is_read = Column(Boolean, default=False)
    read_at = Column(DateTime, nullable=True)

    # Relationships
    route = relationship("Route")
    sender = relationship("User", foreign_keys=[sender_user_id])
    ref_visit = relationship("StoreVisit")
    ref_store = relationship("Store")
    ref_photo = relationship("VisitPhoto")
    ref_annotation = relationship("ImageAnnotation")


class ImageAnnotation(Base):
    """Annotations drawn on visit photos (non-destructive overlay)."""
    __tablename__ = "image_annotations"

    id = Column(Integer, primary_key=True, index=True)

    # Reference to original photo
    photo_id = Column(Integer, ForeignKey("visit_photos.id"), nullable=False, index=True)
    visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=False, index=True)

    # Photo context
    photo_type = Column(String(30), nullable=False)  # BEFORE | AFTER
    gondola_group_id = Column(String(36), nullable=True)

    # Annotation data (JSON array of drawing objects)
    # Format: [{"type": "circle", "x": 100, "y": 200, "radius": 50, "color": "#ff0000", "strokeWidth": 3}, ...]
    annotation_data = Column(Text, nullable=False)

    # Flattened preview image (original + annotations merged)
    preview_path = Column(String(500), nullable=True)

    # Creator
    created_by = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

    # Relationships
    photo = relationship("VisitPhoto")
    visit = relationship("StoreVisit")
    creator = relationship("User")


class Seller(Base):
    """Who receives replenishment requests: one row per distributor (Ballester Hermanos, Inc,
    Mendez & Co), created automatically. The merchandiser picks the actual
    contact in WhatsApp/SMS, so no phone is needed."""
    __tablename__ = "sellers"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    phone = Column(String(30), nullable=True)  # for reference: messages open without a recipient
    distributor = Column(String(100), nullable=True)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)


class SellerMessage(Base):
    """The replenishment request generated for one seller on a submitted visit, kept exactly
    as generated, with when it was opened and the evidence that it was sent. seller_id is
    null for SKUs whose distributor couldn't be determined (no evidence needed; flagged for admins)."""
    __tablename__ = "seller_messages"

    id = Column(Integer, primary_key=True, index=True)
    visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=False, index=True)
    seller_id = Column(Integer, ForeignKey("sellers.id"), nullable=True)
    seller_name = Column(String(100), nullable=True)
    seller_phone = Column(String(30), nullable=True)
    distributor = Column(String(100), nullable=True)
    items = Column(Text, nullable=False)  # JSON: [{sku_id, sku_code, sku_name, segment, cajas}]
    total_cajas = Column(Integer, nullable=False)
    message_text = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)
    opened_at = Column(DateTime, nullable=True)
    opened_channel = Column(String(20), nullable=True)  # whatsapp | sms | copy
    evidence_photo_id = Column(Integer, ForeignKey("visit_photos.id"), nullable=True)
    evidence_at = Column(DateTime, nullable=True)
    # Follow-up after the visit (optional): evidence of the distributor's reply
    response_photo_id = Column(Integer, ForeignKey("visit_photos.id"), nullable=True)
    response_at = Column(DateTime, nullable=True)

    evidence_photo = relationship("VisitPhoto", foreign_keys=[evidence_photo_id])
    response_photo = relationship("VisitPhoto", foreign_keys=[response_photo_id])


class RouteMember(Base):
    """Users in a route's chat besides its assigned merchandiser (other merchandisers,
    supervisors). Admins and supervisors can see every route's chat anyway."""
    __tablename__ = "route_members"
    __table_args__ = (UniqueConstraint("route_id", "user_id", name="uq_route_member"),)

    id = Column(Integer, primary_key=True, index=True)
    route_id = Column(Integer, ForeignKey("routes.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)

    user = relationship("User")


class ChatReadMarker(Base):
    """Per-user read position in a route chat (for unread counts)."""
    __tablename__ = "chat_read_markers"
    __table_args__ = (UniqueConstraint("route_id", "user_id", name="uq_chat_read_marker"),)

    id = Column(Integer, primary_key=True, index=True)
    route_id = Column(Integer, ForeignKey("routes.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    last_read_message_id = Column(Integer, nullable=False, default=0)


class VisitSection(Base):
    """Per-section answers of a visit (e.g. who is in charge of the area)."""
    __tablename__ = "visit_sections"
    __table_args__ = (UniqueConstraint("visit_id", "segment", name="uq_visit_section"),)

    id = Column(Integer, primary_key=True, index=True)
    visit_id = Column(Integer, ForeignKey("store_visits.id"), nullable=False, index=True)
    segment = Column(String(30), nullable=False)  # produce | provisiones | congelados
    encargado = Column(String(120), nullable=True)  # full name, "Nombre Apellido"
    encargado_nombre = Column(String(60), nullable=True)
    encargado_apellido = Column(String(60), nullable=True)
    updated_at = Column(DateTime, nullable=True)


class StoreNote(Base):
    """A store-specific instruction from Central Office, shown to merchandisers on the
    visit's Secciones screen while it's published. Drafts are only seen by admins;
    deleting sets deleted_at (kept for history, never shown again)."""
    __tablename__ = "store_notes"

    id = Column(Integer, primary_key=True, index=True)
    store_id = Column(Integer, ForeignKey("stores.id"), nullable=False, index=True)
    text = Column(Text, nullable=False)
    author_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)
    published_at = Column(DateTime, nullable=True)  # null = borrador
    updated_at = Column(DateTime, nullable=True)
    updated_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    deleted_at = Column(DateTime, nullable=True)
    deleted_by = Column(Integer, ForeignKey("users.id"), nullable=True)

    store = relationship("Store")
    author = relationship("User", foreign_keys=[author_id])
    editor = relationship("User", foreign_keys=[updated_by])


class DataUpdate(Base):
    """One-time data changes applied at startup (e.g. a new route sheet), so each runs once."""
    __tablename__ = "data_updates"

    name = Column(String(100), primary_key=True)
    applied_at = Column(DateTime, default=datetime.datetime.utcnow)


class ClientOp(Base):
    """A change sent by the phone's outbox, identified by the id the phone gave it.
    A retried send (signal lost before the answer arrived) gets the saved answer back
    instead of being applied twice."""
    __tablename__ = "client_ops"

    op_id = Column(String(64), primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), primary_key=True)
    method = Column(String(10), nullable=False)
    path = Column(String(300), nullable=False)
    status_code = Column(Integer, nullable=False)
    response = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)
