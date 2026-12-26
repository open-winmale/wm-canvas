from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.api import agent, agent_mcp, agent_proposals, agent_settings, agent_skills, cards, datasources, pages, settings, templates, winmale_skills
from app.agent.session_manager import get_session_manager
from app.config import FRONTEND_DIST, SANDBOX_ORIGIN, sandbox_host, sandbox_port
from app.db.session import SessionLocal, init_db
from app.services.datasources.base import DataQueryError
from app.services.seed import seed_initial_data
from app.static.sandbox.sandbox_app import create_sandbox_app


class NoSignalServer(uvicorn.Server):
    def install_signal_handlers(self):
        pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    seed_initial_data()
    try:
        from app.services.agent_skills_service import sync_builtin_skills
        from app.services.winmale_skill_service import ensure_master_skill

        db = SessionLocal()
        try:
            sync_builtin_skills(db)
            ensure_master_skill(db)
        finally:
            db.close()
    except Exception:
        pass
    try:
        from app.db.session import SessionLocal
        from app.services.attachment_service import cleanup_orphan_attachments

        db = SessionLocal()
        try:
            cleanup_orphan_attachments(db)
        finally:
            db.close()
    except Exception:
        pass

    sandbox_app = create_sandbox_app()
    config = uvicorn.Config(
        sandbox_app,
        host=sandbox_host(),
        port=sandbox_port(),
        log_level="warning",
        access_log=False,
    )
    server = NoSignalServer(config)
    task = asyncio.create_task(server.serve())
    for _ in range(50):
        if server.started:
            break
        await asyncio.sleep(0.05)

    yield

    await get_session_manager().close_all()
    server.should_exit = True
    try:
        await asyncio.wait_for(task, timeout=5)
    except Exception:
        task.cancel()


app = FastAPI(title="WmCanvas API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5188",
        "http://127.0.0.1:5188",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "http://localhost:4173",
        SANDBOX_ORIGIN,
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(DataQueryError)
async def data_query_error_handler(_request: Request, exc: DataQueryError):
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "detail": {
                "code": exc.code,
                "message": exc.message,
                "hint": exc.hint,
                "retryable": exc.retryable,
            }
        },
    )


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content={"detail": {"code": "VALIDATION_ERROR", "message": "请求参数格式不正确", "errors": jsonable_encoder(exc.errors()[:10])}},
    )


@app.get("/api/health")
def health():
    return {"ok": True, "name": "WmCanvas", "version": "1.0.0"}


app.include_router(pages.router)
app.include_router(cards.router)
app.include_router(templates.router)
app.include_router(datasources.router)
app.include_router(settings.router)
app.include_router(agent_settings.router)
app.include_router(agent.router)
app.include_router(agent_skills.router)
app.include_router(agent_mcp.router)
app.include_router(agent_proposals.router)
app.include_router(winmale_skills.router)


if (FRONTEND_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")


@app.get("/{full_path:path}")
def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        return JSONResponse(status_code=404, content={"detail": {"message": "Not Found"}})
    dist_index = FRONTEND_DIST / "index.html"
    if dist_index.is_file():
        target = (FRONTEND_DIST / full_path).resolve()
        if full_path and FRONTEND_DIST.resolve() in target.parents and target.is_file():
            return FileResponse(target)
        return FileResponse(dist_index)
    return JSONResponse({
        "name": "WmCanvas API",
        "hint": "前端尚未构建；开发模式请访问 http://127.0.0.1:5188，或先运行 pnpm --dir frontend build",
    })
