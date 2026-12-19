"""FastAPI entry point.

Feature routers (leads, calls, ai, queue) get added under app/routers and
must be included with dependencies=[Depends(require_session)].
"""
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.responses import FileResponse, RedirectResponse

from app.auth import has_valid_session, require_session
from app.auth import router as auth_router
from app.config import Settings, get_settings

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


def create_app() -> FastAPI:
    get_settings()  # fail fast if env is incomplete

    app = FastAPI(title="Finequs Smart Call List", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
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

    app.include_router(auth_router)

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.get("/api/me", dependencies=[Depends(require_session)])
    def me():
        return {"authenticated": True}

    # Protected feature routers go here, e.g.:
    # app.include_router(leads_router, dependencies=[Depends(require_session)])

    @app.get("/login")
    def login_page():
        return FileResponse(STATIC_DIR / "login.html")

    @app.get("/")
    def index(request: Request, settings: Settings = Depends(get_settings)):
        if not has_valid_session(request, settings):
            return RedirectResponse("/login", status_code=303)
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/static/{name}")
    def static_file(name: str):
        # Only serve plain filenames from static/, no path traversal.
        path = (STATIC_DIR / name).resolve()
        if path.parent != STATIC_DIR or not path.is_file():
            return RedirectResponse("/", status_code=303)
        return FileResponse(path)

    return app


app = create_app()
