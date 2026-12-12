"""Build the Microsoft Store package, desktop/dist/Socrates-<version>.msix, from the app desktop/build.py made.

    backend/.venv/Scripts/python.exe desktop/build.py --python backend/.venv/Scripts/python.exe
    backend/.venv/Scripts/python.exe desktop/build_msix.py

The package's identity comes from desktop/msix/identity.json, copied from Partner Center (the app > Product
management > Product identity):

    {"name": "<Package/Identity/Name>", "publisher": "<Package/Identity/Publisher>",
     "publisher_display_name": "<Package/Properties/PublisherDisplayName>", "display_name": "<the reserved name>"}

Without it the package gets a stand-in identity, good for trying it on this computer but refused by the Store.
The Store signs the package itself, so no certificate is needed. Needs the Windows SDK (makeappx, makepri).

    --register   install the unpacked package for this Windows user, to try it (needs Developer Mode on)
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path
from string import Template
from xml.sax.saxutils import escape

DESKTOP = Path(__file__).resolve().parent
DIST = DESKTOP / "dist"
APP = DIST / "Socrates"
MSIX = DESKTOP / "msix"
IDENTITY = MSIX / "identity.json"
KITS = Path(r"C:\Program Files (x86)\Windows Kits\10")
# makeappx refuses a file named [Content_Types].xml (every package has its own). python-docx ships its template
# unzipped as well as default.docx, and only reads default.docx, so the unzipped one stays out.
UNPACKABLE = ("default-docx-template",)
STAND_IN = {
    "name": "Socrates.LocalTest",
    "publisher": "CN=Socrates Local Test",
    "publisher_display_name": "08ops",
    "display_name": "Socrates",
}


def sdk_tool(name: str) -> Path:
    found = sorted((KITS / "bin").glob(f"10.*/x64/{name}"), key=lambda p: tuple(int(x) for x in p.parts[-3].split(".")))
    if not found:
        sys.exit(f"{name} wasn't found. Install the Windows SDK (its MSIX packaging tools).")
    return found[-1]


def version() -> str:
    text = (DESKTOP / "socrates_desktop.py").read_text(encoding="utf-8")
    m = re.search(r'^VERSION = "(\d+)\.(\d+)\.(\d+)"', text, re.MULTILINE)
    if not m:
        sys.exit("VERSION wasn't found in socrates_desktop.py")
    return ".".join(m.groups()) + ".0"  # the Store wants the fourth number to be 0


def identity() -> tuple[dict[str, str], bool]:
    """The identity, and whether it's the real one from Partner Center."""
    if not IDENTITY.exists():
        return dict(STAND_IN), False
    data = json.loads(IDENTITY.read_text(encoding="utf-8"))
    missing = [k for k in STAND_IN if not str(data.get(k, "")).strip()]
    if missing:
        sys.exit(f"{IDENTITY.name} is missing {', '.join(missing)}")
    return {k: str(data[k]).strip() for k in STAND_IN}, True


def run(cmd: list) -> None:
    print("  $", " ".join(f'"{c}"' if " " in str(c) else str(c) for c in cmd))
    subprocess.run([str(c) for c in cmd], check=True)


def stage(folder: Path, ident: dict[str, str], ver: str) -> None:
    """The app, its icons, the filled-in manifest and resources.pri (so Windows finds each icon size)."""
    shutil.rmtree(folder, ignore_errors=True)
    print(f"== Copying the app into {folder.relative_to(DESKTOP)}")
    shutil.copytree(APP, folder, ignore=shutil.ignore_patterns(*UNPACKABLE))
    shutil.copytree(MSIX / "Assets", folder / "Assets")
    values = {k: escape(v, {'"': "&quot;"}) for k, v in ident.items()}
    manifest = Template((MSIX / "AppxManifest.xml").read_text(encoding="utf-8")).substitute(version=ver, **values)
    (folder / "AppxManifest.xml").write_text(manifest, encoding="utf-8")

    print("== Indexing the icons")
    # makepri indexes everything under its folder, so it gets just the icons and the manifest.
    index = DIST / "msix-index"
    shutil.rmtree(index, ignore_errors=True)
    shutil.copytree(folder / "Assets", index / "Assets")
    shutil.copy2(folder / "AppxManifest.xml", index / "AppxManifest.xml")
    makepri = sdk_tool("makepri.exe")
    config = DIST / "priconfig.xml"
    run([makepri, "createconfig", "/cf", config, "/dq", "en-US", "/pv", "10.0.0", "/o"])
    # Without this makepri splits the icons into a resources.scale-*.pri per size, which only bundles use.
    config.write_text(re.sub(r"\s*<packaging>.*?</packaging>", "", config.read_text(encoding="utf-8"), flags=re.S), encoding="utf-8")
    run([makepri, "new", "/pr", index, "/cf", config, "/mn", index / "AppxManifest.xml", "/of", folder / "resources.pri", "/o"])
    shutil.rmtree(index)
    config.unlink()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--register", action="store_true", help="install the unpacked package for this user, to try it")
    args = parser.parse_args()

    if not (APP / "Socrates.exe").exists():
        sys.exit("Build the app first: desktop/build.py")
    ident, real = identity()
    ver = version()

    if args.register:
        folder = DIST / "msix-try"  # stays: the registered app runs from here
        stage(folder, ident, ver)
        print("== Registering it for this Windows user")
        run(["powershell", "-NoProfile", "-Command", f"Add-AppxPackage -Register '{folder / 'AppxManifest.xml'}'"])
        print("  Done: Socrates (from the package) is in the Start menu. Remove it there, or with Remove-AppxPackage.")
        return

    folder = DIST / "msix-stage"
    stage(folder, ident, ver)
    out = DIST / f"Socrates-{ver.rsplit('.', 1)[0]}.msix"
    print("== Packing")
    run([sdk_tool("makeappx.exe"), "pack", "/o", "/h", "SHA256", "/d", folder, "/p", out])
    shutil.rmtree(folder)
    print(f"  {out} ({out.stat().st_size // 1_000_000} MB)")
    if not real:
        print(f"  This package has a stand-in identity: fine to try, but the Store needs {IDENTITY.relative_to(DESKTOP.parent)}.")


if __name__ == "__main__":
    main()
