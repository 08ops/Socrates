from __future__ import annotations

import mimetypes

# Windows' registry often maps .mjs to text/plain, which browsers refuse to run as a module
# (this breaks the PDF.js worker). Register the correct types before serving static files.
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("application/manifest+json", ".webmanifest")

import os  # noqa: E402
import time  # noqa: E402
from contextlib import asynccontextmanager  # noqa: E402

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .config import DATA_DIR, FRONTEND_DIST, IMAGES_DIR
from .db import init_db
from .routers import ai, books, docs, drafts, feedback, folders, formulas, highlight_summary, highlights, note_pages, notebooks, offline, phone, plan, processes, progress, questions, search, settings, study, study_course, updates
from .services import phone as phone_access


@asynccontextmanager
async def lifespan(_app: FastAPI):
    phone_access.start_if_enabled()  # if it was left on
    yield
    phone_access.stop()


app = FastAPI(title="Socrates", version="0.1.0", lifespan=lifespan)

# The Vite dev server (npm run dev) runs on another port during development.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)

init_db()

app.include_router(books.router)
app.include_router(ai.router)
app.include_router(highlights.router)
app.include_router(notebooks.router)
app.include_router(note_pages.router)
app.include_router(settings.router)
app.include_router(updates.router)
app.include_router(study.router)
app.include_router(study_course.router)
app.include_router(questions.router)
app.include_router(formulas.router)
app.include_router(highlight_summary.router)
app.include_router(processes.router)
app.include_router(progress.router)
app.include_router(plan.router)
app.include_router(folders.router)
app.include_router(search.router)
app.include_router(feedback.router)
app.include_router(docs.router)
app.include_router(drafts.router)
app.include_router(phone.router)
app.include_router(offline.router)
app.mount("/api/images", StaticFiles(directory=IMAGES_DIR), name="images")


STARTED = time.time()


@app.get("/api/health")
def health() -> dict:
    """start.py compares `started` with the code's age to restart a server that is running old code."""
    return {"ok": True, "pid": os.getpid(), "started": STARTED}


# When Socrates runs as a desktop app (start.py --app), the launcher stops the server a while after
# the window closes. Open pages ping every minute; this tracks the last request from a page.
_last_seen = {"t": time.monotonic()}


@app.middleware("http")
async def note_activity(request: Request, call_next):
    if request.url.path != "/api/idle":
        _last_seen["t"] = time.monotonic()
    return await call_next(request)


# Requests on the phone ports (services/phone.py) come from the network: only paired phones get in, and never to
# what changes the computer itself (phone access, opening its folders, installing updates).
OPEN_TO_PHONES = {"/pair", "/api/phone/pair", "/phone/certificate", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png", "/manifest.webmanifest", "/favicon.ico", "/favicon.svg"}
COMPUTER_ONLY = ("/api/phone", "/api/settings/open", "/api/updates")


@app.middleware("http")
async def phone_guard(request: Request, call_next):
    server = request.scope.get("server")
    if not server or server[1] not in phone_access.PORTS:
        return await call_next(request)
    path = request.url.path
    if path in OPEN_TO_PHONES:
        return await call_next(request)
    if not phone_access.allowed(request.cookies.get(phone_access.COOKIE)):
        return JSONResponse({"detail": "Pair this phone first."}, 401) if path.startswith("/api/") else RedirectResponse("/pair", 303)
    if path.startswith(COMPUTER_ONLY) and not (path.startswith("/api/updates") and request.method == "GET"):
        return JSONResponse({"detail": "Only on the computer."}, 403)
    return await call_next(request)



@app.get("/api/idle")
def idle() -> dict:
    """Seconds since any page last talked to the server (this check itself doesn't count)."""
    return {"idle_seconds": round(time.monotonic() - _last_seen["t"], 1)}


ERROR_LOG = DATA_DIR / "socrates-errors.log"
ERROR_LOG_MAX = 512 * 1024


class PageError(BaseModel):
    message: str
    stack: str = ""
    url: str = ""


@app.post("/api/client-error")
def client_error(e: PageError) -> dict:
    """Errors in the page, written to data/socrates-errors.log so a blank screen can be explained."""
    if ERROR_LOG.exists() and ERROR_LOG.stat().st_size > ERROR_LOG_MAX:
        ERROR_LOG.write_text(ERROR_LOG.read_text(encoding="utf-8", errors="replace")[-ERROR_LOG_MAX // 2 :], encoding="utf-8")
    with ERROR_LOG.open("a", encoding="utf-8") as f:
        f.write(f"--- {time.strftime('%Y-%m-%d %H:%M:%S')} {e.url[:300]}\n{e.message[:2000]}\n{e.stack[:6000]}\n\n")
    print(f"Page error: {e.message[:300]}")
    return {"ok": True}


class UI(StaticFiles):
    """The built UI. The page itself is checked for a newer version on every load, so an updated app
    never runs from an old cached copy (whose script files a rebuild has deleted). The scripts and
    styles have their content's hash in their names, so those can be kept for good."""

    async def get_response(self, path: str, scope):  # type: ignore[override]
        response = await super().get_response(path, scope)
        immutable = path.replace("\\", "/").startswith("assets/") and response.status_code == 200  # Windows paths use \
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable" if immutable else "no-cache"
        return response


if (FRONTEND_DIST / "index.html").exists():
    app.mount("/", UI(directory=FRONTEND_DIST, html=True), name="ui")
else:

    @app.get("/", response_class=HTMLResponse)
    def no_ui() -> str:
        return (
            "<h2>Socrates API is running.</h2><p>The UI has not been built yet. "
            "Run <code>python start.py</code> (it builds the UI) or <code>npm run dev</code> in "
            "<code>frontend/</code>.</p>"
        )
