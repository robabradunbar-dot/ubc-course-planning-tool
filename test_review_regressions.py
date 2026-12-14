"""Exercise planner state, public file scope, and filtered search through HTTP."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import http.client
import json
from pathlib import Path
import ssl
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import HTTPSHandler

import server


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class PlannerHTTPTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        directory = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.primary, self.backup = directory / "ubcschedule.json", directory / "ubcschedulebackup.json"
        stack.enter_context(patch.object(server, "SCHEDULE_FILE", self.primary))
        stack.enter_context(patch.object(server, "SCHEDULE_BACKUP_FILE", self.backup))
        self.httpd = stack.enter_context(server.LocalThreadingHTTPServer(("127.0.0.1", 0), QuietHandler))
        self.worker = Thread(target=self.httpd.serve_forever, daemon=True)
        self.worker.start()
        self.addCleanup(self.worker.join)
        self.addCleanup(self.httpd.shutdown)

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.httpd.server_port, timeout=5)
        try:
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def save(self, snapshot, revision):
        return self.request("PUT", "/api/schedule", server.schedule_bytes(snapshot), {
            "Content-Type": "application/json", "If-Match": revision,
            "Origin": f"http://127.0.0.1:{self.httpd.server_port}",
        })

    def test_stale_save_and_restore_preserve_newer_saved_records(self):
        status, headers, _ = self.request("GET", "/api/schedule")
        self.assertEqual(status, 200)
        first_tab = headers["ETag"]
        status, headers, _ = self.save({"record": "first edit"}, first_tab)
        self.assertEqual(status, 200)
        second_revision = headers["ETag"]
        self.assertNotEqual(second_revision, first_tab)
        self.assertEqual(self.save({"record": "stale edit"}, first_tab)[0], 412)
        self.assertEqual(self.request("POST", "/api/schedule/restore-backup", headers={"If-Match": first_tab})[0], 412)
        self.assertEqual(json.loads(self.primary.read_bytes()), {"record": "first edit"})
        self.assertEqual(self.request("POST", "/api/schedule/restore-backup")[0], 428)
        status, headers, body = self.request("POST", "/api/schedule/restore-backup", headers={"If-Match": second_revision})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {})
        self.assertEqual(headers["ETag"], first_tab)
        self.assertEqual(json.loads(self.primary.read_bytes()), {})

    def test_parallel_saves_accept_only_one_edit_to_a_revision(self):
        revision = self.request("GET", "/api/schedule")[1]["ETag"]
        snapshots = [{"record": "edit A"}, {"record": "edit B"}]
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(lambda payload: self.save(payload, revision)[0], snapshots))
        self.assertEqual(sorted(outcomes), [200, 412])
        self.assertEqual(json.loads(self.primary.read_bytes()), snapshots[outcomes.index(200)])
        self.assertEqual(json.loads(self.backup.read_bytes()), {})

    def test_unicode_snapshot_reopens_and_oversized_save_keeps_both_files(self):
        snapshot = {"version": 5, "transferCredits": [{"notes": "é" * 450} for _ in range(500)]}
        revision = self.request("GET", "/api/schedule")[1]["ETag"]
        status, headers, _ = self.save(snapshot, revision)
        self.assertEqual(status, 200)
        self.assertLessEqual(self.primary.stat().st_size, server.MAX_SCHEDULE_FILE_BYTES)
        status, loaded_headers, body = self.request("GET", "/api/schedule")
        self.assertEqual(status, 200)
        self.assertEqual(loaded_headers["X-UBC-Schedule-Source"], "primary")
        self.assertEqual(json.loads(body), snapshot)
        files_before = self.primary.read_bytes(), self.backup.read_bytes()
        status, _, _ = self.request("PUT", "/api/schedule", headers={
            "Content-Type": "application/json", "If-Match": headers["ETag"],
            "Content-Length": str(server.MAX_SCHEDULE_FILE_BYTES + 1),
        })
        self.assertEqual(status, 413)
        with self.assertRaises(ValueError):
            server.save_local_schedule({"notes": "é" * 600_000})
        self.assertEqual((self.primary.read_bytes(), self.backup.read_bytes()), files_before)
        self.primary.write_text(json.dumps(snapshot, indent=2), encoding="utf-8")
        self.assertGreater(self.primary.stat().st_size, server.MAX_SCHEDULE_FILE_BYTES)
        status, headers, body = self.request("GET", "/api/schedule")
        self.assertEqual(status, 200)
        self.assertEqual(headers["X-UBC-Schedule-Source"], "primary")
        self.assertEqual(json.loads(body), snapshot)

    def test_public_files_and_local_origin_rules(self):
        status, headers, body = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn(b"Course Campus", body)
        self.assertIn(b'<link rel="icon" type="image/svg+xml" sizes="any" href="favicon.svg"', body)
        self.assertIn("script-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(self.request("HEAD", "/app.js?v=test")[0], 200)
        status, headers, body = self.request("GET", "/favicon.svg")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "image/svg+xml")
        self.assertEqual(body, Path(__file__).with_name("favicon.svg").read_bytes())
        for path in ("/server.py", "/ubcschedule.json", "/planner-data/ubcschedulebackup.json"):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], 404)
        self.assertEqual(self.request("GET", "/api/schedule", headers={"Host": "example.test"})[0], 403)
        self.assertEqual(self.request("GET", "/api/schedule", headers={"Origin": "https://example.test"})[0], 403)
        with patch.object(server, "PUBLIC_ORIGIN", "https://planner.example.test"):
            headers = {"Host": "planner.example.test", "Origin": "https://planner.example.test", "Sec-Fetch-Site": "same-origin"}
            self.assertEqual(self.request("GET", "/api/schedule", headers=headers)[0], 200)

    def test_delivery_filter_counts_and_pages_only_matching_courses(self):
        def catalog_page(url):
            params = parse_qs(urlparse(url).query)
            self.assertEqual(params["delivery_mode"], ["86"])
            return (
                'Displaying 1 - 1 of 1 courses<article class="relative shadow ubc-card">'
                '<span class="field--name-title">In-person fixture</span>Course Code: TEST_V 109'
                '<div data-course-id="9"></div></article>'
            ).encode()

        def sections(identifier, term, campus):
            self.assertEqual(identifier, "9")
            online = {"component": "Laboratory", "delivery": "Online"}
            return [online, {"component": "Lecture", "delivery": "In person"}]

        params = urlencode({"query": "109", "term": "t1", "advanced": 1, "campus": "vancouver", "program": "faculty:Sample", "specialization": "undecided", "year": 1, "delivery": "in-person", "page": 1})
        with patch.object(server, "program_courses", return_value=(None, "Fixture", server.COURSE_SEARCH)), \
             patch.object(server, "resolve_subject", return_value=(None, [])), \
             patch.object(server, "get", side_effect=catalog_page), \
             patch.object(server, "sections", side_effect=sections):
            status, _, body = self.request("GET", "/api/search?" + params)
        self.assertEqual(status, 200)
        payload = json.loads(body)
        self.assertEqual((payload["total"], payload["pageCount"]), (1, 1))
        course, = payload["courses"]
        self.assertEqual(course["code"], "TEST_V 109")
        self.assertEqual([s["component"] for s in course["sections"]], ["Lecture"])
        self.assertEqual({s["component"] for s in course["bookingSections"]}, {"Laboratory", "Lecture"})

    def test_faculty_directory_outage_keeps_both_campuses_available(self):
        with patch.object(server, "campus_faculties", side_effect=OSError("UBC unavailable")):
            for campus, faculty in (("vancouver", "Arts"), ("okanagan", "Engineering")):
                with self.subTest(campus=campus):
                    status, headers, body = self.request("GET", "/api/faculties?campus=" + campus)
                    self.assertEqual(status, 200)
                    self.assertEqual(headers["X-Planner-Faculty-Source"], "reference")
                    self.assertIn(faculty, json.loads(body))

    def test_basic_search_previews_without_sections_then_excludes_online_meetings(self):
        course = {"id": "fixture", "code": "NURS_V 180", "title": "Stress and Strategies"}
        sections = [
            {"section": "001", "component": "Lecture", "delivery": "In person"},
            {"section": "002", "component": "Lecture", "delivery": "Online"},
            {"section": "003", "component": "Lecture", "delivery": "Hybrid"},
        ]
        params = "/api/search?query=NURS+180&term=t1&delivery=no-online"
        with patch.dict(server.SEARCH_CANDIDATE_CACHE, clear=True), \
             patch.object(server, "broad_search_courses", return_value=[(course, "t1", "vancouver")]) as catalog, \
             patch.object(server, "resolve_subject", return_value=(None, [])), \
             patch.object(server, "sections", return_value=sections) as meetings:
            status, _, body = self.request("GET", params + "&details=0")
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(body)["courses"][0]["detailsPending"])
            meetings.assert_not_called()
            status, _, body = self.request("GET", params)
            self.assertEqual(status, 200)
            result = json.loads(body)["courses"][0]
            self.assertEqual([section["section"] for section in result["sections"]], ["001", "003"])
            self.assertEqual(result["deliveryFilter"], "no-online")
            catalog.assert_called_once_with("NURS 180", "t1", delivery="no-online")

    def test_autocomplete_returns_five_distinct_courses_across_campuses(self):
        def row(code, title, version="20260901"):
            return {"attributes": {"field_course_code": code, "title": title, "field_course_instance_id": "DEFINITION_" + version}}

        records = [
            row("COEC_V 101", "Economics"),
            row("ECON_V 101", "Old title", "20050901"),
            row("ECON_O 101", "Principles of Microeconomics"),
            row("ECON_V 101", "Principles of Microeconomics"),
            *(row(f"ECON_V {number}", "Economics") for number in (102, 103, 104, 105)),
        ]
        subject = {"id": "123", "name": "Economics"}
        server.cached_course_suggestions.cache_clear()
        self.addCleanup(server.cached_course_suggestions.cache_clear)
        with patch.object(server, "get", return_value=json.dumps({"data": records}).encode()) as get, \
             patch.object(server, "resolve_subject", return_value=(subject, [])), \
             patch.object(server, "sections") as sections:
            status, _, body = self.request("GET", "/api/suggestions?query=econ1&campus=vancouver")
        self.assertEqual(status, 200)
        result = json.loads(body)["suggestions"]
        self.assertEqual(len(result), 5)
        self.assertEqual([course["code"] for course in result[:2]], ["ECON_O 101", "ECON_V 101"])
        self.assertEqual(result[1]["title"], "Principles of Microeconomics")
        self.assertEqual({course["campus"] for course in result}, {"Vancouver", "Okanagan"})
        params = parse_qs(urlparse(get.call_args.args[0]).query)
        self.assertEqual(params["filter[number][condition][value]"], ["1"])
        self.assertNotIn("campus", params)
        sections.assert_not_called()

    def test_campus_qualified_suggestion_searches_for_the_chosen_campus(self):
        with patch.object(server, "get") as get:
            self.assertEqual(server.catalog_courses("ECON_O 101", "t1", "vancouver"), [])
        get.assert_not_called()

    def test_search_only_fetches_section_details_for_the_requested_page(self):
        candidates = [({"id": str(i), "code": f"TEST_V {100 + i}"}, "t1", "vancouver") for i in range(20)]
        with patch.object(server, "sections", return_value=[{"delivery": "In person"}]) as sections:
            rows, count, page, pages = server.search_result_page(candidates, "in-person", 2)
        self.assertEqual((count, page, pages), (20, 2, 3))
        self.assertEqual([row["id"] for row in rows], [str(i) for i in range(9, 18)])
        self.assertEqual({call.args[0] for call in sections.call_args_list}, {str(i) for i in range(9, 18)})


class UpstreamTests(unittest.TestCase):
    def test_ubc_fetches_use_certificate_and_hostname_verification(self):
        handler = next(h for h in server.upstream_opener().handlers if isinstance(h, HTTPSHandler))
        self.assertEqual(handler._context.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(handler._context.check_hostname)
        server.validate_upstream_url(server.COURSE_SEARCH)
        with self.assertRaises(ValueError):
            server.validate_upstream_url("https://example.test/")


if __name__ == "__main__":
    unittest.main()
