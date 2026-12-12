# PyInstaller recipe for Socrates.exe. Run through desktop/build.py, which builds the interface first.
# Output: desktop/dist/Socrates/ (Socrates.exe plus its _internal folder).
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).parent  # noqa: F821 (SPECPATH is defined by PyInstaller)
DESKTOP = ROOT / "desktop"
ICON = ROOT / "frontend" / "public" / "icon.ico"

datas = [(str(ROOT / "frontend" / "dist"), "frontend/dist")]
for package in ("reportlab", "docx", "webview", "certifi", "ziamath", "ziafont", "latex2mathml"):
    datas += collect_data_files(package)

hiddenimports = (
    collect_submodules("app")  # the backend, imported by name at runtime
    + collect_submodules("uvicorn")  # uvicorn picks its loop and protocol modules by name
    + ["webview.platforms.edgechromium", "webview.platforms.winforms"]
)

a = Analysis(
    [str(DESKTOP / "socrates_desktop.py")],
    pathex=[str(ROOT / "backend")],
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "pytest", "IPython", "matplotlib", "pandas", "scipy", "notebook", "jupyter"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Socrates",
    icon=str(ICON),
    version=str(DESKTOP / "version_info.txt"),
    console=False,  # a window app: no black console box
    upx=False,
)

coll = COLLECT(exe, a.binaries, a.datas, name="Socrates", upx=False)
