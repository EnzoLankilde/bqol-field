/* BQOL Field - Validation of Normalisation: the calculation, on the iPad.

   The same rule as the platform's src/field_validation.py, written a second
   time so the technician sees the factor on site. It spells no constant, no
   limit, no pattern, no field name and no word: every one comes from the
   pack's `validation` entry (`field_validation.pack_entry()`), and the shared
   cases in tests/fixtures/field_validation_cases.json run through both.

   Three float rules keep the two languages identical to the last bit: sums
   added left to right, a number shown rounded half-up from its exact value
   (toFixed), and every threshold compared on integers scaled by the pack's
   `scale`. Change the arithmetic in one, change it in the other, in the same
   order of operations. Pure: no page, no storage, no network. */
"use strict";

(function (root) {
    /** A reading as a number - a comma or a point for the decimals - or null. */
    function readNumber(text, pattern) {
        const cleaned = String(text == null ? "" : text).trim().replace(/ /g, "").replace(/,/g, ".");
        if (!new RegExp(pattern).test(cleaned)) return null;
        return Number(cleaned);
    }

    function scaled(value, entry) {
        return Math.floor(value * entry.scale + 1 / 2);   // half, as the platform adds 0.5
    }

    /** A left-to-right sum, as the platform's `_total` adds. */
    function total(values) {
        let sum = 0;
        for (const value of values) sum = sum + value;
        return sum;
    }

    /** `value` with `places` decimals, rounded half-up from its exact value; "" for none. */
    function formatNumber(value, places) {
        if (value === null || value === undefined || !isFinite(value)) return "";
        const text = value.toFixed(places);
        return text.charAt(0) === "-" && text.replace(/[-0.]/g, "") === "" ? text.slice(1) : text;
    }

    /** A scaled integer as a decimal: at least `places` decimals, more only when it has them. */
    function scaledText(amount, places, entry) {
        const sign = amount < 0 ? "-" : "";
        const size = Math.abs(amount);
        const whole = Math.floor(size / entry.scale);
        const rest = size - whole * entry.scale;
        const decimals = String(rest).padStart(entry.compare_places, "0").replace(/0+$/, "").padEnd(places, "0");
        return decimals ? `${sign}${whole}.${decimals}` : `${sign}${whole}`;
    }

    // --- readings ------------------------------------------------------------

    function typedRow(fields, names) {
        const turner = String(fields[names.turner] || "").trim();
        const tops = names.tops.map((name) => String(fields[name] || "").trim());
        if (!turner && !tops.some(Boolean)) return null;
        return { turner: turner, tops: tops };
    }

    /** The readings in a form's fields: rows left fully blank are left out. */
    function readingsFrom(fields, entry) {
        const solutions = [];
        entry.fields.solutions.forEach((names, index) => {
            const typed = typedRow(fields, names);
            if (typed) solutions.push({ position: index + 1, turner: typed.turner, tops: typed.tops });
        });
        return {
            solutions: solutions, blank: typedRow(fields, entry.fields.blank),
            current_factor: String(fields[entry.fields.header.current_factor] || "").trim(),
        };
    }

    // --- the calculation -----------------------------------------------------

    function numbers(method, entry) {
        const read = {};
        for (const name of Object.keys(method)) {
            const cleaned = String(method[name] == null ? "" : method[name]).trim();
            if (!new RegExp(entry.constant_pattern).test(cleaned)) return null;
            read[name] = Number(cleaned);
        }
        return scaled(read.turner_slope, entry) !== 0 ? read : null;
    }

    function average(texts, entry) {
        const values = texts.map((text) => readNumber(text, entry.number_pattern));
        if (values.length !== entry.top_values || values.some((value) => value === null)) return null;
        return total(values) / entry.top_values;
    }

    function readBlank(typed, entry) {
        if (!typed) return { blank: null, unreadable: false };
        const turner = readNumber(typed.turner, entry.number_pattern);
        const mkl2 = average(typed.tops, entry);
        if (turner === null || mkl2 === null) return { blank: null, unreadable: true };
        return { blank: { turner: turner, mkl2: mkl2, corrected: null }, unreadable: false };
    }

    function emptyPoint(position, dropped) {
        return { position: position, turner: null, mkl2: null, concentration: null, analysis: null,
            predicted: null, used: null, dropped: dropped, corrected: null, mean: null, stdev: null, cv: null };
    }

    /** One solution: concentration from the raw reading, prediction from the blank-corrected one. */
    function point(typed, blank, n, entry) {
        const turner = readNumber(typed.turner, entry.number_pattern);
        const mkl2 = average(typed.tops, entry);
        if (turner === null || mkl2 === null) return emptyPoint(typed.position, "unreadable");
        const concentration = (turner - n.turner_intercept) / n.turner_slope;
        const analysis = turner - (blank !== null ? blank.turner : 0);
        const predicted = n.mkl2_slope * ((analysis - n.turner_intercept) / n.turner_slope) + n.mkl2_intercept;
        let dropped = "";
        if (scaled(mkl2, entry) > scaled(n.saturation, entry)) dropped = "saturated";
        else if (scaled(predicted, entry) < scaled(1, entry)) dropped = "prediction_below_one";
        const p = emptyPoint(typed.position, dropped);
        Object.assign(p, { turner: turner, mkl2: mkl2, concentration: concentration, analysis: analysis,
            predicted: predicted, used: dropped ? null : mkl2 });
        return p;
    }

    /** Excel's SLOPE, INTERCEPT and RSQ; null when the x values are all equal. */
    function line(xs, ys, entry) {
        const count = xs.length;
        const xMean = total(xs) / count;
        const yMean = total(ys) / count;
        const sxx = total(xs.map((x) => (x - xMean) * (x - xMean)));
        const sxy = total(xs.map((x, i) => (x - xMean) * (ys[i] - yMean)));
        const syy = total(ys.map((y) => (y - yMean) * (y - yMean)));
        if (sxx === 0) return null;
        const slope = sxy / sxx;
        const denominator = sxx * syy;
        const r2 = count >= entry.r2_min_points && denominator !== 0 ? (sxy * sxy) / denominator : null;
        return { slope: slope, intercept: yMean - slope * xMean, r2: r2, points: count };
    }

    function factorOf(used, entry) {
        if (used.length < entry.min_solutions) return { factor: null, problem: "too_few_points" };
        const xs = used.map((p) => p.concentration);
        const predicted = line(xs, used.map((p) => p.predicted), entry);
        const measured = line(xs, used.map((p) => p.used), entry);
        if (predicted === null || measured === null) return { factor: null, problem: "same_concentration" };
        if (measured.slope === 0 || !isFinite(predicted.slope / measured.slope)) {
            return { factor: null, problem: "flat_reading" };
        }
        return { factor: predicted.slope / measured.slope, problem: "" };
    }

    function agreement(p, factor, blank) {
        const blankMkl2 = blank !== null ? blank.mkl2 : 0;
        const corrected = p.used * factor - blankMkl2 * factor;
        const mean = (p.predicted + corrected) / 2;
        const stdev = Math.sqrt((p.predicted - mean) * (p.predicted - mean)
            + (corrected - mean) * (corrected - mean));
        const cv = mean !== 0 ? stdev / mean * 100 : null;
        return Object.assign({}, p, { corrected: corrected, mean: mean, stdev: stdev, cv: cv });
    }

    function change(rounded, current, n, entry) {
        if (current === null) return { change: null, text: "", over: false };
        const amount = scaled(rounded, entry) - scaled(current, entry);
        return { change: amount / entry.scale, text: scaledText(amount, entry.places.change, entry),
            over: Math.abs(amount) > scaled(n.change_limit, entry) };
    }

    function flagsOf(rounded, corrected, over, n, entry) {
        const flags = [];
        if (scaled(rounded, entry) < scaled(n.factor_low, entry)) flags.push("factor_low");
        if (scaled(rounded, entry) > scaled(n.factor_high, entry)) flags.push("factor_high");
        if (corrected.r2 !== null && scaled(corrected.r2, entry) < scaled(n.r2_floor, entry)) flags.push("r2_low");
        if (over) flags.push("change_over_limit");
        return flags;
    }

    function result(points, blank, extra) {
        return Object.assign({
            points: points, blank: blank, predicted_line: null, corrected_line: null,
            factor: null, factor_text: "", current_factor: null, change: null, change_text: "",
            flags: [], problems: [], needs_product_manager: false, chart: null,
        }, extra);
    }

    /** Work a validation out with `method` - the pack's, or one a report file carries. */
    function calculate(readings, entry, method) {
        const n = numbers(method || entry.method, entry);
        const current = readNumber(readings.current_factor, entry.number_pattern);
        if (n === null) {
            return result([], null, { current_factor: current, problems: ["method_unreadable"],
                needs_product_manager: current === null });
        }
        const read = readBlank(readings.blank, entry);
        const points = readings.solutions.map((typed) => point(typed, read.blank, n, entry));
        const found = factorOf(points.filter((p) => p.used !== null), entry);
        const problems = [read.unreadable ? "blank_unreadable" : "", found.problem].filter(Boolean);
        if (problems.length) {
            return result(points, read.blank, { current_factor: current, problems: problems,
                needs_product_manager: current === null });
        }
        return workedOut(points, read.blank, found.factor, current, n, entry);
    }

    function workedOut(points, blank, factor, current, n, entry) {
        points = points.map((p) => (p.used !== null ? agreement(p, factor, blank) : p));
        const used = points.filter((p) => p.used !== null);
        const xs = used.map((p) => p.concentration);
        const predicted = line(xs, used.map((p) => p.predicted), entry);
        const corrected = line(xs, used.map((p) => p.corrected), entry);
        if (blank !== null) blank = { turner: blank.turner, mkl2: blank.mkl2, corrected: blank.mkl2 * factor };
        const text = formatNumber(factor, entry.places.factor);
        const rounded = Number(text);
        const moved = change(rounded, current, n, entry);
        return result(points, blank, {
            predicted_line: predicted, corrected_line: corrected, factor: factor, factor_text: text,
            current_factor: current, change: moved.change, change_text: moved.text,
            flags: flagsOf(rounded, corrected, moved.over, n, entry),
            needs_product_manager: current === null || moved.over,
            chart: chart(used, predicted, corrected, entry),
        });
    }

    // --- the chart -----------------------------------------------------------

    function step(span, entry) {
        const raw = span / entry.chart.steps;
        const decade = entry.chart.decade;
        let power = 1;
        while (scaled(power * decade, entry) <= scaled(raw, entry)) power = power * decade;
        while (scaled(power, entry) > scaled(raw, entry)) power = power / decade;
        for (const multiple of entry.chart.multiples.concat([decade])) {
            if (scaled(power * multiple, entry) >= scaled(raw, entry)) return power * multiple;
        }
        return power * decade;
    }

    function axis(values, entry) {
        let low = 0;
        let high = 0;
        for (const value of values) {
            if (value < low) low = value;
            if (value > high) high = value;
        }
        const span = scaled(high - low, entry) > 0 ? high - low : 1;
        const size = step(span, entry);
        let first = Math.floor(low / size);
        while (scaled((first + 1) * size, entry) <= scaled(low, entry)) first = first + 1;
        while (scaled(first * size, entry) > scaled(low, entry)) first = first - 1;
        let last = Math.ceil(high / size);
        while (scaled((last - 1) * size, entry) >= scaled(high, entry)) last = last - 1;
        while (scaled(last * size, entry) < scaled(high, entry)) last = last + 1;
        if (!(last > first)) last = first + 1;
        const ticks = [];
        for (let k = first; k <= last; k += 1) ticks.push(k * size);
        return { low: first * size, high: last * size, step: size, ticks: ticks };
    }

    function ends(l, low, high) {
        return [[low, l.slope * low + l.intercept], [high, l.slope * high + l.intercept]];
    }

    function chart(used, predicted, corrected, entry) {
        const xs = used.map((p) => p.concentration);
        let low = xs[0];
        let high = xs[0];
        for (const x of xs) {
            if (x < low) low = x;
            if (x > high) high = x;
        }
        const predictedEnds = ends(predicted, low, high);
        const correctedEnds = ends(corrected, low, high);
        const ys = used.map((p) => p.predicted).concat(used.map((p) => p.corrected))
            .concat(predictedEnds.concat(correctedEnds).map((end) => end[1]));
        return {
            x: axis(xs, entry), y: axis(ys, entry),
            predicted: used.map((p) => [p.concentration, p.predicted]),
            corrected: used.map((p) => [p.concentration, p.corrected]),
            predicted_line: predictedEnds, corrected_line: correctedEnds,
        };
    }

    // --- the chart's geometry ------------------------------------------------

    /** A tick's label: as many decimals as the step between ticks needs, and no more -
        the platform's `validation_chart.tick_text`, so both draw the same axes. */
    function tickText(value, axis, entry) {
        let places = 0;
        if (axis.ticks.length > 1) {
            let gap = Math.abs(axis.ticks[1] - axis.ticks[0]);
            while (gap > 0 && gap < 1 - 1 / entry.scale && places < entry.compare_places) {
                gap = gap * entry.chart.decade;
                places = places + 1;
            }
        }
        const text = value.toFixed(places);
        return text.replace(/[-0.]/g, "") === "" ? "0" : text;
    }

    /** The result's chart with each axis's labels written, so a drawing - the screen's
        or the PDF's - needs no pack to label its ticks. */
    function labelled(chart, entry) {
        const withLabels = (axis) => Object.assign({}, axis, {
            labels: axis.ticks.map((tick) => tickText(tick, axis, entry)),
        });
        return Object.assign({}, chart, { x: withLabels(chart.x), y: withLabels(chart.y) });
    }

    function fraction(value, axis) {
        const span = axis.high - axis.low;
        return span ? (value - axis.low) / span : 0;
    }

    /** The chart placed in `box` ({left, top, width, height} - the plot itself, y growing
        down): every tick, point and trend-line end in drawing units. One geometry for both
        renderers - the screen's SVG and the PDF - as `validation_chart.place` is for the
        platform's. A labelled chart (`labelled`) gives each tick its text. */
    function chartPath(chart, box) {
        const across = (x) => box.left + fraction(x, chart.x) * box.width;
        const up = (y) => box.top + box.height - fraction(y, chart.y) * box.height;
        const spot = (point) => [across(point[0]), up(point[1])];
        const labelOf = (axis, index) => (axis.labels ? axis.labels[index] : String(axis.ticks[index]));
        const drawn = (points, trend) => ({ points: points.map(spot), trend: trend ? trend.map(spot) : null });
        return {
            origin: [across(chart.x.low), up(chart.y.low)],
            corner: [across(chart.x.high), up(chart.y.high)],
            x_ticks: chart.x.ticks.map((value, index) => ({
                value: value, label: labelOf(chart.x, index), at: [across(value), up(chart.y.low)] })),
            y_ticks: chart.y.ticks.map((value, index) => ({
                value: value, label: labelOf(chart.y, index), at: [across(chart.x.low), up(value)] })),
            predicted: drawn(chart.predicted, chart.predicted_line),
            corrected: drawn(chart.corrected, chart.corrected_line),
        };
    }

    // --- shown ---------------------------------------------------------------

    function pointShown(p, entry) {
        const rfu = entry.places.rfu;
        return {
            position: p.position, mkl2: formatNumber(p.mkl2, rfu),
            concentration: formatNumber(p.concentration, entry.places.concentration),
            predicted: formatNumber(p.predicted, rfu), used: formatNumber(p.used, rfu),
            dropped: entry.words.dropped[p.dropped] || "", corrected: formatNumber(p.corrected, rfu),
            mean: formatNumber(p.mean, rfu), stdev: formatNumber(p.stdev, rfu),
            cv: formatNumber(p.cv, entry.places.cv),
        };
    }

    function lineShown(l, entry) {
        if (l === null) return null;
        const slope = formatNumber(l.slope, entry.places.slope);
        const intercept = formatNumber(l.intercept, entry.places.intercept);
        const negative = intercept.charAt(0) === "-";
        return { slope: slope, intercept: intercept, r2: formatNumber(l.r2, entry.places.r2),
            equation: `y = ${slope}x ${negative ? "-" : "+"} ${negative ? intercept.slice(1) : intercept}` };
    }

    /** The result as the report shows it - every number as text, every code as words. */
    function display(r, entry) {
        const rfu = entry.places.rfu;
        return {
            points: r.points.map((p) => pointShown(p, entry)),
            blank: r.blank === null ? null
                : { mkl2: formatNumber(r.blank.mkl2, rfu), corrected: formatNumber(r.blank.corrected, rfu) },
            predicted_line: lineShown(r.predicted_line, entry),
            corrected_line: lineShown(r.corrected_line, entry),
            factor: r.factor_text,
            current_factor: r.current_factor === null ? ""
                : scaledText(scaled(r.current_factor, entry), entry.places.factor, entry),
            change: r.change_text,
            flags: r.flags.map((code) => entry.words.flags[code]),
            problems: r.problems.map((code) => entry.words.problems[code]),
            needs_product_manager: r.needs_product_manager,
        };
    }

    // --- the form ------------------------------------------------------------

    function checkDate(value, today, entry, errors) {
        const name = entry.fields.header.performed_on;
        if (!value) { errors[name] = entry.messages.date_required; return; }
        let real = false;
        if (new RegExp(entry.date_pattern).test(value)) {
            const [y, m, d] = value.split("-").map(Number);
            const day = new Date(0);
            day.setUTCFullYear(y, m - 1, d);   // never Date.UTC, which reads years 0-99 as 1900-1999
            real = y >= 1 && day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
        }
        if (!real) errors[name] = entry.messages.date_format;
        else if (value > today) errors[name] = entry.messages.date_future;
    }

    function checkText(values, name, required, entry, errors) {
        if (required && !values[name]) errors[name] = entry.messages[required];
        else if (values[name].length > entry.limits[name]) errors[name] = entry.messages[`too_long_${name}`];
    }

    function checkHeader(values, people, entry, errors) {
        const by = entry.fields.header.performed_by;
        if (values[by] && people != null && people.indexOf(values[by]) < 0) {
            errors[by] = entry.messages.person_unknown;
        } else {
            checkText(values, by, "performed_by_required", entry, errors);
        }
        checkText(values, entry.fields.header.optics_serial, "optics_serial_required", entry, errors);
        checkText(values, entry.fields.header.turner_model, "turner_model_required", entry, errors);
    }

    function checkRows(values, entry, errors) {
        const rows = entry.fields.solutions.map((names) => [names, "reading_missing"])
            .concat([[entry.fields.blank, "blank_partial"]]);
        for (const [names, missing] of rows) {
            const all = [names.turner].concat(names.tops);
            if (!all.some((name) => values[name])) continue;
            for (const name of all) {
                if (!values[name]) errors[name] = entry.messages[missing];
                else if (readNumber(values[name], entry.number_pattern) === null) {
                    errors[name] = entry.messages.reading_unreadable;
                }
            }
        }
    }

    function checkCurrent(values, entry, errors) {
        const header = entry.fields.header;
        if (!values[header.current_factor]) return;
        const current = readNumber(values[header.current_factor], entry.number_pattern);
        if (current === null || scaled(current, entry) <= 0) {
            errors[header.current_factor] = entry.messages.current_factor_unreadable;
        }
        if (!Object.prototype.hasOwnProperty.call(entry.sources, values[header.current_factor_source])) {
            errors[header.current_factor_source] = entry.messages.source_required;
        }
    }

    function checkApproval(values, r, entry, errors) {
        const header = entry.fields.header;
        const approval = values[header.approval];
        if (!Object.prototype.hasOwnProperty.call(entry.approvals, approval)) {
            errors[header.approval] = entry.messages.approval_required;
        } else if (approval === "technician" && r.current_factor === null) {
            errors[header.approval] = entry.messages.technician_no_current;
        } else if (approval === "technician" && r.flags.indexOf("change_over_limit") >= 0) {
            errors[header.approval] = entry.messages.technician_over_limit;
        }
        const required = approval === "product_manager" ? "approved_by_required" : "";
        checkText(values, header.approved_by, required, entry, errors);
    }

    /** Why a validation as typed cannot be finished, by field - {} when it can.
        `today` is ISO; `people` the initials who may be named, or null for anybody. */
    function check(fields, entry, today, people) {
        const values = {};
        const names = Object.keys(entry.fields.header).map((key) => entry.fields.header[key]);
        entry.fields.solutions.concat([entry.fields.blank]).forEach((row) => {
            names.push(row.turner);
            row.tops.forEach((name) => names.push(name));
        });
        for (const name of names) values[name] = String(fields[name] == null ? "" : fields[name]).trim();
        const errors = {};
        checkDate(values[entry.fields.header.performed_on], today, entry, errors);
        checkHeader(values, people, entry, errors);
        checkRows(values, entry, errors);
        const r = calculate(readingsFrom(values, entry), entry);
        const problems = r.problems.filter((code) => code !== "blank_unreadable");
        if (problems.length) errors[entry.fields.readings] = entry.words.problems[problems[0]];
        checkCurrent(values, entry, errors);
        checkApproval(values, r, entry, errors);
        return errors;
    }

    // --- the document's words ------------------------------------------------
    // Their one owner is field_validation.DOCUMENT_TEXT, packed as `document`; these
    // fill and capitalise them exactly as its `document_text` and `capitals` do.

    /** `text` with each `{name}` filled from `values`, by `pattern` - a brace in a value is never read again. */
    function fill(text, values, pattern) {
        return String(text).replace(new RegExp(pattern, "g"), (match, name) => {
            if (!Object.prototype.hasOwnProperty.call(values, name)) throw new Error(`No value for {${name}}.`);
            return String(values[name]);
        });
    }

    /** One of the document's words, its `{name}`s filled - field_validation.document_text's twin. */
    function documentText(entry, key, values) {
        const text = entry.document.text[key];
        if (text === undefined) throw new Error(`The pack has no document text "${key}".`);
        return fill(text, values || {}, entry.document.placeholder);
    }

    /** `text` in capitals as the papers print labels - but a word in `keepCase` ("nM") as written. */
    function capitals(text, keepCase) {
        const kept = (keepCase || []).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
        if (!kept) return String(text).toUpperCase();
        return String(text).split(new RegExp(`(\\b(?:${kept})\\b)`))
            .map((part) => (keepCase.indexOf(part) >= 0 ? part : part.toUpperCase())).join("");
    }

    const api = {
        readNumber: readNumber, readingsFrom: readingsFrom, calculate: calculate,
        formatNumber: formatNumber, display: display, check: check,
        tickText: tickText, labelled: labelled, chartPath: chartPath,
        fill: fill, documentText: documentText, capitals: capitals,
    };
    root.BqolValidation = api;
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
