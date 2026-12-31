"""Build a deterministic Orca plugin ZIP from the reviewed Git index."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
FILES = {
    "orca-plugin.json", "package.json", "tsconfig.json", "LICENSE", "assets/icon.png",
    "README.md", "README.en.md", "README.zh-CN.md", "CONTRIBUTING.md", "SECURITY.md", "CHANGELOG.md",
    "assets/store/crg-orca-cover.jpg", "assets/store/relay-dark.png", "assets/store/relay-light.png",
    *(f"docs/{locale}/{chapter}.md" for locale in ("en", "zh-CN") for chapter in (
        "README", "QUICKSTART", "INSTALL", "PANEL", "RELAY", "CHECKS", "STATUS", "MODELS", "MOBILE", "INTERNALS"
    )),
    "assets/github/crg-hero-banner-en.jpg", "assets/github/crg-hero-banner-zh.jpg",
    "assets/github/crg-social-preview-en.png", "assets/github/crg-social-preview-zh.png",
}


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], cwd=ROOT)


def create_once(path: Path, data: bytes) -> None:
    if path.exists() and path.read_bytes() == data:
        return
    with path.open("xb") as stream:
        stream.write(data)


def main() -> None:
    tracked = git("ls-files", "-z").decode().split("\0")
    sources = {p for p in tracked if re.fullmatch(r"src/[A-Za-z0-9_-]+(?:\.[a-z]+)*\.tsx?", p)}
    if not {"src/worker.ts", "src/panel.tsx", "src/worker.test.ts"} <= sources:
        raise SystemExit("Missing required source files in the index")
    if any(p.startswith("src/") and p not in sources for p in tracked):
        raise SystemExit("Review unexpected source paths before packaging")
    if git("ls-files", "--others", "--exclude-standard", "--", "src", "docs", "assets"):
        raise SystemExit("Review untracked source, documentation or assets before packaging")
    names = sorted(FILES | sources)
    if git("diff", "--name-only", "--", *names):
        raise SystemExit("Release files have unstaged changes")
    entries = {}
    for line in git("ls-files", "-s", "--", *names).decode().splitlines():
        meta, path = line.split("\t")
        mode, obj, stage = meta.split()
        if mode not in {"100644", "100755"} or stage != "0":
            raise SystemExit(f"Expected a regular, merged file: {path}")
        entries[path] = git("cat-file", "blob", obj)
    if set(entries) != set(names):
        raise SystemExit(f"Missing from the index: {set(names) - set(entries)}")
    manifest = json.loads(entries["orca-plugin.json"])
    version = manifest["version"]
    if (manifest["id"] != "codex-relay-guard" or not re.fullmatch(r"\d+\.\d+\.\d+", version)
            or version != json.loads(entries["package.json"])["version"]):
        raise SystemExit("Invalid plugin ID or mismatched versions")
    output = ROOT / ".orca" / "releases"
    output.mkdir(parents=True, exist_ok=True)
    path = output / f"codex-relay-guard-{version}.zip"
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name in names:
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, entries[name], ZIP_DEFLATED, compresslevel=9)
    with ZipFile(buffer) as archive:
        if archive.namelist() != names or any(archive.read(n) != entries[n] for n in names):
            raise SystemExit("Archive verification failed")
    data = buffer.getvalue()
    checksum = f"{sha256(data).hexdigest()}  {path.name}\n"
    create_once(path, data)
    create_once(path.with_suffix(".zip.sha256"), checksum.encode("ascii"))
    print(f"{len(names)} files, {len(data)} bytes")
    print(checksum, end="")


if __name__ == "__main__":
    main()
