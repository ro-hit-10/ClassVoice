"""ClassVoice API server (FastAPI). Serves the API, the demo portal and the web app."""

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import db, sync
from .agent.service import init_agent
from .config import settings
from .features import router as features_router
from .portal import router as portal_router
from .repo import AppError
from .routes import router as api_router

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("classvoice")
PUBLIC = Path(settings.public_dir).resolve()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if settings.redirect_target:
        # Redirect mode: this instance only forwards visitors to the app's new address.
        log.info("%s redirect mode: every request goes to %s", settings.app_name, settings.redirect_target)
        yield
        return
    await db.init_database()
    await init_agent()
    worker = asyncio.create_task(sync.run_worker()) if settings.portal_auto_sync else None
    log.info("%s running on port %s", settings.app_name, settings.port)
    log.info("  assistant: %s", f"{settings.llm_provider} / {settings.model_name}" if settings.assistant_ready else "key not set (GEMINI_API_KEY)")
    log.info("  voice:     %s", "Sarvam AI" if settings.sarvam_enabled else "key not set -> browser speech")
    yield
    if worker:
        worker.cancel()
    await db.pool.close()


app = FastAPI(title=settings.app_name, lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")


@app.exception_handler(AppError)
async def app_error(_request: Request, exc: AppError):
    return JSONResponse({"error": exc.message, "code": exc.code}, status_code=exc.status)


@app.exception_handler(Exception)
async def unexpected_error(request: Request, exc: Exception):
    log.exception("unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse({"error": "Something went wrong, please try again", "code": "internal_error"}, status_code=500)


@app.middleware("http")
async def headers(request: Request, call_next):
    if settings.redirect_target and request.url.path != "/healthz":
        # 307 keeps the method and body; temporary, so browsers don't cache it forever.
        query = f"?{request.url.query}" if request.url.query else ""
        return RedirectResponse(f"{settings.redirect_target}{request.url.path}{query}", status_code=307)
    response = await call_next(request)
    response.headers["Permissions-Policy"] = "microphone=(self)"
    # App files: always revalidate (cheap 304 when unchanged), so a new release never
    # mixes old and new scripts. Offline use is handled by the service worker.
    if not request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.get("/healthz")
async def healthz():
    return {"ok": True}


app.include_router(api_router, prefix="/api")
app.include_router(features_router, prefix="/api")

if settings.demo_portal_enabled:
    app.include_router(portal_router, prefix="/portal/api")

    @app.get("/portal", include_in_schema=False)
    async def portal_page():
        return FileResponse(PUBLIC / "portal" / "index.html")

app.mount("/", StaticFiles(directory=PUBLIC, html=True), name="web")
