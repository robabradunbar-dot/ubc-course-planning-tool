"""Cloudflare transport for the public Course Campus endpoints."""
from contextvars import ContextVar
from io import BytesIO
import json
from urllib.parse import urljoin, urlsplit

from js import AbortSignal, Object, fetch
from pyodide.ffi import run_sync, to_js
from workers import Response, WorkerEntrypoint

import server

PUBLIC_ROUTES = frozenset({
    "/api/search", "/api/suggestions", "/api/faculties", "/api/programs", "/api/degree-audit",
    "/api/registration-readiness", "/api/transfer-credits", "/api/meeting-options",
})
MAX_UPSTREAM_BYTES = 8_000_000
fetch_budget = ContextVar("fetch_budget", default=0)


def worker_get(url):
    for _ in range(4):
        server.validate_upstream_url(url)
        remaining = fetch_budget.get()
        if remaining <= 0:
            raise ValueError("This search needs too many source requests. Try a more specific query.")
        fetch_budget.set(remaining - 1)
        options = to_js({
            "redirect": "manual",
            "signal": AbortSignal.timeout(12_000),
            "headers": {"User-Agent": "Course-Campus/1.0 (public course planner)"},
        }, dict_converter=Object.fromEntries)
        try:
            response = run_sync(fetch(url, options))
        except Exception as error:
            raise OSError("The public UBC source could not be reached.") from error
        if response.status in (301, 302, 303, 307, 308):
            location = response.headers.get("Location")
            if not location:
                break
            url = urljoin(url, location)
            continue
        if not response.ok:
            raise OSError("The public UBC source returned an error.")
        if int(response.headers.get("Content-Length") or 0) > MAX_UPSTREAM_BYTES:
            break
        body = bytes(run_sync(response.arrayBuffer()).to_py())
        if len(body) <= MAX_UPSTREAM_BYTES:
            return body
        break
    raise ValueError("Unable to read a bounded response from a public UBC source.")


def worker_map(function, items, workers=6):
    # Pyodide does not support the thread pool used by the local server.
    return list(map(function, items))


class PublicRequest(server.Handler):
    """Capture the shared GET handler's response without a server socket."""
    def __init__(self, path):
        self.path = path
        self.wfile = BytesIO()
        self.status = 500
        self.headers_out = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}

    def send_response(self, code, message=None):
        self.status = code

    def send_header(self, keyword, value):
        self.headers_out[keyword] = value

    def end_headers(self):
        pass

    def send_error(self, code, message=None, explain=None):
        self.status = code
        self.headers_out["Content-Type"] = "application/json"
        # The local handler includes diagnostic strings in several errors.
        detail = "The public UBC data is temporarily unavailable." if code >= 500 else message
        self.wfile.write(json.dumps({"error": detail}).encode())


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        parsed = urlsplit(request.url)
        if parsed.path not in PUBLIC_ROUTES:
            return Response("Not found", status=404)
        if request.method != "GET":
            return Response("Method not allowed", status=405, headers={"Allow": "GET"})
        server.get = worker_get
        server.map_upstream = worker_map
        token = fetch_budget.set(45)
        try:
            response = PublicRequest(parsed.path + ("?" + parsed.query if parsed.query else ""))
            response.do_GET()
            return Response(response.wfile.getvalue(), status=response.status, headers=response.headers_out)
        except Exception:
            return Response("The public UBC data is temporarily unavailable.", status=502)
        finally:
            fetch_budget.reset(token)
