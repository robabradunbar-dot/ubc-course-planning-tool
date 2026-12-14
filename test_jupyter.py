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
            "search", "suggestions", "faculties", "programs",
            "transfer-credits",
            "meeting-options",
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
                    self.send_header("ETag", '"fixture"')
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
                    if route == "/api/meeting-options":
                        rows = [
                            {"section": "001", "component": "Lecture", "days": ["Mon", "Wed"], "start": "10:00", "end": "11:00", "status": "Open", "delivery": "In person"},
                            {"section": "002", "component": "Lecture", "days": ["Tue", "Thu"], "start": "11:00", "end": "12:00", "status": "Open", "delivery": "In person"},
                            {"section": "003", "component": "Lecture", "days": ["Tue"], "start": "13:00", "end": "14:00", "status": "Closed", "delivery": "In person"},
                            {"section": "D01", "component": "Discussion", "days": ["Tue"], "start": "14:00", "end": "15:00", "status": "Open", "delivery": "In person"},
                            {"section": "D02", "component": "Discussion", "days": ["Tue"], "start": "15:00", "end": "16:00", "status": "Open", "delivery": "In person"},
                            {"section": "D03", "component": "Discussion", "days": ["Tue"], "start": "11:00", "end": "12:00", "status": "Open", "delivery": "In person"},
                            {"section": "004", "component": "Lecture", "days": ["Tue"], "start": "19:15", "end": "20:05", "status": "Open", "delivery": "In person"},
                            {"section": "005", "component": "Lecture", "days": ["Tue"], "start": "19:15", "end": "20:05", "status": "Open", "delivery": "In person"},
                            {"section": "006", "component": "Lecture", "days": ["Thu"], "start": "07:15", "end": "08:05", "status": "Open", "delivery": "In person"},
                        ]
                        body = json.dumps({"sections": rows}).encode()
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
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
                    if route == "/api/suggestions":
                        suggestions = [
                            {"code": "ECON_V 101", "title": "Principles of Microeconomics", "campus": "Vancouver"},
                            {"code": "ECON_O 101", "title": "Principles of Microeconomics", "campus": "Okanagan"},
                            *({"code": f"ECON_V {i}", "title": "Economics", "campus": "Vancouver"} for i in range(102, 107)),
                        ]
                        body = json.dumps({"suggestions": suggestions}).encode()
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
                        if path.endswith("/api/schedule"):
                            self.send_header("ETag", '"fixture"')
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
  for (const logo of document.querySelectorAll('.brand-mark')) {
    check(logo.querySelector('use').getBBox().width > 0, 'Course Campus logo must render');
    const rect = logo.closest('a,h1').getBoundingClientRect();
    check(rect.left >= 0 && rect.right <= innerWidth, 'Logo must fit the viewport');
  }
  check(document.querySelector('.site-brand').ariaLabel === 'Course Campus home', 'Logo must retain its accessible Home link');
  applyPlannerTheme(false);
  check(getComputedStyle(document.querySelector('#course-search button[type="submit"]')).backgroundColor === 'rgb(23, 100, 73)', 'Search action must use the green theme');
  const groups = {
    home: ['#course-search'],
    calendar: [innerWidth <= 720 ? '#calendar-agenda' : '#calendar', '#details', '#schedule-comparison', '#planned-courses', '#completed-courses'],
    ready: ['#registration-readiness'],
    audit: ['#degree-audit', '#transfer-credit-form']
  };
  for (const [view, tools] of Object.entries(groups)) {
    document.querySelector('.site-nav [data-view="' + view + '"]').click();
    check([...document.querySelectorAll('main > [data-page]')].filter(p => p.getClientRects().length).length === 1, 'Only one page should show: ' + view);
    for (const tool of tools) check(visible(tool), 'Missing tool: ' + tool);
    check(visible('.sources-footer .notice'), 'Missing shared warning or footer: ' + view);
    check(visible('.hero') === (view === 'home'), 'Only Home should display the hero');
    check(document.querySelector('.site-nav [aria-current="page"]').dataset.view === view, 'Wrong active navigation');
    check(document.title.startsWith('Course Campus · '), 'Every page must use the Course Campus title');
    check(document.documentElement.scrollWidth <= innerWidth, 'Page overflows viewport: ' + view);
  }
  const menu = document.querySelector('.save-restore-menu'); menu.open = true;
  const bounds = document.querySelector('.planner-data-actions').getBoundingClientRect();
  check(bounds.left >= 0 && bounds.right <= innerWidth, 'Save and Restore menu overflows viewport');
  menu.querySelector('button').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
  check(!menu.open && document.activeElement === menu.querySelector('summary'), 'Escape must close Save and Restore and restore focus');
  themeToggle.click();
  check(document.documentElement.dataset.theme === 'dark' && getComputedStyle(document.body).colorScheme === 'dark', 'Dark mode must apply the dark theme');
  themeToggle.click();
  await new Promise(resolve => setTimeout(resolve, 200));
  check(document.querySelector('#calendar-storage-status').textContent.includes('Loaded ubcschedule.json.'), 'Saved schedule must hydrate before edits');
  calendarView.value = 'week';
  plannerStore.preferences.calendarView = 'week';
  showPlannerPage('home');
  const enterQuery = value => {
    searchInput.focus();
    searchInput.value = value;
    searchInput.dispatchEvent(new Event('input', {bubbles:true}));
  };
  const pressSuggestionKey = key => searchInput.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
  searchCampus.value = 'vancouver';
  enterQuery('econ1');
  await new Promise(resolve => setTimeout(resolve, 600));
  check(searchInput.getAttribute('aria-expanded') === 'true' && suggestionList.children.length === 5, 'Autocomplete must show up to five courses');
  check(suggestionList.textContent.includes('Vancouver') && suggestionList.textContent.includes('Okanagan'), 'Campus filters must not restrict suggestions');
  suggestionList.children[1]?.click();
  check(searchInput.value === 'ECON_O 101' && suggestionList.hidden && !activeSearchRequest, 'Choosing a suggestion must fill the exact code without submitting');
  enterQuery('microecon');
  await new Promise(resolve => setTimeout(resolve, 600));
  pressSuggestionKey('ArrowDown');
  check(searchInput.getAttribute('aria-activedescendant') === suggestionList.firstElementChild?.id, 'Arrow keys must move through suggestions');
  pressSuggestionKey('Enter');
  check(searchInput.value === 'ECON_V 101' && suggestionList.hidden && !activeSearchRequest, 'Enter on an active suggestion must fill the code');
  enterQuery('econ1');
  pressSuggestionKey('Escape');
  await new Promise(resolve => setTimeout(resolve, 400));
  check(suggestionList.hidden && searchInput.value === 'econ1', 'Escape must dismiss outstanding suggestions without changing the query');
  for (const [typed, query, term] of [
    ['sociology courses in term 2', 'sociology courses', 't2'],
    ['Term 2 philosophy, no online', 'philosophy', 't2'],
    ['Canadian politics in Term 1.', 'Canadian politics', 't1'],
    ['Computer Science courses during Winter Term 2', 'Computer Science courses', 't2'],
    ['Forestry Online Professional Education for Term 1', 'Forestry Online Professional Education', 't1'],
    ['Arts and Science Interdisciplinary Courses in Winter 2', 'Arts and Science Interdisciplinary Courses', 't2'],
    ['Earth, Environmental, and Geographic Sciences in January', 'Earth, Environmental, and Geographic Sciences', 't2'],
    ['SOCI_V 101', 'SOCI_V 101', 'auto'],
  ]) {
    const parsed = parseCourseSearch(typed);
    check(parsed.query === query && parsed.term === term, 'Wrong search parsing: ' + typed);
  }
  searchInput.value = 'sociology courses in term 2';
  searchForm.requestSubmit();
  check(!advancedOpen && activeSearchRequest?.term === 't2' && activeSearchRequest?.query === 'sociology courses', 'Basic search must submit Term 2 and the sociology query');
  await new Promise(resolve => setTimeout(resolve, 200));
  searchCampus.value = '';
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
  document.querySelector('.site-nav [data-view="audit"]').click();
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
  const otherRecord = plannerStore.transferCredits.find(record => record.originalCourse === 'Other exam');
  editTransferRecord(otherRecord);
  transferFields.notes.value = 'Reviewed';
  transferCreditForm.requestSubmit();
  await diskWriteQueue;
  check(plannerStore.transferCredits.find(record => record.id === otherRecord.id)?.notes === 'Reviewed' && transferActionStatus.textContent.includes('updated'), 'Editing an award should retain its ID and confirm the save');
  document.querySelector(`[data-transfer-credit-id="${otherRecord.id}"]`).click();
  await diskWriteQueue;
  check(!plannerStore.transferCredits.some(record => record.id === otherRecord.id) && transferActionStatus.textContent.includes('removed'), 'Removal must replace the save confirmation');
  const bulk = document.querySelector('#transfer-bulk-form');
  bulk.elements.campus.value = 'vancouver'; bulk.elements.source.value = 'Other';
  bulk.elements.awards.value = 'First award\\t3\\tHIST 100\\nSecond award\\t6';
  bulk.requestSubmit();
  await diskWriteQueue;
  check(plannerStore.transferCredits.filter(record => record.originalCourse.endsWith('award')).length === 2 && document.querySelector('#transfer-bulk-status').textContent.includes('2 transfer-credit'), 'A valid paste must save both awards together');
  check(document.documentElement.scrollWidth <= innerWidth, 'Transfer credit form must fit the viewport');
  document.querySelector('.site-nav [data-view="calendar"]').click();
  activeYear = currentYear + 1; activeTerm = 't1'; calendarYear.value = String(activeYear); calendarTerm.value = 't1';
  plannerStore.calendar.selectedPeriod = {sessionYear:activeYear, term:activeTerm};
  const dragEntry = normalizedEntry({id:'drag-course', period:{sessionYear:activeYear, term:'t1'}, course:{code:'CPSC 110', canonicalCode:'CPSC_V 110', title:'Computation', campus:'vancouver', credits:4, sourceCourseId:'course-id'}, selectedSections:[{section:'001',type:'Lecture',days:['Mon','Wed'],start:'10:00',end:'11:00',status:'Open',delivery:'In person'}, {section:'D01',type:'Discussion',days:['Tue'],start:'14:00',end:'15:00',status:'Open',delivery:'In person'}]});
  const originalMeetings = JSON.stringify(dragEntry.selectedSections), dragPlan = planRecord([dragEntry],0), backup = planRecord([JSON.parse(JSON.stringify(dragEntry))],1);
  plannerStore.calendar.plansByPeriod[periodKey()] = [dragPlan, backup]; plannerStore.calendar.activePlanIds[periodKey()] = dragPlan.id;
  renderCalendar();
  check(plannedCoursesPanel.querySelectorAll('.academic-plan-group').length === 2, 'Scheduled classes must be grouped by plan, including inactive plans');
  const backupGroup = [...plannedCoursesPanel.querySelectorAll('.academic-plan-group')].find(group => group.dataset.planId === backup.id);
  check(backupGroup.querySelector('summary').textContent.includes('Plan B'), 'Each calendar class group must identify its plan');
  backupGroup.open = true;
  backupGroup.querySelector('.planned-course-record').click();
  check(activePlanForPeriod().id === backup.id && details.textContent.includes('CPSC 110'), 'Clicking an inactive-plan course must switch plans and show its details');
  check(calendarYear.value === String(activeYear) && calendarTerm.value === 't1', 'Opening a grouped course must select its planning period');
  activateSchedulePlan(dragPlan.id);
  const block = [...calendar.querySelectorAll('.event')].find(e => e.textContent.includes('001'));
  check(block.draggable, 'Calendar courses must support dragging');
  const dataTransfer = new DataTransfer();
  block.dispatchEvent(new DragEvent('dragstart',{bubbles:true, dataTransfer}));
  const tuesday = calendar.querySelector('.day-column[data-calendar-day="Tue"]');
  tuesday.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer}));
  check(tuesday.classList.contains('drag-target'), 'Drag destination must be highlighted');
  tuesday.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
  await new Promise(resolve => setTimeout(resolve,200));
  check(meetingDialog.open && meetingDay.value === 'Tue', 'Dropping must open the menu for the target day');
  check([...meetingOptions.querySelector('select[data-meeting-type="lecture"]').options].some(o => o.textContent.includes('003')), 'Future planning may show closed reference sections');
  check(JSON.stringify(dragEntry.selectedSections) === originalMeetings, 'Dropping must not save changes before confirmation');
  document.querySelector('#cancel-change-meeting').click();
  await new Promise(resolve => setTimeout(resolve,50));
  check(JSON.stringify(dragEntry.selectedSections) === originalMeetings, 'Cancel must preserve all original meeting times');
  showDetail(courseForEntry(dragEntry), dragEntry.selectedSections[0]); details.querySelector('.change-meeting').click();
  await new Promise(resolve => setTimeout(resolve,200));
  change('#change-meeting-day','Fri');
  check(meetingSubmit.disabled && meetingStatus.textContent.includes('No complete set'), 'A day without published options must not permit saving');
  change('#change-meeting-day','Tue');
  change('#change-meeting-options [data-meeting-type="lecture"]','1');
  change('#change-meeting-options [data-meeting-type="discussion"]','');
  check(meetingSubmit.disabled, 'A required discussion must be selected together with the lecture');
  change('#change-meeting-options [data-meeting-type="discussion"]','5');
  check(!meetingSubmit.disabled && meetingStatus.textContent.includes('overlap'), 'Overlapping components may be saved with a conflict warning');
  change('#change-meeting-options [data-meeting-type="discussion"]','4');
  check(!meetingSubmit.disabled, 'Compatible required components should allow saving');
  const conflicting = normalizedEntry({id:'conflicting',period:{sessionYear:activeYear,term:'t1'},course:{code:'MATH 100',title:'Calculus',campus:'vancouver'},selectedSections:[{section:'001',type:'Lecture',days:['Tue'],start:'11:00',end:'12:00'}]});
  dragPlan.entries.push(conflicting);
  meetingForm.requestSubmit(); await diskWriteQueue;
  check(dragPlan.entries.length === 2 && dragEntry.selectedSections.length === 2, 'Editing must replace components without duplicating courses');
  check(dragEntry.selectedSections[0].section === '002' && dragEntry.selectedSections[0].days.join(',') === 'Tue,Thu', 'All published days of the new section must be applied');
  check(JSON.stringify(backup.entries[0].selectedSections) === originalMeetings, 'Editing must not change another schedule scenario');
  check(dragEntry.scheduleStatus === 'needs-recheck' && conflictDialog.open, 'Conflicting changes must trigger the existing conflict workflow');
  document.querySelector('#solve-later').click();
  check(calendar.querySelectorAll('.event.has-conflict').length >= 2, 'Unresolved conflicts must remain visible');
  const currentPeriod = currentPlanningPeriod();
  check(availableMeetingSections([{status:'Closed'},{status:'Waitlist'},{status:'Open'}],{sessionYear:currentPeriod.year,term:currentPeriod.term}).length === 1, 'Nearest-term edits must filter unavailable sections');
  check(availableMeetingSections([{status:'Closed'},{status:'Waitlist'},{status:'Open'}],{sessionYear:currentPeriod.year+1,term:'t1'}).length === 3, 'Future edits may use unavailable reference sections');
  await openMeetingChange(meetingContext(dragEntry,dragEntry.selectedSections[0]),'Tue');
  change('#change-meeting-options [data-meeting-type="lecture"]','1');
  dragEntry.selectedSections[0].start = '11:30';
  meetingForm.requestSubmit();
  check(meetingDialog.open && meetingStatus.textContent.includes('changed while'), 'An external edit must not be overwritten by a stale dialog');
  document.querySelector('#cancel-change-meeting').click();
  await new Promise(resolve => setTimeout(resolve,50));
  const beforePreview = JSON.stringify(dragEntry.selectedSections);
  let lectureBlock = [...calendar.querySelectorAll('.event')].find(e => e.textContent.includes('Lecture') && e.textContent.includes('CPSC'));
  let previewTransfer = new DataTransfer();
  lectureBlock.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:previewTransfer}));
  await new Promise(resolve => setTimeout(resolve,200));
  check(calendar.querySelectorAll('.calendar-slot').length > 0 && !meetingDialog.open, 'Dragging must show preview outlines without opening a dialog');
  const outline = calendar.querySelector('.calendar-slot');
  check(getComputedStyle(outline).borderColor === 'rgb(35, 129, 91)' && getComputedStyle(outline).borderTopWidth === '2px', 'Time slots must have a visible green outline');
  check(hourStart === 7 && hourEnd === 21, 'Preview must include early and evening published sections');
  check([...calendar.querySelectorAll('.calendar-slot')].every(slot => slot.offsetTop >= 32 && slot.offsetTop + slot.offsetHeight <= calendar.offsetHeight), 'Preview outlines must fit the calendar time range');
  lectureBlock.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:previewTransfer}));
  check(!calendar.querySelector('.calendar-slot') && JSON.stringify(dragEntry.selectedSections) === beforePreview, 'Cancelling a drag must remove previews without saving');
  check(hourStart === 8 && hourEnd === 18, 'Cancelling must restore the previous calendar range');
  lectureBlock = [...calendar.querySelectorAll('.event')].find(e => e.textContent.includes('Lecture') && e.textContent.includes('CPSC'));
  previewTransfer = new DataTransfer();
  lectureBlock.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:previewTransfer}));
  await new Promise(resolve => setTimeout(resolve,200));
  const mondaySlot = [...calendar.querySelectorAll('.calendar-slot')].find(slot => slot.dataset.calendarDay === 'Mon' && slot.textContent.includes('001'));
  mondaySlot.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:previewTransfer}));
  await diskWriteQueue;
  check(!meetingDialog.open && dragEntry.selectedSections[0].section === '001', 'Dropping onto one compatible outlined slot must move directly');
  check(dragEntry.selectedSections[0].days.join(',') === 'Mon,Wed' && dragEntry.selectedSections[1].section === 'D02', 'Direct move must update all published days and retain the linked discussion');
  check(JSON.stringify(backup.entries[0].selectedSections) === originalMeetings, 'Direct drag move must not affect backup plans');
  check(!calendar.querySelector('.calendar-slot'), 'A completed drop must clean up preview outlines');
  lectureBlock = [...calendar.querySelectorAll('.event')].find(e => e.textContent.includes('Lecture') && e.textContent.includes('CPSC'));
  previewTransfer = new DataTransfer();
  lectureBlock.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:previewTransfer}));
  await new Promise(resolve => setTimeout(resolve,200));
  const evening = [...calendar.querySelectorAll('.calendar-slot')].find(slot => slot.textContent.includes('19:15'));
  evening.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:previewTransfer}));
  check(meetingDialog.open && meetingSubmit.disabled, 'A slot with multiple sections must require an explicit choice');
  check(meetingOptions.querySelector('[data-meeting-type="lecture"]').options.length === 3, 'The ambiguous-slot menu must include only the two sections at that time');
  change('#change-meeting-options [data-meeting-type="lecture"]','6');
  meetingForm.requestSubmit(); await diskWriteQueue;
  check(dragEntry.selectedSections[0].start === '19:15' && dragEntry.selectedSections[0].end === '20:05' && hourEnd === 21, 'The evening choice must save its exact published time');
  const eveningBlock = [...calendar.querySelectorAll('.event')].find(e => e.textContent.includes('004'));
  check(Math.abs(eveningBlock.offsetTop - (32 + (19*60+15-hourStart*60)*34/30 + 2)) < 2, 'Saved events must align with the outlined quarter-hour start time');
  check(Math.abs(eveningBlock.offsetHeight - (50*34/30 - 4)) < 2, 'Saved event duration must match the published fifty minutes');
  dragPlan.entries = [dragEntry];
  dragEntry.selectedSections[1] = {section:'D03',type:'Discussion',days:['Tue'],start:'11:00',end:'12:00',status:'Open',delivery:'In person'};
  renderCalendar();
  const dragSectionTo = async (type, sectionNumber, day) => {
    const source = [...calendar.querySelectorAll('.event')].find(element => element.textContent.includes(type) && element.textContent.includes('CPSC'));
    const transfer = new DataTransfer();
    source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer}));
    await new Promise(resolve => setTimeout(resolve,200));
    const destination = [...calendar.querySelectorAll('.calendar-slot')].find(element => element.dataset.calendarDay === day && calendarDrag.slots[Number(element.dataset.slotIndex)].indices.some(index => calendarDrag.sections[index].section === sectionNumber));
    destination.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
    await diskWriteQueue;
  };
  await dragSectionTo('Lecture','002','Tue');
  check(conflictDialog.open && !meetingDialog.open, 'Dragging a lecture onto its discussion must use the normal conflict dialog');
  check(dragPlan.entries.length === 1 && dragEntry.selectedSections.filter(part => part.type === 'Lecture').length === 1 && dragEntry.selectedSections.length === 2, 'A conflicting drag must replace the lecture without duplicating it');
  check(dragEntry.selectedSections[1].section === 'D03' && dragEntry.selectedSections[1].start === '11:00', 'Dragging the lecture must not change the discussion time');
  const collidingBlocks = [...calendar.querySelectorAll('.event.has-conflict')];
  check(collidingBlocks.length === 2 && collidingBlocks.every(block => block.querySelector('.conflict-badge')), 'Both internally conflicting components need warning signs');
  const firstBounds = collidingBlocks[0].getBoundingClientRect(), secondBounds = collidingBlocks[1].getBoundingClientRect();
  check(firstBounds.right <= secondBounds.left + 1 || secondBounds.right <= firstBounds.left + 1, 'Lecture and discussion conflicts must appear side by side');
  check(calendar.querySelectorAll('.event').length === dragEntry.selectedSections.reduce((total, part) => total + part.days.length, 0), 'Multi-day lecture blocks must not be duplicated beyond their published meeting days');
  document.querySelector('#solve-later').click();
  check(calendarConflictGroups().length === 1 && planMetrics(dragPlan).conflicts === 1 && conflictingCourses(dragEntry,dragEntry.selectedSections[0]).some(label => label.includes('Discussion')), 'Internal conflicts must remain in metrics and selected-component details');
  openConflictDialog('change'); document.querySelector('#solve-now').click();
  check(applyConflictResolutionButton.hidden && conflictChoices.querySelector('.change-meeting'), 'Internal conflicts must offer a section change instead of deleting a required component');
  conflictChoices.querySelector('.change-meeting').click();
  await new Promise(resolve => setTimeout(resolve,200));
  change('#change-meeting-options [data-meeting-type="lecture"]','1');
  change('#change-meeting-options [data-meeting-type="discussion"]','4');
  meetingForm.requestSubmit(); await diskWriteQueue;
  check(!calendarConflictGroups().length && !calendar.querySelector('.event.has-conflict'), 'Explicitly choosing a compatible discussion must clear the internal conflict');
  const preservedLecture = JSON.stringify(dragEntry.selectedSections[0]);
  await dragSectionTo('Discussion','D03','Tue');
  check(conflictDialog.open && JSON.stringify(dragEntry.selectedSections[0]) === preservedLecture, 'Moving the discussion onto the lecture must keep the lecture unchanged');
  check(dragPlan.entries.length === 1 && dragEntry.selectedSections.length === 2 && JSON.stringify(backup.entries[0].selectedSections) === originalMeetings, 'Repeated component moves must not append lectures or alter backup plans');
  document.querySelector('#solve-later').click();

  const plainText = '<em data-review-marker>Literal course text</em>';
  const importedPlanner = defaultPlannerStore();
  importedPlanner.calendar.selectedPeriod = {sessionYear: currentYear + 1, term: 't1'};
  importedPlanner.preferences.calendarView = 'week';
  window.confirm = () => true;
  await importPlannerData(new File([JSON.stringify(importedPlanner)], 'planner.json', {type:'application/json'}));
  await diskWriteQueue;
  check(!plansForPeriod().length, 'An empty imported planner must stay empty');
  showPlannerPage('home');
  const lecture = {section:'001',component:'Lecture',days:['Mon'],start:'09:00',end:'10:00',status:'Open',delivery:'In person'};
  const discussion = {...lecture, section:'D01', component:'Discussion', days:['Tue']};
  const lab = {...lecture, section:'L01', component:'Laboratory', days:['Wed'], delivery:'Online'};
  const course = {id:'fixture-course',code:'TEST_V 106',title:plainText,campus:'Vancouver',term:'t1',sections:[lecture, discussion],
    bookingSections:[lecture, {...lecture, section:'002', days:['Tue']}, discussion, lab]};
  const lectureOnly = {...course, id:'single-lecture', code:'TEST_V 107', sections:[lecture], bookingSections:[lecture]};
  const unavailable = {...course, id:'unavailable', code:'TEST_V 108', sections:[], bookingSections:[]};
  const filtered = JSON.parse(JSON.stringify({...lectureOnly, deliveryFilter:'no-online',
    bookingSections:[lecture,{...lecture,section:'005', delivery:'Online'}]}));
  openAddCourseDialog(filtered,[filtered]);
  check(addCourseComponents.querySelector('select').options.length === 2 && !addCourseSubmit.disabled, 'No online should show the one allowed lecture even after JSON transport');
  document.querySelector('#cancel-add-course').click();
  renderSearch([course, lectureOnly, unavailable]);
  check(searchResults.querySelector('p').textContent.startsWith(plainText) && !searchResults.querySelector('[data-review-marker]'), 'Catalogue text must render literally');
  const [addButton, lectureOnlyButton, unavailableButton] = searchResults.querySelectorAll('.add-course');
  lectureOnlyButton.click();
  check(!addCourseSubmit.disabled && addCourseComponents.querySelector('select').value === '0', 'The only section should be selected automatically');
  document.querySelector('#cancel-add-course').click();
  unavailableButton.click();
  check(addCourseRequirements.textContent.includes('No complete set of sections') && addCourseSubmit.disabled, 'An unavailable offering must explain why it cannot be added');
  document.querySelector('#cancel-add-course').click();
  addButton.click();
  document.querySelector('#cancel-add-course').click();
  check(!plansForPeriod().length, 'Cancel must not create an empty schedule plan');
  addButton.click();
  change('#add-course-year', String(currentYear + 2));
  change('#add-course-term', 't2');
  const chooseAddedSections = lectureIndex => {
    const fields = [...addCourseComponents.querySelectorAll('select')];
    check(fields.length === 3 && fields.every(field => field.required), 'Lecture, discussion, and lab all need selections, including across delivery modes');
    fields.forEach((field, index) => {
      field.value = String([lectureIndex,2,3][index]);
      field.dispatchEvent(new Event('change'));
    });
  };
  check(!addCourseRequirements.classList.contains('missing-choices'), 'Do not show red validation before submission');
  check(addCourseRequirements.textContent.includes('lecture section') && !addCourseRequirements.textContent.includes('discussion section'), 'Only the lecture should remain unset');
  addCourseForm.requestSubmit();
  check(addCourseRequirements.classList.contains('missing-choices') && !activePlanEntries().length, 'An incomplete booking must show validation and leave the schedule untouched');
  const lecturePicker = addCourseComponents.querySelector('select');
  lecturePicker.value = '0';
  lecturePicker.dispatchEvent(new Event('change'));
  check(addCourseRequirements.textContent === 'Ready to add to your calendar.', 'Choosing the lecture should complete the booking');
  const nativeScrollIntoView = Element.prototype.scrollIntoView;
  const scrolledTo = [];
  Element.prototype.scrollIntoView = function(options) {
    scrolledTo.push(this);
    return nativeScrollIntoView.call(this, options);
  };
  chooseAddedSections(0);
  check(addCourseRequirements.textContent === 'Ready to add to your calendar.' && !addCourseSubmit.disabled, 'A complete selection must show ready and enable Add to calendar');
  addCourseForm.requestSubmit();
  check(activePlanEntries()[0]?.selectedSections.map(part => part.section).join(',') === '001,D01,L01', 'Adding a class must save all chosen components');
  const addedId = activePlanEntries()[0]?.id;
  check(!addDialog.open && visible('#home-page') && visible('#booking-feedback'), 'Adding a class should stay on results and show confirmation');
  document.querySelector('#view-booked-course').click();
  check(visible('#calendar-page') && location.hash === '#calendar', 'View in calendar must open the calendar');
  check(activeYear === currentYear + 2 && activeTerm === 't2', 'Calendar must open to the year and term chosen in the picker');
  check(scrolledTo.at(-1)?.dataset.entryId === addedId && document.activeElement === scrolledTo.at(-1), 'Calendar must scroll and focus the class just added');
  check([...calendar.querySelectorAll('.recently-added')].length === 3, 'Every displayed component should briefly highlight');
  const savedCredits = plannerStore.transferCredits;
  const takenCourse = {id:'taken-fixture', code:'TEST_V 102', title:'Completed course', credits:3, term:'t2', campus:'Vancouver'};
  markSearchCourseTaken(takenCourse);
  check(validatePlannerStore(plannerStore).completedCourses[0]?.attempts[0].period === null, 'Completed courses added from search must keep an unknown term after normalization');
  const transferFixture = (name, campus, status, code) => normalizedTransferCredit({campus, source:'Other', originalCourse:name, credits:3, application:'program', status, ubcEquivalent:code});
  plannerStore.transferCredits = [
    transferFixture('Award', 'vancouver', 'confirmed', 'TEST_V 110'),
    transferFixture('Duplicate completed course', 'vancouver', 'confirmed', 'TEST_V 102'),
    transferFixture('Okanagan award', 'okanagan', 'confirmed', 'TEST_O 108'),
    transferFixture('Unconfirmed award', 'vancouver', 'unconfirmed', 'TEST_V 109')
  ];
  const auditTotals = auditCreditTotals({campus:'vancouver', requiredCodes:['TEST_V 102','TEST_V 110']});
  check(auditTotals.completedCredits === 3 && auditTotals.program === 3, 'Count known completed and eligible transfer credits once and exclude unconfirmed and other-campus awards');
  check(auditTotals.completed.has('TEST_V 102') && auditTotals.completed.has('TEST_V 110'), 'Completed courses and confirmed equivalents should satisfy named-course matches');
  plannerStore.transferCredits = savedCredits;
  plannerStore.completedCourses = [];
  await new Promise(resolve => setTimeout(resolve, 2600));
  check(!calendar.querySelector('.recently-added'), 'The highlight should disappear after a short interval');
  showPlannerPage('home');
  addButton.click();
  check(addCourseSubmit.textContent.includes('Replace'), 'Rebooking must show that existing sections are replaced');
  chooseAddedSections(1); addCourseForm.requestSubmit();
  const savedCourse = activePlanEntries()[0];
  check(activePlanEntries().length === 1 && savedCourse.selectedSections.map(part => part.section).join(',') === '002,D01,L01', 'Rebooking must replace the old lecture instead of duplicating it');
  check(visible('#home-page') && !addDialog.open && conflictDialog.open && document.querySelector('#conflict-meetings').textContent.includes('09:00'), 'Explain the overlapping time while keeping the search results');
  solveLaterButton.click();
  document.querySelector('#view-booked-course').click();
  check(scrolledTo.at(-1)?.dataset.entryId === addedId && calendar.querySelector('.recently-added.has-conflict'), 'Reveal overlapping meetings after the user closes the conflict prompt');
  const competing = normalizedEntry({...savedCourse, id:'course-with-cross-conflict', course:{...savedCourse.course, code:'TEST 209', canonicalCode:'TEST_V 209'}});
  activePlanEntries().push(competing);
  openConflictDialog('add');
  solveNowButton.click();
  check(conflictChoices.querySelectorAll('.change-meeting').length >= 2, 'Cross-course conflicts should offer alternative sections');
  const removal = [...conflictChoices.querySelectorAll('input')].find(input => input.value === competing.id);
  removal.click(); applyConflictResolutionButton.click();
  check(!activePlanEntries().includes(competing), 'Only the selected course should be removed from the plan');
  if (conflictDialog.open) solveLaterButton.click();
  document.querySelector('#undo-conflict-removal').click();
  check(activePlanEntries().includes(competing), 'Undo should restore the removed course to the same plan');
  activePlanForPeriod().entries = activePlanEntries().filter(entry => entry.id !== competing.id);
  Element.prototype.scrollIntoView = nativeScrollIntoView;
  newSchedulePlanButton.click(); newSchedulePlanButton.click();
  const planB = plansForPeriod().find(plan => plan.name === 'Plan B');
  removeSchedulePlan(planB.id);
  newSchedulePlanButton.click();
  check(plansForPeriod().length === 3 && activePlanForPeriod().name === 'Plan B', 'Creating a plan after deleting B must use the free name');
  activateSchedulePlan(plansForPeriod()[0].id);
  plannerStore.completedCourses.push({id:'completed-record',course:{code:'TEST 100',canonicalCode:'TEST_V 100',title:plainText,campus:'vancouver'},attempts:[]});
  renderCompletedCourses(); showCompletedCourseDetail('completed-record');
  check(details.textContent.includes(plainText) && !document.querySelector('[data-review-marker]'), 'Academic-record text must render literally');
  registrationDetailCache.set(savedCourse.course.canonicalCode, {available:true, prerequisite:'TEST 100 and TEST 101', prerequisiteCodes:['TEST_V 100','TEST_V 101'], corequisite:'TEST 100 and TEST 102', corequisiteCodes:['TEST_V 100','TEST_V 102']});
  renderRegistrationReadiness();
  const relatedChecks = [...registrationReadinessPanel.querySelectorAll('.readiness-item')].filter(row => /: (pre|co)requisite/.test(row.textContent));
  check(relatedChecks.length === 2 && relatedChecks.every(row => row.classList.contains('warning')), 'A partial prerequisite or corequisite match must stay in review');
  renderSearch([], [], 1, 2);
  check(!searchPagination.hidden && !searchPagination.querySelector('[data-direction="next"]').disabled, 'An empty catalogue page must not conceal later pages');
  await diskWriteQueue;

  const originalFetch = window.fetch;
  const writes = [];
  window.fetch = async (url, options) => {
    if (options?.method === 'PUT') {
      writes.push('save');
      await new Promise(resolve => setTimeout(resolve, 50));
      return new Response('{}', {headers:{ETag:'"after-save"'}});
    }
    if (options?.method === 'POST') {
      writes.push(options.headers['If-Match']);
      return new Response('{}', {headers:{ETag:'"after-restore"'}});
    }
    return originalFetch(url, options);
  };
  persistPlannerStore();
  await restorePlannerBackup();
  check(writes.join(',') === 'save,"after-save"' && diskRevision === '"after-restore"', 'Restore must wait for the queued save and use its revision');
  window.fetch = async () => new Response('', {status:412});
  persistPlannerStore(); await diskWriteQueue;
  check(!saveAlert.hidden && saveAlert.textContent.includes('Export your unsaved edits'), 'A stale save must surface recovery instructions');
  window.fetch = originalFetch;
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
                        "--dump-dom", "--virtual-time-budget=20000",
                        f"http://127.0.0.1:{httpd.server_port}{mount}",
                    ], capture_output=True, text=True, timeout=30)
                    self.assertEqual(result.returncode, 0, result.stderr[-1500:])
                    self.assertIn(mount + "api/schedule", requests)
                    suggestion_requests = [urlparse(path) for path in requests if urlparse(path).path.endswith("/api/suggestions")]
                    self.assertEqual([parse_qs(request.query) for request in suggestion_requests], [{"query": ["econ1"]}, {"query": ["microecon"]}])
                    self.assertTrue(all(request.path == mount + "api/suggestions" for request in suggestion_requests))
                    match = re.search(r'<pre id="navigation-test">(.*?)</pre>', result.stdout, re.S)
                    self.assertIsNotNone(match, "Browser test did not finish: " + result.stderr[-1000:])
                    self.assertEqual(match.group(1), "NAVIGATION PASS", match.group(1))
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
