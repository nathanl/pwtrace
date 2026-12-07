const path = require("path");
const Trace = require("../trace");
const { compareTraces } = require("../compare");
const { describeTarget, displayMethod } = require("../describe");
const { formatTable, tableWidth } = require("../table");
const { safe } = require("../sanitize");
const { formatDuration, printJson, describeOutcome } = require("../format");

// Rows of context shown around the first difference
const BEFORE = 2;
const AFTER = 6;
const MAX_LISTED = 10;

async function compareCommand(fileA, fileB, options) {
  const a = new Trace(fileA).load();
  const b = new Trace(fileB).load();
  const result = compareTraces(a, b);
  const { rows, unitsA, unitsB } = result;

  const stepNumber = (trace, action) => trace.actions.indexOf(action) + 1;
  const unitAction = (units, u, trace) =>
    u === null ? null : trace.actions[units[u].first];
  const unitCount = (units, u) =>
    u === null ? 0 : units[u].last - units[u].first + 1;
  // "26 ✓ expect #status to.have.text (512ms)", "×3" for a run of repeats
  const describe = (trace, units, u) => {
    const action = unitAction(units, u, trace);
    if (!action) return "";
    const count = unitCount(units, u);
    const mark =
      action.status === "passed"
        ? "✓"
        : action.recovered
          ? "✗ (recovered)"
          : "✗";
    const target = describeTarget(trace, action, { short: true });
    return `${mark} ${displayMethod(action)}${target ? ` ${target}` : ""} (${formatDuration(action.duration)})${count > 1 ? ` ×${count}` : ""}`;
  };
  const stepCell = (trace, units, u) => {
    if (u === null) return "";
    const { first, last } = units[u];
    return first === last ? String(first + 1) : `${first + 1}–${last + 1}`;
  };
  // An event's place: "step 26 (row 31)"
  const eventJson = (e) => ({ step: e.step, row: e.row });

  if (options.format === "json") {
    const rowJson = (row) => ({
      a: row.a === null ? null : stepCell(a, unitsA, row.a),
      b: row.b === null ? null : stepCell(b, unitsB, row.b),
      a_action: row.a === null ? null : describe(a, unitsA, row.a),
      b_action: row.b === null ? null : describe(b, unitsB, row.b),
    });
    const fd = result.firstDifference;
    printJson({
      a: {
        file: fileA,
        result: a.getResult(),
        duration_ms: a.getTotalDuration(),
        actions: a.actions.length,
      },
      b: {
        file: fileB,
        result: b.getResult(),
        duration_ms: b.getTotalDuration(),
        actions: b.actions.length,
      },
      steps: {
        matched: result.matched,
        only_in_a: result.onlyInA,
        only_in_b: result.onlyInB,
      },
      first_difference:
        fd === null
          ? null
          : {
              row: fd,
              context: rows
                .slice(Math.max(0, fd - BEFORE), fd + AFTER)
                .map(rowJson),
            },
      order_changed: result.moved.map((m) => ({
        event: m.label,
        a: eventJson(m.a),
        b: eventJson(m.b),
        across_failing_step: m.crosses,
      })),
      only_in_a: result.onlyEventsA.map((e) => ({
        event: e.label,
        step: e.step,
      })),
      only_in_b: result.onlyEventsB.map((e) => ({
        event: e.label,
        step: e.step,
      })),
      timing: result.timing.map(({ a: x, b: y }) => ({
        a_step: stepNumber(a, x),
        b_step: stepNumber(b, y),
        method: displayMethod(x),
        a_duration_ms: x.duration,
        b_duration_ms: y.duration,
      })),
    });
    return;
  }

  const name = (file) => path.basename(file);
  console.log();
  console.log(
    `A: ${name(fileA)}  ${formatDuration(a.getTotalDuration())}, ${a.actions.length} actions  ${describeOutcome(a)}`,
  );
  console.log(
    `B: ${name(fileB)}  ${formatDuration(b.getTotalDuration())}, ${b.actions.length} actions  ${describeOutcome(b)}`,
  );
  console.log();
  console.log(
    `Steps: ${result.matched} matched, ${result.onlyInA} only in A, ${result.onlyInB} only in B (matched by test step, action and locator; repeats count once)`,
  );

  const fd = result.firstDifference;
  console.log();
  if (fd === null) {
    console.log("The runs did the same steps, with the same results.");
  } else {
    console.log("First difference:");
    const context = rows.slice(Math.max(0, fd - BEFORE), fd + AFTER);
    const widest = tableWidth(options);
    console.log(
      formatTable(
        ["A #", "A", "B #", "B"],
        context.map((row) => [
          stepCell(a, unitsA, row.a),
          row.a === null ? "—" : describe(a, unitsA, row.a),
          stepCell(b, unitsB, row.b),
          row.b === null ? "—" : describe(b, unitsB, row.b),
        ]),
        { maxWidth: widest },
      ),
    );
  }

  const where = (e) => `step ${e.step}`;
  if (result.moved.length > 0) {
    console.log();
    console.log(
      "Order changed (happened at a different point among the matched steps):",
    );
    for (const m of result.moved.slice(0, MAX_LISTED)) {
      const note = m.crosses
        ? "  ← before the failing step in one run only"
        : "";
      console.log(
        `  ${safe(m.label, 160)}: A ${where(m.a)}, B ${where(m.b)}${note}`,
      );
    }
    if (result.moved.length > MAX_LISTED) {
      console.log(
        `  … and ${result.moved.length - MAX_LISTED} more (see --format json)`,
      );
    }
  }
  const listEvents = (title, events) => {
    if (events.length === 0) return;
    console.log();
    console.log(title);
    for (const e of events.slice(0, MAX_LISTED)) {
      console.log(`  ${safe(e.label, 160)} (${where(e)})`);
    }
    if (events.length > MAX_LISTED) {
      console.log(
        `  … and ${events.length - MAX_LISTED} more (see --format json)`,
      );
    }
  };
  listEvents(
    "Only in A (responses and failed requests, up to where B failed):",
    result.onlyEventsA,
  );
  listEvents(
    "Only in B (responses, failed requests and console errors):",
    result.onlyEventsB,
  );
  if (result.timing.length > 0) {
    console.log();
    console.log("Timing (waiting steps that took 2× as long and 200ms+ more):");
    for (const { a: x, b: y } of result.timing.slice(0, MAX_LISTED)) {
      console.log(
        `  ${displayMethod(x)} ${describeTarget(a, x, { short: true })}: A step ${stepNumber(a, x)} ${formatDuration(x.duration)}, B step ${stepNumber(b, y)} ${formatDuration(y.duration)}`,
      );
    }
  }
  console.log();
}

module.exports = compareCommand;
