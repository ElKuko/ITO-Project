"""Server side of the phone's offline outbox.

The phone saves every change of a visit in an outbox and sends them in order once it has
signal. Two things make that safe:

1. No duplicates. Each change carries an X-Client-Op-Id header. The first successful answer
   is saved (ClientOp); if the same change arrives again (the answer was lost when the
   signal dropped, so the phone retried), the saved answer is returned and nothing is
   applied a second time.
2. Real times. A change sent later carries the time it happened on the phone. It is used
   when it is believable (see client_time); otherwise the server's time is used.
"""

import json
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response

OP_ID = re.compile(r"^[A-Za-z0-9-]{8,64}$")
HEADER = "x-client-op-id"

# A phone's clock can be a little off; a time further in the future than this is not believed.
MAX_CLOCK_AHEAD = timedelta(minutes=5)
# How long a change can wait on the phone and still keep its own time.
MAX_OFFLINE_AGE = timedelta(hours=36)


def parse_client_time(value) -> Optional[datetime]:
    """ISO 8601 (with Z or offset) or milliseconds since epoch → naive UTC datetime."""
    if value in (None, ""):
        return None
    try:
        if isinstance(value, (int, float)) or str(value).isdigit():
            return datetime.utcfromtimestamp(int(value) / 1000)
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
        return dt
    except (ValueError, OverflowError, OSError, TypeError):
        return None


def client_time(value, earliest: Optional[datetime] = None) -> Optional[datetime]:
    """The phone's time for an event, if believable: not in the future, not older than
    MAX_OFFLINE_AGE, and not before `earliest` (e.g. a photo can't predate its visit).
    None means: use the server's time."""
    dt = parse_client_time(value)
    if dt is None:
        return None
    now = datetime.utcnow()
    if dt > now + MAX_CLOCK_AHEAD or dt < now - MAX_OFFLINE_AGE:
        return None
    if earliest is not None and dt < earliest - MAX_CLOCK_AHEAD:
        return None
    return min(dt, now)


class ClientOpMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        op_id = request.headers.get(HEADER)
        if not op_id or request.method not in ("POST", "PUT", "DELETE"):
            return await call_next(request)
        if not OP_ID.match(op_id):
            return Response('{"detail":"X-Client-Op-Id inválido"}', status_code=400, media_type="application/json")

        from .auth import decode_token
        from .database import SessionLocal
        from .models import ClientOp

        auth = request.headers.get("authorization", "")
        payload = decode_token(auth.split(" ", 1)[1]) if auth.lower().startswith("bearer ") else None
        if payload is None:
            return await call_next(request)  # the endpoint answers 401
        user_id = payload.get("user_id")

        db = SessionLocal()
        try:
            done = db.query(ClientOp).filter_by(op_id=op_id, user_id=user_id).first()
            if done is not None:
                return Response(done.response or "null", status_code=done.status_code,
                                media_type="application/json", headers={"X-Client-Op-Replayed": "1"})
        finally:
            db.close()

        response = await call_next(request)
        if response.status_code >= 300:
            return response
        body = b"".join([chunk async for chunk in response.body_iterator])
        db = SessionLocal()
        try:
            db.add(ClientOp(op_id=op_id, user_id=user_id, method=request.method,
                            path=request.url.path[:300], status_code=response.status_code,
                            response=body.decode("utf-8", "replace")))
            db.commit()
        except Exception:
            db.rollback()  # a concurrent copy already saved it
        finally:
            db.close()
        headers = {k: v for k, v in response.headers.items() if k.lower() != "content-length"}
        return Response(body, status_code=response.status_code, headers=headers,
                        media_type=response.media_type)
