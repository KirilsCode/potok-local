"""Wrap the SwiftPM arm64 executable in a local macOS demo bundle."""
import argparse
import json
from pathlib import Path
import plistlib
import re
import shutil
import struct

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("binary", type=Path)
parser.add_argument("output_dir", type=Path)
parser.add_argument("node", type=Path, help="setup-node arm64 bin/node")
parser.add_argument("--preview-engine", action="store_true", help="CI only: include protected account engine")
args = parser.parse_args()

# SwiftPM --arch arm64 produces a thin, little-endian Mach-O executable.
with args.binary.open("rb") as source:
    header = source.read(32)
if len(header) != 32 or struct.unpack_from("<II4xI", header) != (0xFEEDFACF, 0x0100000C, 2):
    parser.error("Expected a thin arm64 Mach-O executable")

manifest = Path(__file__).resolve().parents[1] / "package.json"
version = json.loads(manifest.read_text(encoding="utf-8"))["version"]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
    parser.error("Expected a numeric major.minor.patch version")

variant = "Preview" if args.preview_engine else "Demo"
app = args.output_dir / f"Potok {variant}.app"
app.mkdir(parents=True, exist_ok=False)
contents = app / "Contents"
executable = contents / "MacOS" / "Potok"
executable.parent.mkdir(parents=True)
shutil.copyfile(args.binary, executable)
executable.chmod(0o755)
with (contents / "Info.plist").open("wb") as output:
    plistlib.dump({
        "CFBundleInfoDictionaryVersion": "6.0",
        "CFBundleIdentifier": f"app.potok.native.{variant.lower()}",
        "CFBundleName": f"Potok {variant}",
        "CFBundleExecutable": executable.name,
        "CFBundlePackageType": "APPL",
        "CFBundleShortVersionString": version,
        "CFBundleVersion": version,
        "LSMinimumSystemVersion": "13.0",
    }, output)
print(app)

helpers = contents / "Helpers"
helpers.mkdir()
shutil.copyfile(args.node, helpers / "node")
(helpers / "node").chmod(0o755)
engine = contents / "Resources" / "engine"
(engine / "lib").mkdir(parents=True)
shutil.copyfile(args.node.parent.parent / "LICENSE", engine / "NODE-LICENSE.txt")
(engine / "package.json").write_text(json.dumps({"version": version}))
root = manifest.parent
shutil.copyfile(root / "server.mjs", engine / "server.mjs")
# Static imports of server.mjs, including shared provider definitions.
modules = ("apple-music checkpoints demo draft-review operations parser-apple parser-spotify "
               "parser-youtube potok-engine providers recovery spotify-browser spotify-search "
               "track-model tracks write-checkpoint youtube-music youtube-pairing").split()
if args.preview_engine:
    modules.extend(["native-session", "native-write"])
for module in modules:
    filename = module + ".mjs"
    shutil.copyfile(root / "lib" / filename, engine / "lib" / filename)
