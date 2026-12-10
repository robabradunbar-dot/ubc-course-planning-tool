"""Stage a Worker project using an explicit allowlist of public assets."""
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parent.parent


def build(destination: Path):
    destination.mkdir(parents=True, exist_ok=True)
    if any(destination.iterdir()):
        raise ValueError("Choose an empty staging directory.")
    public = destination / "public"
    public.mkdir()
    for filename in ("app.js", "styles.css", "favicon.svg"):
        shutil.copyfile(ROOT / filename, public / filename)
    index = (ROOT / "index.html").read_text(encoding="utf-8")
    index = index.replace("<head>", '<head>\n    <meta name="planner-storage" content="browser" />', 1)
    (public / "index.html").write_text(index, encoding="utf-8")
    (public / "_headers").write_text(
        "/*\n  X-Content-Type-Options: nosniff\n"
        "  Content-Security-Policy: script-src 'self'; object-src 'none'; base-uri 'self'\n",
        encoding="utf-8",
    )
    shutil.copyfile(ROOT / "server.py", destination / "server.py")
    for filename in ("worker.py", "wrangler.jsonc", "pyproject.toml"):
        shutil.copyfile(ROOT / "cloudflare" / filename, destination / filename)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python3 scripts/build-cloudflare.py <empty-staging-directory>")
    build(Path(sys.argv[1]).resolve())
