"""Build the Socrates desktop app and its installer.

    python desktop/build.py                  build everything: desktop/dist/Socrates-Setup-<version>.exe
                                             and desktop/dist/Socrates-<version>-portable.zip
    python desktop/build.py --no-installer   just desktop/dist/Socrates/Socrates.exe (run it in place)
    python desktop/build.py --python backend/.venv/Scripts/python.exe
                                             build with an environment that already has desktop/requirements.txt

Needs Node.js (for the interface) and Inno Setup 6's ISCC.exe for the installer: from an Inno Setup install,
from the ISCC environment variable, or unpacked from the Tools.InnoSetup NuGet package into
desktop/tools/innosetup. The version is VERSION in desktop/socrates_desktop.py.
"""
from __future__ import annotations

import argparse
import zipfile
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

DESKTOP = Path(__file__).resolve().parent
ROOT = DESKTOP.parent
FRONTEND = ROOT / "frontend"
VENV = DESKTOP / ".venv"
VENV_PY = VENV / "Scripts" / "python.exe"
DIST = DESKTOP / "dist"
LEGAL_DOCS = ("LICENSE", "PRIVACY.md", "TERMS.md", "THIRD_PARTY_NOTICES.md")  # shipped in the app, shown in Settings > About


def step(text: str) -> None:
    print(f"\n== {text}", flush=True)


def run(cmd: list[str], cwd: Path) -> None:
    print("  $ " + " ".join(cmd), flush=True)
    subprocess.run(cmd, cwd=cwd, check=True, shell=(os.name == "nt" and cmd[0] == "npm"))


def version() -> str:
    m = re.search(r'^VERSION = "(\d+\.\d+\.\d+)"', (DESKTOP / "socrates_desktop.py").read_text(encoding="utf-8"), re.M)
    if not m:
        sys.exit('VERSION = "x.y.z" not found in desktop/socrates_desktop.py')
    return m.group(1)


def sync_version_info(v: str) -> None:
    """Put the version into the .exe's Windows details."""
    path = DESKTOP / "version_info.txt"
    nums = ", ".join(v.split(".") + ["0"])
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"filevers=\([^)]*\)", f"filevers=({nums})", text)
    text = re.sub(r"prodvers=\([^)]*\)", f"prodvers=({nums})", text)
    text = re.sub(r'(StringStruct\("(?:File|Product)Version", ")[^"]*(")', rf"\g<1>{v}\g<2>", text)
    path.write_text(text, encoding="utf-8")


def make_zip(folder: Path, out: Path) -> None:
    """The app folder as a zip: unzip anywhere and run Socrates.exe (no installer needed)."""
    out.unlink(missing_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for f in sorted(folder.rglob("*")):
            if f.is_file():
                z.write(f, Path("Socrates") / f.relative_to(folder))


def iscc() -> Path | None:
    candidates = [
        os.environ.get("ISCC"),
        DESKTOP / "tools" / "innosetup" / "ISCC.exe",
        Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Inno Setup 6" / "ISCC.exe",
        Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Inno Setup 6" / "ISCC.exe",
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Inno Setup 6" / "ISCC.exe",
    ]
    return next((Path(c) for c in candidates if c and Path(c).is_file()), None)


def main() -> None:
    ap = argparse.ArgumentParser(description="Build the Socrates desktop app")
    ap.add_argument("--no-installer", action="store_true", help="stop after Socrates.exe")
    ap.add_argument("--skip-ui", action="store_true", help="use the interface already in frontend/dist")
    ap.add_argument("--python", type=Path, help="a Python that already has desktop/requirements.txt (skips desktop/.venv)")
    args = ap.parse_args()
    if os.name != "nt":
        sys.exit("The desktop app is built on Windows.")
    v = version()
    started = time.time()

    if not args.skip_ui:
        step("Building the interface")
        if not (FRONTEND / "node_modules").exists():
            run(["npm", "install"], FRONTEND)
        run(["npm", "run", "build"], FRONTEND)
    if not (FRONTEND / "dist" / "index.html").exists():
        sys.exit("frontend/dist is missing: build the interface first.")

    python = args.python.resolve() if args.python else VENV_PY
    if not args.python:
        step("Preparing the build environment")
        if not VENV_PY.exists():
            run([sys.executable, "-m", "venv", str(VENV)], DESKTOP)
        run([str(VENV_PY), "-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", "requirements.txt"], DESKTOP)

    step(f"Packaging Socrates {v}")
    sync_version_info(v)
    shutil.rmtree(DIST / "Socrates", ignore_errors=True)
    run([str(python), "-m", "PyInstaller", "socrates.spec", "--noconfirm", "--clean", "--distpath", str(DIST), "--workpath", str(DESKTOP / "build")], DESKTOP)
    exe = DIST / "Socrates" / "Socrates.exe"
    size = sum(f.stat().st_size for f in (DIST / "Socrates").rglob("*") if f.is_file())
    print(f"  {exe} ({size / 1e6:.0f} MB with its files)")

    step("Adding the privacy policy, terms and licences")
    run([str(python), str(DESKTOP / "notices.py"), str(DIST / "Socrates")], ROOT)
    docs = DIST / "Socrates" / "_internal" / "docs"
    docs.mkdir(exist_ok=True)
    for name in LEGAL_DOCS:
        shutil.copy2(ROOT / name, docs / name)

    step("Making the portable zip")
    portable = DIST / f"Socrates-{v}-portable.zip"
    make_zip(DIST / "Socrates", portable)
    print(f"  {portable} ({portable.stat().st_size / 1e6:.0f} MB)")

    if not args.no_installer:
        step("Making the installer")
        compiler = iscc()
        if not compiler:
            sys.exit("ISCC.exe (Inno Setup 6) not found. Install Inno Setup, set ISCC, or unpack it into desktop/tools/innosetup.")
        run([str(compiler), "/Q", f"/DAppVersion={v}", "installer.iss"], DESKTOP)
        setup = DIST / f"Socrates-Setup-{v}.exe"
        print(f"  {setup} ({setup.stat().st_size / 1e6:.0f} MB)")

    print(f"\nDone in {time.time() - started:.0f}s.")


if __name__ == "__main__":
    main()
