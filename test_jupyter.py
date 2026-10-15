"""Proxy-path regression checks; browser check uses an isolated empty record."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from threading import Thread
import unittest
from urllib.parse import urljoin, urlparse

ROOT = Path(__file__).parent


class JupyterProxyTests(unittest.TestCase):
    def test_all_frontend_api_routes_stay_within_the_app_mount(self):
        app = (ROOT / "app.js").read_text()
        routes = re.findall(r'["`\'](/?api/[a-z/-]+)', app)
        self.assertEqual(set(route.split("/")[-1] for route in routes), {
            "schedule", "restore-backup", "degree-audit", "registration-readiness",
            "search", "faculties", "programs",
        })
        for base in ("http://localhost:8000/", "https://example.test/user/test/proxy/8000/"):
            for route in routes:
                with self.subTest(base=base, route=route):
                    self.assertFalse(route.startswith("/"))
                    self.assertEqual(urljoin(base, route), base + route)

    def test_browser_hydrates_schedule_locally_and_through_a_jupyter_mount(self):
        chrome = shutil.which("google-chrome") or shutil.which("chromium")
        mac_chrome = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        if not chrome and mac_chrome.exists():
            chrome = str(mac_chrome)
        if not chrome:
            self.skipTest("Chrome/Chromium is not installed.")

        for mount in ("/", "/user/test/proxy/8000/"):
            requests = []

            class ProxyFixture(SimpleHTTPRequestHandler):
                def __init__(self, *args, **kwargs):
                    super().__init__(*args, directory=str(ROOT), **kwargs)

                def log_message(self, *args):
                    pass

                def do_GET(self):
                    path = urlparse(self.path).path
                    requests.append(path)
                    if not path.startswith(mount):
                        self.send_error(404)
                        return
                    self.path = "/" + self.path[len(mount):]
                    if urlparse(self.path).path == "/api/schedule":
                        body = b"{}"
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
                    super().do_GET()

            with self.subTest(mount=mount), tempfile.TemporaryDirectory() as profile:
                httpd = ThreadingHTTPServer(("127.0.0.1", 0), ProxyFixture)
                thread = Thread(target=httpd.serve_forever, daemon=True)
                thread.start()
                try:
                    result = subprocess.run([
                        chrome, "--headless", "--no-first-run", f"--user-data-dir={profile}",
                        "--dump-dom", "--virtual-time-budget=3000",
                        f"http://127.0.0.1:{httpd.server_port}{mount}",
                    ], capture_output=True, text=True, timeout=30)
                    self.assertEqual(result.returncode, 0, result.stderr[-1500:])
                    self.assertIn(mount + "api/schedule", requests)
                    self.assertIn("Loaded ubcschedule.json.", result.stdout)
                    if mount != "/":
                        self.assertNotIn("/api/schedule", requests)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
                    thread.join()


if __name__ == "__main__":
    unittest.main()
