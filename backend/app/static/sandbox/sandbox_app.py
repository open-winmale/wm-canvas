from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response

from app.config import SANDBOX_STATIC_DIR

BASE_DIR = SANDBOX_STATIC_DIR.resolve()

CSP_VALUE = (
    "default-src 'none'; "
    "script-src 'self' 'unsafe-inline'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "font-src 'self' data:; "
    "connect-src 'none'; "
    "media-src 'self' data: blob:; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "form-action 'none'; "
    "frame-ancestors http://localhost:5188 http://127.0.0.1:5188 http://localhost:8000 http://127.0.0.1:8000 http://localhost:4173 http://localhost:* http://127.0.0.1:*"
)


def create_sandbox_app() -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def security_headers(request, call_next):
        resp: Response = await call_next(request)
        resp.headers["Content-Security-Policy"] = CSP_VALUE
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["Referrer-Policy"] = "no-referrer"
        resp.headers["Cross-Origin-Resource-Policy"] = "cross-origin"
        resp.headers["Access-Control-Allow-Origin"] = "*"
        if request.url.path.startswith("/vendor/"):
            resp.headers["Cache-Control"] = "public, max-age=86400"
        else:
            resp.headers["Cache-Control"] = "no-cache"
        return resp

    @app.get("/health")
    def health():
        return {"ok": True, "service": "sandbox"}

    @app.get("/{full_path:path}")
    def serve_static(full_path: str):
        rel = full_path.lstrip("/") or "runner.html"
        target = (BASE_DIR / rel).resolve()
        if BASE_DIR not in target.parents and target != BASE_DIR:
            raise HTTPException(status_code=403, detail="forbidden")
        if not target.is_file():
            raise HTTPException(status_code=404, detail="not found")
        media_type = None
        if target.suffix == ".html":
            media_type = "text/html; charset=utf-8"
        elif target.suffix == ".js":
            media_type = "application/javascript; charset=utf-8"
        return FileResponse(target, media_type=media_type)

    return app
