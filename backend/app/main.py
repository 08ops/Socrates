from __future__ import annotations

import mimetypes

# Windows' registry often maps .mjs to text/plain, which browsers refuse to run as a module
# (this breaks the PDF.js worker). Register the correct types before serving static files.
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("application/manifest+json", ".webmanifest")

import time  # noqa: E402

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

from .config import FRONTEND_DIST, IMAGES_DIR
from .db import init_db
from .routers import ai, books, folders, highlights, notebooks, progress, search, settings, study, study_course

app = FastAPI(title="Socrates", version="0.1.0")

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
app.include_router(settings.router)
app.include_router(study.router)
app.include_router(study_course.router)
app.include_router(progress.router)
app.include_router(folders.router)
app.include_router(search.router)
app.mount("/api/images", StaticFiles(directory=IMAGES_DIR), name="images")


@app.get("/api/health")
def health() -> dict:
    return {"ok": True}


# When Socrates runs as a desktop app (start.py --app), the launcher stops the server a while after
# the window closes. Open pages ping every minute; this tracks the last request from a page.
_last_seen = {"t": time.monotonic()}


@app.middleware("http")
async def note_activity(request: Request, call_next):
    if request.url.path != "/api/idle":
        _last_seen["t"] = time.monotonic()
    return await call_next(request)


@app.get("/api/idle")
def idle() -> dict:
    """Seconds since any page last talked to the server (this check itself doesn't count)."""
    return {"idle_seconds": round(time.monotonic() - _last_seen["t"], 1)}


if (FRONTEND_DIST / "index.html").exists():
    app.mount("/", StaticFiles(directory=FRONTEND_DIST, html=True), name="ui")
else:

    @app.get("/", response_class=HTMLResponse)
    def no_ui() -> str:
        return (
            "<h2>Socrates API is running.</h2><p>The UI has not been built yet. "
            "Run <code>python start.py</code> (it builds the UI) or <code>npm run dev</code> in "
            "<code>frontend/</code>.</p>"
        )
