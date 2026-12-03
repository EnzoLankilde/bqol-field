/* BQOL Field - the offline service, installation and parts reports for the iPad.
   One file, no framework, no build step. It reads a field pack made on the
   platform and writes a report data file the platform imports. Every form
   field name comes from the pack; none is ever put together here, so the
   platform stays the one place that decides what a field is called. */
"use strict";

(function () {
    const PACK_KEY = "bqolField.pack";
    const REPORTS_KEY = "bqolField.reports";
    // Set the first time an app with the checklist rule opens on this iPad.
    const RULE_KEY = "bqolField.checklistRule";
    const PACK_FORMAT = "bqol-field-pack";
    const REPORT_FORMAT = "bqol-field-report";
    const FORMAT_VERSION = 1;
    const UNPLANNED = "unplanned";
    const REVIEW_SECTION = "review";
    const TEXT_ANSWER = "text";
    // The key a checklist's "reports covered" message is kept under; not a pack field.
    const REPORTS_ERROR = "report_ids";
    const ACTIVITY_SECTION = "activity";
    const DASH = "—";
    const BASE_KEYS = ["event_id", "event_date", "event_type", "cycle_visit",
        "performed_by", "assembly_order", "notes"];
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    /* How the installation header reads: the platform's labels, hints and
       required marks, word for word. The names themselves come from the pack's
       `header_fields`; one the app does not know still gets a plain input. */
    const INSTALL_HEADER = {
        installed_on: { label: "Installation date", required: true,
            hint: "YYYY-MM-DD. Pre-filled from the unit's install date where it has one." },
        performed_by: { label: "Installed by", required: true,
            hint: "The paper form's initials. A report with nobody named is an incomplete record." },
        location: { label: "Installation location", hint: "Where in the customer's plant it sits, in their words." },
        customer_tag: { label: "Customer tag number", hint: "Pre-filled from the unit's customer serial. Their number for the machine." },
        software_version: { label: "BQOL software version", hint: "The firmware on the day it was commissioned — not the hardware generation." },
        profinet_version: { label: "Profinet module, software version", hint: "Where a Profinet module is fitted." },
        notes: { label: "Notes", hint: "The paper form's Notes lines - what is still to be done, or anything unusual on the day." },
    };
    /* The platform's column limits (src/installation.py), so a long entry is
       caught here rather than on import. */
    const INSTALL_MAX = { performed_by: 200, location: 200, customer_tag: 100,
        software_version: 50, profinet_version: 50, notes: 2000, value: 200 };
    /* The parts list's five line kinds (parts_catalogue.LINE_KINDS), for the
       screen's words. Which kinds are per trip comes from the pack. */
    const LINE_VISIT = "visit";
    const LINE_KIT = "kit";
    const KIND_LABEL = { visit: "Visit", kit: "Kit", chemistry: "Chemistry",
        hours: "Technician hours", part: "Spare part" };
    const ADD_BUTTONS = [["part", "Add part"], ["hours", "Add hours"], ["chemistry", "Add chemistry"],
        ["kit", "Add kit"], ["visit", "Add another visit"]];
    const AGREEMENT_NONE = "none";
    const AGREEMENT_LABEL = { none: "No agreement", prepaid: "Prepaid agreement",
        sla: "SLA - invoiced after each visit" };
    // The platform's quantity rule (parts_sheet.QUANTITY_PATTERN), checked again on import.
    const QUANTITY = /^\d{1,6}([.,]\d{1,2})?$/;
    const PARTS_NOTES_MAX = 2000;
    const STATUS = {
        draft: { text: "Draft", badge: "badge-plan" },
        finished: { text: "Finished - not sent", badge: "badge-warning" },
        sent: { text: "Sent", badge: "badge-neutral" },
    };

    const state = {
        pack: null,
        reports: [],
        errors: {},
        flash: "",
        confirmDelete: "",
        unitQuery: "",
        currentId: "",
        storageFailed: false,
    };

    /* ---------------------------------------------------------------- storage
       localStorage can throw (private browsing, quota, blocked site data). The
       memory copy is always written first, so the app keeps working in the
       tab and says plainly that nothing is being kept. */
    const memory = {};

    function readStore(key) {
        if (Object.prototype.hasOwnProperty.call(memory, key)) return memory[key];
        try {
            return window.localStorage.getItem(key);
        } catch (e) {
            return null;
        }
    }

    function writeStore(key, value) {
        memory[key] = value;
        try {
            window.localStorage.setItem(key, value);
        } catch (e) {
            state.storageFailed = true;
        }
    }

    function parseJson(raw, fallback) {
        if (raw === null || raw === undefined) return fallback;
        try {
            return JSON.parse(raw);
        } catch (e) {
            return fallback;
        }
    }

    function loadState() {
        const pack = parseJson(readStore(PACK_KEY), null);
        state.pack = pack && !checkPack(pack) ? pack : null;
        const reports = parseJson(readStore(REPORTS_KEY), []);
        state.reports = Array.isArray(reports) ? reports.filter(isRecord) : [];
        // Phase 1 saved service reports with no kind; they are service reports.
        state.reports.forEach((record) => {
            record.kind = kindOf(record);
            kindFor(record).load(record);
        });
        exemptSentReports();
    }

    /** A parts draft saved before a sheet could cover several sites held one
        `site_id`; it becomes a list of one. One saved before checklists named
        their service reports covers none. */
    function normaliseParts(parts) {
        if (!isRecord(parts)) return;
        if (!Array.isArray(parts.site_ids)) parts.site_ids = parts.site_id ? [String(parts.site_id)] : [];
        delete parts.site_id;
        if (parts.customer_key === undefined) parts.customer_key = "";
        if (!Array.isArray(parts.report_ids)) parts.report_ids = [];
    }

    /** The first time this app opens on an iPad, every service report already
        marked as sent has left it, so it never needs a checklist. Done once:
        a report sent later is sent under the rule. */
    function exemptSentReports() {
        if (readStore(RULE_KEY)) return;
        state.reports.forEach((record) => {
            if (kindFor(record).heldByChecklist && record.status === "sent") record.sent_before_checklists = true;
        });
        writeStore(RULE_KEY, nowIso());
        saveReports();
    }

    function isRecord(record) {
        return Boolean(record) && typeof record === "object" && !Array.isArray(record);
    }

    /** A record's kind: one in KINDS, else a service report - phase 1 saved
        them with none. An own property only, so an odd kind such as
        "toString" opens as a service report too, never as nothing. */
    function kindOf(record) {
        const kind = record && record.kind;
        return Object.prototype.hasOwnProperty.call(KINDS, kind) ? kind : "service";
    }

    /** The KINDS entry that says how this record is planned, drawn and shared. */
    function kindFor(record) {
        return KINDS[kindOf(record)];
    }

    function savePack(pack) {
        state.pack = pack;
        writeStore(PACK_KEY, JSON.stringify(pack));
    }

    function saveReports() {
        writeStore(REPORTS_KEY, JSON.stringify(state.reports));
    }

    /* ---------------------------------------------------------------- helpers */
    function esc(value) {
        return String(value === null || value === undefined ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function pad(number) {
        return String(number).padStart(2, "0");
    }

    function todayIso() {
        const now = new Date();
        return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    }

    function nowIso() {
        const now = new Date();
        return `${todayIso()}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    }

    function isIsoDate(value) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const [year, month, day] = value.split("-").map(Number);
        const date = new Date(year, month - 1, day);
        return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
    }

    /** "3 Oct 2026", the platform's one display format. */
    function niceDate(iso) {
        if (!iso || !isIsoDate(iso)) return iso || DASH;
        const [year, month, day] = iso.split("-").map(Number);
        return `${day} ${MONTHS[month - 1]} ${year}`;
    }

    function niceStamp(stamp) {
        if (!stamp) return DASH;
        const [day, time] = String(stamp).split("T");
        return `${niceDate(day)} ${(time || "").slice(0, 5)}`.trim();
    }

    function orDash(value) {
        return value ? value : DASH;
    }

    function groupHeading(group) {
        return String(group).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    }

    function answerLabel(value) {
        if (!value) return DASH;
        if (value === "yes") return "Yes";
        if (value === "no") return "No";
        return value;
    }

    function newId() {
        return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    }

    function asText(value) {
        return value === null || value === undefined ? "" : String(value);
    }

    /* ---------------------------------------------------------------- the pack */
    function checkPack(data) {
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            return "This file is not a field pack. Make one on the platform and load that.";
        }
        if (data.format !== PACK_FORMAT) {
            return "This file is not a BQOL field pack. Make one on the platform and load that.";
        }
        if (data.version !== FORMAT_VERSION) {
            return `This field pack is version ${String(data.version)}, and this app reads version ${FORMAT_VERSION} only. Make a new pack on the platform, or update the app.`;
        }
        const catalogue = data.catalogue;
        if (!catalogue || typeof catalogue !== "object" || !catalogue.scopes || !catalogue.scope_of_visit
            || !Array.isArray(data.units) || !Array.isArray(data.added_rows) || !Array.isArray(data.cycle_steps)) {
            return "This field pack is incomplete - it has no units, catalogue or spare rows. Make a new one on the platform.";
        }
        return "";
    }

    function findUnit(bq) {
        if (!state.pack) return null;
        return state.pack.units.find((unit) => String(unit.bq) === String(bq)) || null;
    }

    /** The task list for a cycle visit: none outside the cycle, and `missing`
        when the pack names a visit its catalogue cannot cost. */
    function taskListFor(cycleVisit) {
        if (!cycleVisit || !state.pack) return { tasks: [], missing: false };
        const catalogue = state.pack.catalogue;
        const scopeKey = catalogue.scope_of_visit[cycleVisit];
        const scope = scopeKey ? catalogue.scopes[scopeKey] : null;
        if (!scope || !Array.isArray(scope.tasks)) return { tasks: [], missing: true };
        return { tasks: scope.tasks, missing: false };
    }

    function taskFieldNames(tasks) {
        const names = [];
        tasks.forEach((task) => {
            names.push(task.answer_field);
            if (task.notes_field) names.push(task.notes_field);
        });
        return names;
    }

    function spareFieldNames() {
        const names = [];
        state.pack.added_rows.forEach((row) => {
            [row.text_field, row.answer_field, row.notes_field].forEach((name) => {
                if (name) names.push(name);
            });
        });
        return names;
    }

    /** The pack's installation checklist, or null. An older pack has none, and
        then no installation report is offered - never an error. */
    function installationCatalogue() {
        const entry = state.pack ? state.pack.installation : null;
        if (!entry || typeof entry !== "object" || !Array.isArray(entry.items)
            || !Array.isArray(entry.header_fields)) return null;
        return entry;
    }

    function installationItems(section) {
        const catalogue = installationCatalogue();
        if (!catalogue) return [];
        const isActivity = (item) => item.section === ACTIVITY_SECTION;
        return catalogue.items.filter((item) => (section === ACTIVITY_SECTION ? isActivity(item) : !isActivity(item)));
    }

    function installationFieldNames() {
        const catalogue = installationCatalogue();
        if (!catalogue) return [];
        return catalogue.header_fields.map(String).concat(catalogue.items.map((item) => item.field));
    }

    function installationOffered(unit) {
        return Boolean(installationCatalogue()) && unit.installation_due === true;
    }

    /* ---------------------------------------------------------------- records */
    function findRecord(id) {
        return state.reports.find((record) => record.id === id) || null;
    }

    function latestRecordFor(bq) {
        const own = state.reports.filter((record) => record.bq === bq);
        own.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
        return own[0] || null;
    }

    /** Every record on this iPad of one kind, by its name in KINDS. */
    function recordsOf(name) {
        const kind = KINDS[name];
        return state.reports.filter((record) => kindFor(record) === kind);
    }

    function draftFor(bq, name) {
        return recordsOf(name).find((record) => record.bq === bq && record.status === "draft") || null;
    }

    /** A unit is installed once, so its installation report on this iPad is
        the one to go back to, whatever its status. */
    function installationRecordFor(bq) {
        const own = recordsOf("installation").filter((record) => record.bq === bq);
        const draft = own.find((record) => record.status === "draft");
        if (draft) return draft;
        own.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
        return own[0] || null;
    }

    function prefillValues(unit) {
        const prefill = unit.prefill || {};
        const openVisits = Array.isArray(unit.open_visits) ? unit.open_visits : [];
        const values = {};
        BASE_KEYS.forEach((key) => { values[key] = asText(prefill[key]); });
        if (!openVisits.length) values.event_id = UNPLANNED;
        else if (!values.event_id) values.event_id = String(openVisits[0].id);
        values.event_date = todayIso();
        return values;
    }

    /** Every header and checklist field present, with what the platform knows
        filled in. With no install date on record, today - it is being
        installed now. */
    function installationValues(unit) {
        const prefill = unit.installation_prefill || {};
        const values = {};
        installationFieldNames().forEach((name) => { values[name] = ""; });
        values.installed_on = asText(prefill.installed_on) || todayIso();
        values.customer_tag = asText(prefill.customer_tag);
        return values;
    }

    function startingValues(unit, kind) {
        return KINDS[kind].startingValues(unit);
    }

    function newRecord(unit, kind) {
        const record = {
            id: newId(),
            kind: kind,
            bq: String(unit.bq),
            label: unit.label || String(unit.bq),
            // Kept for Reports, in case a later pack no longer holds the unit.
            customer: asText(unit.customer),
            site: asText(unit.site),
            status: "draft",
            updated_at: nowIso(),
            values: startingValues(unit, kind),
            deviation_found: false,
            sheet: null,
            report: null,
        };
        record.report = buildReport(record);
        state.reports.push(record);
        saveReports();
        return record;
    }

    function buildReport(record) {
        return kindFor(record).buildReport(record);
    }

    /** The installation data file. Every header and checklist field is
        present, blank or not, and every value is a string. */
    function buildInstallationReport(record) {
        const values = record.values || {};
        const fields = {};
        installationFieldNames().forEach((name) => { fields[name] = asText(values[name]).trim(); });
        return {
            format: REPORT_FORMAT,
            version: FORMAT_VERSION,
            kind: "installation",
            bq: record.bq,
            made_at: nowIso(),
            catalogue_version: asText(installationCatalogue().version),
            pack_made_on: asText(state.pack.made_on),
            fields: fields,
        };
    }

    /** The report data file. Every field of the chosen scope and every spare
        row is present, blank or not, and every value is a string. */
    function buildServiceReport(record) {
        const values = record.values || {};
        const names = BASE_KEYS
            .concat(taskFieldNames(taskListFor(values.cycle_visit).tasks))
            .concat(spareFieldNames());
        const fields = {};
        names.forEach((name) => { fields[name] = asText(values[name]).trim(); });
        return {
            format: REPORT_FORMAT,
            version: FORMAT_VERSION,
            kind: "service",
            bq: record.bq,
            made_at: nowIso(),
            catalogue_version: asText(state.pack.catalogue.version),
            pack_made_on: asText(state.pack.made_on),
            deviation_found: Boolean(record.deviation_found),
            fields: fields,
        };
    }

    /** The pack in hand can describe this record - each kind says how. */
    function packCovers(record) {
        return kindFor(record).covered(record);
    }

    /** A unit's report needs its unit in the pack. */
    function unitInPack(record) {
        return Boolean(findUnit(record.bq));
    }

    /** An installation report also needs the pack's checklist. */
    function installationCovered(record) {
        return unitInPack(record) && Boolean(installationCatalogue());
    }

    function touch(record) {
        record.updated_at = nowIso();
        if (packCovers(record)) record.report = buildReport(record);
        saveReports();
    }

    /* ---------------------------------------------------------------- validation
       The platform's own messages, word for word. The server checks again on
       import; this only saves the technician a wasted trip back. */
    function validate(record, unit) {
        const values = record.values;
        const errors = {};
        const trimmed = (key) => asText(values[key]).trim();
        checkVisit(trimmed("event_id"), unit, errors);
        checkServiceDate(trimmed("event_date"), errors);
        if (!trimmed("event_type")) errors.event_type = "Service type is required.";
        if (!trimmed("performed_by")) errors.performed_by = "Service performed by is required.";
        const cycle = trimmed("cycle_visit");
        if (cycle && !/^[1-8]$/.test(cycle)) errors.cycle_visit = "Choose a cycle visit from the list.";
        checkSpareRows(values, errors);
        return errors;
    }

    function checkVisit(eventId, unit, errors) {
        const open = (unit.open_visits || []).map((visit) => String(visit.id));
        if (eventId !== UNPLANNED && open.indexOf(eventId) === -1) {
            errors.event_id = "That visit is not open on this unit. Choose one from the list.";
        }
    }

    function checkServiceDate(value, errors) {
        if (!value) {
            errors.event_date = "Service date is required.";
        } else if (!isIsoDate(value)) {
            errors.event_date = "Use the date format YYYY-MM-DD, or leave it blank.";
        } else if (value > todayIso()) {
            errors.event_date = "A service cannot be completed in the future. Schedule it instead.";
        }
    }

    function checkSpareRows(values, errors) {
        state.pack.added_rows.forEach((row) => {
            const text = asText(values[row.text_field]).trim();
            const answer = asText(values[row.answer_field]).trim();
            const notes = row.notes_field ? asText(values[row.notes_field]).trim() : "";
            if (!text && (answer || notes)) errors[row.text_field] = "Describe the task, or clear this row.";
        });
    }

    function validateInstallation(record) {
        const values = record.values;
        const errors = {};
        const trimmed = (key) => asText(values[key]).trim();
        checkInstalledOn(trimmed("installed_on"), errors);
        if (!trimmed("performed_by")) errors.performed_by = "Installed by is required.";
        Object.keys(INSTALL_HEADER).forEach((key) => checkLength(key, trimmed(key), INSTALL_MAX[key], errors));
        installationCatalogue().items.forEach((item) => {
            const value = trimmed(item.field);
            checkLength(item.field, value, INSTALL_MAX.value, errors);
            if (item.section === ACTIVITY_SECTION && value && ["yes", "no"].indexOf(value.toLowerCase()) === -1) {
                errors[item.field] = "Answer yes or no, or leave it blank.";
            }
        });
        return errors;
    }

    function checkInstalledOn(value, errors) {
        if (!value) {
            errors.installed_on = "Installation date is required.";
        } else if (!isIsoDate(value)) {
            errors.installed_on = "Use the date format YYYY-MM-DD, or leave it blank.";
        } else if (value > todayIso()) {
            errors.installed_on = "An installation cannot have happened in the future.";
        }
    }

    /** A first error on a field wins, as on the platform. */
    function checkLength(name, value, limit, errors) {
        if (limit && value.length > limit && !errors[name]) {
            errors[name] = `Keep this to ${limit} characters or fewer.`;
        }
    }

    /* ---------------------------------------------------------------- the sheet
       Frozen at Finish, so the printed report cannot change if a newer pack
       with other wordings is loaded before it is sent. */
    function buildSheet(record, unit) {
        const values = record.values;
        const value = (key) => asText(values[key]).trim();
        const tasks = taskListFor(value("cycle_visit")).tasks;
        return {
            customer: orDash(unit.customer),
            site: orDash(unit.site),
            placement: orDash(unit.placement),
            bq: record.bq,
            customer_serial: orDash(unit.customer_serial),
            event_date: niceDate(value("event_date")),
            event_type: value("event_type"),
            performed_by: orDash(value("performed_by")),
            assembly_order: orDash(value("assembly_order")),
            cycle_visit: value("cycle_visit") ? `${value("cycle_visit")} of 8` : "Outside the cycle",
            template_revision: orDash(asText(state.pack.catalogue.template_revision)),
            catalogue_version: orDash(asText(state.pack.catalogue.version)),
            review: reviewRows(tasks, values),
            after_service: tasks.filter((task) => task.section !== REVIEW_SECTION).map((task) => ({
                text: task.text, answer: answerLabel(asText(values[task.answer_field]).trim()),
            })),
            comments: value("notes").split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
            deviation_found: Boolean(record.deviation_found),
        };
    }

    function buildInstallationSheet(record, unit) {
        const values = record.values;
        const value = (key) => asText(values[key]).trim();
        const row = (item) => ({ text: item.text, answer: answerLabel(value(item.field)) });
        const catalogue = installationCatalogue();
        return {
            kind: "installation",
            customer: orDash(unit.customer),
            bq: record.bq,
            installed_on: niceDate(value("installed_on")),
            performed_by: orDash(value("performed_by")),
            location: orDash(value("location")),
            customer_tag: orDash(value("customer_tag")),
            software_version: orDash(value("software_version")),
            profinet_version: orDash(value("profinet_version")),
            template_revision: orDash(asText(catalogue.template_revision)),
            catalogue_version: orDash(asText(catalogue.version)),
            activities: installationItems(ACTIVITY_SECTION).map(row),
            settings: installationItems("setting").map(row),
            notes: value("notes").split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
        };
    }

    function reviewRows(tasks, values) {
        const field = (name) => (name ? asText(values[name]).trim() : "");
        const rows = tasks.filter((task) => task.section === REVIEW_SECTION).map((task) => ({
            text: task.text, answer: answerLabel(field(task.answer_field)),
            notes: field(task.notes_field), added: false,
        }));
        state.pack.added_rows.forEach((row) => {
            if (!field(row.text_field)) return;
            rows.push({
                text: field(row.text_field), answer: answerLabel(field(row.answer_field)),
                notes: field(row.notes_field), added: true,
            });
        });
        return rows;
    }

    /* ---------------------------------------------------------------- routing */
    function route() {
        const hash = decodeURIComponent(window.location.hash.replace(/^#/, ""));
        const [name, id] = hash.split("/");
        return { name: name || "units", id: id || "" };
    }

    function go(hash) {
        if (window.location.hash === hash) render();
        else window.location.hash = hash;
    }

    /** A kind with a tab of its own (the checklist's) sits under it; every
        other report under Units while it is a draft, and Reports once finished. */
    function navFor(where) {
        const record = where.id ? findRecord(where.id) : null;
        if (record && kindFor(record).nav) return kindFor(record).nav;
        return { report: "units", finished: "reports" }[where.name] || where.name;
    }

    function setNav(current) {
        document.querySelectorAll("[data-nav]").forEach((link) => {
            if (link.getAttribute("data-nav") === current) link.setAttribute("aria-current", "page");
            else link.removeAttribute("aria-current");
        });
    }

    function render() {
        const where = route();
        setNav(navFor(where));
        const app = document.getElementById("app");
        const screens = {
            pack: renderPack, reports: renderReports, units: renderUnits, checklists: renderChecklists,
            report: () => renderForm(where.id), finished: () => renderFinished(where.id),
        };
        const screen = screens[where.name] || renderUnits;
        app.innerHTML = screen();
        state.flash = "";
        afterRender(where);
    }

    function afterRender(where) {
        if (where.name === "units") applyUnitFilter();
        if (where.name === "finished") {
            const record = currentRecord();
            if (record && record.report && record.sheet && shareGate(record).ready) prepareShare(record);
        }
        const summary = document.querySelector(".form-error-summary");
        if (summary) summary.scrollIntoView({ block: "start" });
    }

    /* ---------------------------------------------------------------- shared markup */
    function banners() {
        let html = "";
        if (state.storageFailed) {
            html += `<div class="form-error-summary field-banner">This iPad is not keeping your work - it lives in this tab only. Save the data file before you close the app.</div>`;
        }
        if (state.flash) html += `<div class="field-flash" role="status">${esc(state.flash)}</div>`;
        return html;
    }

    function pageHead(kicker, title, aside) {
        return `<div class="page-head"><div>${kicker ? `<div class="label">${esc(kicker)}</div>` : ""}<h1>${esc(title)}</h1></div>${aside ? `<div class="label">${esc(aside)}</div>` : ""}</div>`;
    }

    function badge(status) {
        const info = STATUS[status] || STATUS.draft;
        return `<span class="badge ${info.badge}">${esc(info.text)}</span>`;
    }

    function noPack() {
        return `<div class="field-empty"><p>No field pack is loaded on this iPad.</p><p><a class="btn btn-primary" href="#pack">Load a field pack</a></p></div>`;
    }

    /* ---------------------------------------------------------------- Pack screen */
    function renderPack() {
        const pack = state.pack;
        const summary = pack ? `
            <dl class="field-facts">
                <dt>Made on</dt><dd>${esc(niceDate(asText(pack.made_on)))}</dd>
                <dt>Units</dt><dd>${esc(pack.units.length)}</dd>
                ${eachKind((kind) => kind.packFacts())}
                <dt>Reports on this iPad</dt><dd>${esc(state.reports.length)}</dd>
            </dl>` : `<p>No field pack is loaded yet.</p>`;
        return `<main class="shell shell-form">
            ${banners()}
            ${pageHead("Field pack", "Pack")}
            <div class="form-section"><h3>Loaded pack</h3>${summary}</div>
            <div class="form-section">
                <h3>${pack ? "Load a newer pack" : "Load a pack"}</h3>
                <div class="field">
                    <label for="pack-file">Field pack file</label>
                    <input class="input" type="file" id="pack-file" accept=".json,application/json">
                    <div id="pack-note" class="hint">The .json file made on the platform and sent to you. Loading a new one keeps every report already on this iPad.</div>
                </div>
            </div>
        </main>`;
    }

    function servicePackFacts() {
        const catalogue = state.pack.catalogue;
        return `<dt>Task catalogue</dt><dd class="mono">${esc(orDash(asText(catalogue.version)))}</dd>
                <dt>Template revision</dt><dd>${esc(orDash(asText(catalogue.template_revision)))}</dd>`;
    }

    function installationPackFacts() {
        return `<dt>Installation checklist</dt><dd>${installationSummary()}</dd>`;
    }

    function installationSummary() {
        const catalogue = installationCatalogue();
        if (!catalogue) return "Not in this pack - no installation reports";
        const due = state.pack.units.filter(installationOffered).length;
        return `<span class="mono">${esc(orDash(asText(catalogue.version)))}</span> · ${esc(due)} unit${due === 1 ? "" : "s"} due`;
    }

    function readPackFile(file) {
        const reader = new FileReader();
        reader.onload = () => acceptPackText(String(reader.result || ""));
        reader.onerror = () => packError("The file could not be read. Try loading it again.");
        reader.readAsText(file);
    }

    function acceptPackText(text) {
        const data = parseJson(text, undefined);
        if (data === undefined) {
            packError("This file is not valid JSON, so it cannot be a field pack.");
            return;
        }
        const problem = checkPack(data);
        if (problem) {
            packError(problem);
            return;
        }
        savePack(data);
        state.flash = `Loaded the field pack of ${niceDate(asText(data.made_on))} with ${data.units.length} unit${data.units.length === 1 ? "" : "s"}.`;
        render();
    }

    function packError(message) {
        const note = document.getElementById("pack-note");
        const input = document.getElementById("pack-file");
        if (note) {
            note.className = "error";
            note.textContent = message;
        }
        if (input) input.classList.add("has-error");
    }

    /* ---------------------------------------------------------------- Units screen */
    function renderUnits() {
        if (!state.pack) {
            return `<main class="shell">${banners()}${pageHead("", "Units")}${noPack()}</main>`;
        }
        const rows = state.pack.units.map(unitRow).join("");
        return `<main class="shell">
            ${banners()}
            ${pageHead(`Field pack of ${niceDate(asText(state.pack.made_on))}`, "Units", `${state.pack.units.length} units`)}
            <div class="field field-search">
                <label for="unit-search">Search</label>
                <input class="input" type="search" id="unit-search" value="${esc(state.unitQuery)}"
                       placeholder="Serial, customer, site" autocomplete="off" autocorrect="off" spellcheck="false">
            </div>
            <p class="hint" id="unit-count"></p>
            <div class="table-wrap">
            <table class="table responsive field-units">
                <thead><tr><th>Unit</th><th>Customer</th><th>Site</th><th>Next visit</th><th>Report</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
            </div>
        </main>`;
    }

    function unitRow(unit) {
        const bq = String(unit.bq);
        const visits = Array.isArray(unit.open_visits) ? unit.open_visits : [];
        const record = latestRecordFor(bq);
        const haystack = [bq, unit.label, unit.customer, unit.site].map(asText).join(" ").toLowerCase();
        return `<tr data-search="${esc(haystack)}">
            <td data-th="Unit"><strong>${esc(unit.label || bq)}</strong></td>
            <td data-th="Customer">${esc(orDash(unit.customer))}</td>
            <td data-th="Site">${esc(orDash(unit.site))}</td>
            <td data-th="Next visit">${esc(visits.length ? visits[0].label : "None planned")}</td>
            <td data-th="Report">${record ? `${badge(record.status)} <span class="muted">${esc(kindFor(record).title)}</span>` : `<span class="muted">${DASH}</span>`}</td>
            <td data-th=""><div class="field-actions">${unitButtons(unit)}</div></td>
        </tr>`;
    }

    /** Each kind's buttons on a unit's row, in the order of KINDS. A draft
        resumes as the kind it is. */
    function unitButtons(unit) {
        return eachKind((kind) => kind.unitButtons(unit));
    }

    function unitButton(unit, style, action, text) {
        return `<button class="btn ${style}" type="button"
                data-action="${action}" data-bq="${esc(String(unit.bq))}">${esc(text)}</button>`;
    }

    /** A service report is for a planned visit only: a callout is recorded on
        a checklist alone (Enzo, 2026-11-26), so a unit with no planned visit
        offers no new report. */
    function serviceButtons(unit) {
        const planned = Array.isArray(unit.open_visits) && unit.open_visits.length > 0;
        if (draftFor(String(unit.bq), "service")) return unitButton(unit, "btn-secondary", "open-unit", "Resume service draft");
        if (planned) return unitButton(unit, "btn-primary", "open-unit", "New report");
        return `<span class="hint field-no-visit">No planned visit - a callout goes on a checklist</span>`;
    }

    function installationButtons(unit) {
        const installed = installationRecordFor(String(unit.bq));
        if (installed && installed.status === "draft") {
            return unitButton(unit, "btn-secondary", "open-installation", "Resume installation");
        }
        if (installed || installationOffered(unit)) {
            return unitButton(unit, "btn-secondary", "open-installation", "Installation report");
        }
        return "";
    }

    function applyUnitFilter() {
        const query = state.unitQuery.trim().toLowerCase();
        const rows = document.querySelectorAll("tr[data-search]");
        let shown = 0;
        rows.forEach((row) => {
            const match = !query || row.getAttribute("data-search").indexOf(query) !== -1;
            row.hidden = !match;
            if (match) shown += 1;
        });
        const count = document.getElementById("unit-count");
        if (count) count.textContent = query ? `Showing ${shown} of ${rows.length}.` : "";
    }

    function openUnit(bq) {
        const draft = draftFor(bq, "service");
        const unit = findUnit(bq);
        const planned = unit && Array.isArray(unit.open_visits) && unit.open_visits.length > 0;
        if (!draft && !planned) return;
        const record = draft || newRecord(unit, "service");
        state.errors = {};
        go(`#report/${encodeURIComponent(record.id)}`);
    }

    /** One installation report per unit: an existing one on this iPad is
        opened, whatever its status, rather than a second one started. */
    function openInstallation(bq) {
        const existing = installationRecordFor(bq);
        const unit = findUnit(bq);
        if (existing) {
            openReport(existing.id);
            return;
        }
        if (!unit || !installationOffered(unit)) return;
        const record = newRecord(unit, "installation");
        state.errors = {};
        go(`#report/${encodeURIComponent(record.id)}`);
    }

    /* ---------------------------------------------------------------- the report form */
    function note(field, hint) {
        const error = state.errors[field];
        if (error) return `<div class="error">${esc(error)}</div>`;
        return hint ? `<div class="hint">${esc(hint)}</div>` : "";
    }

    function inputClass(field) {
        return state.errors[field] ? "input has-error" : "input";
    }

    function tick(name, value, id) {
        const option = (v, text) => `<option value="${v}"${value === v ? " selected" : ""}>${text}</option>`;
        return `<select class="${inputClass(name)}" name="${esc(name)}"${id ? ` id="${esc(id)}"` : ""} aria-label="Yes or no">
            ${option("", DASH)}${option("yes", "Yes")}${option("no", "No")}
        </select>`;
    }

    function textInput(name, value, extra) {
        return `<input class="${inputClass(name)}" name="${esc(name)}" value="${esc(value)}" ${extra || ""}>`;
    }

    function renderForm(id) {
        const record = findRecord(id);
        if (!record) return `<main class="shell">${pageHead("", "Report not found")}<p>This report is not on this iPad any more. <a href="#reports">Back to reports</a></p></main>`;
        const kind = kindFor(record);
        if (!kind.perUnit) return kind.renderForm(record);
        const unit = findUnit(record.bq);
        if (!state.pack || !unit) {
            return `<main class="shell shell-form">${pageHead(record.label, kind.title)}<p>Unit ${esc(record.bq)} is not in the loaded field pack, so its form cannot be shown. Load the pack it came from on the <a href="#pack">Pack</a> screen.</p></main>`;
        }
        return kind.renderForm(record, unit);
    }

    function renderServiceForm(record, unit) {
        state.currentId = record.id;
        const values = record.values;
        const count = Object.keys(state.errors).length;
        return `<main class="shell shell-form">
            <div class="crumb"><a href="#units">Units</a><span>${esc(record.label)}</span></div>
            ${banners()}
            ${pageHead(`${orDash(unit.customer)} · ${orDash(unit.site)}`, "Service report", "Required fields marked ∗")}
            ${count ? `<div class="form-error-summary">Nothing was saved. Check the ${count} field${count === 1 ? "" : "s"} marked below.</div>` : ""}
            <form id="report-form" novalidate autocomplete="off">
                ${whichVisitSection(unit, values)}
                ${whatHappenedSection(values)}
                <div class="form-section">
                    <h3>Service report</h3>
                    <div id="scope-block">${scopeBlock(values)}</div>
                    ${commentsBlock(record)}
                </div>
                <div class="form-actions">
                    <button class="btn btn-primary" type="submit">Finish</button>
                    <a class="btn btn-ghost" href="#units">Back to units</a>
                    <span class="spacer label">Saved on this iPad as you type.</span>
                </div>
            </form>
        </main>`;
    }

    function whichVisitSection(unit, values) {
        const visits = Array.isArray(unit.open_visits) ? unit.open_visits : [];
        const options = visits.map((visit) => {
            const value = String(visit.id);
            return `<option value="${esc(value)}"${values.event_id === value ? " selected" : ""}>${esc(visit.label)}</option>`;
        }).join("");
        // Only a report started before callouts moved to checklists is unplanned.
        const unplanned = values.event_id === UNPLANNED
            ? `<option value="${UNPLANNED}" selected>An unplanned visit — callout, exchange</option>` : "";
        return `<div class="form-section">
            <h3>Which visit</h3>
            <div class="field">
                <label for="event_id">Planned visit</label>
                <select class="${inputClass("event_id")}" id="event_id" name="event_id">
                    ${options}${unplanned}
                </select>
                ${note("event_id", "Closing a planned visit keeps the schedule honest. A callout goes on a checklist, not a service report.")}
            </div>
        </div>`;
    }

    function whatHappenedSection(values) {
        const steps = state.pack.cycle_steps;
        const cycleOptions = steps.slice(0, 8).map((code, index) => {
            const value = String(index + 1);
            return `<option value="${value}"${values.cycle_visit === value ? " selected" : ""}>${value} of 8 — ${esc(code)}</option>`;
        }).join("");
        return `<div class="form-section">
            <h3>What happened</h3>
            <div class="cols cols-2">
                <div class="field">
                    <label for="event_date">Service date ∗</label>
                    <input class="${inputClass("event_date")}" type="date" id="event_date" name="event_date"
                           value="${esc(values.event_date)}" max="${todayIso()}">
                    ${note("event_date", "YYYY-MM-DD. The day the work was done — it cannot be in the future.")}
                </div>
                <div class="field">
                    <label for="event_type">Service type ∗</label>
                    ${textInput("event_type", values.event_type, 'id="event_type"')}
                    ${note("event_type", "What the visit was — ½ yr service, callout, pump exchange.")}
                </div>
            </div>
            <div class="cols cols-2">
                <div class="field">
                    <label for="performed_by">Service performed by ∗</label>
                    ${textInput("performed_by", values.performed_by, 'id="performed_by" autocomplete="name"')}
                    ${note("performed_by", "Who did the work. This is the signature on the report — there is no second approval.")}
                </div>
                <div class="field">
                    <label for="assembly_order">Assembly order</label>
                    ${textInput("assembly_order", values.assembly_order, 'id="assembly_order"')}
                    ${note("assembly_order", "The order this visit was booked against, where there is one.")}
                </div>
            </div>
            <div class="field">
                <label for="cycle_visit">Cycle visit</label>
                <select class="${inputClass("cycle_visit")}" id="cycle_visit" name="cycle_visit">
                    <option value="">Outside the cycle — advances nothing</option>
                    ${cycleOptions}
                </select>
                ${note("cycle_visit", "This is what moves the unit along its 8-visit cycle, and it schedules the next visit six months out. It also chooses the task list below.")}
            </div>
        </div>`;
    }

    function scopeBlock(values) {
        const list = taskListFor(values.cycle_visit);
        if (list.missing) {
            return `<p class="error">The field pack has no task list for cycle visit ${esc(values.cycle_visit)}. Make a new pack on the platform, or record this visit outside the cycle.</p>`;
        }
        if (!list.tasks.length) {
            return `<p class="hint">Work outside the 8-visit cycle has no task list — no template covers a
               callout or an exchange. Choose a cycle visit above if this was a scheduled service.</p>`;
        }
        const review = list.tasks.filter((task) => task.section === REVIEW_SECTION);
        const after = list.tasks.filter((task) => task.section !== REVIEW_SECTION);
        return `<p class="hint">Template revision ${esc(orDash(asText(state.pack.catalogue.template_revision)))}. The wording of every row is
               stored with this visit, so a later revision of the templates can never rewrite what
               you sign here. Leave a row blank if it was not recorded.</p>
            <div class="table-wrap">
            <table class="table responsive field-review">
                <thead><tr><th>To be performed</th><th>Yes / No</th><th>Notes</th></tr></thead>
                <tbody>${reviewTableRows(review, values)}${spareRows(values)}</tbody>
            </table>
            </div>
            <div class="hint">The last five rows are for work the list does not cover. They belong to
                this visit only and never join the catalogue.</div>
            ${after.length ? `<h3 class="field-subhead">Test after service</h3><div class="cols cols-2">${after.map((task) => afterServiceField(task, values)).join("")}</div>` : ""}`;
    }

    function reviewTableRows(tasks, values) {
        let group = "";
        return tasks.map((task) => {
            let head = "";
            if (task.group && task.group !== group) {
                head = `<tr class="group-head"><td data-th="Section" colspan="3"><strong>${esc(groupHeading(task.group))}</strong></td></tr>`;
                group = task.group;
            }
            const notesCell = task.notes_field
                ? `${textInput(task.notes_field, values[task.notes_field], 'aria-label="Notes"')}${note(task.notes_field)}`
                : "";
            return `${head}<tr>
                <td data-th="To be performed">${esc(task.text)}</td>
                <td data-th="Yes / No">${tick(task.answer_field, asText(values[task.answer_field]))}${note(task.answer_field)}</td>
                <td data-th="Notes">${notesCell}</td>
            </tr>`;
        }).join("");
    }

    function spareRows(values) {
        return state.pack.added_rows.map((row) => `<tr>
            <td data-th="To be performed">
                ${textInput(row.text_field, values[row.text_field], 'placeholder="Something else you did" aria-label="Added task"')}
                ${note(row.text_field)}
            </td>
            <td data-th="Yes / No">${tick(row.answer_field, asText(values[row.answer_field]))}</td>
            <td data-th="Notes">${row.notes_field ? textInput(row.notes_field, values[row.notes_field], 'aria-label="Notes"') : ""}</td>
        </tr>`).join("");
    }

    function afterServiceField(task, values) {
        const name = task.answer_field;
        const control = task.answer === TEXT_ANSWER
            ? `${textInput(name, values[name], `id="${esc(name)}"`)}${note(name, "Which procedure was run — the compressed one, or the normal one.")}`
            : `${tick(name, asText(values[name]), name)}${note(name)}`;
        return `<div class="field"><label for="${esc(name)}">${esc(task.text)}</label>${control}</div>`;
    }

    function commentsBlock(record) {
        return `<div class="field">
                <label for="notes">Comments</label>
                <textarea class="${inputClass("notes")}" id="notes" name="notes" rows="5">${esc(record.values.notes)}</textarea>
                ${note("notes", "What was done, what was found, anything the next technician needs.")}
            </div>
            <div class="field">
                <label for="deviation_found" class="field-check">
                    <input type="checkbox" id="deviation_found" data-deviation="1"${record.deviation_found ? " checked" : ""}>
                    A deviation was found on this visit
                </label>
                <div class="hint">Describe it in Comments. It is logged in the platform when the report is imported.</div>
            </div>`;
    }

    /* ---------------------------------------------------------------- the installation form
       The platform's own form: general info, activities ticked, settings as
       written on the machine, notes. */
    function renderInstallationForm(record, unit) {
        const catalogue = installationCatalogue();
        if (!catalogue) {
            return `<main class="shell shell-form">${pageHead(record.label, "Installation report")}<p>The loaded field pack has no installation checklist, so this form cannot be shown. Load a newer pack on the <a href="#pack">Pack</a> screen.</p></main>`;
        }
        state.currentId = record.id;
        const values = record.values;
        const count = Object.keys(state.errors).length;
        return `<main class="shell shell-form">
            <div class="crumb"><a href="#units">Units</a><span>${esc(record.label)} · Installation report</span></div>
            ${banners()}
            ${pageHead(`${orDash(unit.customer)} · ${orDash(unit.site)}`, "Installation report", "Required fields marked ∗")}
            ${count ? `<div class="form-error-summary">Nothing was saved. Check the ${count} field${count === 1 ? "" : "s"} marked below.</div>` : ""}
            <form id="report-form" novalidate autocomplete="off">
                ${generalInfoSection(catalogue, values)}
                ${activitySection(catalogue, values)}
                ${settingsSection(values)}
                ${installNotesSection(catalogue, values)}
                <div class="form-actions">
                    <button class="btn btn-primary" type="submit">Finish</button>
                    <a class="btn btn-ghost" href="#units">Back to units</a>
                    <span class="spacer label">Saved on this iPad as you type. A unit has one installation report.</span>
                </div>
            </form>
        </main>`;
    }

    function headerField(name, values) {
        const info = INSTALL_HEADER[name] || { label: groupHeading(name), hint: "" };
        const isDate = name === "installed_on";
        const extra = isDate
            ? `type="date" id="${esc(name)}" max="${todayIso()}"`
            : `id="${esc(name)}"${name === "performed_by" ? ' autocomplete="name"' : ""}`;
        return `<div class="field">
            <label for="${esc(name)}">${esc(info.label)}${info.required ? " ∗" : ""}</label>
            ${textInput(name, asText(values[name]), extra)}
            ${note(name, info.hint)}
        </div>`;
    }

    /** The header in the pack's order, two to a row; notes get a section of their own. */
    function generalInfoSection(catalogue, values) {
        const names = catalogue.header_fields.map(String).filter((name) => name !== "notes");
        let rows = "";
        for (let i = 0; i < names.length; i += 2) {
            rows += `<div class="cols cols-2">${names.slice(i, i + 2).map((name) => headerField(name, values)).join("")}</div>`;
        }
        return `<div class="form-section"><h3>General info</h3>${rows}</div>`;
    }

    function activitySection(catalogue, values) {
        const items = installationItems(ACTIVITY_SECTION);
        if (!items.length) return "";
        const rows = items.map((item) => `<tr>
                <td data-th="To be performed">${esc(item.text)}</td>
                <td data-th="Yes / No">${tick(item.field, asText(values[item.field]))}${note(item.field)}</td>
            </tr>`).join("");
        return `<div class="form-section">
            <h3>Activity</h3>
            <p class="hint">Template revision ${esc(orDash(asText(catalogue.template_revision)))}. The wording of every row is
               stored with this report, so a later revision cannot rewrite what you sign here.</p>
            <div class="table-wrap">
            <table class="table responsive field-review">
                <thead><tr><th>To be performed</th><th>Yes / No</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
            </div>
        </div>`;
    }

    function settingsSection(values) {
        const items = installationItems("setting");
        if (!items.length) return "";
        const fields = items.map((item) => `<div class="field">
                <label for="${esc(item.field)}">${esc(item.text)}</label>
                ${textInput(item.field, asText(values[item.field]), `id="${esc(item.field)}"`)}
                ${note(item.field)}
            </div>`).join("");
        return `<div class="form-section">
            <h3>Settings</h3>
            <div class="cols cols-2">${fields}</div>
            <div class="hint">These are recorded here, on the report. They do not start the
                configuration register — a three-value reading would make every later diff show
                forty-eight parameters as new.</div>
        </div>`;
    }

    function installNotesSection(catalogue, values) {
        if (catalogue.header_fields.map(String).indexOf("notes") === -1) return "";
        return `<div class="form-section">
            <h3>Notes</h3>
            <div class="field">
                <label for="notes">Notes</label>
                <textarea class="${inputClass("notes")}" id="notes" name="notes" rows="4">${esc(values.notes)}</textarea>
                ${note("notes", INSTALL_HEADER.notes.hint)}
            </div>
        </div>`;
    }

    function currentRecord() {
        return findRecord(state.currentId);
    }

    function onFormEdit(target, isChange) {
        const record = currentRecord();
        if (!record) return;
        if (target.hasAttribute("data-deviation")) {
            record.deviation_found = target.checked;
        } else if (target.name) {
            record.values[target.name] = target.value;
        } else {
            return;
        }
        touch(record);
        if (isChange && target.name === "cycle_visit") {
            const block = document.getElementById("scope-block");
            if (block) block.innerHTML = scopeBlock(record.values);
        }
    }

    function finish() {
        const record = currentRecord();
        const unit = record ? findUnit(record.bq) : null;
        if (!record || !unit || !packCovers(record)) return;
        const kind = kindFor(record);
        state.errors = kind.validate(record, unit);
        if (Object.keys(state.errors).length) {
            render();
            return;
        }
        record.status = "finished";
        record.sheet = kind.buildSheet(record, unit);
        touch(record);
        go(`#finished/${encodeURIComponent(record.id)}`);
    }

    /* ---------------------------------------------------------------- the finished report */
    function renderFinished(id) {
        const record = findRecord(id);
        if (!record || !record.sheet || record.status === "draft") {
            return `<main class="shell">${pageHead("", "No finished report")}<p>This report is not finished. <a href="#reports">Back to reports</a></p></main>`;
        }
        state.currentId = record.id;
        const gate = shareGate(record);
        const off = gate.ready ? "" : " disabled";
        const back = kindFor(record).back;
        return `<div class="field-finished${gate.ready ? "" : " is-blocked"}">
            <div class="report-bar">
                <a href="${back.href}">${esc(back.text)}</a>
                ${badge(record.status)}
                <span class="spacer"></span>
                <button class="btn btn-ghost" type="button" data-action="edit">Edit</button>
                ${record.status === "sent" ? "" : `<button class="btn btn-secondary" type="button" data-action="mark-sent"${off}>Mark as sent</button>`}
                <button class="btn btn-secondary" type="button" data-action="print"${off}>Print / Save as PDF</button>
                <button class="btn btn-primary" type="button" data-action="share"${off}>Share</button>
            </div>
            <div class="field-bar-notes">${banners()}${gate.line ? `<p class="field-gate${gate.ready ? "" : " is-blocked"}">${gate.line}</p>` : ""}</div>
            ${finishedMarkup(record)}
        </div>`;
    }

    function finishedMarkup(record) {
        return kindFor(record).sheetMarkup(record.sheet);
    }

    /* The service and installation sheets are drawn twice: here for the screen
       and print, and in report-pdf.js for Share. Change one, change the other. */
    function sheetMarkup(sheet) {
        const info = [["Customer", sheet.customer], ["Site", sheet.site], ["Placement", sheet.placement],
            ["BQOL serial", sheet.bq], ["Customer serial", sheet.customer_serial], ["Date", sheet.event_date],
            ["Service performed by", sheet.performed_by], ["Assembly order", sheet.assembly_order],
            ["Cycle visit", sheet.cycle_visit]];
        return `<article class="report-sheet field-sheet">
            <header class="report-head">
                <span class="brand-text">BactiQuant</span>
                <div class="title"><h1>Service report</h1><div>${esc(sheet.event_type)} · ${esc(sheet.event_date)}</div></div>
            </header>
            <section class="report-info">${info.map(([label, value]) => `<div><b>${esc(label)}</b>${esc(value)}</div>`).join("")}</section>
            ${sheetReview(sheet.review)}
            ${sheetAfterService(sheet.after_service)}
            ${sheet.deviation_found ? `<section class="report-section report-deviations"><h2>Deviation found on this visit</h2><p>See Comments.</p></section>` : ""}
            <section class="report-section">
                <h2>Comments</h2>
                ${sheet.comments.length ? sheet.comments.map((line) => `<p>${esc(line)}</p>`).join("") : "<p>None.</p>"}
            </section>
            <section class="report-sign">
                <div>Service performed by: ${esc(sheet.performed_by)}</div>
                <div>Customer signature and date</div>
            </section>
            <footer class="report-foot">
                <span>Template revision ${esc(sheet.template_revision)} · task catalogue ${esc(sheet.catalogue_version)}</span>
            </footer>
        </article>`;
    }

    function resultClass(answer) {
        if (answer === "Yes") return "result result-yes";
        if (answer === "No") return "result result-no";
        return "result";
    }

    /* The installation report as one A4 sheet, laid out as the platform's
       installation_print.html. */
    function installationSheetMarkup(sheet) {
        const info = [["Customer", sheet.customer], ["Installation location", sheet.location],
            ["BQOL serial number", sheet.bq], ["Customer tag number", sheet.customer_tag],
            ["BQOL software version", sheet.software_version],
            ["Profinet module, software version", sheet.profinet_version],
            ["Date and initials", `${sheet.installed_on} · ${sheet.performed_by}`]];
        const activities = sheet.activities.map((row) => `<tr>
                <td>${esc(row.text)}</td><td class="${resultClass(row.answer)}">${esc(row.answer)}</td>
            </tr>`).join("");
        const settings = sheet.settings.map((row) => `<tr><td>${esc(row.text)}</td><td class="result">${esc(row.answer)}</td></tr>`).join("");
        return `<article class="report-sheet field-sheet">
            <header class="report-head">
                <span class="brand-text">BactiQuant</span>
                <div class="title"><h1>Installation report</h1><div>${esc(sheet.bq)} · ${esc(sheet.installed_on)}</div></div>
            </header>
            <section class="report-info">${info.map(([label, value]) => `<div><b>${esc(label)}</b>${esc(value)}</div>`).join("")}</section>
            <section class="report-section">
                <h2>Activity</h2>
                <table class="report-table">
                    <thead><tr><th>To be performed</th><th>Yes / No</th></tr></thead>
                    <tbody>${activities}</tbody>
                </table>
            </section>
            <section class="report-section">
                <h2>Settings</h2>
                <table class="report-table"><tbody>${settings}</tbody></table>
            </section>
            <section class="report-section">
                <h2>Notes</h2>
                ${sheet.notes.length ? sheet.notes.map((line) => `<p>${esc(line)}</p>`).join("") : "<p>None.</p>"}
            </section>
            <section class="report-sign">
                <div>Installed by: ${esc(sheet.performed_by)}</div>
                <div>Customer signature and date</div>
            </section>
            <footer class="report-foot">
                <span>Template revision ${esc(sheet.template_revision)} · catalogue ${esc(sheet.catalogue_version)}</span>
            </footer>
        </article>`;
    }

    /** No rows - work outside the cycle - means no section: an empty table
        on a signed sheet reads as a checklist nobody filled in. */
    function sheetReview(rows) {
        if (!rows.length) return "";
        const body = rows.map((row) => `<tr>
                <td>${esc(row.text)}${row.added ? " <em>(added on the day)</em>" : ""}</td>
                <td class="${resultClass(row.answer)}">${esc(row.answer)}</td>
                <td class="notes">${esc(row.notes)}</td>
            </tr>`).join("");
        return `<section class="report-section">
            <h2>Review of the system</h2>
            <table class="report-table">
                <thead><tr><th>To be performed</th><th>Result</th><th>Notes</th></tr></thead>
                <tbody>${body}</tbody>
            </table>
        </section>`;
    }

    function sheetAfterService(rows) {
        if (!rows.length) return "";
        return `<section class="report-section">
            <h2>Test after service</h2>
            <table class="report-table">
                <thead><tr><th>Check</th><th>Result</th></tr></thead>
                <tbody>${rows.map((row) => `<tr><td>${esc(row.text)}</td><td class="result">${esc(row.answer)}</td></tr>`).join("")}</tbody>
            </table>
        </section>`;
    }

    function reportFileName(report, record) {
        return kindFor(record).fileName(report, record);
    }

    /** A value as it may stand in a file name. */
    function safeName(value) {
        return asText(value).replace(/[^A-Za-z0-9._-]/g, "_");
    }

    /* ---------------------------------------------------------------- Share
       One button: the data file and, for a service or installation, its PDF -
       the one the customer is sent and the office keeps (`field_import --pdf`).
       A parts sheet is internal, so it shares its data file alone. Only files
       go to the share sheet: a title or text beside them comes out on the iPad
       as an extra .txt file. Safari opens the share sheet only straight after a
       tap, so the files are made when the finished report opens, not on Share. */
    const shared = { key: "", files: null, pending: null };
    let pdfFonts = null;

    function shareKey(record) {
        return `${record.id}|${record.updated_at}`;
    }

    function prepareShare(record) {
        const key = shareKey(record);
        if (shared.key === key) return shared.pending || Promise.resolve(shared.files);
        shared.key = key;
        shared.files = null;
        shared.pending = shareFiles(record).then((files) => {
            if (shared.key === key) {
                shared.files = files;
                shared.pending = null;
            }
            return files;
        });
        return shared.pending;
    }

    async function shareFiles(record) {
        const name = reportFileName(record.report, record);
        const json = JSON.stringify(record.report, null, 2);
        const files = { list: [{ name: name, blob: new Blob([json], { type: "application/json" }) }], pdfFailed: false };
        if (!kindFor(record).pdf) return files;
        try {
            const blob = window.BqolReportPdf.make(record.sheet, kindOf(record), await loadPdfFonts());
            files.list.push({ name: name.replace(/\.json$/, ".pdf"), blob: blob });
        } catch (error) {
            files.pdfFailed = true;
        }
        return files;
    }

    /** Barlow from the app's own fonts/ folder - offline, from the cache. None
        means Helvetica: the PDF is still made. */
    async function loadPdfFonts() {
        if (pdfFonts) return pdfFonts;
        const fonts = {};
        try {
            for (const [face, file] of Object.entries(window.BqolReportPdf.FONT_FILES)) {
                const response = await fetch(`fonts/${file}`);
                if (!response.ok) return {};
                fonts[face] = toBase64(await response.arrayBuffer());
            }
        } catch (error) {
            return {};
        }
        pdfFonts = fonts;
        return fonts;
    }

    function toBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        let text = "";
        for (let start = 0; start < bytes.length; start += 0x8000) {
            text += String.fromCharCode.apply(null, bytes.subarray(start, start + 0x8000));
        }
        return btoa(text);
    }

    async function shareReport() {
        const record = currentRecord();
        if (!record || !record.report || !shareGate(record).ready) return;
        const ready = shared.key === shareKey(record) && shared.files;
        const files = ready || await prepareShare(record);
        const names = files.list.map((entry) => entry.name).join(" and ");
        const noPdf = files.pdfFailed ? " The PDF could not be made - use Print / Save as PDF for it." : "";
        const asFiles = toFiles(files.list);
        if (asFiles && navigator.canShare && navigator.canShare({ files: asFiles })) {
            try {
                await navigator.share({ files: asFiles });
                showFlash(`Shared ${names}.${noPdf} Mark the report as sent once it has gone.`);
                return;
            } catch (error) {
                if (error && error.name === "AbortError") return;
                if (!ready && error && error.name === "NotAllowedError") {
                    showFlash("The files are ready now - press Share again.");
                    return;
                }
            }
        }
        files.list.forEach(download);
        showFlash(`Saved ${names}.${noPdf} Send them to the office, then mark the report as sent.`);
    }

    function toFiles(list) {
        try {
            return list.map((entry) => new File([entry.blob], entry.name, { type: entry.blob.type }));
        } catch (error) {
            return null;
        }
    }

    function download(entry) {
        const url = URL.createObjectURL(entry.blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = entry.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    function showFlash(message) {
        state.flash = message;
        render();
    }

    /** Print is a way out of the iPad too, so it waits for a checklist as Share does. */
    function printReport() {
        const record = currentRecord();
        if (record && shareGate(record).ready) window.print();
    }

    function markSent() {
        const record = currentRecord();
        if (!record || !shareGate(record).ready) return;
        record.status = "sent";
        touch(record);
        showFlash("Marked as sent.");
    }

    function editRecord() {
        const record = currentRecord();
        if (!record) return;
        record.status = "draft";
        record.sheet = null;
        shared.key = "";   // the files made for the finished report must never be reused: a clock second is not a new version
        kindFor(record).reopen(record);
        state.errors = {};
        touch(record);
        go(`#report/${encodeURIComponent(record.id)}`);
    }

    /* ---------------------------------------------------------------- parts used
       One sheet per trip to one customer - one site or several of theirs:
       which units were serviced, and a line per billable item. The field names come from the pack's `parts_sheet`
       (the platform's parts_sheet.py); the draft keeps plain values and
       the report file maps them onto those names at the last moment.
       Whether a line is invoiced is looked up in the pack's resolved billing
       table - the rule itself is never run here. */

    /** The pack's parts sheet, or null. An older pack has none, and then no
        checklist is offered - never an error. */
    function partsPack() {
        const pack = state.pack;
        if (!pack || !pack.parts || !pack.billing || !pack.parts_sheet) return null;
        const sheet = pack.parts_sheet;
        if (!Array.isArray(pack.parts.items) || !pack.billing.table || !sheet.header
            || !Array.isArray(sheet.lines) || !Array.isArray(pack.sites)
            || !Array.isArray(pack.technicians)) return null;
        return pack;
    }

    function headerName(key) {
        return asText(state.pack.parts_sheet.header[key]);
    }

    function rowNames(index) {
        return state.pack.parts_sheet.lines[index] || {};
    }

    function isTripKind(kind) {
        const kinds = state.pack.parts_sheet.trip_kinds;
        return Array.isArray(kinds) && kinds.indexOf(kind) !== -1;
    }

    function findSite(id) {
        if (!partsPack() || !id) return null;
        return state.pack.sites.find((site) => String(site.id) === String(id)) || null;
    }

    function findTechnician(id) {
        if (!partsPack() || !id) return null;
        return state.pack.technicians.find((tech) => String(tech.id) === String(id)) || null;
    }

    function findItem(number) {
        const wanted = asText(number).trim();
        if (!wanted || !partsPack()) return null;
        return state.pack.parts.items.find((item) => String(item.number) === wanted) || null;
    }

    function itemsOfKind(kind) {
        return state.pack.parts.items.filter((item) => item.kind === kind);
    }

    function siteUnits(siteId) {
        return state.pack.units.filter((unit) => String(unit.site_id) === String(siteId));
    }

    /** Which customer a site belongs to: its id - or, in a pack made before
        sites carried one, its name. */
    function customerKey(site) {
        if (!site) return "";
        const id = asText(site.customer_id);
        return id ? `id:${id}` : `name:${asText(site.customer)}`;
    }

    /** The ticked sites, in the pack's order. */
    function tickedSites(parts) {
        return state.pack.sites.filter((site) => parts.site_ids.indexOf(String(site.id)) !== -1);
    }

    /** The sheet's customer, as its first ticked site carries it - every
        ticked site is one customer's, agreement and all. */
    function customerSite(parts) {
        return tickedSites(parts)[0] || null;
    }

    /** The customer the sheet is for: the one last ticked, kept while every
        site is unticked, so ticking one of theirs again starts nothing over. */
    function sheetCustomerKey(parts) {
        return parts.customer_key || customerKey(customerSite(parts));
    }

    /** Every unit at a ticked site, site by site. */
    function tripUnits(parts) {
        return tickedSites(parts).reduce((all, site) => all.concat(siteUnits(site.id)), []);
    }

    function unitLabel(bq) {
        const unit = findUnit(bq);
        return unit && unit.label ? unit.label : String(bq);
    }

    /** "Customer · Site, Site" - how the sheet is named in Reports. */
    function recordLabel(parts) {
        const sites = tickedSites(parts);
        if (!sites.length) return KINDS.parts.title;
        return `${orDash(sites[0].customer)} · ${sites.map((site) => orDash(site.label)).join(", ")}`;
    }

    function visitTypeLabel(key) {
        const types = state.pack.billing.visit_types || {};
        return asText(types[key]) || asText(key);
    }

    function partsCovered(record) {
        if (!partsPack() || !record.parts) return false;
        return record.parts.site_ids.every((id) => Boolean(findSite(id)));
    }

    /* -------- the service reports a checklist covers
       Every service report needs a checklist before it leaves the iPad (Enzo,
       2026-11-26). One checklist covers many reports; a report is on one
       checklist only. The checklist keeps the list and a report keeps
       nothing, so the two can never disagree. A link holds only while the
       report still fits: its unit ticked, its date the trip date, and the
       visit type a cycle visit - a callout's checklist names units only. */

    function checklists() {
        return state.reports.filter((record) => kindFor(record).coversReports && isRecord(record.parts));
    }

    /** Whether the visit type is a cycle visit, which is what a service report
        is for. With no parts list in the pack it cannot be told, and the
        checklist's own list stands. */
    function coversReports(parts) {
        return !partsPack() || isCycleVisitType(parts.visit_type);
    }

    function fitsChecklist(parts, report) {
        if (!report || !kindFor(report).heldByChecklist || report.sent_before_checklists) return false;
        const day = asText((report.values || {}).event_date).trim();
        return coversReports(parts) && parts.units.indexOf(String(report.bq)) !== -1
            && day !== "" && day === asText(parts.trip_date).trim();
    }

    /** The checklist covering a report, or null. Should two ever name the
        same report, the first one made holds it. */
    function checklistOf(report) {
        return checklists().find((record) => record.parts.report_ids.indexOf(report.id) !== -1
            && fitsChecklist(record.parts, report)) || null;
    }

    function coveredElsewhere(report, record) {
        const owner = checklistOf(report);
        return Boolean(owner) && owner.id !== record.id;
    }

    /** The reports this checklist covers, in the order they were ticked. */
    function coveredReports(record) {
        return record.parts.report_ids.map(findRecord)
            .filter((report) => report && fitsChecklist(record.parts, report) && !coveredElsewhere(report, record));
    }

    /** What the block offers: every service report for a ticked unit, dated
        the trip date and on no other checklist - unit by unit, drafts too. */
    function offeredReports(record) {
        const parts = record.parts;
        return parts.units.reduce((all, bq) => all.concat(state.reports.filter((report) => String(report.bq) === bq
            && fitsChecklist(parts, report) && !coveredElsewhere(report, record))), []);
    }

    /** Drop every report that no longer fits - a unit unticked, the date or
        the visit type changed, or the report deleted. */
    function pruneReports(record) {
        record.parts.report_ids = coveredReports(record).map((report) => report.id);
    }

    /** May this report be shared, printed and marked as sent - and the line
        under the bar that says why. A report sent before the rule came to
        this iPad has already gone. */
    function shareGate(record) {
        if (!kindFor(record).heldByChecklist || record.sent_before_checklists) return { ready: true, line: "" };
        const checklist = checklistOf(record);
        if (!checklist) {
            return { ready: false, line: `Share opens once this report is on a finished checklist. <a href="#checklists">Go to Checklists</a>` };
        }
        const name = esc(`${checklist.label}, ${niceDate(asText(checklist.parts.trip_date))}`);
        if (checklist.status === "draft") {
            return { ready: false, line: `On the checklist ${name} - finish it to share this report. <a href="#report/${encodeURIComponent(checklist.id)}">Open the checklist</a>` };
        }
        return { ready: true, line: `On the checklist ${name}.` };
    }

    function reportName(report) {
        return `${report.label} · ${niceDate(asText((report.values || {}).event_date))}`;
    }

    /** The customer's agreement on the trip day, as a site carries it. The one piece of date logic
        the app does, and the same as billing.agreement_on: an agreement past
        its expiry is no agreement. Everything after that is a lookup. */
    function agreementOn(site, tripDate) {
        const agreement = (site && site.agreement) || {};
        const kind = asText(agreement.kind) || AGREEMENT_NONE;
        const expires = asText(agreement.expires);
        if (kind !== AGREEMENT_NONE && expires && isIsoDate(tripDate) && expires < tripDate) {
            return { kind: AGREEMENT_NONE, expired: true, expires: expires };
        }
        return { kind: kind, expired: false, expires: expires };
    }

    /** What the pack's table says for one kind of line on this trip. A
        missing cell - a pack whose rules could not cover it - is invoiced,
        as the platform does: a wrong invoice is credited, a missed one is lost. */
    function ruleFor(parts, kind) {
        const agreement = agreementOn(customerSite(parts), parts.trip_date).kind;
        const byType = (state.pack.billing.table[agreement] || {})[parts.visit_type] || {};
        const cell = byType[kind];
        if (!cell) return { invoice: "yes", reason: "No billing rule in the pack for this line - invoiced." };
        return { invoice: cell.invoice === true ? "yes" : "no", reason: asText(cell.reason) };
    }

    /** A Garanti line is never invoiced; an overruled one keeps the
        technician's own choice; every other line follows the rule. */
    function applyRule(parts, line) {
        if (line.warranty) line.invoice = "no";
        else if (line.manual) line.invoice = line.manual_invoice || line.invoice;
        else line.invoice = ruleFor(parts, line.kind).invoice;
    }

    function applyRules(parts) {
        parts.lines.forEach((line) => applyRule(parts, line));
    }

    /** Set against the rule. A Garanti line never is - it has its own reason. */
    function isOverruled(parts, line) {
        if (line.warranty) return false;
        return Boolean(line.invoice) && line.invoice !== ruleFor(parts, line.kind).invoice;
    }

    /** A one-unit trip puts every unit line on that unit; a trip line names none. */
    function lineUnits(parts, line) {
        if (isTripKind(line.kind)) return [];
        if (parts.units.length === 1) return parts.units.slice();
        return line.units.filter((bq) => parts.units.indexOf(bq) !== -1);
    }

    function isFilled(line) {
        return Boolean(asText(line.number).trim() || asText(line.quantity).trim());
    }

    function quantityNumber(text) {
        const value = asText(text).trim();
        if (!QUANTITY.test(value)) return null;
        const number = Number(value.replace(",", "."));
        return number > 0 ? number : null;
    }

    /** For the screen and the logistics sheet only; the platform works the
        stored total out again from the quantity and the units. */
    function totalQuantity(parts, line) {
        const number = quantityNumber(line.quantity);
        if (number === null) return "";
        const total = isTripKind(line.kind) ? number : number * lineUnits(parts, line).length;
        return String(Math.round(total * 100) / 100);
    }

    function newLine(parts, kind, number, quantity, units) {
        const line = { kind: kind, number: number || "", quantity: quantity || "",
            units: units || [], invoice: "", manual: false, manual_invoice: "", warranty: false,
            storage: "", auto: false };
        if (!isTripKind(kind) && !line.units.length && parts.units.length === 1) line.units = parts.units.slice();
        applyRule(parts, line);
        return line;
    }

    /** The visit type a sheet starts on for this customer's agreement. The
        rules file says which (`starts_as`), so the app never names a visit
        type itself; an older pack without it starts on the first type. */
    function startingVisitType(parts) {
        const billing = state.pack.billing;
        const types = Object.keys(billing.visit_types || {});
        const agreement = agreementOn(customerSite(parts), parts.trip_date).kind;
        const wanted = asText((billing.starts_as || {})[agreement]);
        return types.indexOf(wanted) !== -1 ? wanted : (types[0] || "");
    }

    /** A visit arranged from the service cycle, whose visit line starts with
        the unit's next cycle visit - the rules file's `cycle_visit_types`. */
    function isCycleVisitType(visitType) {
        const listed = state.pack.billing.cycle_visit_types;
        return Array.isArray(listed) && listed.indexOf(visitType) !== -1;
    }

    function newPartsValues() {
        const techs = state.pack.technicians;
        const parts = {
            step: "start",
            site_ids: [],
            customer_key: "",
            trip_date: todayIso(),
            visit_type: "",
            technician_id: techs.length === 1 ? String(techs[0].id) : "",
            units: [],
            report_ids: [],
            notes: "",
            lines: [],
            prefilled: false,
            kitted: [],
        };
        parts.visit_type = startingVisitType(parts);
        return parts;
    }

    function newParts() {
        if (!partsPack()) return;
        const record = {
            id: newId(), kind: "parts", label: KINDS.parts.title, status: "draft",
            updated_at: nowIso(), parts: newPartsValues(), sheet: null, report: null,
        };
        record.report = buildPartsReport(record);
        state.reports.push(record);
        saveReports();
        state.errors = {};
        go(`#report/${encodeURIComponent(record.id)}`);
    }

    /** First time through: the visit line, and each unit's kits. Later, a
        unit ticked since gets its kits and one unticked loses the ones it
        was given - nothing the technician added is touched. */
    function fitLinesToUnits(parts) {
        pruneToUnits(parts);
        if (!parts.prefilled) {
            const first = findUnit(parts.units[0]);
            const prefill = (first && first.parts_prefill) || {};
            const visitItem = isCycleVisitType(parts.visit_type) ? asText(prefill.visit_item) : "";
            parts.lines.unshift(newLine(parts, LINE_VISIT, visitItem, "1", []));
            parts.prefilled = true;
        }
        parts.units.forEach((bq) => {
            if (parts.kitted.indexOf(bq) === -1) addKitLines(parts, findUnit(bq));
        });
    }

    /** Lines keep only units still ticked; a kit line the app added for a
        unit no longer ticked goes with it. */
    function pruneToUnits(parts) {
        parts.lines.forEach((line) => { line.units = line.units.filter((bq) => parts.units.indexOf(bq) !== -1); });
        parts.lines = parts.lines.filter((line) => !(line.auto && !line.units.length));
        parts.kitted = parts.kitted.filter((bq) => parts.units.indexOf(bq) !== -1);
    }

    function addKitLines(parts, unit) {
        if (!unit) return;
        const prefill = unit.parts_prefill || {};
        const kits = Array.isArray(prefill.kit_items) ? prefill.kit_items : [];
        kits.forEach((kit) => {
            if (!findItem(kit.number) || parts.lines.length >= state.pack.parts_sheet.lines.length) return;
            const line = newLine(parts, LINE_KIT, asText(kit.number), asText(kit.quantity) || "1", [String(unit.bq)]);
            line.units = [String(unit.bq)];
            line.auto = true;
            parts.lines.push(line);
        });
        parts.kitted.push(String(unit.bq));
    }

    /* -------- the screens */
    function partsPackFacts() {
        return `<dt>Parts list</dt><dd>${partsSummary()}</dd>`;
    }

    function partsSummary() {
        if (!partsPack()) return "Not in this pack - no checklists";
        const pack = state.pack;
        const provisional = pack.billing.confirmed ? "" : " (provisional)";
        return `<span class="mono">${esc(orDash(asText(pack.parts.version)))}</span> · ${esc(pack.parts.items.length)} items · billing rules <span class="mono">${esc(orDash(asText(pack.billing.version)))}</span>${esc(provisional)}`;
    }

    function renderPartsForm(record) {
        if (!partsPack()) {
            return `<main class="shell shell-form">${pageHead(record.label, "Checklist")}<p>The loaded field pack has no parts list, so this checklist cannot be shown. Load a newer pack on the <a href="#pack">Pack</a> screen.</p></main>`;
        }
        if (!partsCovered(record)) {
            return `<main class="shell shell-form">${pageHead(record.label, "Checklist")}<p>A site on this checklist is not in the loaded field pack. Load the pack it came from on the <a href="#pack">Pack</a> screen.</p></main>`;
        }
        state.currentId = record.id;
        const parts = record.parts;
        const count = Object.keys(state.errors).length;
        const body = parts.step === "lines" ? partsLinesStep(record) : partsStartStep(record);
        return `<main class="shell shell-form">
            <div class="crumb"><a href="#checklists">Checklists</a><span>${esc(record.label)}</span></div>
            ${banners()}
            ${pageHead(parts.step === "lines" ? recordLabel(parts) : "One checklist per trip to one customer", "Checklist", parts.step === "lines" ? "Step 2 of 2 · Lines" : "Step 1 of 2 · The trip")}
            ${partsNotices(parts)}
            ${count ? `<div class="form-error-summary">Nothing was saved. Check the ${count} field${count === 1 ? "" : "s"} marked below.</div>` : ""}
            <form id="parts-form" novalidate autocomplete="off">${body}</form>
        </main>`;
    }

    function partsNotices(parts) {
        let html = "";
        if (!state.pack.billing.confirmed) {
            html += `<p class="hint">The billing rules are provisional - the office may still change what is invoiced.</p>`;
        }
        const agreement = agreementOn(customerSite(parts), parts.trip_date);
        if (agreement.expired) {
            html += `<div class="form-error-summary field-banner">The customer's agreement expired on ${esc(niceDate(agreement.expires))}. This trip is treated as having no agreement - check with the office if that is wrong.</div>`;
        }
        return html;
    }

    function partsStartStep(record) {
        const parts = record.parts;
        const types = state.pack.billing.visit_types || {};
        const typeOptions = Object.keys(types).map((key) => `<option value="${esc(key)}"${parts.visit_type === key ? " selected" : ""}>${esc(types[key])}</option>`).join("");
        const techOptions = state.pack.technicians.map((tech) => `<option value="${esc(tech.id)}"${String(parts.technician_id) === String(tech.id) ? " selected" : ""}>${esc(tech.name)}${tech.initials ? ` (${esc(tech.initials)})` : ""}</option>`).join("");
        return `<div class="form-section">
                <h3>The trip</h3>
                <fieldset class="field parts-sites">
                    <legend class="label">Sites ∗</legend>
                    ${siteBoxes(parts)}
                    ${note(headerName("site_ids"), agreementHint(parts))}
                </fieldset>
                <div class="cols cols-2">
                    <div class="field">
                        <label for="parts-date">Trip date ∗</label>
                        <input class="${inputClass(headerName("trip_date"))}" type="date" id="parts-date" data-head="trip_date" value="${esc(parts.trip_date)}" max="${todayIso()}">
                        ${note(headerName("trip_date"), "The day of the visit - it cannot be in the future.")}
                    </div>
                    <div class="field">
                        <label for="parts-type">Visit type ∗</label>
                        <select class="${inputClass(headerName("visit_type"))}" id="parts-type" data-head="visit_type">${typeOptions}</select>
                        ${note(headerName("visit_type"), "Set from the customer's agreement. Change it when the customer called us out.")}
                    </div>
                </div>
                <div class="field">
                    <label for="parts-tech">Technician ∗</label>
                    <select class="${inputClass(headerName("technician_id"))}" id="parts-tech" data-head="technician_id">
                        <option value="">Choose who did the work</option>${techOptions}
                    </select>
                    ${note(headerName("technician_id"), "This is the signature on the sheet.")}
                </div>
            </div>
            <div class="form-section">
                <h3>Units serviced</h3>
                ${tripUnitBoxes(parts)}
            </div>
            <div id="trip-reports">${tripReportBlock(record)}</div>
            <div class="form-actions">
                <button class="btn btn-primary" type="submit">Next: lines</button>
                <a class="btn btn-ghost" href="#checklists">Back to checklists</a>
                <span class="spacer label">Saved on this iPad as you type.</span>
            </div>`;
    }

    /** Sites as tick boxes, grouped by customer in the pack's order. One
        sheet is one customer's: ticking another customer's site clears the
        ones ticked so far (see `toggleSite`) rather than refusing the tap. */
    function siteBoxes(parts) {
        const groups = [];
        state.pack.sites.forEach((site) => {
            const key = customerKey(site);
            let group = groups.find((each) => each.key === key);
            if (!group) {
                group = { key: key, name: site.customer, sites: [] };
                groups.push(group);
            }
            group.sites.push(site);
        });
        return groups.map((group) => {
            const boxes = group.sites.map((site) => `<label class="field-check"><input type="checkbox" data-trip-site="${esc(site.id)}"${parts.site_ids.indexOf(String(site.id)) !== -1 ? " checked" : ""}> ${esc(orDash(site.label))}</label>`).join("");
            return `<div class="parts-group"><div class="parts-group-head">${esc(orDash(group.name))}</div><div class="parts-units">${boxes}</div></div>`;
        }).join("");
    }

    function agreementHint(parts) {
        const site = customerSite(parts);
        if (!site) return "Tick every site of one customer this trip covered.";
        const agreement = agreementOn(site, parts.trip_date);
        const expires = agreement.expires ? `, until ${niceDate(agreement.expires)}` : "";
        const kind = asText((site.agreement || {}).kind) || AGREEMENT_NONE;
        return `${AGREEMENT_LABEL[kind] || kind}${expires}. One customer per sheet - ticking another customer's site clears these.`;
    }

    /** The units at the ticked sites, under a heading per site. */
    function tripUnitBoxes(parts) {
        const key = headerName("units");
        const sites = tickedSites(parts);
        if (!sites.length) return `<p class="hint">Tick the sites first.</p>${note(key)}`;
        const groups = sites.map((site) => {
            const boxes = siteUnits(site.id).map((unit) => {
                const bq = String(unit.bq);
                return `<label class="field-check"><input type="checkbox" data-trip-unit="${esc(bq)}"${parts.units.indexOf(bq) !== -1 ? " checked" : ""}> ${esc(unit.label || bq)}</label>`;
            }).join("");
            const body = boxes ? `<div class="parts-units">${boxes}</div>` : `<p class="hint">The pack holds no units at this site.</p>`;
            return `<div class="parts-group"><div class="parts-group-head">${esc(orDash(site.label))}</div>${body}</div>`;
        }).join("");
        return `${groups}${note(key, "Tick every unit serviced on this trip. Lines can only go into these.")}`;
    }

    /** The service reports this checklist covers - for a cycle visit only; a
        callout's checklist names its units and nothing more. */
    function tripReportBlock(record) {
        const parts = record.parts;
        if (!isCycleVisitType(parts.visit_type)) return "";
        let body;
        if (!parts.units.length) {
            body = `<p class="hint">Tick the units serviced first.</p>`;
        } else {
            const offered = offeredReports(record);
            const boxes = offered.map((report) => `<label class="field-check"><input type="checkbox" data-trip-report="${esc(report.id)}"${parts.report_ids.indexOf(report.id) !== -1 ? " checked" : ""}> ${esc(reportName(report))} ${badge(report.status)}</label>`).join("");
            body = boxes
                ? `<div class="parts-units parts-reports">${boxes}</div>`
                : `<p class="hint">No service report on this iPad for these units on ${esc(niceDate(parts.trip_date))}. Start each unit's report from Units.</p>`;
            body += unitsWithoutReport(record).map((bq) => `<p class="hint field-no-report">Unit ${esc(unitLabel(bq))} has no service report ticked.</p>`).join("");
        }
        return `<div class="form-section">
                <h3>Service reports on this checklist ∗</h3>
                ${body}
                ${note(REPORTS_ERROR, "Only reports for the ticked units, dated the trip date, are listed. A report can be on one checklist only.")}
            </div>`;
    }

    function unitsWithoutReport(record) {
        const covered = coveredReports(record).map((report) => String(report.bq));
        return record.parts.units.filter((bq) => covered.indexOf(bq) === -1);
    }

    /** Redrawn on its own, so ticking a box never moves the page. */
    function refreshReportBlock(record) {
        const block = document.getElementById("trip-reports");
        if (block) block.innerHTML = tripReportBlock(record);
    }

    function partsLinesStep(record) {
        const parts = record.parts;
        const tech = findTechnician(parts.technician_id);
        const full = parts.lines.length >= state.pack.parts_sheet.lines.length;
        const adds = ADD_BUTTONS.map(([kind, text]) => `<button class="btn btn-secondary" type="button" data-action="add-row" data-kind="${esc(kind)}"${full ? " disabled" : ""}>${esc(text)}</button>`).join("");
        return `<div class="form-section">
                <h3>The trip</h3>
                <dl class="field-facts">
                    <dt>Customer</dt><dd>${esc(orDash(asText((customerSite(parts) || {}).customer)))}</dd>
                    <dt>Sites</dt><dd>${esc(tickedSites(parts).map((site) => orDash(site.label)).join(", "))}</dd>
                    <dt>Date</dt><dd>${esc(niceDate(parts.trip_date))}</dd>
                    <dt>Visit type</dt><dd>${esc(visitTypeLabel(parts.visit_type))}</dd>
                    <dt>Technician</dt><dd>${esc(tech ? tech.name : DASH)}</dd>
                    <dt>Units</dt><dd>${esc(parts.units.map(unitLabel).join(", "))}</dd>
                    ${isCycleVisitType(parts.visit_type) ? `<dt>Service reports</dt><dd>${esc(orDash(coveredReports(record).map(reportName).join(", ")))}</dd>` : ""}
                </dl>
                <p><button class="btn btn-ghost" type="button" data-action="parts-start">Change the trip</button></p>
            </div>
            <div class="form-section">
                <h3>Lines</h3>
                ${parts.lines.length ? "" : note(rowNames(0).number)}
                <div id="parts-rows">${parts.lines.map((line, index) => partsRow(parts, line, index)).join("") || `<p class="hint">No lines yet.</p>`}</div>
                <div class="field-actions parts-add">${adds}</div>
                ${full ? `<p class="hint">The sheet holds ${esc(state.pack.parts_sheet.lines.length)} lines, and they are all in use.</p>` : ""}
            </div>
            <div class="form-section">
                <div class="field">
                    <label for="parts-notes">Notes</label>
                    <textarea class="${inputClass(headerName("notes"))}" id="parts-notes" data-head="notes" rows="4">${esc(parts.notes)}</textarea>
                    ${note(headerName("notes"), "Anything logistics needs to know.")}
                </div>
            </div>
            <div class="form-actions">
                <button class="btn btn-primary" type="submit">Finish</button>
                <a class="btn btn-ghost" href="#checklists">Back to checklists</a>
                <span class="spacer label">Saved on this iPad as you type.</span>
            </div>`;
    }

    function partsRow(parts, line, index) {
        const marked = line.warranty ? " is-warranty" : (isOverruled(parts, line) ? " is-overruled" : "");
        return `<div class="parts-row${marked}" id="parts-row-${index}">
            <div class="parts-row-head">
                <strong>${esc(KIND_LABEL[line.kind] || line.kind)}</strong>
                <button class="btn btn-ghost" type="button" data-action="remove-row" data-row="${index}">Remove</button>
            </div>
            <div class="cols cols-2">${itemField(line, index)}${quantityField(parts, line, index)}</div>
            ${isTripKind(line.kind) ? "" : unitField(parts, line, index)}
            <div class="cols cols-2">${invoiceField(parts, line, index)}${storageField(line, index)}</div>
        </div>`;
    }

    /* -------- the item picker: one box. Tapping it lists every item of the
       line's kind to scroll through; typing narrows the same list. Only a
       tap on the list chooses, so a typed number can never be a stray one. */

    function itemText(item) {
        return item ? `${item.number} – ${item.description}` : "";
    }

    function itemField(line, index) {
        const key = rowNames(index).number;
        const item = findItem(line.number);
        const chosen = item && item.kind === line.kind ? item : null;
        return `<div class="field parts-pick" data-picker="${index}">
            <label for="parts-pick-${index}">Item ∗</label>
            <input class="${inputClass(key)}" id="parts-pick-${index}" value="${esc(itemText(chosen))}" data-pick="${index}" placeholder="Tap to choose, or type to search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
            <div class="parts-pick-list" id="parts-pick-list-${index}" hidden></div>
            ${note(key)}
        </div>`;
    }

    /** Every item of the line's kind whose number or description holds each
        word typed - "o-ring 2.00" finds the 2.00 O-ring. */
    function matchingItems(kind, query) {
        const words = asText(query).toLowerCase().split(/\s+/).filter(Boolean);
        return itemsOfKind(kind).filter((item) => {
            const text = `${item.number} ${item.description}`.toLowerCase();
            return words.every((word) => text.indexOf(word) !== -1);
        });
    }

    function showPicker(input, query) {
        const index = Number(input.getAttribute("data-pick"));
        const parts = currentParts() ? currentParts().parts : null;
        const line = parts ? parts.lines[index] : null;
        const list = document.getElementById(`parts-pick-list-${index}`);
        if (!line || !list) return;
        const items = matchingItems(line.kind, query);
        list.innerHTML = items.length
            ? items.map((item) => `<button class="parts-pick-option${item.number === line.number ? " is-chosen" : ""}" type="button" data-action="pick-item" data-row="${index}" data-number="${esc(item.number)}">${esc(itemText(item))}</button>`).join("")
            : `<p class="hint">Nothing matches. Clear the box to see the whole list.</p>`;
        list.hidden = false;
    }

    /** Close every open list, putting each box back to the item it holds -
        a search that was never picked from changes nothing. */
    function closePickers(except) {
        document.querySelectorAll(".parts-pick-list").forEach((list) => {
            if (list.hidden || (except && except.contains(list))) return;
            list.hidden = true;
            const index = Number(list.id.replace("parts-pick-list-", ""));
            const record = currentParts();
            const line = record ? record.parts.lines[index] : null;
            const input = document.getElementById(`parts-pick-${index}`);
            const item = line ? findItem(line.number) : null;
            if (input) input.value = itemText(item && item.kind === line.kind ? item : null);
        });
    }

    function pickItem(el) {
        const record = currentParts();
        const index = Number(el.getAttribute("data-row"));
        const line = record ? record.parts.lines[index] : null;
        if (!line) return;
        line.number = el.getAttribute("data-number");
        delete state.errors[rowNames(index).number];
        touch(record);
        if (document.activeElement) document.activeElement.blur();
        refreshRow(record.parts, index);
    }

    /** Focus anywhere closes every list but the one it landed in. A click on
        an option moves focus onto it before the click arrives, so closing that
        list too would leave the click nothing to land on (2026-10-01). Only
        focus on the box itself opens and clears it. */
    function onFocusIn(event) {
        const target = event.target;
        const picker = target.closest ? target.closest(".parts-pick") : null;
        closePickers(picker);
        const input = target.closest ? target.closest("[data-pick]") : null;
        if (input) {
            input.value = "";
            showPicker(input, "");
        }
    }

    /** A mouse press on an option keeps focus in the box, so the box is
        not left and the list stays put while the click lands. */
    function onMouseDown(event) {
        const target = event.target;
        if (target.closest && target.closest(".parts-pick-option")) event.preventDefault();
    }

    function totalHint(parts, line) {
        if (isTripKind(line.kind)) return "Once for the whole trip, however many units.";
        const count = lineUnits(parts, line).length;
        return `Per unit · × ${count} unit${count === 1 ? "" : "s"} = ${totalQuantity(parts, line) || DASH}`;
    }

    function quantityField(parts, line, index) {
        const key = rowNames(index).quantity;
        const error = state.errors[key];
        return `<div class="field">
            <label for="parts-qty-${index}">Quantity ∗</label>
            <input class="${inputClass(key)}" id="parts-qty-${index}" inputmode="decimal" value="${esc(line.quantity)}" data-row="${index}" data-cell="quantity" autocomplete="off">
            ${error ? note(key) : `<div class="hint" data-total="${index}">${esc(totalHint(parts, line))}</div>`}
        </div>`;
    }

    function unitField(parts, line, index) {
        const key = rowNames(index).units;
        if (parts.units.length === 1) {
            return `<div class="field"><span class="label">Unit</span><div>${esc(unitLabel(parts.units[0]))}</div>${note(key)}</div>`;
        }
        const boxes = parts.units.map((bq) => `<label class="field-check"><input type="checkbox" data-row="${index}" data-unit="${esc(bq)}"${line.units.indexOf(bq) !== -1 ? " checked" : ""}> ${esc(unitLabel(bq))}</label>`).join("");
        return `<fieldset class="field parts-units">
            <legend class="label">Units it went into ∗</legend>
            ${boxes}
            <button class="btn btn-ghost" type="button" data-action="row-all" data-row="${index}">All ${esc(parts.units.length)}</button>
            ${note(key)}
        </fieldset>`;
    }

    function invoiceField(parts, line, index) {
        const key = rowNames(index).invoice;
        const rule = ruleFor(parts, line.kind);
        const overruled = isOverruled(parts, line);
        const option = (value, text) => `<option value="${value}"${line.invoice === value ? " selected" : ""}>${text}</option>`;
        let why = overruled
            ? `<strong>Overruled</strong> - the rule says ${answerLabel(rule.invoice)}: ${esc(rule.reason)}`
            : esc(rule.reason);
        if (line.warranty) why = "Garanti - not invoiced";
        return `<div class="field">
            <label for="parts-inv-${index}">Invoice</label>
            <select class="${inputClass(key)}${overruled ? " parts-overruled" : ""}" id="parts-inv-${index}" data-row="${index}" data-cell="invoice"${line.warranty ? " disabled" : ""}>
                ${option("yes", "Yes")}${option("no", "No")}
            </select>
            ${state.errors[key] ? note(key) : `<div class="hint">${why}</div>`}
            ${warrantyBox(line, index)}
        </div>`;
    }

    /** The Garanti tick under Invoice. A pack made before it has no field
        name for it - the platform of that day would not read one - so none. */
    function warrantyBox(line, index) {
        const key = rowNames(index).warranty;
        if (!key) return "";
        return `<label class="field-check parts-warranty"><input type="checkbox" data-row="${index}" data-cell="warranty"${line.warranty ? " checked" : ""}> Garanti - covered by warranty</label>${note(key)}`;
    }

    /** The pack's "No storage" answer, or null from a pack made before it was asked. */
    function noStorage() {
        return state.pack.parts.no_storage || null;
    }

    /** Where a unit line was taken from must be answered; a trip line has no box.
        "No storage" sits last, so the real locations are read past first. */
    function storageField(line, index) {
        if (isTripKind(line.kind)) return "";
        const key = rowNames(index).storage;
        const places = state.pack.parts.storage_locations || [];
        const none = noStorage();
        const option = (value, text) => `<option value="${esc(value)}"${line.storage === value ? " selected" : ""}>${esc(text)}</option>`;
        const options = places.map((place) => option(place, place)).join("") + (none ? option(none.value, none.label) : "");
        return `<div class="field">
            <label for="parts-store-${index}">Taken from</label>
            <select class="${inputClass(key)}" id="parts-store-${index}" data-row="${index}" data-cell="storage">
                <option value="">${none ? "Choose…" : DASH}</option>${options}
            </select>
            ${note(key)}
        </div>`;
    }

    /* -------- editing */
    function currentParts() {
        const record = currentRecord();
        return record && kindFor(record).coversReports ? record : null;
    }

    function onPartsEdit(target, isChange) {
        const record = currentParts();
        if (!record) return;
        if (target.hasAttribute("data-pick")) {
            // Typing searches; only a tap on the list chooses an item.
            if (!isChange) showPicker(target, target.value);
            return;
        }
        const parts = record.parts;
        let redraw = false;
        if (target.hasAttribute("data-head")) {
            // A select fires input before change, so the edit lands on the
            // first and the screen is redrawn on the second.
            const key = target.getAttribute("data-head");
            editHead(record, key, target.value);
            pruneReports(record);
            redraw = isChange && ["trip_date", "visit_type"].indexOf(key) !== -1;
        } else if (target.hasAttribute("data-trip-site")) {
            toggleSite(record, target.getAttribute("data-trip-site"), target.checked);
            redraw = isChange;
        } else if (target.hasAttribute("data-trip-unit")) {
            setMember(parts.units, target.getAttribute("data-trip-unit"), target.checked);
            parts.units = tripUnits(parts).map((unit) => String(unit.bq)).filter((bq) => parts.units.indexOf(bq) !== -1);
            pruneReports(record);
            if (isChange) refreshReportBlock(record);
        } else if (target.hasAttribute("data-trip-report")) {
            setMember(parts.report_ids, target.getAttribute("data-trip-report"), target.checked);
            pruneReports(record);
            delete state.errors[REPORTS_ERROR];
            if (isChange) refreshReportBlock(record);
        } else if (target.hasAttribute("data-unit")) {
            const line = parts.lines[Number(target.getAttribute("data-row"))];
            if (line) setMember(line.units, target.getAttribute("data-unit"), target.checked);
            refreshTotal(parts, Number(target.getAttribute("data-row")));
        } else if (target.hasAttribute("data-cell")) {
            editCell(parts, target, isChange);
        } else {
            return;
        }
        touch(record);
        if (redraw) render();
    }

    function setMember(list, value, present) {
        const at = list.indexOf(value);
        if (present && at === -1) list.push(value);
        if (!present && at !== -1) list.splice(at, 1);
    }

    /** The date and the visit type re-apply the rule to every line nobody
        has overruled. */
    function editHead(record, key, value) {
        const parts = record.parts;
        parts[key] = value;
        if (key === "trip_date" || key === "visit_type") applyRules(parts);
    }

    /** Tick or untick a site. A site of another customer starts the sheet
        again - the sites, units and lines belonged to the old customer, and
        the visit type follows the new one's agreement. Unticking a site drops
        its units and the kit lines the app gave them; lines the technician
        added stay, holding only units still ticked. */
    function toggleSite(record, id, ticked) {
        const parts = record.parts;
        const site = findSite(id);
        if (!site) return;
        const key = customerKey(site);
        const newCustomer = ticked && sheetCustomerKey(parts) !== key;
        if (newCustomer) {
            if (sheetCustomerKey(parts)) startAgain(parts);
            parts.customer_key = key;
        }
        setMember(parts.site_ids, String(site.id), ticked);
        parts.site_ids = tickedSites(parts).map((each) => String(each.id));
        const only = siteUnits(site.id);
        // A site with one unit: ticking the site means that unit was serviced.
        if (ticked && only.length === 1) setMember(parts.units, String(only[0].bq), true);
        const here = tripUnits(parts).map((unit) => String(unit.bq));
        parts.units = parts.units.filter((bq) => here.indexOf(bq) !== -1);
        pruneToUnits(parts);
        pruneReports(record);
        if (newCustomer) {
            parts.visit_type = startingVisitType(parts);
            applyRules(parts);
        }
        record.label = recordLabel(parts);
    }

    function startAgain(parts) {
        parts.site_ids = [];
        parts.units = [];
        parts.report_ids = [];
        parts.lines = [];
        parts.kitted = [];
        parts.prefilled = false;
    }

    function editCell(parts, target, isChange) {
        const index = Number(target.getAttribute("data-row"));
        const line = parts.lines[index];
        if (!line) return;
        const cell = target.getAttribute("data-cell");
        if (cell === "invoice") {
            if (line.warranty) return;
            line.invoice = target.value;
            line.manual = target.value !== ruleFor(parts, line.kind).invoice;
            line.manual_invoice = line.manual ? target.value : "";
            refreshRow(parts, index);
            return;
        }
        if (cell === "warranty") {
            setWarranty(parts, index, target.checked);
            return;
        }
        line[cell] = target.value;
        if (cell === "quantity") refreshTotal(parts, index);
    }

    /** Garanti ticked: not invoiced, whatever the rule. Unticked: back to the
        rule - or to the technician's own yes or no, if he had overruled it. */
    function setWarranty(parts, index, ticked) {
        const line = parts.lines[index];
        if (!line || Boolean(line.warranty) === ticked) return;
        line.warranty = ticked;
        applyRule(parts, line);
        delete state.errors[rowNames(index).warranty];
        refreshRow(parts, index);
    }

    function refreshTotal(parts, index) {
        const hint = document.querySelector(`[data-total="${index}"]`);
        if (hint && parts.lines[index]) hint.textContent = totalHint(parts, parts.lines[index]);
    }

    function refreshRow(parts, index) {
        const row = document.getElementById(`parts-row-${index}`);
        if (row && parts.lines[index]) row.outerHTML = partsRow(parts, parts.lines[index], index);
    }

    function addRow(kind) {
        const record = currentParts();
        if (!record || !KIND_LABEL[kind]) return;
        const parts = record.parts;
        if (parts.lines.length >= state.pack.parts_sheet.lines.length) return;
        parts.lines.push(newLine(parts, kind, "", kind === LINE_VISIT ? "1" : "", []));
        touch(record);
        render();
        const input = document.getElementById(`parts-pick-${parts.lines.length - 1}`);
        if (input) {
            input.scrollIntoView({ block: "center" });
            input.focus();
        }
    }

    /** Removing a line moves every line after it up a row, so the messages
        about rows no longer fit and are cleared. */
    function removeRow(index) {
        const record = currentParts();
        if (!record || !record.parts.lines[index]) return;
        record.parts.lines.splice(index, 1);
        state.errors = {};
        touch(record);
        render();
    }

    function allUnits(index) {
        const record = currentParts();
        const line = record ? record.parts.lines[index] : null;
        if (!line) return;
        line.units = record.parts.units.slice();
        touch(record);
        refreshRow(record.parts, index);
    }

    function toStart() {
        const record = currentParts();
        if (!record) return;
        record.parts.step = "start";
        state.errors = {};
        touch(record);
        render();
        window.scrollTo(0, 0);
    }

    function toLines() {
        const record = currentParts();
        if (!record) return;
        pruneReports(record);
        state.errors = tripErrors(record.parts);
        if (!Object.keys(state.errors).length) {
            fitLinesToUnits(record.parts);
            record.parts.step = "lines";
        }
        touch(record);
        render();
        window.scrollTo(0, 0);
    }

    function submitParts() {
        const record = currentParts();
        if (record && record.parts.step === "lines") finishParts();
        else toLines();
    }

    /** The checklist form's submit. Return in an item search box means
        "search", never "finish the sheet". */
    function submitPartsForm() {
        const active = document.activeElement;
        if (active && active.hasAttribute && active.hasAttribute("data-pick")) return;
        submitParts();
    }

    /* -------- validation: the platform's messages, word for word */
    function tripErrors(parts) {
        const errors = {};
        const types = state.pack.billing.visit_types || {};
        checkSites(parts, errors);
        checkTripDate(asText(parts.trip_date).trim(), errors);
        if (!parts.visit_type) errors[headerName("visit_type")] = "Visit type is required.";
        else if (!Object.prototype.hasOwnProperty.call(types, parts.visit_type)) errors[headerName("visit_type")] = "Choose a visit type from the list.";
        if (!parts.technician_id) errors[headerName("technician_id")] = "Technician is required.";
        else if (!findTechnician(parts.technician_id)) errors[headerName("technician_id")] = "That technician is not in the platform. Choose one from the list.";
        if (!parts.units.length) errors[headerName("units")] = "Tick the units serviced on this trip.";
        else if (isCycleVisitType(parts.visit_type) && !parts.report_ids.length) {
            errors[REPORTS_ERROR] = "Tick the service reports this checklist covers - at least one.";
        }
        checkLength(headerName("notes"), asText(parts.notes).trim(), PARTS_NOTES_MAX, errors);
        return errors;
    }

    function checkSites(parts, errors) {
        const key = headerName("site_ids");
        const customers = tickedSites(parts).map(customerKey).filter((each, at, all) => all.indexOf(each) === at);
        if (!parts.site_ids.length) errors[key] = "Site is required.";
        else if (!parts.site_ids.every((id) => Boolean(findSite(id)))) errors[key] = "That site is not in the platform. Choose one from the list.";
        else if (customers.length > 1) errors[key] = "These sites belong to different customers - make one sheet per customer.";
    }

    function checkTripDate(value, errors) {
        const key = headerName("trip_date");
        if (!value) errors[key] = "Trip date is required.";
        else if (!isIsoDate(value)) errors[key] = "Use the date format YYYY-MM-DD, or leave it blank.";
        else if (value > todayIso()) errors[key] = "Parts cannot be used on a trip that has not happened yet.";
    }

    function lineErrors(parts, line, index, errors) {
        const names = rowNames(index);
        const item = findItem(line.number);
        if (!asText(line.number).trim()) errors[names.number] = "Choose an item, or clear this row.";
        else if (!item) errors[names.number] = "That item is not in the parts list. Choose one from the list.";
        else if (item.kind !== line.kind) errors[names.number] = `That is not a ${asText(KIND_LABEL[line.kind]).toLowerCase()} item. Choose one from this line's list.`;
        if (!asText(line.quantity).trim()) errors[names.quantity] = "Quantity is required.";
        else if (quantityNumber(line.quantity) === null) errors[names.quantity] = "Give a quantity above zero, with at most two decimals - 1, 1.5 or 1,5.";
        if (!isTripKind(line.kind) && !lineUnits(parts, line).length) errors[names.units] = "Choose the units this went into.";
        if (line.invoice !== "yes" && line.invoice !== "no") errors[names.invoice] = "Say whether this line is invoiced - yes or no.";
        if (line.warranty && line.invoice === "yes" && names.warranty) errors[names.warranty] = "A Garanti line is not invoiced.";
        if (isTripKind(line.kind)) return;
        const places = state.pack.parts.storage_locations || [];
        const none = noStorage();
        if (none && !line.storage) errors[names.storage] = `Choose where it was taken from, or ${none.label}.`;
        else if (line.storage && places.indexOf(line.storage) === -1 && !(none && line.storage === none.value)) errors[names.storage] = "Choose a storage location from the list.";
    }

    function validateParts(parts) {
        const errors = tripErrors(parts);
        const filled = parts.lines.filter(isFilled);
        parts.lines.forEach((line, index) => { if (isFilled(line)) lineErrors(parts, line, index, errors); });
        if (!filled.length) errors[rowNames(0).number] = "Add at least one line - the visit, at least.";
        return errors;
    }

    function finishParts() {
        const record = currentParts();
        if (!record || !packCovers(record)) return;
        const parts = record.parts;
        pruneReports(record);
        state.errors = validateParts(parts);
        if (Object.keys(state.errors).length) {
            if (Object.keys(tripErrors(parts)).length) parts.step = "start";
            touch(record);
            render();
            return;
        }
        record.status = "finished";
        record.sheet = buildPartsSheet(record);
        touch(record);
        go(`#finished/${encodeURIComponent(record.id)}`);
    }

    /* -------- the outputs */

    /** The report data file: every header field and every one of the pack's
        rows present, blank or not, and every value a string. A line's units
        are the BQ serials, space-separated - a serial never holds a space. */
    function buildPartsReport(record) {
        const parts = record.parts;
        const sheet = state.pack.parts_sheet;
        const head = { site_ids: parts.site_ids.join(" "), trip_date: parts.trip_date, visit_type: parts.visit_type,
            technician_id: parts.technician_id, units: parts.units.join(" "), notes: parts.notes };
        const fields = {};
        Object.keys(sheet.header).forEach((key) => { fields[asText(sheet.header[key])] = asText(head[key]).trim(); });
        sheet.lines.forEach((names, index) => {
            const line = parts.lines[index];
            const values = line && isFilled(line) ? rowValues(parts, line) : {};
            Object.keys(names).forEach((part) => { fields[asText(names[part])] = asText(values[part]).trim(); });
        });
        return {
            format: REPORT_FORMAT,
            version: FORMAT_VERSION,
            kind: "parts",
            customer_id: asText((customerSite(parts) || {}).customer_id),
            // The service reports this checklist covers. The platform matches
            // parts to the unit's visit on the trip date and reads this not yet.
            service_reports: coveredReports(record).map((report) => ({
                bq: asText(report.bq),
                event_date: asText(report.values.event_date).trim(),
                event_id: asText(report.values.event_id).trim(),
            })),
            made_at: nowIso(),
            parts_version: asText(state.pack.parts.version),
            billing_version: asText(state.pack.billing.version),
            pack_made_on: asText(state.pack.made_on),
            fields: fields,
        };
    }

    function rowValues(parts, line) {
        return { number: line.number, quantity: line.quantity, units: lineUnits(parts, line).join(" "),
            invoice: line.warranty ? "no" : line.invoice, warranty: line.warranty ? "yes" : "",
            storage: isTripKind(line.kind) ? "" : line.storage };
    }

    /** Where a line came from, in words - the platform's `storage_text`. */
    function storageText(line) {
        if (isTripKind(line.kind)) return DASH;
        const none = noStorage();
        return none && line.storage === none.value ? none.label : orDash(line.storage);
    }

    /** The logistics sheet, frozen at Finish like the other reports. */
    function buildPartsSheet(record) {
        const parts = record.parts;
        const site = customerSite(parts) || {};
        const tech = findTechnician(parts.technician_id) || {};
        const agreement = agreementOn(site, parts.trip_date);
        return {
            kind: "parts",
            customer: orDash(site.customer),
            sites: orDash(tickedSites(parts).map((each) => asText(each.label)).join(", ")),
            trip_date: niceDate(parts.trip_date),
            visit_type: orDash(visitTypeLabel(parts.visit_type)),
            technician: orDash(asText(tech.initials) || asText(tech.name)),
            agreement: agreement.expired
                ? `Expired ${niceDate(agreement.expires)} - none`
                : (AGREEMENT_LABEL[agreement.kind] || agreement.kind),
            units: parts.units.map(unitLabel),
            rows: parts.lines.filter(isFilled).map((line) => sheetRow(parts, line)),
            notes: asText(parts.notes).split(/\r?\n/).map((text) => text.trim()).filter(Boolean),
            billing_version: orDash(asText(state.pack.billing.version)),
            parts_version: orDash(asText(state.pack.parts.version)),
            provisional: !state.pack.billing.confirmed,
        };
    }

    function sheetRow(parts, line) {
        const item = findItem(line.number) || {};
        const trip = isTripKind(line.kind);
        const quantity = asText(line.quantity).trim().replace(",", ".");
        return {
            kind: KIND_LABEL[line.kind] || line.kind,
            number: asText(line.number).trim(),
            description: orDash(item.description),
            per_unit: trip ? DASH : quantity,
            units: trip ? "Whole trip" : lineUnits(parts, line).map(unitLabel).join(", "),
            total: totalQuantity(parts, line) || quantity,
            invoice: line.warranty ? "No – Garanti" : answerLabel(line.invoice),
            overruled: isOverruled(parts, line),
            warranty: Boolean(line.warranty),
            storage: storageText(line),
        };
    }

    function partsSheetMarkup(sheet) {
        // A sheet frozen before a trip could cover several sites holds `site`.
        const sites = sheet.sites || sheet.site;
        const info = [["Customer", sheet.customer], ["Sites", sites], ["Date", sheet.trip_date],
            ["Visit type", sheet.visit_type], ["Technician", sheet.technician], ["Agreement", sheet.agreement]];
        const body = sheet.rows.map((row) => `<tr>
                <td>${esc(row.kind)}</td><td class="mono">${esc(row.number)}</td><td>${esc(row.description)}</td>
                <td class="num">${esc(row.per_unit)}</td><td>${esc(row.units)}</td><td class="num"><strong>${esc(row.total)}</strong></td>
                <td class="result">${esc(row.invoice)}${row.overruled ? " ∗" : ""}</td><td>${esc(row.storage)}</td>
            </tr>`).join("");
        const overruled = sheet.rows.some((row) => row.overruled);
        return `<article class="report-sheet field-sheet parts-sheet">
            <header class="report-head">
                <span class="brand-text">BactiQuant</span>
                <div class="title"><h1>Parts used</h1><div>${esc(sheet.customer)} · ${esc(sheet.trip_date)}</div></div>
            </header>
            <section class="report-info">${info.map(([label, value]) => `<div><b>${esc(label)}</b>${esc(value)}</div>`).join("")}</section>
            <section class="report-section">
                <h2>Units serviced (${esc(sheet.units.length)})</h2>
                <p>${esc(sheet.units.join(", "))}</p>
            </section>
            <section class="report-section">
                <h2>Lines</h2>
                <table class="report-table">
                    <thead><tr><th>Type</th><th>Item no.</th><th>Description</th><th>Qty per unit</th><th>Units</th><th>Total</th><th>Invoice</th><th>Storage</th></tr></thead>
                    <tbody>${body}</tbody>
                </table>
                ${overruled ? `<p class="parts-foot">∗ Overruled by the technician - the billing rule said otherwise.</p>` : ""}
            </section>
            <section class="report-section">
                <h2>Notes</h2>
                ${sheet.notes.length ? sheet.notes.map((text) => `<p>${esc(text)}</p>`).join("") : "<p>None.</p>"}
            </section>
            <footer class="report-foot">
                <span>Billing rules ${esc(sheet.billing_version)}${sheet.provisional ? " (provisional)" : ""} · parts list ${esc(sheet.parts_version)}</span>
            </footer>
        </article>`;
    }

    /* ---------------------------------------------------------------- Checklists screen
       The service reports still waiting for a checklist, then every checklist
       on this iPad, and the one button that starts a new checklist. */
    function renderChecklists() {
        const head = pageHead("On this iPad", "Checklists");
        if (!state.pack) return `<main class="shell">${banners()}${head}${noPack()}</main>`;
        if (!partsPack()) {
            return `<main class="shell">${banners()}${head}<p>The loaded field pack has no parts list, so no checklist can be made. Load a newer pack on the <a href="#pack">Pack</a> screen.</p></main>`;
        }
        const newest = (a, b) => String(b.updated_at).localeCompare(String(a.updated_at));
        const waiting = state.reports.filter((record) => kindFor(record).heldByChecklist
            && !record.sent_before_checklists && !checklistOf(record)).sort(newest);
        const made = checklists().sort(newest);
        return `<main class="shell">
            ${banners()}
            ${head}
            <div class="field-actions parts-entry">
                <button class="btn btn-primary" type="button" data-action="new-parts">Generate checklist</button>
            </div>
            <h2 class="field-subhead">Service reports without a checklist (${esc(waiting.length)})</h2>
            ${waiting.length ? waitingTable(waiting) : `<p class="hint">Every service report on this iPad is on a checklist.</p>`}
            <h2 class="field-subhead">Checklists on this iPad (${esc(made.length)})</h2>
            ${made.length ? checklistTable(made) : `<p class="hint">No checklists on this iPad yet.</p>`}
        </main>`;
    }

    function openButton(record) {
        return `<button class="btn btn-secondary" type="button" data-action="open-report" data-id="${esc(record.id)}">Open</button>`;
    }

    function waitingTable(records) {
        const rows = records.map((record) => {
            const place = unitPlace(record);
            return `<tr>
                <td data-th="Unit"><strong>${esc(record.label)}</strong>${place ? `<br><span class="muted">${esc(place)}</span>` : ""}</td>
                <td data-th="Date">${esc(niceDate(asText((record.values || {}).event_date)))}</td>
                <td data-th="Status">${badge(record.status)}</td>
                <td data-th=""><div class="field-actions">${openButton(record)}</div></td>
            </tr>`;
        }).join("");
        return `<div class="table-wrap"><table class="table responsive field-waiting">
            <thead><tr><th>Unit</th><th>Date</th><th>Status</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
        </table></div>`;
    }

    function checklistTable(records) {
        const rows = records.map((record) => {
            const parts = record.parts;
            const reports = coveredReports(record).map((report) => report.label).join(", ");
            return `<tr data-checklist="${esc(record.id)}">
                <td data-th="Customer and sites"><strong>${esc(record.label)}</strong></td>
                <td data-th="Date">${esc(niceDate(asText(parts.trip_date)))}</td>
                <td data-th="Visit type">${esc(orDash(visitTypeLabel(parts.visit_type)))}</td>
                <td data-th="Units">${esc(orDash(parts.units.map(unitLabel).join(", ")))}</td>
                <td data-th="Service reports">${esc(orDash(reports))}</td>
                <td data-th="Status">${badge(record.status)}</td>
                <td data-th=""><div class="field-actions">${openButton(record)}</div></td>
            </tr>`;
        }).join("");
        return `<div class="table-wrap"><table class="table responsive field-checklists">
            <thead><tr><th>Customer and sites</th><th>Date</th><th>Visit type</th><th>Units</th><th>Service reports</th><th>Status</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
        </table></div>`;
    }

    /* ---------------------------------------------------------------- Reports screen */
    function renderReports() {
        const records = state.reports.slice().sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
        const body = records.length
            ? `<div class="table-wrap"><table class="table responsive field-reports">
                <thead><tr><th>Unit or site</th><th>Report</th><th>Date</th><th>Status</th><th>Last changed</th><th></th></tr></thead>
                <tbody>${records.map(reportRow).join("")}</tbody>
            </table></div>`
            : `<p>No reports on this iPad yet. Start one from <a href="#units">Units</a>.</p>`;
        return `<main class="shell">
            ${banners()}
            ${pageHead("On this iPad", "Reports", `${records.length} report${records.length === 1 ? "" : "s"}`)}
            ${body}
        </main>`;
    }

    function reportRow(record) {
        const kind = kindFor(record);
        const date = kind.dateOf(record);
        const id = esc(record.id);
        const actions = state.confirmDelete === record.id ? deleteConfirm(record) : `
            <button class="btn btn-secondary" type="button" data-action="open-report" data-id="${id}">Open</button>
            <button class="btn btn-ghost" type="button" data-action="ask-delete" data-id="${id}">Delete</button>`;
        const place = unitPlace(record);
        return `<tr>
            <td data-th="Unit or site"><strong>${esc(record.label)}</strong>${place ? `<br><span class="muted">${esc(place)}</span>` : ""}</td>
            <td data-th="Report">${esc(kind.title)}</td>
            <td data-th="Date">${esc(date)}</td>
            <td data-th="Status">${badge(record.status)}</td>
            <td data-th="Last changed">${esc(niceStamp(record.updated_at))}</td>
            <td data-th=""><div class="field-actions">${actions}</div></td>
        </tr>`;
    }

    /** "Customer · Site" under a unit's report, so a technician who cannot
        recall the serial knows it by its customer (Enzo, 2026-11-18). Read from
        the pack, so reports started before this get it too; the record's own
        copy stands in when the pack no longer holds the unit. A parts sheet has
        no unit - its label already names the customer. */
    function unitPlace(record) {
        if (!record.bq) return "";
        const unit = findUnit(record.bq);
        const customer = unit ? asText(unit.customer) : asText(record.customer);
        const site = unit ? asText(unit.site) : asText(record.site);
        return [customer, site].filter(Boolean).join(" · ");
    }

    function deleteConfirm(record) {
        let warning = record.status === "finished" ? " It has not been marked as sent." : "";
        warning += kindFor(record).deleteWarning(record);
        const id = esc(record.id);
        return `<span class="error">Delete this report? This cannot be undone.${esc(warning)}</span>
            <button class="btn btn-primary field-danger" type="button" data-action="confirm-delete" data-id="${id}">Delete</button>
            <button class="btn btn-ghost" type="button" data-action="cancel-delete">Keep it</button>`;
    }

    /** Deleting a checklist holds its reports again - it says how many. */
    function partsDeleteWarning(record) {
        const losing = coveredReports(record).length;
        if (!losing) return "";
        return ` ${losing} service report${losing === 1 ? "" : "s"} will lose ${losing === 1 ? "its" : "their"} checklist and cannot be shared until on another.`;
    }

    function openReport(id) {
        const record = findRecord(id);
        if (!record) return;
        state.errors = {};
        go(record.status === "draft" ? `#report/${encodeURIComponent(id)}` : `#finished/${encodeURIComponent(id)}`);
    }

    function deleteReport(id) {
        state.reports = state.reports.filter((record) => record.id !== id);
        state.confirmDelete = "";
        saveReports();
        showFlash("Report deleted.");
    }

    /* ---------------------------------------------------------------- validation of normalisation
       A technician checks on site that a unit's photo unit reads as its
       normalisation says it should, and the app works the factor out as the
       readings are typed (BqolValidation, validation.js - the platform's own
       rule, written a second time). Every number, limit, word and field name
       comes from the pack's `validation` entry; this section spells none of
       them. Its form has an id of its own, so its inputs reach it and no
       other kind's. The record's `values` hold every field of the data file;
       `rows_shown` is how many solution rows the form draws.

       The sheet's chart is drawn here for the screen and in report-pdf.js for
       the PDF, from the one geometry in validation.js. Change the look in one,
       change it in the other (the platform's validation_chart.py keeps the
       same rule). */
    const SOURCE_PACK = "bactibrain";
    const SOURCE_TYPED = "product_manager";
    const APPROVE_TECHNICIAN = "technician";
    const APPROVE_MANAGER = "product_manager";
    /* The chart's boxes and the room around its plot, in SVG units: validation_chart.py's own
       numbers, so the iPad lays the chart out as BactiBrain does - the legend below the plot,
       under the axis name. Change one, change the other. */
    const CHART_VIEW = { width: 640, height: 330, left: 52, right: 14, top: 22, bottom: 67 };
    const SHEET_VIEW = Object.assign({}, CHART_VIEW, { width: 340, height: 260 });   // beside the result, on half an A4 page
    const CHART_PLACE = { tick: 4, xTickText: 13, xLabelDrop: 30, yTickText: 6, baseline: 3,
        legendTop: 46, legendStep: 13, legendLine: 22, legendGap: 5 };
    /* The readings table's columns in print order - views.VALIDATION_READINGS_COLUMNS; each
       one's head is the document's `head_<name>`. */
    const READINGS_COLUMNS = ["solution", "turner", "tops", "average", "concentration",
        "predicted", "corrected", "mean", "sd", "cv"];
    /* Where the current factor came from, as the document's word for it. */
    const SOURCE_WORD = { [SOURCE_PACK]: "source_bactibrain", [SOURCE_TYPED]: "source_product_manager" };

    /** The pack's validation entry, or null: an older pack has none - or none of
        the document's words - and then no validation is offered, never an error. */
    function validationPack() {
        const entry = state.pack && state.pack.validation;
        if (!entry || !entry.fields || !Array.isArray(entry.fields.solutions) || !window.BqolValidation) return null;
        if (!entry.document || !entry.document.text) return null;
        return entry;
    }

    function validationCovered() {
        return Boolean(validationPack());
    }

    /** Every name of the form, from the pack: the header's, then each row's. */
    function validationFieldNames(entry) {
        const names = Object.keys(entry.fields.header).map((key) => entry.fields.header[key]);
        entry.fields.solutions.concat([entry.fields.blank]).forEach((row) => names.push(row.turner, ...row.tops));
        return names;
    }

    function technicianInitials() {
        const list = state.pack && Array.isArray(state.pack.technicians) ? state.pack.technicians : null;
        return list ? list.map((tech) => asText(tech.initials)).filter(Boolean) : null;
    }

    /** What a new validation starts with: today, the unit's optics serial and
        current factor from the pack, the Turner's model as the pack names it. */
    function validationValues(unit) {
        const entry = validationPack();
        const header = entry.fields.header;
        const values = {};
        validationFieldNames(entry).forEach((name) => { values[name] = ""; });
        const known = unit.current_factor || null;
        values[header.performed_on] = todayIso();
        values[header.optics_serial] = asText(unit.photosensor_serial);
        values[header.turner_model] = asText(entry.instruments.turner);
        values[header.current_factor] = known ? asText(known.value) : "";
        values[header.current_factor_source] = known ? SOURCE_PACK : "";
        return values;
    }

    function validationDay(values) {
        const entry = validationPack();
        return entry && values ? asText(values[entry.fields.header.performed_on]).trim() : "";
    }

    function validationResult(record) {
        const entry = validationPack();
        const readings = window.BqolValidation.readingsFrom(record.values, entry);
        return { readings: readings, result: window.BqolValidation.calculate(readings, entry) };
    }

    /** The validation's data file - every field of the pack's names, as typed,
        and what the iPad showed, for the platform to hold its own answer to. */
    function buildValidationReport(record) {
        const entry = validationPack();
        const values = record.values || {};
        const header = entry.fields.header;
        const fields = {};
        validationFieldNames(entry).forEach((name) => { fields[name] = asText(values[name]).trim(); });
        if (fields[header.approval] !== APPROVE_MANAGER) fields[header.approved_by] = "";
        const worked = validationResult(record).result;
        return {
            format: REPORT_FORMAT,
            version: FORMAT_VERSION,
            kind: "validation",
            bq: record.bq,
            made_at: nowIso(),
            pack_made_on: asText(state.pack.made_on),
            method_version: asText(entry.method_version),
            method: Object.assign({}, entry.method),
            template_revision: asText(entry.template_revision),
            app_result: { factor_text: worked.factor_text, flags: worked.flags.slice() },
            fields: fields,
        };
    }

    function validateValidation(record) {
        return window.BqolValidation.check(record.values, validationPack(), todayIso(), technicianInitials());
    }

    // --- the buttons

    function validationButtons(unit) {
        if (!validationCovered()) return "";
        const resume = Boolean(draftFor(String(unit.bq), "validation"));
        return unitButton(unit, "btn-secondary", "open-validation", resume ? "Resume validation" : "Validation");
    }

    function openValidation(bq) {
        const unit = findUnit(bq);
        if (!unit || !validationCovered()) return;
        const record = draftFor(bq, "validation") || newRecord(unit, "validation");
        state.errors = {};
        go(`#report/${encodeURIComponent(record.id)}`);
    }

    function validationPackFacts() {
        const entry = validationPack();
        if (!entry) return "";   // an older pack: no row, as no button
        return `<dt>Validation of Normalisation</dt><dd>${esc(`Method ${asText(entry.method_version)}`)}</dd>`;
    }

    // --- the form

    /** How many solution rows to draw: the minimum, the ones added, and every row that holds something. */
    function rowsShown(record, entry) {
        let shown = Math.max(entry.min_solutions, Number(record.rows_shown) || 0);
        entry.fields.solutions.forEach((row, index) => {
            if ([row.turner, ...row.tops].some((name) => asText(record.values[name]).trim())) {
                shown = Math.max(shown, index + 1);
            }
        });
        return Math.min(shown, entry.max_solutions);
    }

    function renderValidationForm(record, unit) {
        const entry = validationPack();
        if (!entry) {
            return `<main class="shell shell-form">${pageHead(record.label, "Validation of Normalisation")}<p>The loaded field pack has no validation, so this form cannot be shown. Load a newer pack on the <a href="#pack">Pack</a> screen.</p></main>`;
        }
        state.currentId = record.id;
        const count = Object.keys(state.errors).length;
        return `<main class="shell shell-form">
            <div class="crumb"><a href="#units">Units</a><span>${esc(record.label)} · Validation of Normalisation</span></div>
            ${banners()}
            ${pageHead(`${orDash(unit.customer)} · ${orDash(unit.site)}`, "Validation of Normalisation", "Required fields marked ∗")}
            ${count ? `<div class="form-error-summary">Nothing was saved. Check the ${count} field${count === 1 ? "" : "s"} marked below.</div>` : ""}
            <form id="validation-form" novalidate autocomplete="off">
                ${validationUnitSection(record, entry)}
                ${validationReadingsSection(record, entry)}
                <div class="form-section">
                    <h3>Result</h3>
                    <div id="validation-results">${validationResultsMarkup(record, entry)}</div>
                </div>
                <div class="form-section">
                    <h3>Approval</h3>
                    <div id="validation-approval">${validationApprovalMarkup(record, entry)}</div>
                </div>
                <div class="form-actions">
                    <button class="btn btn-primary" type="submit">Finish</button>
                    <a class="btn btn-ghost" href="#units">Back to units</a>
                    <span class="spacer label">Saved on this iPad as you type.</span>
                </div>
            </form>
        </main>`;
    }

    function validationHeaderBox(entry, record, key, label, extra) {
        const name = entry.fields.header[key];
        return `<div class="field">
            <label for="${esc(name)}">${esc(label)} ∗</label>
            ${textInput(name, asText(record.values[name]), `id="${esc(name)}" ${extra || ""}`)}
            ${note(name, "")}
        </div>`;
    }

    function validationUnitSection(record, entry) {
        return `<div class="form-section">
            <h3>The unit</h3>
            <div class="cols cols-2">
                ${validationHeaderBox(entry, record, "performed_on", "Date", `type="date" max="${todayIso()}"`)}
                ${validationWhoField(entry, record.values)}
            </div>
            <div class="cols cols-2">
                ${validationHeaderBox(entry, record, "optics_serial", "Optics serial")}
                ${validationHeaderBox(entry, record, "turner_model", "Turner model")}
            </div>
            ${validationCurrentFactor(record, entry)}
        </div>`;
    }

    /** Who made it: a choice from the pack's technicians, posting initials; with no list, a box. */
    function validationWhoField(entry, values) {
        const name = entry.fields.header.performed_by;
        const people = (state.pack && Array.isArray(state.pack.technicians) ? state.pack.technicians : [])
            .filter((tech) => asText(tech.initials));
        if (!people.length) {
            return `<div class="field"><label for="${esc(name)}">Performed by ∗</label>
                ${textInput(name, asText(values[name]), `id="${esc(name)}"`)}${note(name, "")}</div>`;
        }
        const options = people.map((tech) => `<option value="${esc(tech.initials)}"${values[name] === tech.initials ? " selected" : ""}>${esc(tech.name)} (${esc(tech.initials)})</option>`).join("");
        return `<div class="field"><label for="${esc(name)}">Performed by ∗</label>
            <select class="${inputClass(name)}" id="${esc(name)}" name="${esc(name)}"><option value="">${DASH}</option>${options}</select>
            ${note(name, "")}</div>`;
    }

    /** The factor the unit is programmed to: the pack's, read-only; or, when the
        pack has none, a box for the number the Product Manager gives. */
    function validationCurrentFactor(record, entry) {
        const header = entry.fields.header;
        const known = (findUnit(record.bq) || {}).current_factor;
        if (record.values[header.current_factor_source] === SOURCE_PACK && known) {
            const day = known.taken_on ? `, reading of ${niceDate(asText(known.taken_on))}` : "";
            return `<div class="field">
                <div class="label">Current factor</div>
                <div class="vn-current">${esc(asText(known.value))} <span class="muted">· ${esc(entry.sources[SOURCE_PACK])}${esc(day)}</span></div>
            </div>`;
        }
        return `<div class="field">
            <label for="${esc(header.current_factor)}">Current factor</label>
            ${textInput(header.current_factor, asText(record.values[header.current_factor]), `id="${esc(header.current_factor)}" inputmode="decimal"`)}
            ${note(header.current_factor, "Not in BactiBrain yet. Ask the Product Manager - they look it up in SharePoint. Without it the validation is finished as not approved, and the factor can be added afterwards with Edit.")}
        </div>`;
    }

    function validationBox(name, record) {
        const error = state.errors[name];
        return `<input class="${inputClass(name)}" id="${esc(name)}" name="${esc(name)}" value="${esc(asText(record.values[name]))}" inputmode="decimal" aria-label="${esc(name)}">${error ? `<div class="error">${esc(error)}</div>` : ""}`;
    }

    function validationReadingsSection(record, entry) {
        const shown = rowsShown(record, entry);
        const rows = entry.fields.solutions.slice(0, shown)
            .map((names, index) => validationRow(record, names, index, shown, entry)).join("");
        const tops = entry.fields.blank.tops.map((name, index) => `<th>Top ${index + 1}</th>`).join("");
        const blank = entry.fields.blank;
        const readingsError = state.errors[entry.fields.readings];
        return `<div class="form-section">
            <h3>Solutions</h3>
            <p class="hint">Per solution: the Turner reading and the unit's first ${esc(entry.top_values)} top values. The app averages the top values.</p>
            ${readingsError ? `<div class="error">${esc(readingsError)}</div>` : ""}
            <div class="table-wrap"><table class="table responsive field-readings">
                <thead><tr><th>Solution</th><th>Turner</th>${tops}<th>MKL-2 average</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table></div>
            ${shown < entry.max_solutions ? `<div class="field-actions vn-add"><button class="btn btn-secondary" type="button" data-action="add-solution">Add a solution</button></div>` : ""}
            <h3 class="vn-blank-head">Blank (optional)</h3>
            <p class="hint">All four values, or none.</p>
            <div class="table-wrap"><table class="table responsive field-readings">
                <thead><tr><th>Turner</th>${tops}<th>MKL-2 average</th></tr></thead>
                <tbody><tr>
                    <td data-th="Turner">${validationBox(blank.turner, record)}</td>
                    ${blank.tops.map((name, i) => `<td data-th="Top ${i + 1}">${validationBox(name, record)}</td>`).join("")}
                    <td data-th="MKL-2 average"><span id="vn-avg-blank" class="vn-average"></span></td>
                </tr></tbody>
            </table></div>
        </div>`;
    }

    function validationRow(record, names, index, shown, entry) {
        const removable = index >= entry.min_solutions && index < shown;
        return `<tr>
            <td data-th="Solution"><strong>${index + 1}</strong></td>
            <td data-th="Turner">${validationBox(names.turner, record)}</td>
            ${names.tops.map((name, i) => `<td data-th="Top ${i + 1}">${validationBox(name, record)}</td>`).join("")}
            <td data-th="MKL-2 average"><span id="vn-avg-${index}" class="vn-average"></span></td>
            <td data-th="">${removable ? `<button class="btn btn-ghost" type="button" data-action="remove-solution" data-row="${index}">Remove</button>` : ""}</td>
        </tr>`;
    }

    function addSolution() {
        const record = currentRecord();
        const entry = validationPack();
        if (!record || !entry) return;
        record.rows_shown = Math.min(rowsShown(record, entry) + 1, entry.max_solutions);
        touch(record);
        render();
    }

    /** Remove a row: the ones after it move up and the last one empties. */
    function removeSolution(index) {
        const record = currentRecord();
        const entry = validationPack();
        if (!record || !entry || index < entry.min_solutions) return;
        const rows = entry.fields.solutions;
        const shown = rowsShown(record, entry);
        for (let at = index; at < rows.length; at += 1) {
            const here = [rows[at].turner, ...rows[at].tops];
            const next = rows[at + 1] ? [rows[at + 1].turner, ...rows[at + 1].tops] : null;
            here.forEach((name, part) => { record.values[name] = next ? asText(record.values[next[part]]) : ""; });
        }
        record.rows_shown = Math.max(entry.min_solutions, shown - 1);
        state.errors = {};
        touch(record);
        render();
    }

    // --- the result, redrawn alone as the readings are typed

    function validationResultsMarkup(record, entry) {
        const { readings, result } = validationResult(record);
        if (!readings.solutions.length) return `<p class="hint">Type the readings to see the factor.</p>`;
        const shown = window.BqolValidation.display(result, entry);
        const rows = shown.points.map((p) => `<tr>
            <td data-th="Solution">${esc(p.position)}</td><td data-th="MKL-2">${esc(orDash(p.mkl2))}</td>
            <td data-th="Conc. (nM)">${esc(orDash(p.concentration))}</td><td data-th="Predicted">${esc(orDash(p.predicted))}</td>
            <td data-th="Corrected">${esc(orDash(p.corrected))}</td><td data-th="Mean">${esc(orDash(p.mean))}</td>
            <td data-th="SD">${esc(orDash(p.stdev))}</td><td data-th="CV (%)">${esc(orDash(p.cv))}</td>
            <td data-th="Used">${esc(p.dropped || "Yes")}</td></tr>`).join("");
        const table = `<div class="table-wrap"><table class="table responsive field-results">
            <thead><tr><th>Solution</th><th>MKL-2</th><th>Conc. (nM)</th><th>Predicted</th><th>Corrected</th><th>Mean</th><th>SD</th><th>CV (%)</th><th>Used</th></tr></thead>
            <tbody>${rows}</tbody></table></div>`;
        if (shown.problems.length) {
            return `${table}${shown.problems.map((words) => `<div class="error">${esc(words)}</div>`).join("")}`;
        }
        return `${table}${validationVerdictMarkup(shown, entry)}
            <div class="vn-chart-box">${validationChartMarkup(window.BqolValidation.labelled(result.chart, entry), validationChartWords(entry, shown))}</div>`;
    }

    /** The factor large, what it is compared with, the flags in the pack's words, and each line's legend. */
    function validationVerdictMarkup(shown, entry) {
        const current = shown.current_factor ? `${shown.current_factor}, a change of ${orDash(shown.change)}` : "not known";
        const legends = validationChartWords(entry, shown).legends;
        const lines = [shown.predicted_line, shown.corrected_line]
            .map((line, row) => (line ? `<div class="muted">${esc(legends[row])}</div>` : ""));
        return `<div class="vn-verdict">
            <div class="label">New normalisation factor</div>
            <div class="vn-factor">${esc(shown.factor)}</div>
            <div class="muted">Current factor: ${esc(current)}</div>
            ${shown.flags.length ? `<ul class="vn-flags">${shown.flags.map((words) => `<li>${esc(words)}</li>`).join("")}</ul>` : ""}
            ${lines.join("")}
        </div>`;
    }

    // --- the chart: SVG on screen, drawn from validation.js's one geometry

    function at2(value) {
        return value.toFixed(2);
    }

    /** The chart's words for one result, from the document: the axes' names, what it shows,
        and a legend per line - its equation, and its R² where there is one. */
    function validationChartWords(entry, shown) {
        const say = (key, values) => window.BqolValidation.documentText(entry, key, values);
        const legend = (name, line) => {
            if (!line || !line.equation) return name;
            return line.r2 ? say("legend_with_r2", { name: name, equation: line.equation, r2: line.r2 })
                : say("legend", { name: name, equation: line.equation });
        };
        return {
            x: say("chart_x"), y: say("chart_y"), description: say("chart_description"), empty: say("chart_empty"),
            legends: [legend(say("chart_predicted"), shown.predicted_line), legend(say("chart_corrected"), shown.corrected_line)],
        };
    }

    /** The chart as SVG, in the platform's own look (`.vchart` in bqol-service.css):
        predicted solid, corrected dashed, the legend under the axis name. `words` is
        `validationChartWords`'s. No chart - too few solutions - is a line saying so.
        No xmlns - it is inline in the page. */
    function validationChartMarkup(chart, words, view) {
        if (!chart) return `<p class="muted">${esc(words.empty)}</p>`;
        view = view || CHART_VIEW;
        const path = window.BqolValidation.chartPath(chart, {
            left: view.left, top: view.top, width: view.width - view.left - view.right,
            height: view.height - view.top - view.bottom });
        const [x0, y0] = path.origin;
        const [x1, y1] = path.corner;
        const at = CHART_PLACE;
        const grid = path.y_ticks.map((t) => `<line class="vchart-grid" x1="${at2(x0)}" y1="${at2(t.at[1])}" x2="${at2(x1)}" y2="${at2(t.at[1])}"/>`).join("");
        const xTicks = path.x_ticks.map((t) => `<line class="vchart-axis" x1="${at2(t.at[0])}" y1="${at2(t.at[1])}" x2="${at2(t.at[0])}" y2="${at2(t.at[1] + at.tick)}"/><text x="${at2(t.at[0])}" y="${at2(t.at[1] + at.xTickText)}" text-anchor="middle">${esc(t.label)}</text>`).join("");
        const yTicks = path.y_ticks.map((t) => `<line class="vchart-axis" x1="${at2(t.at[0])}" y1="${at2(t.at[1])}" x2="${at2(t.at[0] - at.tick)}" y2="${at2(t.at[1])}"/><text x="${at2(t.at[0] - at.yTickText)}" y="${at2(t.at[1] + at.baseline)}" text-anchor="end">${esc(t.label)}</text>`).join("");
        const series = [["predicted", false], ["corrected", true]].map(([key, dashed], row) => validationSeriesMarkup(
            path[key], { key: key, dashed: dashed, row: row, origin: [x0, y0], words: words.legends[row] })).join("");
        return `<svg class="vchart" viewBox="0 0 ${view.width} ${view.height}" role="img" aria-label="${esc(words.description)}">
            ${grid}
            <line class="vchart-axis" x1="${at2(x0)}" y1="${at2(y0)}" x2="${at2(x1)}" y2="${at2(y0)}"/>
            <line class="vchart-axis" x1="${at2(x0)}" y1="${at2(y0)}" x2="${at2(x0)}" y2="${at2(y1)}"/>
            ${xTicks}${yTicks}
            <text class="vchart-name" x="${at2((x0 + x1) / 2)}" y="${at2(y0 + at.xLabelDrop)}" text-anchor="middle">${esc(words.x)}</text>
            <text class="vchart-name" x="${at2(x0)}" y="${at2(y1 - (view.top - 8))}">${esc(words.y)}</text>
            ${series}
        </svg>`;
    }

    /** One line's points and trend, and its legend below the plot - where no point can reach it. */
    function validationSeriesMarkup(drawn, how) {
        const look = `vchart-${how.key}${how.dashed ? " vchart-dashed" : ""}`;
        const trend = drawn.trend
            ? `<line class="vchart-trend ${look}" x1="${at2(drawn.trend[0][0])}" y1="${at2(drawn.trend[0][1])}" x2="${at2(drawn.trend[1][0])}" y2="${at2(drawn.trend[1][1])}"/>` : "";
        const dots = drawn.points.map(([x, y]) => `<circle class="vchart-point vchart-${how.key}" cx="${at2(x)}" cy="${at2(y)}" r="3.5"/>`).join("");
        const y = how.origin[1] + CHART_PLACE.legendTop + CHART_PLACE.legendStep * how.row;
        const left = how.origin[0];
        const end = left + CHART_PLACE.legendLine;
        return `${trend}${dots}
            <line class="vchart-trend ${look}" x1="${at2(left)}" y1="${at2(y)}" x2="${at2(end)}" y2="${at2(y)}"/>
            <text class="vchart-legend" x="${at2(end + CHART_PLACE.legendGap)}" y="${at2(y + CHART_PLACE.baseline)}">${esc(how.words)}</text>`;
    }

    // --- the approval

    function validationApprovalMarkup(record, entry) {
        const header = entry.fields.header;
        const values = record.values;
        const { result } = validationResult(record);
        const limited = result.needs_product_manager;
        const reason = result.current_factor === null ? entry.messages.technician_no_current : entry.words.flags.change_over_limit;
        const choice = Object.keys(entry.approvals).map((code) => {
            const off = code === APPROVE_TECHNICIAN && limited ? " disabled" : "";
            const words = code === APPROVE_TECHNICIAN ? `Approved by me (${values[header.performed_by] || DASH})` : entry.approvals[code];
            return `<label class="field-check"><input type="radio" name="${esc(header.approval)}" value="${esc(code)}"${values[header.approval] === code ? " checked" : ""}${off}><span>${esc(words)}</span></label>`;
        }).join("");
        return `${limited ? `<p class="hint vn-limited">${esc(reason)} Contact the Product Manager.</p>` : ""}
            <div class="field">${choice}${note(header.approval, "")}</div>
            <div class="field">
                <label for="${esc(header.approved_by)}">The Product Manager's name</label>
                ${textInput(header.approved_by, asText(values[header.approved_by]), `id="${esc(header.approved_by)}"`)}
                ${note(header.approved_by, "Only for an approval by the Product Manager.")}
            </div>`;
    }

    /** An input in the validation's form: stored as typed, then the result (and,
        while the readings or the current factor change, the approval) redrawn
        alone, so the keyboard stays. */
    function onValidationEdit(target) {
        const record = currentRecord();
        const entry = validationPack();
        if (!record || !entry || !target.name) return;
        const header = entry.fields.header;
        record.values[target.name] = target.value;
        if (target.name === header.current_factor) {
            record.values[header.current_factor_source] = target.value.trim() ? SOURCE_TYPED : "";
        }
        touch(record);
        refreshValidation(record, entry, target.name);
    }

    function refreshValidation(record, entry, typed) {
        const header = entry.fields.header;
        const results = document.getElementById("validation-results");
        if (results) results.innerHTML = validationResultsMarkup(record, entry);
        const quiet = [header.approved_by, header.approval, header.optics_serial, header.turner_model, header.performed_on];
        const approval = document.getElementById("validation-approval");
        if (approval && quiet.indexOf(typed) < 0) approval.innerHTML = validationApprovalMarkup(record, entry);
        refreshAverages(record, entry);
    }

    /** Each row's average, as it is computed - beside the boxes it comes from. */
    function refreshAverages(record, entry) {
        const { readings, result } = validationResult(record);
        const shown = window.BqolValidation.display(result, entry);
        entry.fields.solutions.forEach((names, index) => {
            const cell = document.getElementById(`vn-avg-${index}`);
            const found = readings.solutions.findIndex((typed) => typed.position === index + 1);
            if (cell) cell.textContent = found >= 0 ? shown.points[found].mkl2 : "";
        });
        const blank = document.getElementById("vn-avg-blank");
        if (blank) blank.textContent = shown.blank ? shown.blank.mkl2 : "";
    }

    // --- the sheet, frozen at Finish
    // Every word of the paper is written here, once, from the pack's document (plan
    // section 16): the screen's sheet and report-pdf.js only place what this wrote, in
    // BactiBrain's order - so the two papers read alike, and a newer pack never rewords
    // a finished one.

    /** The finished validation as its paper: head, readings, result and chart, foot. */
    function buildValidationSheet(record, unit) {
        const entry = validationPack();
        const worked = validationResult(record);
        const typed = (key) => asText(record.values[entry.fields.header[key]]).trim();
        const c = {
            record: record, unit: unit, entry: entry, worked: worked, typed: typed,
            shown: window.BqolValidation.display(worked.result, entry),
            say: (key, values) => window.BqolValidation.documentText(entry, key, values),
            day: niceDate(typed("performed_on")), by: orDash(typed("performed_by")),
        };
        return Object.assign({ kind: "validation", bq: record.bq }, validationSheetHead(c),
            validationSheetReadings(c), validationSheetResult(c), validationSheetFoot(c));
    }

    /** The title, the info cells in print order, and the flags - plain for the screen's list, numbered for the PDF's box. */
    function validationSheetHead(c) {
        const say = c.say;
        const instruments = say("instruments", { turner: orDash(c.typed("turner_model")),
            unit: orDash(asText(c.entry.instruments.unit)) });
        return {
            keep_case: c.entry.document.keep_case.slice(), placeholder: c.entry.document.placeholder,
            title: say("title"), subtitle: say("subtitle", { bq: c.record.bq, date: c.day }),
            info: [[say("label_customer"), orDash(c.unit.customer)],
                [say("label_serials"), say("serials", { bq: c.record.bq, customer_serial: orDash(c.unit.customer_serial) })],
                [say("label_placement"), orDash(c.unit.placement)], [say("label_site"), orDash(c.unit.site)],
                [say("label_date"), c.day], [say("label_performed_by"), c.by],
                [say("label_optics_serial"), orDash(c.typed("optics_serial"))], [say("label_instruments"), instruments]],
            flags_heading: say("heading_flags"), flags: c.shown.flags.slice(),
            flag_lines: c.shown.flags.map((text, index) => say("numbered", { n: index + 1, text: text })),
            no_flags: say("no_flags"),
        };
    }

    /** One table: a row per solution typed, its agreement beside it, then the blank; why a solution was not used, beneath. */
    function validationSheetReadings(c) {
        const say = c.say;
        const names = c.worked.readings.solutions.map((typed) => say("row_solution", { n: typed.position }));
        const reasons = c.worked.result.points.map((point) => asText(c.entry.words.reasons[point.dropped]));
        return {
            readings_heading: say("heading_readings"),
            readings_headers: READINGS_COLUMNS.map((name) => say(`head_${name}`, { optics_serial: orDash(c.typed("optics_serial")) })),
            readings_rows: validationReadingRows(c, names, reasons),
            not_used: names.map((name, index) => (reasons[index] ? say("not_used", { row: name, reason: reasons[index] }) : ""))
                .filter(Boolean),
        };
    }

    function validationReadingRows(c, names, reasons) {
        const separator = c.entry.document.text.tops_separator;
        const rows = c.worked.readings.solutions.map((typed, index) => {
            const p = c.shown.points[index];
            const spread = p.mean ? [p.mean, p.stdev, p.cv] : [DASH, DASH, DASH];
            const name = reasons[index] ? c.say("row_not_used", { row: names[index] }) : names[index];
            return [name, typed.turner, typed.tops.join(separator), orDash(p.mkl2), orDash(p.concentration),
                orDash(p.predicted), orDash(p.corrected)].concat(spread);
        });
        const blank = c.worked.readings.blank;
        if (blank === null) return rows;
        const worked = c.shown.blank || {};
        return rows.concat([[c.say("row_blank"), blank.turner, blank.tops.join(separator), orDash(worked.mkl2),
            DASH, DASH, orDash(worked.corrected), DASH, DASH, DASH]]);
    }

    /** The result, label above value, and the chart with its words. */
    function validationSheetResult(c) {
        return {
            result_heading: c.say("heading_result"), result_rows: validationResultRows(c),
            chart_heading: c.say("heading_chart"),
            chart: c.worked.result.chart ? window.BqolValidation.labelled(c.worked.result.chart, c.entry) : null,
            chart_words: validationChartWords(c.entry, c.shown),
        };
    }

    /** The factor, what it is compared with, the change, R² - a dash each with two solutions - and the approval. */
    function validationResultRows(c) {
        const say = c.say;
        const shown = c.shown;
        const r2 = (line) => (line && line.r2) || DASH;
        const fit = say("r2_value", { predicted: r2(shown.predicted_line), corrected: r2(shown.corrected_line) });
        return [[say("label_factor"), orDash(shown.factor)], [say("label_current"), validationCurrentText(c)],
            [say("label_change"), signedChange(shown.change)], [say("label_r2"), fit],
            [say("label_approval"), validationApprovalText(c)]];
    }

    /** "0.60 (from BactiBrain)" - the factor as the calculation reads it, not as typed - or "Not known" alone. */
    function validationCurrentText(c) {
        const value = c.shown.current_factor;
        if (!value) return c.say("no_current");
        const source = SOURCE_WORD[c.typed("current_factor_source")];
        return source ? c.say("current_with_source", { value: value, source: c.say(source) }) : value;
    }

    /** A change with its sign, as BactiBrain prints it (views._signed_change): "+0.04", "-0.27", "0.00". */
    function signedChange(text) {
        if (!text) return DASH;
        const bare = text.replace(/^[0.]+/, "").replace(/[0.]+$/, "");
        return text.charAt(0) === "-" || !bare ? text : `+${text}`;
    }

    /** "Approved by the technician (TT)", "Approved by the Product Manager (A. Manager)" - or "Not approved" alone. */
    function validationApprovalText(c) {
        const code = c.typed("approval");
        const words = asText(c.entry.approvals[code]) || code;
        const named = { [APPROVE_TECHNICIAN]: c.typed("performed_by"), [APPROVE_MANAGER]: c.typed("approved_by") }[code];
        return named ? c.say("approval_named", { approval: words, name: named }) : words;
    }

    /** The signature, the footer with the method's constants, and each page's foot. */
    function validationSheetFoot(c) {
        const say = c.say;
        const title = say("title");
        const method = c.entry.method;
        const constants = Object.keys(method)
            .map((key) => say("constant", { label: say(`constant_${key}`), value: asText(method[key]) }))
            .join(c.entry.document.text.constants_separator);
        return {
            signature: say("signed_by", { name: c.by }), signed_on: say("signed_on", { date: c.day }),
            footer: say("footer", { title: title, template: orDash(asText(c.entry.template_revision)),
                method: orDash(asText(c.entry.method_version)), constants: constants }),
            page_footer: say("page_footer", { bq: c.record.bq, title: title }),
            page_number: c.entry.document.text.page_number,
        };
    }

    /** The sheet on screen and in print: it places what `buildValidationSheet` wrote, labels in
        capitals by text - never by CSS, which would print "nM" as "NM". */
    function validationSheetMarkup(sheet) {
        const caps = (text) => esc(window.BqolValidation.capitals(text, sheet.keep_case));
        const flags = sheet.flags.length
            ? `<section class="report-section report-flags"><h2>${caps(sheet.flags_heading)}</h2><ol>${sheet.flags.map((words) => `<li>${esc(words)}</li>`).join("")}</ol></section>`
            : `<p class="report-no-flags">${esc(sheet.no_flags)}</p>`;
        const result = sheet.result_rows.map(([label, value]) => `<dt>${caps(label)}</dt><dd class="report-value">${esc(value)}</dd>`).join("");
        return `<article class="report-sheet field-sheet validation-sheet">
            <header class="report-head">
                <span class="brand-text">BactiQuant</span>
                <div class="title"><h1>${esc(sheet.title)}</h1><div>${esc(sheet.subtitle)}</div></div>
            </header>
            <section class="report-info">${sheet.info.map(([label, value]) => `<div><b>${caps(label)}</b>${esc(value)}</div>`).join("")}</section>
            ${flags}
            ${validationReadingsTable(sheet, caps)}
            <section class="report-beside">
                <div class="report-section"><h2>${caps(sheet.result_heading)}</h2><dl class="report-stack">${result}</dl></div>
                <div class="report-section"><h2>${caps(sheet.chart_heading)}</h2>${validationChartMarkup(sheet.chart, sheet.chart_words, SHEET_VIEW)}</div>
            </section>
            <section class="report-sign"><div>${esc(sheet.signature)}</div><div>${esc(sheet.signed_on)}</div></section>
            <footer class="report-foot"><span>${esc(sheet.footer)}</span></footer>
        </article>`;
    }

    function validationReadingsTable(sheet, caps) {
        const head = sheet.readings_headers.map((words) => `<th>${caps(words)}</th>`).join("");
        const rows = sheet.readings_rows.map((cells) => `<tr>${cells.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("");
        return `<section class="report-section">
            <h2>${caps(sheet.readings_heading)}</h2>
            <table class="report-table report-readings"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>
            ${sheet.not_used.map((line) => `<p class="report-note">${esc(line)}</p>`).join("")}
        </section>`;
    }

    /* ---------------------------------------------------------------- the report kinds
       Everything that differs between a service report, an installation
       report, a checklist and a validation. A new kind is one entry here and its own
       functions - nothing outside this table asks which kind a record is.
       Declared before ACTIONS, which is built from it as the app loads; an
       entry names only function declarations, so none is read before it exists. */
    const KIND_DEFAULTS = {
        perUnit: true,             // the record has a unit (bq, label, values)
        formId: "report-form",     // the <form> its fields live in
        onEdit: onFormEdit,        // (target, isChange) - an input or change in that form
        submit: finish,            // () - the form's submit
        pdf: true,                 // Share adds the report-pdf.js PDF to the data file
        heldByChecklist: false,    // Share, Print and Mark as sent wait for a finished checklist
        coversReports: false,      // the kind IS the checklist that releases held reports
        back: { href: "#reports", text: "← Reports" },   // the finished report's back link
        nav: "",                   // a tab that always owns its pages, or "" to follow the route
        actions: {},               // data-action name → handler, merged into ACTIONS
        unitButtons: () => "",     // (unit) → its buttons on the Units row
        load: () => {},            // (record) - bring a record saved by an older app up to date
        reopen: () => {},          // (record) - Edit on a finished report
        deleteWarning: () => "",   // (record) → added to "Delete this report?"
        packFacts: () => "",       // () → <dt>/<dd> rows on the Pack screen
        // Every kind also names: title; covered (record) → the pack can describe
        // it; renderForm; buildReport (record) → the data file; fileName (report,
        // record); dateOf (record); sheetMarkup (sheet) → html. A kind of a unit
        // also: startingValues (unit), validate (record, unit) and buildSheet
        // (record, unit), which `finish` calls.
    };

    const KINDS = {
        service: Object.assign({}, KIND_DEFAULTS, {
            title: "Service report",
            startingValues: prefillValues,
            covered: unitInPack,
            renderForm: renderServiceForm,
            validate: validate,
            buildSheet: buildSheet,
            sheetMarkup: sheetMarkup,
            buildReport: buildServiceReport,
            fileName: (report) => `report-${safeName(report.bq)}-${safeName(report.fields.event_date)}.json`,
            dateOf: (record) => (record.values ? niceDate(asText(record.values.event_date)) : DASH),
            heldByChecklist: true,
            unitButtons: serviceButtons,
            actions: { "open-unit": (el) => openUnit(el.getAttribute("data-bq")) },
            packFacts: servicePackFacts,
        }),
        installation: Object.assign({}, KIND_DEFAULTS, {
            title: "Installation report",
            startingValues: installationValues,
            covered: installationCovered,
            renderForm: renderInstallationForm,
            validate: (record) => validateInstallation(record),
            buildSheet: buildInstallationSheet,
            sheetMarkup: installationSheetMarkup,
            buildReport: buildInstallationReport,
            fileName: (report) => `installation-${safeName(report.bq)}-${safeName(report.fields.installed_on)}.json`,
            dateOf: (record) => (record.values ? niceDate(asText(record.values.installed_on)) : DASH),
            unitButtons: installationButtons,
            actions: { "open-installation": (el) => openInstallation(el.getAttribute("data-bq")) },
            packFacts: installationPackFacts,
        }),
        parts: Object.assign({}, KIND_DEFAULTS, {
            title: "Checklist",
            perUnit: false,
            formId: "parts-form",
            onEdit: onPartsEdit,
            submit: submitPartsForm,
            covered: partsCovered,
            renderForm: renderPartsForm,
            sheetMarkup: partsSheetMarkup,
            buildReport: buildPartsReport,
            fileName: (report, record) => `parts-customer${safeName(report.customer_id)}-${safeName(record.parts.trip_date)}.json`,
            dateOf: (record) => (record.parts ? niceDate(asText(record.parts.trip_date)) : DASH),
            pdf: false,             // internal: its data file alone
            coversReports: true,
            back: { href: "#checklists", text: "← Checklists" },
            nav: "checklists",
            load: (record) => normaliseParts(record.parts),
            reopen: (record) => { record.parts.step = "lines"; },
            deleteWarning: partsDeleteWarning,
            actions: {
                "new-parts": newParts,
                "parts-start": toStart,
                "add-row": (el) => addRow(el.getAttribute("data-kind")),
                "remove-row": (el) => removeRow(Number(el.getAttribute("data-row"))),
                "row-all": (el) => allUnits(Number(el.getAttribute("data-row"))),
                "pick-item": pickItem,
            },
            packFacts: partsPackFacts,
        }),
        validation: Object.assign({}, KIND_DEFAULTS, {
            title: "Validation of Normalisation",
            formId: "validation-form",
            onEdit: onValidationEdit,
            startingValues: validationValues,
            covered: validationCovered,
            renderForm: renderValidationForm,
            validate: validateValidation,
            buildSheet: buildValidationSheet,
            sheetMarkup: validationSheetMarkup,
            buildReport: buildValidationReport,
            fileName: (report) => `validation-${safeName(report.bq)}-${safeName(validationDay(report.fields))}.json`,
            dateOf: (record) => niceDate(validationDay(record.values)),
            unitButtons: validationButtons,
            actions: {
                "open-validation": (el) => openValidation(el.getAttribute("data-bq")),
                "add-solution": addSolution,
                "remove-solution": (el) => removeSolution(Number(el.getAttribute("data-row"))),
            },
            packFacts: validationPackFacts,
        }),
    };

    /** What `each` gives for every kind, in the order of KINDS, joined. */
    function eachKind(each) {
        return Object.keys(KINDS).map((name) => each(KINDS[name])).join("");
    }

    /** The kind of the record on screen, or null. */
    function currentKind() {
        const record = currentRecord();
        return record ? kindFor(record) : null;
    }

    /** The kind whose form an input or change landed in - through the record
        on screen, never the form's id alone: a service and an installation
        report share #report-form. */
    function editedKind(target) {
        const kind = currentKind();
        return kind && target.closest(`#${kind.formId}`) ? kind : null;
    }

    /* ---------------------------------------------------------------- events */
    const ACTIONS = Object.assign({
        "open-report": (el) => openReport(el.getAttribute("data-id")),
        "ask-delete": (el) => { state.confirmDelete = el.getAttribute("data-id"); render(); },
        "cancel-delete": () => { state.confirmDelete = ""; render(); },
        "confirm-delete": (el) => deleteReport(el.getAttribute("data-id")),
        "print": printReport,
        "share": () => { shareReport(); },
        "mark-sent": markSent,
        "edit": editRecord,
    }, ...Object.keys(KINDS).map((name) => KINDS[name].actions));

    function onClick(event) {
        if (!event.target.closest(".parts-pick")) closePickers();
        const el = event.target.closest("[data-action]");
        if (!el) return;
        const action = ACTIONS[el.getAttribute("data-action")];
        if (action) {
            event.preventDefault();
            action(el);
        }
    }

    function onInput(event) {
        const target = event.target;
        if (target.id === "unit-search") {
            state.unitQuery = target.value;
            applyUnitFilter();
        } else if (editedKind(target)) {
            editedKind(target).onEdit(target, false);
        }
    }

    function onChange(event) {
        const target = event.target;
        if (target.id === "pack-file") {
            if (target.files && target.files[0]) readPackFile(target.files[0]);
        } else if (editedKind(target)) {
            editedKind(target).onEdit(target, true);
        }
    }

    function onSubmit(event) {
        const kind = currentKind();
        if (!kind || event.target.id !== kind.formId) return;
        event.preventDefault();
        kind.submit();
    }

    function onRoute() {
        state.confirmDelete = "";
        if (route().name !== "report") state.errors = {};
        render();
        window.scrollTo(0, 0);
    }

    function start() {
        loadState();
        const app = document.getElementById("app");
        app.addEventListener("click", onClick);
        app.addEventListener("input", onInput);
        app.addEventListener("change", onChange);
        app.addEventListener("submit", onSubmit);
        app.addEventListener("focusin", onFocusIn);
        app.addEventListener("mousedown", onMouseDown);
        window.addEventListener("hashchange", onRoute);
        if (!window.location.hash) {
            window.location.replace(state.pack ? "#units" : "#pack");
        }
        render();
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
})();
