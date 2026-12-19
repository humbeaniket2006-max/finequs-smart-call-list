"""FastAPI entry point.

Feature routers (leads, calls, ai, queue) get added under app/routers and
must be included with dependencies=[Depends(require_session)].
"""
import logging
import re
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse

from app.auth import SettingsDep, has_valid_session, require_session
from app.auth import router as auth_router
from app.config import get_settings
from app.routers.ai import router as ai_router
from app.routers.calls import router as calls_router
from app.routers.leads import router as leads_router
from app.routers.queue import router as queue_router

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
STATIC_NAME = re.compile(r"[A-Za-z0-9._-]{1,100}")

logger = logging.getLogger("uvicorn.error")


def create_app() -> FastAPI:
    get_settings()  # fail fast if env is incomplete

    app = FastAPI(title="Finequs Smart Call List", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        try:
            response = await call_next(request)
        except Exception:
            # Without this, unhandled errors are answered outside this middleware
            # and miss the headers below. Details go to the server log only.
            logger.exception("Unhandled error")
            response = JSONResponse({"detail": "Internal server error"}, status_code=500)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
        )
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError):
        # FastAPI's default repeats the rejected input, which could be a PIN or notes.
        return JSONResponse({"detail": "Invalid request"}, status_code=422)

    app.include_router(auth_router)

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.get("/api/me", dependencies=[Depends(require_session)])
    def me():
        return {"authenticated": True}

    # Protected feature routers
    app.include_router(leads_router, dependencies=[Depends(require_session)])
    app.include_router(calls_router, dependencies=[Depends(require_session)])
    app.include_router(ai_router, dependencies=[Depends(require_session)])
    app.include_router(queue_router, dependencies=[Depends(require_session)])

    @app.get("/login")
    def login_page():
        return FileResponse(STATIC_DIR / "login.html")

    @app.get("/")
    def index(request: Request, settings: SettingsDep):
        if not has_valid_session(request, settings):
            return RedirectResponse("/login", status_code=303)
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/favicon.ico")
    def favicon():
        # Browsers ask for this path by themselves. An SVG is fine if it has the right type.
        return FileResponse(STATIC_DIR / "favicon.svg", media_type="image/svg+xml")

    @app.get("/static/fonts/{name}")
    def font_file(name: str):
        return plain_file(STATIC_DIR / "fonts", name)

    @app.get("/static/{name}")
    def static_file(name: str):
        return plain_file(STATIC_DIR, name)

    def plain_file(folder: Path, name: str):
        # Only serve plain filenames from this folder, no path traversal.
        # fullmatch also rejects a trailing newline, which "$" would allow.
        if not STATIC_NAME.fullmatch(name):
            raise HTTPException(status_code=404, detail="Not found")
        path = (folder / name).resolve()
        if path.parent != folder or not path.is_file():
            return RedirectResponse("/", status_code=303)
        return FileResponse(path)

    return app


app = create_app()
