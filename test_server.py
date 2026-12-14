import unittest
from unittest.mock import patch
from pathlib import Path
from urllib.parse import parse_qs, urlparse
import json
import os
import random
import shutil
import subprocess
import tempfile
import server

from server import PROGRAMS, SEARCH_PAGE_SIZE, all_program_requirement_codes, broad_search_courses, build_search_params, calendar_course_codes, calendar_course_registration_details, calendar_elective_credit_requirements, calendar_faculties, calendar_programs, calendar_requirement_codes, calendar_total_degree_credit_requirements, campus_faculties, catalog_courses, close_match_groups, course_subjects, degree_audit_rules, filter_courses_by_scope, matching_delivery_sections, normalize_days, program_courses, resolve_subject, search_candidates, search_courses, terms_to_search


class CourseSearchParameterTests(unittest.TestCase):
    def setUp(self):
        # A subject directory is process-cached in production. Isolate each mock
        # fixture so a previous test cannot provide this test's directory.
        course_subjects.cache_clear()
        self.addCleanup(course_subjects.cache_clear)

    def test_winter_term_search_across_the_subject_directory(self):
        # Use the official directory snapshot when supplied, with no live
        # requests in the regression suite or dependency on which classes run.
        snapshot = os.environ.get("PLANNER_SUBJECT_DIRECTORY_HTML")
        directory = Path(snapshot).read_bytes() if snapshot else b"""
            <option value="1725">Sociology (Vancouver)</option>
            <option value="1556">Sociology (Okanagan)</option>
            <option value="1810">Computer Science (Vancouver)</option>
            <option value="1635">Philosophy (Vancouver)</option>
            <option value="1507">Arts and Science Interdisciplinary Courses (Vancouver)</option>
            <option value="1922">Forestry Online Professional Education (Vancouver)</option>
            <option value="1572">Earth, Environmental, and Geographic Sciences (Okanagan)</option>
        """
        periods = {
            (server.CAMPUSES[campus]["id"], period): (campus, term)
            for term, campuses in server.TERMS.items()
            for campus, period in campuses.items()
        }

        def fake_get(url):
            if url == server.COURSE_SEARCH:
                return directory
            args = parse_qs(urlparse(url).query)
            campus, term = periods[args["campus"][0], args["academic_period"][0]]
            subject_id = args.get("subject", [""])[0]
            title = args.get("title", [""])[0]
            matching = [
                row for row in subjects if row["campus"] == campus
                and (row["id"] == subject_id or row["name"].casefold() == title.casefold())
            ]
            suffix = "V" if campus == "vancouver" else "O"
            number = "100" if term == "t1" else "200"
            cards = "".join(
                f'<article class="relative shadow ubc-card"><span class="field--name-title">Example course</span>'
                f'Course Code: TEST_{suffix} {number}<div data-course-id="{row["id"]}-{term}"></div></article>'
                for row in matching
            )
            return f"Displaying 1 - {len(matching)} of {len(matching)} courses{cards}".encode()

        with patch.dict(server.SEARCH_CANDIDATE_CACHE, clear=True), patch("server.get", side_effect=fake_get):
            subjects = course_subjects()
            self.assertTrue(subjects)
            for subject in subjects:
                for query in (subject["name"], subject["name"] + " courses"):
                    for term in ("t1", "t2"):
                        with self.subTest(query=query, campus=subject["campus"], term=term):
                            groups, *_ = search_candidates(query, term, "", "", "", "", "required", "all", "all", False)
                            expected = (f'{subject["id"]}-{term}', subject["campus"])
                            self.assertIn(expected, [(course["id"], campus) for course, _, campus in groups])
                            self.assertEqual({course_term for _, course_term, _ in groups}, {term})

    def test_randomized_100_course_search_matrix_with_code_full_and_short_queries(self):
        subjects = [
            ("Anthropology", "ANTH"), ("Biology", "BIOL"), ("Biomechanics", "HMKN"),
            ("Chemistry", "CHEM"), ("Computer Science", "CPSC"), ("Economics", "ECON"),
            ("Engineering", "APSC"), ("English", "ENGL"), ("Mathematics", "MATH"),
            ("Philosophy", "PHIL"), ("Political Science", "POLI"), ("Psychology", "PSYC"),
        ]
        rng = random.Random(20260919)
        fixtures = [
            {"name": name, "short": name[:3].lower(), "code": f"{prefix}_{rng.choice(('V', 'O'))} {rng.randint(100, 499)}"}
            for name, prefix in (rng.choice(subjects) for _ in range(100))
        ]

        def course_card(course, course_id):
            return f'<article class="relative shadow ubc-card"><span class="field field--name-title">{course["name"]} Foundations</span>Course Code: {course["code"]}<data-course-id="{course_id}"></article>'

        def fake_get(url):
            number = parse_qs(urlparse(url).query).get("course_number", [""])[0]
            matching = [course for course in fixtures if course["code"].split()[-1] == number]
            cards = "".join(course_card(course, index) for index, course in enumerate(matching))
            return f"Displaying 1 - {len(matching)} of {len(matching)} courses{cards}".encode()

        with patch("server.get", side_effect=fake_get):
            for course in fixtures:
                number = course["code"].split()[-1]
                campus = "vancouver" if "_V " in course["code"] else "okanagan"
                prefix = course["code"].split("_", 1)[0]
                campus_prefix = course["code"].split()[0]
                for query in (number, f'{course["name"]} {number}', f'{course["short"]} {number}', f'{course["short"]}{number}', f'{prefix.lower()}{number}', f'{campus_prefix}{number}'):
                    results = catalog_courses(query, "t1", campus)
                    self.assertIn(course["code"], [result["code"] for result in results], query)

    def test_compact_course_codes_match_spaced_codes_with_campuses_and_suffixes(self):
        for compact, spaced in (("ai100", "ai 100"), ("MATH101", "MATH 101"), ("cpsc110", "cpsc 110"), ("anth100A", "anth 100A"), ("DHYG_V310", "DHYG_V 310"), ("HMKN_O101", "HMKN_O 101")):
            with self.subTest(query=compact):
                self.assertEqual(server.normalize_course_query(compact), spaced)
                self.assertEqual(build_search_params(compact, "t1"), build_search_params(spaced, "t1"))
                self.assertEqual(server.subject_phrase(compact), server.subject_phrase(spaced))
                self.assertEqual(server.requested_subject_query(compact), server.requested_subject_query(spaced))
                self.assertNotIn("title", build_search_params(compact, "t1"))
        for query in ("101", "100A", "2026 planning", "covid19", "chem1000", "Computer Science", "101 eng"):
            with self.subTest(unchanged=query):
                self.assertEqual(server.normalize_course_query(query), query)

    def test_compact_and_spaced_queries_share_the_candidate_cache(self):
        server.SEARCH_CANDIDATE_CACHE.clear()
        try:
            with patch("server.broad_search_courses", return_value=[]) as search, patch("server.resolve_subject", return_value=(None, [])):
                compact = search_candidates("ai100", "auto", "", "", "", "", "required", "all", "all", False)
                spaced = search_candidates("ai 100", "auto", "", "", "", "", "required", "all", "all", False)
                self.assertEqual(compact, spaced)
                search.assert_called_once_with("ai 100", "auto")
        finally:
            server.SEARCH_CANDIDATE_CACHE.clear()

    def test_ai100_returns_ai100_without_unrelated_number_matches(self):
        html = 'Displaying 1 - 2 of 2 courses' + ''.join(
            f'<article class="relative shadow ubc-card"><span class="field--name-title">{title}</span>Course Code: {code}<div data-course-id="{index}"></div></article>'
            for index, (code, title) in enumerate((("AI_V 100", "Introduction to Artificial Intelligence"), ("ECON_V 100", "Economics")))
        )
        with patch("server.get", return_value=html.encode()), patch("server.course_subjects", return_value=[]):
            spaced = catalog_courses("ai 100", "t1", "vancouver")
            compact = catalog_courses("ai100", "t1", "vancouver")
            self.assertEqual(compact, spaced)
            self.assertEqual([course["code"] for course in compact], ["AI_V 100"])

    def test_advanced_options_css_respects_the_hidden_attribute(self):
        styles = Path(__file__).with_name("styles.css").read_text()
        self.assertIn(".advanced-options[hidden] { display:none; }", styles)

    def test_responsive_layout_uses_distinct_desktop_tablet_and_phone_grids(self):
        styles = Path(__file__).with_name("styles.css").read_text()
        page = Path(__file__).with_name("index.html").read_text()
        self.assertIn("@media (min-width:1280px)", styles)
        self.assertIn(".workspace { grid-template-columns:1fr; gap:28px; }", styles)
        self.assertIn(".sidebar { grid-template-columns:repeat(4,minmax(0,1fr)); align-items:start; }", styles)
        self.assertIn(".sidebar,.sidebar-column { display:grid; gap:16px; min-width:0; }", styles)
        self.assertIn("@media (min-width:721px) and (max-width:1279px)", styles)
        self.assertIn("@media (max-width:720px)", styles)
        self.assertIn(".sidebar { grid-template-columns:repeat(2,minmax(0,1fr));", styles)
        self.assertNotIn("@media (max-width:1200px) { .sidebar", page)

    def test_responsive_layout_prevents_cards_and_scenario_controls_from_overflowing_the_viewport(self):
        styles = Path(__file__).with_name("styles.css").read_text()
        self.assertIn("html,body { max-width:100%; overflow-x:hidden; }", styles)
        self.assertIn(".workspace { display:grid; grid-template-columns:minmax(0,1fr) 310px; gap:22px; align-items:start; min-width:0; }", styles)
        self.assertIn(".sidebar,.sidebar-column { display:grid; gap:16px; min-width:0; }", styles)
        self.assertIn(".scenario-heading h2,.scenario-select { min-width:0; overflow-wrap:anywhere; }", styles)
        self.assertIn("@media (max-width:420px)", styles)
        self.assertIn(".scenario-controls label,.scenario-controls button { flex:1 1 100%; width:100%; }", styles)

    def test_scope_picker_offers_all_courses_in_the_discipline(self):
        page = Path(__file__).with_name("index.html").read_text()
        self.assertIn('<option value="all">All courses in this discipline</option>', page)

    def test_zero_result_close_match_heading_is_large_bold_and_black(self):
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn("No courses matched your exact search, but these are close.", app)
        self.assertIn("color:#000;font-size:1.15rem;font-weight:800", app)
        self.assertNotIn("Subject matches:", app)

    def test_search_frontend_is_cache_busted_after_local_server_restarts(self):
        page = Path(__file__).with_name("index.html").read_text()
        server = Path(__file__).with_name("server.py").read_text()
        self.assertRegex(page, r'src="app\.js\?v=[\w-]+"')
        self.assertIn('self.send_header("Cache-Control", "no-store, max-age=0")', server)

    def test_local_server_logging_never_blocks_on_reverse_dns(self):
        server = Path(__file__).with_name("server.py").read_text()
        self.assertIn("def address_string(self):", server)
        self.assertIn("return self.client_address[0]", server)
        self.assertIn("class LocalThreadingHTTPServer(ThreadingHTTPServer):", server)
        self.assertIn("TCPServer.server_bind(self)", server)
        self.assertIn("self.server_name, self.server_port = self.server_address[:2]", server)

    def test_selected_component_can_remove_its_entire_course_with_a_red_hover_button(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn("Remove ${escapeHTML(course.code)} from ${escapeHTML(plan.name)}", app)
        self.assertIn("activePlanForPeriod(course.entry.period.sessionYear, course.entry.period.term).entries =", app)
        self.assertIn("persistPlannerStore();", app)
        self.assertIn(".remove-course:hover { background:#b42318", page)

    def test_search_results_can_add_a_selected_section_to_any_planning_period(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="add-course-dialog"', page)
        self.assertIn('id="add-course-version"', page)
        self.assertIn('id="add-course-components"', page)
        self.assertIn('id="add-course-year"', page)
        self.assertIn('id="add-course-term"', page)
        self.assertIn(".add-course:hover { background:#18794e", page)
        self.assertIn('data-course-index="${index}"', app)
        self.assertIn("sourceFetchedAt: isoNow()", app)
        self.assertIn("classForEntry(entry.id)", app)

    def test_search_results_can_mark_a_course_as_already_taken_with_an_orange_hover_action(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn("Class taken already", app)
        self.assertIn("result-card-actions", app)
        self.assertIn(".mark-course-taken:hover { background:#d97706", page)
        self.assertIn("function markSearchCourseTaken(course)", app)
        self.assertIn('source: "course-search"', app)
        self.assertIn("function bindTakenCourseButtons(pageCourses)", app)
        self.assertIn("bindTakenCourseButtons(pagedResults);", app)

    def test_taken_search_course_has_a_green_check_and_confirmation_before_removal(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="remove-taken-dialog"', page)
        self.assertIn('id="cancel-remove-taken"', page)
        self.assertIn('id="confirm-remove-taken"', page)
        self.assertIn("Yes, remove class", page)
        self.assertIn(".mark-course-taken.is-taken { background:#18794e", page)
        self.assertIn("function searchCourseTakenRecord(course)", app)
        self.assertIn("mark-course-taken is-taken", app)
        self.assertIn("function openRemoveTakenDialog(course)", app)
        self.assertIn("function removeSearchCourseFromHistory()", app)
        self.assertIn("plannerStore.completedCourses = plannerStore.completedCourses.filter", app)
        self.assertIn("cancelRemoveTakenButton.addEventListener", app)
        self.assertIn("confirmRemoveTakenButton.addEventListener", app)

    def test_taken_search_courses_cannot_be_added_to_the_calendar(self):
        app = Path(__file__).with_name("app.js").read_text()
        cards = app[app.index("function courseCards(courses)"):app.index("function bindCourseDescriptionButtons()")]
        self.assertIn('addAction = taken ? ""', cards)
        self.assertIn('const taken = Boolean(searchCourseTakenRecord(course))', cards)
        self.assertIn('${addAction}${takenAction}', cards)

    def test_removing_history_or_clearing_planner_refreshes_taken_search_indicators(self):
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn("function refreshSearchTakenIndicators()", app)
        self.assertIn("if (pagedResults.length) renderResultPage();", app)
        remove_record = app[app.index("function removeCompletedCourse(recordId, resetSelectedDetail = false)"):app.index("function auditMatchesProfile")]
        self.assertIn("refreshSearchTakenIndicators();", remove_record)
        clear_planner = app[app.index("function clearAllHistoryAndCalendar()"):app.index("async function loadFaculties(campus)")]
        self.assertIn("plannerStore.completedCourses = [];", clear_planner)
        self.assertIn("refreshSearchTakenIndicators();", clear_planner)

    def test_browser_planner_store_validates_migrates_and_persists_calendar_entries(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('const PLANNER_STORAGE_KEY = "ubc-course-finder-planner", PLANNER_RECOVERY_STORAGE_KEY = "ubc-course-finder-planner-recovery", PLANNER_DISK_STORAGE_ENDPOINT = "api/schedule", PLANNER_SCHEMA_VERSION = 5', app)
        self.assertIn("function validatePlannerStore(value)", app)
        self.assertIn("function migrateLegacyCalendar(value)", app)
        self.assertIn("selectedSections", app)
        self.assertIn("sourceFetchedAt", app)
        self.assertIn("scheduleStatus", app)
        self.assertIn("window.addEventListener(\"storage\"", app)
        self.assertIn("function conflictingCourses(entry, component)", app)
        self.assertIn("function markCourseCompleted(course)", app)
        self.assertIn('id="calendar-storage-status"', page)
        self.assertIn(".complete-course", page)

    def test_schedule_scenarios_load_and_save_through_the_local_disk_snapshot(self):
        app = Path(__file__).with_name("app.js").read_text()
        server = Path(__file__).with_name("server.py").read_text()
        self.assertIn('PLANNER_DISK_STORAGE_ENDPOINT = "api/schedule"', app)
        self.assertIn("function hydratePlannerFromDisk()", app)
        self.assertIn('fetch(PLANNER_DISK_STORAGE_ENDPOINT, { cache: "no-store" })', app)
        persist = app[app.index("function persistPlannerStore"):app.index("function exportPlannerData")]
        self.assertIn('method: "PUT"', persist)
        self.assertIn("Saving to ubcschedule.json…", persist)
        self.assertIn('SCHEDULE_FILE = PLANNER_DATA_DIR / "ubcschedule.json"', server)
        self.assertIn("def load_local_schedule():", server)
        self.assertIn("def save_local_schedule(schedule, expected=None):", server)
        self.assertIn('parsed.path == "/api/schedule"', server)
        self.assertIn("def do_PUT(self):", server)

    def test_schedule_backup_preserves_the_previous_snapshot_and_recovers_from_a_bad_primary_file(self):
        with tempfile.TemporaryDirectory() as directory:
            primary = Path(directory) / "ubcschedule.json"
            backup = Path(directory) / "ubcschedulebackup.json"
            previous, incoming = {"saved": "previous"}, {"saved": "incoming"}
            primary.write_text(json.dumps(previous), encoding="utf-8")
            with patch.object(server, "SCHEDULE_FILE", primary), patch.object(server, "SCHEDULE_BACKUP_FILE", backup):
                server.save_local_schedule(incoming)
                self.assertEqual(previous, json.loads(backup.read_text(encoding="utf-8")))
                primary.write_text("{not valid json", encoding="utf-8")
                recovered, source = server.load_local_schedule_with_source()
                self.assertEqual(previous, recovered)
                self.assertEqual("backup", source)
                self.assertEqual(previous, server.restore_local_schedule_backup())
                self.assertEqual(previous, json.loads(primary.read_text(encoding="utf-8")))

    def test_external_schedule_directory_is_created_and_both_unusable_snapshots_start_a_new_planner(self):
        with tempfile.TemporaryDirectory() as directory:
            data_dir = Path(directory) / "mounted-data"
            primary, backup = data_dir / "ubcschedule.json", data_dir / "ubcschedulebackup.json"
            with patch.object(server, "SCHEDULE_FILE", primary), patch.object(server, "SCHEDULE_BACKUP_FILE", backup):
                server.save_local_schedule({"stored": "in-mounted-data"})
                self.assertTrue(primary.exists())
                self.assertTrue(backup.exists())
                primary.write_text("{bad", encoding="utf-8")
                backup.write_text("[not an object]", encoding="utf-8")
                schedule, source = server.load_local_schedule_with_source()
                self.assertEqual({}, schedule)
                self.assertEqual("new", source)

    def test_schedule_backup_button_and_server_restore_endpoint_are_present(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        server_source = Path(__file__).with_name("server.py").read_text()
        self.assertIn('id="restore-planner-backup"', page)
        self.assertIn("function restorePlannerBackup()", app)
        self.assertIn('fetch("api/schedule/restore-backup", { method: "POST", headers: { "If-Match": diskRevision } })', app)
        self.assertIn('SCHEDULE_BACKUP_FILE = PLANNER_DATA_DIR / "ubcschedulebackup.json"', server_source)
        self.assertIn("def restore_local_schedule_backup(expected=None):", server_source)
        self.assertIn('path != "/api/schedule/restore-backup"', server_source)

    def test_container_configuration_uses_an_external_data_volume_for_schedule_json(self):
        server_source = Path(__file__).with_name("server.py").read_text()
        dockerfile = Path(__file__).with_name("Dockerfile").read_text()
        compose = Path(__file__).with_name("compose.yaml").read_text()
        ignored = Path(__file__).with_name(".dockerignore").read_text()
        self.assertIn('PLANNER_DATA_DIR = Path(os.environ.get("PLANNER_DATA_DIR") or Path(__file__).parent)', server_source)
        self.assertIn('SCHEDULE_FILE = PLANNER_DATA_DIR / "ubcschedule.json"', server_source)
        self.assertIn("FROM python:3.12-alpine", dockerfile)
        self.assertIn('VOLUME ["/data"]', dockerfile)
        self.assertIn('PLANNER_HOST=0.0.0.0', dockerfile)
        self.assertIn('"${PLANNER_DATA_DIR:-./planner-data}:/data"', compose)
        self.assertIn('"127.0.0.1:${HOST_PORT:-8000}:8000"', compose)
        self.assertIn("ubcschedule.json", ignored)
        self.assertIn("ubcschedulebackup.json", ignored)

    def test_docker_compose_configuration_renders_the_local_only_data_volume_when_available(self):
        docker = shutil.which("docker")
        if not docker:
            self.skipTest("Docker CLI is not installed.")
        completed = subprocess.run([docker, "compose", "config"], cwd=Path(__file__).parent, text=True, capture_output=True, timeout=30)
        if completed.returncode:
            self.skipTest(f"Docker Compose is unavailable: {completed.stderr.strip()}")
        self.assertIn("target: /data", completed.stdout)
        self.assertIn("host_ip: 127.0.0.1", completed.stdout)
        self.assertIn("read_only: true", completed.stdout)
        self.assertIn("- /tmp", completed.stdout)

    def test_docker_runtime_contains_only_application_assets_and_never_bundles_schedule_json(self):
        dockerfile = Path(__file__).with_name("Dockerfile").read_text()
        ignored = Path(__file__).with_name(".dockerignore").read_text()
        self.assertIn("COPY server.py app.js index.html styles.css favicon.svg ./", dockerfile)
        self.assertNotIn("COPY .", dockerfile)
        self.assertIn("HEALTHCHECK", dockerfile)
        self.assertIn("ubcschedule.json", ignored)
        self.assertIn("ubcschedulebackup.json", ignored)

    def test_planner_safeguards_version_and_bound_imports_with_confirmed_transfer_equivalencies(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        server = Path(__file__).with_name("server.py").read_text()
        self.assertIn("MAX_PLANNER_IMPORT_BYTES = 1_000_000", app)
        self.assertIn("MAX_PLANNER_RECORDS = 1_000", app)
        self.assertIn("function normalizedTransferCredit(value)", app)
        self.assertIn("function confirmedTransferCodeSet()", app)
        self.assertIn("function normalizedEquivalencyRule(value)", app)
        self.assertIn("function equivalentCourseCodes(code)", app)
        self.assertIn("new Blob([JSON.stringify(imported)]).size > MAX_PLANNER_IMPORT_BYTES", app)
        self.assertIn('id="transfer-credit-form"', page)
        self.assertIn('id="transfer-credits"', page)
        self.assertIn('role="grid" aria-label="Weekly course calendar"', page)
        self.assertIn("RULES_DATA_VERSION =", server)
        self.assertIn('"ruleMetadata": rule_metadata', server)

    def test_audit_rule_metadata_distinguishes_exact_rules_from_reference_lists(self):
        server = Path(__file__).with_name("server.py").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('"namedCourseConfidence": "exact" if exact_named_requirements else "reference"', server)
        self.assertIn('audit.ruleMetadata.namedCourseConfidence === "exact"', app)
        self.assertNotIn("rules ${audit.ruleMetadata.version}", app)

    def test_schedule_scenarios_are_term_specific_capped_and_selectable_when_adding_courses(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn("MAX_SCHEDULE_PLANS = 4", app)
        self.assertIn("function plansForPeriod(year = activeYear, term = activeTerm, create = false)", app)
        self.assertIn("function activePlanForPeriod(year = activeYear, term = activeTerm)", app)
        self.assertIn("function createSchedulePlan(duplicate = false, direct = false)", app)
        self.assertIn("function planMetrics(plan)", app)
        self.assertIn("function populateAddPlans()", app)
        self.assertIn("plannerStore.calendar.activePlanIds[periodKey(year, term)] = plan.id", app)
        self.assertIn('id="schedule-plan"', page)
        self.assertIn('id="schedule-comparison"', page)
        self.assertIn('id="add-course-plan"', page)
        self.assertIn('id="add-schedule-scenario"', page)
        self.assertIn('addScheduleScenarioButton.addEventListener("click", () => createSchedulePlan(false, true))', app)
        self.assertIn('newSchedulePlanButton.addEventListener("click", () => createSchedulePlan(false, true))', app)
        self.assertIn('duplicateSchedulePlanButton.addEventListener("click", () => createSchedulePlan(true, true))', app)
        self.assertIn("addScheduleScenarioButton.disabled = plans.length >= MAX_SCHEDULE_PLANS", app)
        self.assertIn("UBC Registration Guidance", page)

    def test_schedule_scenario_rows_switch_plans_and_offer_per_plan_removal(self):
        app = Path(__file__).with_name("app.js").read_text()
        styles = Path(__file__).with_name("styles.css").read_text()
        scenario_controls = app[app.index("function renderScenarioControls"):app.index("function clonePlanEntry")]
        self.assertIn('select.className = "scenario-select"', scenario_controls)
        self.assertIn('select.addEventListener("click", () => activateSchedulePlan(plan.id))', scenario_controls)
        self.assertIn('remove.className = "scenario-remove"', scenario_controls)
        self.assertIn('remove.addEventListener("click", () => removeSchedulePlan(plan.id))', scenario_controls)
        self.assertIn("function activateSchedulePlan(planId)", app)
        self.assertIn('function removeSchedulePlan(planId = "")', app)
        self.assertIn('removeSchedulePlanButton.addEventListener("click", () => removeSchedulePlan())', app)
        self.assertIn("const removedIndex = plans.findIndex(candidate => candidate.id === plan.id)", app)
        self.assertIn("(remainingPlans[removedIndex - 1] || remainingPlans[0]).id", app)
        self.assertIn(".scenario-select:hover", styles)
        self.assertIn(".scenario-remove:hover:not(:disabled)", styles)

    def test_calendar_sidebar_contains_only_calendar_tools(self):
        page = Path(__file__).with_name("index.html").read_text()
        sidebar = page[page.index('<aside class="sidebar">'):page.index('</aside>')]
        for tool in ('id="details"', 'id="schedule-comparison"', 'id="planned-courses"', 'id="completed-courses"'):
            self.assertIn(tool, sidebar)
        for tool in ('id="registration-readiness"', 'id="transfer-credits"', 'id="degree-audit"', 'class="source-card"'):
            self.assertNotIn(tool, sidebar)

    def test_new_planners_start_without_seed_courses_or_scenarios(self):
        app = Path(__file__).with_name("app.js").read_text()
        schedule_file = Path(__file__).with_name("ubcschedule.json")
        self.assertNotIn("seedCalendarEntries", app)
        self.assertIn('plansByPeriod: {}, activePlanIds: {}', app)
        self.assertIn('No schedule scenarios yet. Choose New plan to begin.', app)
        self.assertTrue(schedule_file.exists())
        self.assertIsInstance(__import__("json").loads(schedule_file.read_text()), dict)

    def test_calendar_scenario_buttons_create_and_activate_empty_or_copied_plans(self):
        app = Path(__file__).with_name("app.js").read_text()
        create_plan = app[app.index("function createSchedulePlan"):app.index("function removeSchedulePlan")]
        self.assertIn("const sourcePlan = activePlanForPeriod();", create_plan)
        self.assertIn("duplicate && sourcePlan ? sourcePlan.entries.map(clonePlanEntry) : []", create_plan)
        self.assertIn("plannerStore.calendar.activePlanIds[periodKey()] = plan.id", create_plan)

    def test_completed_courses_are_displayed_next_to_selected_component(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        styles = Path(__file__).with_name("styles.css").read_text()
        self.assertIn('id="completed-courses-title">Previously taken classes</h2>', page)
        self.assertIn('id="completed-courses"', page)
        self.assertIn(".sidebar { grid-template-columns:repeat(2,minmax(0,1fr));", styles)
        self.assertIn("function renderCompletedCourses()", app)
        self.assertIn("renderCompletedCourses();", app)
        self.assertIn('data-completed-course-id="${escapeHTML(record.id)}"', app)
        self.assertIn("function removeCompletedCourse(recordId, resetSelectedDetail = false)", app)
        self.assertIn("plannerStore.completedCourses = plannerStore.completedCourses.filter(item => item.id !== recordId)", app)
        self.assertIn(".remove-completed-course:hover,.remove-record-detail:hover { background:#b42318", page)

    def test_academic_record_orders_calendar_classes_first_and_completed_classes_open_actions(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertLess(page.index('id="planned-courses-title"'), page.index('id="completed-courses-title"'))
        self.assertIn('class="completed-course-select"', app)
        self.assertIn("function showCompletedCourseDetail(recordId)", app)
        self.assertIn("Bring up in search", app)
        self.assertIn("Remove from record", app)
        self.assertIn('details.querySelector(".record-search").addEventListener', app)
        self.assertIn("searchAuditCourse(record.course.code)", app)
        self.assertIn('details.querySelector(".remove-record-detail").addEventListener', app)
        self.assertIn("removeCompletedCourse(record.id, true)", app)
        self.assertIn(".record-search:hover { background:var(--primary)", page)

    def test_academic_record_uses_separate_cards_for_calendar_transfer_and_history(self):
        page = Path(__file__).with_name("index.html").read_text()
        self.assertNotIn(".completed-course-record,.planned-course-record { border-top", page)
        self.assertIn('.completed-course-select,.planned-course-record { width:100%; border:0;', page)
        self.assertNotIn(".completed-course-select,.planned-course-record { width:100%; border-right", page)
        self.assertRegex(page, r'href="styles\.css\?v=[^"\s]+"')
        self.assertIn('<section class="detail-card" aria-labelledby="planned-courses-title">', page)
        self.assertIn('<section class="detail-card" aria-labelledby="transfer-credits-title">', page)
        self.assertIn('<section class="detail-card" aria-labelledby="completed-courses-title">', page)
        self.assertLess(page.index('id="planned-courses"'), page.index('id="transfer-credits"'))
        self.assertLess(page.index('id="completed-courses"'), page.index('id="transfer-credits"'))

    def test_registration_readiness_surfaces_local_and_workday_recheck_checks(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="registration-readiness-title">Registration checks</h2>', page)
        self.assertIn('id="refresh-registration-readiness"', page)
        self.assertIn("UBC Course Modes of Delivery", page)
        self.assertIn("function renderRegistrationReadiness()", app)
        self.assertIn("function registrationDuplicateMessages(entries)", app)
        self.assertIn("calendarConflictGroups(entries)", app)
        self.assertIn('"Credit totals"', app)
        self.assertIn('"Recheck in Workday"', app)
        self.assertIn("function refreshRegistrationReadiness()", app)
        self.assertIn("api/registration-readiness?", app)
        self.assertIn("refreshRegistrationReadinessButton.addEventListener", app)

    def test_calendar_registration_parser_extracts_public_eligibility_notes(self):
        calendar_course_registration_details.cache_clear()
        fixture = "ECON_V 327 (3) Introduction to Empirical Methods. Registration restricted to students in the Bachelor of International Economics Program. Credit will be granted for only one of ECON_V 325, ECON_V 327, STAT_V 200. Prerequisite: One of ECON_V 101, ECON_V 310. Corequisite: MATH_V 101. ECON_V 328 (3) Methods of Empirical Research."
        with patch("server.get", return_value=fixture.encode()) as fetch:
            detail = calendar_course_registration_details("ECON_V 327", "vancouver")
        self.assertTrue(detail["available"])
        self.assertEqual(3.0, detail["credits"])
        self.assertIn("ECON_V 101", detail["prerequisiteCodes"])
        self.assertIn("MATH_V 101", detail["corequisiteCodes"])
        self.assertIn("ECON_V 325", detail["duplicateCreditCodes"])
        self.assertIn("Registration restricted", detail["restriction"])
        self.assertIn("course-descriptions/subject/econv", fetch.call_args.args[0])

    def test_registration_parser_reports_one_missing_subject_without_failing_the_batch(self):
        calendar_course_registration_details.cache_clear()
        with patch("server.get", side_effect=OSError("not found")):
            detail = calendar_course_registration_details("MDPR_O 100", "okanagan")
        self.assertFalse(detail["available"])
        self.assertEqual("MDPR_O 100", detail["code"])

    def test_registration_parser_supports_okanagan_dash_course_headings(self):
        calendar_course_registration_details.cache_clear()
        fixture = "HMKN_O - 101 (3) Biomechanics. Prerequisite: BIOL_O 116. HMKN_O - 102 (3) Another course."
        with patch("server.get", return_value=fixture.encode()):
            detail = calendar_course_registration_details("HMKN_O 101", "okanagan")
        self.assertTrue(detail["available"])
        self.assertEqual(3.0, detail["credits"])
        self.assertEqual(["BIOL_O 116"], detail["prerequisiteCodes"])

    def test_academic_record_lists_planned_classes_and_opens_their_calendar_details(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="planned-courses-title">Classes in calendar</h2>', page)
        self.assertIn('id="planned-courses"', page)
        self.assertIn(".completed-course-select:hover strong,.planned-course-record:hover strong { color:var(--primary)", page)
        self.assertIn("function renderPlannedCourses()", app)
        self.assertIn('button.dataset.plannedCourseId = entry.id', app)
        self.assertIn('function selectPlannedCourse(entryId, planId = "", selectedPeriodKey = "")', app)
        self.assertIn("plannerStore.calendar.selectedPeriod = { sessionYear: activeYear, term: activeTerm };", app)
        self.assertIn("showDetail(courseForEntry(entry), entry.selectedSections[0]);", app)
        render_calendar = app[app.index("function renderCalendar()"):app.index("function changeCalendarPeriod()")]
        self.assertIn("renderPlannedCourses();", render_calendar)

    def test_planner_history_and_calendar_can_only_be_cleared_after_confirmation(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="clear-planner"', page)
        self.assertIn('id="clear-planner-dialog"', page)
        self.assertIn('id="cancel-clear-planner"', page)
        self.assertIn('id="confirm-clear-planner"', page)
        self.assertIn("Clear all planner data?", page)
        self.assertIn(".clear-planner:hover { background:#b42318", page)
        self.assertIn("function clearAllHistoryAndCalendar()", app)
        self.assertIn("plannerStore = defaultPlannerStore();", app)
        self.assertIn("plannerStore.calendar.plansByPeriod = {};", app)
        self.assertIn("plannerStore.completedCourses = [];", app)
        self.assertIn("plannerStore.degreeAudit = null;", app)
        self.assertIn("function resetSearchInterface()", app)
        self.assertIn("searchInput.value = \"\";", app)
        self.assertIn("resetProgram();", app)
        self.assertIn("cancelClearPlannerButton.addEventListener", app)
        self.assertIn("confirmClearPlannerButton.addEventListener", app)

    def test_degree_audit_tracks_named_courses_and_electives_as_credit_totals_only(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        server = Path(__file__).with_name("server.py").read_text()
        self.assertIn('id="degree-audit"', page)
        self.assertIn('id="refresh-degree-audit"', page)
        self.assertIn("function renderDegreeAudit()", app)
        self.assertIn("function loadDegreeAudit()", app)
        self.assertIn("electiveCreditRequirements", app)
        self.assertIn("programCreditRequirements", app)
        self.assertIn("function creditTracker", app)
        self.assertIn("General transfer credit remains informational until you classify it", app)
        self.assertIn('parsed.path == "/api/degree-audit"', server)
        self.assertIn("def degree_audit_rules", server)
        self.assertIn("TRANSFER_CREDITS_URL", server)

    def test_degree_audit_named_courses_are_underlined_actions_that_search_the_catalog(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn(".audit-course-search", page)
        self.assertIn("text-decoration:underline", page)
        self.assertIn('course.dataset.auditCourse = code', app)
        self.assertIn('button[data-audit-course]', app)
        self.assertIn("function searchAuditCourse(code)", app)
        self.assertIn("searchInput.value = displayCourseCode(code);", app)
        self.assertIn("searchForm.requestSubmit();", app)

    def test_degree_audit_uses_all_bie_named_requirements_and_parses_plain_elective_totals(self):
        with patch("server.calendar_total_degree_credit_requirements", return_value=(120,)), patch("server.calendar_elective_credit_requirements", return_value=(6,)):
            codes, label, source, elective_credits, total_credits, exact_named_requirements = degree_audit_rules("faculty:Vancouver School of Economics", "bie", "Bachelor of International Economics (BIE)")
        self.assertIn("ECON_V 328", codes)
        self.assertEqual("Bachelor of International Economics (BIE)", label)
        self.assertIn("bachelor-international-economics", source)
        self.assertEqual((6,), elective_credits)
        self.assertEqual((120,), total_credits)
        self.assertTrue(exact_named_requirements)
        calendar_elective_credit_requirements.cache_clear()
        with patch("server.get", return_value=b"Students complete 6 credits of electives and 3 credits of electives."):
            self.assertEqual((3, 6), calendar_elective_credit_requirements("https://calendar.example/audit"))
        calendar_total_degree_credit_requirements.cache_clear()
        with patch("server.get", return_value=b"Students must complete a minimum of 120 credits for the degree."):
            self.assertEqual((120,), calendar_total_degree_credit_requirements("https://calendar.example/credits"))

    def test_degree_total_parser_ignores_small_program_subtotals(self):
        calendar_total_degree_credit_requirements.cache_clear()
        with patch("server.get", return_value=b"The program requires completion of 20 credits in core coursework. Students must complete a minimum of 120 credits for the degree."):
            self.assertEqual((120,), calendar_total_degree_credit_requirements("https://calendar.example/degree-total"))

    def test_course_campus_brand_has_an_accessible_reusable_vector_logo(self):
        page = Path(__file__).with_name("index.html").read_text()
        server = Path(__file__).with_name("server.py").read_text()
        self.assertIn("<title>Course Campus</title>", page)
        self.assertIn('<h1 class="brand-lockup">', page)
        self.assertIn('aria-label="Course Campus home"', page)
        self.assertEqual(page.count('id="course-campus-mark"'), 1)
        self.assertEqual(page.count('<use href="#course-campus-mark" />'), 2)
        self.assertNotIn("UBC Course Planning Tool", page)
        self.assertNotIn("Second-year schedule", page)
        self.assertIn("Serving Course Campus", server)

    def test_planner_data_can_be_exported_as_a_versioned_json_download(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="export-planner"', page)
        self.assertIn("function exportPlannerData()", app)
        self.assertIn("JSON.stringify(data)", app)
        self.assertIn('type: "application/json"', app)
        self.assertIn("URL.createObjectURL(blob)", app)
        self.assertIn("ubc-course-planning-tool-${exportedAt.slice(0, 10)}.json", app)

    def test_save_and_restore_navigation_menu_contains_the_existing_planner_actions(self):
        page = Path(__file__).with_name("index.html").read_text()
        styles = Path(__file__).with_name("styles.css").read_text()
        self.assertIn('<header class="site-header">', page)
        self.assertIn('<nav class="site-nav" aria-label="Planner navigation">', page)
        self.assertIn('<a class="home-link" href="#home" data-view="home" aria-current="page">Home</a>', page)
        self.assertIn('<details class="save-restore-menu">', page)
        self.assertIn('<summary>Save and Restore</summary>', page)
        menu_start = page.index('<details class="save-restore-menu">')
        menu_end = page.index('</details>', menu_start)
        menu = page[menu_start:menu_end]
        self.assertIn('id="export-planner"', menu)
        self.assertIn('id="import-planner"', menu)
        self.assertIn('id="restore-planner-backup"', menu)
        self.assertIn('id="import-planner-file"', menu)
        self.assertIn(".save-restore-menu[open] summary", styles)
        self.assertIn(".home-link:hover", styles)
        self.assertIn(".planner-data-actions { position:absolute;", styles)

    def test_planner_json_import_uses_a_file_picker_and_validates_before_replacing_data(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="import-planner"', page)
        self.assertIn('id="import-planner-file" type="file" accept="application/json,.json"', page)
        self.assertIn("function importablePlannerStore(value)", app)
        self.assertIn("function importPlannerData(file)", app)
        self.assertIn("JSON.parse(await file.text())", app)
        self.assertIn("window.confirm(`Import ${summary}?", app)
        self.assertIn("applyImportedPlannerStore(raw);", app)
        self.assertIn("importPlannerFile.addEventListener(\"change\"", app)

    def test_nearest_term_only_offers_open_sections_but_future_planning_shows_all(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="add-course-availability-note"', page)
        self.assertIn("function currentPlanningPeriod(now = new Date())", app)
        self.assertIn("!isNearestPlanningPeriod() || /^open$/i.test(section.status)", app)
        self.assertIn("selectedPlanningYear(addCourseYear,", app)
        self.assertIn("addCourseTerm.addEventListener(\"change\", () => refreshAddOptions())", app)

    def test_course_selection_allows_conflicts_for_later_resolution(self):
        app = Path(__file__).with_name("app.js").read_text()
        self.assertNotIn("function sectionConflictsWithPlanningPeriod(course, section", app)
        self.assertIn("function selectableSections(course)", app)
        self.assertIn("deliveryMatches(section, course.deliveryFilter)", app)
        self.assertIn('openConflictDialog("add")', app)

    def test_import_and_add_conflicts_offer_resolution_or_visible_later_warning(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="conflict-dialog"', page)
        self.assertIn('id="solve-later"', page)
        self.assertIn('id="solve-now"', page)
        self.assertIn('id="apply-conflict-resolution"', page)
        self.assertIn("function calendarConflictGroups(entries = activePlanEntries())", app)
        self.assertIn("function calendarEventLayouts(courses)", app)
        self.assertIn("function openConflictDialog(source)", app)
        self.assertIn("function applyConflictResolution()", app)
        self.assertIn('openConflictDialog("import")', app)
        self.assertIn("has-conflict", app)
        self.assertIn("conflict-badge", app)
        self.assertIn("--overlap-count", app)

    def test_add_course_dialog_has_a_container_for_published_components(self):
        page = Path(__file__).with_name("index.html").read_text()
        self.assertIn('id="add-course-components"', page)

    def test_course_search_day_labels_are_normalized_before_calendar_placement(self):
        self.assertEqual(normalize_days(["Monday", "T", "R", "Friday"]), ["Mon", "Tue", "Thu", "Fri"])
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn("function normalizeMeetingDays(values)", app)
        self.assertIn("const meetingDays = normalizeMeetingDays(component.days)", app)
        self.assertIn("days: normalizeMeetingDays(section.days)", app)

    def test_search_results_are_compact_and_paginated_in_groups_of_nine(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="search-pagination"', page)
        self.assertIn(".sections-collapse", page)
        self.assertIn("const RESULTS_PER_PAGE = 9, PAGE_NUMBER_WINDOW = 5;", app)
        self.assertIn("renderSearch(data.courses, data.closeCourses, data.page, data.pageCount)", app)
        self.assertIn('<details class="sections-collapse">', app)
        self.assertIn("${sections.length} meeting option", app)
        self.assertNotIn("const preview = sections[0]", app)
        self.assertIn("renderPagination();", app)

    def test_catalogue_card_parser_preserves_the_official_course_description(self):
        course_card = '''<article class="relative shadow ubc-card"><span class="field field--name-title">Introduction to Cultural Anthropology</span>Course Code: ANTH_V 100A<div class="gap-4 my-2"><div><h4>Campus</h4><p class="mt-0 text-sm">Vancouver</p></div><div><h4>Subject</h4><p class="mt-0 text-sm">Anthropology (Vancouver)</p></div><div><h4>Credits</h4><p class="mt-0 text-sm">3.00</p></div></div><p>Basic concepts and methods of anthropology; culture and race.</p><div class="course-sections-root" data-course-id="anth-100"></div></article>'''
        no_description_card = '''<article class="relative shadow ubc-card"><span class="field field--name-title">Advances in Food Biotechnology</span>Course Code: FOOD_V 521<div class="gap-4 my-2"><div><h4>Campus</h4><p class="mt-0 text-sm">Vancouver</p></div><div><h4>Subject</h4><p class="mt-0 text-sm">Food Science (Vancouver)</p></div><div><h4>Credits</h4><p class="mt-0 text-sm">3.00</p></div></div><p></p><div class="course-sections-root" data-course-id="food-521"></div></article>'''
        with patch("server.get", return_value=f"Displaying 1 - 2 of 2 courses{course_card}{no_description_card}".encode()):
            courses = catalog_courses("", "t1", "vancouver")
        self.assertEqual(courses[0]["description"], "Basic concepts and methods of anthropology; culture and race.")
        self.assertEqual(courses[0]["credits"], 3.0)
        self.assertEqual(courses[1]["description"], "")
        self.assertEqual(courses[1]["credits"], 3.0)
        self.assertNotIn("Food Science", courses[1]["description"])

    def test_course_cards_can_reveal_the_official_description_without_opening_meeting_options(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn(".course-description-toggle", page)
        self.assertIn("padding:4px 7px", page)
        self.assertIn('data-description-index="${index}"', app)
        self.assertIn('const descriptionControl = course.description ?', app)
        self.assertNotIn("UBC Course Search did not publish a course description", app)
        self.assertIn("function bindCourseDescriptionButtons()", app)
        self.assertIn('button.textContent = expanded ? "View course description" : "Hide course description"', app)

    def test_search_pages_request_sections_for_only_nine_cached_candidates(self):
        self.assertEqual(9, SEARCH_PAGE_SIZE)
        server = Path(__file__).with_name("server.py").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn("def search_candidates(", server)
        self.assertIn("cache_search_candidates(key, build)", server)
        self.assertIn("grouped_courses[start:start + SEARCH_PAGE_SIZE]", server)
        self.assertIn("page: String(page)", app)
        self.assertIn("loadSearchPage(Number(button.dataset.page))", app)

    def test_pagination_shows_a_five_page_window_with_non_wrapping_arrows(self):
        app = Path(__file__).with_name("app.js").read_text()
        page = Path(__file__).with_name("index.html").read_text()
        self.assertIn("PAGE_NUMBER_WINDOW = 5", app)
        self.assertIn("Math.max(1, Math.min(resultPage - 2, resultPageCount - PAGE_NUMBER_WINDOW + 1))", app)
        self.assertIn('aria-label="Previous page"', app)
        self.assertIn('aria-label="Next page"', app)
        self.assertIn('resultPage === 1 ? "disabled"', app)
        self.assertIn('resultPage === resultPageCount ? "disabled"', app)
        self.assertIn(".search-pagination button:disabled", page)

    def test_calendar_offers_a_future_year_and_every_ubc_term(self):
        page = Path(__file__).with_name("index.html").read_text()
        app = Path(__file__).with_name("app.js").read_text()
        self.assertIn('id="calendar-year"', page)
        self.assertIn('id="calendar-term"', page)
        for term in ('value="s1"', 'value="s2"', 'value="t1"', 'value="t2"'):
            self.assertIn(term, page)
        self.assertIn("currentYear, currentYear + 1, currentYear + 2", app)
        self.assertIn('new Option("Other year…", "other")', app)
        self.assertIn("calendarYear.addEventListener(\"change\", changeCalendarPeriod)", app)
        self.assertIn("calendarTerm.addEventListener(\"change\", changeCalendarPeriod)", app)

    def test_campus_is_the_first_advanced_choice_and_program_waits_for_it(self):
        page = Path(__file__).with_name("index.html").read_text()
        self.assertLess(page.index('id="search-campus"'), page.index('id="search-program"'))
        self.assertIn('id="search-campus" aria-label="Campus"><option value="" selected disabled>Choose campus</option>', page)
        self.assertIn('id="search-program" aria-label="Program" disabled><option value="" selected disabled>Choose campus first</option>', page)

    def test_vancouver_architecture_and_landscape_architecture_school_is_selectable(self):
        page = '''<p>Jump to listings for:</p><ul>
        <li><a href="#sala">Architecture and Landscape Architecture, School of</a></li>
        <li><a href="#audiol">Audiology and Speech Sciences, School of</a></li>
        <li><a href="#scarp">Community and Regional Planning, School of</a></li>
        <li><a href="#extended">Extended Learning</a></li>
        <li><a href="#information">Information, School of</a></li>
        <li><a href="#journalism">Journalism, School of</a></li>
        <li><a href="#public-health">Population and Public Health, School of</a></li>
        <li><a href="#public-policy">Public Policy and Global Affairs, School of</a></li>
        <li><a href="#graduate">Graduate and Postdoctoral Studies</a></li></ul>'''
        campus_faculties.cache_clear()
        with patch("server.get", return_value=page.encode()):
            faculties = campus_faculties("vancouver")
        self.assertIn("Architecture and Landscape Architecture", faculties)
        self.assertTrue({"Audiology and Speech Sciences", "Community and Regional Planning", "Extended Learning", "Information", "Journalism", "Population and Public Health", "Public Policy and Global Affairs"}.issubset(faculties))
        self.assertNotIn("Graduate and Postdoctoral Studies", faculties)

    def test_okanagan_selector_preserves_exact_directory_titles_and_maps_engineering_internally(self):
        directory = '''<div class="accordion-heading accordion-heading-large"><a href="#arts">Arts and Social Sciences, Irving K. Barber Faculty of</a></div>
        <div class="accordion-heading accordion-heading-large"><a href="#engineering">Engineering, School of</a></div>
        <div class="accordion-heading accordion-heading-large"><a href="#science">Science, Irving K. Barber Faculty of</a></div>
        <div class="accordion-heading accordion-heading-large"><a href="#graduate">Graduate Studies, College of</a></div>'''
        programs_page = '<tr><td><a href="/programs/engineering">Applied Science</a></td><td>Applied Science</td><td>Undergraduate</td></tr>'
        campus_faculties.cache_clear(); calendar_programs.cache_clear()
        with patch("server.get", return_value=directory.encode()):
            faculties = campus_faculties("okanagan")
        self.assertIn("Engineering", faculties)
        self.assertIn("Irving K. Barber Faculty of Arts and Social Sciences", faculties)
        self.assertNotIn("Graduate Studies, College of", faculties)
        with patch("server.get", return_value=programs_page.encode()):
            programs = calendar_programs("Engineering", "okanagan")
        self.assertEqual([{"name": "Applied Science", "url": "https://okanagan.calendar.ubc.ca/programs/engineering"}], programs)

    def test_vancouver_school_of_economics_exposes_bie_as_its_specialization(self):
        calendar_programs.cache_clear()
        programs = calendar_programs("Vancouver School of Economics", "vancouver")
        self.assertEqual([{"name": "Bachelor of International Economics (BIE)", "url": "bie"}], programs)

    def test_official_vancouver_and_okanagan_faculty_sources_are_linked(self):
        page = Path(__file__).with_name("index.html").read_text()
        self.assertIn("https://www.ubc.ca/our-campuses/vancouver/directories/faculties-schools.html", page)
        self.assertIn("https://ok.ubc.ca/academics/faculties-and-schools/", page)

    def test_code_only_searches_every_subject(self):
        self.assertEqual(
            build_search_params("101", "t1"),
            {"campus": "1", "academic_period": "1453", "course_number": "101"},
        )

    def test_okanagan_uses_its_own_campus_and_term_filters(self):
        self.assertEqual(
            build_search_params("101", "t1", "okanagan"),
            {"campus": "2", "academic_period": "1460", "course_number": "101"},
        )

    def test_okanagan_programs_are_loaded_from_its_own_academic_calendar(self):
        page = '<tr><td><a href="/programs/anthropology">Anthropology</a></td><td>Arts and Social Sciences</td><td>Undergraduate</td></tr>'
        calendar_programs.cache_clear()
        with patch("server.get", return_value=page.encode()) as fetch:
            programs = calendar_programs("Irving K. Barber Faculty of Arts and Social Sciences", "okanagan")
        self.assertEqual([{"name": "Anthropology", "url": "https://okanagan.calendar.ubc.ca/programs/anthropology"}], programs)
        self.assertEqual("https://okanagan.calendar.ubc.ca/academic-programs", fetch.call_args.args[0])

    def test_bie_cannot_be_selected_for_okanagan(self):
        with self.assertRaisesRegex(ValueError, "Vancouver only"):
            program_courses("faculty:Vancouver School of Economics", "2", "bie", campus="okanagan")

    def test_okanagan_required_search_matches_okanagan_course_codes(self):
        page = '<article class="relative shadow ubc-card"><span class="field field--name-title">Calculus</span>Course Code: MATH_O 101<data-course-id="math-o-101"></article>'
        with patch("server.program_courses", return_value=({"MATH_V 101"}, "Mathematics", "https://example.test/math")), patch("server.get", return_value=page.encode()):
            courses, _, _ = search_courses("101", "t1", "faculty:Science", "1", "https://example.test/math", "required", "Mathematics", "okanagan")
        self.assertEqual(["MATH_O 101"], [course["code"] for course in courses])

    def test_delivery_filter_keeps_only_the_selected_mode(self):
        sections = [{"delivery": "In person"}, {"delivery": "Online"}, {"delivery": "Hybrid"}]
        self.assertEqual([{"delivery": "Hybrid"}], matching_delivery_sections(sections, "hybrid"))

    def test_automatic_term_searches_both_winter_terms(self):
        self.assertEqual(("t1", "t2"), terms_to_search("auto"))

    def test_common_search_phrases_and_spelling(self):
        subjects = [
            {"id": "1", "name": "Psychology", "campus": "vancouver"},
            {"id": "2", "name": "English", "campus": "vancouver"},
        ]
        with patch("server.course_subjects", return_value=subjects):
            for query, subject_id in (("intro psych", "1"), ("english first year", "2")):
                subject, _ = resolve_subject(query, "vancouver")
                params = build_search_params(query, "t1", subject_id=subject["id"])
                self.assertEqual((params["subject"], params["course_number"]), (subject_id, "1"))
            self.assertEqual(server.search_spelling_suggestion("pyschology", "all"), "Psychology")
            self.assertEqual(server.search_spelling_suggestion("pyschology 101", "all"), "")
            self.assertEqual(build_search_params("Introduction to Cognitive Systems", "t1")["title"], "Introduction to Cognitive Systems")

    def test_basic_search_expands_to_both_campuses_and_winter_terms(self):
        course = {"code": "TEST_V 101", "id": "test", "title": "Test"}
        with patch("server.catalog_courses", return_value=[course]) as catalog:
            results = broad_search_courses("101")
        self.assertEqual(4, len(results))
        self.assertEqual(
            {("101", "t1", "vancouver"), ("101", "t2", "vancouver"), ("101", "t1", "okanagan"), ("101", "t2", "okanagan")},
            {call.args for call in catalog.call_args_list},
        )

    def test_close_matches_never_cross_the_selected_campus(self):
        subjects = [
            {"id": "1810", "name": "Computer Science", "campus": "vancouver"},
            {"id": "1540", "name": "Computer Science", "campus": "okanagan"},
        ]
        close_course = {"code": "CPSC_V 110", "id": "cpsc-110", "title": "Computation, Programs, and Programming"}
        with patch("server.catalog_courses", return_value=[close_course]) as catalog:
            matches = close_match_groups(subjects, ("t1",), "vancouver")
        self.assertEqual([(close_course, "t1", "vancouver")], matches)
        self.assertEqual(("Computer Science", "t1", "vancouver", subjects[0], 12), catalog.call_args.args)

    def test_catalog_search_honours_an_explicit_generic_subject_code(self):
        page = ('Displaying 1 - 2 of 2 courses'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Calculus</span>Course Code: MATH_V 101<data-course-id="math"></article>'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Economics</span>Course Code: ECON_V 101<data-course-id="econ"></article>')
        with patch("server.get", return_value=page.encode()):
            courses = catalog_courses("MATH 101", "t1", "vancouver")
        self.assertEqual(["MATH_V 101"], [course["code"] for course in courses])

    def test_catalog_search_maps_full_or_short_anthropology_name_to_its_subject_code(self):
        page = ('Displaying 1 - 2 of 2 courses'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Anthropology</span>Course Code: ANTH_V 100A<data-course-id="anth"></article>'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Artificial Intelligence</span>Course Code: AI_V 100<data-course-id="ai"></article>')
        with patch("server.get", return_value=page.encode()):
            courses = catalog_courses("anthropology 100", "t1", "vancouver")
            shorthand_courses = catalog_courses("anthro 100", "t1", "vancouver")
        self.assertEqual(["ANTH_V 100A"], [course["code"] for course in courses])
        self.assertEqual(["ANTH_V 100A"], [course["code"] for course in shorthand_courses])

    def test_catalog_search_uses_partial_subject_words_without_a_hardcoded_mapping(self):
        page = ('Displaying 1 - 3 of 3 courses'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Introduction to Engineering I</span>Course Code: APSC_V 101<data-course-id="apsc"></article>'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">University Writing</span>Course Code: ENGL_V 101<data-course-id="engl"></article>'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Principles of Microeconomics</span>Course Code: ECON_V 101<data-course-id="econ"></article>')
        with patch("server.get", return_value=page.encode()):
            courses = catalog_courses("eng 101", "t1", "vancouver")
        self.assertEqual(["APSC_V 101", "ENGL_V 101"], [course["code"] for course in courses])

    def test_subject_and_course_number_order_are_independent(self):
        page = ('Displaying 1 - 3 of 3 courses'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Introduction to Engineering I</span>Course Code: APSC_V 101<data-course-id="apsc"></article>'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">University Writing</span>Course Code: ENGL_V 101<data-course-id="engl"></article>'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Principles of Microeconomics</span>Course Code: ECON_V 101<data-course-id="econ"></article>')
        with patch("server.get", return_value=page.encode()):
            subject_first = catalog_courses("eng 101", "t1", "vancouver")
            number_first = catalog_courses("101 eng", "t1", "vancouver")
        self.assertEqual([course["code"] for course in subject_first], [course["code"] for course in number_first])

    def test_partial_subject_search_keeps_biomechanics_with_an_unrelated_subject_code(self):
        page = ('Displaying 1 - 2 of 2 courses'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Biomechanics</span>Course Code: HMKN_O 101<data-course-id="hmkn"></article>'
                '<article class="relative shadow ubc-card"><span class="field field--name-title">Economics</span>Course Code: ECON_O 101<data-course-id="econ"></article>')
        with patch("server.get", return_value=page.encode()):
            courses = catalog_courses("bio 101", "t1", "okanagan")
        self.assertEqual(["HMKN_O 101"], [course["code"] for course in courses])

    def test_explicit_econ_course_code_uses_course_number_filter(self):
        self.assertEqual(
            build_search_params("ECON 101", "t2", "vancouver", "1769"),
            {"campus": "1", "academic_period": "1454", "subject": "1769", "course_number": "101"},
        )

    def test_other_supported_subject_course_codes_are_parsed(self):
        self.assertEqual(
            build_search_params("PHIL 220", "t2", "vancouver", "1635"),
            {"campus": "1", "academic_period": "1454", "subject": "1635", "course_number": "220"},
        )

    def test_official_subject_directory_resolves_multiword_shorthand_without_an_alias_table(self):
        directory = '''<option value="1810">Computer Science (Vancouver)</option>
        <option value="1550">Herstmonceux Computer Science (Vancouver)</option>
        <option value="1540">Computer Science (Okanagan)</option>
        <option value="1771">Cognitive Systems (Vancouver)</option>'''
        with patch("server.get", return_value=directory.encode()):
            subject, suggestions = resolve_subject("comp sci 110", "vancouver")
        self.assertEqual({"id": "1810", "name": "Computer Science", "campus": "vancouver"}, subject)
        self.assertEqual(["Computer Science", "Herstmonceux Computer Science"], [item["name"] for item in suggestions])

    def test_ambiguous_shorthand_is_not_silently_mapped_to_one_subject(self):
        directory = '''<option value="1901">Engineering (Vancouver)</option>
        <option value="1544">English (Vancouver)</option>'''
        with patch("server.get", return_value=directory.encode()):
            subject, suggestions = resolve_subject("eng 101", "vancouver")
        self.assertIsNone(subject)
        self.assertEqual(["Engineering", "English"], [item["name"] for item in suggestions])

    def test_resolved_subject_id_is_sent_to_the_official_catalogue(self):
        directory = '<option value="1810">Computer Science (Vancouver)</option>'
        course_page = ('Displaying 1 - 1 of 1 courses'
                       '<article class="relative shadow ubc-card"><span class="field field--name-title">Computation, Programs, and Programming</span>Course Code: CPSC_V 110<data-course-id="cpsc-110"></article>')

        def fake_get(url):
            return directory.encode() if url == "https://courses.students.ubc.ca/course-search" else course_page.encode()

        with patch("server.get", side_effect=fake_get) as fetch:
            courses = catalog_courses("comp sci 110", "t1", "vancouver")
        self.assertEqual(["CPSC_V 110"], [course["code"] for course in courses])
        self.assertTrue(any("subject=1810" in call.args[0] and "course_number=110" in call.args[0] for call in fetch.call_args_list))

    def test_unmapped_subject_course_code_still_searches_all_subjects_by_number(self):
        self.assertEqual(
            build_search_params("DHYG_V 310", "t1"),
            {"campus": "1", "academic_period": "1453", "course_number": "310"},
        )

    def test_okanagan_course_notation_is_parsed_like_vancouver_notation(self):
        self.assertEqual(
            build_search_params("MATH_O 101", "t1", "okanagan"),
            {"campus": "2", "academic_period": "1460", "course_number": "101"},
        )

    def test_title_search_still_works(self):
        self.assertEqual(
            build_search_params("symbolic logic", "t2"),
            {"campus": "1", "academic_period": "1454", "title": "symbolic logic"},
        )

    def test_bie_year_filter_exposes_only_the_relevant_core(self):
        self.assertIn("ECON_V 101", program_courses("bie", "1")[0])
        self.assertNotIn("ECON_V 101", program_courses("bie", "2")[0])

    def test_bie_is_available_under_vancouver_school_of_economics(self):
        courses, label, _ = program_courses("faculty:Vancouver School of Economics", "2", "bie")
        self.assertEqual("Bachelor of International Economics (BIE)", label)
        self.assertIn("ECON_V 327", courses)

    def test_shared_calendar_url_keeps_the_selected_mathematics_label(self):
        options = [
            {"name": "Mathematics (B.Sc.)", "url": "https://calendar.example/node/15421"},
            {"name": "Mathematics and Education", "url": "https://calendar.example/node/15421"},
        ]
        with patch("server.campus_faculties", return_value=["Science"]), patch("server.calendar_programs", return_value=options), patch("server.calendar_requirement_codes", return_value={"MATH_V 101"}):
            _, label, _ = program_courses("faculty:Science", "1", "https://calendar.example/node/15421", "Mathematics (B.Sc.)")
        self.assertEqual("Mathematics (B.Sc.)", label)

    def test_bie_year_two_skips_non_core_code_without_scraping(self):
        with patch("server.get") as fetch:
            courses, _, _ = search_courses("101", "t1", "bie", "2")
        self.assertEqual([], courses)
        fetch.assert_not_called()

    def test_specialization_no_match_preserves_search_response_contract(self):
        with patch("server.program_courses", return_value=({"ANTH_V 100"}, "Anthropology", "https://example.test/anth")), patch("server.get") as fetch:
            courses, label, requirements_url = search_courses("101", "t1", "faculty:Arts", "1", "https://example.test/anth")
        self.assertEqual([], courses)
        self.assertEqual("Anthropology", label)
        self.assertEqual("https://example.test/anth", requirements_url)
        fetch.assert_not_called()

    def test_calendar_program_parser_keeps_only_undergraduate_faculty_options(self):
        page = '''<tr><td><a href="https://example.test/arts">Anthropology</a></td><td>Arts</td><td>Undergraduate</td></tr>
        <tr><td><a href="https://example.test/grad">Anthropology</a></td><td>Arts</td><td>Graduate</td></tr>
        <tr><td><a href="https://example.test/science">Biology</a></td><td>Science</td><td>Undergraduate</td></tr>'''
        calendar_programs.cache_clear()
        with patch("server.get", return_value=page.encode()):
            options = calendar_programs("Arts")
        self.assertEqual(
            [
                {"name": "Anthropology", "url": "https://example.test/arts"},
            ],
            options,
        )

    def test_calendar_faculty_parser_includes_every_undergraduate_faculty(self):
        page = '''<tr><td>Program A</td><td>Arts</td><td>Undergraduate</td></tr>
        <tr><td>Program B</td><td>Applied Science</td><td>Undergraduate</td></tr>
        <tr><td>Program C</td><td>Science</td><td>Graduate</td></tr>'''
        calendar_faculties.cache_clear()
        with patch("server.get", return_value=page.encode()):
            faculties = calendar_faculties()
        self.assertEqual(["Applied Science", "Arts"], faculties)

    def test_requirement_parser_follows_official_degree_requirements_child_page(self):
        landing = 'WRDS_V 150 <a href="/dental-hygiene/degree-requirements">Degree Requirements</a>'
        requirements = '<table><tr><td>DHYG_V 310</td><td>Dental Hygiene Theory &amp; Practice III</td></tr></table>'
        calendar_requirement_codes.cache_clear()
        with patch("server.get", side_effect=[landing.encode(), requirements.encode()]) as fetch:
            codes = calendar_requirement_codes("https://calendar.example/dental-hygiene")
        self.assertIn("DHYG_V 310", codes)
        self.assertIn("WRDS_V 150", codes)
        self.assertEqual(2, fetch.call_count)

    def test_requirement_parser_uses_calendar_json_api_when_child_html_is_empty(self):
        landing = '<a href="https://calendar.example/node/14812">Degree Requirements</a>'
        calendar_requirement_codes.cache_clear()
        with patch("server.get", side_effect=[landing.encode(), b"", b"", b'{"body":"DHYG_V 310"}']) as fetch:
            codes = calendar_requirement_codes("https://calendar.example/node/14810")
        self.assertIn("DHYG_V 310", codes)
        self.assertEqual(4, fetch.call_count)

    def test_requirement_parser_expands_every_course_in_calendar_range(self):
        self.assertEqual(
            {"ARCL_V 321", "ARCL_V 322", "ARCL_V 323", "ARCL_V 324"},
            calendar_course_codes("Choose ARCL_V 321–324."),
        )

    def test_requirement_parser_carries_subject_through_abbreviated_course_list(self):
        codes = calendar_course_codes("Choose from ARCL_V 103, 204, 231, 321-324.")
        self.assertTrue({"ARCL_V 103", "ARCL_V 204", "ARCL_V 231", "ARCL_V 321", "ARCL_V 322", "ARCL_V 323", "ARCL_V 324"}.issubset(codes))

    def test_required_search_finds_a_course_within_an_official_range(self):
        page = '<article class="relative shadow ubc-card"><span class="field field--name-title">Archaeology</span>Course Code: ARCL_V 322<data-course-id="arcl-322"></article>'
        with patch("server.program_courses", return_value=({"ARCL_V 321", "ARCL_V 322", "ARCL_V 323", "ARCL_V 324"}, "Anthropology", "https://example.test/anth")), patch("server.get", return_value=page.encode()):
            courses, _, _ = search_courses("322", "t1", "faculty:Arts", "1", "https://example.test/anth", "required", "Anthropology")
        self.assertEqual(["ARCL_V 322"], [course["code"] for course in courses])

    def test_field_scope_excludes_published_requirements_but_keeps_same_subject(self):
        courses = [{"code": "DHYG_V 310"}, {"code": "DHYG_V 320"}, {"code": "DENT_V 320"}]
        result = filter_courses_by_scope(courses, "field", {"DHYG_V 310"}, {"DHYG_V 310", "DHYG_V 400"})
        self.assertEqual([{"code": "DHYG_V 320"}], result)

    def test_all_discipline_scope_includes_required_and_other_subject_courses(self):
        courses = [{"code": "DHYG_V 310"}, {"code": "DHYG_V 320"}, {"code": "DENT_V 320"}]
        result = filter_courses_by_scope(courses, "all", {"DHYG_V 310"}, {"DHYG_V 310", "DHYG_V 400"})
        self.assertEqual([{"code": "DHYG_V 310"}, {"code": "DHYG_V 320"}], result)

    def test_bie_field_scope_excludes_requirements_from_all_years(self):
        all_codes = all_program_requirement_codes("faculty:Vancouver School of Economics", PROGRAMS["bie"]["years"]["1"], "bie")
        self.assertIn("ECON_V 493", all_codes)

    def test_code_search_collects_every_results_page(self):
        def card(number):
            return f'<article class="relative shadow ubc-card"><span class="field field--name-title">Test {number}</span>Course Code: ECON_V 101<data-course-id="id-{number}"></article>'
        first = "Displaying 1 - 10 of 11 courses" + "".join(card(number) for number in range(10))
        second = "Displaying 11 - 11 of 11 courses" + card(10)
        calls = []
        def fake_get(url):
            calls.append(url)
            return (second if "page=1" in url else first).encode()
        with patch("server.get", side_effect=fake_get):
            courses, _, _ = search_courses("101", "t1", "bie", "1")
        self.assertEqual(11, len(courses))
        self.assertTrue(any("page=1" in url for url in calls))

    def test_math_101_does_not_get_narrowed_to_econ_101(self):
        def card(code, course_id):
            return f'<article class="relative shadow ubc-card"><span class="field field--name-title">Test</span>Course Code: {code}<data-course-id="{course_id}"></article>'
        page = "Displaying 1 - 2 of 2 courses" + card("ECON_V 101", "econ") + card("MATH_V 101", "math")
        requirements = {"ECON_V 101", "MATH_V 101"}
        with patch("server.program_courses", return_value=(requirements, "Mathematics (B.Sc.)", "https://example.test/math")), patch("server.get", return_value=page.encode()) as fetch:
            numeric_courses, _, _ = search_courses("101", "t1", "faculty:Science", "1", "https://example.test/math")
            math_courses, _, _ = search_courses("MATH 101", "t1", "faculty:Science", "1", "https://example.test/math")
        self.assertEqual(["ECON_V 101", "MATH_V 101"], [course["code"] for course in numeric_courses])
        self.assertEqual(["MATH_V 101"], [course["code"] for course in math_courses])
        self.assertFalse(any("subject=1769" in call.args[0] for call in fetch.call_args_list))

    def test_bare_code_falls_back_to_catalog_when_program_has_no_matching_subject_course(self):
        def card(code, course_id):
            return f'<article class="relative shadow ubc-card"><span class="field field--name-title">Test</span>Course Code: {code}<data-course-id="{course_id}"></article>'
        page = "Displaying 1 - 2 of 2 courses" + card("ARTH_V 101", "arth") + card("ECON_V 101", "econ")
        with patch("server.program_courses", return_value=({"ANTH_V 100"}, "Anthropology", "https://example.test/anth")), patch("server.get", return_value=page.encode()):
            courses, _, _ = search_courses("101", "t1", "faculty:Arts", "1", "https://example.test/anth", "field", "Anthropology")
            explicit_courses, _, _ = search_courses("ANTH 101", "t1", "faculty:Arts", "1", "https://example.test/anth", "field", "Anthropology")
        self.assertEqual(["ARTH_V 101", "ECON_V 101"], [course["code"] for course in courses])
        self.assertTrue(all(course["catalogFallback"] for course in courses))
        self.assertEqual([], explicit_courses)


if __name__ == "__main__":
    unittest.main()
