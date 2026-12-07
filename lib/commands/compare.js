const path = require("path");
const Trace = require("../trace");
const { compareTraces } = require("../compare");
const { describeTarget, displayMethod } = require("../describe");
const { formatTable, tableWidth } = require("../table");
const { safe } = require("../sanitize");
const {
  formatDuration,
  printJson,
  describeOutcome,
  errorSummary,
  formatRanges,
} = require("../format");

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
  // A step's duration, with the share of its timeout if it has one
  const usage = (action) => {
    const timeout = action.params?.timeout;
    const share =
      timeout > 0
        ? ` (${Math.round((action.duration / timeout) * 100)}% of its ${formatDuration(timeout)} timeout)`
        : "";
    return `${formatDuration(action.duration)}${share}`;
  };
  const { outcome } = result;
  // The same request with a different result in each run, grouped by
  // request and results
  const differentResult = [];
  for (const d of result.differentResult) {
    const key = JSON.stringify([d.what, d.a.result, d.b.result]);
    let group = differentResult.find((g) => g.key === key);
    if (!group) {
      group = {
        key,
        what: d.what,
        a: d.a.result,
        b: d.b.result,
        stepsA: [],
        stepsB: [],
      };
      differentResult.push(group);
    }
    group.stepsA.push(d.a.step);
    group.stepsB.push(d.b.step);
  }

  if (options.format === "json") {
    const rowJson = (row) => ({
      a: row.a === null ? null : stepCell(a, unitsA, row.a),
      b: row.b === null ? null : stepCell(b, unitsB, row.b),
      a_action: row.a === null ? null : describe(a, unitsA, row.a),
      b_action: row.b === null ? null : describe(b, unitsB, row.b),
      similar: Boolean(row.similar),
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
        with_different_values: result.similar,
      },
      different_values: rows.filter((row) => row.similar).map(rowJson),
      outcome_differs: outcome && {
        a_step: stepNumber(a, outcome.a),
        b_step: stepNumber(b, outcome.b),
        method: displayMethod(outcome.a),
        a_status: outcome.a.status,
        b_status: outcome.b.status,
        a_duration_ms: outcome.a.duration,
        b_duration_ms: outcome.b.duration,
        timeout_ms: outcome.a.params?.timeout ?? null,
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
      different_result: differentResult.map((g) => ({
        request: g.what,
        count: g.stepsA.length,
        a: g.a,
        b: g.b,
        a_steps: g.stepsA,
        b_steps: g.stepsB,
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
    `Steps: ${result.matched} matched${result.similar ? ` (${result.similar} with different values, marked ≈)` : ""}, ${result.onlyInA} only in A, ${result.onlyInB} only in B (matched by test step, action and locator; repeats count once)`,
  );

  const fd = result.firstDifference;
  console.log();
  if (fd === null) {
    console.log(
      result.similar > 0
        ? `The runs did the same steps, with the same results, but ${result.similar} differ in values that look generated each run (≈):`
        : "The runs did the same steps, with the same results.",
    );
    const pairs = rows.filter((row) => row.similar);
    if (pairs.length > 0) {
      console.log(
        formatTable(
          ["A #", "A", "B #", "B"],
          pairs
            .slice(0, MAX_LISTED)
            .map((row) => [
              stepCell(a, unitsA, row.a),
              describe(a, unitsA, row.a),
              `≈ ${stepCell(b, unitsB, row.b)}`,
              describe(b, unitsB, row.b),
            ]),
          { maxWidth: tableWidth(options) },
        ),
      );
    }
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
          `${row.similar ? "≈ " : ""}${stepCell(b, unitsB, row.b)}`,
          row.b === null ? "—" : describe(b, unitsB, row.b),
        ]),
        { maxWidth: widest },
      ),
    );
  }

  if (outcome) {
    const target = describeTarget(a, outcome.a, { short: true });
    const mark = (x) => (x.status === "passed" ? "✓ passed" : "✗ failed");
    console.log();
    console.log(
      `Outcome differs at A step ${stepNumber(a, outcome.a)}, B step ${stepNumber(b, outcome.b)}: ${displayMethod(outcome.a)}${target ? ` ${target}` : ""}`,
    );
    for (const [side, trace, action] of [
      ["A", a, outcome.a],
      ["B", b, outcome.b],
    ]) {
      const error =
        action.status === "passed" ? "" : `: ${errorSummary(action, 200)}`;
      console.log(`  ${side}: ${mark(action)} in ${usage(action)}${error}`);
    }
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
  if (differentResult.length > 0) {
    console.log();
    console.log("Different result (the same request in both runs):");
    for (const g of differentResult.slice(0, MAX_LISTED)) {
      const count = g.stepsA.length > 1 ? `${g.stepsA.length}× ` : "";
      const steps = (list) =>
        `${new Set(list).size > 1 ? "steps" : "step"} ${formatRanges(list, 4)}`;
      console.log(
        `  ${count}${safe(g.what, 120)}: A ${g.a} (${steps(g.stepsA)}), B ${g.b} (${steps(g.stepsB)})`,
      );
    }
  }
  listEvents(
    b.getFailingAction()
      ? "Only in A (responses and failed requests, up to where B failed):"
      : "Only in A (responses and failed requests):",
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
