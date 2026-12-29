"""Application configuration from environment variables."""

import os
from pathlib import Path

# Base directory (backend folder)
BASE_DIR = Path(__file__).resolve().parent

# Project root (parent of backend)
PROJECT_ROOT = BASE_DIR.parent

# Database
# For SQLite (development): sqlite:///./ito.db
# For PostgreSQL (production): postgresql://user:pass@host:5432/dbname
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    f"sqlite:///{BASE_DIR / 'ito.db'}"
)

# Handle Railway's postgres:// vs postgresql:// issue
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

# Environment: "production" turns on the strict checks (secret key required, no demo
# accounts). A Postgres database also counts as production unless APP_ENV says otherwise.
APP_ENV = os.getenv("APP_ENV", "").strip().lower() or (
    "production" if DATABASE_URL.startswith("postgresql") else "development")
IS_PRODUCTION = APP_ENV == "production"

# Security
# The key that signs logins. Anyone who knows it can log in as any user, so it must be
# secret and random. Production refuses to start without one; on a development machine a
# random key is created once and kept in backend/.secret_key (not committed).
_KNOWN_DEFAULT_KEYS = {"", "dev-secret-change-in-production", "your-secret-key-here",
                       "<generate-a-random-string-here>"}


def _load_secret_key() -> str:
    key = os.getenv("SECRET_KEY", "").strip()
    if key and key not in _KNOWN_DEFAULT_KEYS:
        if IS_PRODUCTION and len(key) < 32:
            raise RuntimeError("SECRET_KEY must be at least 32 characters in production.")
        return key
    if IS_PRODUCTION:
        raise RuntimeError(
            "SECRET_KEY is not set (or is a known example value). Set a random one, e.g. "
            "python -c \"import secrets; print(secrets.token_urlsafe(48))\"")
    import secrets
    path = BASE_DIR / ".secret_key"
    try:
        key = path.read_text().strip()
    except OSError:
        key = ""
    if len(key) < 32:
        key = secrets.token_urlsafe(48)
        path.write_text(key)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    return key


SECRET_KEY = _load_secret_key()
TOKEN_EXPIRY_SECONDS = int(os.getenv("TOKEN_EXPIRY_SECONDS", "86400"))  # 24 hours

# File uploads (in project root, not backend folder)
UPLOAD_DIR = os.getenv("UPLOAD_DIR", str(PROJECT_ROOT / "uploads"))
MAX_UPLOAD_BYTES = int(float(os.getenv("MAX_UPLOAD_MB", "15")) * 1024 * 1024)

# First admin for an empty production database (demo accounts are never created there).
ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "").strip()
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "")

# Ensure upload directory exists
os.makedirs(UPLOAD_DIR, exist_ok=True)
