"""Simple JWT-based authentication with role-based access."""

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.orm import Session

from .config import SECRET_KEY, TOKEN_EXPIRY_SECONDS
from .database import get_db
from .models import User

TOKEN_EXPIRY = TOKEN_EXPIRY_SECONDS

security = HTTPBearer(auto_error=False)


# Passwords are stored with scrypt: salted and deliberately slow, so a leaked database can't be
# cracked quickly. Format: scrypt$N$r$p$<salt>$<hash> (base64). Older accounts still have an
# unsalted SHA-256 hash; it is accepted once and replaced at that user's next login.
SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 14, 8, 1

# Passwords the app itself has shipped with. In production a login with one of them must
# choose a new password before doing anything else.
KNOWN_DEFAULT_PASSWORDS = {"admin123", "merch123", "temp123"}
MIN_PASSWORD_LENGTH = 8

# Cookie that lets the browser load photos (<img> can't send the login header).
SESSION_COOKIE = "ito_session"


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=32)
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, hashed: str) -> bool:
    if not hashed:
        return False
    if hashed.startswith("scrypt$"):
        try:
            _, n, r, p, salt, digest = hashed.split("$")
            calc = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt),
                                  n=int(n), r=int(r), p=int(p), dklen=len(base64.b64decode(digest)))
            return hmac.compare_digest(calc, base64.b64decode(digest))
        except (ValueError, TypeError):
            return False
    legacy = hashlib.sha256(password.encode()).hexdigest()
    return hmac.compare_digest(legacy, hashed)


def needs_rehash(hashed: str) -> bool:
    return not (hashed or "").startswith(f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}$")


def create_token(user_id: int, role: str) -> str:
    payload = {
        "user_id": user_id,
        "role": role,
        "exp": int(time.time()) + TOKEN_EXPIRY,
    }
    payload_json = json.dumps(payload, sort_keys=True)
    signature = hmac.new(
        SECRET_KEY.encode(), payload_json.encode(), hashlib.sha256
    ).hexdigest()
    token_data = base64.urlsafe_b64encode(payload_json.encode()).decode()
    return f"{token_data}.{signature}"


def decode_token(token: str) -> Optional[dict]:
    try:
        parts = token.split(".")
        if len(parts) != 2:
            return None
        payload_json = base64.urlsafe_b64decode(parts[0]).decode()
        expected_sig = hmac.new(
            SECRET_KEY.encode(), payload_json.encode(), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(expected_sig, parts[1]):
            return None
        payload = json.loads(payload_json)
        if payload.get("exp", 0) < time.time():
            return None
        return payload
    except Exception:
        return None


def user_from_token(db: Session, token: Optional[str]) -> Optional[User]:
    payload = decode_token(token) if token else None
    if payload is None:
        return None
    user = db.query(User).filter(User.id == payload.get("user_id")).first()
    if user is None or not user.is_active:
        return None
    return user


# Endpoints a user who must change their password can still call.
PASSWORD_CHANGE_ALLOWED = ("/api/auth/me", "/api/auth/change-password", "/api/auth/session",
                           "/api/auth/logout")
PASSWORD_CHANGE_REQUIRED = "password_change_required"


def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    db: Session = Depends(get_db),
) -> User:
    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    if decode_token(credentials.credentials) is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")
    user = user_from_token(db, credentials.credentials)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")
    if user.must_change_password and request.url.path not in PASSWORD_CHANGE_ALLOWED:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=PASSWORD_CHANGE_REQUIRED)
    return user


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
    return current_user


def require_manager(current_user: User = Depends(get_current_user)) -> User:
    """Admins and supervisors (the office), not merchandisers."""
    if current_user.role not in ("admin", "supervisor"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin/supervisor access required")
    return current_user
