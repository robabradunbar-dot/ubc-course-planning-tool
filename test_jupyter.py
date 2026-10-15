"""Proxy-path regression checks; browser check uses an isolated empty record."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import re
import shutil
import subprocess
import tempfile
from threading import Thread
import unittest
from urllib.parse import parse_qs, urljoin, urlparse
import server
from test_transfer import TABLE_HTML

ROOT = Path(__file__).parent


class JupyterProxyTests(unittest.TestCase):
    def test_all_frontend_api_routes_stay_within_the_app_mount(self):
        app = (ROOT / "app.js").read_text()
        routes = re.findall(r'["`\'](/?api/[a-z/-]+)', app)
        self.assertEqual(set(route.split("/")[-1] for route in routes), {
            "schedule", "restore-backup", "degree-audit", "registration-readiness",
            "search", "faculties", "programs",
            "transfer-credits",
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

        for mount, width in ((mount, width) for mount in ("/", "/user/test/proxy/8000/") for width in (500, 1920)):
            requests = []

            class ProxyFixture(SimpleHTTPRequestHandler):
                def __init__(self, *args, **kwargs):
                    super().__init__(*args, directory=str(ROOT), **kwargs)

                def log_message(self, *args):
                    pass

                def do_PUT(self):
                    self.rfile.read(int(self.headers.get("Content-Length", "0")))
                    self.send_response(200)
                    self.send_header("Content-Length", "2")
                    self.end_headers()
                    self.wfile.write(b"{}")

                def do_GET(self):
                    path = urlparse(self.path).path
                    requests.append(self.path)
                    if not path.startswith(mount):
                        self.send_error(404)
                        return
                    self.path = "/" + self.path[len(mount):]
                    route = urlparse(self.path).path
                    if route == "/api/transfer-credits":
                        args = parse_qs(urlparse(self.path).query)
                        rows = server.parse_transfer_tables(TABLE_HTML)[args["source"][0]]
                        if "subject" in args:
                            rule = next(row for row in rows if row["subject"] == args["subject"][0])
                            payload = server.evaluate_transfer_credit(rule, args["source"][0], args["campus"][0], args["score"][0], args.get("program", [""])[0], args.get("specialization", [""])[0], args.get("ibDiploma", [""])[0])
                        else:
                            payload = {"subjects": rows}
                        body = json.dumps(payload).encode()
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
                    if route in ("/api/faculties", "/api/programs", "/api/degree-audit"):
                        if route == "/api/faculties":
                            payload = ["Arts", "Science"]
                        elif route == "/api/programs":
                            payload = [{"name": "Anthropology", "url": "https://vancouver.calendar.ubc.ca/anthropology"}]
                        else:
                            payload = {"programLabel": "Anthropology", "requirementsUrl": "https://vancouver.calendar.ubc.ca/anthropology", "requiredCodes": ["ANTH_V 100"], "exactNamedRequirements": True}
                        body = json.dumps(payload).encode()
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
                    if urlparse(self.path).path in ("/api/schedule", "/api/search"):
                        page = int(parse_qs(urlparse(self.path).query).get("page", ["1"])[0])
                        body = b"{}" if path.endswith("/api/schedule") else json.dumps({
                            "courses": [{"code": f"TEST_V {100 + (page - 1) * 9 + i}", "title": "Test course", "sections": [], "campus": "vancouver", "term": "t1"} for i in range(9)],
                            "closeCourses": [], "total": 108, "page": page, "pageCount": 12,
                            "scopeLabel": "All catalog courses", "deliveryLabel": "All delivery modes",
                            "campusLabel": "Both campuses", "programLabel": "All UBC programs",
                            "requirementsUrl": "https://courses.students.ubc.ca/course-search", "term": "auto", "year": "",
                        }).encode()
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
                    if urlparse(self.path).path == "/":
                        script = """<script>
window.addEventListener('load', async () => {
  const failures = [];
  const check = (ok, message) => { if (!ok) failures.push(message); };
  const visible = selector => !!document.querySelector(selector)?.getClientRects().length;
  check(visible('#home-page') && !visible('#calendar-page'), 'Home must start with only course finder');
  const groups = {
    home: ['#course-search'],
    calendar: ['#calendar', '#details', '#schedule-comparison', '#planned-courses', '#completed-courses'],
    ready: ['#registration-readiness', '#transfer-credit-form'],
    audit: ['#degree-audit']
  };
  for (const [view, tools] of Object.entries(groups)) {
    document.querySelector('.site-nav [data-view="' + view + '"]').click();
    check([...document.querySelectorAll('main > [data-page]')].filter(p => p.getClientRects().length).length === 1, 'Only one page should show: ' + view);
    for (const tool of tools) check(visible(tool), 'Missing tool: ' + tool);
    check(visible('.notice') && visible('.sources-footer'), 'Missing shared warning or footer: ' + view);
    check(document.querySelector('.site-nav [aria-current="page"]').dataset.view === view, 'Wrong active navigation');
    check(document.documentElement.scrollWidth <= innerWidth, 'Page overflows viewport: ' + view);
  }
  const menu = document.querySelector('.save-restore-menu'); menu.open = true;
  const bounds = document.querySelector('.planner-data-actions').getBoundingClientRect();
  check(bounds.left >= 0 && bounds.right <= innerWidth, 'Save and Restore menu overflows viewport');
  menu.open = false;
  await new Promise(resolve => setTimeout(resolve, 200));
  check(document.querySelector('#calendar-storage-status').textContent.includes('Loaded ubcschedule.json.'), 'Saved schedule must hydrate before edits');
  searchAuditCourse('ANTH_V 100');
  check(visible('#home-page') && document.querySelector('#search-query').value === 'ANTH 100', 'Audit search must open Home');
  await new Promise(resolve => setTimeout(resolve, 200));
  document.querySelector('#view-all-courses').click();
  await new Promise(resolve => setTimeout(resolve, 200));
  check(activeSearchRequest.browse === '1' && !advancedOpen, 'Browse must ignore advanced filters');
  check(!document.querySelector('#view-all-courses').disabled, 'Browse must finish loading');
  document.querySelector('[data-direction="last"]').click();
  await new Promise(resolve => setTimeout(resolve, 200));
  check(resultPage === 12, 'Last button must load the final page');
  check(document.querySelector('[data-direction="last"]').disabled && document.querySelector('[data-direction="next"]').disabled, 'End controls must be disabled on the last page');
  check(document.querySelector('[data-direction="last"]').textContent === '⇉', 'Last button must use a double right arrow');
  document.querySelector('[data-direction="first"]').click();
  await new Promise(resolve => setTimeout(resolve, 200));
  check(resultPage === 1, 'First button must return to page one');
  check(document.querySelector('[data-direction="first"]').textContent === '⇇', 'First button must use a double left arrow');
  check(document.querySelector('[data-direction="first"]').disabled && document.querySelector('[data-direction="previous"]').disabled, 'Start controls must be disabled on page one');
  document.querySelector('#search-page-number').value = '5';
  document.querySelector('.page-jump').requestSubmit();
  await new Promise(resolve => setTimeout(resolve, 200));
  check(resultPage === 5 && document.querySelector('#search-page-number').value === '5', 'Jump form must load the requested page');
  check(document.querySelectorAll('#search-results .result-card').length === 9, 'Jump must display nine course cards');
  check([...document.querySelectorAll('#search-pagination button[data-page]')].map(b => Number(b.dataset.page)).join(',') === '3,4,5,6,7', 'Numbered buttons must stay centered on the selected page');
  for (const invalid of ['0', '13', '2.5', '']) {
    document.querySelector('#search-page-number').value = invalid;
    document.querySelector('.page-jump').requestSubmit();
  }
  await new Promise(resolve => setTimeout(resolve, 200));
  check(resultPage === 5, 'Invalid page numbers must not trigger a jump');
  document.querySelector('.site-nav [data-view="calendar"]').click();
  document.querySelector('.site-nav [data-view="home"]').click();
  check([...document.querySelectorAll('#search-pagination button[data-page]')].every(b => b.getClientRects().length), 'Switching tabs must not hide pagination buttons');
  check(document.documentElement.scrollWidth <= innerWidth, 'Pagination must fit the viewport');
  const change = (selector, value) => { const input = document.querySelector(selector); input.value = value; input.dispatchEvent(new Event('change', {bubbles: true})); };
  change('#search-campus', 'vancouver');
  await new Promise(resolve => setTimeout(resolve, 200));
  change('#search-program', 'faculty:Arts');
  await new Promise(resolve => setTimeout(resolve, 200));
  change('#search-specialization', 'https://vancouver.calendar.ubc.ca/anthropology');
  change('#search-year', '2');
  change('#search-scope', 'all');
  change('#search-delivery', 'hybrid');
  change('#search-term', 't2');
  document.querySelector('.site-nav [data-view="audit"]').click();
  for (const key of ['campus', 'program', 'specialization', 'year', 'scope']) {
    check(document.querySelector('#search-' + key).value === document.querySelector('#audit-search-' + key).value, 'Audit selection must match Home: ' + key);
    check(visible('#audit-search-' + key), 'Audit filter must be visible: ' + key);
  }
  change('#audit-search-year', '3');
  check(!document.querySelector('#audit-search-delivery'), 'Degree Audit must not include delivery mode');
  check(![...document.querySelector('#audit-search-term').options].some(o => o.textContent === 'Detect term'), 'Audit term must ask for a starting term');
  change('#audit-search-term', 's1');
  check(document.querySelector('#search-year').value === '3', 'Audit edits must sync back to Home');
  check(document.querySelector('#search-term').value === 't2' && plannerStore.preferences.auditStartingTerm === 's1', 'Starting term must be stored independently of the search term');
  check(document.querySelector('#search-delivery').value === 'hybrid', 'Audit changes must preserve the course finder delivery mode');
  document.querySelector('#audit-profile-form').requestSubmit();
  await new Promise(resolve => setTimeout(resolve, 200));
  check(document.querySelector('#degree-audit').textContent.includes('named-course requirement'), 'Audit must run without a course search');
  check(plannerStore.degreeAudit?.specialization === 'https://vancouver.calendar.ubc.ca/anthropology', 'Audit must use the chosen specialization');
  await restoreSearchFilters();
  check(document.querySelector('#audit-search-term').value === 's1', 'Starting term must restore from saved preferences');
  check(document.querySelector('#audit-search-year').value === '3' && document.querySelector('#audit-search-specialization').value === 'https://vancouver.calendar.ubc.ca/anthropology', 'Saved selections must restore into both filter sets');
  change('#audit-search-campus', 'okanagan');
  check(document.querySelector('#search-campus').value === 'okanagan' && document.querySelector('#audit-search-specialization').disabled && !document.querySelector('#search-specialization').value, 'Campus changes must reset dependent fields on both pages');
  check(document.querySelector('#audit-search-specialization').selectedOptions[0].textContent === 'Choose Faculty or school', 'Missing faculty must be reflected in the specialization placeholder');
  await new Promise(resolve => setTimeout(resolve, 200));
  check(!document.querySelector('#audit-search-program').disabled, 'Campus faculty options must finish loading');
  check(document.documentElement.scrollWidth <= innerWidth, 'Audit filters must fit the viewport');
  document.querySelector('.site-nav [data-view="ready"]').click();
  const exam = async (source, subject, score, diploma = '') => {
    change('#transfer-credit-form [name="source"]', source);
    change('#transfer-credit-form [name="campus"]', 'vancouver');
    await new Promise(resolve => setTimeout(resolve, 200));
    const original = document.querySelector('#transfer-credit-form [name="originalCourse"]');
    original.value = subject; original.dispatchEvent(new Event('input', {bubbles:true}));
    if (source === 'IB') change('#transfer-credit-form [name="ibDiploma"]', diploma);
    change('#transfer-exam-score', score);
    await new Promise(resolve => setTimeout(resolve, 200));
  };
  await exam('AP', 'Calculus BC', '5');
  check(transferFields.credits.value === '6' && transferFields.ubcEquivalent.value.includes('MATH_V 101'), 'AP lookup must fill multiple equivalent courses and total credits');
  check(transferFields.application.value === 'general', 'Without a matching degree audit, keep transfer application general');
  const originalProfile = plannerStore.profile, originalAudit = plannerStore.degreeAudit;
  plannerStore.profile = {program:'test-program', specialization:'math', specializationName:'Mathematics', campus:'vancouver', programYear:'1'};
  plannerStore.degreeAudit = normalizedDegreeAudit({program:'test-program', specialization:'math', specializationName:'Mathematics', campus:'vancouver', programLabel:'Mathematics', requirementsUrl:'https://vancouver.calendar.ubc.ca/', requiredCodes:['MATH_V 100','MATH_V 101'], exactNamedRequirements:true, electiveCreditRequirements:[6]});
  updateTransferApplicationRecommendation();
  check(transferFields.application.value === 'program' && document.querySelector('#transfer-application-recommendation').textContent.includes('Program credit'), 'Matching named requirements must recommend program credit');
  change('#transfer-credit-form [name="application"]', 'general');
  updateTransferApplicationRecommendation();
  check(transferFields.application.value === 'general', 'A manual application choice must not be overwritten');
  plannerStore.degreeAudit.requiredCodes = ['PHIL_V 100'];
  check(transferApplicationRecommendation(transferSuggestion.awards, 'vancouver').value === 'elective', 'An unmatched award with published elective requirements should suggest elective credit');
  plannerStore.degreeAudit.requiredCodes = ['MATH_V 100'];
  check(transferApplicationRecommendation(transferSuggestion.awards, 'vancouver').value === 'general', 'Mixed awards must not assign all credits to program requirements');
  check(transferApplicationRecommendation(transferSuggestion.awards, 'okanagan').value === 'general', 'A different campus audit must not determine credit application');
  check(transferApplicationRecommendation(transferSuggestion.awards, 'vancouver', 'not for credit in this program').value === 'general', 'Program restrictions must prevent automatic elective or program classification');
  plannerStore.profile = originalProfile; plannerStore.degreeAudit = originalAudit; transferApplicationEdited = false;
  updateTransferApplicationRecommendation();
  transferCreditForm.requestSubmit();
  await diskWriteQueue;
  const ap = plannerStore.transferCredits.find(record => record.source === 'AP');
  check(ap?.examScore === '5' && ap?.credits === 6 && ap?.status === 'unconfirmed' && ap?.awards.length === 2, 'Exam award must save with its score and stay unconfirmed');
  const restored = normalizedTransferCredit(ap);
  check(restored.ubcEquivalent?.canonicalCode === 'MATH_V 100' && restored.awards.length === 2 && restored.examScore === '5', 'Exam awards and existing equivalent objects must round-trip through JSON');
  ap.status = 'confirmed';
  check(confirmedTransferCodeSet().has('MATH_V 100') && confirmedTransferCodeSet().has('MATH_V 101'), 'Both confirmed course equivalents must reach degree audit');
  ap.status = 'unconfirmed';
  await exam('AP', 'Calculus BC', '5');
  transferCreditForm.requestSubmit();
  check(plannerStore.transferCredits.length === 1 && transferStatus.textContent.includes('already'), 'Duplicate exam records must be blocked');
  await exam('AP', 'Calculus AB', '3');
  check(transferFields.credits.value === '0' && transferCreditForm.querySelector('button[type=submit]').disabled, 'Below-minimum scores must not be saved as credit');
  await exam('IB', 'Biology HL', '5', 'yes');
  check(transferFields.credits.value === '0', 'IB science threshold must be respected');
  change('#transfer-exam-score', '6');
  await new Promise(resolve => setTimeout(resolve, 200));
  check(transferFields.credits.value === '8' && transferFields.ubcEquivalent.value === 'BIOL_V 1st-year level', 'Unassigned IB credit must not claim exempt courses');
  await exam('IB', 'Theory of Knowledge', 'B', 'yes');
  check(transferFields.credits.value === '6' && [...transferFields.examScore.options].some(o => o.value === 'B'), 'Theory of Knowledge must accept letter grades');
  change('#transfer-credit-form [name="source"]', 'Other');
  change('#transfer-credit-form [name="campus"]', 'vancouver');
  transferFields.originalCourse.value = 'Other exam'; transferFields.otherScore.value = '85%';
  transferFields.ubcEquivalent.value = 'HIST 100'; transferFields.credits.value = '3';
  check(!transferFields.credits.readOnly && visible('#transfer-other-score-label'), 'Other exams must allow a manual award and score');
  transferCreditForm.requestSubmit();
  check(plannerStore.transferCredits.some(record => record.originalCourse === 'Other exam' && record.examScore === '85%'), 'Other exam score must be stored');
  check(document.documentElement.scrollWidth <= innerWidth, 'Transfer credit form must fit the viewport');
  const output = document.createElement('pre'); output.id = 'navigation-test';
  output.textContent = failures.length ? failures.join('; ') : 'NAVIGATION PASS'; document.body.append(output);
});
</script>"""
                        body = (ROOT / "index.html").read_text().replace('</body>', script + '</body>').encode()
                        self.send_response(200)
                        self.send_header("Content-Type", "text/html; charset=utf-8")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
                    super().do_GET()

            with self.subTest(mount=mount, width=width), tempfile.TemporaryDirectory() as profile:
                httpd = ThreadingHTTPServer(("127.0.0.1", 0), ProxyFixture)
                thread = Thread(target=httpd.serve_forever, daemon=True)
                thread.start()
                try:
                    result = subprocess.run([
                        chrome, "--headless", "--no-first-run", f"--user-data-dir={profile}",
                        f"--window-size={width},1080",
                        "--dump-dom", "--virtual-time-budget=15000",
                        f"http://127.0.0.1:{httpd.server_port}{mount}",
                    ], capture_output=True, text=True, timeout=30)
                    self.assertEqual(result.returncode, 0, result.stderr[-1500:])
                    self.assertIn(mount + "api/schedule", requests)
                    match = re.search(r'<pre id="navigation-test">(.*?)</pre>', result.stdout, re.S)
                    self.assertIsNotNone(match, "Browser test did not finish: " + result.stderr[-1000:])
                    self.assertEqual(match.group(1), "NAVIGATION PASS")
                    self.assertTrue(any(urlparse(path).path.endswith('/api/degree-audit') for path in requests), requests)
                    self.assertTrue(any("browse=1" in path for path in requests), requests)
                    search_pages = [parse_qs(urlparse(path).query).get("page", ["1"])[0] for path in requests if urlparse(path).path.endswith("/api/search")]
                    self.assertIn("12", search_pages)
                    self.assertIn("5", search_pages)
                    self.assertTrue(all(value in ("1", "5", "12") for value in search_pages), search_pages)
                    if mount != "/":
                        self.assertNotIn("/api/schedule", requests)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
                    thread.join()


if __name__ == "__main__":
    unittest.main()
