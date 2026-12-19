"""Single-PIN auth with a signed, httpOnly session cookie.

- PIN is compared in constant time.
- Failed attempts are rate limited per IP, with a global cap across all IPs
  (in memory; fine for one instance).
- require_session protects every data endpoint.
"""
import hmac
import time
from collections import defaultdict, deque
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from pydantic import BaseModel, Field

from app.config import Settings, get_settings

COOKIE_NAME = "fq_session"
MAX_FAILED = 5  # per IP
MAX_FAILED_GLOBAL = 30  # all IPs together, so rotating IPs does not give unlimited guesses
WINDOW_SECONDS = 300

router = APIRouter(prefix="/api", tags=["auth"])
_failed: dict[str, deque] = defaultdict(deque)
_failed_global: deque = deque()

SettingsDep = Annotated[Settings, Depends(get_settings)]


class LoginBody(BaseModel):
    pin: str = Field(min_length=1, max_length=64)


def _serializer(settings: Settings) -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.SESSION_SECRET, salt="fq-session")


def _client_ip(request: Request) -> str:
    # Use the rightmost entry: the proxy in front of us appends it. Everything to
    # its left is sent by the client and can be faked. If the header is repeated,
    # the last one holds the proxy's entry.
    headers = request.headers.getlist("x-forwarded-for")
    if headers:
        ip = headers[-1].split(",")[-1].strip()
        if ip:
            return ip
    return request.client.host if request.client else "unknown"


def _prune(q: deque) -> deque:
    """Drop attempts older than the window."""
    cutoff = time.monotonic() - WINDOW_SECONDS
    while q and q[0] < cutoff:
        q.popleft()
    return q


def reset_rate_limits() -> None:
    _failed.clear()
    _failed_global.clear()


def has_valid_session(request: Request, settings: Settings) -> bool:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return False
    try:
        data = _serializer(settings).loads(token, max_age=settings.SESSION_MAX_AGE_SECONDS)
    except (BadSignature, SignatureExpired):
        return False
    return data == {"ok": True}


def require_session(request: Request, settings: SettingsDep) -> None:
    if not has_valid_session(request, settings):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response, settings: SettingsDep):
    too_many = HTTPException(status_code=429, detail="Too many attempts. Try again in a few minutes.")
    # Global cap first, so a blocked request never adds a new IP to _failed.
    if len(_prune(_failed_global)) >= MAX_FAILED_GLOBAL:
        raise too_many
    q = _prune(_failed[_client_ip(request)])
    if len(q) >= MAX_FAILED:
        raise too_many

    if not hmac.compare_digest(body.pin.encode(), settings.APP_PIN.encode()):
        now = time.monotonic()
        q.append(now)
        _failed_global.append(now)
        raise HTTPException(status_code=401, detail="Wrong PIN")

    q.clear()  # the global count is kept on purpose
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
