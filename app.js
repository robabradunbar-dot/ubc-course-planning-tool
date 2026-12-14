const days = ["Mon","Tue","Wed","Thu","Fri"], slotsPerHour = 2;
let hourStart = 8, hourEnd = 18;
const dayAliases = { m:"Mon", mon:"Mon", monday:"Mon", t:"Tue", tu:"Tue", tue:"Tue", tues:"Tue", tuesday:"Tue", w:"Wed", wed:"Wed", wednesday:"Wed", r:"Thu", th:"Thu", thu:"Thu", thur:"Thu", thurs:"Thu", thursday:"Thu", f:"Fri", fri:"Fri", friday:"Fri" };
const PLANNER_STORAGE_KEY = "ubc-course-finder-planner", PLANNER_RECOVERY_STORAGE_KEY = "ubc-course-finder-planner-recovery", PLANNER_DISK_STORAGE_ENDPOINT = "api/schedule", PLANNER_SCHEMA_VERSION = 5, MAX_PLANNER_IMPORT_BYTES = 1_000_000, MAX_PLANNER_RECORDS = 1_000, MAX_SCHEDULE_PLANS = 4, VALID_TERMS = new Set(["s1", "s2", "t1", "t2"]), VALID_SCHEDULE_STATUSES = new Set(["reference", "needs-recheck", "confirmed"]), VALID_TRANSFER_STATUSES = new Set(["unconfirmed", "confirmed"]), VALID_TRANSFER_APPLICATIONS = new Set(["general", "program", "elective"]);
function normalizeMeetingDays(values) {
  const sourceValues = Array.isArray(values) ? values : [values];
  return [...new Set(sourceValues.flatMap(value => String(value || "").toLowerCase().split(/[\s,;/]+/).map(token => dayAliases[token.replace(".", "")]).filter(Boolean)))];
}
const currentYear = new Date().getFullYear();
const isoNow = () => new Date().toISOString();
const entryId = () => globalThis.crypto?.randomUUID?.() || `entry-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const canonicalCourseCode = (code, campus = "vancouver") => {
  const value = String(code || "").trim().toUpperCase();
  return /_[VO]\s+\d/.test(value) ? value : value.replace(/^([A-Z&]+)\s+(\d)/, `$1_${campus === "okanagan" ? "O" : "V"} $2`);
};
const normalizedCredits = value => { const credits = Number(value); return Number.isFinite(credits) && credits > 0 && credits <= 60 ? credits : null; };
const HTML_ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => HTML_ENTITIES[character]);
}

function appendUBCLink(container, value, label) {
  let url;
  try { url = new URL(value); }
  catch { return; }
  if (url.protocol !== "https:" || url.username || url.password || url.port || !(url.hostname === "ubc.ca" || url.hostname.endsWith(".ubc.ca"))) return;
  const link = document.createElement("a");
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = label;
  container.append(link);
}
function validComponent(value) {
  return value && typeof value === "object" && typeof value.section === "string" && typeof value.type === "string" && Array.isArray(value.days);
}
function normalizedComponent(value) {
  return { section: String(value.section), type: String(value.type), days: normalizeMeetingDays(value.days), start: String(value.start || ""), end: String(value.end || ""), status: String(value.status || "Not listed"), delivery: String(value.delivery || "In person") };
}
function periodStorageKey(period) { return `${Number(period.sessionYear)}:${period.term}`; }
function planName(index) { return `Plan ${String.fromCharCode(65 + index)}`; }
function planRecord(entries = [], index = 0) { return { id: `plan-${entryId()}`, name: planName(index), entries, createdAt: isoNow() }; }
function plansFromEntries(entries) {
  const plansByPeriod = {}, activePlanIds = {};
  entries.forEach(entry => {
    const key = periodStorageKey(entry.period);
    if (!plansByPeriod[key]) { const plan = planRecord([], 0); plansByPeriod[key] = [plan]; activePlanIds[key] = plan.id; }
    plansByPeriod[key][0].entries.push(entry);
  });
  return { plansByPeriod, activePlanIds };
}
function defaultPlannerStore() {
  return { version: PLANNER_SCHEMA_VERSION, profile: { program: "", specialization: "", specializationName: "", campus: "", programYear: "" }, completedCourses: [], transferCredits: [], equivalencyRules: [], degreeAudit: null, calendar: { selectedPeriod: { sessionYear: Math.max(currentYear, 2027), term: "t1" }, plansByPeriod: {}, activePlanIds: {} }, preferences: { deliveryMode: "in-person", campus: "" }, updatedAt: isoNow() };
}
function normalizedEntry(value) {
  if (!value || typeof value !== "object" || !value.course || !validComponent(value.selectedSections?.[0])) return null;
  const sessionYear = Number(value.period?.sessionYear), term = value.period?.term, campus = value.course.campus === "okanagan" ? "okanagan" : "vancouver";
  if (!Number.isInteger(sessionYear) || sessionYear < 1900 || sessionYear > 2200 || !VALID_TERMS.has(term)) return null;
  const code = String(value.course.code || "").trim(), canonicalCode = canonicalCourseCode(value.course.canonicalCode || code, campus);
  if (!code || !canonicalCode || !String(value.course.title || "").trim()) return null;
  return { id: typeof value.id === "string" && value.id ? value.id : entryId(), period: { sessionYear, term }, course: { canonicalCode, code, title: String(value.course.title), campus, sourceCourseId: typeof value.course.sourceCourseId === "string" ? value.course.sourceCourseId : null, credits: normalizedCredits(value.course.credits) }, selectedSections: value.selectedSections.filter(validComponent).map(normalizedComponent), sourceFetchedAt: typeof value.sourceFetchedAt === "string" ? value.sourceFetchedAt : null, scheduleStatus: VALID_SCHEDULE_STATUSES.has(value.scheduleStatus) ? value.scheduleStatus : "reference", origin: value.origin === "seeded" ? "seeded" : "user-added", createdAt: typeof value.createdAt === "string" ? value.createdAt : isoNow() };
}
function normalizedCompletedCourse(value) {
  if (!value || typeof value !== "object" || !value.course) return null;
  const campus = value.course.campus === "okanagan" ? "okanagan" : "vancouver", code = String(value.course.code || "").trim(), canonicalCode = canonicalCourseCode(value.course.canonicalCode || code, campus);
  if (!code || !canonicalCode || !String(value.course.title || "").trim() || !Array.isArray(value.attempts)) return null;
  const attempts = value.attempts.filter(attempt => attempt && typeof attempt === "object" &&
    (attempt.period === null || VALID_TERMS.has(attempt.period?.term) && Number.isInteger(Number(attempt.period?.sessionYear))))
    .map(attempt => ({ id: typeof attempt.id === "string" ? attempt.id : entryId(), period: attempt.period ? { sessionYear: Number(attempt.period.sessionYear), term: attempt.period.term } : null, status: attempt.status === "withdrawn" ? "withdrawn" : "completed", source: typeof attempt.source === "string" ? attempt.source : "user", sourceEntryId: typeof attempt.sourceEntryId === "string" ? attempt.sourceEntryId : null, recordedAt: typeof attempt.recordedAt === "string" ? attempt.recordedAt : isoNow() }));
  return attempts.length ? { id: typeof value.id === "string" ? value.id : entryId(), course: { canonicalCode, code, title: String(value.course.title), campus, sourceCourseId: typeof value.course.sourceCourseId === "string" ? value.course.sourceCourseId : null, credits: normalizedCredits(value.course.credits) }, attempts } : null;
}
function boundedText(value, length = 240) { return String(value || "").trim().slice(0, length); }
function normalizedTransferCredit(value) {
  if (!value || typeof value !== "object") return null;
  const credits = normalizedCredits(value.credits), application = VALID_TRANSFER_APPLICATIONS.has(value.application) ? value.application : "general", status = VALID_TRANSFER_STATUSES.has(value.status) ? value.status : "unconfirmed", campus = value.campus === "okanagan" ? "okanagan" : "vancouver";
  const source = boundedText(value.source, 80), originalCourse = boundedText(value.originalCourse, 120);
  const equivalentCode = boundedText(typeof value.ubcEquivalent === "object" ? value.ubcEquivalent?.code || value.ubcEquivalent?.canonicalCode : value.ubcEquivalent || value.equivalentCode, 240), canonicalEquivalent = equivalentCode ? canonicalCourseCode(equivalentCode, campus) : "";
  const awards = (Array.isArray(value.awards) ? value.awards : []).slice(0, 20).map(award => ({ code: boundedText(award?.code, 80), credits: normalizedCredits(award?.credits) })).filter(award => award.code && award.credits).map(award => ({ ...award, kind: /^[A-Z&]+_[VO]\s+\d{3}[A-Z]?$/.test(award.code) ? "course" : "general" }));
  const validAwards = awards.length && Math.abs(awards.reduce((total, award) => total + award.credits, 0) - credits) < .001 ? awards : [];
  if (!credits || !source || !originalCourse) return null;
  const lookup = value.lookup && typeof value.lookup === "object" ? { sourceUrl: boundedText(value.lookup.sourceUrl, 500), checkedAt: boundedText(value.lookup.checkedAt, 80), publishedRule: boundedText(value.lookup.publishedRule, 1500) } : null;
  return { id: typeof value.id === "string" && value.id ? value.id.slice(0, 120) : entryId(), source, originalCourse, credits, application, status, campus, ubcEquivalent: canonicalEquivalent ? { code: equivalentCode, canonicalCode: canonicalEquivalent } : null, awards: validAwards, examScore: boundedText(value.examScore, 30), ibDiploma: value.ibDiploma === "yes" ? "yes" : value.ibDiploma === "no" ? "no" : "", lookup, notes: boundedText(value.notes, 500), assessedAt: typeof value.assessedAt === "string" ? value.assessedAt : null, recordedAt: typeof value.recordedAt === "string" ? value.recordedAt : isoNow() };
}
function normalizedEquivalencyRule(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.codes)) return null;
  const campus = value.campus === "okanagan" ? "okanagan" : "vancouver", codes = [...new Set(value.codes.map(code => canonicalCourseCode(code, campus)).filter(Boolean))].slice(0, 20);
  if (codes.length < 2) return null;
  return { codes, campus, source: boundedText(value.source, 500), fetchedAt: typeof value.fetchedAt === "string" ? value.fetchedAt : isoNow() };
}
function normalizedPlan(value, index, period) {
  if (!value || typeof value !== "object") return null;
  const entries = (Array.isArray(value.entries) ? value.entries : []).slice(0, MAX_PLANNER_RECORDS).map(normalizedEntry).filter(entry => entry && periodStorageKey(entry.period) === periodStorageKey(period));
  const name = boundedText(value.name, 40) || planName(index);
  return { id: typeof value.id === "string" && value.id ? value.id.slice(0, 120) : `plan-${entryId()}`, name, entries, createdAt: typeof value.createdAt === "string" ? value.createdAt : isoNow() };
}
function normalizedScenarioCalendar(source, fallback, version) {
  const selected = source.calendar?.selectedPeriod || fallback.calendar.selectedPeriod, selectedPeriod = { sessionYear: Number(selected.sessionYear), term: selected.term };
  const validSelectedPeriod = Number.isInteger(selectedPeriod.sessionYear) && selectedPeriod.sessionYear >= 1900 && selectedPeriod.sessionYear <= 2200 && VALID_TERMS.has(selectedPeriod.term) ? selectedPeriod : fallback.calendar.selectedPeriod;
  const legacyEntries = Array.isArray(source.calendar?.entries) ? source.calendar.entries : [];
  if (version < 4) {
    const entries = version >= 2 ? legacyEntries : migrateLegacyCalendar(source);
    const safeEntries = entries.map(normalizedEntry).filter(Boolean).slice(0, MAX_PLANNER_RECORDS);
    return { selectedPeriod: validSelectedPeriod, ...plansFromEntries(safeEntries) };
  }
  const plansByPeriod = {}, activePlanIds = {};
  Object.entries(source.calendar?.plansByPeriod || {}).slice(0, 80).forEach(([key, plans]) => {
    const [year, term] = key.split(":"), period = { sessionYear: Number(year), term };
    if (!Number.isInteger(period.sessionYear) || !VALID_TERMS.has(period.term) || !Array.isArray(plans)) return;
    const safePlans = plans.slice(0, MAX_SCHEDULE_PLANS).map((plan, index) => normalizedPlan(plan, index, period)).filter(Boolean);
    if (!safePlans.length) return;
    plansByPeriod[key] = safePlans;
    const requestedId = source.calendar?.activePlanIds?.[key];
    activePlanIds[key] = safePlans.some(plan => plan.id === requestedId) ? requestedId : safePlans[0].id;
  });
  // A short-lived earlier scenario build could save version 4 alongside its old
  // calendar.entries shape. Preserve those courses rather than treating them as blank.
  if (!Object.keys(plansByPeriod).length && legacyEntries.length) {
    const safeEntries = legacyEntries.map(normalizedEntry).filter(Boolean).slice(0, MAX_PLANNER_RECORDS);
    return { selectedPeriod: validSelectedPeriod, ...plansFromEntries(safeEntries) };
  }
  return { selectedPeriod: validSelectedPeriod, plansByPeriod, activePlanIds };
}
function migrateLegacyCalendar(value) {
  return Object.entries(value?.calendar?.coursesByPeriod || {}).flatMap(([key, courses]) => {
    const [sessionYear, term] = key.split(":");
    return Array.isArray(courses) ? courses.map((course, index) => normalizedEntry({ id: `legacy-${key}-${index}`, period: { sessionYear: Number(sessionYear), term }, course: { code: course.code, title: course.title, campus: "vancouver" }, selectedSections: course.components || [], origin: "user-added" })).filter(Boolean) : [];
  });
}
function normalizedDegreeAudit(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.requiredCodes) || !value.program || !value.campus || !value.requirementsUrl) return null;
  const electiveCredits = value.electiveCredits && typeof value.electiveCredits === "object" ? value.electiveCredits : {};
  const programCredits = value.programCredits && typeof value.programCredits === "object" ? value.programCredits : {};
  const metadata = value.ruleMetadata && typeof value.ruleMetadata === "object" ? value.ruleMetadata : {};
  return { program: String(value.program), specialization: String(value.specialization || ""), specializationName: String(value.specializationName || ""), campus: value.campus === "okanagan" ? "okanagan" : "vancouver", programLabel: String(value.programLabel || "Selected program"), requirementsUrl: String(value.requirementsUrl), transferCreditsUrl: String(value.transferCreditsUrl || "https://students.ubc.ca/enrolment/registration/transfer-credits/"), requiredCodes: [...new Set(value.requiredCodes.map(code => String(code || "").trim()).filter(Boolean))], requirementGroups: (Array.isArray(value.requirementGroups) ? value.requirementGroups : []).slice(0, 12).filter(group => group?.label && Array.isArray(group.codes)).map(group => ({ label: boundedText(group.label, 80), codes: group.codes.slice(0, 150).map(String) })), exactNamedRequirements: value.exactNamedRequirements === true, electiveCreditRequirements: [...new Set((value.electiveCreditRequirements || []).map(Number).filter(value => Number.isFinite(value) && value >= 0))], programCreditRequirements: [...new Set((value.programCreditRequirements || []).map(Number).filter(value => Number.isFinite(value) && value >= 0))], electiveCredits: { completed: Math.max(0, Number(electiveCredits.completed) || 0), planned: Math.max(0, Number(electiveCredits.planned) || 0) }, programCredits: { completed: Math.max(0, Number(programCredits.completed) || 0), planned: Math.max(0, Number(programCredits.planned) || 0) }, ruleMetadata: { version: boundedText(metadata.version, 80) || "legacy", source: boundedText(metadata.source, 100) || "UBC Academic Calendar", sourceUrl: boundedText(metadata.sourceUrl, 500) || String(value.requirementsUrl), fetchedAt: typeof metadata.fetchedAt === "string" ? metadata.fetchedAt : (typeof value.fetchedAt === "string" ? value.fetchedAt : isoNow()), namedCourseConfidence: metadata.namedCourseConfidence === "exact" ? "exact" : "reference", programCreditConfidence: metadata.programCreditConfidence === "published" ? "published" : "not-extracted", electiveCreditConfidence: metadata.electiveCreditConfidence === "published" ? "published" : "not-extracted" }, fetchedAt: typeof value.fetchedAt === "string" ? value.fetchedAt : isoNow() };
}
function validatePlannerStore(value) {
  const fallback = defaultPlannerStore(), source = value && typeof value === "object" ? value : {}, version = Number(source.version || 1), calendar = normalizedScenarioCalendar(source, fallback, version);
  return { version: PLANNER_SCHEMA_VERSION, profile: { ...fallback.profile, ...(source.profile && typeof source.profile === "object" ? source.profile : {}) }, completedCourses: (Array.isArray(source.completedCourses) ? source.completedCourses : []).slice(0, MAX_PLANNER_RECORDS).map(normalizedCompletedCourse).filter(Boolean), transferCredits: (Array.isArray(source.transferCredits) ? source.transferCredits : []).slice(0, MAX_PLANNER_RECORDS).map(normalizedTransferCredit).filter(Boolean), equivalencyRules: (Array.isArray(source.equivalencyRules) ? source.equivalencyRules : []).slice(0, MAX_PLANNER_RECORDS).map(normalizedEquivalencyRule).filter(Boolean), degreeAudit: normalizedDegreeAudit(source.degreeAudit), calendar, preferences: { ...fallback.preferences, ...(source.preferences && typeof source.preferences === "object" ? source.preferences : {}) }, updatedAt: typeof source.updatedAt === "string" ? source.updatedAt : fallback.updatedAt };
}
function readPlannerSnapshot(key) {
  try {
    const stored = localStorage.getItem(key);
    return stored ? JSON.parse(stored) : null;
  }
  catch { return null; }
}
function savedPlanEntryCount(store) {
  return Object.values(store?.calendar?.plansByPeriod || {}).flat().reduce((count, plan) => count + (Array.isArray(plan.entries) ? plan.entries.length : 0), 0);
}
function rawScheduleEntryCount(value) {
  const calendarData = value?.calendar || {};
  const scenarioEntries = Object.values(calendarData.plansByPeriod || {}).flat().reduce((count, plan) => count + (Array.isArray(plan?.entries) ? plan.entries.length : 0), 0);
  if (scenarioEntries) return scenarioEntries;
  if (Array.isArray(calendarData.entries)) return calendarData.entries.length;
  return Object.values(calendarData.coursesByPeriod || {}).reduce((count, courses) => count + (Array.isArray(courses) ? courses.length : 0), 0);
}
function loadPlannerStore() {
  // Disk storage is the source of truth. Start empty and hydrate from the
  // local server after the page is ready, rather than restoring old samples.
  return defaultPlannerStore();
}
let plannerStore = loadPlannerStore();
const calendar = document.querySelector("#calendar"), details = document.querySelector("#details"), unscheduled = document.querySelector("#unscheduled"), calendarYear = document.querySelector("#calendar-year"), calendarTerm = document.querySelector("#calendar-term"), termLabel = document.querySelector("#term-label"), schedulePlanSelect = document.querySelector("#schedule-plan"), newSchedulePlanButton = document.querySelector("#new-schedule-plan"), duplicateSchedulePlanButton = document.querySelector("#duplicate-schedule-plan"), removeSchedulePlanButton = document.querySelector("#remove-schedule-plan"), addScheduleScenarioButton = document.querySelector("#add-schedule-scenario"), scheduleComparison = document.querySelector("#schedule-comparison"), calendarStorageStatus = document.querySelector("#calendar-storage-status"), completedCoursesPanel = document.querySelector("#completed-courses"), plannedCoursesPanel = document.querySelector("#planned-courses"), transferCreditsPanel = document.querySelector("#transfer-credits"), transferCreditForm = document.querySelector("#transfer-credit-form"), degreeAuditPanel = document.querySelector("#degree-audit"), registrationReadinessPanel = document.querySelector("#registration-readiness"), refreshRegistrationReadinessButton = document.querySelector("#refresh-registration-readiness"), refreshDegreeAuditButton = document.querySelector("#refresh-degree-audit"), clearPlannerButton = document.querySelector("#clear-planner"), clearPlannerDialog = document.querySelector("#clear-planner-dialog"), cancelClearPlannerButton = document.querySelector("#cancel-clear-planner"), confirmClearPlannerButton = document.querySelector("#confirm-clear-planner"), removeTakenDialog = document.querySelector("#remove-taken-dialog"), removeTakenDescription = document.querySelector("#remove-taken-description"), cancelRemoveTakenButton = document.querySelector("#cancel-remove-taken"), confirmRemoveTakenButton = document.querySelector("#confirm-remove-taken"), exportPlannerButton = document.querySelector("#export-planner"), importPlannerButton = document.querySelector("#import-planner"), restorePlannerBackupButton = document.querySelector("#restore-planner-backup"), importPlannerFile = document.querySelector("#import-planner-file");
function showPlannerPage(view, updateHistory = true) {
  const names = { home: "Course Finder", calendar: "Calendar", ready: "Registration checks", audit: "Degree progress" };
  if (!Object.hasOwn(names, view)) view = "home";
  if (view !== "home") closeCourseSuggestions();
  document.querySelectorAll("main > [data-page]").forEach(page => { page.hidden = page.dataset.page !== view; });
  document.querySelectorAll(".site-nav [data-view]").forEach(link => {
    if (link.dataset.view === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  if (updateHistory && window.location.hash !== `#${view}`) history.pushState(null, "", `#${view}`);
  document.title = `Course Campus · ${names[view]}`;
  if (view === "calendar") renderCalendar();
}
let diskWriteQueue = Promise.resolve(), diskRevision = null, diskSaveConflict = false, plannerEditGeneration = 0;
const browserPlannerMode = document.querySelector('meta[name="planner-storage"]')?.content === "browser";
const browserPlannerKey = "course-campus-hosted-planner-v1";
const saveRestoreMenu = document.querySelector(".save-restore-menu");
const themeToggle = document.querySelector("#theme-toggle");
document.querySelector("#planner-storage-explanation").textContent = browserPlannerMode
  ? "Plans and records are saved in this browser on this device."
  : "Plans and records are saved to the local planner file, ubcschedule.json.";
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || !saveRestoreMenu.open || document.querySelector("dialog[open]")) return;
  saveRestoreMenu.open = false;
  saveRestoreMenu.querySelector("summary").focus();
});
document.addEventListener("click", event => {
  if (saveRestoreMenu.open && !saveRestoreMenu.contains(event.target)) saveRestoreMenu.open = false;
});
function applyPlannerTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  themeToggle.setAttribute("aria-pressed", String(dark));
  themeToggle.textContent = dark ? "Light mode" : "Dark mode";
}
try {
  const savedTheme = localStorage.getItem("course-campus-theme");
  applyPlannerTheme(savedTheme === "dark" || (!savedTheme && matchMedia("(prefers-color-scheme: dark)").matches));
} catch { applyPlannerTheme(matchMedia("(prefers-color-scheme: dark)").matches); }
themeToggle.addEventListener("click", () => {
  const dark = document.documentElement.dataset.theme !== "dark";
  applyPlannerTheme(dark);
  try { localStorage.setItem("course-campus-theme", dark ? "dark" : "light"); } catch { /* Keep the current theme for this page. */ }
});
const saveAlert = document.querySelector("#planner-save-alert");
function showSaveAlert(message = "") {
  saveAlert.textContent = message;
  saveAlert.hidden = !message;
  if (message) calendarStorageStatus.textContent = message;
}
const transferStatus = document.querySelector("#transfer-lookup-status"), transferFields = transferCreditForm.elements;
const transferActionStatus = document.querySelector("#transfer-action-status");
const cancelTransferEdit = document.querySelector("#cancel-transfer-edit");
let editingTransfer = null, transferSaveNotice = 0;
let transferRules = [], transferSuggestion = null, transferLookupRevision = 0, transferLookupTimer, transferApplicationEdited = false;
const transferTableCache = new Map();
function transferApplicationRecommendation(awards, campus, publishedRule = "") {
  const audit = plannerStore.degreeAudit;
  if (!awards.length || awards.some(award => !award.code)) return { value: "general", reason: "An assessed subject or course equivalent is needed before recommending a narrower application." };
  if (!auditMatchesProfile(audit) || plannerStore.profile.campus !== campus) return { value: "general", reason: "Run a degree audit for this campus to check how the award fits your program." };
  if (/not for credit/i.test(publishedRule) || (plannerStore.profile.program === "bie" || plannerStore.profile.specialization === "bie") && awards.some(award => /^(?:ECON|COMM|COEC)_/.test(award.code))) return { value: "general", reason: "This award has program-specific restrictions; keep it general until its application is assessed." };
  const matched = awards.filter(award => award.kind === "course" && audit.requiredCodes.includes(award.code)).length;
  if (audit.exactNamedRequirements && matched === awards.length) return { value: "program", reason: "Every awarded course matches the published named requirements for your selected program." };
  if (matched) return { value: "general", reason: "The award contains mixed or conditional program matches. Review its components before assigning the whole credit amount." };
  if (audit.exactNamedRequirements && audit.electiveCreditRequirements.some(total => total > 0)) return { value: "elective", reason: "No named requirement matches, and your program lists elective credits. Suggested elective use still depends on that category’s restrictions." };
  return { value: "general", reason: "The published audit does not establish a specific program or elective application for this award." };
}
function updateTransferApplicationRecommendation() {
  const element = document.querySelector("#transfer-application-recommendation");
  const awards = transferSuggestion?.awards || (transferFields.manualEntry.checked || !transferIsExam() ? [{ code: canonicalCourseCode(transferFields.ubcEquivalent.value, transferFields.campus.value), kind: "course" }] : []);
  if (!awards.length || !normalizedCredits(transferFields.credits.value)) { element.textContent = "A credit application will be suggested after you enter an award."; delete element.dataset.recommendedApplication; return; }
  const recommendation = transferApplicationRecommendation(awards, transferFields.campus.value, transferSuggestion?.publishedRule || "");
  const labels = { general: "General credit", program: "Program credit", elective: "Elective credit" };
  element.textContent = `Recommended: ${labels[recommendation.value]}. ${recommendation.reason} You can change the application.`;
  element.dataset.recommendedApplication = recommendation.value;
  if (!transferApplicationEdited) transferFields.application.value = recommendation.value;
}
function transferIsExam() { return ["AP", "IB", "A-level"].includes(transferFields.source.value); }
function transferMessage(message, sourceUrl = "", publishedRule = "") {
  transferStatus.textContent = message;
  if (publishedRule) { const paragraph = document.createElement("span"); paragraph.textContent = ` ${publishedRule}`; transferStatus.append(paragraph); }
  appendUBCLink(transferStatus, sourceUrl, "View UBC’s published exam-credit rule ↗");
}
function transferMatch() {
  const normalize = value => value.toLowerCase().replace(/^(?:ap|ib|a-level)\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();
  const input = normalize(transferFields.originalCourse.value);
  if (!input) return null;
  const exact = transferRules.find(rule => normalize(rule.subject) === input);
  if (exact) return exact;
  if (transferFields.source.value === "IB" && !/\b(?:hl|sl)\b/.test(input)) return null;
  const words = input.split(/\s+/);
  const matches = transferRules.filter(rule => words.every(word => word.length >= 2 && normalize(rule.subject).split(/\s+/).some(part => part.startsWith(word))));
  return matches.length === 1 ? matches[0] : null;
}
function updateTransferScoreChoices() {
  const source = transferFields.source.value, previous = transferFields.examScore.value;
  const letterIB = transferMatch()?.minimumScore === "A or B" || /\btheory of knowledge\b/i.test(transferFields.originalCourse.value);
  const scores = source === "AP" ? ["1", "2", "3", "4", "5"] : source === "A-level" ? ["A*", "A", "B", "C", "D", "E", "U"] : letterIB ? ["A", "B", "C", "D", "E"] : ["1", "2", "3", "4", "5", "6", "7"];
  transferFields.examScore.replaceChildren(new Option("Choose score", ""), ...scores.map(score => new Option(score, score)));
  if (scores.includes(previous)) transferFields.examScore.value = previous;
}
async function configureTransferForm(reloadRules = true) {
  transferLookupRevision++;
  transferSuggestion = null;
  if (!transferFields.campus.value && plannerStore.profile.campus) transferFields.campus.value = plannerStore.profile.campus;
  const exam = transferIsExam(), manual = !exam || transferFields.manualEntry.checked;
  document.querySelector("#transfer-exam-score-label").hidden = !exam;
  document.querySelector("#transfer-other-score-label").hidden = exam || !transferFields.source.value;
  document.querySelector("#transfer-ib-diploma-label").hidden = transferFields.source.value !== "IB";
  transferFields.examScore.required = exam && !manual;
  transferFields.ibDiploma.required = transferFields.source.value === "IB" && !manual;
  transferFields.ubcEquivalent.readOnly = !manual; transferFields.credits.readOnly = !manual;
  transferCreditForm.querySelector("button[type=submit]").disabled = !manual;
  if (!manual) { transferFields.ubcEquivalent.value = ""; transferFields.credits.value = ""; }
  updateTransferApplicationRecommendation();
  updateTransferScoreChoices();
  if (!exam) {
    transferRules = []; document.querySelector("#transfer-exam-subjects").replaceChildren();
    transferMessage(transferFields.source.value ? "Post-secondary and other exams require institution-specific assessment. Enter your awarded equivalent and credits manually; you can also record the score or grade." : "Choose a source and campus to look up published exam credit.");
    return;
  }
  const campus = transferFields.campus.value, source = transferFields.source.value;
  if (!campus) { transferMessage("Choose the campus where this credit will apply."); return; }
  if (reloadRules) {
    transferRules = []; document.querySelector("#transfer-exam-subjects").replaceChildren();
    transferMessage("Loading UBC’s published exam subjects…");
    try {
      const key = `${campus}:${source}`;
      let data = transferTableCache.get(key);
      if (!data) {
        const response = await fetch(`api/transfer-credits?${new URLSearchParams({ campus, source })}`);
        if (!response.ok) throw new Error();
        data = await response.json();
        if (!Array.isArray(data.subjects)) throw new Error();
        transferTableCache.set(key, data);
      }
      if (campus !== transferFields.campus.value || source !== transferFields.source.value) return;
      transferRules = data.subjects;
      document.querySelector("#transfer-exam-subjects").replaceChildren(...transferRules.map(rule => new Option(rule.subject, rule.subject)));
    } catch {
      if (campus === transferFields.campus.value && source === transferFields.source.value) transferMessage("The published table could not load. You can enter an assessed award manually.");
      return;
    }
  }
  if (campus !== transferFields.campus.value || source !== transferFields.source.value) return;
  if (manual) { transferMessage("Manual entry: enter the credit UBC assessed for you. The exam score will be kept with the record."); return; }
  await refreshTransferLookup();
}
async function refreshTransferLookup() {
  clearTimeout(transferLookupTimer);
  const revision = ++transferLookupRevision;
  transferSuggestion = null;
  if (!transferIsExam() || transferFields.manualEntry.checked) return;
  transferFields.ubcEquivalent.value = ""; transferFields.credits.value = "";
  updateTransferApplicationRecommendation();
  transferCreditForm.querySelector("button[type=submit]").disabled = true;
  updateTransferScoreChoices();
  const rule = transferMatch(), score = transferFields.examScore.value;
  if (!rule) { transferMessage("Type or choose a published exam subject. For IB, include HL or SL; ambiguous or unlisted courses need manual assessment."); return; }
  if (!score || transferFields.source.value === "IB" && !transferFields.ibDiploma.value) { transferMessage(`${rule.subject}: choose your exam score${transferFields.source.value === "IB" ? " and diploma qualification" : ""}.`); return; }
  const context = { campus: transferFields.campus.value, source: transferFields.source.value, subject: rule.subject, score, ibDiploma: transferFields.ibDiploma.value, program: plannerStore.profile.program || "", specialization: plannerStore.profile.specialization || "" };
  transferMessage("Finding the published course equivalent and credit amount…");
  try {
    const response = await fetch(`api/transfer-credits?${new URLSearchParams(context)}`);
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (revision !== transferLookupRevision) return;
    transferMessage(`${rule.subject}: ${data.message}`, data.sourceUrl, data.publishedRule);
    if (data.outcome !== "suggested") { transferFields.credits.value = data.credits ?? ""; return; }
    transferSuggestion = { ...data, context };
    transferFields.ubcEquivalent.value = data.awards.map(award => award.code).join(" + ");
    transferFields.credits.value = data.credits;
    updateTransferApplicationRecommendation();
    transferCreditForm.querySelector("button[type=submit]").disabled = false;
  } catch { if (revision === transferLookupRevision) transferMessage("The lookup could not complete. Try again or enter an assessed award manually."); }
}
for (const name of ["source", "campus", "manualEntry"]) transferFields[name].addEventListener("change", () => {
  if (name !== "manualEntry") transferApplicationEdited = false;
  if (name === "source") { transferFields.examScore.value = ""; transferFields.ubcEquivalent.value = ""; transferFields.credits.value = ""; }
  configureTransferForm(name !== "manualEntry");
});
for (const name of ["examScore", "ibDiploma"]) transferFields[name].addEventListener("change", refreshTransferLookup);
transferFields.originalCourse.addEventListener("input", () => {
  transferApplicationEdited = false;
  transferLookupRevision++; transferSuggestion = null;
  if (!transferIsExam() || transferFields.manualEntry.checked) return;
  transferFields.ubcEquivalent.value = ""; transferFields.credits.value = ""; transferCreditForm.querySelector("button[type=submit]").disabled = true;
  updateTransferApplicationRecommendation();
  updateTransferScoreChoices();
  clearTimeout(transferLookupTimer); transferLookupTimer = setTimeout(refreshTransferLookup, 250);
});
transferFields.application.addEventListener("change", () => { transferApplicationEdited = true; });
for (const name of ["ubcEquivalent", "credits"]) transferFields[name].addEventListener("input", updateTransferApplicationRecommendation);

function browserPlannerRequest(action, snapshot) {
  // Serialize revision checks and one-key updates across tabs of this origin.
  if (!navigator.locks) throw new Error("Use a browser that supports local planner saves over HTTPS.");
  return navigator.locks.request(browserPlannerKey, () => {
    const raw = localStorage.getItem(browserPlannerKey);
    const saved = raw ? JSON.parse(raw) : { current: {}, backup: null, revision: '"empty"' };
    if (action === "load") return new Response(JSON.stringify(saved.current), { headers: { ETag: saved.revision } });
    if (diskRevision !== saved.revision) return new Response(null, { status: 412 });
    if (action === "restore" && saved.backup === null) throw new Error("There is no browser backup yet.");
    const revision = `"${entryId()}"`;
    const current = action === "restore" ? saved.backup : JSON.parse(snapshot);
    localStorage.setItem(browserPlannerKey, JSON.stringify({ current, backup: saved.current, revision }));
    return new Response(JSON.stringify(current), { headers: { ETag: revision } });
  });
}

function persistPlannerStore(message = "Saved in this browser.") {
  plannerStore.updatedAt = isoNow();
  plannerEditGeneration++;
  const snapshot = JSON.stringify(plannerStore);
  // Browser storage is a fallback. An unavailable cache must not block disk writes.
  try {
    if (!browserPlannerMode) localStorage.setItem(PLANNER_RECOVERY_STORAGE_KEY, snapshot);
  } catch { /* Keep saving to disk. */ }
  calendarStorageStatus.textContent = browserPlannerMode ? "Saving in this browser…" : "Saving to ubcschedule.json…";
  diskWriteQueue = diskWriteQueue.then(async () => {
    if (diskSaveConflict) return;
    if (!diskRevision) throw new Error("The saved planner did not load. Export your edits before reloading.");
    if (new Blob([snapshot]).size > MAX_PLANNER_IMPORT_BYTES) throw new Error("The planner exceeds its 1 MB storage limit. Export your changes or remove records to save again.");
    const response = browserPlannerMode ? await browserPlannerRequest("save", snapshot) : await fetch(PLANNER_DISK_STORAGE_ENDPOINT, {
      method: "PUT", headers: { "Content-Type": "application/json", "If-Match": diskRevision }, body: snapshot
    });
    updateDiskRevision(response);
    try { if (!browserPlannerMode) localStorage.setItem(PLANNER_STORAGE_KEY, snapshot); }
    catch { /* The disk save completed. */ }
    showSaveAlert();
    calendarStorageStatus.textContent = `${message} ${browserPlannerMode ? "Saved on this browser and device." : "Saved to ubcschedule.json."}`;
  }).catch(error => showSaveAlert(error.message || "Could not save ubcschedule.json."));
}

function updateDiskRevision(response) {
  if (response.status === 412) {
    diskSaveConflict = true;
    throw new Error("Another tab changed the saved planner. Export your unsaved edits before reloading the latest schedule.");
  }
  if (!response.ok) throw new Error("Could not update the local schedule file.");
  diskRevision = response.headers.get("ETag");
}
function exportPlannerData() {
  const exportedAt = isoNow(), data = { ...plannerStore, exportedAt };
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" }), url = URL.createObjectURL(blob), download = document.createElement("a");
  download.href = url;
  download.download = `ubc-course-planning-tool-${exportedAt.slice(0, 10)}.json`;
  document.body.append(download);
  download.click();
  download.remove();
  URL.revokeObjectURL(url);
  if (calendarStorageStatus) calendarStorageStatus.textContent = "Planner data exported as JSON.";
}
async function restorePlannerBackup() {
  const backup = browserPlannerMode ? "the previous browser save" : "ubcschedulebackup.json";
  if (!window.confirm(`Restore ${backup}? This replaces the currently loaded planner with the most recent saved backup.`)) return;
  restorePlannerBackupButton.disabled = true;
  calendarStorageStatus.textContent = `Restoring ${backup}…`;
  const generation = plannerEditGeneration;
  diskWriteQueue = diskWriteQueue.then(async () => {
    if (diskSaveConflict || !diskRevision || generation !== plannerEditGeneration) throw new Error("The planner changed before restore. Export your edits and reload before retrying.");
    const response = browserPlannerMode ? await browserPlannerRequest("restore") : await fetch("api/schedule/restore-backup", { method: "POST", headers: { "If-Match": diskRevision } });
    updateDiskRevision(response);
    const restored = validatePlannerStore(await response.json());
    if (generation !== plannerEditGeneration) {
      diskSaveConflict = true;
      throw new Error("There were edits during restore. Export them before reloading the restored schedule.");
    }
    plannerStore = restored;
    const snapshot = JSON.stringify(plannerStore);
    try {
      if (!browserPlannerMode) {
        localStorage.setItem(PLANNER_RECOVERY_STORAGE_KEY, snapshot);
        localStorage.setItem(PLANNER_STORAGE_KEY, snapshot);
      }
    } catch { /* Restoring the disk snapshot succeeded. */ }
    renderPlannerStore();
    showSaveAlert();
    calendarStorageStatus.textContent = `Restored ${backup}.`;
  }).catch(error => showSaveAlert(error.message || `Could not restore ${backup}.`))
    .finally(() => { restorePlannerBackupButton.disabled = false; });
  await diskWriteQueue;
}
function importablePlannerStore(value) {
  if (!value || typeof value !== "object") return false;
  const version = Number(value.version || 1);
  if (version > PLANNER_SCHEMA_VERSION || version < 1) return false;
  if (version >= 4) return Boolean(value.calendar && value.calendar.plansByPeriod && typeof value.calendar.plansByPeriod === "object" && value.calendar.activePlanIds && typeof value.calendar.activePlanIds === "object" && value.calendar.selectedPeriod && VALID_TERMS.has(value.calendar.selectedPeriod.term) && Number.isInteger(Number(value.calendar.selectedPeriod.sessionYear)));
  if (version >= 2) return Boolean(value.calendar && Array.isArray(value.calendar.entries) && value.calendar.entries.length <= MAX_PLANNER_RECORDS && value.calendar.selectedPeriod && VALID_TERMS.has(value.calendar.selectedPeriod.term) && Number.isInteger(Number(value.calendar.selectedPeriod.sessionYear)) && Array.isArray(value.completedCourses) && value.completedCourses.length <= MAX_PLANNER_RECORDS && (!value.transferCredits || Array.isArray(value.transferCredits) && value.transferCredits.length <= MAX_PLANNER_RECORDS) && (!value.equivalencyRules || Array.isArray(value.equivalencyRules) && value.equivalencyRules.length <= MAX_PLANNER_RECORDS));
  return Boolean(value.calendar && value.calendar.coursesByPeriod && typeof value.calendar.coursesByPeriod === "object");
}
function applyImportedPlannerStore(value) {
  plannerStore = validatePlannerStore(value);
  activeYear = plannerStore.calendar.selectedPeriod.sessionYear;
  activeTerm = plannerStore.calendar.selectedPeriod.term;
  populatePlanningYears(calendarYear, activeYear);
  calendarTerm.value = activeTerm;
  calendarView.value = ["week", "agenda"].includes(plannerStore.preferences.calendarView) ? plannerStore.preferences.calendarView : "auto";
  document.querySelector("#booking-feedback").hidden = true;
  document.querySelector("#conflict-undo-notice").hidden = true;
  resetTransferEdit();
  resetDetails();
  renderCompletedCourses();
  renderTransferCredits();
  renderDegreeAudit();
  renderCalendar();
  const plannedCount = allSelectedPlanEntries().length;
  persistPlannerStore(`Imported ${plannedCount} active-plan course${plannedCount === 1 ? "" : "s"} and ${plannerStore.completedCourses.length} completed course record${plannerStore.completedCourses.length === 1 ? "" : "s"}.`);
  openConflictDialog("import");
}
async function importPlannerData(file) {
  if (!file) return;
  try {
    if (file.size > 8 * MAX_PLANNER_IMPORT_BYTES) throw new Error("That JSON file exceeds the legacy import limit.");
    const raw = JSON.parse(await file.text());
    if (!importablePlannerStore(raw)) throw new Error("That file is not a valid Course Campus planner export.");
    const imported = validatePlannerStore(raw);
    if (new Blob([JSON.stringify(imported)]).size > MAX_PLANNER_IMPORT_BYTES) throw new Error("This import exceeds 1 MB of planner data.");
    const importedPlanCount = savedPlanEntryCount(imported), summary = `${importedPlanCount} planned course${importedPlanCount === 1 ? "" : "s"} across saved plans and ${imported.completedCourses.length} completed course record${imported.completedCourses.length === 1 ? "" : "s"}`;
    if (!window.confirm(`Import ${summary}? This replaces the planner data currently stored in this browser.`)) return;
    applyImportedPlannerStore(raw);
  } catch (error) { if (calendarStorageStatus) calendarStorageStatus.textContent = error.message || "Could not import that JSON file."; }
  finally { importPlannerFile.value = ""; }
}
// Keep the approved 2027–28 plan selected when it is still a future planning year.
let activeYear = plannerStore.calendar.selectedPeriod.sessionYear, activeTerm = plannerStore.calendar.selectedPeriod.term;
function populatePlanningYears(select, selectedYear) {
  const saved = Object.keys(plannerStore.calendar.plansByPeriod).map(key => Number(key.split(":")[0]));
  const years = [...new Set([currentYear, currentYear + 1, currentYear + 2, currentPlanningPeriod().year, selectedYear, ...saved])]
    .filter(year => Number.isInteger(year) && year >= 1900 && year <= 2200).sort((a, b) => a - b);
  select.replaceChildren(...years.map(year => new Option(`${year}${year === currentYear ? " (current year)" : ""}`, String(year))), new Option("Other year…", "other"));
  select.value = String(selectedYear);
  select.dataset.planningYear = select.value;
}
function selectedPlanningYear(select, fallback) {
  if (select.value !== "other") {
    select.dataset.planningYear = select.value;
    return Number(select.value) || fallback;
  }
  const answer = window.prompt("Enter the starting year of the academic session (1900–2200).", String(fallback));
  const year = Number(answer);
  const chosen = /^\d{4}$/.test(answer || "") && year >= 1900 && year <= 2200 ? year : fallback;
  populatePlanningYears(select, chosen);
  return chosen;
}
populatePlanningYears(calendarYear, activeYear);
calendarTerm.value = activeTerm;
const toMinutes = value => { const [hour, minute] = value.split(":").map(Number); return hour * 60 + minute; };
const rowFor = value => 2 + (toMinutes(value) - hourStart * 60) / 30;
function calendarPeriodLabel() {
  if (activeTerm === "s1") return `Summer Term 1 · May–June ${activeYear}`;
  if (activeTerm === "s2") return `Summer Term 2 · July–August ${activeYear}`;
  if (activeTerm === "t2") return `Winter Term 2 · January–April ${activeYear + 1}`;
  return `Winter Term 1 · September–December ${activeYear}`;
}
function periodLabel(period) {
  if (period === null) return "Completion term unknown";
  const year = Number(period.sessionYear);
  if (period.term === "s1") return `Summer Term 1 · May–June ${year}`;
  if (period.term === "s2") return `Summer Term 2 · July–August ${year}`;
  if (period.term === "t2") return `Winter Term 2 · January–April ${year + 1}`;
  return `Winter Term 1 · September–December ${year}`;
}
const periodKey = (year = activeYear, term = activeTerm) => `${year}:${term}`;
function plansForPeriod(year = activeYear, term = activeTerm, create = false) {
  const key = periodKey(year, term);
  if (!plannerStore.calendar.plansByPeriod[key] && create) plannerStore.calendar.plansByPeriod[key] = [];
  return plannerStore.calendar.plansByPeriod[key] || [];
}
function activePlanForPeriod(year = activeYear, term = activeTerm) {
  const key = periodKey(year, term), plans = plansForPeriod(year, term), selectedId = plannerStore.calendar.activePlanIds[key];
  const plan = plans.find(candidate => candidate.id === selectedId) || plans[0];
  if (plan) plannerStore.calendar.activePlanIds[key] = plan.id;
  return plan;
}
function activePlanEntries(year = activeYear, term = activeTerm) { return activePlanForPeriod(year, term)?.entries || []; }
function allSelectedPlanEntries() {
  return Object.keys(plannerStore.calendar.plansByPeriod).flatMap(key => {
    const [year, term] = key.split(":"), plan = activePlanForPeriod(Number(year), term); return plan ? plan.entries : [];
  });
}
function scenarioPlanCount() { return plansForPeriod().length; }
function scenarioLabel(plan = activePlanForPeriod()) { return plan ? `${plan.name} · ${calendarPeriodLabel()}` : calendarPeriodLabel(); }
function classForEntry(id) {
  const hash = [...id].reduce((total, character) => (total * 31 + character.charCodeAt(0)) >>> 0, 0);
  return coursePalette[hash % coursePalette.length];
}
function courseForEntry(entry) {
  return { id: entry.id, entry, code: entry.course.code, title: entry.course.title, className: classForEntry(entry.id), components: entry.selectedSections };
}
function activeCourses() {
  return activePlanEntries().map(courseForEntry);
}
function samePlanningPeriod(first, second) {
  return first.period.sessionYear === second.period.sessionYear && first.period.term === second.period.term;
}
function hasInternalMeetingConflict(entry) {
  return entry.selectedSections.some((section, index) => entry.selectedSections.slice(index + 1).some(other => sectionsOverlap(section, other)));
}
function calendarConflictGroups(entries = activePlanEntries()) {
  const parent = new Map(entries.map(entry => [entry.id, entry.id]));
  const rootFor = id => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    while (id !== root) { const next = parent.get(id); parent.set(id, root); id = next; }
    return root;
  };
  const join = (first, second) => { const firstRoot = rootFor(first), secondRoot = rootFor(second); if (firstRoot !== secondRoot) parent.set(secondRoot, firstRoot); };
  entries.forEach((entry, index) => entries.slice(index + 1).forEach(other => {
    if (samePlanningPeriod(entry, other) && entry.selectedSections.some(section => other.selectedSections.some(candidate => sectionsOverlap(section, candidate)))) join(entry.id, other.id);
  }));
  const groups = new Map();
  entries.forEach(entry => { const root = rootFor(entry.id); if (!groups.has(root)) groups.set(root, []); groups.get(root).push(entry); });
  return [...groups.values()].filter(group => group.length > 1 || group.some(hasInternalMeetingConflict));
}
function calendarEventKey(course, component, day) {
  return `${course.id}:${component.section}:${component.type}:${day}`;
}
function calendarEventLayouts(courses) {
  const eventsByDay = new Map(days.map(day => [day, []])), layouts = new Map();
  courses.forEach(course => course.components.forEach(component => {
    const meetingDays = normalizeMeetingDays(component.days);
    if (!/^\d{2}:\d{2}$/.test(component.start || "") || !/^\d{2}:\d{2}$/.test(component.end || "")) return;
    meetingDays.forEach(day => eventsByDay.get(day)?.push({ course, component, day, start: toMinutes(component.start), end: toMinutes(component.end) }));
  }));
  eventsByDay.forEach(events => {
    const sorted = events.sort((first, second) => first.start - second.start || first.end - second.end), clusters = [];
    let cluster = [], clusterEnd = -Infinity;
    sorted.forEach(event => {
      if (cluster.length && event.start >= clusterEnd) { clusters.push(cluster); cluster = []; clusterEnd = -Infinity; }
      cluster.push(event); clusterEnd = Math.max(clusterEnd, event.end);
    });
    if (cluster.length) clusters.push(cluster);
    clusters.forEach(group => {
      const columnEnds = [];
      group.forEach(event => {
        let column = columnEnds.findIndex(end => end <= event.start);
        if (column < 0) { column = columnEnds.length; columnEnds.push(event.end); }
        else columnEnds[column] = event.end;
        layouts.set(calendarEventKey(event.course, event.component, event.day), { index: column, count: 0, conflict: group.length > 1 });
      });
      group.forEach(event => { const layout = layouts.get(calendarEventKey(event.course, event.component, event.day)); layout.count = columnEnds.length; });
    });
  });
  return layouts;
}
function resetDetails() {
  details.innerHTML = "<h2>Choose a class</h2><p>Select a calendar block to see its lecture or discussion details.</p>";
}
function planMetrics(plan) {
  const components = plan.entries.flatMap(entry => entry.selectedSections), credits = plannedCourseCredits(plan.entries), statuses = components.map(component => String(component.status || "").toLowerCase());
  const largestGap = days.reduce((largest, day) => {
    const meetings = components.filter(component => normalizeMeetingDays(component.days).includes(day) && /^\d{2}:\d{2}$/.test(component.start || "") && /^\d{2}:\d{2}$/.test(component.end || "")).map(component => ({ start: toMinutes(component.start), end: toMinutes(component.end) })).sort((left, right) => left.start - right.start);
    return meetings.reduce((dayLargest, meeting, index) => index ? Math.max(dayLargest, Math.max(0, meeting.start - meetings[index - 1].end)) : dayLargest, 0);
  }, 0);
  return { courses: plan.entries.length, credits, conflicts: calendarConflictGroups(plan.entries).length, open: statuses.filter(status => /open/.test(status)).length, waitlisted: statuses.filter(status => /waitlist/.test(status)).length, largestGap };
}
function gapLabel(minutes) { return minutes ? `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m` : "None"; }
function renderScenarioControls() {
  const plans = plansForPeriod(), active = activePlanForPeriod();
  schedulePlanSelect.innerHTML = plans.length ? plans.map(plan => `<option value="${escapeHTML(plan.id)}">${escapeHTML(plan.name)}${plan.id === active?.id ? " (active)" : ""}</option>`).join("") : '<option value="">No saved plans</option>';
  schedulePlanSelect.disabled = !plans.length;
  if (active) schedulePlanSelect.value = active.id;
  newSchedulePlanButton.disabled = plans.length >= MAX_SCHEDULE_PLANS;
  addScheduleScenarioButton.disabled = plans.length >= MAX_SCHEDULE_PLANS;
  duplicateSchedulePlanButton.disabled = !plans.length || plans.length >= MAX_SCHEDULE_PLANS;
  removeSchedulePlanButton.disabled = plans.length <= 1;
  const fragment = document.createDocumentFragment();
  plans.forEach(plan => {
    const metrics = planMetrics(plan), row = document.createElement("div"), select = document.createElement("button"), heading = document.createElement("strong"), summary = document.createElement("span"), remove = document.createElement("button");
    row.className = `scenario-row${plan.id === active.id ? " active" : ""}`;
    select.type = "button"; select.className = "scenario-select"; select.setAttribute("aria-label", `Switch to ${plan.name}`);
    heading.textContent = plan.name;
    summary.textContent = `${metrics.courses} course${metrics.courses === 1 ? "" : "s"} · ${metrics.credits} credits · ${metrics.conflicts} conflict${metrics.conflicts === 1 ? "" : "s"} · ${metrics.open} open · ${metrics.waitlisted} waitlisted · largest gap ${gapLabel(metrics.largestGap)}`;
    select.append(heading, summary);
    select.addEventListener("click", () => activateSchedulePlan(plan.id));
    remove.type = "button"; remove.className = "scenario-remove"; remove.textContent = "−"; remove.title = `Remove ${plan.name}`; remove.setAttribute("aria-label", `Remove ${plan.name}`); remove.disabled = plans.length <= 1;
    remove.addEventListener("click", () => removeSchedulePlan(plan.id));
    row.append(select, remove); fragment.append(row);
  });
  if (!plans.length) { const message = document.createElement("p"); message.textContent = "No schedule scenarios yet. Choose New plan to begin."; fragment.append(message); }
  scheduleComparison.replaceChildren(fragment);
}
function clonePlanEntry(entry) { return { ...entry, id: entryId(), period: { ...entry.period }, course: { ...entry.course }, selectedSections: entry.selectedSections.map(component => ({ ...component, days: [...component.days] })), createdAt: isoNow() }; }
function createSchedulePlan(duplicate = false, direct = false) {
  const plans = plansForPeriod(activeYear, activeTerm, true);
  if (plans.length >= MAX_SCHEDULE_PLANS) { calendarStorageStatus.textContent = `A term can have up to ${MAX_SCHEDULE_PLANS} saved plans.`; return; }
  const sourcePlan = activePlanForPeriod();
  const defaultName = Array.from({ length: MAX_SCHEDULE_PLANS }, (_, index) => planName(index))
    .find(name => !plans.some(plan => plan.name.toLowerCase() === name.toLowerCase()));
  const requestedName = direct ? defaultName : window.prompt("Name this schedule plan", defaultName);
  if (requestedName === null) return;
  const name = boundedText(requestedName, 40) || defaultName;
  if (plans.some(plan => plan.name.toLowerCase() === name.toLowerCase())) { calendarStorageStatus.textContent = "Choose a different plan name for this term."; return; }
  const plan = { ...planRecord(duplicate && sourcePlan ? sourcePlan.entries.map(clonePlanEntry) : [], plans.length), name };
  plans.push(plan); plannerStore.calendar.activePlanIds[periodKey()] = plan.id;
  persistPlannerStore(`${plan.name} was created for ${calendarPeriodLabel()}.`); resetDetails(); renderCalendar(); renderDegreeAudit();
}
function activateSchedulePlan(planId) {
  const plan = plansForPeriod().find(candidate => candidate.id === planId);
  if (!plan) return;
  plannerStore.calendar.activePlanIds[periodKey()] = plan.id;
  persistPlannerStore(`${plan.name} selected for ${calendarPeriodLabel()}.`); resetDetails(); renderCalendar(); renderDegreeAudit();
}
function removeSchedulePlan(planId = "") {
  const plans = plansForPeriod(), active = activePlanForPeriod(), plan = plans.find(candidate => candidate.id === (planId || active?.id));
  if (!plan || plans.length <= 1 || !window.confirm(`Remove ${plan.name} for ${calendarPeriodLabel()}? Its courses will be deleted from this scenario only.`)) return;
  const removedIndex = plans.findIndex(candidate => candidate.id === plan.id), remainingPlans = plans.filter(candidate => candidate.id !== plan.id);
  plannerStore.calendar.plansByPeriod[periodKey()] = remainingPlans;
  if (active.id === plan.id) plannerStore.calendar.activePlanIds[periodKey()] = (remainingPlans[removedIndex - 1] || remainingPlans[0]).id;
  persistPlannerStore(`${plan.name} was removed from ${calendarPeriodLabel()}.`); resetDetails(); renderCalendar(); renderDegreeAudit();
}
function renderCompletedCourses() {
  if (!plannerStore.completedCourses.length) { completedCoursesPanel.innerHTML = "<p>No completed classes have been recorded in this browser yet.</p>"; return; }
  completedCoursesPanel.innerHTML = [...plannerStore.completedCourses].sort((left, right) => left.course.code.localeCompare(right.course.code)).map(record => `<div class="completed-course-record"><button class="completed-course-select" type="button" data-completed-course-id="${escapeHTML(record.id)}"><strong>${escapeHTML(record.course.code)}</strong><span>${escapeHTML(record.course.title)}</span><span>${escapeHTML(record.attempts.map(attempt => periodLabel(attempt.period)).join(" · "))}</span></button><button class="remove-completed-course" type="button" data-completed-course-id="${escapeHTML(record.id)}">Remove record</button></div>`).join("");
  completedCoursesPanel.querySelectorAll(".completed-course-select").forEach(button => button.addEventListener("click", () => showCompletedCourseDetail(button.dataset.completedCourseId)));
  completedCoursesPanel.querySelectorAll(".remove-completed-course").forEach(button => button.addEventListener("click", () => removeCompletedCourse(button.dataset.completedCourseId)));
}
function saveTransferUpdate(message, status = transferActionStatus) {
  const revision = ++transferSaveNotice;
  transferActionStatus.textContent = "";
  status.textContent = "Saving transfer credits…";
  persistPlannerStore(message);
  renderTransferCredits();
  renderDegreeAudit();
  renderRegistrationReadiness();
  diskWriteQueue.then(() => {
    if (revision === transferSaveNotice) status.textContent = document.querySelector("#planner-save-alert").hidden ? message : "Transfer-credit changes could not be saved.";
  });
}
function resetTransferEdit() {
  editingTransfer = null;
  transferCreditForm.reset();
  transferApplicationEdited = false;
  cancelTransferEdit.hidden = true;
  transferCreditForm.querySelector("button[type=submit]").textContent = "Save transfer credit";
  configureTransferForm(false);
}
function editTransferRecord(record) {
  editingTransfer = record;
  transferActionStatus.textContent = `Editing ${record.originalCourse}.`;
  transferFields.source.value = record.source;
  transferFields.campus.value = record.campus;
  transferFields.originalCourse.value = record.originalCourse;
  transferFields.manualEntry.checked = true;
  transferApplicationEdited = true;
  configureTransferForm(false);
  transferFields.examScore.value = record.examScore;
  transferFields.otherScore.value = record.examScore;
  transferFields.ibDiploma.value = record.ibDiploma;
  transferFields.ubcEquivalent.value = record.ubcEquivalent?.code || "";
  transferFields.credits.value = record.credits;
  transferFields.application.value = record.application;
  transferFields.status.value = record.status;
  transferFields.notes.value = record.notes || "";
  cancelTransferEdit.hidden = false;
  transferCreditForm.querySelector("button[type=submit]").textContent = "Save changes";
  transferFields.originalCourse.focus();
}
function renderTransferCredits() {
  if (!plannerStore.transferCredits.length) { transferCreditsPanel.innerHTML = "<p>No transfer-credit records have been saved.</p>"; return; }
  transferCreditsPanel.replaceChildren();
  [...plannerStore.transferCredits].sort((left, right) => left.originalCourse.localeCompare(right.originalCourse)).forEach(record => {
    const row = document.createElement("div"), title = document.createElement("strong"), summary = document.createElement("span"), detail = document.createElement("span"), button = document.createElement("button");
    row.className = "transfer-credit-record";
    title.textContent = record.originalCourse;
    const campus = record.campus === "okanagan" ? "Okanagan" : "Vancouver";
    summary.textContent = `${record.source}${record.examScore ? ` · Score ${record.examScore}` : ""} · ${campus} · ${record.credits} credits · ${record.application[0].toUpperCase() + record.application.slice(1)} credit`;
    const equivalents = record.awards?.length ? record.awards.map(award => `${award.code} (${award.credits})`).join(" + ") : record.ubcEquivalent?.code || "";
    detail.textContent = `${record.status === "confirmed" ? "Confirmed" : "Unconfirmed"}${equivalents ? ` · ${equivalents}` : ""}`;
    button.type = "button"; button.className = "remove-transfer-credit"; button.dataset.transferCreditId = record.id; button.textContent = "Remove credit";
    button.addEventListener("click", () => {
      if (editingTransfer?.id === record.id) resetTransferEdit();
      plannerStore.transferCredits = plannerStore.transferCredits.filter(item => item.id !== record.id);
      saveTransferUpdate("Transfer-credit record removed.");
    });
    const edit = document.createElement("button");
    edit.type = "button"; edit.className = "edit-transfer-credit"; edit.textContent = "Edit";
    edit.setAttribute("aria-label", `Edit ${record.originalCourse}`);
    edit.addEventListener("click", () => editTransferRecord(record));
    row.append(title, summary, detail, edit, button); transferCreditsPanel.append(row);
  });
}
function confirmedTransferCodeSet() {
  return new Set(plannerStore.transferCredits.filter(record => record.status === "confirmed").flatMap(record => record.awards?.length ? record.awards.filter(award => award.kind === "course").map(award => award.code) : record.ubcEquivalent?.canonicalCode && /^[A-Z&]+_[VO]\s+\d{3}[A-Z]?$/.test(record.ubcEquivalent.canonicalCode) ? [record.ubcEquivalent.canonicalCode] : []));
}
function transferAwards(record) {
  if (record.awards?.length) return record.awards;
  const code = record.ubcEquivalent?.canonicalCode || "";
  return [{ code, credits: record.credits, kind: /^[A-Z&]+_[VO]\s+\d{3}[A-Z]?$/.test(code) ? "course" : "general" }];
}
function allCalendarPlans() {
  const order = {s1:0, s2:1, t1:2, t2:3};
  return Object.entries(plannerStore.calendar.plansByPeriod).flatMap(([key, plans]) => {
    const [year, term] = key.split(":");
    return plans.map(plan => ({ key, period: {sessionYear: Number(year), term}, plan }));
  }).sort((a, b) => a.period.sessionYear - b.period.sessionYear || order[a.period.term] - order[b.period.term]);
}
function renderPlannedCourses() {
  const groups = allCalendarPlans();
  plannedCoursesPanel.replaceChildren();
  if (!groups.length) { plannedCoursesPanel.innerHTML = "<p>No classes are currently in your calendar.</p>"; return; }
  groups.forEach(({key, period, plan}) => {
    const group = document.createElement("details"), heading = document.createElement("summary"), list = document.createElement("div");
    const active = key === periodKey() && plan.id === activePlanForPeriod()?.id;
    group.className = "academic-plan-group"; group.dataset.planId = plan.id; group.dataset.periodKey = key; group.open = active;
    heading.textContent = `${plan.name}${active ? " (active)" : ""} · ${periodLabel(period)} · ${plan.entries.length} class${plan.entries.length === 1 ? "" : "es"}`;
    list.className = "planned-course-list";
    [...plan.entries].sort((a, b) => a.course.code.localeCompare(b.course.code)).forEach(entry => {
      const button = document.createElement("button"), code = document.createElement("strong"), title = document.createElement("span");
      button.type = "button"; button.className = "planned-course-record"; button.dataset.plannedCourseId = entry.id;
      code.textContent = entry.course.code; title.textContent = entry.course.title;
      button.append(code, title); button.addEventListener("click", () => selectPlannedCourse(entry.id, plan.id, key)); list.append(button);
    });
    if (!plan.entries.length) { const empty = document.createElement("p"); empty.textContent = "No classes in this plan."; list.append(empty); }
    group.append(heading, list); plannedCoursesPanel.append(group);
  });
}
function removeCompletedCourse(recordId, resetSelectedDetail = false) {
  const record = plannerStore.completedCourses.find(item => item.id === recordId);
  if (!record) return;
  plannerStore.completedCourses = plannerStore.completedCourses.filter(item => item.id !== recordId);
  persistPlannerStore(`${record.course.code} was removed from previously taken classes.`);
  renderCompletedCourses();
  renderDegreeAudit();
  refreshSearchTakenIndicators();
  if (resetSelectedDetail) resetDetails();
}
function auditMatchesProfile(audit = plannerStore.degreeAudit) {
  const profile = plannerStore.profile;
  return audit && audit.program === profile.program && audit.specialization === profile.specialization && audit.specializationName === profile.specializationName && audit.campus === profile.campus;
}
function auditMessage(message) {
  degreeAuditPanel.replaceChildren();
  const paragraph = document.createElement("p"); paragraph.textContent = message; degreeAuditPanel.append(paragraph);
}
function auditElectiveValues(audit) {
  return { completed: Math.max(0, Number(audit.electiveCredits?.completed) || 0), planned: Math.max(0, Number(audit.electiveCredits?.planned) || 0) };
}
function auditProgramCreditValues(audit) {
  return { completed: Math.max(0, Number(audit.programCredits?.completed) || 0), planned: Math.max(0, Number(audit.programCredits?.planned) || 0) };
}
function auditCreditTotals(audit) {
  const completed = new Set(), planned = new Set(), required = new Set(audit.requiredCodes);
  const totals = { completed, planned, completedCredits: 0, plannedCredits: 0, program: 0, elective: 0 };
  const matches = (codes, code) => [...equivalentCourseCodes(code)].some(candidate => codes.has(candidate));
  for (const record of plannerStore.completedCourses) {
    const { campus, canonicalCode, credits } = record.course;
    if (campus !== audit.campus || !record.attempts.some(attempt => attempt.status === "completed") || matches(completed, canonicalCode)) continue;
    completed.add(canonicalCode);
    if (required.has(canonicalCode)) totals.completedCredits += credits || 0;
  }
  for (const record of plannerStore.transferCredits) {
    if (record.campus !== audit.campus || record.status !== "confirmed") continue;
    for (const award of transferAwards(record)) {
      if (award.kind === "course") {
        if (matches(completed, award.code)) continue;
        completed.add(award.code);
      }
      if (record.application === "program" || record.application === "elective") totals[record.application] += award.credits;
    }
  }
  for (const { course: { campus, canonicalCode, credits } } of allSelectedPlanEntries()) {
    if (campus !== audit.campus || matches(completed, canonicalCode) || matches(planned, canonicalCode)) continue;
    planned.add(canonicalCode);
    if (required.has(canonicalCode)) totals.plannedCredits += credits || 0;
  }
  totals.completed = new Set(audit.requiredCodes.filter(code => completed.has(code)));
  totals.planned = new Set(audit.requiredCodes.filter(code => planned.has(code)));
  return totals;
}
function creditTracker(title, target, values, dataset, recorded) {
  const section = document.createElement("div"), heading = document.createElement("strong"), summary = document.createElement("p"), form = document.createElement("div");
  heading.textContent = title; summary.className = "degree-audit-summary"; form.className = "elective-credit-form";
  const confirmed = recorded.completed + recorded.transfer + values.completed, planned = recorded.planned + values.planned;
  const remaining = target === null ? "See the official requirements for the target." : `${Math.max(0, target - confirmed - planned)} credits left after planned courses (target ${target}).`;
  summary.textContent = `${confirmed} confirmed credits, including ${recorded.transfer} transfer credits. ${planned} planned credits. ${remaining}`;
  [["completed", "Other confirmed credits", values.completed], ["planned", "Other planned credits", values.planned]].forEach(([key, label, value]) => {
    const field = document.createElement("label"), input = document.createElement("input"); input.type = "number"; input.min = "0"; input.step = "0.5"; input.value = value; input.dataset[dataset] = key; field.append(`${label} `, input); form.append(field);
  });
  section.append(heading, summary, form); return section;
}
function renderDegreeAudit() {
  updateTransferApplicationRecommendation();
  const audit = plannerStore.degreeAudit;
  if (!auditMatchesProfile(audit)) { auditMessage("Choose your campus, faculty, program, and year above, then run the degree audit."); return; }
  const credits = auditCreditTotals(audit), completedCodes = credits.completed, plannedCodes = credits.planned;
  const totals = { fulfilled: 0, planned: 0, remaining: 0 };
  const fragment = document.createDocumentFragment(), summary = document.createElement("p");
  summary.className = "degree-audit-summary";
  audit.requiredCodes.forEach(code => { if (completedCodes.has(code)) totals.fulfilled++; else if (plannedCodes.has(code)) totals.planned++; else totals.remaining++; });
  summary.textContent = audit.exactNamedRequirements ? `${audit.programLabel}: ${totals.fulfilled} fulfilled, ${totals.planned} planned, and ${totals.remaining} named-course requirement${totals.remaining === 1 ? "" : "s"} remaining.` : `${audit.programLabel}: ${totals.fulfilled} completed and ${totals.planned} planned matches among ${audit.requiredCodes.length} published course references. Unmatched references need source review because they may be alternatives or choices.`;
  fragment.append(summary);
  appendUBCLink(fragment, audit.requirementsUrl, "View official degree requirements ↗");
  const detailsElement = document.createElement("details"), requirementSummary = document.createElement("summary"), list = document.createElement("div");
  detailsElement.className = "sections-collapse"; requirementSummary.textContent = `${audit.requiredCodes.length} named-course requirement${audit.requiredCodes.length === 1 ? "" : "s"}`; list.className = "degree-audit-list";
  audit.requiredCodes.forEach(code => {
    const row = document.createElement("div"), course = document.createElement("button"), status = document.createElement("span");
    const state = completedCodes.has(code) ? "fulfilled" : plannedCodes.has(code) ? "planned" : "remaining";
    course.type = "button"; course.className = "audit-course-search"; course.dataset.auditCourse = code; course.textContent = code.replace(/_[VO](?=\s)/, ""); status.className = `degree-audit-status ${state}`; status.textContent = state === "fulfilled" ? "Fulfilled" : state === "planned" ? "Planned" : audit.exactNamedRequirements ? "Remaining" : "Review source";
    row.className = "degree-audit-row"; row.append(course, status); list.append(row);
  });
  detailsElement.append(requirementSummary);
  for (const group of audit.requirementGroups || []) {
    const rows = [...list.children].filter(row => group.codes.includes(row.firstChild.dataset.auditCourse));
    if (!rows.length) continue;
    const heading = document.createElement("h3");
    heading.textContent = group.label;
    const groupList = document.createElement("div");
    groupList.className = "degree-audit-list";
    groupList.append(...rows);
    detailsElement.append(heading, groupList);
  }
  if (list.children.length) detailsElement.append(list);
  fragment.append(detailsElement);
  const programTarget = audit.programCreditRequirements.length ? Math.max(...audit.programCreditRequirements) : null, electiveTarget = audit.electiveCreditRequirements.length ? Math.max(...audit.electiveCreditRequirements) : null;
  const confidence = document.createElement("p"); confidence.className = "audit-confidence";
  const namedConfidence = audit.ruleMetadata.namedCourseConfidence === "exact" ? "Exact named-course list" : "Published course references";
  confidence.textContent = `${namedConfidence}. Refreshed ${new Date(audit.ruleMetadata.fetchedAt).toLocaleDateString()}.`;
  fragment.append(confidence);
  fragment.append(creditTracker("Program credits", programTarget, auditProgramCreditValues(audit), "programCredit",
    { completed: credits.completedCredits, planned: credits.plannedCredits, transfer: credits.program }));
  fragment.append(creditTracker("Elective credits", electiveTarget, auditElectiveValues(audit), "electiveCredit",
    { completed: 0, planned: 0, transfer: credits.elective }));
  const transfer = document.createElement("p"); transfer.className = "degree-audit-note";
  transfer.textContent = "Totals estimate credits from matching courses and classified awards for this campus. Enter only additional eligible credits. General transfer credit remains informational until you classify it. ";
  appendUBCLink(transfer, audit.transferCreditsUrl, "Transfer-credit guidance ↗");
  fragment.append(transfer);
  degreeAuditPanel.replaceChildren(fragment);
  degreeAuditPanel.querySelectorAll("button[data-audit-course]").forEach(button => button.addEventListener("click", () => searchAuditCourse(button.dataset.auditCourse)));
  degreeAuditPanel.querySelectorAll("input[data-elective-credit]").forEach(input => input.addEventListener("change", () => {
    plannerStore.degreeAudit.electiveCredits = { ...auditElectiveValues(plannerStore.degreeAudit), [input.dataset.electiveCredit]: Math.max(0, Number(input.value) || 0) };
    persistPlannerStore("Elective-credit totals saved in this browser."); renderDegreeAudit();
  }));
  degreeAuditPanel.querySelectorAll("input[data-program-credit]").forEach(input => input.addEventListener("change", () => {
    plannerStore.degreeAudit.programCredits = { ...auditProgramCreditValues(plannerStore.degreeAudit), [input.dataset.programCredit]: Math.max(0, Number(input.value) || 0) };
    persistPlannerStore("Program-credit totals saved in this browser."); renderDegreeAudit();
  }));
}
let degreeAuditRequest = 0;
async function loadDegreeAudit() {
  saveFilterProfile();
  const profile = { ...plannerStore.profile }, requestId = ++degreeAuditRequest;
  if (!profile.campus || !profile.program || !profile.programYear || !profile.specialization || profile.specialization === "undecided") { auditMessage("Choose a specific campus, faculty, program or specialization, and year before running a degree audit."); return; }
  auditMessage("Loading published degree requirements…");
  try {
    const response = await fetch(`api/degree-audit?${new URLSearchParams({ program: profile.program, specialization: profile.specialization, specializationName: profile.specializationName, campus: profile.campus })}`);
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    if (requestId !== degreeAuditRequest) return;
    const existingElectives = auditMatchesProfile() ? auditElectiveValues(plannerStore.degreeAudit) : { completed: 0, planned: 0 }, existingProgramCredits = auditMatchesProfile() ? auditProgramCreditValues(plannerStore.degreeAudit) : { completed: 0, planned: 0 };
    plannerStore.degreeAudit = normalizedDegreeAudit({ ...data, program: profile.program, specialization: profile.specialization, specializationName: profile.specializationName, campus: profile.campus, fetchedAt: isoNow(), electiveCredits: existingElectives, programCredits: existingProgramCredits });
    persistPlannerStore("Degree audit refreshed from published UBC requirements."); renderDegreeAudit();
  } catch {
    if (requestId === degreeAuditRequest) {
      auditMessage("UBC’s published degree requirements could not load.");
      const retry = document.createElement("button");
      retry.type = "button"; retry.textContent = "Retry";
      retry.addEventListener("click", loadDegreeAudit);
      degreeAuditPanel.append(retry);
    }
  }
}

let registrationDetailCache = new Map(), registrationReadinessLoading = false;
function registrationReadinessRow(container, status, title, message, source = "") {
  const item = document.createElement("div"), heading = document.createElement("strong"), body = document.createElement("span");
  item.className = `readiness-item ${status}`; heading.textContent = title; body.textContent = message; item.append(heading, body);
  appendUBCLink(item, source, "View published Calendar details ↗");
  container.append(item);
}
function plannedCourseCredits(entries = activePlanEntries()) {
  return entries.reduce((total, entry) => total + (normalizedCredits(entry.course.credits) || 0), 0);
}
function completedCourseCodeSet() {
  return new Set([...plannerStore.completedCourses.map(record => record.course.canonicalCode), ...confirmedTransferCodeSet()]);
}
function equivalentCourseCodes(code) {
  const canonical = canonicalCourseCode(code);
  return new Set([canonical, ...plannerStore.equivalencyRules.filter(rule => rule.codes.includes(canonical)).flatMap(rule => rule.codes)]);
}
function registrationDuplicateMessages(entries) {
  const completed = completedCourseCodeSet(), byCode = new Map(), messages = [];
  entries.forEach(entry => {
    const values = byCode.get(entry.course.canonicalCode) || []; values.push(entry); byCode.set(entry.course.canonicalCode, values);
    const matchingCompleted = [...equivalentCourseCodes(entry.course.canonicalCode)].filter(code => completed.has(code));
    if (matchingCompleted.length) messages.push(`${entry.course.code} has saved completed or confirmed-transfer credit (${matchingCompleted.join(", ")}).`);
    const equivalentPlanned = entries.find(other => other.id !== entry.id && equivalentCourseCodes(entry.course.canonicalCode).has(other.course.canonicalCode));
    if (equivalentPlanned) messages.push(`${entry.course.code} may duplicate planned credit with ${equivalentPlanned.course.code}.`);
  });
  byCode.forEach(values => { if (values.length > 1) messages.push(`${values[0].course.code} is planned in more than one term.`); });
  return [...new Set(messages)];
}
function courseIsInSamePeriod(code, period) {
  return activePlanEntries(period.sessionYear, period.term).some(entry => entry.course.canonicalCode === code);
}
function renderRegistrationReadiness() {
  const entries = allSelectedPlanEntries(), fragment = document.createDocumentFragment(), summary = document.createElement("p"), list = document.createElement("div");
  summary.className = "readiness-summary";
  if (!entries.length) { summary.textContent = "Add classes to the calendar to run registration readiness checks."; registrationReadinessPanel.replaceChildren(summary); return; }
  const unknownCredits = entries.filter(entry => !normalizedCredits(entry.course.credits)).length, credits = plannedCourseCredits(entries), conflicts = calendarConflictGroups(entries), duplicates = registrationDuplicateMessages(entries), recheckEntries = entries.filter(entry => entry.scheduleStatus !== "confirmed" || entry.selectedSections.some(section => !section.delivery || /not listed/i.test(section.delivery)));
  summary.textContent = registrationReadinessLoading ? "Refreshing published requirements…" : "Checks for the active plans in your saved terms.";
  list.className = "readiness-list";
  registrationReadinessRow(list, conflicts.length ? "issue" : "ready", "Time conflicts", conflicts.length ? `${conflicts.length} overlapping schedule group${conflicts.length === 1 ? "" : "s"} must be resolved before registration.` : "No overlapping saved meeting times were found.");
  registrationReadinessRow(list, duplicates.length ? "issue" : "ready", "Duplicate credit", duplicates.length ? duplicates.join(" ") : "No duplicate saved course codes were found.");
  registrationReadinessRow(list, unknownCredits ? "warning" : "ready", "Credit totals", `${credits} published credit${credits === 1 ? "" : "s"} are currently scheduled.${unknownCredits ? ` ${unknownCredits} course${unknownCredits === 1 ? " is" : "s are"} missing a published credit value and need review.` : ""}`);
  registrationReadinessRow(list, recheckEntries.length ? "warning" : "ready", "Recheck in Workday", recheckEntries.length ? `${recheckEntries.length} saved course${recheckEntries.length === 1 ? " has" : "s have"} reference or incomplete section data. Confirm each component’s delivery mode, notes, time, capacity, and registration status in Workday before registering.` : "All saved sections are marked confirmed.", "https://students.ubc.ca/enrolment/courses/course-modes-delivery/");
  entries.forEach(entry => {
    const detail = registrationDetailCache.get(entry.course.canonicalCode);
    if (!detail) return;
    if (!detail.available) { registrationReadinessRow(list, "warning", `${entry.course.code}: published eligibility`, "The public Calendar course entry could not be located. Recheck prerequisites, corequisites, restrictions, and duplicate-credit rules in Workday.", detail.source); return; }
    const completed = completedCourseCodeSet(), prerequisiteMatches = detail.prerequisiteCodes.filter(code => completed.has(code));
    if (detail.prerequisite) registrationReadinessRow(list, "warning", `${entry.course.code}: prerequisite`, `${detail.prerequisite}${prerequisiteMatches.length ? ` Saved completed-course references: ${prerequisiteMatches.join(", ")}. Review the full rule.` : " No listed prerequisite reference is in the saved completed record; alternatives, standing, or permission may apply."}`, detail.source);
    if (detail.corequisite) {
      const covered = detail.corequisiteCodes.filter(code => completed.has(code) || courseIsInSamePeriod(code, entry.period));
      registrationReadinessRow(list, "warning", `${entry.course.code}: corequisite`, `${detail.corequisite}${covered.length ? ` Saved same-term or completed references: ${covered.join(", ")}. Review the full rule.` : " No saved same-term or completed match was found."}`, detail.source);
    }
    if (detail.restriction) registrationReadinessRow(list, "warning", `${entry.course.code}: program restriction`, `${detail.restriction} Confirm eligibility, standing, and any permission requirement in Workday.`, detail.source);
    if (detail.duplicateCredit) {
      const otherCredit = detail.duplicateCreditCodes.filter(code => code !== entry.course.canonicalCode && (completed.has(code) || allSelectedPlanEntries().some(item => item.id !== entry.id && item.course.canonicalCode === code)));
      registrationReadinessRow(list, otherCredit.length ? "issue" : "warning", `${entry.course.code}: published duplicate-credit rule`, `${detail.duplicateCredit}${otherCredit.length ? ` Saved possible duplicate: ${otherCredit.join(", ")}.` : " Review this rule in Workday before registering."}`, detail.source);
    }
  });
  fragment.append(summary, list); registrationReadinessPanel.replaceChildren(fragment);
}
async function refreshRegistrationReadiness() {
  const grouped = new Map();
  allSelectedPlanEntries().forEach(entry => { const codes = grouped.get(entry.course.campus) || new Set(); codes.add(entry.course.canonicalCode); grouped.set(entry.course.campus, codes); });
  if (!grouped.size) { renderRegistrationReadiness(); return; }
  registrationReadinessLoading = true; refreshRegistrationReadinessButton.disabled = true; renderRegistrationReadiness();
  try {
    await Promise.all([...grouped].map(async ([campus, codes]) => {
      const params = new URLSearchParams({ campus }); [...codes].forEach(code => params.append("code", code));
      const response = await fetch(`api/registration-readiness?${params}`);
      if (!response.ok) throw new Error();
      const data = await response.json();
      data.courses.forEach(course => registrationDetailCache.set(course.code, course));
      const refreshedRules = data.courses.filter(course => course.available && Array.isArray(course.duplicateCreditCodes) && course.duplicateCreditCodes.length > 1).map(course => ({ codes: course.duplicateCreditCodes, campus, source: course.source, fetchedAt: isoNow() })).map(normalizedEquivalencyRule).filter(Boolean);
      const combinedRules = [...plannerStore.equivalencyRules, ...refreshedRules], seenRuleKeys = new Set();
      plannerStore.equivalencyRules = combinedRules.filter(rule => { const key = `${rule.campus}:${[...rule.codes].sort().join("|")}`; return !seenRuleKeys.has(key) && seenRuleKeys.add(key); }).slice(0, MAX_PLANNER_RECORDS);
    }));
  } catch { registrationReadinessRow(registrationReadinessPanel, "warning", "Published requirements", "The public Calendar checks could not be refreshed. Local conflict, credit, and Workday-recheck checks are still shown."); }
  finally { registrationReadinessLoading = false; refreshRegistrationReadinessButton.disabled = false; persistPlannerStore("Published registration checks refreshed."); renderRegistrationReadiness(); }
}

function conflictingCourses(entry, component) {
  const componentDays = normalizeMeetingDays(component.days);
  if (!componentDays.length || !/^\d{2}:\d{2}$/.test(component.start || "") || !/^\d{2}:\d{2}$/.test(component.end || "")) return [];
  return activeCourses().flatMap(course => course.components.filter(other => !(course.id === entry.id && other.section === component.section && other.type === component.type) && sectionsOverlap(component, other)).map(other => course.id === entry.id ? `${course.code} (${other.type} ${other.section})` : course.code));
}
function showDetail(course, component) {
  const conflicts = conflictingCourses(course.entry, component), warning = conflicts.length ? `<p class="calendar-conflict">Schedule conflict with ${escapeHTML([...new Set(conflicts)].join(", "))}.</p>` : "", plan = activePlanForPeriod(course.entry.period.sessionYear, course.entry.period.term);
  details.innerHTML = `<h2>${escapeHTML(course.code)}</h2><p>${escapeHTML(course.title)}</p><div class="detail-list"><div><span>Schedule plan</span><strong>${escapeHTML(plan.name)}</strong></div><div><span>Component</span><strong>${escapeHTML(component.section)} · ${escapeHTML(component.type)}</strong></div><div><span>Meeting</span><strong>${escapeHTML(component.days.join(" / ") || "Not published")} ${component.start ? `· ${escapeHTML(component.start)}–${escapeHTML(component.end)}` : ""}</strong></div><div><span>Delivery</span><strong>${escapeHTML(component.delivery || "In person")}</strong></div><div><span>Reference status</span><strong>${escapeHTML(component.status)} · ${escapeHTML(course.entry.scheduleStatus)}</strong></div></div>${warning}<button class="change-meeting" type="button">Change meeting time</button><button class="remove-course" type="button">Remove ${escapeHTML(course.code)} from ${escapeHTML(plan.name)}</button><button class="complete-course" type="button">Mark ${escapeHTML(course.code)} completed</button>`;
  details.querySelector(".remove-course").addEventListener("click", () => removeCourse(course));
  details.querySelector(".complete-course").addEventListener("click", () => markCourseCompleted(course));
  details.querySelector(".change-meeting").addEventListener("click", () => openMeetingChange(meetingContext(course.entry, component), normalizeMeetingDays(component.days)[0] || "Mon"));
}
function showCompletedCourseDetail(recordId) {
  const record = plannerStore.completedCourses.find(item => item.id === recordId);
  if (!record) return;
  details.innerHTML = `<h2>${escapeHTML(record.course.code)}</h2><p>${escapeHTML(record.course.title)}</p><div class="detail-list"><div><span>Academic record</span><strong>Previously taken class</strong></div><div><span>Completed in</span><strong>${escapeHTML(record.attempts.map(attempt => periodLabel(attempt.period)).join(" · "))}</strong></div></div><button class="record-search" type="button">Bring up in search</button><button class="remove-record-detail" type="button">Remove from record</button>`;
  details.querySelector(".record-search").addEventListener("click", () => searchAuditCourse(record.course.code));
  details.querySelector(".remove-record-detail").addEventListener("click", () => removeCompletedCourse(record.id, true));
}
function selectPlannedCourse(entryId, planId = "", selectedPeriodKey = "") {
  const group = allCalendarPlans().find(item => (!planId || item.plan.id === planId) && (!selectedPeriodKey || item.key === selectedPeriodKey) && item.plan.entries.some(entry => entry.id === entryId));
  const entry = group?.plan.entries.find(item => item.id === entryId);
  if (!entry) return;
  plannerStore.calendar.activePlanIds[group.key] = group.plan.id;
  activeYear = entry.period.sessionYear;
  activeTerm = entry.period.term;
  populatePlanningYears(calendarYear, activeYear);
  calendarTerm.value = activeTerm;
  plannerStore.calendar.selectedPeriod = { sessionYear: activeYear, term: activeTerm };
  persistPlannerStore(`${entry.course.code} selected from Classes in calendar.`);
  renderCalendar();
  showDetail(courseForEntry(entry), entry.selectedSections[0]);
}
function removeCourse(course) {
  activePlanForPeriod(course.entry.period.sessionYear, course.entry.period.term).entries = activePlanForPeriod(course.entry.period.sessionYear, course.entry.period.term).entries.filter(entry => entry.id !== course.id);
  persistPlannerStore();
  details.innerHTML = `<h2>${escapeHTML(course.code)} removed</h2><p>This course and all of its components were removed from ${escapeHTML(calendarPeriodLabel())}.</p>`;
  renderCalendar();
}
function markCourseCompleted(course) {
  const entry = course.entry, existing = plannerStore.completedCourses.find(record => record.course.canonicalCode === entry.course.canonicalCode && record.course.campus === entry.course.campus), attempt = { id: entryId(), period: entry.period, status: "completed", source: "user", sourceEntryId: entry.id, recordedAt: isoNow() };
  if (existing) { if (!existing.attempts.some(item => item.sourceEntryId === entry.id)) existing.attempts.push(attempt); }
  else plannerStore.completedCourses.push({ id: entryId(), course: entry.course, attempts: [attempt] });
  activePlanForPeriod(entry.period.sessionYear, entry.period.term).entries = activePlanForPeriod(entry.period.sessionYear, entry.period.term).entries.filter(item => item.id !== entry.id);
  persistPlannerStore(`${course.code} was stored as completed in this browser.`);
  renderCompletedCourses();
  details.innerHTML = `<h2>${escapeHTML(course.code)} completed</h2><p>The course was saved to your completed record and removed from this plan.</p>`;
  renderCalendar();
}
function searchCourseTakenRecord(course) {
  const campus = String(course.campus || "Vancouver").toLowerCase().includes("okanagan") ? "okanagan" : "vancouver", canonicalCode = canonicalCourseCode(course.code, campus);
  return plannerStore.completedCourses.find(record => record.course.canonicalCode === canonicalCode && record.course.campus === campus) || null;
}
let pendingTakenCourse = null;
function markSearchCourseTaken(course) {
  const campus = String(course.campus || "Vancouver").toLowerCase().includes("okanagan") ? "okanagan" : "vancouver", canonicalCode = canonicalCourseCode(course.code, campus), existing = searchCourseTakenRecord(course);
  if (existing) { openRemoveTakenDialog(course); return; }
  const attempt = { id: entryId(), period: null, status: "completed", source: "course-search", sourceEntryId: null, recordedAt: isoNow() };
  plannerStore.completedCourses.push({ id: entryId(), course: { canonicalCode, code: displayCourseCode(course.code), title: course.title, campus, sourceCourseId: course.id || null, credits: normalizedCredits(course.credits) }, attempts: [attempt] });
  persistPlannerStore(`${displayCourseCode(course.code)} was added to previously taken classes.`);
  renderCompletedCourses();
  renderDegreeAudit();
  renderResultPage();
}
function openRemoveTakenDialog(course) {
  pendingTakenCourse = course;
  removeTakenDescription.textContent = `Remove ${displayCourseCode(course.code)} from Previously Taken Classes?`;
  removeTakenDialog.showModal();
}
function removeSearchCourseFromHistory() {
  if (!pendingTakenCourse) { removeTakenDialog.close(); return; }
  const record = searchCourseTakenRecord(pendingTakenCourse);
  if (record) {
    plannerStore.completedCourses = plannerStore.completedCourses.filter(item => item.id !== record.id);
    persistPlannerStore(`${displayCourseCode(pendingTakenCourse.code)} was removed from previously taken classes.`);
    renderCompletedCourses();
    renderDegreeAudit();
    renderResultPage();
  }
  pendingTakenCourse = null;
  removeTakenDialog.close();
}
function renderCalendar() {
  if (calendarDrag) clearCalendarDrag();
  const courses = activeCourses(), range = meetingHourRange(courses.flatMap(course => course.components));
  hourStart = range.start; hourEnd = range.end;
  calendar.style.gridTemplateRows = `32px repeat(${(hourEnd - hourStart) * slotsPerHour},34px)`;
  calendar.innerHTML = "";
  const corner = document.createElement("div"); corner.className = "day"; corner.setAttribute("role", "columnheader"); corner.textContent = "Time"; calendar.append(corner);
  days.forEach((day, index) => { const header = document.createElement("div"); header.className = "day"; header.setAttribute("role", "columnheader"); header.style.gridColumn = index + 2; header.textContent = day; header.dataset.calendarDay = day; calendar.append(header); const column = document.createElement("div"); column.className = "day-column"; column.setAttribute("role", "gridcell"); column.setAttribute("aria-label", `${day} calendar column`); column.style.gridColumn = index + 2; column.dataset.calendarDay = day; calendar.append(column); });
  for (let hour = hourStart; hour <= hourEnd; hour++) { const label = document.createElement("div"); label.className = "time"; label.setAttribute("role", "rowheader"); label.style.gridColumn = 1; label.style.gridRow = 2 + (hour - hourStart) * slotsPerHour; label.textContent = `${String(hour).padStart(2,"0")}:00`; calendar.append(label); }
  const unpublished = [], layouts = calendarEventLayouts(courses);
  courses.forEach(course => course.components.forEach(component => {
    const meetingDays = normalizeMeetingDays(component.days), hasScheduledTime = /^\d{2}:\d{2}$/.test(component.start || "") && /^\d{2}:\d{2}$/.test(component.end || "");
    if (!meetingDays.length || !hasScheduledTime) { unpublished.push(`${course.code} ${component.section} (${component.type})`); return; }
    meetingDays.forEach(day => {
      const layout = layouts.get(calendarEventKey(course, component, day)) || { index: 0, count: 1, conflict: false }, block = document.createElement("button");
      block.className = `event ${course.className}${layout.conflict ? " has-conflict" : ""}`;
      block.style.gridColumn = days.indexOf(day) + 2;
      block.dataset.entryId = course.entry.id;
      block.dataset.meetingStart = component.start; block.dataset.meetingEnd = component.end;
      positionCalendarEvent(block);
      block.style.setProperty("--overlap-index", layout.index);
      block.style.setProperty("--overlap-count", layout.count);
      block.setAttribute("role", "gridcell");
      block.setAttribute("aria-label", `${course.code}, ${component.section} ${component.type}, ${day}, ${component.start} to ${component.end}${layout.conflict ? ", scheduling conflict" : ""}`);
      block.innerHTML = `<strong>${escapeHTML(course.code)}</strong>${layout.conflict ? '<span class="conflict-badge" aria-hidden="true">⚠</span>' : ""}<span class="component">${escapeHTML(component.section)} · ${escapeHTML(component.type)}</span>`;
      block.title = `${course.code}: ${component.type}, ${component.start}–${component.end}${layout.conflict ? " — scheduling conflict" : ""}`;
      block.addEventListener("click", () => showDetail(course, {...component, days: meetingDays}));
      bindCalendarMeetingDrag(block, course.entry, component, day);
      calendar.append(block);
    });
  }));
  if (!courses.length) unscheduled.textContent = `No courses have been added to ${calendarPeriodLabel()} yet.`;
  else unscheduled.textContent = unpublished.length ? `Time not yet published: ${unpublished.join(", ")}.` : "All displayed components have a scheduled time.";
  termLabel.textContent = calendarPeriodLabel();
  renderCalendarAgenda(courses);
  renderScenarioControls();
  renderPlannedCourses();
  renderRegistrationReadiness();
}
const calendarView = document.querySelector("#calendar-view");
const agenda = document.querySelector("#calendar-agenda");
const smallCalendar = matchMedia("(max-width: 720px)");
function renderCalendarAgenda(courses) {
  const showAgenda = calendarView.value === "agenda" || calendarView.value === "auto" && smallCalendar.matches;
  agenda.hidden = !showAgenda;
  calendar.closest(".calendar-scroll").hidden = showAgenda;
  document.querySelector(".calendar-panel .hint").hidden = showAgenda;
  document.querySelector("#calendar-title").textContent = showAgenda ? "Day agenda" : "Weekly calendar";
  if (!showAgenda) return;
  const meetings = courses.flatMap(course => course.components.map(component => ({ course, component })));
  const labels = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday" };
  const blocks = days.map(day => [labels[day], meetings.filter(({ component }) => normalizeMeetingDays(component.days).includes(day))]);
  const unpublished = meetings.filter(({ component }) => !normalizeMeetingDays(component.days).length);
  if (unpublished.length) blocks.push(["Day to be confirmed", unpublished]);
  agenda.replaceChildren(...blocks.map(([label, items]) => {
    const group = document.createElement("section"), heading = document.createElement("h3");
    heading.textContent = label;
    group.append(heading);
    if (!items.length) {
      const empty = document.createElement("p");
      empty.textContent = "No meetings";
      group.append(empty);
    }
    for (const { course, component } of items.sort((a, b) => String(a.component.start).localeCompare(String(b.component.start)))) {
      const row = document.createElement("div"), select = document.createElement("button"), change = document.createElement("button");
      row.className = "agenda-meeting";
      const timing = component.start && component.end ? ` · ${component.start}–${component.end}` : "";
      const hasConflict = conflictingCourses(course.entry, component).length > 0;
      select.type = "button"; select.dataset.entryId = course.id;
      select.textContent = `${course.code} · ${component.type} ${component.section}${timing}${hasConflict ? " · Conflict" : ""}`;
      select.addEventListener("click", () => {
        showDetail(course, component);
        details.scrollIntoView({ block: "nearest" });
      });
      change.type = "button"; change.textContent = "Change section";
      change.setAttribute("aria-label", `Change ${course.code} ${component.type} ${component.section}`);
      change.addEventListener("click", () => openMeetingChange(meetingContext(course.entry, component), "any"));
      row.append(select, change); group.append(row);
    }
    return group;
  }));
}
calendarView.addEventListener("change", () => {
  plannerStore.preferences.calendarView = calendarView.value;
  persistPlannerStore();
  renderCalendar();
});
smallCalendar.addEventListener("change", () => renderCalendarAgenda(activeCourses()));
function changeCalendarPeriod() {
  activeYear = selectedPlanningYear(calendarYear, activeYear);
  activeTerm = calendarTerm.value;
  plannerStore.calendar.selectedPeriod = { sessionYear: activeYear, term: activeTerm };
  persistPlannerStore();
  resetDetails();
  renderCalendar();
}
calendarYear.addEventListener("change", changeCalendarPeriod);
calendarTerm.addEventListener("change", changeCalendarPeriod);
schedulePlanSelect.addEventListener("change", () => activateSchedulePlan(schedulePlanSelect.value));
newSchedulePlanButton.addEventListener("click", () => createSchedulePlan(false, true));
addScheduleScenarioButton.addEventListener("click", () => createSchedulePlan(false, true));
duplicateSchedulePlanButton.addEventListener("click", () => createSchedulePlan(true, true));
removeSchedulePlanButton.addEventListener("click", () => removeSchedulePlan());
window.addEventListener("storage", event => {
  if (event.key !== (browserPlannerMode ? browserPlannerKey : PLANNER_STORAGE_KEY) || !event.newValue) return;
  calendarStorageStatus.textContent = "The saved planner changed in another tab. Reload for the latest version.";
});

const searchForm = document.querySelector("#course-search"), searchInput = document.querySelector("#search-query"), searchTerm = document.querySelector("#search-term"), searchProgram = document.querySelector("#search-program"), searchSpecialization = document.querySelector("#search-specialization"), searchYear = document.querySelector("#search-year"), searchScope = document.querySelector("#search-scope"), searchCampus = document.querySelector("#search-campus"), searchDelivery = document.querySelector("#search-delivery"), advancedToggle = document.querySelector("#advanced-toggle"), advancedOptions = document.querySelector("#advanced-options"), searchSummary = document.querySelector("#search-summary"), searchPagination = document.querySelector("#search-pagination"), searchResults = document.querySelector("#search-results");
let advancedOpen = false;
const suggestionList = document.querySelector("#course-suggestions");
let suggestionTimer, suggestionRequest, suggestions = [], activeSuggestion = -1;

function closeCourseSuggestions() {
  clearTimeout(suggestionTimer);
  suggestionRequest?.abort();
  suggestionRequest = null;
  suggestions = [];
  activeSuggestion = -1;
  suggestionList.replaceChildren();
  suggestionList.hidden = true;
  searchInput.setAttribute("aria-expanded", "false");
  searchInput.removeAttribute("aria-activedescendant");
}

function fillCourseSuggestion(index) {
  const course = suggestions[index];
  if (!course) return;
  searchInput.value = course.code;
  updateClearQuery();
  closeCourseSuggestions();
}

async function loadCourseSuggestions(query, request) {
  try {
    const response = await fetch(`api/suggestions?${new URLSearchParams({ query })}`, { signal: request.signal });
    if (!response.ok) return;
    const data = await response.json();
    if (suggestionRequest !== request || document.activeElement !== searchInput || searchInput.value.trim() !== query) return;
    suggestions = data.suggestions.slice(0, 5);
    suggestions.forEach((course, index) => {
      const option = document.createElement("li"), title = document.createElement("span");
      const code = document.createElement("strong"), campus = document.createElement("small");
      option.id = `course-suggestion-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      code.textContent = course.code;
      campus.textContent = course.campus;
      title.append(code, ` · ${course.title}`);
      option.append(title, campus);
      option.addEventListener("pointerdown", event => event.preventDefault());
      option.addEventListener("click", () => fillCourseSuggestion(index));
      suggestionList.append(option);
    });
    suggestionList.hidden = !suggestions.length;
    searchInput.setAttribute("aria-expanded", String(Boolean(suggestions.length)));
  } catch {
    // A suggestion lookup failure must not interrupt regular search.
  } finally {
    if (suggestionRequest === request) suggestionRequest = null;
  }
}

function queueCourseSuggestions(event) {
  closeCourseSuggestions();
  const query = searchInput.value.trim();
  if (event.isComposing || query.length < 2 || query.length > 80) return;
  const request = new AbortController();
  suggestionRequest = request;
  suggestionTimer = setTimeout(() => loadCourseSuggestions(query, request), 250);
}

searchInput.addEventListener("input", queueCourseSuggestions);
searchInput.addEventListener("compositionend", queueCourseSuggestions);
searchInput.addEventListener("blur", closeCourseSuggestions);
searchInput.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "Escape" && (suggestionRequest || suggestions.length)) {
    event.preventDefault();
    closeCourseSuggestions();
  } else if (event.key === "Enter" && activeSuggestion >= 0) {
    event.preventDefault();
    fillCourseSuggestion(activeSuggestion);
  } else if (suggestions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    activeSuggestion = activeSuggestion < 0
      ? (step === 1 ? 0 : suggestions.length - 1)
      : (activeSuggestion + step + suggestions.length) % suggestions.length;
    [...suggestionList.children].forEach((option, index) => option.setAttribute("aria-selected", String(index === activeSuggestion)));
    const option = suggestionList.children[activeSuggestion];
    searchInput.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  }
});
const filterKeys = ["campus", "program", "specialization", "year", "scope", "delivery", "term"];
let filterRevision = 0, filterRestoreId = 0;
function syncAuditFilters() {
  filterKeys.forEach(key => {
    const source = document.querySelector(`#search-${key}`), target = document.querySelector(`#audit-search-${key}`);
    if (!target || key === "term") return;
    target.replaceChildren(...[...source.options].map(option => option.cloneNode(true)));
    target.value = source.value;
    target.disabled = source.disabled;
    target.required = ["campus", "program", "specialization", "year"].includes(key) && !target.disabled;
  });
  refreshDegreeAuditButton.disabled = searchProgram.disabled || searchSpecialization.disabled;
}
function saveFilterProfile() {
  const before = JSON.stringify([plannerStore.profile, plannerStore.preferences]);
  plannerStore.profile = { program: searchProgram.value, specialization: searchSpecialization.value, specializationName: searchSpecialization.value ? searchSpecialization.selectedOptions[0]?.textContent || "" : "", campus: searchCampus.value, programYear: searchYear.value };
  plannerStore.preferences = { ...plannerStore.preferences, campus: searchCampus.value, deliveryMode: searchDelivery.value, courseScope: searchScope.value, searchTerm: searchTerm.value };
  if (before !== JSON.stringify([plannerStore.profile, plannerStore.preferences])) {
    degreeAuditRequest++;
    if (!auditMatchesProfile()) plannerStore.degreeAudit = null;
    persistPlannerStore("Program and course-filter selections saved.");
    renderDegreeAudit();
  }
}
async function restoreSearchFilters() {
  const restoreId = ++filterRestoreId, revision = filterRevision;
  const profile = { ...plannerStore.profile }, preferences = { ...plannerStore.preferences };
  searchCampus.value = profile.campus || "";
  searchYear.value = profile.programYear || "";
  searchScope.value = preferences.courseScope || "required";
  searchDelivery.value = preferences.deliveryMode || "in-person";
  searchTerm.value = preferences.searchTerm || "auto";
  document.querySelector("#audit-search-term").value = VALID_TERMS.has(preferences.auditStartingTerm) ? preferences.auditStartingTerm : "";
  resetProgram();
  syncAuditFilters();
  if (!searchCampus.value) return;
  await loadFaculties(searchCampus.value);
  if (revision !== filterRevision || restoreId !== filterRestoreId) return;
  searchProgram.value = profile.program || "";
  if (searchProgram.value) await loadSpecializations();
  if (revision !== filterRevision || restoreId !== filterRestoreId) return;
  const selected = [...searchSpecialization.options].findIndex(option => option.value === profile.specialization && (!profile.specializationName || option.textContent === profile.specializationName));
  if (selected >= 0) searchSpecialization.selectedIndex = selected;
  syncAuditFilters();
}
function setAdvanced(open) { advancedOpen = open; advancedOptions.hidden = !open; advancedToggle.setAttribute("aria-expanded", String(open)); advancedToggle.textContent = open ? "Hide advanced search" : "Advanced search"; searchCampus.required = open; searchProgram.required = open; searchYear.required = open; searchSpecialization.required = open && !searchSpecialization.disabled; syncAuditFilters(); }
function searchAuditCourse(code) {
  showPlannerPage("home");
  searchInput.value = displayCourseCode(code);
  setAdvanced(false);
  searchForm.scrollIntoView({ behavior: "smooth", block: "start" });
  searchForm.requestSubmit();
}
function parseCourseSearch(input) {
  let term = "auto";
  let delivery = "";
  const query = input
    .replace(/\b(?:(?:in|for|during)\s+)?(?:(?:winter\s+)?term\s*([12])|winter\s*([12]))\b/gi, (_, numberedTerm, winterTerm) => {
      term = `t${numberedTerm || winterTerm}`;
      return " ";
    })
    .replace(/\b(?:in|for|during)\s+(january|spring|september|fall)\b/gi, (_, season) => {
      if (term === "auto") term = /january|spring/i.test(season) ? "t2" : "t1";
      return " ";
    })
    .replace(/\b(?:in[ -]?person|no\s+online|no\s+hybrid|online\s+only|hybrid\s+only)\b/gi, phrase => {
      delivery = /^no\s+online$/i.test(phrase) ? "no-online" : /^online/i.test(phrase) ? "online" : /^hybrid/i.test(phrase) ? "hybrid" : "in-person";
      return " ";
    })
    .trim()
    .replace(/^(?:please\s+)?(?:find|search\s+for|look\s+for|show\s+me)\s+/i, "")
    .replace(/^[\s,;]+|[\s,;.]+$/g, "")
    .replace(/\s+/g, " ");
  return { query: query || input, term, delivery };
}
function secondsToTime(value) { if (value === null || value === undefined || value === "") return "time not published"; if (/^\d{1,2}:\d{2}$/.test(String(value))) return String(value).padStart(5, "0"); const minutes = Number(value) / 60; return `${String(Math.floor(minutes / 60)).padStart(2,"0")}:${String(minutes % 60).padStart(2,"0")}`; }
const addDialog = document.querySelector("#add-course-dialog"), addCourseForm = document.querySelector("#add-course-form"), addCourseVersion = document.querySelector("#add-course-version"), addCourseComponents = document.querySelector("#add-course-components"), addCourseYear = document.querySelector("#add-course-year"), addCourseTerm = document.querySelector("#add-course-term"), addCoursePlan = document.querySelector("#add-course-plan"), addCourseTitle = document.querySelector("#add-course-title"), addCourseDescription = document.querySelector("#add-course-description"), addCourseAvailabilityNote = document.querySelector("#add-course-availability-note"), addCourseSubmit = addCourseForm.querySelector(".confirm-add"), conflictDialog = document.querySelector("#conflict-dialog"), conflictDialogDescription = document.querySelector("#conflict-dialog-description"), conflictChoices = document.querySelector("#conflict-choices"), solveLaterButton = document.querySelector("#solve-later"), solveNowButton = document.querySelector("#solve-now"), applyConflictResolutionButton = document.querySelector("#apply-conflict-resolution");
const addCourseRequirements = document.querySelector("#add-course-requirements");
const requiredChoiceList = new Intl.ListFormat("en-CA", { type: "conjunction" });
let addCourseVariants = [];
let activeConflictGroups = [];
let pendingAddedCourseId = null;
const coursePalette = ["ec241", "ec315", "ec327", "poli101", "phil220", "ec328", "ec317", "ec316", "ec309"];
const displayCourseCode = code => code.replace(/_[VO](?=\s)/, "");
function offeringLabel(course) { return `${course.term === "t2" ? "Winter Term 2" : "Winter Term 1"} · ${course.campus || "UBC"}`; }
function sectionLabel(section) { return `${section.section} · ${section.component} · ${section.days.join("/") || "No days listed"} · ${secondsToTime(section.start)}–${secondsToTime(section.end)} · ${section.status}`; }
function currentPlanningPeriod(now = new Date()) {
  const month = now.getMonth();
  if (month <= 3) return { year: now.getFullYear() - 1, term: "t2" };
  if (month <= 5) return { year: now.getFullYear(), term: "s1" };
  if (month <= 7) return { year: now.getFullYear(), term: "s2" };
  return { year: now.getFullYear(), term: "t1" };
}
function isNearestPlanningPeriod() {
  const current = currentPlanningPeriod();
  return Number(addCourseYear.value) === current.year && addCourseTerm.value === current.term;
}
function selectableSections(course) {
  return course.sections.filter(section => deliveryMatches(section, course.deliveryFilter) &&
    (!isNearestPlanningPeriod() || /^open$/i.test(section.status)));
}
function deliveryMatches(section, filter) {
  if (!filter || filter === "all") return true;
  const mode = String(section.delivery || "").toLowerCase().replace(/[-\s]+/g, "-");
  return filter === "no-online" ? mode === "in-person" || mode === "hybrid" : mode === filter;
}
function sectionChoices(course) {
  const groups = new Map();
  const available = new Set(selectableSections(course));
  for (const section of course.sections) {
    const type = meetingType(section);
    if (!groups.has(type)) groups.set(type, { label: section.component || "Section", sections: [] });
    if (available.has(section)) groups.get(type).sections.push(section);
  }
  return [...groups.values()].sort((first, second) =>
    Number(/lecture/i.test(second.label)) - Number(/lecture/i.test(first.label))
  );
}
function sectionsOverlap(first, second) {
  const firstStart = secondsToTime(first.start), firstEnd = secondsToTime(first.end), secondStart = secondsToTime(second.start), secondEnd = secondsToTime(second.end);
  return normalizeMeetingDays(first.days).some(day => normalizeMeetingDays(second.days).includes(day)) && /^\d{2}:\d{2}$/.test(firstStart) && /^\d{2}:\d{2}$/.test(firstEnd) && /^\d{2}:\d{2}$/.test(secondStart) && /^\d{2}:\d{2}$/.test(secondEnd) && toMinutes(firstStart) < toMinutes(secondEnd) && toMinutes(firstEnd) > toMinutes(secondStart);
}
function conflictEntryLabel(entry) {
  return `${entry.course.code}, ${entry.course.title}`;
}
function conflictMeetingPairs() {
  return activeConflictGroups.flatMap(group => {
    const meetings = group.flatMap(entry => entry.selectedSections.map(component => ({ entry, component })));
    return meetings.flatMap((first, index) => meetings.slice(index + 1)
      .filter(second => sectionsOverlap(first.component, second.component))
      .map(second => [first, second]));
  });
}
function renderConflictMeetings() {
  const items = conflictMeetingPairs().map(([first, second]) => {
    const left = first.component, right = second.component;
    const days = normalizeMeetingDays(left.days).filter(day => normalizeMeetingDays(right.days).includes(day));
    const start = [left.start, right.start].map(secondsToTime).sort().at(-1);
    const end = [left.end, right.end].map(secondsToTime).sort()[0];
    const item = document.createElement("li");
    item.textContent = `${first.entry.course.code} ${left.type} ${left.section} overlaps ${second.entry.course.code} ${right.type} ${right.section} on ${days.join(", ")}, ${start}–${end}.`;
    return item;
  });
  document.querySelector("#conflict-meetings").replaceChildren(...items);
}
function renderConflictChoices() {
  conflictChoices.replaceChildren();
  const alternatives = new Map();
  for (const { entry, component } of conflictMeetingPairs().flat()) alternatives.set(JSON.stringify([entry.id, component.type]), { entry, component });
  for (const { entry, component } of alternatives.values()) {
    const button = document.createElement("button");
    button.type = "button"; button.className = "change-meeting";
    button.textContent = `Change ${entry.course.code} ${component.type.toLowerCase()} section`;
    button.addEventListener("click", () => {
      conflictDialog.close();
      openMeetingChange(meetingContext(entry, component), "any");
    });
    conflictChoices.append(button);
  }
  const removable = activeConflictGroups.filter(group => group.length > 1).flat();
  if (removable.length) {
    const heading = document.createElement("p");
    heading.textContent = "Or choose courses to remove from this plan.";
    conflictChoices.append(heading);
  }
  for (const entry of removable) {
    const label = document.createElement("label"), checkbox = document.createElement("input");
    checkbox.type = "checkbox"; checkbox.value = entry.id;
    checkbox.addEventListener("change", () => {
      applyConflictResolutionButton.disabled = !conflictChoices.querySelector("input:checked");
    });
    label.className = "conflict-removal";
    label.append(checkbox, `Remove ${conflictEntryLabel(entry)}`);
    conflictChoices.append(label);
  }
  applyConflictResolutionButton.disabled = true;
}
function openConflictDialog(source) {
  activeConflictGroups = calendarConflictGroups();
  if (!activeConflictGroups.length) return;
  const groupCount = activeConflictGroups.length;
  conflictDialogDescription.textContent = `${source === "import" ? "The imported plan has" : "This plan has"} ${groupCount} scheduling conflict${groupCount === 1 ? "" : "s"}. Try a different section or leave the conflicts flagged in your plan.`;
  renderConflictMeetings();
  conflictChoices.hidden = true;
  conflictChoices.innerHTML = "";
  solveNowButton.hidden = false;
  applyConflictResolutionButton.hidden = true;
  if (!conflictDialog.open) conflictDialog.showModal();
}
function solveConflictsNow() {
  renderConflictChoices();
  conflictChoices.hidden = false;
  solveNowButton.hidden = true;
  applyConflictResolutionButton.hidden = !activeConflictGroups.some(group => group.length > 1);
}
function applyConflictResolution() {
  const removeIds = new Set([...conflictChoices.querySelectorAll("input:checked")].map(input => input.value));
  const plan = activePlanForPeriod(), removed = plan?.entries.filter(entry => removeIds.has(entry.id));
  if (!removed?.length) return;
  plan.entries = plan.entries.filter(entry => !removeIds.has(entry.id));
  const notice = document.querySelector("#conflict-undo-notice");
  notice.hidden = false;
  document.querySelector("#undo-conflict-removal").onclick = () => {
    notice.hidden = true;
    const { sessionYear, term } = removed[0].period;
    if (!plansForPeriod(sessionYear, term).includes(plan)) return;
    const restore = removed.filter(entry => !plan.entries.some(current => current.course.canonicalCode === entry.course.canonicalCode));
    plan.entries.push(...restore);
    if (!restore.length) return;
    persistPlannerStore("Removed courses restored.");
    renderCalendar();
    renderDegreeAudit();
  };
  activeConflictGroups = calendarConflictGroups();
  persistPlannerStore(activeConflictGroups.length ? "Selected courses kept; overlapping components still need review." : "Scheduling conflicts resolved; unselected courses were removed.");
  resetDetails();
  renderCalendar();
  if (activeConflictGroups.length) {
    conflictDialogDescription.textContent = "Some components still overlap. Change their meeting times, or solve later to keep the warnings.";
    renderConflictMeetings();
    renderConflictChoices(); conflictChoices.hidden = false;
    applyConflictResolutionButton.hidden = !activeConflictGroups.some(group => group.length > 1);
  } else {
    conflictDialog.close();
    revealPendingAddedCourse();
  }
}
function courseCanBeScheduled(course) {
  const groups = sectionChoices(course);
  return groups.length > 0 && groups.every(group => group.sections.length > 0);
}
function selectedAddComponents(course) {
  if (!course) return [];
  const groups = sectionChoices(course);
  const fields = [...addCourseComponents.querySelectorAll("select")];
  if (!fields.length || fields.length !== groups.length) return [];
  const selected = fields.map(select => select.value === "" ? null : course.sections[Number(select.value)]);
  return selected.every((section, index) => groups[index].sections.includes(section)) ? selected : [];
}
function addTargetPlan() {
  const year = Number(addCourseYear.value), term = addCourseTerm.value;
  return plansForPeriod(year, term).find(plan => plan.id === addCoursePlan.value);
}
function existingAddEntry(course, plan = addTargetPlan()) {
  const campus = String(course.campus).toLowerCase().includes("okanagan") ? "okanagan" : "vancouver";
  const code = canonicalCourseCode(course.code, campus);
  return plan?.entries.find(entry => entry.course.canonicalCode === code);
}
function updateAddCourseSubmit() {
  const course = addCourseVersion.value ? addCourseVariants[Number(addCourseVersion.value)] : null;
  const replacing = course && existingAddEntry(course);
  const missing = [...addCourseForm.querySelectorAll("select[required]:enabled")]
    .filter(field => field.validity.valueMissing)
    .map(field => field.dataset.requirement);
  const ready = missing.length === 0 && selectedAddComponents(course).length > 0;
  addCourseSubmit.textContent = replacing ? "Replace sections in this plan" : "Add to calendar";
  addCourseSubmit.disabled = !course || !courseCanBeScheduled(course);
  let guidance;
  if (!course) guidance = "No complete set of sections is available with these filters.";
  else if (ready) guidance = replacing ? "Ready to replace sections." : "Ready to add to your calendar.";
  else if (missing.length) guidance = `Choose ${requiredChoiceList.format(missing)}.`;
  else guidance = "No complete set of sections is available.";
  if (addCourseRequirements.textContent !== guidance) addCourseRequirements.textContent = guidance;
  addCourseRequirements.classList.toggle("missing-choices", missing.length > 0 && addCourseForm.classList.contains("validated"));
  addCourseRequirements.classList.toggle("ready", ready);
}
function populateAddSections() {
  addCourseComponents.replaceChildren();
  if (!addCourseVersion.value) { updateAddCourseSubmit(); return; }
  const course = addCourseVariants[Number(addCourseVersion.value)];
  sectionChoices(course).forEach(group => {
    const label = document.createElement("label"), select = document.createElement("select");
    label.append(`${group.label} time and section`, select);
    select.required = true;
    select.dataset.requirement = `${group.label.toLowerCase()} section`;
    const placeholder = new Option(`Choose ${group.label.toLowerCase()} section`, "", true, true);
    placeholder.disabled = true;
    select.add(placeholder);
    for (const section of [...group.sections].sort(sectionOrder)) select.add(new Option(sectionLabel(section), String(course.sections.indexOf(section))));
    if (group.sections.length === 1) select.value = String(course.sections.indexOf(group.sections[0]));
    select.addEventListener("change", updateAddCourseSubmit);
    addCourseComponents.append(label);
  });
  updateAddCourseSubmit();
}
function refreshAddOptions(preferredCourse) {
  const variants = addCourseVariants.filter(courseCanBeScheduled);
  const previousCourse = preferredCourse || addCourseVariants[Number(addCourseVersion.value)];
  addCourseVersion.replaceChildren(...variants.map(course => new Option(offeringLabel(course), String(addCourseVariants.indexOf(course)))));
  addCourseVersion.disabled = !variants.length;
  document.querySelector("#add-course-offering").hidden = variants.length < 2;
  if (variants.length) addCourseVersion.value = String(addCourseVariants.indexOf(variants.includes(previousCourse) ? previousCourse : variants[0]));
  addCourseAvailabilityNote.textContent = variants.length
    ? (isNearestPlanningPeriod() ? "Showing open sections." : "Future meetings use reference times. Recheck section pairings in Workday.")
    : "Try different availability or delivery filters.";
  populateAddPlans();
  populateAddSections();
}
function populateAddPlans() {
  const year = Number(addCourseYear.value), term = addCourseTerm.value, plans = plansForPeriod(year, term);
  const activeId = activePlanForPeriod(year, term)?.id;
  addCoursePlan.replaceChildren(...plans.map(plan => new Option(plan.name + (plan.id === activeId ? " (active)" : ""), plan.id)));
  if (activeId) addCoursePlan.value = activeId;
  else addCoursePlan.add(new Option("Plan A (new)", "new"));
  updateBookingDestination();
}
function updateBookingDestination() {
  const period = { sessionYear: Number(addCourseYear.value), term: addCourseTerm.value };
  const plan = addCoursePlan.selectedOptions[0]?.textContent || "";
  document.querySelector("#add-course-destination-summary").textContent = `${periodLabel(period)} · ${plan}`;
}
function openAddCourseDialog(course, courses) {
  addCourseVariants = courses.filter(item => item.code === course.code && item.title === course.title)
    .map(item => ({ ...item, sections: item.bookingSections || item.sections }));
  addCourseTitle.textContent = `Add ${displayCourseCode(course.code)} to calendar`;
  addCourseDescription.textContent = course.title;
  addCourseForm.classList.remove("validated");
  document.querySelector("#add-course-destination").open = false;
  populatePlanningYears(addCourseYear, activeYear);
  const alreadyPlanned = existingAddEntry(course, activePlanForPeriod() || null);
  addCourseTerm.value = alreadyPlanned ? activeTerm : course.term || activeTerm;
  const preferred = addCourseVariants.find(item => item.id === course.id && item.term === course.term);
  refreshAddOptions(preferred);
  addDialog.showModal();
}
function revealAddedCourse(entryId) {
  const entry = activePlanEntries().find(item => item.id === entryId);
  if (!entry || document.querySelector("#calendar-page").hidden) return;

  showDetail(courseForEntry(entry), entry.selectedSections[0]);
  const visibleCalendar = calendar.closest("[hidden]") ? document.querySelector("#calendar-agenda") : calendar;
  const blocks = [...visibleCalendar.querySelectorAll("[data-entry-id]")]
    .filter(block => block.dataset.entryId === entryId);
  const target = blocks[0] || details.querySelector("h2");
  if (!blocks.length) target.tabIndex = -1;
  const highlights = blocks.length ? blocks : [target];
  highlights.forEach(node => node.classList.add("recently-added"));
  target.focus({ preventScroll: true });
  target.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    block: "center",
    inline: "nearest"
  });
  window.setTimeout(() => highlights.forEach(node => node.classList.remove("recently-added")), 2500);
}
function revealPendingAddedCourse() {
  if (!pendingAddedCourseId || conflictDialog.open || meetingDialog.open) return;
  const entryId = pendingAddedCourseId;
  pendingAddedCourseId = null;
  const entry = activePlanEntries().find(item => item.id === entryId);
  if (!entry) return;
  const plan = activePlanForPeriod();
  const booking = document.querySelector("#booking-feedback");
  document.querySelector("#booking-message").textContent = `${entry.course.code} added to ${plan.name}.`;
  const view = document.querySelector("#view-booked-course");
  view.onclick = () => {
    showPlannerPage("calendar");
    selectPlannedCourse(entry.id, plan.id, periodKey(entry.period.sessionYear, entry.period.term));
    revealAddedCourse(entry.id);
  };
  booking.hidden = false;
}
function addCourseToSchedule(event) {
  event.preventDefault();
  addCourseForm.classList.add("validated");
  updateAddCourseSubmit();
  if (!addCourseForm.checkValidity()) {
    addCourseComponents.querySelector("select:invalid")?.focus();
    return;
  }
  const course = addCourseVersion.value ? addCourseVariants[Number(addCourseVersion.value)] : null;
  const selectedSections = selectedAddComponents(course);
  if (!selectedSections.length || searchCourseTakenRecord(course)) return;
  const year = Number(addCourseYear.value), term = addCourseTerm.value;
  let plan = addTargetPlan();
  if (!plan) {
    if (addCoursePlan.value !== "new" || plansForPeriod(year, term).length) return;
    plan = planRecord();
    plansForPeriod(year, term, true).push(plan);
  }
  const components = selectedSections.map(section => ({
    section: section.section, type: section.component, days: normalizeMeetingDays(section.days),
    start: secondsToTime(section.start), end: secondsToTime(section.end), status: section.status, delivery: section.delivery
  }));
  const campus = String(course.campus || "Vancouver").toLowerCase().includes("okanagan") ? "okanagan" : "vancouver";
  const canonicalCode = canonicalCourseCode(course.code, campus);
  const courseRecord = { canonicalCode, code: displayCourseCode(course.code), title: course.title, campus, sourceCourseId: course.id || null, credits: normalizedCredits(course.credits) };
  let entry = existingAddEntry(course, plan);
  if (entry) {
    Object.assign(entry, { course: courseRecord, selectedSections: components, sourceFetchedAt: isoNow(), scheduleStatus: "reference" });
  } else {
    entry = { id: entryId(), period: { sessionYear: year, term }, course: courseRecord, selectedSections: components, sourceFetchedAt: isoNow(), scheduleStatus: "reference", origin: "user-added", createdAt: isoNow() };
    plan.entries.push(entry);
  }
  plannerStore.calendar.activePlanIds[periodKey(year, term)] = plan.id;
  activeYear = year;
  activeTerm = term;
  populatePlanningYears(calendarYear, year);
  calendarTerm.value = term;
  plannerStore.calendar.selectedPeriod = { sessionYear: year, term };
  persistPlannerStore();
  addDialog.close();
  renderCalendar();
  pendingAddedCourseId = entry.id;
  if (calendarConflictGroups().some(group => group.some(item => item.id === entry.id))) openConflictDialog("add");
  revealPendingAddedCourse();
}
addCourseVersion.addEventListener("change", populateAddSections);
addCoursePlan.addEventListener("change", () => { updateBookingDestination(); updateAddCourseSubmit(); });
addCourseYear.addEventListener("change", () => { selectedPlanningYear(addCourseYear, Number(addCourseYear.dataset.planningYear) || activeYear); refreshAddOptions(); });
addCourseTerm.addEventListener("change", () => refreshAddOptions());
addCourseForm.addEventListener("submit", addCourseToSchedule);
document.querySelector("#cancel-add-course").addEventListener("click", () => addDialog.close());
solveLaterButton.addEventListener("click", () => {
  activeConflictGroups = [];
  conflictDialog.close();
  revealPendingAddedCourse();
});
conflictDialog.addEventListener("close", revealPendingAddedCourse);
solveNowButton.addEventListener("click", solveConflictsNow);
applyConflictResolutionButton.addEventListener("click", applyConflictResolution);
const meetingDialog = document.querySelector("#change-meeting-dialog"), meetingForm = document.querySelector("#change-meeting-form"), meetingDay = document.querySelector("#change-meeting-day"), meetingOptions = document.querySelector("#change-meeting-options"), meetingStatus = document.querySelector("#change-meeting-status"), meetingSubmit = document.querySelector("#confirm-change-meeting");
let calendarDrag = null, meetingEdit = null, meetingRequestId = 0;
const meetingType = section => String(section.component || section.type || "Not listed").trim().toLowerCase();
const meetingOptionRequests = new Map();
function timedMeeting(section) {
  const start = secondsToTime(section.start), end = secondsToTime(section.end);
  return /^\d{2}:\d{2}$/.test(start) && /^\d{2}:\d{2}$/.test(end) && toMinutes(start) >= 0 && toMinutes(end) <= 1440 && toMinutes(end) > toMinutes(start);
}
function meetingHourRange(sections) {
  const timed = sections.filter(timedMeeting);
  return { start: Math.min(8, ...timed.map(section => Math.floor(toMinutes(secondsToTime(section.start)) / 60))), end: Math.max(18, ...timed.map(section => Math.ceil(toMinutes(secondsToTime(section.end)) / 60))) };
}
function positionCalendarEvent(block) {
  const start = toMinutes(block.dataset.meetingStart), end = toMinutes(block.dataset.meetingEnd), row = rowFor(block.dataset.meetingStart);
  block.style.gridRow = `${Math.floor(row)} / ${Math.ceil(rowFor(block.dataset.meetingEnd))}`;
  block.style.alignSelf = "start";
  block.style.marginTop = `${2 + (row - Math.floor(row)) * 34}px`;
  block.style.height = `${Math.max(1, (end - start) * 34 / 30 - 4)}px`;
}
function setCalendarHourRange(range) {
  hourStart = range.start; hourEnd = range.end;
  calendar.style.gridTemplateRows = `32px repeat(${(hourEnd - hourStart) * slotsPerHour},34px)`;
  calendar.querySelectorAll(".event").forEach(positionCalendarEvent);
  calendar.querySelectorAll(".time").forEach(label => label.remove());
  for (let hour = hourStart; hour <= hourEnd; hour++) {
    const label = document.createElement("div"); label.className = "time"; label.setAttribute("role", "rowheader"); label.style.gridColumn = 1; label.style.gridRow = 2 + (hour - hourStart) * slotsPerHour; label.textContent = `${String(hour).padStart(2,"0")}:00`; calendar.append(label);
  }
}
function fetchMeetingSections(entry) {
  const params = new URLSearchParams({ code: entry.course.canonicalCode, campus: entry.course.campus, term: entry.period.term });
  if (entry.course.sourceCourseId) params.set("courseId", entry.course.sourceCourseId);
  const key = params.toString();
  if (meetingOptionRequests.has(key)) return meetingOptionRequests.get(key);
  const request = (async () => {
    const response = await fetch(`api/meeting-options?${params}`), data = await response.json();
    if (!response.ok) throw new Error(data.error || "Published meeting options could not load.");
    if (!Array.isArray(data.sections)) throw new Error("Published sections were not returned.");
    return data.sections;
  })().finally(() => { if (meetingOptionRequests.get(key) === request) meetingOptionRequests.delete(key); });
  meetingOptionRequests.set(key, request);
  return request;
}
function meetingContext(entry, component) {
  const plan = plansForPeriod(entry.period.sessionYear, entry.period.term).find(item => item.entries.some(candidate => candidate.id === entry.id));
  return { entryId: entry.id, planId: plan?.id, period: { ...entry.period }, type: meetingType(component), original: JSON.stringify(entry.selectedSections) };
}
function meetingEntry(context) {
  return plansForPeriod(context.period.sessionYear, context.period.term).find(plan => plan.id === context.planId)?.entries.find(entry => entry.id === context.entryId);
}
function clearCalendarDrag() {
  const context = calendarDrag;
  calendarDrag = null;
  calendar.querySelectorAll(".calendar-slot").forEach(slot => slot.remove());
  calendar.querySelectorAll(".drag-target,.dragging").forEach(element => element.classList.remove("drag-target", "dragging"));
  if (context?.previousHours) setCalendarHourRange(context.previousHours);
  if (context?.dragHint === unscheduled.textContent) unscheduled.textContent = context.previousHint;
}
function bindCalendarMeetingDrag(block, entry, component, day) {
  block.draggable = true; block.dataset.calendarDay = day;
  block.addEventListener("dragstart", event => {
    clearCalendarDrag();
    const context = { ...meetingContext(entry, component), previousHours: {start: hourStart, end: hourEnd}, previousHint: unscheduled.textContent, sections: null, slots: [] };
    calendarDrag = context;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", entry.course.code);
    block.classList.add("dragging");
    context.dragHint = "Drag: loading published time slots…"; unscheduled.textContent = context.dragHint;
    fetchMeetingSections(entry).then(sections => {
      if (calendarDrag !== context || !meetingChangeIsCurrent(context)) return;
      context.sections = sections; showCalendarDragSlots(context);
    }).catch(error => { if (calendarDrag === context) { context.dragHint = `Drag: ${error.message}`; unscheduled.textContent = context.dragHint; } });
  });
  block.addEventListener("dragend", clearCalendarDrag);
}
function calendarDropDay(event) {
  const element = event.target.closest("[data-calendar-day]");
  if (element && calendar.contains(element)) return element.dataset.calendarDay;
  return [...calendar.querySelectorAll(".day-column")].find(column => { const rect = column.getBoundingClientRect(); return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom; })?.dataset.calendarDay;
}
calendar.addEventListener("dragover", event => {
  const day = calendarDropDay(event);
  if (!calendarDrag || !day) return;
  event.preventDefault(); event.dataTransfer.dropEffect = "move";
  calendar.querySelectorAll(".day-column").forEach(column => column.classList.toggle("drag-target", column.dataset.calendarDay === day));
});
calendar.addEventListener("dragleave", event => { if (!calendar.contains(event.relatedTarget)) calendar.querySelectorAll(".drag-target").forEach(column => column.classList.remove("drag-target")); });
calendar.addEventListener("drop", event => {
  const day = calendarDropDay(event), context = calendarDrag, target = event.target.closest(".calendar-slot"), slot = target && context?.slots[Number(target.dataset.slotIndex)];
  clearCalendarDrag();
  if (!context || !day) return;
  event.preventDefault();
  if (slot) dropOnMeetingSlot(context, slot);
  else openMeetingChange(context, day, context.sections);
});
function showCalendarDragSlots(context) {
  calendar.querySelectorAll(".calendar-slot").forEach(slot => slot.remove());
  const choices = availableMeetingSections(context.sections, context.period).filter(section => meetingType(section) === context.type && timedMeeting(section));
  const range = meetingHourRange(choices);
  setCalendarHourRange({start: Math.min(hourStart, range.start), end: Math.max(hourEnd, range.end)});
  const grouped = new Map();
  choices.forEach(section => normalizeMeetingDays(section.days).forEach(day => {
    const start = secondsToTime(section.start), end = secondsToTime(section.end), key = `${day}:${start}:${end}`;
    if (!grouped.has(key)) grouped.set(key, {day, start, end, indices: []});
    grouped.get(key).indices.push(context.sections.indexOf(section));
  }));
  context.slots = [...grouped.values()];
  const previews = context.slots.map((slot, index) => ({id: `slot-${index}`, components: [{section: String(index), type: "slot", days: [slot.day], start: slot.start, end: slot.end}]})), layouts = calendarEventLayouts(previews), calendarRect = calendar.getBoundingClientRect(), headerHeight = calendar.querySelector(".day").getBoundingClientRect().height;
  context.slots.forEach((slot, index) => {
    const column = calendar.querySelector(`.day-column[data-calendar-day="${slot.day}"]`);
    if (!column) return;
    const rect = column.getBoundingClientRect(), layout = layouts.get(calendarEventKey(previews[index], previews[index].components[0], slot.day)), outline = document.createElement("div");
    outline.className = "calendar-slot"; outline.dataset.slotIndex = index; outline.dataset.calendarDay = slot.day;
    outline.style.left = `${rect.left - calendarRect.left + layout.index * rect.width / layout.count + 3}px`;
    outline.style.width = `${Math.max(1, rect.width / layout.count - 6)}px`;
    outline.style.top = `${headerHeight + (toMinutes(slot.start) - hourStart * 60) * 34 / 30 + 2}px`;
    outline.style.height = `${Math.max(1, (toMinutes(slot.end) - toMinutes(slot.start)) * 34 / 30 - 4)}px`;
    const names = slot.indices.map(i => context.sections[i].section).join(" / ");
    outline.textContent = `${slot.start}–${slot.end} · ${names}`;
    outline.title = slot.indices.map(i => sectionLabel(context.sections[i])).join("\n");
    outline.setAttribute("aria-label", `Available ${context.type}: ${slot.day}, ${slot.start}–${slot.end}, ${names}`);
    calendar.append(outline);
  });
  context.dragHint = context.slots.length ? "Drag: drop into a green outline to use that published section. Multiple-day sections move all their meetings." : "Drag: no published time slots are available. Drop onto a day to review options, or cancel the drag.";
  unscheduled.textContent = context.dragHint;
}
function meetingChangeIsCurrent(context) {
  const entry = context && meetingEntry(context);
  return entry && JSON.stringify(entry.selectedSections) === context.original && activePlanForPeriod()?.id === context.planId && activeYear === context.period.sessionYear && activeTerm === context.period.term;
}
function dropOnMeetingSlot(context, slot) {
  if (!meetingChangeIsCurrent(context)) { calendarStorageStatus.textContent = "The course or active plan changed. Drag the course again to refresh its options."; return; }
  const entry = meetingEntry(context), available = availableMeetingSections(context.sections, context.period), groups = [...new Set([...context.sections.map(meetingType), ...entry.selectedSections.map(meetingType)])];
  if (slot.indices.length === 1) {
    const selected = groups.map(type => {
      if (type === context.type) return context.sections[slot.indices[0]];
      const originals = entry.selectedSections.filter(part => meetingType(part) === type);
      return originals.length === 1 ? available.find(part => meetingType(part) === type && part.section === originals[0].section && secondsToTime(part.start) === originals[0].start && secondsToTime(part.end) === originals[0].end && normalizeMeetingDays(part.days).slice().sort().join() === normalizeMeetingDays(originals[0].days).slice().sort().join()) : null;
    });
    if (selected.every(Boolean)) { commitMeetingChange(context, selected); return; }
  }
  openMeetingChange({...context, slotCandidates: slot.indices}, slot.day, context.sections, slot.indices.length === 1 ? slot.indices[0] : null);
}
function availableMeetingSections(sections, period) {
  const current = currentPlanningPeriod(), nearest = current.year === Number(period.sessionYear) && current.term === period.term;
  return nearest ? sections.filter(section => /^open$/i.test(section.status)) : sections;
}
function meetingMatchesDay(section) {
  return meetingDay.value === "any" || normalizeMeetingDays(section.days).includes(meetingDay.value);
}
async function openMeetingChange(context, day, providedSections = null, preferredIndex = null) {
  const entry = meetingEntry(context);
  if (!entry) return;
  const requestId = ++meetingRequestId;
  meetingEdit = { ...context, sections: [], groups: [], chosen: {}, loading: true };
  meetingDay.value = day === "any" || days.includes(day) ? day : "Mon";
  document.querySelector("#change-meeting-title").textContent = `Change ${entry.course.code} meeting time`;
  document.querySelector("#change-meeting-description").textContent = `${periodLabel(entry.period)} · ${plansForPeriod(entry.period.sessionYear, entry.period.term).find(plan => plan.id === context.planId).name}. Choose a ${context.type} section.`;
  meetingOptions.replaceChildren(); meetingSubmit.disabled = true; meetingStatus.textContent = "Loading published sections…";
  if (!meetingDialog.open) meetingDialog.showModal();
  try {
    const sections = providedSections || await fetchMeetingSections(entry);
    if (requestId !== meetingRequestId || !meetingDialog.open) return;
    meetingEdit.sections = sections;
    meetingEdit.groups = [...new Set([...sections.map(meetingType), ...entry.selectedSections.map(meetingType)])];
    if (preferredIndex !== null) meetingEdit.chosen[context.type] = String(preferredIndex);
    meetingEdit.loading = false;
    renderMeetingChangeOptions();
  } catch (error) {
    if (requestId === meetingRequestId && meetingDialog.open) { meetingStatus.textContent = error.message + " Cancel to keep your current meeting times."; meetingSubmit.disabled = true; }
  }
}
function renderMeetingChangeOptions() {
  if (!meetingEdit || meetingEdit.loading) return;
  const entry = meetingEntry(meetingEdit);
  if (!entry) return;
  meetingOptions.replaceChildren();
  const available = availableMeetingSections(meetingEdit.sections, meetingEdit.period);
  const plan = plansForPeriod(entry.period.sessionYear, entry.period.term).find(item => item.id === meetingEdit.planId);
  const otherEntries = (plan?.entries || []).filter(item => item.id !== entry.id);
  meetingEdit.groups.forEach(type => {
    const label = document.createElement("label"), select = document.createElement("select");
    label.textContent = `${type[0].toUpperCase() + type.slice(1)} section${type === meetingEdit.type && meetingDay.value !== "any" ? ` on ${meetingDay.value}` : ""}`;
    select.required = true; select.dataset.meetingType = type;
    select.append(new Option("Choose section and time", ""));
    available.filter(section => meetingType(section) === type && (type !== meetingEdit.type || meetingMatchesDay(section)
      && (!meetingEdit.slotCandidates || meetingEdit.slotCandidates.includes(meetingEdit.sections.indexOf(section)))))
      .map(section => ({ section, conflicts: otherEntries.filter(other => other.selectedSections.some(part => sectionsOverlap(part, section))) }))
      .sort((a, b) => a.conflicts.length - b.conflicts.length || sectionOrder(a.section, b.section))
      .forEach(({ section, conflicts }) => {
        const warning = conflicts.length ? ` · Conflicts with ${conflicts.map(other => other.course.code).join(", ")}` : "";
        select.append(new Option(sectionLabel(section) + warning, String(meetingEdit.sections.indexOf(section))));
      });
    const original = type === meetingEdit.type ? null : entry.selectedSections.find(section => meetingType(section) === type);
    const previous = Object.hasOwn(meetingEdit.chosen, type) ? meetingEdit.chosen[type] : original ? String(meetingEdit.sections.findIndex(section => meetingType(section) === type && section.section === original.section)) : "";
    select.value = [...select.options].some(option => option.value === previous) ? previous : "";
    meetingEdit.chosen[type] = select.value;
    if (select.options.length === 1) { select.options[0].textContent = "No published available options"; select.disabled = true; }
    select.addEventListener("change", () => { meetingEdit.chosen[type] = select.value; validateMeetingChange(); });
    label.append(select); meetingOptions.append(label);
  });
  validateMeetingChange();
}
function chosenMeetingSections() {
  if (!meetingEdit || meetingEdit.loading) return [];
  const available = availableMeetingSections(meetingEdit.sections, meetingEdit.period), selected = [];
  for (const type of meetingEdit.groups) {
    const value = meetingEdit.chosen[type];
    if (value === "" || value === undefined) return [];
    const section = meetingEdit.sections[Number(value)];
    if (!section || !available.includes(section) || meetingType(section) !== type || type === meetingEdit.type && (!meetingMatchesDay(section) || meetingEdit.slotCandidates && !meetingEdit.slotCandidates.includes(Number(value)))) return [];
    selected.push(section);
  }
  return selected;
}
function validateMeetingChange() {
  const selected = chosenMeetingSections();
  const overlap = selected.some((section, index) => selected.slice(index + 1).some(other => sectionsOverlap(section, other)));
  meetingSubmit.disabled = !selected.length;
  const noOptions = [...meetingOptions.querySelectorAll("select")].some(select => select.disabled);
  meetingStatus.textContent = noOptions ? `No complete set of published sections is available for this day. Choose another day or cancel; the existing schedule is unchanged.` : overlap ? "These components overlap. You can save both; the conflict pop-up and calendar warnings will let you resolve it now or later." : !selected.length ? "Choose every required component. Other courses may still conflict; any conflicts will be shown after saving." : "Ready to save. The same course in other plans will stay unchanged.";
}
meetingDay.addEventListener("change", () => { if (meetingEdit) { meetingEdit.chosen[meetingEdit.type] = ""; meetingEdit.slotCandidates = null; renderMeetingChangeOptions(); } });
document.querySelector("#cancel-change-meeting").addEventListener("click", () => meetingDialog.close());
meetingDialog.addEventListener("close", () => { if (!meetingDialog.open) { meetingRequestId++; meetingEdit = null; } });
meetingDialog.addEventListener("close", revealPendingAddedCourse);
meetingForm.addEventListener("submit", event => {
  event.preventDefault();
  const context = meetingEdit, selected = chosenMeetingSections();
  if (!meetingChangeIsCurrent(context)) { meetingStatus.textContent = "The course or active plan changed while this menu was open. Cancel and choose the course again."; meetingSubmit.disabled = true; return; }
  if (!selected.length) { validateMeetingChange(); return; }
  commitMeetingChange(context, selected);
});
function commitMeetingChange(context, selected) {
  if (!meetingChangeIsCurrent(context)) return;
  const entry = meetingEntry(context);
  entry.selectedSections = selected.map(section => ({ section: section.section, type: section.component, days: normalizeMeetingDays(section.days), start: secondsToTime(section.start), end: secondsToTime(section.end), status: section.status, delivery: section.delivery }));
  entry.sourceFetchedAt = isoNow(); entry.scheduleStatus = "needs-recheck";
  persistPlannerStore(`${entry.course.code} meeting times updated.`);
  if (meetingDialog.open) meetingDialog.close();
  renderCalendar(); showDetail(courseForEntry(entry), entry.selectedSections.find(section => meetingType(section) === context.type) || entry.selectedSections[0]);
  if (calendarConflictGroups().some(group => group.some(item => item.id === entry.id))) openConflictDialog("change");
}
const RESULTS_PER_PAGE = 9, PAGE_NUMBER_WINDOW = 5;
let pagedResults = [], resultPage = 1, resultPageCount = 1, resultHeading = "", activeSearchRequest = null;
const searchActivity = document.querySelector("#search-activity"), searchActivityLabel = document.querySelector("#search-activity-label");
const searchFeedback = document.querySelector("#search-feedback"), clearCourseQuery = document.querySelector("#clear-course-query");
let lastSubmittedQuery = "", searchPageRequest = 0;
function updateClearQuery() { clearCourseQuery.hidden = !searchInput.value; }
searchInput.addEventListener("input", updateClearQuery);
searchInput.addEventListener("focus", () => { if (searchInput.value === lastSubmittedQuery) searchInput.select(); });
clearCourseQuery.addEventListener("click", () => {
  searchInput.value = "";
  closeCourseSuggestions();
  updateClearQuery();
  searchInput.focus();
});
function sectionOrder(first, second) {
  const rank = section => {
    const types = ["lecture", "seminar", "discussion", "tutorial", "lab"];
    const index = types.findIndex(type => (section.component || "").toLowerCase().startsWith(type));
    return index === -1 ? types.length : index;
  };
  return rank(first) - rank(second) || first.section.localeCompare(second.section, "en", { numeric: true });
}
function sectionMarkup(section) {
  return `<div class="result-section"><strong>${escapeHTML(section.section)} · ${escapeHTML(section.component)}</strong><br>${escapeHTML(section.delivery)} · ${escapeHTML(section.status)}<br>${escapeHTML(normalizeMeetingDays(section.days).join("/") || "No days listed")} · ${escapeHTML(secondsToTime(section.start))}–${escapeHTML(secondsToTime(section.end))}${section.instructor ? `<br>${escapeHTML(section.instructor)}` : ""}</div>`;
}
function courseCards(courses) {
  return courses.map((course, index) => {
    const sections = course.sections;
    const collapsedSections = sections.length ? `<details class="sections-collapse"><summary>${sections.length} meeting option${sections.length === 1 ? "" : "s"}</summary>${[...sections].sort(sectionOrder).map(sectionMarkup).join("")}</details>` : `<div class="result-section">${course.detailsPending ? "Loading meeting options…" : course.detailsUnavailable ? "Meeting options could not load." : "No visible sections for this term."}</div>`;
    const descriptionControl = course.description ? `<button class="course-description-toggle" type="button" aria-expanded="false" aria-controls="course-description-${index}" data-description-index="${index}">View course description</button><p id="course-description-${index}" class="course-description" hidden>${escapeHTML(course.description)}</p>` : "";
    const taken = Boolean(searchCourseTakenRecord(course)), addAction = taken ? "" : `<button class="add-course" type="button" data-course-index="${index}"${course.detailsPending || course.detailsUnavailable ? " disabled" : ""}>Add class</button>`, takenAction = taken ? `<button class="mark-course-taken is-taken" type="button" data-course-index="${index}" aria-label="${escapeHTML(displayCourseCode(course.code))} is in Previously Taken Classes. Click to remove it" title="Remove from Previously Taken Classes">✓</button>` : `<button class="mark-course-taken" type="button" data-course-index="${index}">Class taken already</button>`;
    return `<article class="result-card"><h3>${escapeHTML(displayCourseCode(course.code))}</h3><p>${escapeHTML(course.title)}${course.term ? ` · Winter Term ${escapeHTML(course.term === "t1" ? "1" : "2")}` : ""}${course.campus ? ` · ${escapeHTML(course.campus)}` : ""}${course.catalogFallback ? " · Catalog match outside selected field" : ""}</p><div class="result-card-actions">${addAction}${takenAction}</div>${descriptionControl}${collapsedSections}</article>`;
  }).join("");
}
function bindCourseDescriptionButtons() {
  searchResults.querySelectorAll(".course-description-toggle").forEach(button => button.addEventListener("click", () => {
    const description = document.querySelector(`#course-description-${button.dataset.descriptionIndex}`), expanded = button.getAttribute("aria-expanded") === "true";
    description.hidden = expanded;
    button.setAttribute("aria-expanded", String(!expanded));
    button.textContent = expanded ? "View course description" : "Hide course description";
  }));
}
function bindAddCourseButtons(pageCourses, allCourses) {
  searchResults.querySelectorAll(".add-course").forEach(button => button.addEventListener("click", () => openAddCourseDialog(pageCourses[Number(button.dataset.courseIndex)], allCourses)));
}
function bindTakenCourseButtons(pageCourses) {
  searchResults.querySelectorAll(".mark-course-taken").forEach(button => button.addEventListener("click", () => {
    const course = pageCourses[Number(button.dataset.courseIndex)];
    if (searchCourseTakenRecord(course)) openRemoveTakenDialog(course);
    else markSearchCourseTaken(course);
  }));
}
function renderPagination() {
  searchPagination.hidden = resultPageCount <= 1;
  const firstPage = Math.max(1, Math.min(resultPage - 2, resultPageCount - PAGE_NUMBER_WINDOW + 1));
  const displayedPages = Array.from({length: Math.min(PAGE_NUMBER_WINDOW, resultPageCount)}, (_, index) => firstPage + index);
  searchPagination.innerHTML = resultPageCount <= 1 ? "" : `<span>Page</span><button type="button" aria-label="First page" title="First page" data-direction="first" ${resultPage === 1 ? "disabled" : ""}>⇇</button><button type="button" aria-label="Previous page" data-direction="previous" ${resultPage === 1 ? "disabled" : ""}>←</button>${displayedPages.map(page => `<button type="button" class="${resultPage === page ? "active" : ""}" aria-label="Page ${page}" aria-current="${resultPage === page ? "page" : "false"}" data-page="${page}">${page}</button>`).join("")}<button type="button" aria-label="Next page" data-direction="next" ${resultPage === resultPageCount ? "disabled" : ""}>→</button><button type="button" aria-label="Last page" title="Last page" data-direction="last" ${resultPage === resultPageCount ? "disabled" : ""}>⇉</button><form class="page-jump" aria-label="Jump to a results page"><label for="search-page-number">Go to page</label><input id="search-page-number" name="page" type="number" inputmode="numeric" min="1" max="${resultPageCount}" step="1" value="${resultPage}" required /><span>of ${resultPageCount}</span><button type="submit">Go</button></form>`;
  searchPagination.querySelectorAll("button[data-page]").forEach(button => button.addEventListener("click", () => loadSearchPage(Number(button.dataset.page))));
  searchPagination.querySelectorAll("button[data-direction]").forEach(button => button.addEventListener("click", () => {
    const pages = { first: 1, previous: resultPage - 1, next: resultPage + 1, last: resultPageCount };
    loadSearchPage(pages[button.dataset.direction]);
  }));
  const jumpForm = searchPagination.querySelector(".page-jump");
  if (jumpForm) jumpForm.addEventListener("submit", event => {
    event.preventDefault();
    const input = jumpForm.querySelector("input"), page = Number(input.value);
    if (!jumpForm.reportValidity() || !Number.isInteger(page) || page < 1 || page > resultPageCount) return;
    loadSearchPage(page);
  });
}
function renderResultPage() {
  searchResults.innerHTML = `${resultHeading}${courseCards(pagedResults)}`;
  bindCourseDescriptionButtons();
  bindAddCourseButtons(pagedResults, pagedResults);
  bindTakenCourseButtons(pagedResults);
  renderPagination();
}
function refreshSearchTakenIndicators() {
  if (pagedResults.length) renderResultPage();
}
function renderSearch(courses, closeCourses = [], page = 1, pageCount = 1) {
  pagedResults = courses.length ? courses : closeCourses;
  resultPage = Number.isSafeInteger(page) && page > 0 ? page : 1;
  resultPageCount = closeCourses.length && !courses.length ? 1 : Number.isSafeInteger(pageCount) && pageCount > 0 ? pageCount : 1;
  resultHeading = courses.length ? "" : closeCourses.length ? '<h3 class="close-match-heading" style="grid-column:1 / -1;color:#000;font-size:1.15rem;font-weight:800;margin:2px 0 0;">No courses matched your exact search, but these are close.</h3>' : "";
  if (pagedResults.length) { renderResultPage(); return; }
  renderPagination();
  searchResults.innerHTML = resultPageCount > 1
    ? '<p class="empty-result">No visible sections on this page. Try another page.</p>'
    : '<p class="empty-result">No matching courses were returned. Try a course title, subject, or a shorter phrase.</p>';
}
function updateSearchSummary(data) {
  const fallbackNote = data.courses.some(course => course.catalogFallback) ? " No matching course was offered in the selected field, so catalog matches are shown." : "";
  const total = data.total ?? data.courses.length;
  const context = activeSearchRequest?.browse ? " in the catalog" : activeSearchRequest?.query ? ` for ${activeSearchRequest.query}` : "";
  const showing = data.pageCount > 1 ? ` Page ${data.page} of ${data.pageCount}.` : "";
  const skipped = total > 0 && data.courses.length === 0 && !data.closeCourses?.length ? " No sections on this page match your filters." : "";
  searchSummary.textContent = `${total} ${total === 1 ? "result" : "results"}${context}.${showing}${fallbackNote}${skipped} `;
  appendUBCLink(searchSummary, data.requirementsUrl, "View the official source ↗");
}
function displaySearchResponse(data, request) {
  renderSearch(data.courses, data.closeCourses, data.page, data.pageCount);
  updateSearchSummary(data);
  searchFeedback.replaceChildren();
  if (!data.suggestedQuery) return;
  const suggestion = document.createElement("button");
  suggestion.type = "button";
  suggestion.textContent = `Search for ${data.suggestedQuery}`;
  suggestion.addEventListener("click", () => {
    const term = request.term === "auto" ? "" : ` in Term ${request.term.slice(1)}`;
    const mode = { "no-online": ", no online", "in-person": ", in person", online: ", online only", hybrid: ", hybrid only" }[request.delivery] || "";
    searchInput.value = data.suggestedQuery + term + mode;
    searchForm.requestSubmit();
  });
  searchFeedback.append("Did you mean ", suggestion, "?");
}
async function loadSearchPage(page) {
  const request = activeSearchRequest;
  if (!request || !Number.isInteger(page) || page < 1 || page > resultPageCount && resultPageCount) return;
  const generation = ++searchPageRequest;
  const isCurrent = () => request === activeSearchRequest && generation === searchPageRequest;
  const submitButton = searchForm.querySelector("button[type=submit]");
  const browseButton = document.querySelector("#view-all-courses");
  const pagingControls = [...searchPagination.querySelectorAll("button,input")].map(control => [control, control.disabled]);
  searchActivity.hidden = false;
  searchActivityLabel.textContent = "Searching UBC courses…";
  searchFeedback.replaceChildren();
  submitButton.disabled = true; browseButton.disabled = true; pagingControls.forEach(([control]) => control.disabled = true);
  let previewDisplayed = false;
  try {
    for (const details of ["0", "1"]) {
      const response = await fetch(`api/search?${new URLSearchParams({...request, page: String(page), details})}`);
      if (!response.ok) throw new Error("UBC Course Search is temporarily unavailable.");
      const data = await response.json();
      if (!isCurrent()) return;
      displaySearchResponse(data, request);
      const pending = data.courses.some(course => course.detailsPending);
      if (!pending) break;
      previewDisplayed = true;
      searchActivityLabel.textContent = "Loading meeting options…";
    }
  }
  catch (error) {
    if (!isCurrent()) return;
    if (previewDisplayed) {
      pagedResults = pagedResults.map(course => ({ ...course, detailsPending: false, detailsUnavailable: true }));
      renderResultPage();
    } else searchResults.replaceChildren();
    searchFeedback.textContent = previewDisplayed ? "Meeting options could not load. " : "UBC Course Search is temporarily unavailable. ";
    const retry = document.createElement("button");
    retry.type = "button"; retry.textContent = "Retry";
    retry.addEventListener("click", () => loadSearchPage(page));
    searchFeedback.append(retry);
  }
  finally {
    if (isCurrent()) {
      searchActivity.hidden = true;
      submitButton.disabled = false; browseButton.disabled = false;
      pagingControls.forEach(([control, wasDisabled]) => { if (control.isConnected) control.disabled = wasDisabled; });
    }
  }
}
function resetSpecialization() { searchSpecialization.replaceChildren(new Option(searchProgram.value ? "Choose program or specialization" : "Choose Faculty or school", "", true, true)); searchSpecialization.options[0].disabled = true; searchSpecialization.hidden = true; searchSpecialization.disabled = true; searchSpecialization.required = false; }
function resetProgram(message = "Choose campus first") {
  const placeholder = new Option(message, "", true, true);
  placeholder.disabled = true;
  searchProgram.replaceChildren(placeholder);
  searchProgram.disabled = true;
  resetSpecialization();
}
function resetSearchInterface() {
  closeCourseSuggestions();
  filterRevision++; filterRestoreId++;
  activeSearchRequest = null;
  searchForm.querySelector("button[type=submit]").disabled = false;
  document.querySelector("#view-all-courses").disabled = false;
  pagedResults = []; resultPage = 1; resultPageCount = 1; resultHeading = "";
  searchForm.reset();
  searchInput.value = "";
  lastSubmittedQuery = "";
  updateClearQuery();
  searchActivity.hidden = true;
  searchFeedback.replaceChildren();
  searchCampus.value = "";
  searchYear.value = "";
  searchScope.value = "required";
  searchDelivery.value = "in-person";
  searchTerm.value = "auto";
  document.querySelector("#audit-search-term").value = "";
  resetProgram();
  setAdvanced(false);
  searchResults.innerHTML = "";
  searchPagination.hidden = true; searchPagination.innerHTML = "";
  searchSummary.textContent = "";
}
function clearAllHistoryAndCalendar() {
  plannerStore = defaultPlannerStore();
  plannerStore.calendar.plansByPeriod = {};
  plannerStore.calendar.activePlanIds = {};
  plannerStore.completedCourses = [];
  plannerStore.transferCredits = [];
  plannerStore.degreeAudit = null;
  resetTransferEdit();
  transferActionStatus.textContent = "";
  document.querySelector("#transfer-bulk-status").textContent = "";
  document.querySelector("#booking-feedback").hidden = true;
  document.querySelector("#conflict-undo-notice").hidden = true;
  activeYear = plannerStore.calendar.selectedPeriod.sessionYear;
  activeTerm = plannerStore.calendar.selectedPeriod.term;
  populatePlanningYears(calendarYear, activeYear);
  calendarTerm.value = activeTerm;
  resetSearchInterface();
  resetDetails();
  renderCompletedCourses();
  renderTransferCredits();
  renderDegreeAudit();
  renderCalendar();
  refreshSearchTakenIndicators();
  persistPlannerStore("All saved academic history and planned calendar classes were cleared.");
  activeConflictGroups = [];
  if (addDialog.open) addDialog.close();
  if (conflictDialog.open) conflictDialog.close();
  clearPlannerDialog.close();
}
function filterMessage(message = "", retry) {
  for (const id of ["search-filter-status", "audit-filter-status"]) {
    const status = document.getElementById(id);
    status.textContent = message;
    if (!retry) continue;
    const button = document.createElement("button");
    button.type = "button"; button.textContent = "Retry";
    button.addEventListener("click", retry);
    status.append(" ", button);
  }
}
async function loadFaculties(campus) {
  filterMessage();
  resetProgram("Loading campus faculties and schools…");
  syncAuditFilters();
  try {
    const response = await fetch(`api/faculties?${new URLSearchParams({ campus })}`);
    if (!response.ok) throw new Error();
    const faculties = await response.json();
    if (campus !== searchCampus.value) return;
    searchProgram.innerHTML = '<option value="" selected disabled>Choose faculty or school</option>';
    faculties.forEach(faculty => { const option = document.createElement("option"); option.value = `faculty:${faculty}`; option.textContent = faculty; searchProgram.append(option); });
    searchProgram.disabled = false;
    if (response.headers.get("X-Planner-Faculty-Source") === "reference") filterMessage("Showing the last published faculty list.", () => loadFaculties(campus));
  } catch {
    if (campus !== searchCampus.value) return;
    resetProgram("Could not load campus faculties");
    filterMessage("UBC’s faculty list could not load.", () => loadFaculties(campus));
  } finally { syncAuditFilters(); }
}
async function loadSpecializations() {
  filterMessage();
  resetSpecialization();
  const campus = searchCampus.value, selectedProgram = searchProgram.value;
  if (!campus || !selectedProgram.startsWith("faculty:")) { syncAuditFilters(); return; }
  const faculty = selectedProgram.slice("faculty:".length);
  searchSpecialization.hidden = false;
  searchSpecialization.innerHTML = '<option value="" selected disabled>Loading programs and specializations…</option>';
  syncAuditFilters();
  try {
    const response = await fetch(`api/programs?${new URLSearchParams({ faculty, campus })}`);
    if (!response.ok) throw new Error();
    const programs = await response.json();
    if (campus !== searchCampus.value || selectedProgram !== searchProgram.value) return;
    searchSpecialization.innerHTML = '<option value="" selected disabled>Choose program or specialization</option><option value="undecided">Undecided — faculty-level search</option>';
    programs.forEach(program => { const option = document.createElement("option"); option.value = program.url; option.textContent = program.name; searchSpecialization.append(option); });
    searchSpecialization.disabled = false;
    searchSpecialization.required = advancedOpen;
  } catch {
    if (campus !== searchCampus.value || selectedProgram !== searchProgram.value) return;
    resetSpecialization();
    filterMessage("UBC’s program list could not load.", loadSpecializations);
  } finally { syncAuditFilters(); }
}
searchCampus.addEventListener("change", () => loadFaculties(searchCampus.value));
searchProgram.addEventListener("change", loadSpecializations);
filterKeys.forEach(key => {
  const source = document.querySelector(`#search-${key}`), target = document.querySelector(`#audit-search-${key}`);
  source.addEventListener("change", () => { filterRevision++; saveFilterProfile(); syncAuditFilters(); });
  if (target && key !== "term") target.addEventListener("change", () => {
    source.value = target.value;
    source.dispatchEvent(new Event("change", { bubbles: true }));
  });
});
document.querySelector("#audit-search-term").addEventListener("change", event => {
  plannerStore.preferences.auditStartingTerm = VALID_TERMS.has(event.target.value) ? event.target.value : "";
  persistPlannerStore("Degree-audit starting term saved.");
});
document.querySelector("#audit-profile-form").addEventListener("submit", event => { event.preventDefault(); loadDegreeAudit(); });
advancedToggle.addEventListener("click", () => setAdvanced(!advancedOpen));
document.querySelector("#view-all-courses").addEventListener("click", async () => {
  closeCourseSuggestions();
  setAdvanced(false);
  searchInput.value = "";
  updateClearQuery();
  activeSearchRequest = { browse: "1", advanced: "0", term: "auto" };
  resultPageCount = 0;
  searchPagination.hidden = true; searchPagination.innerHTML = ""; searchResults.innerHTML = "";
  searchSummary.textContent = "Loading the catalog across both campuses and winter terms…";
  await loadSearchPage(1);
});
searchForm.addEventListener("submit", async event => {
  closeCourseSuggestions();
  event.preventDefault();
  if (advancedOpen && (!searchCampus.value || !searchProgram.value || !searchYear.value || (searchSpecialization.required && !searchSpecialization.value))) {
    searchSummary.textContent = "Choose campus, faculty/program, specialization when applicable, and year before searching.";
    return;
  }
  lastSubmittedQuery = searchInput.value.trim();
  updateClearQuery();
  const { query, term: detectedTerm, delivery } = parseCourseSearch(lastSubmittedQuery);
  const term = advancedOpen && searchTerm.value !== "auto" ? searchTerm.value : detectedTerm;
  if (advancedOpen) { plannerStore.profile = { program: searchProgram.value, specialization: searchSpecialization.value, specializationName: searchSpecialization.selectedOptions[0]?.textContent || "", campus: searchCampus.value, programYear: searchYear.value }; if (!auditMatchesProfile()) plannerStore.degreeAudit = null; plannerStore.preferences = { ...plannerStore.preferences, campus: searchCampus.value, deliveryMode: searchDelivery.value }; persistPlannerStore(); renderDegreeAudit(); }
  const campusLabel = advancedOpen ? searchCampus.selectedOptions[0].textContent : "both campuses";
  const termLabel = term === "auto" ? "both winter terms" : `Winter Term ${term === "t1" ? "1" : "2"}`;
  searchSummary.textContent = `Searching ${campusLabel} for ${termLabel}…`;
  searchPagination.hidden = true; searchPagination.innerHTML = ""; searchResults.innerHTML = "";
  activeSearchRequest = { query, term, program: searchProgram.value, specialization: searchSpecialization.value, specializationName: searchSpecialization.selectedOptions[0]?.textContent || "", year: searchYear.value, scope: searchScope.value, campus: searchCampus.value, delivery: delivery || (advancedOpen ? searchDelivery.value : "all"), advanced: advancedOpen ? "1" : "0" };
  resultPageCount = 0;
  await loadSearchPage(1);
  if (advancedOpen) loadDegreeAudit();
});
function renderPlannerStore() {
  restoreSearchFilters();
  activeYear = plannerStore.calendar.selectedPeriod.sessionYear;
  activeTerm = plannerStore.calendar.selectedPeriod.term;
  populatePlanningYears(calendarYear, activeYear);
  calendarTerm.value = activeTerm;
  calendarView.value = ["week", "agenda"].includes(plannerStore.preferences.calendarView) ? plannerStore.preferences.calendarView : "auto";
  resetDetails();
  renderCompletedCourses();
  renderTransferCredits();
  renderDegreeAudit();
  renderCalendar();
}
async function hydratePlannerFromDisk() {
  const generation = plannerEditGeneration;
  try {
    const response = browserPlannerMode ? await browserPlannerRequest("load") : await fetch(PLANNER_DISK_STORAGE_ENDPOINT, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load the local schedule file.");
    const saved = validatePlannerStore(await response.json());
    if (generation !== plannerEditGeneration) return;
    diskRevision = response.headers.get("ETag");
    plannerStore = saved;
    renderPlannerStore();
    calendarStorageStatus.textContent = browserPlannerMode ? "Schedules are stored on this browser and device." : response.headers.get("X-UBC-Schedule-Source") === "backup" ? "Loaded ubcschedulebackup.json because ubcschedule.json could not be read." : "Loaded ubcschedule.json.";
  }
  catch {
    renderPlannerStore();
    if (browserPlannerMode) showSaveAlert("Could not load the browser planner. Check your browser's storage settings.");
    else calendarStorageStatus.textContent = "Could not load ubcschedule.json. Start the local server and reload to restore saved data.";
  }
}
setAdvanced(false);
document.querySelectorAll("[data-view]").forEach(link => link.addEventListener("click", event => {
  event.preventDefault();
  showPlannerPage(link.dataset.view);
  window.scrollTo({ top: 0, behavior: "smooth" });
}));
window.addEventListener("hashchange", () => showPlannerPage(window.location.hash.slice(1), false));
window.addEventListener("popstate", () => showPlannerPage(window.location.hash.slice(1), false));
showPlannerPage(window.location.hash.slice(1), false);
hydratePlannerFromDisk();
refreshRegistrationReadinessButton.addEventListener("click", refreshRegistrationReadiness);
clearPlannerButton.addEventListener("click", () => { saveRestoreMenu.open = false; clearPlannerDialog.showModal(); });
cancelClearPlannerButton.addEventListener("click", () => clearPlannerDialog.close());
confirmClearPlannerButton.addEventListener("click", clearAllHistoryAndCalendar);
cancelRemoveTakenButton.addEventListener("click", () => { pendingTakenCourse = null; removeTakenDialog.close(); });
confirmRemoveTakenButton.addEventListener("click", removeSearchCourseFromHistory);
transferCreditForm.addEventListener("submit", event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(transferCreditForm));
  const automatic = transferIsExam() && !transferFields.manualEntry.checked;
  if (automatic && (!transferSuggestion || transferSuggestion.context.campus !== values.campus || transferSuggestion.context.source !== values.source || transferSuggestion.score !== values.examScore || transferMatch()?.subject !== transferSuggestion.subject || transferSuggestion.context.ibDiploma !== values.ibDiploma || transferSuggestion.context.program !== (plannerStore.profile.program || "") || transferSuggestion.context.specialization !== (plannerStore.profile.specialization || ""))) {
    transferMessage("Look up a qualifying exam and score before saving. If your program changed, choose the score again to refresh the result."); return;
  }
  const suggestion = automatic ? transferSuggestion : null;
  const sameAward = editingTransfer && editingTransfer.source === values.source && editingTransfer.campus === values.campus &&
    editingTransfer.originalCourse === values.originalCourse.trim() && editingTransfer.credits === Number(values.credits) &&
    (editingTransfer.ubcEquivalent?.code || "") === values.ubcEquivalent.trim();
  const record = normalizedTransferCredit({ ...values, id: editingTransfer?.id, originalCourse: suggestion?.subject || values.originalCourse,
    examScore: transferIsExam() ? values.examScore || (sameAward ? editingTransfer.examScore : "") : values.otherScore,
    ubcEquivalent: suggestion ? suggestion.awards.find(award => award.kind === "course")?.code || "" : values.ubcEquivalent,
    awards: suggestion?.awards || (sameAward ? editingTransfer.awards : []), lookup: suggestion || (sameAward ? editingTransfer.lookup : null),
    recordedAt: editingTransfer?.recordedAt || isoNow(), assessedAt: values.status === "confirmed" ? editingTransfer?.assessedAt || isoNow() : null });
  if (!record) { transferMessage("Enter a credit source, course, campus, and a credit value from 0.5 to 60."); return; }
  if (plannerStore.transferCredits.some(existing => existing.id !== record.id && transferIdentity(existing) === transferIdentity(record))) { transferMessage("This exam or course already has a saved transfer-credit record. Edit that record to update it."); return; }
  const exactCodes = transferAwards(record).filter(award => award.kind === "course").map(award => award.code);
  const confirmedCodes = plannerStore.transferCredits.filter(other => other.id !== record.id && other.status === "confirmed" && other.campus === record.campus).flatMap(other => transferAwards(other).filter(award => award.kind === "course").map(award => award.code));
  const existingCodes = new Set([...confirmedCodes, ...plannerStore.completedCourses.filter(course => course.course.campus === record.campus && course.attempts.some(attempt => attempt.status === "completed")).map(course => course.course.canonicalCode)]);
  if (record.status === "confirmed" && exactCodes.some(code => [...equivalentCourseCodes(code)].some(candidate => existingCodes.has(candidate)))) { transferMessage("This award overlaps a completed course or confirmed transfer credit. Review those records or save as unconfirmed."); return; }
  const edited = Boolean(editingTransfer);
  if (edited) plannerStore.transferCredits = plannerStore.transferCredits.map(existing => existing.id === record.id ? record : existing);
  else plannerStore.transferCredits.push(record);
  resetTransferEdit();
  saveTransferUpdate(edited ? "Transfer-credit record updated." : "Transfer-credit record saved.");
});
function transferIdentity(record) {
  return JSON.stringify([record.campus, record.source, record.originalCourse.toLowerCase()]);
}
cancelTransferEdit.addEventListener("click", () => { resetTransferEdit(); transferActionStatus.textContent = "Edit cancelled."; });
document.querySelector("#transfer-bulk-form").addEventListener("submit", event => {
  event.preventDefault();
  const form = event.currentTarget, { campus, source, awards } = Object.fromEntries(new FormData(form));
  const status = document.querySelector("#transfer-bulk-status");
  const seen = new Set(plannerStore.transferCredits.map(transferIdentity)), records = [];
  const lines = awards.split(/\r?\n/).filter(line => line.trim());
  for (const [index, line] of lines.entries()) {
    const columns = line.split("\t"), [originalCourse, credits, ubcEquivalent = ""] = columns;
    const record = normalizedTransferCredit({ campus, source, originalCourse, credits, ubcEquivalent });
    if (!record || columns.length < 2 || columns.length > 3 || record.credits < .5 || !Number.isInteger(record.credits * 2) || seen.has(transferIdentity(record))) {
      status.textContent = `Check row ${index + 1} for invalid credits, missing information, or a duplicate award.`;
      return;
    }
    seen.add(transferIdentity(record));
    records.push(record);
  }
  if (!records.length || plannerStore.transferCredits.length + records.length > MAX_PLANNER_RECORDS) {
    status.textContent = "Enter awards within the planner’s record limit.";
    return;
  }
  plannerStore.transferCredits.push(...records);
  form.reset();
  saveTransferUpdate(`${records.length} transfer-credit records saved.`, status);
});
exportPlannerButton.addEventListener("click", exportPlannerData);
importPlannerButton.addEventListener("click", () => importPlannerFile.click());
restorePlannerBackupButton.addEventListener("click", restorePlannerBackup);
importPlannerFile.addEventListener("change", () => importPlannerData(importPlannerFile.files[0]));
