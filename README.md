# BQOL Field

An offline web app for the iPad. A technician fills in a service report, an
installation report or a parts sheet on site, with no connection, and the platform imports the result.

1. On the platform, make a **field pack** and email it to the technician.
2. On the iPad, open BQOL Field, go to **Pack** and load the file.
3. Under **Units**, pick a unit and fill in the report. It is saved on the iPad as you type.
   Each unit offers:
   - **New report** - a service report for the unit's next planned visit (or **Resume
     service draft** while one is waiting). A unit with no planned visit offers none: a
     callout is recorded on a checklist alone (since 2026-11-26 there is no "Unplanned
     visit"; one started before still opens).
   - **Installation report** - only on units the pack marks as due one. A unit has one
     installation report, so once it exists on the iPad the button opens that one
     (**Resume installation** while it is a draft).
4. Under **Checklists**, **Generate checklist** starts the parts checklist for a trip to one
   customer's sites (see below). The tab lists the service reports still without a checklist,
   then every checklist on the iPad.
5. Press **Finish**. The A4 report appears. **Share** hands the share sheet the data file
   and, for a service or installation report, its PDF - files only, since a title beside
   them comes out on the iPad as an extra .txt file. A checklist shares its data file
   alone: it is internal. **Print / Save as PDF** uses Safari's own print, as a fallback.
   **A service report's Share, Print and Mark as sent are greyed out until the report is on a
   finished checklist**, and the line under the bar says which checklist, or that it needs one.
6. Send the files to the office, import them on the platform, and **Mark as sent**.

Everything the app needs is in this folder; it loads nothing from the internet. The
service worker keeps it working offline once it has been opened once.

`report-pdf.js` draws the PDF with jsPDF (`vendor/`, MIT, 4.2.1 exactly as published - a
test pins its hash, so never edit it). Its look follows the print sheet, but the two are
drawn separately: **change the report's look in one, change it in the other.** The PDF
is made when a finished report opens, because Safari opens the share sheet only straight
after a tap.

This folder is the source. `css/` and `fonts/` are copied in by the build from
`src/static/`, and the build stamps the version into `sw.js`. Never edit the copies.

## The field pack (input)

`format: "bqol-field-pack"`, `version: 1`. Any other format or version is refused.

```json
{
  "format": "bqol-field-pack", "version": 1, "made_on": "2026-09-30",
  "catalogue": {
    "template_revision": "...", "version": "...",
    "scope_of_visit": {"1": "half_year", "...": "..."},
    "scopes": {"half_year": {"label": "½ yr", "tasks": [
      {"id": "...", "text": "...", "section": "review", "answer": "yes_no", "group": "",
       "answer_field": "...", "notes_field": "..."}
    ]}}
  },
  "cycle_steps": ["½ yr", "1 yr", "..."],
  "added_rows": [{"text_field": "...", "answer_field": "...", "notes_field": "..."}],
  "units": [{"bq": "900", "label": "900 (EXAMP)", "customer": "Example Water",
             "site": "Example Plant", "customer_serial": "EXAMPLE1", "placement": "",
             "open_visits": [{"id": 1, "label": "..."}],
             "prefill": {"event_id": "1", "event_type": "...", "cycle_visit": "1",
                         "performed_by": "", "assembly_order": "", "notes": ""},
             "installation_due": true,
             "installation_prefill": {"installed_on": "", "customer_tag": "EXAMPLE1"}}],
  "installation": {
    "template_revision": "...", "version": "...",
    "header_fields": ["installed_on", "performed_by", "location", "customer_tag",
                      "software_version", "profinet_version", "notes"],
    "items": [{"id": "...", "text": "...", "section": "activity", "field": "..."},
              {"id": "...", "text": "...", "section": "setting", "field": "..."}]
  }
}
```

Every form field name - task answers, task notes, the five spare rows, the installation
checklist's rows - comes from the pack. The app never builds one itself.

`installation` is optional. A pack without it (an older one) works as before and offers no
installation report. `installation_prefill` is null when `installation_due` is false. An
`activity` row is a yes/no tick; a `setting` row is free text. With no install date in the
prefill, the form starts at today.

## The report data file (output)

`format: "bqol-field-report"`, `version: 1`, saved as `report-<bq>-<event_date>.json`.

```json
{
  "format": "bqol-field-report", "version": 1, "kind": "service",
  "bq": "900", "made_at": "2026-10-02T14:03:00",
  "catalogue_version": "...", "pack_made_on": "2026-09-30", "deviation_found": false,
  "fields": {"event_id": "1", "event_date": "2026-10-02", "event_type": "...",
             "cycle_visit": "1", "performed_by": "...", "assembly_order": "", "notes": "",
             "<answer_field>": "yes", "<notes_field>": "", "...": "..."}
}
```

Every value in `fields` is a string. Every task field of the chosen cycle visit and all
five spare rows are present, blank or not. The platform validates the file again on import.

An unplanned visit - only a report started before 2026-11-26 - is this same file with
`"event_id": "unplanned"` and `"cycle_visit": ""`. Its A4 sheet leaves out the task tables,
since there are none.

### The installation report

Saved as `installation-<bq>-<installed_on>.json`, with the same character cleaning.

```json
{
  "format": "bqol-field-report", "version": 1, "kind": "installation",
  "bq": "900", "made_at": "2026-10-02T14:03:00",
  "catalogue_version": "<the pack's installation.version>", "pack_made_on": "2026-09-30",
  "fields": {"installed_on": "2026-10-02", "performed_by": "...", "location": "",
             "customer_tag": "EXAMPLE1", "software_version": "", "profinet_version": "",
             "notes": "", "<activity field>": "yes", "<setting field>": "250"}
}
```

Every header field and every checklist field is present, and every value is a string. There
is no `deviation_found`. The app checks what the platform checks: an installation date
(not in the future), who installed it, and yes/no/blank for each activity.

### Checklists (the parts sheet)

A pack from a platform that has the parts list also carries `parts`, `billing`,
`parts_sheet`, `sites` and `technicians`, and each unit gains `site_id` and
`parts_prefill`. A pack without them (an older one) offers no checklist. The app calls it a
**checklist**; the platform, the data file and the A4 sheet logistics reads still call it the
parts sheet ("Parts used").

```json
{
  "parts": {"version": "...", "items": [{"number": "90001", "description": "...", "kind": "visit"}],
            "storage_locations": ["..."], "problems": []},
  "billing": {"version": "...", "confirmed": false, "ok": true,
              "visit_types": {"serviceaftale": "...", "planlagt": "...", "tilkaldt": "..."},
              "starts_as": {"none": "planlagt", "prepaid": "serviceaftale", "sla": "serviceaftale"},
              "cycle_visit_types": ["serviceaftale", "planlagt"],
              "table": {"<agreement>": {"<visit type>": {"<line kind>": {"invoice": true, "reason": "..."}}}}},
  "parts_sheet": {"header": {"site_ids": "...", "trip_date": "...", "visit_type": "...",
                             "technician_id": "...", "units": "...", "notes": "..."},
                  "lines": [{"number": "...", "quantity": "...", "units": "...", "invoice": "...",
                             "warranty": "...", "storage": "..."}],
                  "trip_kinds": ["visit", "hours"], "unit_kinds": ["kit", "chemistry", "part"]},
  "sites": [{"id": 1, "customer_id": 1, "customer": "...", "label": "...",
             "agreement": {"kind": "none", "expires": ""}}],
  "technicians": [{"id": 1, "name": "...", "initials": "..."}]
}
```

Per unit: `"parts_prefill": {"visit_item": "90001", "kit_items": [{"number": "90021", "quantity": "1"}]}`,
worked out on the platform from the unit's next cycle visit.

Each site's `agreement` is its customer's - every site of one customer carries the same one -
and `customer_id` says whose it is. **One sheet is one customer's**: the start step lists the sites
as tick boxes grouped by customer, and ticking a site of another customer clears the ones ticked
so far (the simpler of the two behaviours; the other was greying them out). The units offered
are those at any ticked site, under a heading per site; ticking a site with one unit ticks that
unit. The visit type a sheet starts on and the
agreement warning come from the customer, through its first ticked site. A pack from before
`customer_id` groups by the customer's name instead.

**Every service report needs a checklist before it leaves the iPad** (Enzo, 2026-11-26). On a
cycle visit type (`billing.cycle_visit_types` - the app never names one) step 1 shows **Service
reports on this checklist**: the service reports on the iPad for the ticked units, dated the trip
date and on no other checklist, drafts included. At least one must be ticked. A callout's type
shows no such block - a callout has no service report - and the checklist names its units only.
One checklist covers many reports; a report is on one checklist only. **The checklist keeps the
list (`parts.report_ids`) and a report keeps nothing**, so the two cannot disagree; a link holds
only while the report still fits (unit ticked, date the trip date, a cycle visit type), and one
that stops fitting - a unit unticked, the date or type changed - is dropped. A service report's
Share, Print / Save as PDF and Mark as sent wait for a **finished** checklist, and its print is
blank while they wait. Deleting a checklist says how many reports lose theirs.

The app never works out who pays. Each line's invoice yes/no starts from
`billing.table[agreement][visit_type][line kind]`; the only date logic is that an agreement
whose `expires` is before the trip date counts as `none`, with a warning. The technician can
overrule a line; the platform decides on import whether the posted answer differs from the rule.
**Garanti** is a tick under each line's Invoice: ticked, the line posts `warranty` "yes" and
invoice "no", the select is disabled, and the line is never counted as overruled; unticked, it
goes back to the rule, or to the technician's own yes/no if he had overruled it first. A pack
without a `warranty` name in its line rows (an older one) shows no Garanti tick.
A trip line (`trip_kinds`) names no units and its quantity is for the whole trip; a unit line
names the units it went into, from the trip's ticked units only, and its quantity is per unit.
On a one-unit trip every unit line is on that unit.

Saved as `parts-customer<customer id>-<trip date>.json`:

```json
{
  "format": "bqol-field-report", "version": 1, "kind": "parts", "customer_id": "1",
  "service_reports": [{"bq": "900", "event_date": "2026-10-02", "event_id": "1"}],
  "made_at": "2026-10-02T14:03:00", "parts_version": "...", "billing_version": "...",
  "pack_made_on": "2026-09-30",
  "fields": {"site_ids": "1 4", "trip_date": "2026-10-02", "visit_type": "serviceaftale",
             "technician_id": "1", "units": "900 901", "notes": "",
             "<lines[0].number>": "90001", "<lines[0].quantity>": "1", "<lines[0].units>": "",
             "<lines[0].invoice>": "no", "<lines[0].warranty>": "", "<lines[0].storage>": "",
             "...": "..."}
}
```

`service_reports` lists the service reports the checklist covers - empty for a callout. The
platform does not read it yet: it matches parts to each unit's completed visit on the trip date.
Every header field and every row of `parts_sheet.lines` is present, blank or not, and every
value is a string. A row with no item and no quantity is empty. Units are BQ serials separated
by a space, and so are the site ids. The envelope's `customer_id` names the file; the platform
works the customer out from the sites again and refuses sites of two customers. Its A4 sheet is
the logistics sheet: Customer, Sites, and every line with its quantity per unit, the units, the
total, invoice Yes/No (marked when overruled, "No – Garanti" on a Garanti line) and where it was
taken from.

## Trying it locally

```powershell
python -m src.field_kit build
python -m http.server 8765 -d output/field-app
```

Then open localhost:8765 in the browser. A service worker needs localhost or HTTPS, so
opening `index.html` straight from disk works but does not install offline support.

## Storage

The pack and the reports live in the browser's local storage on that iPad
(`bqolField.pack`, `bqolField.reports`). Each report record carries a `kind` -
`service`, `installation` or `parts`; a record saved before installation reports existed has none,
and is read as a service report. `bqolField.checklistRule` is stamped the first time an app with
the checklist rule opens: every service report already marked as sent then gets
`sent_before_checklists` and never needs a checklist - it has left the iPad. If storage is blocked the app still works, keeps
everything in the open tab only, and says so on every screen.
