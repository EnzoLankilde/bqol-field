/* BQOL Field - a finished service or installation report as a PDF, drawn in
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
        rule: "#e6e8ee", notes: "#3b3f4a", foot: "#6b6f7a", yes: "#1b5130", no: "#8a3d05",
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

    /** The report as a PDF Blob. `kind` is "service" or "installation". */
    function make(sheet, kind, fonts) {
        const JsPDF = root.jspdf && root.jspdf.jsPDF;
        if (!JsPDF) throw new Error("The PDF library did not load.");
        const doc = new JsPDF({ unit: "mm", format: "a4", compress: true });
        const ctx = { doc: doc, faces: registerFonts(doc, fonts), y: MARGIN };
        const draw = kind === "installation" ? installation : service;
        const title = draw(ctx, sheet);
        pageNumbers(ctx, `BQOL serial ${sheet.bq} · ${title}`);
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
                write(ctx, [String(label).toUpperCase()], x, ctx.y + 1.6, 7.5);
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
        write(ctx, [text.toUpperCase()], MARGIN, ctx.y, 11);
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
            write(ctx, [String(column.title || "").toUpperCase()], x + 1.6, ctx.y + 1.1, 7.5);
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

    /** Two lines to sign on, well below the last section, as on paper. */
    function signature(ctx, performed) {
        room(ctx, 22 + 8);
        ctx.y += 22;
        const half = (WIDTH - 5.3) / 2;
        [[performed, MARGIN], ["Customer signature and date", MARGIN + half + 5.3]].forEach(([text, x]) => {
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
    function pageNumbers(ctx, label) {
        const total = ctx.doc.getNumberOfPages();
        for (let page = 1; page <= total; page += 1) {
            ctx.doc.setPage(page);
            use(ctx, "body", 7.5, COLOR.foot);
            const y = PAGE_H - 10;
            ctx.doc.text(label, MARGIN, y, { baseline: "top" });
            ctx.doc.text(`Page ${page} of ${total}`, MARGIN + WIDTH, y, { baseline: "top", align: "right" });
        }
    }

    const api = { make: make, FONT_FILES: FONT_FILES };
    root.BqolReportPdf = api;
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
