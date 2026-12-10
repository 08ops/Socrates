import os
import tempfile
from pathlib import Path

import pymupdf
import pytest

# Point Socrates at a throwaway data folder *before* the app is imported.
_TMP = tempfile.mkdtemp(prefix="socrates-test-")
os.environ["SOCRATES_DATA_DIR"] = _TMP
os.environ["GEMINI_API_KEY"] = ""
os.environ["GROQ_API_KEY"] = ""
# Nothing listens here, so a real Ollama on this computer never affects the tests.
os.environ["OLLAMA_URL"] = "http://127.0.0.1:9"
# ...and neither does a model downloaded on it.
os.environ["OLLAMA_MODELS"] = str(Path(_TMP) / "ollama-models")


def make_pdf(path: Path, pages: int = 8, toc: bool = True) -> Path:
    doc = pymupdf.open()
    for i in range(pages):
        page = doc.new_page()
        page.insert_text((72, 72), f"Page {i + 1}: photosynthesis converts light energy into chemical energy.", fontsize=11)
        page.draw_rect(pymupdf.Rect(100, 200, 300, 350), color=(0, 0, 1), fill=(0.8, 0.9, 1))
    if toc:
        doc.set_toc([[1, "Chapter 1", 1], [2, "Section 1.1", 2], [2, "Section 1.2", 3], [1, "Chapter 2", 5]])
    doc.set_metadata({"title": "Biology Basics"})
    doc.save(path)
    return path


@pytest.fixture
def sample_pdf(tmp_path):
    return make_pdf(tmp_path / "bio.pdf")


@pytest.fixture
def client():
    from fastapi.testclient import TestClient

    from app.main import app

    return TestClient(app)
