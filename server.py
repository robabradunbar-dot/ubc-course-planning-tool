"""Local Course Campus server with a read-only UBC Course Search proxy."""
from html import unescape
from hashlib import sha256
from hmac import compare_digest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from socketserver import TCPServer
from urllib.parse import parse_qs, urlencode, urljoin, urlparse
from urllib.request import HTTPSHandler, HTTPRedirectHandler, Request, build_opener
from concurrent.futures import ThreadPoolExecutor
from collections import Counter, OrderedDict
from functools import lru_cache
import json
import os
import re
import ssl
from datetime import datetime, timezone
from difflib import get_close_matches
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock, RLock

COURSE_SEARCH = "https://courses.students.ubc.ca/course-search"
API = "https://courses.students.ubc.ca/jsonapi/node/section"
COURSE_API = "https://courses.students.ubc.ca/jsonapi/node/course"
SUGGESTION_LIMIT = 5
CALENDARS = {
    "vancouver": {
        "programs": "https://vancouver.calendar.ubc.ca/academic-programs",
        "json_api": "https://vancouver.calendar.ubc.ca/jsonapi/node/ubc_page",
        "faculty_directory": "https://www.ubc.ca/our-campuses/vancouver/directories/faculties-schools.html",
    },
    "okanagan": {
        "programs": "https://okanagan.calendar.ubc.ca/academic-programs",
        "json_api": "https://okanagan.calendar.ubc.ca/jsonapi/node/ubc_page",
        "faculty_directory": "https://ok.ubc.ca/academics/faculties-and-schools/",
    },
}
# The directory is the authority for selector content. Its inverted directory
# headings are converted to conventional display names; the Calendar uses
# shorter categories in its program table, so that translation stays internal.
CALENDAR_FACULTY_ALIASES = {
    ("vancouver", "Applied Science"): "Applied Science",
    ("vancouver", "Arts"): "Arts",
    ("vancouver", "Sauder School of Business"): "Commerce and Business Administration",
    ("vancouver", "Dentistry"): "Dentistry",
    ("vancouver", "Education"): "Education",
    ("vancouver", "Forestry & Environmental Stewardship"): "Forestry and Environmental Stewardship",
    ("vancouver", "Kinesiology"): "Kinesiology",
    ("vancouver", "Land and Food Systems"): "Land and Food Systems",
    ("vancouver", "Peter A. Allard School of Law"): "Law",
    ("vancouver", "Medicine"): "Medicine",
    ("vancouver", "Music"): "Music",
    ("vancouver", "Nursing"): "Nursing",
    ("vancouver", "Pharmaceutical Sciences"): "Pharmaceutical Sciences",
    ("vancouver", "Science"): "Science",
    ("vancouver", "Social Work"): "Social Work",
    ("vancouver", "UBC Vantage College"): "Vantage College",
    ("okanagan", "Irving K. Barber Faculty of Arts and Social Sciences"): "Arts and Social Sciences",
    ("okanagan", "Creative and Critical Studies"): "Creative and Critical Studies",
    ("okanagan", "Okanagan School of Education"): "Education",
    ("okanagan", "Engineering"): "Applied Science",
    ("okanagan", "Health and Social Development"): "Health and Social Development",
    ("okanagan", "Management"): "Management",
    ("okanagan", "Irving K. Barber Faculty of Science"): "Science",
    ("okanagan", "Medicine (Southern Medical Program)"): "Medicine",
}
CAMPUSES = {
    "vancouver": {"label": "Vancouver", "id": "1"},
    "okanagan": {"label": "Okanagan", "id": "2"},
}
# Last verified lists from the official campus directories.
REFERENCE_FACULTIES = {
    "vancouver": (
        "Applied Science", "Architecture and Landscape Architecture", "Arts", "Audiology and Speech Sciences",
        "Community and Regional Planning", "Dentistry", "Education", "Extended Learning", "Forestry & Environmental Stewardship",
        "Information", "Journalism", "Kinesiology", "Land and Food Systems", "Medicine", "Music", "Nursing",
        "Peter A. Allard School of Law", "Pharmaceutical Sciences", "Population and Public Health", "Public Policy and Global Affairs",
        "Sauder School of Business", "Science", "Social Work", "UBC Vantage College", "Vancouver School of Economics",
    ),
    "okanagan": (
        "Creative and Critical Studies", "Engineering", "Health and Social Development", "Irving K. Barber Faculty of Arts and Social Sciences",
        "Irving K. Barber Faculty of Science", "Management", "Medicine (Southern Medical Program)", "Okanagan School of Education",
    ),
}
TERMS = {
    "t1": {"vancouver": "1453", "okanagan": "1460"},
    "t2": {"vancouver": "1454", "okanagan": "1458"},
}
DELIVERY_MODES = {"all": "All delivery modes", "in-person": "In person", "online": "Online", "hybrid": "Hybrid", "no-online": "In person or hybrid"}
# Values published by the delivery selector in UBC Course Search.
CATALOG_DELIVERY_IDS = {"in-person": "86", "online": "87", "hybrid": "88"}
SEARCH_PAGE_SIZE = 9
PLANNER_DATA_DIR = Path(os.environ.get("PLANNER_DATA_DIR") or Path(__file__).parent)
SCHEDULE_FILE = PLANNER_DATA_DIR / "ubcschedule.json"
SCHEDULE_BACKUP_FILE = PLANNER_DATA_DIR / "ubcschedulebackup.json"
MAX_SCHEDULE_FILE_BYTES = 1_000_000
MAX_LEGACY_SCHEDULE_BYTES = 8_000_000
SCHEDULE_FILE_LOCK = RLock()
SEARCH_CANDIDATE_CACHE = OrderedDict()
SEARCH_CACHE_LOCK = Lock()
PUBLIC_ASSETS = {
    "/": "index.html",
    "/index.html": "index.html",
    "/app.js": "app.js",
    "/styles.css": "styles.css",
    "/favicon.svg": "favicon.svg",
}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
PUBLIC_ORIGIN = os.environ.get("PLANNER_PUBLIC_ORIGIN", "").rstrip("/")
UBC_FETCH_HOSTS = {
    "courses.students.ubc.ca", "vancouver.calendar.ubc.ca", "okanagan.calendar.ubc.ca",
    "www.ubc.ca", "ok.ubc.ca", "you.ubc.ca", "students.ubc.ca",
}
DAY_ALIASES = {
    "m": "Mon", "mon": "Mon", "monday": "Mon",
    "t": "Tue", "tu": "Tue", "tue": "Tue", "tues": "Tue", "tuesday": "Tue",
    "w": "Wed", "wed": "Wed", "wednesday": "Wed",
    "r": "Thu", "th": "Thu", "thu": "Thu", "thur": "Thu", "thurs": "Thu", "thursday": "Thu",
    "f": "Fri", "fri": "Fri", "friday": "Fri",
}
PROGRAMS = {
    "bie": {
        "label": "Bachelor of International Economics (BIE)",
        "years": {
            "1": {"ECON_V 101", "ECON_V 102", "ECON_V 227", "COEC_V 293", "WRDS_V 150", "WRDS_V 151", "MATH_V 100", "MATH_V 101"},
            "2": {"ECON_V 315", "ECON_V 316", "ECON_V 309", "ECON_V 327", "ECON_V 328", "ECON_V 241", "ECON_V 255", "ECON_V 317"},
            "3": {"ECON_V 370", "COEC_V 371"},
            "4": {"ECON_V 493", "ECON_V 494"},
            "5": set(),
        },
    }
}
BIE_CALENDAR_URL = "https://vancouver.calendar.ubc.ca/faculties-colleges-and-schools/vancouver-school-economics/bachelor-international-economics"
TRANSFER_CREDITS_URL = "https://students.ubc.ca/enrolment/registration/transfer-credits/"
FIRST_YEAR_CREDIT_URLS = {
    "vancouver": "https://you.ubc.ca/applying-ubc/applied/first-year-credit/",
    "okanagan": "https://you.ubc.ca/applying-ubc/applied/first-year-credit-ok/",
}
RULES_DATA_VERSION = "calendar-parser-2026.09.25"

def parse_transfer_tables(html):
    """Read subject/score/award rows without conflating exemptions with credit."""
    headings = {"Advanced Placement": "AP", "British-patterned education": "A-level", "International Baccalaureate": "IB"}
    tables = {key: [] for key in headings.values()}
    for heading, section in re.findall(r"<h2[^>]*>(.*?)</h2>(.*?)(?=<h2\b|$)", html, re.S | re.I):
        source = headings.get(text(heading))
        if not source:
            continue
        table = re.search(r"<table\b[^>]*>(.*?)</table>", section, re.S | re.I)
        if not table:
            continue
        seen = set()
        for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", table.group(1), re.S | re.I):
            cells = [text(cell) for cell in re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", row, re.S | re.I)]
            if len(cells) != (3 if source == "IB" else 2) or cells[0].lower() == "high school subject" or cells[0] in seen:
                continue
            seen.add(cells[0])
            minimum = cells[1] if source == "IB" else "4" if source == "AP" else "A or B"
            tables[source].append({"subject": cells[0], "minimumScore": minimum, "awardText": cells[-1]})
    if not all(tables.values()):
        raise ValueError("The published transfer-credit tables could not be read.")
    return tables

@lru_cache(maxsize=2)
def transfer_credit_tables(campus):
    if campus not in FIRST_YEAR_CREDIT_URLS:
        raise ValueError("Choose a valid campus.")
    return parse_transfer_tables(get(FIRST_YEAR_CREDIT_URLS[campus]).decode("utf-8", "replace"))

def evaluate_transfer_credit(rule, source, campus, score, program="", specialization="", ib_diploma=""):
    """Evaluate one published row; conditional awards remain suggestions."""
    score = str(score).strip().upper()
    minimum, published = rule["minimumScore"], rule["awardText"]
    result = {"subject": rule["subject"], "score": score, "minimumScore": minimum, "publishedRule": published, "awards": [], "credits": None, "outcome": "review", "sourceUrl": FIRST_YEAR_CREDIT_URLS[campus], "checkedAt": datetime.now(timezone.utc).isoformat(), "message": ""}
    letter_ib = source == "IB" and minimum == "A or B"
    allowed = ["A*", "A", "B", "C", "D", "E", "U"] if source == "A-level" else list("ABCDE") if letter_ib else [str(i) for i in range(1, 6 if source == "AP" else 8)]
    if score not in allowed:
        raise ValueError("Choose a valid score for this exam.")
    if source == "IB" and ib_diploma != "yes":
        result["message"] = "These published IB rules describe diploma holders. Individual-course credit needs assessment; use manual entry for an existing award."
        return result
    if re.search(r"\bNo credit\b", published, re.I):
        result.update(outcome="no-credit", credits=0, message="UBC lists no credit for this exam at the selected campus.")
        return result
    if source == "A-level" or letter_ib:
        qualifies = score in ("A*", "A", "B") if source == "A-level" else score in ("A", "B")
    elif minimum.isdigit():
        qualifies = int(score) >= int(minimum)
    else:
        result["message"] = "The published score condition needs individual review."
        return result
    if not qualifies:
        result.update(outcome="below-minimum", credits=0, message=f"This score does not meet the published minimum of {minimum}.")
        return result
    primary = re.split(r"\bWhen\b|,?\s*with exemption|\bStudents entering\b|\bWith a minimum\b|\bExempt\b", published, maxsplit=1, flags=re.I)[0]
    if "; or" in primary and "Bachelor of International Economics" in primary:
        if not program:
            result["message"] = "This award depends on your degree. Choose your program in Degree Audit, then try again."
            return result
        regular, bie = primary.split("; or", 1)
        primary = bie if program == "bie" or specialization == "bie" else regular
    higher_score = re.search(r"With a minimum grade of (\d+), credit will be granted as (.+)", published, re.I)
    if higher_score and score.isdigit() and int(score) >= int(higher_score.group(1)):
        primary = higher_score.group(2)
    for code, credits in re.findall(r"\b([A-Z&]{2,10}_[VO]\s+(?:\d{3}[A-Z]?|\d(?:st|nd|rd|th)(?:-year level)?))\s*\((\d+(?:\.\d+)?)\)", primary):
        result["awards"].append({"code": code, "credits": float(credits), "kind": "course" if re.search(r"_[VO]\s+\d{3}", code) else "general"})
    if not result["awards"]:
        result["message"] = "The published award could not be safely interpreted. Use manual entry for your assessed credit."
        return result
    result.update(outcome="suggested", credits=sum(award["credits"] for award in result["awards"]), message="Suggested from UBC’s published table. Save as unconfirmed until the award is on your academic record. Exemptions and program conditions are shown below.")
    return result

def terms_to_search(term):
    """Expand automatic term selection without making an unspecified course Term 1 only."""
    if term == "auto":
        return tuple(TERMS)
    if term in TERMS:
        return (term,)
    raise ValueError("Choose a valid winter term.")

def academic_period(term, campus):
    if term not in TERMS or campus not in CAMPUSES:
        raise ValueError("Choose a valid campus and winter term.")
    return TERMS[term][campus]

def validate_upstream_url(url):
    parsed = urlparse(url)
    if (parsed.scheme != "https" or parsed.netloc.lower() not in UBC_FETCH_HOSTS):
        raise ValueError("The requested URL is outside the supported UBC sources.")


class UBCOnlyRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_upstream_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


@lru_cache(maxsize=1)
def upstream_opener():
    return build_opener(HTTPSHandler(context=ssl.create_default_context()), UBCOnlyRedirects())


def get(url):
    validate_upstream_url(url)
    request = Request(url, headers={"User-Agent": "UBC-Course-Planner/1.0 (local planning tool)"})
    with upstream_opener().open(request, timeout=15) as response:
        body = response.read(8_000_001)
    if len(body) > 8_000_000:
        raise ValueError("The published UBC response is too large.")
    return body


def map_upstream(function, items, workers=6):
    with ThreadPoolExecutor(max_workers=workers) as executor:
        return list(executor.map(function, items))

def text(value):
    # Keep adjacent table cells and tags from collapsing into one token.
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", unescape(value))).strip()

def read_local_schedule_file(path, label):
    """Read one bounded planner snapshot and reject malformed data."""
    try:
        # Older releases indented JSON and escaped all non-ASCII characters.
        with path.open("rb") as file:
            raw = file.read(MAX_LEGACY_SCHEDULE_BYTES + 1)
        if len(raw) > MAX_LEGACY_SCHEDULE_BYTES:
            raise ValueError(f"{label} exceeds the legacy file limit.")
        schedule = json.loads(raw.decode("utf-8"))
        if len(schedule_bytes(schedule)) > MAX_SCHEDULE_FILE_BYTES:
            raise ValueError(f"{label} contains more than 1 MB of planner data.")
    except (OSError, ValueError, RecursionError) as error:
        raise ValueError(f"{label} is not valid JSON.") from error
    return schedule

def schedule_bytes(schedule):
    if not isinstance(schedule, dict):
        raise ValueError("Schedule data must be a JSON object.")
    return json.dumps(schedule, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False).encode("utf-8")


def schedule_revision(schedule):
    return '"' + sha256(schedule_bytes(schedule)).hexdigest() + '"'


class ScheduleChanged(ValueError):
    pass


def require_schedule_revision(expected):
    if expected is not None:
        current, _ = load_local_schedule_with_source()
        if not compare_digest(expected.encode(), schedule_revision(current).encode()):
            raise ScheduleChanged("Another tab changed the saved planner. Export your unsaved edits or reload the latest schedule.")


def write_local_schedule_file(path, schedule):
    """Atomically write one planner snapshot without exposing partial JSON."""
    snapshot = schedule_bytes(schedule)
    if len(snapshot) > MAX_SCHEDULE_FILE_BYTES:
        raise ValueError("The saved schedule cannot exceed 1 MB.")
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as file:
        temporary_file = Path(file.name)
        try:
            file.write(snapshot)
            file.flush()
            os.fsync(file.fileno())
            file.close()
            temporary_file.replace(path)
        finally:
            temporary_file.unlink(missing_ok=True)

def load_local_schedule_with_source():
    """Load the primary snapshot, falling back to the local recovery copy."""
    with SCHEDULE_FILE_LOCK:
        return _load_local_schedule_with_source()


def _load_local_schedule_with_source():
    if SCHEDULE_FILE.exists():
        try:
            schedule = read_local_schedule_file(SCHEDULE_FILE, "ubcschedule.json")
            if not SCHEDULE_BACKUP_FILE.exists():
                try:
                    write_local_schedule_file(SCHEDULE_BACKUP_FILE, schedule)
                except OSError:
                    pass
            return schedule, "primary"
        except ValueError:
            pass
    if SCHEDULE_BACKUP_FILE.exists():
        try:
            return read_local_schedule_file(SCHEDULE_BACKUP_FILE, "ubcschedulebackup.json"), "backup"
        except ValueError:
            pass
    if not SCHEDULE_FILE.exists() and not SCHEDULE_BACKUP_FILE.exists():
        try:
            write_local_schedule_file(SCHEDULE_FILE, {})
            write_local_schedule_file(SCHEDULE_BACKUP_FILE, {})
        except OSError:
            pass
    return {}, "new"

def load_local_schedule():
    """Read the locally stored planner export without contacting any external service."""
    return load_local_schedule_with_source()[0]

def save_local_schedule(schedule, expected=None):
    """Back up the last good snapshot, then atomically replace the primary file."""
    if len(schedule_bytes(schedule)) > MAX_SCHEDULE_FILE_BYTES:
        raise ValueError("The saved schedule cannot exceed 1 MB.")
    with SCHEDULE_FILE_LOCK:
        require_schedule_revision(expected)
        try:
            previous_schedule = read_local_schedule_file(SCHEDULE_FILE, "ubcschedule.json")
        except ValueError:
            previous_schedule = None
        if previous_schedule is not None:
            write_local_schedule_file(SCHEDULE_BACKUP_FILE, previous_schedule)
        elif not SCHEDULE_BACKUP_FILE.exists():
            write_local_schedule_file(SCHEDULE_BACKUP_FILE, schedule)
        write_local_schedule_file(SCHEDULE_FILE, schedule)

def restore_local_schedule_backup(expected=None):
    """Replace the primary schedule with the last known-good disk backup."""
    with SCHEDULE_FILE_LOCK:
        require_schedule_revision(expected)
        backup = read_local_schedule_file(SCHEDULE_BACKUP_FILE, "ubcschedulebackup.json")
        write_local_schedule_file(SCHEDULE_FILE, backup)
        return backup

def normalize_days(values):
    """Convert Course Search day labels to the calendar's Mon–Fri values."""
    source_values = values if isinstance(values, list) else [values]
    normalized = []
    for value in source_values:
        for token in re.split(r"[\s,;/]+", str(value or "").lower()):
            day = DAY_ALIASES.get(token.strip("."))
            if day and day not in normalized:
                normalized.append(day)
    return normalized

@lru_cache(maxsize=1)
def course_subjects():
    """Read the official Course Search subject directory once and cache it."""
    page = get(COURSE_SEARCH).decode("utf-8", "replace")
    subjects = []
    for subject_id, label in re.findall(r'<option value="(\d+)">(.*?)</option>', page, re.S):
        match = re.match(r"(.+?)\s+\((Vancouver|Okanagan)\)$", text(label))
        if match:
            subjects.append({"id": subject_id, "name": match.group(1), "campus": match.group(2).lower()})
    return subjects

def normalize_course_query(query):
    """Separate compact subject/three-digit-number tokens before parsing."""
    return re.sub(r"(?<!\w)([A-Z][A-Z&]*(?:_[VO])?)(\d{3}[A-Z]?)(?!\w)", r"\1 \2", query, flags=re.I)

COURSE_LEVEL = re.compile(r"\b(first|second|third|fourth|[1-4](?:st|nd|rd|th))[ -]+year\b|\b([1-4])00[ -]+level\b", re.I)

def course_search_words(query):
    match = COURSE_LEVEL.search(query)
    level = ""
    if match:
        word = (match[1] or match[2]).lower()
        level = {"first": "1", "second": "2", "third": "3", "fourth": "4"}.get(word, word[0])
        query = COURSE_LEVEL.sub(" ", query)
    introductory = re.match(r"^intro\.?\s+(?:to\s+)?(.+)$", query.strip(), re.I)
    return (introductory[1].strip(), level or "1") if introductory else (query.strip(), level)


def course_suggestions(query):
    query = " ".join(query.casefold().split())
    if not 2 <= len(query) <= 80:
        return []
    query = re.sub(r"(?<=[a-z])(?=\d)", " ", query)
    return list(cached_course_suggestions(query))


@lru_cache(maxsize=128)
def cached_course_suggestions(query):
    """Look up distinct published course codes without fetching section schedules."""
    words = query.split()
    number = ""
    if re.fullmatch(r"\d{1,3}[a-z]?", words[-1]):
        number = words.pop().upper()
    elif re.fullmatch(r"\d{1,3}[a-z]?", words[0]):
        number = words.pop(0).upper()
    phrase = " ".join(words)
    code_prefix = phrase.upper() if re.fullmatch(r"[a-z&]+(?:_[vo])?", phrase) else ""
    explicit_campus = code_prefix.endswith(("_V", "_O"))
    title_words = re.findall(r"[^\W_]+", phrase)[:6]
    if not (number or title_words):
        return ()
    params = {
        "fields[node--course]": "title,field_course_code,field_course_instance_id",
        "page[limit]": 50,
        "sort": "field_course_number,field_course_code",
    }

    def condition(name, path, operator, value, group=None):
        key = f"filter[{name}][condition]"
        params[f"{key}[path]"] = path
        params[f"{key}[operator]"] = operator
        params[f"{key}[value]" + ("[]" if isinstance(value, list) else "")] = value
        if group:
            params[f"{key}[memberOf]"] = group

    if number:
        condition("number", "field_course_number", "STARTS_WITH", number)
    if code_prefix and explicit_campus:
        condition("course", "field_course_code", "STARTS_WITH", code_prefix + " ")
    elif title_words:
        params["filter[related][group][conjunction]"] = "OR"
        if code_prefix:
            condition("code", "field_course_code", "STARTS_WITH", code_prefix, "related")
        params["filter[title_words][group][conjunction]"] = "AND"
        params["filter[title_words][group][memberOf]"] = "related"
        for index, word in enumerate(title_words):
            condition(f"title_{index}", "title", "CONTAINS", word, "title_words")
        if len(phrase) >= 3:
            subjects = [resolve_subject(phrase, campus)[0] for campus in CAMPUSES]
            subject_ids = [subject["id"] for subject in subjects if subject]
            if subject_ids:
                condition("subjects", "field_subject.meta.drupal_internal__target_id", "IN", subject_ids, "related")

    def match_order(suggestion):
        code, title = suggestion["code"], suggestion["title"].casefold()
        subject, _, course_number = code.partition(" ")
        bare_subject = subject.rsplit("_", 1)[0]
        if query in (code.casefold(), f"{bare_subject} {course_number}".casefold()):
            rank = 0
        elif code_prefix in (subject, bare_subject):
            rank = 1
        elif code_prefix and subject.startswith(code_prefix):
            rank = 2
        elif title == query:
            rank = 3
        elif phrase and title.startswith(phrase):
            rank = 4
        else:
            rank = 5
        return rank, course_number, code

    distinct = {}
    for offset in (0, 50):
        url = f"{COURSE_API}?{urlencode({**params, 'page[offset]': offset}, doseq=True)}"
        page = json.loads(get(url))
        for row in page.get("data", []):
            attributes = row["attributes"]
            code = " ".join((attributes.get("field_course_code") or "").upper().split())
            course_code = re.fullmatch(r"[A-Z&]+_([VO]) \d{3}[A-Z]?", code)
            title = (attributes.get("title") or "").strip()
            if not course_code or not title:
                continue
            campus = "vancouver" if course_code[1] == "V" else "okanagan"
            version = (attributes.get("field_course_instance_id") or "").rsplit("_", 1)[-1]
            if code not in distinct or version > distinct[code][0]:
                distinct[code] = version, {"code": code, "title": title, "campus": CAMPUSES[campus]["label"]}
        if len(distinct) >= SUGGESTION_LIMIT or not (page.get("links") or {}).get("next"):
            break
    return tuple(sorted((item for _, item in distinct.values()), key=match_order)[:SUGGESTION_LIMIT])

def subject_phrase(query):
    """Extract the words intended as a subject, without a course number."""
    phrase = re.sub(r"\b\d{3}[A-Za-z]?\b", "", normalize_course_query(query))
    phrase = re.sub(r"\b([A-Z&]+)_[VO]\b", r"\1", phrase, flags=re.I)
    return re.sub(r"\s+", " ", phrase).strip(" ,-")

def resolve_subject(query, campus):
    """Resolve full names and shorthand token prefixes from the official directory."""
    phrase = subject_phrase(course_search_words(query)[0]).lower()
    tokens = re.findall(r"[a-z0-9]+", phrase)
    if not tokens:
        return None, []
    candidates = []
    normalized_phrase = " ".join(tokens)
    for subject in course_subjects():
        if subject["campus"] != campus:
            continue
        name_tokens = re.findall(r"[a-z0-9]+", subject["name"].lower())
        if not all(any(name_token.startswith(token) for name_token in name_tokens) for token in tokens):
            continue
        candidates.append(subject)
    candidates.sort(key=lambda subject: subject["name"])
    suggestions = candidates[:4]
    exact_matches = [subject for subject in candidates if " ".join(re.findall(r"[a-z0-9]+", subject["name"].lower())) == normalized_phrase]
    if len(exact_matches) == 1:
        return exact_matches[0], suggestions
    if not candidates:
        return None, suggestions
    # Prefer the candidate whose official name is most completely described by
    # the query.  For example, "comp sci" should prefer "Computer Science"
    # over "Herstmonceux Computer Science". Equal coverage remains ambiguous:
    # "eng" can validly describe both Engineering and English.
    coverage = {
        subject["id"]: len(tokens) / len(re.findall(r"[a-z0-9]+", subject["name"].lower()))
        for subject in candidates
    }
    best_coverage = max(coverage.values())
    best_matches = [subject for subject in candidates if coverage[subject["id"]] == best_coverage]
    if len(best_matches) == 1:
        return best_matches[0], suggestions
    return None, suggestions

def calendar_course_codes(value):
    """Extract explicit Calendar course codes, including inclusive numeric ranges.

    Calendar requirement tables commonly shorten a list such as ARCL_V 321–324.
    Treating that as only ARCL_V 321 made the remaining published required
    courses impossible to find by a three-digit search.
    """
    codes = set()

    def add_code_or_range(subject, campus, start, start_suffix="", end="", end_suffix=""):
        codes.add(f"{subject}_{campus} {start}{start_suffix}")
        if not end:
            return
        # Lettered variants are distinct courses rather than a reliable numeric
        # sequence, so preserve both endpoints without inventing intermediates.
        if start_suffix or end_suffix:
            codes.add(f"{subject}_{campus} {end}{end_suffix}")
            return
        start_number, end_number = int(start), int(end)
        if start_number <= end_number and end_number - start_number <= 50:
            codes.update(f"{subject}_{campus} {number}" for number in range(start_number, end_number + 1))
        else:
            codes.add(f"{subject}_{campus} {end}")

    explicit_code = r"\b([A-Z]{2,6})_([VO])\s+(\d{3})([A-Z]?)(?:\s*[-–]\s*(\d{3})([A-Z]?))?\b"
    for subject, campus, start, start_suffix, end, end_suffix in re.findall(explicit_code, value):
        add_code_or_range(subject, campus, start, start_suffix, end, end_suffix)

    # Calendar lists often state the subject once: "ARCL_V 103, 204, ...,
    # 321–324". Capture the following comma/or/and sequence with that subject
    # rather than discarding the abbreviated entries.
    list_pattern = r"\b([A-Z]{2,6})_([VO])\s+(\d{3}[A-Z]?(?:(?:\s*,\s*|\s+or\s+|\s+and\s+|\s*[-–]\s*)\d{3}[A-Z]?)+)"
    for subject, campus, sequence in re.findall(list_pattern, value):
        for start, start_suffix, end, end_suffix in re.findall(r"(\d{3})([A-Z]?)(?:\s*[-–]\s*(\d{3})([A-Z]?))?", sequence):
            add_code_or_range(subject, campus, start, start_suffix, end, end_suffix)
    return codes

def build_search_params(query, term, campus="vancouver", subject_id=None):
    """Turn a course request into the public Course Search's actual filters."""
    params = {"campus": CAMPUSES[campus]["id"], "academic_period": academic_period(term, campus)}
    remainder, level = course_search_words(normalize_course_query(query))
    # Course Search needs an internal numeric subject id for a subject filter.  We
    # only maintain those ids where they are known, but a standard UBC code such
    # as DHYG_V 310 can still be searched safely by its number across subjects.
    # The later program/scope filter supplies the subject-level precision.
    subject_code = re.search(r"\b[A-Z]{2,6}(?:_[VO])?\s+(\d{3}[A-Za-z]?)\b", remainder, re.I)
    number = subject_code or re.search(r"\b(\d{3}[A-Za-z]?)\b", remainder)
    if number:
        if subject_id:
            params["subject"] = subject_id
        params["course_number"] = number.group(1)
        return params
    if level:
        params["course_number"] = level
    if subject_id:
        params["subject"] = subject_id
        return params
    title_query = re.sub(r"\s+", " ", remainder).strip(" ,")
    if title_query:
        params["title"] = title_query
    return params

def requested_subject_query(query):
    """Return a subject query and whether it is an exact known code mapping."""
    query = course_search_words(normalize_course_query(query))[0]
    # A course number may be written before or after the subject: both
    # "eng 101" and "101 eng" must narrow the catalogue in the same way.
    # Keep title-only requests as title searches; this post-filter applies only
    # when a three-digit course number is present.
    if not re.search(r"\b\d{3}[A-Za-z]?\b", query):
        return None
    phrase = subject_phrase(query)
    return (phrase.upper(), False) if phrase else None

def course_matches_subject_query(course, subject_query):
    """Match full names exactly and short forms against code or course-title words."""
    if not subject_query:
        return True
    subject, exact = subject_query
    code_subject = course["code"].split("_", 1)[0].upper()
    if exact:
        return code_subject == subject
    return code_subject.startswith(subject) or bool(re.search(rf"\b{re.escape(subject)}\w*", course["title"], re.I))

def requested_subject_prefix(query):
    """Compatibility helper for the course-scope code paths."""
    subject_query = requested_subject_query(query)
    return subject_query[0] if subject_query else None

def conventional_directory_name(label):
    """Turn an inverted directory heading into its conventional school name."""
    label = text(label)
    if label == "Southern Medical Program, Faculty of Medicine":
        return "Medicine (Southern Medical Program)"
    compound = re.fullmatch(r"(.+),\s+(.+\s+(?:Faculty|School)\s+of)", label)
    if compound:
        label = f"{compound.group(2)} {compound.group(1)}"
    else:
        inverted = re.fullmatch(r"(.+),\s+(Faculty|School)\s+of", label)
        if inverted:
            label = f"{inverted.group(2)} of {inverted.group(1)}"
    return re.sub(r"^(?:Faculty|School) of\s+", "", label)

@lru_cache(maxsize=2)
def campus_faculties(campus="vancouver"):
    """Return top-level faculties and schools from the official campus directory."""
    if campus not in CALENDARS:
        raise ValueError("Choose a valid campus.")
    page = get(CALENDARS[campus]["faculty_directory"]).decode("utf-8", "replace")
    if campus == "vancouver":
        menu = re.search(r"Jump to listings for:</p>\s*<ul>(.*?)</ul>", page, re.S | re.I)
        labels = re.findall(r"<a\s+[^>]*>(.*?)</a>", menu.group(1), re.S | re.I) if menu else []
        labels = [label for label in labels if "Graduate and Postdoctoral Studies" not in text(label)]
        if not labels:
            raise ValueError("Could not read Vancouver faculties from the campus directory.")
        # The Vancouver School of Economics is listed within Arts rather than
        # as a top-level heading, but must be selectable as its own school.
        labels.append("Vancouver School of Economics")
    else:
        labels = re.findall(r"accordion-heading-large.*?<a\s+[^>]*>(.*?)</a>", page, re.S | re.I)
        labels = [label for label in labels if "Graduate Studies" not in text(label)]
        if not labels:
            raise ValueError("Could not read Okanagan faculties from the campus directory.")
    return sorted(set(conventional_directory_name(label) for label in labels))

def faculty_options(campus):
    try:
        return campus_faculties(campus), "live"
    except (OSError, ValueError):
        return REFERENCE_FACULTIES[campus], "reference"

@lru_cache(maxsize=64)
def calendar_programs(faculty, campus="vancouver"):
    if campus not in CALENDARS:
        raise ValueError("Choose a valid campus.")
    if campus == "vancouver" and faculty == "Vancouver School of Economics":
        return [{"name": "Bachelor of International Economics (BIE)", "url": "bie"}]
    faculty = CALENDAR_FACULTY_ALIASES.get((campus, faculty), faculty)
    programs_url = CALENDARS[campus]["programs"]
    page = get(programs_url).decode("utf-8", "replace")
    entries = []
    for row in re.findall(r"<tr>(.*?)</tr>", page, re.S):
        cells = re.findall(r"<td>(.*?)</td>", row, re.S)
        if len(cells) != 3 or text(cells[1]) != faculty or text(cells[2]) != "Undergraduate":
            continue
        link = re.search(r'href="([^"]+)"', cells[0])
        if link:
            entries.append({"name": text(cells[0]), "url": urljoin(programs_url, unescape(link.group(1)))})
    return sorted(entries, key=lambda entry: entry["name"])

@lru_cache(maxsize=2)
def calendar_faculties(campus="vancouver"):
    if campus not in CALENDARS:
        raise ValueError("Choose a valid campus.")
    page = get(CALENDARS[campus]["programs"]).decode("utf-8", "replace")
    faculties = set()
    for row in re.findall(r"<tr>(.*?)</tr>", page, re.S):
        cells = re.findall(r"<td>(.*?)</td>", row, re.S)
        if len(cells) == 3 and text(cells[2]) == "Undergraduate":
            faculties.add(text(cells[1]))
    return sorted(faculties)

@lru_cache(maxsize=128)
def calendar_requirement_codes(url):
    def codes_in(value):
        return calendar_course_codes(value)

    def json_api_codes(node_url):
        node = re.search(r"/node/(\d+)", node_url)
        if not node:
            return set()
        calendar = "okanagan" if "okanagan.calendar.ubc.ca" in node_url else "vancouver"
        payload = get(f"{CALENDARS[calendar]['json_api']}?filter%5Bdrupal_internal__nid%5D={node.group(1)}").decode("utf-8", "replace")
        return codes_in(payload)

    page = get(url).decode("utf-8", "replace")
    # The Calendar's own course notation is the filter; no inferred substitutions are made.
    codes = codes_in(text(page))
    codes.update(json_api_codes(url))
    # Several official program landing pages link their actual course table from a
    # Degree Requirements child page (for example, Dental Hygiene). Landing pages
    # can contain isolated course references, so always merge the child table.
    requirement_link = next((href for href, label in re.findall(r'<a\s+[^>]*href="([^"]+)"[^>]*>(.*?)</a>', page, re.S | re.I) if text(label).lower() == "degree requirements"), None)
    if requirement_link:
        requirement_url = urljoin(url, unescape(requirement_link))
        requirement_page = get(requirement_url).decode("utf-8", "replace")
        codes.update(codes_in(text(requirement_page)))
        codes.update(json_api_codes(requirement_url))
    return codes

@lru_cache(maxsize=128)
def calendar_elective_credit_requirements(url):
    """Extract only plainly published elective-credit totals for an audit hint.

    Calendar prose is not a complete degree-audit data model.  These totals are
    deliberately advisory and the client labels them for student/advisor review.
    """
    page = get(url).decode("utf-8", "replace")
    pages = [text(page)]
    requirement_link = next((href for href, label in re.findall(r'<a\s+[^>]*href="([^"]+)"[^>]*>(.*?)</a>', page, re.S | re.I) if text(label).lower() == "degree requirements"), None)
    if requirement_link:
        pages.append(text(get(urljoin(url, unescape(requirement_link))).decode("utf-8", "replace")))
    credits = set()
    for value in pages:
        credits.update(int(number) for number in re.findall(r"\b(\d{1,3})\s+credits?\s+(?:of\s+)?(?:[a-z&/ -]+\s+)?electives?\b", value, re.I))
        credits.update(int(number) for number in re.findall(r"\belectives?\s*[:—-]?\s*(\d{1,3})\s+credits?\b", value, re.I))
    return tuple(sorted(credits))

@lru_cache(maxsize=128)
def calendar_total_degree_credit_requirements(url):
    """Return plainly stated program-wide credit totals from Calendar prose."""
    page = get(url).decode("utf-8", "replace")
    pages = [text(page)]
    requirement_link = next((href for href, label in re.findall(r'<a\s+[^>]*href="([^"]+)"[^>]*>(.*?)</a>', page, re.S | re.I) if text(label).lower() == "degree requirements"), None)
    if requirement_link:
        pages.append(text(get(urljoin(url, unescape(requirement_link))).decode("utf-8", "replace")))
    credits = set()
    patterns = (
        r"\b(?:minimum of|at least|complete|completion of|requires?|requirement(?:s)? (?:is|are))\D{0,45}(\d{2,3})\s+credits?\b",
        r"\b(\d{2,3})\s+credits?\s+(?:are|is)\s+(?:required|needed)\b",
        r"\b(\d{2,3})\s+credits?\s+(?:for|to complete)\s+(?:the|this)\s+(?:degree|program)\b",
    )
    for value in pages:
        for pattern in patterns:
            credits.update(int(number) for number in re.findall(pattern, value, re.I))
    # This endpoint is used for undergraduate degree audits. Smaller values on
    # a program page are commonly a year, concentration, or elective subtotal;
    # showing one as the entire degree total would create false confidence.
    return tuple(sorted(number for number in credits if 60 <= number <= 300))

def degree_audit_rules(program, specialization="", specialization_name="", campus="vancouver"):
    """Return the published named-course rules and advisory elective totals."""
    selected_codes, label, requirements_url = program_courses(program, "1", specialization, specialization_name, campus)
    if selected_codes is None:
        raise ValueError("Choose a program or specialization before running a degree audit.")
    is_exact_named_requirement_set = program == "bie" or (program == "faculty:Vancouver School of Economics" and specialization == "bie")
    codes = codes_for_campus(all_program_requirement_codes(program, selected_codes, specialization), campus)
    elective_credits = calendar_elective_credit_requirements(requirements_url)
    total_credits = calendar_total_degree_credit_requirements(requirements_url)
    if is_exact_named_requirement_set:
        # UBC's BIE Credit Requirements and Regulations publishes a 120-credit minimum.
        total_credits = (120,)
    return sorted(codes), label, requirements_url, elective_credits, total_credits, is_exact_named_requirement_set

@lru_cache(maxsize=64)
def calendar_requirement_groups(url, campus):
    """Group references only under recognizable published year headings."""
    page = get(url).decode("utf-8", "replace")
    link = next((href for href, label in re.findall(r'<a\s+[^>]*href="([^"]+)"[^>]*>(.*?)</a>', page, re.S | re.I)
                 if text(label).lower() == "degree requirements"), None)
    if link:
        page = get(urljoin(url, unescape(link))).decode("utf-8", "replace")
    markers = list(re.finditer(r"<h[2-5]\b[^>]*>(.*?)</h[2-5]>", page, re.I | re.S))
    groups = []
    for index, heading in enumerate(markers):
        label = text(heading[1])
        if not re.match(r"^(?:year\s+[1-6]\b|(?:first|second|third|fourth|fifth|sixth)[ -]+year\b)", label, re.I):
            continue
        end = markers[index + 1].start() if index + 1 < len(markers) else len(page)
        codes = codes_for_campus(calendar_course_codes(text(page[heading.end():end])), campus)
        if codes:
            groups.append({"label": label, "codes": sorted(codes)})
    return groups

def program_courses(program, year, specialization="", specialization_name="", campus="vancouver"):
    if campus not in CAMPUSES:
        raise ValueError("Choose a valid campus.")
    if program.startswith("faculty:"):
        faculty = program.split(":", 1)[1]
        if faculty == "Vancouver School of Economics" and specialization == "bie":
            if campus != "vancouver":
                raise ValueError("BIE is offered at UBC Vancouver only.")
            if year not in PROGRAMS["bie"]["years"]:
                raise ValueError("Choose a valid BIE year.")
            return PROGRAMS["bie"]["years"][year], PROGRAMS["bie"]["label"], BIE_CALENDAR_URL
        if faculty not in faculty_options(campus)[0]:
            raise ValueError("Choose an official undergraduate faculty or school.")
        if specialization == "undecided":
            return None, f"{faculty} — Undecided", CALENDARS[campus]["programs"]
        options = calendar_programs(faculty, campus)
        matching_options = [option for option in options if option["url"] == specialization]
        selected_option = next((option for option in matching_options if option["name"] == specialization_name), matching_options[0] if matching_options else None)
        if selected_option is None:
            raise ValueError("Choose an official Arts or Science specialization.")
        return calendar_requirement_codes(specialization), selected_option["name"], specialization
    if program not in PROGRAMS or year not in PROGRAMS[program]["years"]:
        raise ValueError("Select a supported program and valid year.")
    return PROGRAMS[program]["years"][year], PROGRAMS[program]["label"], BIE_CALENDAR_URL

def all_program_requirement_codes(program, selected_codes, specialization=""):
    if program == "bie" or (program == "faculty:Vancouver School of Economics" and specialization == "bie"):
        return set().union(*(rules for rules in PROGRAMS["bie"]["years"].values()))
    return selected_codes

def codes_for_campus(codes, campus):
    """Translate Calendar's campus suffix to the selected Course Search campus."""
    suffix = "_V" if campus == "vancouver" else "_O"
    return {re.sub(r"_[VO](?=\s)", suffix, code) for code in codes} if codes is not None else None

def primary_subject_prefix(codes):
    prefixes = [code.split("_", 1)[0] for code in codes if re.search(r"_[VO]\s", code)]
    return Counter(prefixes).most_common(1)[0][0] if prefixes else None

def filter_courses_by_scope(courses, scope, selected_codes, all_codes, campus="vancouver"):
    if scope == "required":
        return [course for course in courses if course["code"] in selected_codes]
    prefix = primary_subject_prefix(all_codes)
    if not prefix:
        return []
    suffix = "V" if campus == "vancouver" else "O"
    discipline_courses = [course for course in courses if course["code"].startswith(f"{prefix}_{suffix}")]
    if scope == "all":
        return discipline_courses
    return [course for course in discipline_courses if course["code"] not in all_codes]

def catalog_fallback_for_bare_code(courses, scope, requested_number, requested_prefix, all_codes, campus="vancouver"):
    """Keep a bare code useful when its selected discipline has no such offering.

    A number such as 101 has no subject information.  It searches the selected
    field first, but a zero result should not be mistaken for a broken course
    lookup just because UBC does not offer (for example) ANTH 101.  Explicit
    subject requests stay strict: ANTH 101 must not become an unrelated result.
    """
    if scope != "field" or not requested_number or requested_prefix:
        return None
    prefix = primary_subject_prefix(all_codes)
    suffix = "V" if campus == "vancouver" else "O"
    if prefix and any(course["code"].startswith(f"{prefix}_{suffix}") for course in courses):
        return None
    return [{**course, "catalogFallback": True} for course in courses]

def parse_catalog_cards(page):
    cards = re.findall(r"<article class=\"relative shadow ubc-card.*?</article>", page, re.S)
    records = []
    for card in cards:
        code_match = re.search(r"Course Code:\s*([^<]+)", card)
        id_match = re.search(r'data-course-id="([^"]+)"', card)
        title_match = re.search(r'field--name-title[^>]*>(.*?)</span>', card, re.S)
        # The result card includes Campus, Subject, and Credits as nested
        # paragraphs. The official catalogue description is the paragraph
        # immediately after that metadata block and before its sections.
        description_match = re.search(r'</div>\s*<p[^>]*>\s*(.*?)\s*</p>\s*<div\s+class="course-sections-root"', card, re.S)
        if code_match and id_match and title_match:
            metadata = text(card)
            credits_match = re.search(r'\bCredits?\s*:?\s*(\d+(?:\.\d+)?)\b', metadata, re.I)
            records.append({
                "code": text(code_match.group(1)),
                "id": id_match.group(1),
                "title": text(title_match.group(1)),
                "description": text(description_match.group(1)) if description_match else "",
                "credits": float(credits_match.group(1)) if credits_match else None,
            })
    return records

def catalog_courses(query, term, campus, resolved_subject=None, limit=None, delivery="all"):
    """Fetch every Course Search card matching a query at one campus and term."""
    normalized_query = " ".join(normalize_course_query(query).upper().split())
    exact_course = re.fullmatch(r"([A-Z&]+)_([VO]) (\d{3}[A-Z]?)", normalized_query)
    if exact_course and exact_course[2] != ("V" if campus == "vancouver" else "O"):
        return []
    resolved_subject = resolved_subject if resolved_subject is not None else resolve_subject(query, campus)[0]
    params = build_search_params(query, term, campus, resolved_subject["id"] if resolved_subject else None)
    if exact_course:
        params["subject_code"] = f"{exact_course[1]}_{exact_course[2]}"
    if delivery in CATALOG_DELIVERY_IDS:
        params["delivery_mode"] = CATALOG_DELIVERY_IDS[delivery]

    first_page = get(f"{COURSE_SEARCH}?{urlencode({**params, 'page': 0})}").decode("utf-8", "replace")
    count_match = re.search(r"Displaying\s+\d+\s+-\s+\d+\s+of\s+(\d+)\s+courses", first_page)
    total = int(count_match.group(1)) if count_match else 0
    results = parse_catalog_cards(first_page)
    if limit is None:
        for page_number in range(1, max(1, (total + 9) // 10)):
            page = get(f"{COURSE_SEARCH}?{urlencode({**params, 'page': page_number})}").decode("utf-8", "replace")
            results.extend(parse_catalog_cards(page))
    subject_query = None if resolved_subject else requested_subject_query(query)
    if subject_query:
        results = [course for course in results if course_matches_subject_query(course, subject_query)]
    if exact_course:
        results = [course for course in results if re.fullmatch(re.escape(exact_course[0]) + (r"[A-Z]?" if len(exact_course[3]) == 3 else ""), course["code"], re.I)]
    if len(params.get("course_number", "")) == 1:
        results = [course for course in results if course["code"].split()[-1].startswith(params["course_number"])]
    return results[:limit] if limit is not None else results

@lru_cache(maxsize=128)
def catalog_browse_page(term, campus, page=0):
    """Fetch one ten-card source page, never the entire catalog."""
    params = {**build_search_params("", term, campus), "page": page}
    html = get(f"{COURSE_SEARCH}?{urlencode(params)}").decode("utf-8", "replace")
    records = parse_catalog_cards(html)
    count = re.search(r"Displaying\s+\d+\s+-\s+\d+\s+of\s+(\d+)\s+courses", html)
    if not count and records:
        raise ValueError("The public catalog total could not be read. Try a course search instead.")
    return records, int(count.group(1)) if count else 0

def browse_all_courses(page):
    """Map a nine-course app page onto paginated campus/term catalogs."""
    searches = [(term, campus) for campus in CAMPUSES for term in TERMS]
    first_pages = map_upstream(lambda pair: catalog_browse_page(pair[0], pair[1], 0), searches, len(searches))
    total = sum(count for _, count in first_pages)
    page_count = max(1, (total + SEARCH_PAGE_SIZE - 1) // SEARCH_PAGE_SIZE)
    page = min(page, page_count)
    offset, remaining = (page - 1) * SEARCH_PAGE_SIZE, SEARCH_PAGE_SIZE
    grouped = []
    for (term, campus), (_, count) in zip(searches, first_pages):
        if offset >= count:
            offset -= count
            continue
        while remaining and offset < count:
            records, _ = catalog_browse_page(term, campus, offset // 10)
            batch = records[offset % 10:offset % 10 + min(remaining, count - offset)]
            if not batch:
                raise ValueError("The public catalog changed while paging. Try again.")
            grouped.extend((course, term, campus) for course in batch)
            offset += len(batch)
            remaining -= len(batch)
        if not remaining:
            break
        offset = 0
    return grouped, total, page, page_count

def broad_search_courses(query, term="auto", delivery="all"):
    """Search both campuses in the requested winter term or both winter terms."""
    searches = [(course_term, campus) for campus in CAMPUSES for course_term in terms_to_search(term)]
    filters = {"delivery": delivery} if delivery != "all" else {}
    result_sets = map_upstream(lambda item: catalog_courses(query, item[0], item[1], **filters), searches, len(searches))
    return [(course, term, campus) for (term, campus), courses in zip(searches, result_sets) for course in courses]

def close_match_groups(subjects, terms, campus, limit=12, delivery="all"):
    """Find a small, campus-specific set of related courses after a zero result."""
    matches, seen = [], set()
    for subject in subjects:
        if subject["campus"] != campus:
            continue
        for term in terms:
            remaining = limit - len(matches)
            if remaining <= 0:
                return matches
            filters = {"delivery": delivery} if delivery != "all" else {}
            for course in catalog_courses(subject["name"], term, campus, subject, remaining, **filters):
                key = (course["code"], term, campus)
                if key not in seen:
                    seen.add(key)
                    matches.append((course, term, campus))
    return matches

def search_courses(query, term, program, year, specialization="", scope="required", specialization_name="", campus="vancouver", delivery="all"):
    allowed_courses, label, requirements_url = program_courses(program, year, specialization, specialization_name, campus)
    if scope not in ("required", "field", "all"):
        raise ValueError("Choose required courses, other discipline courses, or all discipline courses.")
    if allowed_courses is None and scope in ("field", "all"):
        raise ValueError("Choose a specialization before searching courses in a discipline.")
    all_requirement_codes = codes_for_campus(all_program_requirement_codes(program, allowed_courses, specialization), campus)
    allowed_courses = codes_for_campus(allowed_courses, campus)
    resolved_subject, _ = resolve_subject(query, campus)
    params = build_search_params(query, term, campus, resolved_subject["id"] if resolved_subject else None)
    subject_query = None if resolved_subject else requested_subject_query(query)
    requested_prefix = subject_query[0] if subject_query else None
    requested_number = params.get("course_number")
    relevant_codes = allowed_courses if scope == "required" else all_requirement_codes
    if requested_number and len(requested_number) >= 3 and relevant_codes is not None:
        matching_codes = [code for code in relevant_codes if re.search(rf"\s{re.escape(requested_number)}[A-Z]?$", code)]
        if scope == "required" and not matching_codes:
            return [], label, requirements_url
    filters = {"delivery": delivery} if delivery != "all" else {}
    results = catalog_courses(query, term, campus, resolved_subject, **filters)
    if allowed_courses is None:
        return results, label, requirements_url
    filtered = filter_courses_by_scope(results, scope, allowed_courses, all_requirement_codes, campus)
    if subject_query:
        filtered = [course for course in filtered if course_matches_subject_query(course, subject_query)]
    fallback = catalog_fallback_for_bare_code(results, scope, requested_number if len(requested_number or "") >= 3 else None, requested_prefix, all_requirement_codes, campus)
    if fallback is not None:
        filtered = fallback
    return filtered, label, requirements_url

@lru_cache(maxsize=512)
def sections(course_id, term, campus="vancouver"):
    params = {
        "include": "field_delivery_mode,field_instructional_method,field_status",
        "filter[field_course.id]": course_id,
        "filter[field_is_visible]": "1",
        "filter[field_academic_term.meta.drupal_internal__target_id]": academic_period(term, campus),
        "fields[node--section]": "title,field_section_number,field_delivery_mode,field_instructional_method,field_start_time,field_end_time,field_days,field_status,field_instructors",
    }
    url = f"{API}?{urlencode(params)}"
    output, seen_pages = [], set()
    while url:
        if url in seen_pages:
            raise ValueError("The published section pagination repeated a page.")
        seen_pages.add(url)
        payload = json.loads(get(url))
        labels = {item["id"]: item["attributes"].get("name", "") for item in payload.get("included", [])}
        for item in payload.get("data", []):
            attributes, relationships = item["attributes"], item.get("relationships", {})
            def label(name):
                relation = relationships.get(name, {}).get("data") or {}
                return labels.get(relation.get("id"), "Not listed")
            instructor = attributes.get("field_instructors")
            output.append({
                "section": attributes.get("field_section_number") or attributes.get("title", "").split("Sec ")[-1],
                "component": label("field_instructional_method"),
                "delivery": label("field_delivery_mode"),
                "status": label("field_status"),
                "days": normalize_days(attributes.get("field_days") or []),
                "start": attributes.get("field_start_time"),
                "end": attributes.get("field_end_time"),
                **({"instructor": text(instructor)} if isinstance(instructor, str) and instructor.strip() else {}),
            })
        next_link = payload.get("links", {}).get("next")
        next_link = next_link.get("href") if isinstance(next_link, dict) else next_link
        url = urljoin(API, next_link) if next_link else None
        if url and urlparse(url).netloc != urlparse(API).netloc:
            raise ValueError("The section page links to an unexpected source.")
    return output

def matching_delivery_sections(section_set, delivery):
    if delivery not in DELIVERY_MODES:
        raise ValueError("Choose in-person, online, or hybrid delivery.")
    if delivery == "all":
        return section_set
    expected = {"in person", "hybrid"} if delivery == "no-online" else {DELIVERY_MODES[delivery].lower().replace("-", " ")}
    return [section for section in section_set if section["delivery"].lower().replace("-", " ") in expected]

def course_offering(course, term, campus, **details):
    return {**course, "term": term, "campus": CAMPUSES[campus]["label"], **details}

def courses_with_sections(grouped_courses, delivery):
    """Attach visible matching sections to catalogue cards."""
    section_sets = map_upstream(lambda item: sections(item[0]["id"], item[1], item[2]), grouped_courses)
    return [
        course_offering(course, course_term, course_campus, sections=filtered_sections,
            **({"bookingSections": section_set, "deliveryFilter": delivery} if filtered_sections != section_set else {}))
        for (course, course_term, course_campus), section_set in zip(grouped_courses, section_sets)
        if (filtered_sections := matching_delivery_sections(section_set, delivery))
    ]

def canonical_calendar_course_code(value, campus):
    """Normalize a course reference for a campus Calendar subject page."""
    match = re.search(r"\b([A-Z&]{2,10})(?:_([VO]))?\s*(\d{3}[A-Z]?)\b", str(value or "").upper())
    if not match:
        return ""
    return f"{match.group(1)}_{match.group(2) or ('V' if campus == 'vancouver' else 'O')} {match.group(3)}"

def course_references(value, campus):
    return sorted({canonical_calendar_course_code(match.group(0), campus) for match in re.finditer(r"\b[A-Z&]{2,10}(?:_[VO])?\s*\d{3}[A-Z]?\b", value or "") if canonical_calendar_course_code(match.group(0), campus)})

def registration_clause(value, labels):
    match = re.search(rf"(?:{'|'.join(labels)})\s*:\s*(.*?)(?=(?:Prerequisite|Pre-?requisite|Corequisite|Co-?requisite|Equivalency|Registration restricted|Restricted to|Credit will|This course|May not be taken|$))", value, re.I)
    return match.group(1).strip(" .;") if match else ""

@lru_cache(maxsize=512)
def calendar_course_registration_details(code, campus="vancouver"):
    """Read public Calendar eligibility notes; Workday remains the registration authority."""
    canonical = canonical_calendar_course_code(code, campus)
    if not canonical or campus not in CALENDARS:
        raise ValueError("Choose a valid campus course code.")
    subject = canonical.split("_", 1)[0].lower() + canonical.split("_", 1)[1][0].lower()
    calendar_root = urlparse(CALENDARS[campus]["programs"])
    url = f"{calendar_root.scheme}://{calendar_root.netloc}/course-descriptions/subject/{subject}"
    try:
        page = text(get(url).decode("utf-8", "replace"))
    except Exception:
        return {"code": canonical, "credits": None, "prerequisite": "", "corequisite": "", "restriction": "", "duplicateCredit": "", "prerequisiteCodes": [], "corequisiteCodes": [], "duplicateCreditCodes": [], "source": url, "available": False}
    heading_code = re.escape(canonical).replace(r"\ ", r"\s*(?:-\s*)?")
    heading = re.compile(rf"{heading_code}\s*\(([^)]*)\)\s*(.*?)(?=(?:\b[A-Z&]{{2,10}}_[VO]\s*(?:-\s*)?\d{{3}}[A-Z]?\s*\()|$)", re.S | re.I)
    match = heading.search(page)
    if not match:
        return {"code": canonical, "credits": None, "prerequisite": "", "corequisite": "", "restriction": "", "duplicateCredit": "", "prerequisiteCodes": [], "corequisiteCodes": [], "duplicateCreditCodes": [], "source": url, "available": False}
    credits_match = re.search(r"\d+(?:\.\d+)?", match.group(1))
    detail = match.group(2)
    prerequisite = registration_clause(detail, ("Prerequisite", "Pre-requisite"))
    corequisite = registration_clause(detail, ("Corequisite", "Co-requisite"))
    restrictions = re.findall(r"[^.]*?(?:Registration restricted|Restricted to|May not be taken)[^.]*\.", detail, re.I)
    duplicate = " ".join(re.findall(r"[^.]*?(?:Credit will be granted|Credit will only be granted|Equivalency)[^.]*\.", detail, re.I))
    return {
        "code": canonical,
        "credits": float(credits_match.group(0)) if credits_match else None,
        "prerequisite": prerequisite,
        "corequisite": corequisite,
        "restriction": " ".join(restrictions),
        "duplicateCredit": duplicate,
        "prerequisiteCodes": course_references(prerequisite, campus),
        "corequisiteCodes": course_references(corequisite, campus),
        "duplicateCreditCodes": course_references(duplicate, campus),
        "source": url,
        "available": True,
    }

def cache_search_candidates(key, build):
    """Keep catalog cards in memory so later result pages fetch only sections."""
    with SEARCH_CACHE_LOCK:
        if key in SEARCH_CANDIDATE_CACHE:
            SEARCH_CANDIDATE_CACHE.move_to_end(key)
            return SEARCH_CANDIDATE_CACHE[key]
    value = build()
    with SEARCH_CACHE_LOCK:
        SEARCH_CANDIDATE_CACHE[key] = value
        if len(SEARCH_CANDIDATE_CACHE) > 32:
            SEARCH_CANDIDATE_CACHE.popitem(last=False)
    return value


def search_result_page(grouped_courses, delivery, page, with_details=True):
    total = len(grouped_courses)
    page_count = max(1, (total + SEARCH_PAGE_SIZE - 1) // SEARCH_PAGE_SIZE)
    page = min(page, page_count)
    start = (page - 1) * SEARCH_PAGE_SIZE
    visible = grouped_courses[start:start + SEARCH_PAGE_SIZE]
    courses = courses_with_sections(visible, delivery) if with_details else [
        course_offering(course, term, campus, sections=[], detailsPending=True) for course, term, campus in visible
    ]
    return courses, total, page, page_count

def search_candidates(query, term, program, specialization, specialization_name, year, scope, campus, delivery, advanced):
    """Build and cache catalog candidates without eagerly fetching every section."""
    query = normalize_course_query(query)
    course_suffix = re.search(r"\s+courses?$", query, re.I)
    # Keep official subject names that end in "Courses" searchable as written.
    if course_suffix:
        phrase = subject_phrase(query).casefold()
        if not any(subject["name"].casefold() == phrase for subject in course_subjects()):
            query = query[:course_suffix.start()]
    course_terms = terms_to_search(term)
    key = (query, term, program, specialization, specialization_name, year, scope, campus, delivery, advanced)
    def build():
        if advanced:
            grouped_courses, label, requirements_url = [], None, None
            _, subject_suggestions = resolve_subject(query, campus)
            for course_term in course_terms:
                courses, label, requirements_url = search_courses(query, course_term, program, year, specialization, scope, specialization_name, campus, delivery)
                grouped_courses.extend((course, course_term, campus) for course in courses)
            scope_label = {"required": "Required courses", "field": "Other courses in this discipline", "all": "All courses in this discipline"}[scope]
            return tuple(grouped_courses), label, requirements_url, scope_label, tuple(subject_suggestions), course_terms, campus, delivery, year
        grouped_courses = broad_search_courses(query, term, **({"delivery": delivery} if delivery != "all" else {}))
        subject_suggestions = []
        for subject_campus in CAMPUSES:
            _, suggestions = resolve_subject(query, subject_campus)
            subject_suggestions.extend(suggestions)
        return tuple(grouped_courses), "All UBC programs, faculties, and specializations", CALENDARS["vancouver"]["programs"], "All catalog courses", tuple(subject_suggestions), course_terms, "all", delivery, ""
    return cache_search_candidates(key, build)

def search_spelling_suggestion(query, campus):
    phrase, _ = course_search_words(query)
    if not re.fullmatch(r"[a-zA-Z]{5,}(?: [a-zA-Z]+)*", phrase):
        return ""
    names = {row["name"].casefold(): row["name"] for row in course_subjects()
             if campus == "all" or row["campus"] == campus}
    matches = get_close_matches(phrase.lower(), names, n=1, cutoff=.8)
    return re.sub(re.escape(phrase), names[matches[0]], query, count=1, flags=re.I) if matches and matches[0] != phrase.lower() else ""

def calendar_meeting_sections(code, term, campus, course_id=""):
    if campus not in CAMPUSES or not re.fullmatch(r"[A-Z&]{2,10}_[VO] \d{3}[A-Z]?", code):
        raise ValueError("Choose a valid course and campus.")
    if not code.split()[0].endswith("_V" if campus == "vancouver" else "_O"):
        raise ValueError("The course and campus do not match.")
    if term not in TERMS:
        raise ValueError("Published summer meeting options are not available from this reference dataset. Your existing schedule has not changed.")
    if course_id and not re.fullmatch(r"[A-Za-z0-9-]{1,120}", course_id):
        raise ValueError("The saved course identifier is invalid.")
    ids = [course_id] if course_id else [course["id"] for course in catalog_courses(code, term, campus) if course["code"].upper() == code]
    result = []
    for identifier in dict.fromkeys(ids):
        # Fetch fresh published availability when editing an existing booking.
        result.extend(sections.__wrapped__(identifier, term, campus))
    return result

class LocalThreadingHTTPServer(ThreadingHTTPServer):
    """HTTP server that never blocks on macOS reverse DNS for localhost."""
    def server_bind(self):
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]

class Handler(SimpleHTTPRequestHandler):
    def parse_request(self):
        if not super().parse_request():
            return False
        host = self.headers.get("Host", "")
        public_host = urlparse(PUBLIC_ORIGIN).netloc
        try:
            address = urlparse("//" + host)
            port = address.port
        except ValueError:
            self.send_error(403, "Unrecognized planner host.")
            return False
        local_host = address.hostname in LOCAL_HOSTS and host in {
            name + (f":{port}" if port is not None else "")
            for name in ("localhost", "127.0.0.1", "[::1]")
        }
        proxy_host = bool(public_host and host == public_host)
        if not (local_host or proxy_host):
            self.send_error(403, "Unrecognized planner host.")
            return False
        origin = self.headers.get("Origin")
        allowed_origins = {f"http://{host}"} if local_host else set()
        if PUBLIC_ORIGIN:
            allowed_origins.add(PUBLIC_ORIGIN)
        if urlparse(self.path).path.startswith("/api/") and (
            self.headers.get("Sec-Fetch-Site") in {"cross-site", "same-site"}
            or (origin is not None and origin not in allowed_origins)
        ):
            self.send_error(403, "Planner API requests must come from the planner page.")
            return False
        return True

    def send_head(self):
        asset = PUBLIC_ASSETS.get(urlparse(self.path).path)
        if asset is None:
            self.send_error(404, "Unknown planner page.")
            return None
        self.path = "/" + asset
        return super().send_head()

    def translate_path(self, path):
        return str(Path(__file__).parent / PUBLIC_ASSETS[urlparse(path).path])

    def address_string(self):
        """Log local client addresses without a blocking reverse-DNS lookup."""
        return self.client_address[0]

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "script-src 'self'; object-src 'none'; base-uri 'self'")
        # The frontend controls search rendering. Never let a browser retain an
        # older app.js or stylesheet after the local server has been restarted.
        if urlparse(self.path).path in ("/", "/index.html", "/app.js", "/styles.css"):
            self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/suggestions":
            query = parse_qs(parsed.query).get("query", [""])[0]
            try:
                body = json.dumps({"suggestions": course_suggestions(query)}).encode()
            except Exception:
                self.send_error(502, "Course suggestions are temporarily unavailable.")
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "private, max-age=60")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/meeting-options":
            args = parse_qs(parsed.query)
            code, campus, term = args.get("code", [""])[0].upper(), args.get("campus", [""])[0], args.get("term", [""])[0]
            status = 200
            try:
                payload = {"code": code, "campus": campus, "term": term, "sections": calendar_meeting_sections(code, term, campus, args.get("courseId", [""])[0])}
            except ValueError as error:
                status, payload = 400, {"error": str(error)}
            except Exception:
                status, payload = 502, {"error": "Published meeting options could not load. Your existing schedule has not changed. Please try again."}
            body = json.dumps(payload).encode()
            self.send_response(status); self.send_header("Content-Type", "application/json"); self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            return
        if parsed.path == "/api/transfer-credits":
            args = parse_qs(parsed.query)
            campus, source = args.get("campus", [""])[0], args.get("source", [""])[0]
            if campus not in CAMPUSES or source not in ("AP", "IB", "A-level"):
                self.send_error(400, "Choose a campus and AP, IB, or A-level.")
                return
            try:
                rows = transfer_credit_tables(campus)[source]
                subject = args.get("subject", [""])[0]
                if subject:
                    rule = next((row for row in rows if row["subject"] == subject), None)
                    if not rule:
                        self.send_error(400, "Choose a published exam subject from the suggestions.")
                        return
                    payload = evaluate_transfer_credit(rule, source, campus, args.get("score", [""])[0], args.get("program", [""])[0], args.get("specialization", [""])[0], args.get("ibDiploma", [""])[0])
                else:
                    payload = {"subjects": rows, "sourceUrl": FIRST_YEAR_CREDIT_URLS[campus]}
                body = json.dumps(payload).encode()
                self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            except ValueError as error:
                self.send_error(400, str(error))
            except Exception:
                self.send_error(502, "Published transfer-credit tables are unavailable. Manual entry is still available.")
            return
        if parsed.path == "/api/schedule":
            try:
                schedule, source = load_local_schedule_with_source()
                self.send_schedule_response(schedule, schedule, source)
            except (ValueError, OSError) as error:
                self.send_error(500, str(error))
            return
        if parsed.path == "/api/faculties":
            campus = parse_qs(parsed.query).get("campus", [""])[0]
            if campus not in CAMPUSES:
                self.send_error(400, "Choose Vancouver or Okanagan before choosing a faculty or program.")
                return
            faculties, source = faculty_options(campus)
            body = json.dumps(faculties).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("X-Planner-Faculty-Source", source)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/programs":
            faculty = parse_qs(parsed.query).get("faculty", [""])[0]
            campus = parse_qs(parsed.query).get("campus", [""])[0]
            if campus not in CAMPUSES or faculty not in faculty_options(campus)[0]:
                self.send_error(400, "Choose an undergraduate faculty or school offered at the selected campus.")
                return
            try:
                body = json.dumps(calendar_programs(faculty, campus)).encode()
            except (OSError, ValueError):
                self.send_error(502, "The UBC program list is temporarily unavailable.")
                return
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            return
        if parsed.path == "/api/degree-audit":
            args = parse_qs(parsed.query)
            program = args.get("program", [""])[0]
            specialization = args.get("specialization", [""])[0]
            specialization_name = args.get("specializationName", [""])[0]
            campus = args.get("campus", [""])[0]
            if not program or campus not in CAMPUSES:
                self.send_error(400, "Choose a campus and program before running a degree audit.")
                return
            try:
                codes, label, requirements_url, elective_credits, total_credits, exact_named_requirements = degree_audit_rules(program, specialization, specialization_name, campus)
                rule_metadata = {
                    "version": RULES_DATA_VERSION,
                    "source": "UBC Academic Calendar",
                    "sourceUrl": requirements_url,
                    "fetchedAt": datetime.now(timezone.utc).isoformat(),
                    "namedCourseConfidence": "exact" if exact_named_requirements else "reference",
                    "programCreditConfidence": "published" if total_credits else "not-extracted",
                    "electiveCreditConfidence": "published" if elective_credits else "not-extracted",
                }
                if exact_named_requirements:
                    groups = [{"label": f"Year {year}", "codes": sorted(year_codes)} for year, year_codes in PROGRAMS["bie"]["years"].items() if year_codes]
                else:
                    try:
                        groups = calendar_requirement_groups(requirements_url, campus)
                    except (OSError, ValueError):
                        groups = []
                body = json.dumps({"programLabel": label, "requirementsUrl": requirements_url, "requiredCodes": codes, "requirementGroups": groups, "electiveCreditRequirements": elective_credits, "programCreditRequirements": total_credits, "exactNamedRequirements": exact_named_requirements, "transferCreditsUrl": TRANSFER_CREDITS_URL, "ruleMetadata": rule_metadata}).encode()
                self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            except Exception as error:
                self.send_error(502, f"Degree requirements could not be reached: {error}")
            return
        if parsed.path == "/api/registration-readiness":
            args = parse_qs(parsed.query)
            campus = args.get("campus", [""])[0]
            codes = [canonical_calendar_course_code(code, campus) for code in args.get("code", [])]
            codes = [code for code in dict.fromkeys(codes) if code]
            if campus not in CAMPUSES or not codes or len(codes) > 40:
                self.send_error(400, "Provide up to 40 valid course codes for one campus.")
                return
            try:
                results = map_upstream(lambda course: calendar_course_registration_details(course, campus), codes, min(6, len(codes)))
                body = json.dumps({"campus": campus, "courses": results}).encode()
                self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            except Exception as error:
                self.send_error(502, f"Public Calendar course requirements could not be reached: {error}")
            return
        if parsed.path != "/api/search":
            return super().do_GET()
        args = parse_qs(parsed.query)
        query = args.get("query", [""])[0].strip()
        program = args.get("program", [""])[0]
        specialization = args.get("specialization", [""])[0]
        specialization_name = args.get("specializationName", [""])[0]
        scope = args.get("scope", ["required"])[0]
        campus = args.get("campus", ["vancouver"])[0]
        year = args.get("year", [""])[0]
        advanced = args.get("advanced", ["0"])[0] == "1"
        delivery = args.get("delivery", ["in-person" if advanced else "all"])[0]
        term = args.get("term", ["t1" if advanced else "auto"])[0]
        browse = args.get("browse", ["0"])[0] == "1"
        with_details = args.get("details", ["1"])[0] != "0"
        page_value = args.get("page", ["1"])[0]
        if delivery not in DELIVERY_MODES or (not query and not browse) or (advanced and (not program or not year or campus not in CAMPUSES)):
            self.send_error(400, "Provide a query. Advanced search also requires a program, year, campus, and delivery mode.")
            return
        try:
            page = int(page_value)
            if page < 1:
                raise ValueError("Choose a valid result page.")
            if browse:
                grouped_courses, total, page, page_count = browse_all_courses(page)
                campus, delivery, year, term, advanced = "all", "all", "", "auto", False
                label, requirements_url, scope_label = "All UBC programs, faculties, and specializations", COURSE_SEARCH, "All catalog courses"
                subject_suggestions = []
                result = courses_with_sections(grouped_courses, delivery) if with_details else [
                    course_offering(course, course_term, course_campus, sections=[], detailsPending=True)
                    for course, course_term, course_campus in grouped_courses
                ]
                close_courses = []
            else:
                grouped_courses, label, requirements_url, scope_label, subject_suggestions, course_terms, campus, delivery, year = search_candidates(query, term, program, specialization, specialization_name, year, scope, campus, delivery, advanced)
                result, total, page, page_count = search_result_page(grouped_courses, delivery, page, with_details)
                close_courses = courses_with_sections(close_match_groups(subject_suggestions, course_terms, campus, limit=SEARCH_PAGE_SIZE, delivery=delivery), delivery) if advanced and page == 1 and not total else []
                total = total or len(close_courses)
            if close_courses:
                page_count = 1
            campus_label = "Both campuses" if campus == "all" else CAMPUSES[campus]["label"]
            deduplicated_suggestions = []
            seen_suggestions = set()
            for suggestion in subject_suggestions:
                key = (suggestion["name"], suggestion["campus"])
                if key not in seen_suggestions:
                    seen_suggestions.add(key)
                    deduplicated_suggestions.append(suggestion)
            suggested_query = search_spelling_suggestion(query, campus) if not total and not browse else ""
            body = json.dumps({"advanced": advanced, "term": term, "campusLabel": campus_label, "deliveryLabel": DELIVERY_MODES[delivery], "programLabel": label, "requirementsUrl": requirements_url, "year": year, "scopeLabel": scope_label, "subjectSuggestions": deduplicated_suggestions, "suggestedQuery": suggested_query, "courses": result, "closeCourses": close_courses, "page": page, "pageCount": page_count, "total": total}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except Exception as error:
            self.send_error(502, f"UBC Course Search could not be reached: {error}")

    def send_schedule_response(self, schedule, payload, source=None):
        body = schedule_bytes(payload)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("ETag", schedule_revision(schedule))
        if source is not None:
            self.send_header("X-UBC-Schedule-Source", source)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self):
        if urlparse(self.path).path != "/api/schedule":
            self.send_error(404, "Unknown local storage endpoint.")
            return
        expected = self.headers.get("If-Match")
        if not expected:
            self.send_error(428, "Load the current schedule before saving it.")
            return
        if self.headers.get_content_type() != "application/json":
            self.send_error(415, "Use application/json for schedule updates.")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > MAX_SCHEDULE_FILE_BYTES:
                self.send_error(413, "Schedule updates cannot exceed 1 MB.")
                return
            if length <= 0:
                raise ValueError("Schedule updates must include a JSON object.")
            schedule = json.loads(self.rfile.read(length).decode("utf-8"))
            save_local_schedule(schedule, expected)
            self.send_schedule_response(schedule, {"saved": True})
        except ScheduleChanged as error:
            self.send_error(412, str(error))
        except (ValueError, RecursionError) as error:
            self.send_error(400, str(error))
        except OSError:
            self.send_error(500, "Could not write the local schedule.")

    def do_POST(self):
        if urlparse(self.path).path != "/api/schedule/restore-backup":
            self.send_error(404, "Unknown local storage endpoint.")
            return
        expected = self.headers.get("If-Match")
        if not expected:
            self.send_error(428, "Load the current schedule before restoring it.")
            return
        try:
            schedule = restore_local_schedule_backup(expected)
            self.send_schedule_response(schedule, schedule)
        except ScheduleChanged as error:
            self.send_error(412, str(error))
        except ValueError as error:
            self.send_error(400, str(error))
        except OSError:
            self.send_error(500, "Could not write the restored schedule.")

if __name__ == "__main__":
    host = os.environ.get("PLANNER_HOST", "127.0.0.1")
    port = int(os.environ.get("PLANNER_PORT", "8000"))
    PLANNER_DATA_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Serving Course Campus at http://{host}:{port}")
    LocalThreadingHTTPServer((host, port), Handler).serve_forever()
