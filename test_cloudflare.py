"""Hosted planner packaging and browser-storage regression checks."""
import importlib.util
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import tempfile
from threading import Event, Thread
import unittest
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).parent
spec = importlib.util.spec_from_file_location("build_cloudflare", ROOT / "scripts/build-cloudflare.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class CloudflareBuildTests(unittest.TestCase):
    def test_build_contains_only_public_assets_and_worker_source(self):
        with tempfile.TemporaryDirectory() as folder:
            stage = Path(folder)
            builder.build(stage)
            self.assertEqual({path.name for path in stage.iterdir()}, {
                "public", "server.py", "worker.py", "wrangler.jsonc", "pyproject.toml",
            })
            self.assertEqual({path.name for path in (stage / "public").iterdir()}, {
                "index.html", "app.js", "styles.css", "favicon.svg", "_headers",
            })
            self.assertIn('name="planner-storage" content="browser"', (stage / "public/index.html").read_text())

    def test_hosted_planner_reloads_browser_saves_and_restores_previous_revision(self):
        chrome = shutil.which("google-chrome") or shutil.which("chromium")
        mac_chrome = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        if not chrome and mac_chrome.exists():
            chrome = str(mac_chrome)
        if not chrome:
            self.skipTest("Chrome/Chromium is not installed.")

        script = """
window.addEventListener("load", async () => {
  try {
    await hydratePlannerFromDisk();
    if (!browserPlannerMode || diskRevision !== '"empty"') throw new Error("Hosted storage did not start empty.");
    createSchedulePlan(false, true);
    await diskWriteQueue;
    const plan = activePlanForPeriod();
    const firstRevision = diskRevision;
    createSchedulePlan(false, true);
    await diskWriteQueue;
    await hydratePlannerFromDisk();
    if (plansForPeriod().length !== 2) throw new Error("Both plans must reload from browser storage.");
    const latest = diskRevision;
    diskRevision = firstRevision;
    const stale = await browserPlannerRequest("save", "{}");
    if (stale.status !== 412) throw new Error("A stale tab overwrote the saved planner.");
    diskRevision = latest;
    window.confirm = () => true;
    await restorePlannerBackup();
    if (plansForPeriod().length !== 1 || activePlanForPeriod().id !== plan.id) throw new Error("Previous save was not restored.");
    document.body.dataset.storageTest = "passed";
  } catch (error) { document.body.dataset.storageTest = error.message; }
  await fetch("test-status?result=" + encodeURIComponent(document.body.dataset.storageTest));
});"""
        requests, outcomes = [], []
        finished = Event()
        with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as profile:
            stage = Path(folder)
            builder.build(stage)
            public = stage / "public"
            index = public / "index.html"
            index.write_text(index.read_text().replace("</body>", '<script src="test.js"></script></body>'))
            (public / "test.js").write_text(script)

            class Fixture(SimpleHTTPRequestHandler):
                def __init__(self, *args, **kwargs):
                    super().__init__(*args, directory=str(public), **kwargs)

                def log_message(self, *args):
                    pass

                def do_GET(self):
                    requests.append(self.path)
                    parsed = urlsplit(self.path)
                    if parsed.path == "/test-status":
                        outcomes.append(parse_qs(parsed.query).get("result", [""])[0])
                        self.send_response(204)
                        self.end_headers()
                        finished.set()
                        return
                    super().do_GET()

            with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
                thread = Thread(target=server.serve_forever, daemon=True)
                thread.start()
                browser = subprocess.Popen([
                        chrome, "--headless", "--no-first-run", f"--user-data-dir={profile}",
                        f"http://127.0.0.1:{server.server_port}/",
                    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                try:
                    self.assertTrue(finished.wait(12), "Chrome did not finish the hosted storage test.")
                finally:
                    browser.terminate()
                    browser.wait(timeout=5)
                    server.shutdown()
                    thread.join()
            self.assertEqual(outcomes, ["passed"])
            self.assertFalse(any("/api/schedule" in path for path in requests), requests)


if __name__ == "__main__":
    unittest.main()
