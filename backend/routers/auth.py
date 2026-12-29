"""Authentication endpoints."""

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from ..config import IS_PRODUCTION, TOKEN_EXPIRY_SECONDS
from ..database import get_db
from ..models import User
from ..schemas import LoginRequest, PasswordChange, TokenResponse, UserCreate, UserOut
from ..auth import (
    KNOWN_DEFAULT_PASSWORDS, MIN_PASSWORD_LENGTH, SESSION_COOKIE,
    hash_password, verify_password, needs_rehash, create_token, get_current_user, require_admin,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _is_https(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    return proto.split(",")[0].strip() == "https"


def set_session_cookie(response: Response, request: Request, token: str):
    """Photos are loaded by <img> tags, which can't send the login header, so the same login
    also goes in a cookie that only the browser can read and only /uploads receives."""
    response.set_cookie(
        SESSION_COOKIE, token, max_age=TOKEN_EXPIRY_SECONDS, path="/uploads",
        httponly=True, samesite="lax", secure=_is_https(request),
    )


@router.post("/login", response_model=TokenResponse)
def login(req: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == req.username).first()
    if not user or not verify_password(req.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Usuario o contraseña incorrectos")
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cuenta desactivada")
    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(req.password)
    if IS_PRODUCTION and req.password in KNOWN_DEFAULT_PASSWORDS:
        user.must_change_password = True
    db.commit()
    token = create_token(user.id, user.role)
    set_session_cookie(response, request, token)
    return TokenResponse(
        access_token=token,
        user_id=user.id,
        role=user.role,
        full_name=user.full_name,
        must_change_password=bool(user.must_change_password),
    )


@router.post("/session")
def refresh_session_cookie(request: Request, response: Response, current_user: User = Depends(get_current_user)):
    """Sets the photo cookie for a browser that logged in before the cookie existed."""
    set_session_cookie(response, request, request.headers["authorization"].split(" ", 1)[1])
    return {"must_change_password": bool(current_user.must_change_password)}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(SESSION_COOKIE, path="/uploads")
    return {"detail": "ok"}


@router.post("/change-password")
def change_password(req: PasswordChange, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    if not verify_password(req.current_password, current_user.password_hash):
        raise HTTPException(status_code=400, detail="La contraseña actual no es correcta")
    new = req.new_password
    if len(new) < MIN_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail=f"La nueva contraseña debe tener al menos {MIN_PASSWORD_LENGTH} caracteres")
    if new == req.current_password:
        raise HTTPException(status_code=400, detail="La nueva contraseña debe ser distinta a la actual")
    if new.lower() in KNOWN_DEFAULT_PASSWORDS or new.lower() == current_user.username.lower():
        raise HTTPException(status_code=400, detail="Esa contraseña es muy fácil de adivinar; escoja otra")
    current_user.password_hash = hash_password(new)
    current_user.must_change_password = False
    db.commit()
    return {"detail": "Contraseña actualizada"}


@router.get("/me", response_model=UserOut)
def get_me(current_user: User = Depends(get_current_user)):
    return current_user


@router.post("/register", response_model=UserOut)
def register(req: UserCreate, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    existing = db.query(User).filter(User.username == req.username).first()
    if existing:
        raise HTTPException(status_code=400, detail="Username already exists")
    user = User(
        username=req.username,
        password_hash=hash_password(req.password),
        full_name=req.full_name,
        role=req.role,
        region=req.region,
        must_change_password=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user
