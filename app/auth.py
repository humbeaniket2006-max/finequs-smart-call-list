"""Single-PIN auth with a signed, httpOnly session cookie.

- PIN is compared in constant time.
- Failed attempts are rate limited per IP (in memory; fine for one instance).
- require_session protects every data endpoint.
"""
import hmac
import time
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from pydantic import BaseModel, Field

from app.config import Settings, get_settings

COOKIE_NAME = "fq_session"
MAX_FAILED = 5
WINDOW_SECONDS = 300

router = APIRouter(prefix="/api", tags=["auth"])
_failed: dict[str, deque] = defaultdict(deque)


class LoginBody(BaseModel):
    pin: str = Field(min_length=1, max_length=64)


def _serializer(settings: Settings) -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.SESSION_SECRET, salt="fq-session")


def _client_ip(request: Request) -> str:
    # Render sits behind a proxy; take the first forwarded hop if present.
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _prune(ip: str) -> deque:
    q = _failed[ip]
    cutoff = time.monotonic() - WINDOW_SECONDS
    while q and q[0] < cutoff:
        q.popleft()
    return q


def reset_rate_limits() -> None:
    _failed.clear()


def has_valid_session(request: Request, settings: Settings) -> bool:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return False
    try:
        data = _serializer(settings).loads(token, max_age=settings.SESSION_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return False
    return data == {"ok": True}


def require_session(request: Request, settings: Settings = Depends(get_settings)) -> None:
    if not has_valid_session(request, settings):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response, settings: Settings = Depends(get_settings)):
    ip = _client_ip(request)
    q = _prune(ip)
    if len(q) >= MAX_FAILED:
        raise HTTPException(status_code=429, detail="Too many attempts. Try again in a few minutes.")

    if not hmac.compare_digest(body.pin.encode(), settings.APP_PIN.encode()):
        q.append(time.monotonic())
        raise HTTPException(status_code=401, detail="Wrong PIN")

    q.clear()
    token = _serializer(settings).dumps({"ok": True})
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=settings.SESSION_MAX_AGE_SECONDS,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )
    return {"ok": True}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"ok": True}
