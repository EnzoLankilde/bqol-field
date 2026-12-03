/* BQOL Field - a finished service, installation or validation report as a PDF, drawn in
   the app so Share can attach it beside the data file. It is the PDF the
   customer is sent, and the one the office keeps with `field_import --pdf`.

   Its look follows the print sheet - .report-* in bqol-service.css and the
   app's field.css - but the two are drawn separately, by different engines:
   change the report's look in one, change it in the other (the platform's
   report_pdf.py keeps the same rule). Pure drawing: the frozen sheet and the
   fonts are handed in, a Blob comes out, and nothing is ever fetched here. */
"use strict";

(function (root) {
    const PT = 25.4 / 72;
    const PAGE_W = 210;
    const PAGE_H = 297;
    const MARGIN = 16;
    const WIDTH = PAGE_W - 2 * MARGIN;
    const BOTTOM = PAGE_H - 16;
    const COLOR = {
        navy: "#010841", ink: "#1b1d24", label: "#555a66", frame: "#c9ccd6", cell: "#e1e3ea",
        rule: "#e6e8ee", notes: "#3b3f4a", foot: "#6b6f7a", yes: "#1b5130", no: "#8a3d05", teal: "#1f6f8b",
    };
    /* The fonts the platform's PDF uses, by face. app.js reads these files from
       the app's own fonts/ folder; without them the PDF falls back to Helvetica. */
    const FONT_FILES = {
        body: "Barlow-Regular.ttf", bold: "Barlow-SemiBold.ttf",
        italic: "Barlow-Italic.ttf", heading: "BarlowCondensed-SemiBold.ttf",
    };
    const BARLOW = { body: ["Barlow", "normal"], bold: ["Barlow", "bold"],
        italic: ["Barlow", "italic"], heading: ["BarlowCondensed", "normal"] };
    const HELVETICA = { body: ["helvetica", "normal"], bold: ["helvetica", "bold"],
        italic: ["helvetica", "italic"], heading: ["helvetica", "bold"] };
    const ADDED = " (added on the day)";
    /* One drawing per report kind that has a PDF - app.js's KINDS names the
       kind, this table how it is drawn. A checklist has none: it is internal. */
    const DRAWINGS = { service: service, installation: installation, validation: validation };

    /** The report as a PDF Blob. `kind` names its drawing in DRAWINGS; any
        other draws as a service report, as it always has. */
    function make(sheet, kind, fonts) {
        const JsPDF = root.jspdf && root.jspdf.jsPDF;
        if (!JsPDF) throw new Error("The PDF library did not load.");
        const doc = new JsPDF({ unit: "mm", format: "a4", compress: true });
        const ctx = { doc: doc, faces: registerFonts(doc, fonts), y: MARGIN, caps: (text) => String(text).toUpperCase() };
        const draw = Object.prototype.hasOwnProperty.call(DRAWINGS, kind) ? DRAWINGS[kind] : service;
        const title = draw(ctx, sheet);
        // A validation carries its own page foot, in the document's words; the other reports use these.
        pageNumbers(ctx, sheet.page_footer || `BQOL serial ${sheet.bq} · ${title}`, (page, total) => (sheet.page_number
            ? root.BqolValidation.fill(sheet.page_number, { page: page, pages: total }, sheet.placeholder)
            : `Page ${page} of ${total}`));
        doc.setProperties({ title: `${title} - BQOL ${sheet.bq}`, creator: "BQOL Field" });
        return doc.output("blob");
    }

    function registerFonts(doc, fonts) {
        const all = fonts && Object.keys(FONT_FILES).every((face) => fonts[face]);
        if (!all) return HELVETICA;
        try {
            Object.keys(FONT_FILES).forEach((face) => {
                doc.addFileToVFS(FONT_FILES[face], fonts[face]);
                doc.addFont(FONT_FILES[face], BARLOW[face][0], BARLOW[face][1]);
            });
            return BARLOW;
        } catch (error) {
            return HELVETICA;
        }
    }

    /* ---------------------------------------------------------------- the two reports */
    function service(ctx, sheet) {
        header(ctx, "Service report", `${sheet.event_type} · ${sheet.event_date}`);
        info(ctx, [["Customer", sheet.customer], ["Site", sheet.site], ["Placement", sheet.placement],
            ["BQOL serial", sheet.bq], ["Customer serial", sheet.customer_serial], ["Date", sheet.event_date],
            ["Service performed by", sheet.performed_by], ["Assembly order", sheet.assembly_order],
            ["Cycle visit", sheet.cycle_visit]]);
        if (sheet.review.length) {
            heading(ctx, "Review of the system");
            table(ctx, [
                { title: "To be performed", width: WIDTH - 22 - 0.38 * WIDTH },
                { title: "Result", width: 22, result: true },
                { title: "Notes", width: 0.38 * WIDTH, color: COLOR.notes },
            ], sheet.review.map((row) => [row.text + (row.added ? ADDED : ""), row.answer, row.notes]));
        }
        if (sheet.after_service.length) {
            heading(ctx, "Test after service");
            table(ctx, [{ title: "Check", width: WIDTH - 34 }, { title: "Result", width: 34, result: true }],
                sheet.after_service.map((row) => [row.text, row.answer]));
        }
        if (sheet.deviation_found) {
            heading(ctx, "Deviation found on this visit");
            paragraphs(ctx, ["See Comments."]);
        }
        heading(ctx, "Comments");
        paragraphs(ctx, sheet.comments.length ? sheet.comments : ["None."]);
        signature(ctx, `Service performed by: ${sheet.performed_by}`);
        footer(ctx, `Template revision ${sheet.template_revision} · task catalogue ${sheet.catalogue_version}`);
        return "Service report";
    }

    function installation(ctx, sheet) {
        header(ctx, "Installation report", `${sheet.bq} · ${sheet.installed_on}`);
        info(ctx, [["Customer", sheet.customer], ["Installation location", sheet.location],
            ["BQOL serial number", sheet.bq], ["Customer tag number", sheet.customer_tag],
            ["BQOL software version", sheet.software_version],
            ["Profinet module, software version", sheet.profinet_version],
            ["Date and initials", `${sheet.installed_on} · ${sheet.performed_by}`]]);
        heading(ctx, "Activity");
        table(ctx, [{ title: "To be performed", width: WIDTH - 24 }, { title: "Yes / No", width: 24, result: true }],
            sheet.activities.map((row) => [row.text, row.answer]));
        heading(ctx, "Settings");
        table(ctx, [{ width: WIDTH - 40 }, { width: 40, result: true, plain: true }],
            sheet.settings.map((row) => [row.text, row.answer]));
        heading(ctx, "Notes");
        paragraphs(ctx, sheet.notes.length ? sheet.notes : ["None."]);
        signature(ctx, `Installed by: ${sheet.performed_by}`);
        footer(ctx, `Template revision ${sheet.template_revision} · catalogue ${sheet.catalogue_version}`);
        return "Installation report";
    }

    /* The validation, on one A4 page, laid out as the platform's report_pdf.py lays it:
       the readings and their agreement in one table, the result - label above value -
       beside the chart, one signature line. Every word is the sheet's, written at Finish
       from the pack's document (app.js); this only places them, labels in capitals
       through validation.js, so "nM" stays "nM". The chart's room is
       validation_chart.py's, in points: change one, change the other. */
    const READINGS_SHARES = [0.12, 0.08, 0.18, 0.09, 0.09, 0.09, 0.09, 0.09, 0.08, 0.09];   // report_pdf.READINGS_WIDTHS
    const RESULT_SHARE = 0.40;
    const CHART_HEIGHT = 62;
    const CHART_ROOM = { left: 52, right: 14, top: 22, bottom: 67, tick: 4, xTickText: 13, xLabelDrop: 30,
        yTickText: 6, baseline: 3, legendTop: 46, legendStep: 13, legendLine: 22, legendGap: 5 };

    function validation(ctx, sheet) {
        ctx.caps = (text) => root.BqolValidation.capitals(text, sheet.keep_case);
        header(ctx, sheet.title, sheet.subtitle);
        info(ctx, sheet.info);
        if (sheet.flag_lines.length) flagsBox(ctx, sheet.flags_heading, sheet.flag_lines);
        else paragraphs(ctx, [sheet.no_flags]);
        heading(ctx, sheet.readings_heading);
        table(ctx, sheet.readings_headers.map((title, index) => ({ title: title, width: READINGS_SHARES[index] * WIDTH })),
            sheet.readings_rows);
        if (sheet.not_used.length) paragraphs(ctx, sheet.not_used);
        resultBesideChart(ctx, sheet);
        signature(ctx, sheet.signature, sheet.signed_on, 12);
        footer(ctx, sheet.footer);
        return sheet.title;
    }

    /** The flags, numbered, in a frame of the warning colour - a flag should stand out. */
    function flagsBox(ctx, title, lines) {
        const pad = 2.8;
        const head = 11 * 1.2 * PT + 1;
        use(ctx, "body", 9.5, COLOR.ink);
        const wrapped = lines.map((line) => wrap(ctx, line, WIDTH - 2 * pad));
        const count = wrapped.reduce((sum, each) => sum + each.length, 0);
        const height = 2.1 + head + count * lineHeight(9.5) + 2.8;
        room(ctx, height + 3.7);
        const top = ctx.y;
        ctx.doc.setDrawColor(COLOR.no);
        ctx.doc.setLineWidth(0.26);
        ctx.doc.rect(MARGIN, top, WIDTH, height);
        use(ctx, "heading", 11, COLOR.no, 0.06);
        write(ctx, [ctx.caps(title)], MARGIN + pad, top + 2.1, 11);
        use(ctx, "body", 9.5, COLOR.ink);
        let y = top + 2.1 + head;
        wrapped.forEach((each) => {
            write(ctx, each, MARGIN + pad, y, 9.5);
            y += each.length * lineHeight(9.5);
        });
        ctx.y = top + height + 3.7;
    }

    /** The result on the left and the chart on the right, from the same top - the chart's
        heading drawn after the result, as BactiBrain draws it. */
    function resultBesideChart(ctx, sheet) {
        const head = 11 * 1.2 * PT + 1;
        const left = WIDTH * RESULT_SHARE;
        room(ctx, head + CHART_HEIGHT);
        const top = ctx.y;
        use(ctx, "heading", 11, COLOR.navy, 0.06);
        write(ctx, [ctx.caps(sheet.result_heading)], MARGIN, top, 11);
        const below = stack(ctx, sheet.result_rows, top + head, left - 4);
        use(ctx, "heading", 11, COLOR.navy, 0.06);
        write(ctx, [ctx.caps(sheet.chart_heading)], MARGIN + left, top, 11);
        const area = { left: MARGIN + left, top: top + head, width: WIDTH - left, height: CHART_HEIGHT };
        if (sheet.chart) {
            chart(ctx, sheet, area);
        } else {
            use(ctx, "body", 9.5, COLOR.label);
            write(ctx, wrap(ctx, sheet.chart_words.empty, area.width), area.left, area.top, 9.5);
        }
        ctx.y = Math.max(below, top + head + CHART_HEIGHT) + 2;
    }

    /** Each label small and in capitals, its value beneath it in bold; where the stack ends. */
    function stack(ctx, rows, top, width) {
        let y = top;
        rows.forEach(([label, value]) => {
            use(ctx, "heading", 7.5, COLOR.label, 0.09);
            write(ctx, [ctx.caps(label)], MARGIN, y, 7.5);
            y += 7.5 * 1.2 * PT + 0.3;
            use(ctx, "bold", 9.5, COLOR.ink);
            const lines = wrap(ctx, value, width);
            write(ctx, lines, MARGIN, y, 9.5);
            y += lines.length * lineHeight(9.5) + 1.6;
        });
        return y;
    }

    /** The chart in `area`, from validation.js's one geometry - the one the screen's SVG uses -
        the axes' names as written and the legend under the plot. */
    function chart(ctx, sheet, area) {
        const doc = ctx.doc;
        const at = CHART_ROOM;
        const path = root.BqolValidation.chartPath(sheet.chart, {
            left: area.left + at.left * PT, top: area.top + at.top * PT,
            width: area.width - (at.left + at.right) * PT, height: area.height - (at.top + at.bottom) * PT });
        const [x0, y0] = path.origin;
        const [x1, y1] = path.corner;
        doc.setLineWidth(0.5 * PT);
        doc.setDrawColor(COLOR.rule);
        path.y_ticks.forEach((t) => doc.line(x0, t.at[1], x1, t.at[1]));
        doc.setLineWidth(0.75 * PT);
        doc.setDrawColor(COLOR.ink);
        doc.line(x0, y0, x1, y0);
        doc.line(x0, y0, x0, y1);
        use(ctx, "body", 7, COLOR.label);
        path.x_ticks.forEach((t) => {
            doc.line(t.at[0], y0, t.at[0], y0 + at.tick * PT);
            doc.text(t.label, t.at[0], y0 + at.xTickText * PT, { align: "center" });
        });
        path.y_ticks.forEach((t) => {
            doc.line(x0, t.at[1], x0 - at.tick * PT, t.at[1]);
            doc.text(t.label, x0 - at.yTickText * PT, t.at[1] + at.baseline * PT, { align: "right" });
        });
        use(ctx, "heading", 7.5, COLOR.label);
        doc.text(sheet.chart_words.x, (x0 + x1) / 2, y0 + at.xLabelDrop * PT, { align: "center" });
        doc.text(sheet.chart_words.y, x0, y1 - (at.top - 8) * PT);
        [["predicted", COLOR.navy, false], ["corrected", COLOR.teal, true]].forEach(([key, color, dashed], row) => {
            series(ctx, path[key], color, dashed);
            legend(ctx, [x0, y0 + (at.legendTop + at.legendStep * row) * PT], color, dashed, sheet.chart_words.legends[row]);
        });
    }

    const DASHES = [3 * PT, 2 * PT];

    function series(ctx, drawn, color, dashed) {
        const doc = ctx.doc;
        doc.setDrawColor(color);
        doc.setFillColor(color);
        if (drawn.trend) {
            doc.setLineWidth(PT);
            if (dashed) doc.setLineDashPattern(DASHES, 0);
            doc.line(drawn.trend[0][0], drawn.trend[0][1], drawn.trend[1][0], drawn.trend[1][1]);
            doc.setLineDashPattern([], 0);
        }
        drawn.points.forEach(([x, y]) => doc.circle(x, y, 2.2 * PT, "F"));
    }

    /** A legend line under the plot, and its words beside it. */
    function legend(ctx, [x, y], color, dashed, words) {
        const doc = ctx.doc;
        const end = x + CHART_ROOM.legendLine * PT;
        doc.setDrawColor(color);
        doc.setLineWidth(PT);
        if (dashed) doc.setLineDashPattern(DASHES, 0);
        doc.line(x, y, end, y);
        doc.setLineDashPattern([], 0);
        use(ctx, "body", 7.5, COLOR.ink);
        doc.text(words, end + CHART_ROOM.legendGap * PT, y + CHART_ROOM.baseline * PT);
    }

    /* ---------------------------------------------------------------- pieces */
    function use(ctx, face, size, color, spacing) {
        const [family, style] = ctx.faces[face];
        ctx.doc.setFont(family, style);
        ctx.doc.setFontSize(size);
        ctx.doc.setTextColor(color);
        ctx.doc.setCharSpace((spacing || 0) * size * PT);
    }

    function lineHeight(size) {
        return size * 1.3 * PT;
    }

    function wrap(ctx, text, width) {
        return ctx.doc.splitTextToSize(String(text === undefined || text === null ? "" : text), width);
    }

    function write(ctx, lines, x, y, size, options) {
        lines.forEach((line, index) => {
            ctx.doc.text(line, x, y + index * lineHeight(size), Object.assign({ baseline: "top" }, options));
        });
    }

    /** A new page when `height` does not fit; true when one was started. */
    function room(ctx, height) {
        if (ctx.y + height <= BOTTOM) return false;
        ctx.doc.addPage();
        ctx.y = MARGIN;
        return true;
    }

    function rule(ctx, x1, x2, y, color, weight) {
        ctx.doc.setDrawColor(color);
        ctx.doc.setLineWidth(weight);
        ctx.doc.line(x1, y, x2, y);
    }

    function header(ctx, title, subtitle) {
        const top = ctx.y;
        use(ctx, "heading", 16, COLOR.navy);
        write(ctx, ["BactiQuant"], MARGIN, top, 16);
        use(ctx, "heading", 18, COLOR.navy);
        write(ctx, [title], MARGIN + WIDTH, top, 18, { align: "right" });
        use(ctx, "body", 9.5, COLOR.label);
        const below = top + 18 * 1.1 * PT;
        write(ctx, [subtitle], MARGIN + WIDTH, below, 9.5, { align: "right" });
        const bottom = below + lineHeight(9.5) + 2.6;
        rule(ctx, MARGIN, MARGIN + WIDTH, bottom, COLOR.navy, 0.4);
        ctx.y = bottom + 3.7;
    }

    /** The header's labelled boxes, three to a row, framed. */
    function info(ctx, cells) {
        const column = WIDTH / 3;
        const top = ctx.y;
        for (let start = 0; start < cells.length; start += 3) {
            const row = cells.slice(start, start + 3);
            const values = row.map(([, value]) => {
                use(ctx, "body", 9.5, COLOR.ink);
                return wrap(ctx, value, column - 4.8);
            });
            const height = 1.6 + 7.5 * 1.2 * PT + 0.3 + Math.max(...values.map((v) => v.length)) * lineHeight(9.5) + 1.6;
            row.forEach(([label], index) => {
                const x = MARGIN + index * column + 2.4;
                use(ctx, "heading", 7.5, COLOR.label, 0.09);
                write(ctx, [ctx.caps(String(label))], x, ctx.y + 1.6, 7.5);
                use(ctx, "body", 9.5, COLOR.ink);
                write(ctx, values[index], x, ctx.y + 1.6 + 7.5 * 1.2 * PT + 0.3, 9.5);
            });
            ctx.y += height;
            if (start + 3 < cells.length) rule(ctx, MARGIN, MARGIN + WIDTH, ctx.y, COLOR.cell, 0.26);
        }
        for (let index = 1; index < 3; index += 1) {
            const x = MARGIN + index * column;
            ctx.doc.setDrawColor(COLOR.cell);
            ctx.doc.line(x, top, x, ctx.y);
        }
        ctx.doc.setDrawColor(COLOR.frame);
        ctx.doc.setLineWidth(0.26);
        ctx.doc.rect(MARGIN, top, WIDTH, ctx.y - top);
        ctx.y += 3.7;
    }

    function heading(ctx, text) {
        // Never alone at the foot of a page: room for the heading and a line under it.
        room(ctx, 11 * 1.2 * PT + 1 + 3 * lineHeight(9.5));
        use(ctx, "heading", 11, COLOR.navy, 0.06);
        write(ctx, [ctx.caps(text)], MARGIN, ctx.y, 11);
        ctx.y += 11 * 1.2 * PT + 1;
    }

    /** A table: the header again on every page it runs onto, a row never split. */
    function table(ctx, columns, rows) {
        const titled = columns.some((column) => column.title);
        if (titled) tableHead(ctx, columns);
        rows.forEach((cells) => {
            const lines = cells.map((text, index) => {
                face(ctx, columns[index]);
                return wrap(ctx, text, columns[index].width - 3.2);
            });
            const height = Math.max(...lines.map((l) => l.length), 1) * lineHeight(9.5) + 2.2;
            if (room(ctx, height) && titled) tableHead(ctx, columns);
            let x = MARGIN;
            cells.forEach((text, index) => {
                face(ctx, columns[index], text);
                write(ctx, lines[index], x + 1.6, ctx.y + 1.1, 9.5);
                x += columns[index].width;
            });
            ctx.y += height;
            rule(ctx, MARGIN, MARGIN + WIDTH, ctx.y, COLOR.rule, 0.26);
        });
        ctx.y += 3.2;
    }

    function tableHead(ctx, columns) {
        use(ctx, "heading", 7.5, COLOR.label, 0.09);
        let x = MARGIN;
        columns.forEach((column) => {
            write(ctx, [ctx.caps(String(column.title || ""))], x + 1.6, ctx.y + 1.1, 7.5);
            x += column.width;
        });
        ctx.y += 7.5 * 1.2 * PT + 2.2;
        rule(ctx, MARGIN, MARGIN + WIDTH, ctx.y, COLOR.navy, 0.26);
    }

    /** A cell's type: the result column bold and coloured Yes / No, as on screen. */
    function face(ctx, column, text) {
        if (column.result && !column.plain) {
            const color = text === "Yes" ? COLOR.yes : text === "No" ? COLOR.no : COLOR.ink;
            use(ctx, "bold", 9.5, color);
        } else if (column.result) {
            use(ctx, "bold", 9.5, COLOR.ink);
        } else {
            use(ctx, "body", 9.5, column.color || COLOR.ink);
        }
    }

    function paragraphs(ctx, texts) {
        use(ctx, "body", 9.5, COLOR.ink);
        texts.forEach((text) => {
            const lines = wrap(ctx, text, WIDTH);
            lines.forEach((line) => {
                room(ctx, lineHeight(9.5));
                write(ctx, [line], MARGIN, ctx.y, 9.5);
                ctx.y += lineHeight(9.5);
            });
            ctx.y += 1.2;
        });
        ctx.y += 2;
    }

    /** Two lines to sign on, well below the last section, as on paper. A
        validation's second is the date, and has less room above it. */
    function signature(ctx, performed, second, space) {
        const gap = space || 22;
        room(ctx, gap + 8);
        ctx.y += gap;
        const half = (WIDTH - 5.3) / 2;
        [[performed, MARGIN], [second || "Customer signature and date", MARGIN + half + 5.3]].forEach(([text, x]) => {
            rule(ctx, x, x + half, ctx.y, COLOR.ink, 0.26);
            use(ctx, "body", 9, COLOR.label);
            write(ctx, wrap(ctx, text, half), x, ctx.y + 1, 9);
        });
        ctx.y += 1 + 2 * lineHeight(9);
    }

    function footer(ctx, text) {
        room(ctx, 4.2 + 1.6 + lineHeight(8));
        ctx.y += 4.2;
        rule(ctx, MARGIN, MARGIN + WIDTH, ctx.y, COLOR.frame, 0.26);
        use(ctx, "body", 8, COLOR.foot);
        write(ctx, wrap(ctx, text, WIDTH), MARGIN, ctx.y + 1.6, 8);
    }

    /** Which report and which page, at the foot of every page - a report runs to two. */
    function pageNumbers(ctx, label, numbered) {
        const total = ctx.doc.getNumberOfPages();
        for (let page = 1; page <= total; page += 1) {
            ctx.doc.setPage(page);
            use(ctx, "body", 7.5, COLOR.foot);
            const y = PAGE_H - 10;
            ctx.doc.text(label, MARGIN, y, { baseline: "top" });
            ctx.doc.text(numbered(page, total), MARGIN + WIDTH, y, { baseline: "top", align: "right" });
        }
    }

    const api = { make: make, FONT_FILES: FONT_FILES };
    root.BqolReportPdf = api;
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
