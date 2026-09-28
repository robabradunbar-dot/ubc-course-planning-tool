const days = ["Mon","Tue","Wed","Thu","Fri"], hourStart = 8, hourEnd = 18, slotsPerHour = 2;
const dayAliases = { m:"Mon", mon:"Mon", monday:"Mon", t:"Tue", tu:"Tue", tue:"Tue", tues:"Tue", tuesday:"Tue", w:"Wed", wed:"Wed", wednesday:"Wed", r:"Thu", th:"Thu", thu:"Thu", thur:"Thu", thurs:"Thu", thursday:"Thu", f:"Fri", fri:"Fri", friday:"Fri" };
const PLANNER_STORAGE_KEY = "ubc-course-finder-planner", PLANNER_RECOVERY_STORAGE_KEY = "ubc-course-finder-planner-recovery", PLANNER_DISK_STORAGE_ENDPOINT = "/api/schedule", PLANNER_SCHEMA_VERSION = 5, MAX_PLANNER_IMPORT_BYTES = 1_000_000, MAX_PLANNER_RECORDS = 1_000, MAX_SCHEDULE_PLANS = 4, VALID_TERMS = new Set(["s1", "s2", "t1", "t2"]), VALID_SCHEDULE_STATUSES = new Set(["reference", "needs-recheck", "confirmed"]), VALID_TRANSFER_STATUSES = new Set(["unconfirmed", "confirmed"]), VALID_TRANSFER_APPLICATIONS = new Set(["general", "program", "elective"]);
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
  const attempts = value.attempts.filter(attempt => attempt && typeof attempt === "object" && VALID_TERMS.has(attempt.period?.term) && Number.isInteger(Number(attempt.period?.sessionYear))).map(attempt => ({ id: typeof attempt.id === "string" ? attempt.id : entryId(), period: { sessionYear: Number(attempt.period.sessionYear), term: attempt.period.term }, status: attempt.status === "withdrawn" ? "withdrawn" : "completed", source: typeof attempt.source === "string" ? attempt.source : "user", sourceEntryId: typeof attempt.sourceEntryId === "string" ? attempt.sourceEntryId : null, recordedAt: typeof attempt.recordedAt === "string" ? attempt.recordedAt : isoNow() }));
  return attempts.length ? { id: typeof value.id === "string" ? value.id : entryId(), course: { canonicalCode, code, title: String(value.course.title), campus, sourceCourseId: typeof value.course.sourceCourseId === "string" ? value.course.sourceCourseId : null, credits: normalizedCredits(value.course.credits) }, attempts } : null;
}
function boundedText(value, length = 240) { return String(value || "").trim().slice(0, length); }
function normalizedTransferCredit(value) {
  if (!value || typeof value !== "object") return null;
  const credits = normalizedCredits(value.credits), application = VALID_TRANSFER_APPLICATIONS.has(value.application) ? value.application : "general", status = VALID_TRANSFER_STATUSES.has(value.status) ? value.status : "unconfirmed", campus = value.campus === "okanagan" ? "okanagan" : "vancouver";
  const source = boundedText(value.source, 80), originalCourse = boundedText(value.originalCourse, 120), equivalentCode = boundedText(value.ubcEquivalent || value.equivalentCode, 32), canonicalEquivalent = equivalentCode ? canonicalCourseCode(equivalentCode, campus) : "";
  if (!credits || !source || !originalCourse) return null;
  return { id: typeof value.id === "string" && value.id ? value.id.slice(0, 120) : entryId(), source, originalCourse, credits, application, status, campus, ubcEquivalent: canonicalEquivalent ? { code: equivalentCode, canonicalCode: canonicalEquivalent } : null, notes: boundedText(value.notes, 500), assessedAt: typeof value.assessedAt === "string" ? value.assessedAt : null, recordedAt: typeof value.recordedAt === "string" ? value.recordedAt : isoNow() };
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
  const validSelectedPeriod = Number.isInteger(selectedPeriod.sessionYear) && VALID_TERMS.has(selectedPeriod.term) ? selectedPeriod : fallback.calendar.selectedPeriod;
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
  return { program: String(value.program), specialization: String(value.specialization || ""), specializationName: String(value.specializationName || ""), campus: value.campus === "okanagan" ? "okanagan" : "vancouver", programLabel: String(value.programLabel || "Selected program"), requirementsUrl: String(value.requirementsUrl), transferCreditsUrl: String(value.transferCreditsUrl || "https://students.ubc.ca/enrolment/registration/transfer-credits/"), requiredCodes: [...new Set(value.requiredCodes.map(code => String(code || "").trim()).filter(Boolean))], exactNamedRequirements: value.exactNamedRequirements === true, electiveCreditRequirements: [...new Set((value.electiveCreditRequirements || []).map(Number).filter(value => Number.isFinite(value) && value >= 0))], programCreditRequirements: [...new Set((value.programCreditRequirements || []).map(Number).filter(value => Number.isFinite(value) && value >= 0))], electiveCredits: { completed: Math.max(0, Number(electiveCredits.completed) || 0), planned: Math.max(0, Number(electiveCredits.planned) || 0) }, programCredits: { completed: Math.max(0, Number(programCredits.completed) || 0), planned: Math.max(0, Number(programCredits.planned) || 0) }, ruleMetadata: { version: boundedText(metadata.version, 80) || "legacy", source: boundedText(metadata.source, 100) || "UBC Academic Calendar", sourceUrl: boundedText(metadata.sourceUrl, 500) || String(value.requirementsUrl), fetchedAt: typeof metadata.fetchedAt === "string" ? metadata.fetchedAt : (typeof value.fetchedAt === "string" ? value.fetchedAt : isoNow()), namedCourseConfidence: metadata.namedCourseConfidence === "exact" ? "exact" : "reference", programCreditConfidence: metadata.programCreditConfidence === "published" ? "published" : "not-extracted", electiveCreditConfidence: metadata.electiveCreditConfidence === "published" ? "published" : "not-extracted" }, fetchedAt: typeof value.fetchedAt === "string" ? value.fetchedAt : isoNow() };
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
function arrangeSidebarColumns() {
  const sidebar = document.querySelector(".sidebar"), selectedCard = details.closest(".detail-card"), scenarioCard = scheduleComparison.closest(".detail-card"), calendarCard = plannedCoursesPanel.closest(".detail-card"), transferCard = transferCreditsPanel.closest(".detail-card"), completedCard = completedCoursesPanel.closest(".detail-card"), degreeCard = degreeAuditPanel.closest(".detail-card"), readinessCard = registrationReadinessPanel.closest(".detail-card"), sourceCard = sidebar?.querySelector(".source-card");
  if (!sidebar || !selectedCard || !scenarioCard || !calendarCard || !transferCard || !completedCard || !degreeCard || !readinessCard || !sourceCard) return;
  const column = (...cards) => { const element = document.createElement("div"); element.className = "sidebar-column"; cards.forEach(card => element.append(card)); return element; };
  sidebar.replaceChildren(column(selectedCard, sourceCard), column(scenarioCard, readinessCard), column(calendarCard, transferCard), column(completedCard, degreeCard));
}
arrangeSidebarColumns();
let diskWriteQueue = Promise.resolve();
function persistPlannerStore(message = "Saved in this browser.") {
  plannerStore.updatedAt = isoNow();
  try {
    const snapshot = JSON.stringify(plannerStore);
    // Keep a second local snapshot so a partial or malformed primary write cannot
    // silently remove Plan B–D or the courses stored in any scenario.
    localStorage.setItem(PLANNER_RECOVERY_STORAGE_KEY, snapshot);
    localStorage.setItem(PLANNER_STORAGE_KEY, snapshot);
    if (calendarStorageStatus) calendarStorageStatus.textContent = "Saving to ubcschedule.json…";
    diskWriteQueue = diskWriteQueue.catch(() => undefined).then(async () => {
      const response = await fetch(PLANNER_DISK_STORAGE_ENDPOINT, { method: "PUT", headers: { "Content-Type": "application/json" }, body: snapshot });
      if (!response.ok) throw new Error("Could not save the local schedule file.");
      if (calendarStorageStatus) calendarStorageStatus.textContent = `${message} Saved to ubcschedule.json.`;
    }).catch(() => { if (calendarStorageStatus) calendarStorageStatus.textContent = "Could not save ubcschedule.json. Keep this local server running and try again."; });
  }
  catch { if (calendarStorageStatus) calendarStorageStatus.textContent = "Browser storage is unavailable; changes could not be queued for ubcschedule.json."; }
}
function exportPlannerData() {
  const exportedAt = isoNow(), data = { ...plannerStore, exportedAt };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), url = URL.createObjectURL(blob), download = document.createElement("a");
  download.href = url;
  download.download = `ubc-course-planning-tool-${exportedAt.slice(0, 10)}.json`;
  document.body.append(download);
  download.click();
  download.remove();
  URL.revokeObjectURL(url);
  if (calendarStorageStatus) calendarStorageStatus.textContent = "Planner data exported as JSON.";
}
async function restorePlannerBackup() {
  if (!window.confirm("Restore ubcschedulebackup.json? This replaces the currently loaded planner with the most recent saved backup.")) return;
  restorePlannerBackupButton.disabled = true;
  if (calendarStorageStatus) calendarStorageStatus.textContent = "Restoring ubcschedulebackup.json…";
  try {
    const response = await fetch("/api/schedule/restore-backup", { method: "POST" });
    if (!response.ok) throw new Error(await response.text());
    plannerStore = validatePlannerStore(await response.json());
    const snapshot = JSON.stringify(plannerStore);
    localStorage.setItem(PLANNER_RECOVERY_STORAGE_KEY, snapshot);
    localStorage.setItem(PLANNER_STORAGE_KEY, snapshot);
    renderPlannerStore();
    if (calendarStorageStatus) calendarStorageStatus.textContent = "Restored ubcschedulebackup.json.";
  } catch (error) { if (calendarStorageStatus) calendarStorageStatus.textContent = error.message || "Could not restore ubcschedulebackup.json."; }
  finally { restorePlannerBackupButton.disabled = false; }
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
  calendarYear.value = String(activeYear);
  calendarTerm.value = activeTerm;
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
    if (file.size > MAX_PLANNER_IMPORT_BYTES) throw new Error("That JSON file is too large. Imports are limited to 1 MB of planner data.");
    const raw = JSON.parse(await file.text());
    if (!importablePlannerStore(raw)) throw new Error("That file is not a valid UBC Course Planning Tool export.");
    const imported = validatePlannerStore(raw), importedPlanCount = Object.values(imported.calendar.plansByPeriod).flat().reduce((total, plan) => total + plan.entries.length, 0), summary = `${importedPlanCount} planned course${importedPlanCount === 1 ? "" : "s"} across saved plans and ${imported.completedCourses.length} completed course record${imported.completedCourses.length === 1 ? "" : "s"}`;
    if (!window.confirm(`Import ${summary}? This replaces the planner data currently stored in this browser.`)) return;
    applyImportedPlannerStore(raw);
  } catch (error) { if (calendarStorageStatus) calendarStorageStatus.textContent = error.message || "Could not import that JSON file."; }
  finally { importPlannerFile.value = ""; }
}
// Keep the approved 2027–28 plan selected when it is still a future planning year.
let activeYear = plannerStore.calendar.selectedPeriod.sessionYear, activeTerm = plannerStore.calendar.selectedPeriod.term;
for (let year = currentYear; year <= 2100; year++) {
  const option = document.createElement("option");
  option.value = year;
  option.textContent = `${year}${year === currentYear ? " (current year)" : ""}`;
  calendarYear.append(option);
}
calendarYear.value = String(activeYear);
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
  return [...groups.values()].filter(group => group.length > 1);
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
  schedulePlanSelect.innerHTML = plans.length ? plans.map(plan => `<option value="${plan.id}">${plan.name}${plan.id === active?.id ? " (active)" : ""}</option>`).join("") : '<option value="">No saved plans</option>';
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
  const defaultName = planName(plans.length);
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
  completedCoursesPanel.innerHTML = [...plannerStore.completedCourses].sort((left, right) => left.course.code.localeCompare(right.course.code)).map(record => `<div class="completed-course-record"><button class="completed-course-select" type="button" data-completed-course-id="${record.id}"><strong>${record.course.code}</strong><span>${record.course.title}</span><span>${record.attempts.map(attempt => periodLabel(attempt.period)).join(" · ")}</span></button><button class="remove-completed-course" type="button" data-completed-course-id="${record.id}">Remove record</button></div>`).join("");
  completedCoursesPanel.querySelectorAll(".completed-course-select").forEach(button => button.addEventListener("click", () => showCompletedCourseDetail(button.dataset.completedCourseId)));
  completedCoursesPanel.querySelectorAll(".remove-completed-course").forEach(button => button.addEventListener("click", () => removeCompletedCourse(button.dataset.completedCourseId)));
}
function renderTransferCredits() {
  if (!plannerStore.transferCredits.length) { transferCreditsPanel.innerHTML = "<p>No transfer-credit records have been saved.</p>"; return; }
  transferCreditsPanel.innerHTML = [...plannerStore.transferCredits].sort((left, right) => left.originalCourse.localeCompare(right.originalCourse)).map(record => {
    const equivalent = record.ubcEquivalent ? ` · UBC equivalent: ${record.ubcEquivalent.code}` : "", status = record.status === "confirmed" ? "Confirmed" : "Unconfirmed";
    return `<div class="transfer-credit-record"><strong>${record.originalCourse}</strong><span>${record.source} · ${record.credits} credits · ${record.application}</span><span>${status}${equivalent}</span><button class="remove-transfer-credit" type="button" data-transfer-credit-id="${record.id}">Remove credit</button></div>`;
  }).join("");
  transferCreditsPanel.querySelectorAll(".remove-transfer-credit").forEach(button => button.addEventListener("click", () => {
    plannerStore.transferCredits = plannerStore.transferCredits.filter(record => record.id !== button.dataset.transferCreditId);
    persistPlannerStore("Transfer-credit record removed."); renderTransferCredits(); renderDegreeAudit(); renderRegistrationReadiness();
  }));
}
function confirmedTransferCodeSet() {
  return new Set(plannerStore.transferCredits.filter(record => record.status === "confirmed" && record.ubcEquivalent?.canonicalCode).map(record => record.ubcEquivalent.canonicalCode));
}
function confirmedTransferCredits(application) {
  return plannerStore.transferCredits.filter(record => record.status === "confirmed" && record.application === application).reduce((total, record) => total + record.credits, 0);
}
function renderPlannedCourses() {
  const entries = [...allSelectedPlanEntries()].sort((left, right) => Number(left.period.sessionYear) - Number(right.period.sessionYear) || left.period.term.localeCompare(right.period.term) || left.course.code.localeCompare(right.course.code));
  if (!entries.length) { plannedCoursesPanel.innerHTML = "<p>No classes are currently in your calendar.</p>"; return; }
  plannedCoursesPanel.innerHTML = entries.map(entry => `<button class="planned-course-record" type="button" data-planned-course-id="${entry.id}"><strong>${entry.course.code}</strong><span>${entry.course.title}</span><span>${periodLabel(entry.period)}</span></button>`).join("");
  plannedCoursesPanel.querySelectorAll(".planned-course-record").forEach(button => button.addEventListener("click", () => selectPlannedCourse(button.dataset.plannedCourseId)));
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
function auditCodeSet(records, field) {
  return new Set([...records.map(record => canonicalCourseCode(record.course?.canonicalCode || record.course?.code, record.course?.campus)), ...confirmedTransferCodeSet()].filter(Boolean));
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
function creditTracker(title, target, values, dataset, transferCredits = 0) {
  const section = document.createElement("div"), heading = document.createElement("strong"), summary = document.createElement("p"), form = document.createElement("div");
  heading.textContent = title; summary.className = "degree-audit-summary"; form.className = "elective-credit-form";
  const applied = values.completed + transferCredits + values.planned, transferLabel = transferCredits ? ` Includes ${transferCredits} confirmed transfer credit${transferCredits === 1 ? "" : "s"}.` : "";
  summary.textContent = target === null ? `Other confirmed ${values.completed} + planned ${values.planned} credits.${transferLabel} The official total was not safely identified; review the official source.` : `Other confirmed ${values.completed} + planned ${values.planned} of ${target} credits.${transferLabel} ${Math.max(0, target - applied)} credit${Math.max(0, target - applied) === 1 ? "" : "s"} left after planned courses.`;
  [["completed", "Other confirmed credits", values.completed], ["planned", "Planned credits", values.planned]].forEach(([key, label, value]) => {
    const field = document.createElement("label"), input = document.createElement("input"); input.type = "number"; input.min = "0"; input.step = "0.5"; input.value = value; input.dataset[dataset] = key; field.append(`${label} `, input); form.append(field);
  });
  section.append(heading, summary, form); return section;
}
function renderDegreeAudit() {
  const audit = plannerStore.degreeAudit;
  if (!auditMatchesProfile(audit)) { auditMessage("Choose a campus, program, specialization, and year in Advanced Search, then run a course search to begin an audit."); return; }
  const completedCodes = auditCodeSet(plannerStore.completedCourses, "completed"), plannedCodes = auditCodeSet(allSelectedPlanEntries(), "planned"), totals = { fulfilled: 0, planned: 0, remaining: 0 };
  const fragment = document.createDocumentFragment(), summary = document.createElement("p");
  summary.className = "degree-audit-summary";
  audit.requiredCodes.forEach(code => { if (completedCodes.has(code)) totals.fulfilled++; else if (plannedCodes.has(code)) totals.planned++; else totals.remaining++; });
  summary.textContent = audit.exactNamedRequirements ? `${audit.programLabel}: ${totals.fulfilled} fulfilled, ${totals.planned} planned, and ${totals.remaining} named-course requirement${totals.remaining === 1 ? "" : "s"} remaining.` : `${audit.programLabel}: ${totals.fulfilled} completed and ${totals.planned} planned matches among ${audit.requiredCodes.length} published course references. Unmatched references need source review because they may be alternatives or choices.`;
  fragment.append(summary);
  const source = document.createElement("a"); source.href = audit.requirementsUrl; source.target = "_blank"; source.rel = "noreferrer"; source.textContent = "View official degree requirements ↗"; fragment.append(source);
  const detailsElement = document.createElement("details"), requirementSummary = document.createElement("summary"), list = document.createElement("div");
  detailsElement.className = "sections-collapse"; requirementSummary.textContent = `${audit.requiredCodes.length} named-course requirement${audit.requiredCodes.length === 1 ? "" : "s"}`; list.className = "degree-audit-list";
  audit.requiredCodes.forEach(code => {
    const row = document.createElement("div"), course = document.createElement("button"), status = document.createElement("span");
    const state = completedCodes.has(code) ? "fulfilled" : plannedCodes.has(code) ? "planned" : "remaining";
    course.type = "button"; course.className = "audit-course-search"; course.dataset.auditCourse = code; course.textContent = code.replace(/_[VO](?=\s)/, ""); status.className = `degree-audit-status ${state}`; status.textContent = state === "fulfilled" ? "Fulfilled" : state === "planned" ? "Planned" : audit.exactNamedRequirements ? "Remaining" : "Review source";
    row.className = "degree-audit-row"; row.append(course, status); list.append(row);
  });
  detailsElement.append(requirementSummary, list); fragment.append(detailsElement);
  const programTarget = audit.programCreditRequirements.length ? Math.max(...audit.programCreditRequirements) : null, electiveTarget = audit.electiveCreditRequirements.length ? Math.max(...audit.electiveCreditRequirements) : null;
  const confidence = document.createElement("p"); confidence.className = "audit-confidence";
  const namedConfidence = audit.ruleMetadata.namedCourseConfidence === "exact" ? "Exact named-course list" : "Published course references";
  confidence.textContent = `${namedConfidence} · rules ${audit.ruleMetadata.version} · refreshed ${new Date(audit.ruleMetadata.fetchedAt).toLocaleDateString()}.`;
  fragment.append(confidence);
  fragment.append(creditTracker("Program credits", programTarget, auditProgramCreditValues(audit), "programCredit", confirmedTransferCredits("program")));
  fragment.append(creditTracker("Elective credits", electiveTarget, auditElectiveValues(audit), "electiveCredit", confirmedTransferCredits("elective")));
  const transfer = document.createElement("p"); transfer.className = "degree-audit-note";
  const transferLink = document.createElement("a"); transferLink.href = audit.transferCreditsUrl; transferLink.target = "_blank"; transferLink.rel = "noreferrer"; transferLink.textContent = "Transfer-credit guidance ↗";
  transfer.append("Confirmed transfer records with a UBC equivalent can satisfy named-course checks. General transfer credit remains informational until you classify it. ", transferLink); fragment.append(transfer);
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
async function loadDegreeAudit() {
  const profile = plannerStore.profile;
  if (!profile.campus || !profile.program || !profile.specialization || profile.specialization === "undecided") { auditMessage("Choose a specific campus, program, and specialization in Advanced Search before running a degree audit."); return; }
  auditMessage("Loading published degree requirements…");
  try {
    const response = await fetch(`/api/degree-audit?${new URLSearchParams({ program: profile.program, specialization: profile.specialization, specializationName: profile.specializationName, campus: profile.campus })}`);
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json(), existingElectives = auditMatchesProfile() ? auditElectiveValues(plannerStore.degreeAudit) : { completed: 0, planned: 0 }, existingProgramCredits = auditMatchesProfile() ? auditProgramCreditValues(plannerStore.degreeAudit) : { completed: 0, planned: 0 };
    plannerStore.degreeAudit = normalizedDegreeAudit({ ...data, program: profile.program, specialization: profile.specialization, specializationName: profile.specializationName, campus: profile.campus, fetchedAt: isoNow(), electiveCredits: existingElectives, programCredits: existingProgramCredits });
    persistPlannerStore("Degree audit refreshed from published UBC requirements."); renderDegreeAudit();
  } catch { auditMessage("Published degree requirements could not load. Check the local server and try again."); }
}

let registrationDetailCache = new Map(), registrationReadinessLoading = false;
function registrationReadinessRow(container, status, title, message, source = "") {
  const item = document.createElement("div"), heading = document.createElement("strong"), body = document.createElement("span");
  item.className = `readiness-item ${status}`; heading.textContent = title; body.textContent = message; item.append(heading, body);
  if (source) { const link = document.createElement("a"); link.href = source; link.target = "_blank"; link.rel = "noreferrer"; link.textContent = "View published Calendar details ↗"; item.append(link); }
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
  summary.textContent = registrationReadinessLoading ? "Refreshing published Calendar requirements…" : "Checks compare saved records with public schedule and Calendar information. Workday remains the registration authority.";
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
    if (detail.prerequisite) registrationReadinessRow(list, prerequisiteMatches.length ? "ready" : "warning", `${entry.course.code}: prerequisite`, `${detail.prerequisite}${prerequisiteMatches.length ? ` Saved completed-course match: ${prerequisiteMatches.join(", ")}.` : " No listed prerequisite reference is in the saved completed record; alternatives, standing, or permission may apply."}`, detail.source);
    if (detail.corequisite) {
      const covered = detail.corequisiteCodes.filter(code => completed.has(code) || courseIsInSamePeriod(code, entry.period));
      registrationReadinessRow(list, covered.length || !detail.corequisiteCodes.length ? "ready" : "issue", `${entry.course.code}: corequisite`, `${detail.corequisite}${covered.length ? ` Saved same-term or completed match: ${covered.join(", ")}.` : " No saved same-term or completed match was found."}`, detail.source);
    }
    if (detail.restriction) registrationReadinessRow(list, "warning", `${entry.course.code}: program restriction`, `${detail.restriction} Confirm eligibility, standing, and any permission requirement in Workday.`, detail.source);
    if (detail.duplicateCredit) {
      const otherCredit = detail.duplicateCreditCodes.filter(code => code !== entry.course.canonicalCode && (completed.has(code) || allSelectedPlanEntries().some(item => item.id !== entry.id && item.course.canonicalCode === code)));
      registrationReadinessRow(list, otherCredit.length ? "issue" : "warning", `${entry.course.code}: published duplicate-credit rule`, `${detail.duplicateCredit}${otherCredit.length ? ` Saved possible duplicate: ${otherCredit.join(", ")}.` : " Review this rule in Workday before registering."}`, detail.source);
    }
  });
  const note = document.createElement("p"); note.className = "readiness-note"; note.textContent = "This planner cannot verify registration appointments, holds, capacity, final standing, permissions, or exceptions. Use Workday to make the final decision.";
  fragment.append(summary, list, note); registrationReadinessPanel.replaceChildren(fragment);
}
async function refreshRegistrationReadiness() {
  const grouped = new Map();
  allSelectedPlanEntries().forEach(entry => { const codes = grouped.get(entry.course.campus) || new Set(); codes.add(entry.course.canonicalCode); grouped.set(entry.course.campus, codes); });
  if (!grouped.size) { renderRegistrationReadiness(); return; }
  registrationReadinessLoading = true; refreshRegistrationReadinessButton.disabled = true; renderRegistrationReadiness();
  try {
    await Promise.all([...grouped].map(async ([campus, codes]) => {
      const params = new URLSearchParams({ campus }); [...codes].forEach(code => params.append("code", code));
      const response = await fetch(`/api/registration-readiness?${params}`);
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
  const start = toMinutes(component.start || "00:00"), end = toMinutes(component.end || "00:00"), componentDays = normalizeMeetingDays(component.days);
  if (!componentDays.length || !/^\d{2}:\d{2}$/.test(component.start || "") || !/^\d{2}:\d{2}$/.test(component.end || "")) return [];
  return activeCourses().filter(course => course.id !== entry.id && course.components.some(other => normalizeMeetingDays(other.days).some(day => componentDays.includes(day)) && /^\d{2}:\d{2}$/.test(other.start || "") && start < toMinutes(other.end) && end > toMinutes(other.start))).map(course => course.code);
}
function showDetail(course, component) {
  const conflicts = conflictingCourses(course.entry, component), warning = conflicts.length ? `<p class="calendar-conflict">Schedule conflict with ${[...new Set(conflicts)].join(", ")}.</p>` : "", plan = activePlanForPeriod(course.entry.period.sessionYear, course.entry.period.term);
  details.innerHTML = `<h2>${course.code}</h2><p>${course.title}</p><div class="detail-list"><div><span>Schedule plan</span><strong>${plan.name}</strong></div><div><span>Component</span><strong>${component.section} · ${component.type}</strong></div><div><span>Meeting</span><strong>${component.days.join(" / ") || "Not published"} ${component.start ? `· ${component.start}–${component.end}` : ""}</strong></div><div><span>Delivery</span><strong>${component.delivery || "In person"}</strong></div><div><span>Reference status</span><strong>${component.status} · ${course.entry.scheduleStatus}</strong></div></div>${warning}<button class="remove-course" type="button">Remove ${course.code} from ${plan.name}</button><button class="complete-course" type="button">Mark ${course.code} completed</button>`;
  details.querySelector(".remove-course").addEventListener("click", () => removeCourse(course));
  details.querySelector(".complete-course").addEventListener("click", () => markCourseCompleted(course));
}
function showCompletedCourseDetail(recordId) {
  const record = plannerStore.completedCourses.find(item => item.id === recordId);
  if (!record) return;
  details.innerHTML = `<h2>${record.course.code}</h2><p>${record.course.title}</p><div class="detail-list"><div><span>Academic record</span><strong>Previously taken class</strong></div><div><span>Completed in</span><strong>${record.attempts.map(attempt => periodLabel(attempt.period)).join(" · ")}</strong></div></div><button class="record-search" type="button">Bring up in search</button><button class="remove-record-detail" type="button">Remove from record</button>`;
  details.querySelector(".record-search").addEventListener("click", () => searchAuditCourse(record.course.code));
  details.querySelector(".remove-record-detail").addEventListener("click", () => removeCompletedCourse(record.id, true));
}
function selectPlannedCourse(entryId) {
  const entry = allSelectedPlanEntries().find(item => item.id === entryId);
  if (!entry) return;
  activeYear = entry.period.sessionYear;
  activeTerm = entry.period.term;
  calendarYear.value = String(activeYear);
  calendarTerm.value = activeTerm;
  plannerStore.calendar.selectedPeriod = { sessionYear: activeYear, term: activeTerm };
  persistPlannerStore(`${entry.course.code} selected from Classes in calendar.`);
  renderCalendar();
  showDetail(courseForEntry(entry), entry.selectedSections[0]);
}
function removeCourse(course) {
  activePlanForPeriod(course.entry.period.sessionYear, course.entry.period.term).entries = activePlanForPeriod(course.entry.period.sessionYear, course.entry.period.term).entries.filter(entry => entry.id !== course.id);
  persistPlannerStore();
  details.innerHTML = `<h2>${course.code} removed</h2><p>This course and all of its components were removed from ${calendarPeriodLabel()}.</p>`;
  renderCalendar();
}
function markCourseCompleted(course) {
  const entry = course.entry, existing = plannerStore.completedCourses.find(record => record.course.canonicalCode === entry.course.canonicalCode && record.course.campus === entry.course.campus), attempt = { id: entryId(), period: entry.period, status: "completed", source: "user", sourceEntryId: entry.id, recordedAt: isoNow() };
  if (existing) { if (!existing.attempts.some(item => item.sourceEntryId === entry.id)) existing.attempts.push(attempt); }
  else plannerStore.completedCourses.push({ id: entryId(), course: entry.course, attempts: [attempt] });
  activePlanForPeriod(entry.period.sessionYear, entry.period.term).entries = activePlanForPeriod(entry.period.sessionYear, entry.period.term).entries.filter(item => item.id !== entry.id);
  persistPlannerStore(`${course.code} was stored as completed in this browser.`);
  renderCompletedCourses();
  details.innerHTML = `<h2>${course.code} completed</h2><p>The selected lecture and discussion sections were saved as a completed course record and removed from this planning period.</p>`;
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
  const attempt = { id: entryId(), period: { sessionYear: activeYear, term: course.term || activeTerm }, status: "completed", source: "course-search", sourceEntryId: null, recordedAt: isoNow() };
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
  calendar.innerHTML = "";
  const corner = document.createElement("div"); corner.className = "day"; corner.setAttribute("role", "columnheader"); corner.textContent = "Time"; calendar.append(corner);
  days.forEach((day, index) => { const header = document.createElement("div"); header.className = "day"; header.setAttribute("role", "columnheader"); header.style.gridColumn = index + 2; header.textContent = day; calendar.append(header); const column = document.createElement("div"); column.className = "day-column"; column.setAttribute("role", "gridcell"); column.setAttribute("aria-label", `${day} calendar column`); column.style.gridColumn = index + 2; calendar.append(column); });
  for (let hour = hourStart; hour <= hourEnd; hour++) { const label = document.createElement("div"); label.className = "time"; label.setAttribute("role", "rowheader"); label.style.gridColumn = 1; label.style.gridRow = 2 + (hour - hourStart) * slotsPerHour; label.textContent = `${String(hour).padStart(2,"0")}:00`; calendar.append(label); }
  const unpublished = [], courses = activeCourses(), layouts = calendarEventLayouts(courses);
  courses.forEach(course => course.components.forEach(component => {
    const meetingDays = normalizeMeetingDays(component.days), hasScheduledTime = /^\d{2}:\d{2}$/.test(component.start || "") && /^\d{2}:\d{2}$/.test(component.end || "");
    if (!meetingDays.length || !hasScheduledTime) { unpublished.push(`${course.code} ${component.section} (${component.type})`); return; }
    meetingDays.forEach(day => {
      const layout = layouts.get(calendarEventKey(course, component, day)) || { index: 0, count: 1, conflict: false }, block = document.createElement("button");
      block.className = `event ${course.className}${layout.conflict ? " has-conflict" : ""}`;
      block.style.gridColumn = days.indexOf(day) + 2;
      block.style.gridRow = `${rowFor(component.start)} / ${rowFor(component.end)}`;
      block.style.setProperty("--overlap-index", layout.index);
      block.style.setProperty("--overlap-count", layout.count);
      block.setAttribute("role", "gridcell");
      block.setAttribute("aria-label", `${course.code}, ${component.section} ${component.type}, ${day}, ${component.start} to ${component.end}${layout.conflict ? ", scheduling conflict" : ""}`);
      block.innerHTML = `<strong>${course.code}</strong>${layout.conflict ? '<span class="conflict-badge" aria-hidden="true">⚠</span>' : ""}<span class="component">${component.section} · ${component.type}</span>`;
      block.title = `${course.code}: ${component.type}, ${component.start}–${component.end}${layout.conflict ? " — scheduling conflict" : ""}`;
      block.addEventListener("click", () => showDetail(course, {...component, days: meetingDays}));
      calendar.append(block);
    });
  }));
  if (!courses.length) unscheduled.textContent = `No courses have been added to ${calendarPeriodLabel()} yet.`;
  else unscheduled.textContent = unpublished.length ? `Time not yet published: ${unpublished.join(", ")}.` : "All displayed components have a scheduled time.";
  termLabel.textContent = calendarPeriodLabel();
  renderScenarioControls();
  renderPlannedCourses();
  renderRegistrationReadiness();
}
function changeCalendarPeriod() {
  activeYear = Number(calendarYear.value);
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
  if (event.key !== PLANNER_STORAGE_KEY || !event.newValue) return;
  try { const incoming = validatePlannerStore(JSON.parse(event.newValue)); if (incoming.updatedAt >= plannerStore.updatedAt) { plannerStore = incoming; activeYear = incoming.calendar.selectedPeriod.sessionYear; activeTerm = incoming.calendar.selectedPeriod.term; calendarYear.value = String(activeYear); calendarTerm.value = activeTerm; resetDetails(); renderCalendar(); renderCompletedCourses(); renderTransferCredits(); renderDegreeAudit(); if (calendarStorageStatus) calendarStorageStatus.textContent = "Updated from another open tab."; } }
  catch { /* Ignore malformed changes from another tab. */ }
});

const searchForm = document.querySelector("#course-search"), searchInput = document.querySelector("#search-query"), searchTerm = document.querySelector("#search-term"), searchProgram = document.querySelector("#search-program"), searchSpecialization = document.querySelector("#search-specialization"), searchYear = document.querySelector("#search-year"), searchScope = document.querySelector("#search-scope"), searchCampus = document.querySelector("#search-campus"), searchDelivery = document.querySelector("#search-delivery"), advancedToggle = document.querySelector("#advanced-toggle"), advancedOptions = document.querySelector("#advanced-options"), searchSummary = document.querySelector("#search-summary"), searchPagination = document.querySelector("#search-pagination"), searchResults = document.querySelector("#search-results");
let advancedOpen = false;
function setAdvanced(open) { advancedOpen = open; advancedOptions.hidden = !open; advancedToggle.setAttribute("aria-expanded", String(open)); advancedToggle.textContent = open ? "Hide advanced search" : "Advanced search"; searchCampus.required = open; searchProgram.required = open; searchYear.required = open; searchSpecialization.required = open && !searchSpecialization.disabled; }
function searchAuditCourse(code) {
  searchInput.value = displayCourseCode(code);
  setAdvanced(false);
  searchForm.scrollIntoView({ behavior: "smooth", block: "start" });
  searchForm.requestSubmit();
}
function inferTerm(query) { if (/term\s*2|winter\s*2|january|spring/i.test(query)) return "t2"; if (/term\s*1|winter\s*1|september|fall/i.test(query)) return "t1"; return "auto"; }
function extractSearchTerms(query) { return query.replace(/term\s*[12]|winter\s*[12]|in[ -]?person|no\s+(online|hybrid)|online|hybrid|open|available|please|find|course|courses/gi, " ").replace(/[,:;]/g, " ").replace(/\s+/g, " ").trim(); }
function secondsToTime(value) { if (value === null || value === undefined || value === "") return "time not published"; if (/^\d{1,2}:\d{2}$/.test(String(value))) return String(value).padStart(5, "0"); const minutes = Number(value) / 60; return `${String(Math.floor(minutes / 60)).padStart(2,"0")}:${String(minutes % 60).padStart(2,"0")}`; }
const addDialog = document.querySelector("#add-course-dialog"), addCourseForm = document.querySelector("#add-course-form"), addCourseVersion = document.querySelector("#add-course-version"), addCourseSection = document.querySelector("#add-course-section"), addCourseSectionLabel = document.querySelector("#add-course-section-label"), addCourseDiscussion = document.querySelector("#add-course-discussion"), addCourseDiscussionLabel = document.querySelector("#add-course-discussion-label"), addCourseYear = document.querySelector("#add-course-year"), addCourseTerm = document.querySelector("#add-course-term"), addCoursePlan = document.querySelector("#add-course-plan"), addCourseTitle = document.querySelector("#add-course-title"), addCourseDescription = document.querySelector("#add-course-description"), addCourseAvailabilityNote = document.querySelector("#add-course-availability-note"), addCourseSubmit = addCourseForm.querySelector(".confirm-add"), conflictDialog = document.querySelector("#conflict-dialog"), conflictDialogDescription = document.querySelector("#conflict-dialog-description"), conflictChoices = document.querySelector("#conflict-choices"), solveLaterButton = document.querySelector("#solve-later"), solveNowButton = document.querySelector("#solve-now"), applyConflictResolutionButton = document.querySelector("#apply-conflict-resolution");
let addCourseVariants = [];
let activeConflictGroups = [];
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
  const available = isNearestPlanningPeriod() ? course.sections.filter(section => /\bopen\b/i.test(section.status)) : course.sections;
  return available;
}
function sectionChoices(course) {
  const available = selectableSections(course), lectures = available.filter(section => /lecture/i.test(section.component)), discussions = available.filter(section => /discussion/i.test(section.component));
  const courseHasDiscussion = course.sections.some(section => /discussion/i.test(section.component));
  return { primary: lectures.length ? lectures : available.filter(section => !/discussion/i.test(section.component)), discussions, requiresDiscussion: courseHasDiscussion };
}
function sectionsOverlap(first, second) {
  const firstStart = secondsToTime(first.start), firstEnd = secondsToTime(first.end), secondStart = secondsToTime(second.start), secondEnd = secondsToTime(second.end);
  return normalizeMeetingDays(first.days).some(day => normalizeMeetingDays(second.days).includes(day)) && /^\d{2}:\d{2}$/.test(firstStart) && /^\d{2}:\d{2}$/.test(firstEnd) && /^\d{2}:\d{2}$/.test(secondStart) && /^\d{2}:\d{2}$/.test(secondEnd) && toMinutes(firstStart) < toMinutes(secondEnd) && toMinutes(firstEnd) > toMinutes(secondStart);
}
function conflictEntryLabel(entry) {
  return `${entry.course.code} — ${entry.course.title}`;
}
function renderConflictChoices() {
  conflictChoices.innerHTML = activeConflictGroups.map((group, index) => `<label class="conflict-choice">${periodLabel(group[0].period)}: choose the course to keep in this overlapping time block<select data-conflict-group="${index}">${group.map(entry => `<option value="${entry.id}">${conflictEntryLabel(entry)}</option>`).join("")}</select></label>`).join("");
}
function openConflictDialog(source) {
  activeConflictGroups = calendarConflictGroups();
  if (!activeConflictGroups.length) return;
  const groupCount = activeConflictGroups.length;
  conflictDialogDescription.textContent = source === "import" ? `Your import contains ${groupCount} scheduling conflict${groupCount === 1 ? "" : "s"}. Choose which course to keep in each conflicting time block now, or keep the import and resolve it later.` : `This class creates ${groupCount} scheduling conflict${groupCount === 1 ? "" : "s"}. Choose which course to keep in each conflicting time block now, or keep both and resolve it later.`;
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
  applyConflictResolutionButton.hidden = false;
}
function applyConflictResolution() {
  const selectedIds = new Set([...conflictChoices.querySelectorAll("select[data-conflict-group]")].map(select => select.value)), removeIds = new Set();
  activeConflictGroups.forEach(group => group.forEach(entry => { if (!selectedIds.has(entry.id)) removeIds.add(entry.id); }));
  activePlanForPeriod().entries = activePlanForPeriod().entries.filter(entry => !removeIds.has(entry.id));
  activeConflictGroups = [];
  persistPlannerStore("Scheduling conflicts resolved; unselected courses were removed.");
  resetDetails();
  renderCalendar();
  conflictDialog.close();
}
function courseCanBeScheduled(course) {
  const choices = sectionChoices(course);
  return choices.primary.length > 0 && (!choices.requiresDiscussion || choices.primary.some(primary => choices.discussions.some(discussion => !sectionsOverlap(primary, discussion))));
}
function selectedAddComponents(course) {
  if (!addCourseSection.value || (!addCourseDiscussionLabel.hidden && !addCourseDiscussion.value)) return [];
  const sectionIndex = Number(addCourseSection.value), discussionIndex = Number(addCourseDiscussion.value), primary = course.sections[sectionIndex], discussion = addCourseDiscussionLabel.hidden ? null : course.sections[discussionIndex];
  return primary && (!discussion || !sectionsOverlap(primary, discussion)) ? [primary, discussion].filter(Boolean) : [];
}
function updateAddCourseSubmit() {
  addCourseSubmit.disabled = !addCourseSection.value || (!addCourseDiscussionLabel.hidden && !addCourseDiscussion.value);
}
function populateAddDiscussions(course, choices = sectionChoices(course)) {
  const primary = addCourseSection.value ? course.sections[Number(addCourseSection.value)] : null, discussions = primary ? choices.discussions.filter(discussion => !sectionsOverlap(primary, discussion)) : choices.discussions;
  addCourseDiscussion.innerHTML = `<option value="" selected disabled>Choose discussion section</option>${discussions.map(section => `<option value="${course.sections.indexOf(section)}">${sectionLabel(section)}</option>`).join("")}`;
  addCourseDiscussion.disabled = !discussions.length;
}
function populateAddSections() {
  const course = addCourseVariants[Number(addCourseVersion.value)];
  const choices = sectionChoices(course), primaryLabel = choices.primary.some(section => /lecture/i.test(section.component)) ? "Choose lecture section" : "Choose time and section";
  addCourseSectionLabel.firstChild.textContent = `${primaryLabel.replace("Choose ", "")} `;
  addCourseSection.innerHTML = `<option value="" selected disabled>${primaryLabel}</option>${choices.primary.map(section => `<option value="${course.sections.indexOf(section)}">${sectionLabel(section)}</option>`).join("")}`;
  addCourseSection.disabled = !choices.primary.length;
  addCourseDiscussionLabel.hidden = !choices.requiresDiscussion;
  addCourseDiscussion.required = choices.requiresDiscussion;
  if (choices.requiresDiscussion) populateAddDiscussions(course, choices);
  else { addCourseDiscussion.innerHTML = ""; addCourseDiscussion.disabled = true; }
  updateAddCourseSubmit();
}
function refreshAddOptions(preferredCourse) {
  const variants = addCourseVariants.filter(courseCanBeScheduled);
  const previousCourse = preferredCourse || addCourseVariants[Number(addCourseVersion.value)];
  addCourseVersion.innerHTML = variants.map(course => `<option value="${addCourseVariants.indexOf(course)}">${offeringLabel(course)}</option>`).join("");
  addCourseVersion.disabled = !variants.length;
  if (variants.length) addCourseVersion.value = String(addCourseVariants.indexOf(variants.includes(previousCourse) ? previousCourse : variants[0]));
  addCourseAvailabilityNote.textContent = `${isNearestPlanningPeriod() ? "Only currently Open sections are shown for the nearest term." : "Future planning shows all published sections, including closed and waitlisted options. Confirm future availability in Workday before registering."} Scheduling conflicts can be added and will be flagged for resolution.`;
  if (variants.length) populateAddSections();
  else { addCourseSection.innerHTML = "<option>No eligible lecture/discussion combination</option>"; addCourseSection.disabled = true; addCourseDiscussionLabel.hidden = true; addCourseSubmit.disabled = true; }
  populateAddPlans();
}
function populateAddPlans() {
  const year = Number(addCourseYear.value), term = addCourseTerm.value, plans = plansForPeriod(year, term, true);
  if (!plans.length) { const plan = planRecord([], 0); plans.push(plan); plannerStore.calendar.activePlanIds[periodKey(year, term)] = plan.id; }
  const activeId = activePlanForPeriod(year, term)?.id;
  addCoursePlan.innerHTML = plans.map(plan => `<option value="${plan.id}">${plan.name}${plan.id === activeId ? " (active)" : ""}</option>`).join("");
  if (activeId) addCoursePlan.value = activeId;
}
function openAddCourseDialog(course, courses) {
  addCourseVariants = courses.filter(item => item.code === course.code && item.title === course.title);
  addCourseTitle.textContent = `Add ${displayCourseCode(course.code)} to calendar`;
  addCourseDescription.textContent = addCourseVariants.length > 1 ? "Choose the available course offering, time, and planning period." : "Choose a time and planning period.";
  addCourseVersion.innerHTML = addCourseVariants.map((variant, index) => `<option value="${index}">${offeringLabel(variant)}</option>`).join("");
  addCourseYear.innerHTML = calendarYear.innerHTML;
  addCourseYear.value = String(activeYear);
  addCourseTerm.value = activeTerm;
  refreshAddOptions(course);
  addDialog.showModal();
}
function addCourseToSchedule(event) {
  event.preventDefault();
  const course = addCourseVariants[Number(addCourseVersion.value)], selectedSections = selectedAddComponents(course);
  if (!selectedSections.length || !courseCanBeScheduled(course)) return;
  const year = Number(addCourseYear.value), term = addCourseTerm.value, plan = plansForPeriod(year, term, true).find(candidate => candidate.id === addCoursePlan.value) || activePlanForPeriod(year, term);
  const components = selectedSections.map(section => ({ section: section.section, type: section.component, days: normalizeMeetingDays(section.days), start: secondsToTime(section.start), end: secondsToTime(section.end), status: section.status, delivery: section.delivery }));
  const campus = String(course.campus || "Vancouver").toLowerCase().includes("okanagan") ? "okanagan" : "vancouver", canonicalCode = canonicalCourseCode(course.code, campus);
  let entry = plan.entries.find(item => item.course.canonicalCode === canonicalCode && item.course.campus === campus);
  const isDuplicate = entry && components.every(component => entry.selectedSections.some(part => part.section === component.section && part.type === component.type));
  if (!entry) {
    entry = { id: entryId(), period: { sessionYear: year, term }, course: { canonicalCode, code: displayCourseCode(course.code), title: course.title, campus, sourceCourseId: course.id || null, credits: normalizedCredits(course.credits) }, selectedSections: components, sourceFetchedAt: isoNow(), scheduleStatus: "reference", origin: "user-added", createdAt: isoNow() };
    plan.entries.push(entry);
  } else if (!isDuplicate) {
    components.forEach(component => { if (!entry.selectedSections.some(part => part.section === component.section && part.type === component.type)) entry.selectedSections.push(component); });
    entry.sourceFetchedAt = isoNow();
  }
  plannerStore.calendar.activePlanIds[periodKey(year, term)] = plan.id;
  activeYear = year; activeTerm = term; calendarYear.value = String(year); calendarTerm.value = term;
  plannerStore.calendar.selectedPeriod = { sessionYear: year, term };
  persistPlannerStore();
  addDialog.close();
  renderCalendar();
  if (calendarConflictGroups().some(group => group.some(item => item.id === entry.id))) openConflictDialog("add");
  else showDetail(courseForEntry(entry), components[0]);
}
addCourseVersion.addEventListener("change", populateAddSections);
addCourseSection.addEventListener("change", () => { populateAddDiscussions(addCourseVariants[Number(addCourseVersion.value)]); updateAddCourseSubmit(); });
addCourseDiscussion.addEventListener("change", updateAddCourseSubmit);
addCourseYear.addEventListener("change", () => refreshAddOptions());
addCourseTerm.addEventListener("change", () => refreshAddOptions());
addCourseForm.addEventListener("submit", addCourseToSchedule);
document.querySelector("#cancel-add-course").addEventListener("click", () => addDialog.close());
solveLaterButton.addEventListener("click", () => { activeConflictGroups = []; conflictDialog.close(); });
solveNowButton.addEventListener("click", solveConflictsNow);
applyConflictResolutionButton.addEventListener("click", applyConflictResolution);
const RESULTS_PER_PAGE = 9, PAGE_NUMBER_WINDOW = 5;
let pagedResults = [], resultPage = 1, resultPageCount = 1, resultHeading = "", activeSearchRequest = null;
function sectionMarkup(section) {
  return `<div class="result-section"><strong>${section.section} · ${section.component}</strong><br>${section.delivery} · ${section.status}<br>${section.days.join("/") || "No days listed"} · ${secondsToTime(section.start)}–${secondsToTime(section.end)}</div>`;
}
function courseCards(courses) {
  return courses.map((course, index) => {
    const sections = course.sections;
    const collapsedSections = sections.length ? `<details class="sections-collapse"><summary>${sections.length} meeting option${sections.length === 1 ? "" : "s"}</summary>${sections.map(sectionMarkup).join("")}</details>` : "<div class=\"result-section\">No visible sections for this term.</div>";
    const descriptionControl = course.description ? `<button class="course-description-toggle" type="button" aria-expanded="false" aria-controls="course-description-${index}" data-description-index="${index}">View course description</button><p id="course-description-${index}" class="course-description" hidden>${course.description}</p>` : "";
    const taken = Boolean(searchCourseTakenRecord(course)), addAction = taken ? "" : `<button class="add-course" type="button" data-course-index="${index}">Add class</button>`, takenAction = taken ? `<button class="mark-course-taken is-taken" type="button" data-course-index="${index}" aria-label="${course.code} is in Previously Taken Classes; click to remove it" title="Remove from Previously Taken Classes">✓</button>` : `<button class="mark-course-taken" type="button" data-course-index="${index}">Class taken already</button>`;
    return `<article class="result-card"><h3>${course.code}</h3><p>${course.title}${course.term ? ` · Winter Term ${course.term === "t1" ? "1" : "2"}` : ""}${course.campus ? ` · ${course.campus}` : ""}${course.catalogFallback ? " · Catalog match outside selected field" : ""}</p>${descriptionControl}${collapsedSections}<div class="result-card-actions">${addAction}${takenAction}</div></article>`;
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
  searchPagination.innerHTML = resultPageCount <= 1 ? "" : `<span>Page</span><button type="button" aria-label="Previous page" data-direction="previous" ${resultPage === 1 ? "disabled" : ""}>←</button>${displayedPages.map(page => `<button type="button" class="${resultPage === page ? "active" : ""}" aria-label="Page ${page}" aria-current="${resultPage === page ? "page" : "false"}" data-page="${page}">${page}</button>`).join("")}<button type="button" aria-label="Next page" data-direction="next" ${resultPage === resultPageCount ? "disabled" : ""}>→</button>`;
  searchPagination.querySelectorAll("button[data-page]").forEach(button => button.addEventListener("click", () => loadSearchPage(Number(button.dataset.page))));
  searchPagination.querySelectorAll("button[data-direction]").forEach(button => button.addEventListener("click", () => loadSearchPage(resultPage + (button.dataset.direction === "previous" ? -1 : 1))));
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
  resultPage = page;
  resultPageCount = courses.length ? pageCount : closeCourses.length ? 1 : 0;
  resultHeading = courses.length ? "" : closeCourses.length ? '<h3 class="close-match-heading" style="grid-column:1 / -1;color:#000;font-size:1.15rem;font-weight:800;margin:2px 0 0;">No courses matched your exact search, but these are close.</h3>' : "";
  if (pagedResults.length) { renderResultPage(); return; }
  searchPagination.hidden = true; searchPagination.innerHTML = "";
  searchResults.innerHTML = "<p class=\"empty-result\">No matching courses were returned. Try a course title, subject, or a shorter phrase.</p>";
}
function updateSearchSummary(data) {
  const fallbackNote = data.courses.some(course => course.catalogFallback) ? " No matching course was offered in the selected field, so catalog matches are shown." : "";
  const yearLabel = data.year ? `, Year ${data.year}` : "";
  const total = data.total ?? data.courses.length;
  const showing = total ? ` Showing page ${data.page} of ${data.pageCount}.` : "";
  searchSummary.innerHTML = `${total} ${data.scopeLabel.toLowerCase()} ${data.deliveryLabel.toLowerCase()} result(s) at UBC ${data.campusLabel} for ${data.programLabel}${yearLabel}${data.term === "auto" ? ", both winter terms" : ""}.${showing}${fallbackNote} <a href="${data.requirementsUrl}" target="_blank" rel="noreferrer">View the official source ↗</a>`;
}
async function loadSearchPage(page) {
  const request = activeSearchRequest;
  if (!request || page < 1 || page > resultPageCount && resultPageCount) return;
  const submitButton = searchForm.querySelector("button[type=submit]");
  const pagingButtons = [...searchPagination.querySelectorAll("button")];
  submitButton.disabled = true; pagingButtons.forEach(button => button.disabled = true);
  try {
    const response = await fetch(`/api/search?${new URLSearchParams({...request, page: String(page)})}`);
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    if (request !== activeSearchRequest) return;
    renderSearch(data.courses, data.closeCourses, data.page, data.pageCount);
    updateSearchSummary(data);
  }
  catch (error) {
    searchResults.innerHTML = "<p class=\"empty-result\">The live search could not load. Confirm the local server is running and try again.</p>";
    searchSummary.textContent = "Live search unavailable; the preloaded schedule still works.";
  }
  finally { submitButton.disabled = false; }
}
function resetSpecialization() { searchSpecialization.innerHTML = '<option value="" selected disabled>Choose program or specialization</option>'; searchSpecialization.hidden = true; searchSpecialization.disabled = true; searchSpecialization.required = false; }
function resetProgram(message = "Choose campus first") { searchProgram.innerHTML = `<option value="" selected disabled>${message}</option>`; searchProgram.disabled = true; resetSpecialization(); }
function resetSearchInterface() {
  activeSearchRequest = null;
  pagedResults = []; resultPage = 1; resultPageCount = 1; resultHeading = "";
  searchForm.reset();
  searchInput.value = "";
  searchCampus.value = "";
  searchYear.value = "";
  searchScope.value = "required";
  searchDelivery.value = "in-person";
  searchTerm.value = "auto";
  resetProgram();
  setAdvanced(false);
  searchResults.innerHTML = "";
  searchPagination.hidden = true; searchPagination.innerHTML = "";
  searchSummary.textContent = "Search the public catalog across both campuses. Open Advanced Search to filter by program, year, campus, delivery mode, or term.";
}
function clearAllHistoryAndCalendar() {
  plannerStore = defaultPlannerStore();
  plannerStore.calendar.plansByPeriod = {};
  plannerStore.calendar.activePlanIds = {};
  plannerStore.completedCourses = [];
  plannerStore.transferCredits = [];
  plannerStore.degreeAudit = null;
  activeYear = plannerStore.calendar.selectedPeriod.sessionYear;
  activeTerm = plannerStore.calendar.selectedPeriod.term;
  calendarYear.value = String(activeYear);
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
async function loadFaculties(campus) {
  resetProgram("Loading campus faculties and schools…");
  try { const response = await fetch(`/api/faculties?${new URLSearchParams({ campus })}`); if (!response.ok) throw new Error(); const faculties = await response.json(); searchProgram.innerHTML = '<option value="" selected disabled>Choose faculty or school</option>'; faculties.forEach(faculty => { const option = document.createElement("option"); option.value = `faculty:${faculty}`; option.textContent = faculty; searchProgram.append(option); }); searchProgram.disabled = false; searchSummary.textContent = "Choose a faculty or school offered at your selected campus."; }
  catch { resetProgram("Could not load campus faculties"); searchSummary.textContent = "Could not load the official campus faculty list. Check the local server and try again."; }
}
searchCampus.addEventListener("change", () => loadFaculties(searchCampus.value));
searchProgram.addEventListener("change", async () => {
  resetSpecialization();
  if (!searchCampus.value || !searchProgram.value.startsWith("faculty:")) return;
  const faculty = searchProgram.value.slice("faculty:".length);
  searchSpecialization.hidden = false; searchSpecialization.disabled = false; searchSpecialization.required = advancedOpen; searchSummary.textContent = "Loading official UBC Academic Calendar specializations…";
  try { const response = await fetch(`/api/programs?${new URLSearchParams({ faculty, campus: searchCampus.value })}`); if (!response.ok) throw new Error(); const programs = await response.json(); searchSpecialization.innerHTML = '<option value="" selected disabled>Choose program or specialization</option><option value="undecided">Undecided — faculty-level search</option>' + programs.map(program => `<option value="${program.url}">${program.name}</option>`).join(""); searchSummary.textContent = "Choose a specialization (or Undecided), year, and course request."; }
  catch { resetSpecialization(); searchSummary.textContent = "Could not load the official specialization list. Check the local server and try again."; }
});
advancedToggle.addEventListener("click", () => setAdvanced(!advancedOpen));
searchForm.addEventListener("submit", async event => {
  event.preventDefault(); if (advancedOpen && (!searchCampus.value || !searchProgram.value || !searchYear.value || (searchSpecialization.required && !searchSpecialization.value))) { searchSummary.textContent = "Choose campus, faculty/program, specialization when applicable, and year before searching."; return; } const request = searchInput.value.trim(); const query = extractSearchTerms(request) || request; const term = advancedOpen ? (searchTerm.value === "auto" ? inferTerm(request) : searchTerm.value) : "auto"; const button = searchForm.querySelector("button[type=submit]");
  if (advancedOpen) { plannerStore.profile = { program: searchProgram.value, specialization: searchSpecialization.value, specializationName: searchSpecialization.selectedOptions[0]?.textContent || "", campus: searchCampus.value, programYear: searchYear.value }; if (!auditMatchesProfile()) plannerStore.degreeAudit = null; plannerStore.preferences = { ...plannerStore.preferences, campus: searchCampus.value, deliveryMode: searchDelivery.value }; persistPlannerStore(); renderDegreeAudit(); }
  searchSummary.textContent = advancedOpen ? `Searching ${searchCampus.options[searchCampus.selectedIndex].text} for ${term === "auto" ? "both winter terms" : `Winter Term ${term === "t1" ? "1" : "2"}`}…` : "Searching the public catalog across both campuses and winter terms…"; searchPagination.hidden = true; searchPagination.innerHTML = ""; searchResults.innerHTML = "";
  activeSearchRequest = { query, term, program: searchProgram.value, specialization: searchSpecialization.value, specializationName: searchSpecialization.selectedOptions[0]?.textContent || "", year: searchYear.value, scope: searchScope.value, campus: searchCampus.value, delivery: searchDelivery.value, advanced: advancedOpen ? "1" : "0" };
  resultPageCount = 0;
  await loadSearchPage(1);
  if (advancedOpen) loadDegreeAudit();
});
function renderPlannerStore() {
  activeYear = plannerStore.calendar.selectedPeriod.sessionYear;
  activeTerm = plannerStore.calendar.selectedPeriod.term;
  calendarYear.value = String(activeYear);
  calendarTerm.value = activeTerm;
  resetDetails();
  renderCompletedCourses();
  renderTransferCredits();
  renderDegreeAudit();
  renderCalendar();
}
async function hydratePlannerFromDisk() {
  try {
    const response = await fetch(PLANNER_DISK_STORAGE_ENDPOINT, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load the local schedule file.");
    plannerStore = validatePlannerStore(await response.json());
    renderPlannerStore();
    if (calendarStorageStatus) calendarStorageStatus.textContent = response.headers.get("X-UBC-Schedule-Source") === "backup" ? "Loaded ubcschedulebackup.json because ubcschedule.json could not be read." : "Loaded ubcschedule.json.";
  }
  catch {
    renderPlannerStore();
    if (calendarStorageStatus) calendarStorageStatus.textContent = "Could not load ubcschedule.json. Start the local server and reload to restore saved data.";
  }
}
setAdvanced(false);
hydratePlannerFromDisk();
refreshDegreeAuditButton.addEventListener("click", loadDegreeAudit);
refreshRegistrationReadinessButton.addEventListener("click", refreshRegistrationReadiness);
clearPlannerButton.addEventListener("click", () => clearPlannerDialog.showModal());
cancelClearPlannerButton.addEventListener("click", () => clearPlannerDialog.close());
confirmClearPlannerButton.addEventListener("click", clearAllHistoryAndCalendar);
cancelRemoveTakenButton.addEventListener("click", () => { pendingTakenCourse = null; removeTakenDialog.close(); });
confirmRemoveTakenButton.addEventListener("click", removeSearchCourseFromHistory);
transferCreditForm.addEventListener("submit", event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(transferCreditForm));
  const record = normalizedTransferCredit({ ...values, campus: plannerStore.profile.campus || "vancouver", recordedAt: isoNow(), assessedAt: values.status === "confirmed" ? isoNow() : null });
  if (!record) { calendarStorageStatus.textContent = "Enter a credit source, original course or credential, and a credit value from 0.5 to 60."; return; }
  plannerStore.transferCredits.push(record);
  persistPlannerStore("Transfer-credit record saved in this browser.");
  transferCreditForm.reset(); renderTransferCredits(); renderDegreeAudit(); renderRegistrationReadiness();
});
exportPlannerButton.addEventListener("click", exportPlannerData);
importPlannerButton.addEventListener("click", () => importPlannerFile.click());
restorePlannerBackupButton.addEventListener("click", restorePlannerBackup);
importPlannerFile.addEventListener("change", () => importPlannerData(importPlannerFile.files[0]));
