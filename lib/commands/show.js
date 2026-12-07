const Trace = require("../trace");
const { describeTarget, displayMethod } = require("../describe");
const { formatTable, tableWidth } = require("../table");
const { safe } = require("../sanitize");
const {
  formatDuration,
  printJson,
  errorMessage,
  errorSummary,
  describeOutcome,
  recoveredLines,
  recoveredJson,
  firstLine,
} = require("../format");

// "login.spec.ts:12"; "login.spec.ts:10*" when it's the line of the group
// the call is in, as the trace has no line for the call itself
function formatSource({ sourceLocation: location, sourceFromGroup }) {
  if (!location) return "—";
  const where = `${location.file.split("/").pop()}:${location.line}`;
  return sourceFromGroup ? `${where}*` : where;
}
const GROUP_SOURCE_NOTE =
  "* The line of the test step the call is in: the trace has none for the call itself.";

// Action name, indented by how deep it is in groups (hooks, test steps)
function formatAction(action) {
  return `${"  ".repeat(action.nestingDepth || 0)}${displayMethod(action)}`;
}

async function showCommand(tracefile, options) {
  const trace = new Trace(tracefile).load();
  const duration = trace.getTotalDuration();
  const failing = trace.getFailingAction();
  const outsideSteps = trace.getErrorsOutsideSteps();
  const multiTab = trace.pages.length > 1;

  if (options.format === "json") {
    printJson({
      duration_ms: duration,
      trace_start_ms: trace.startTime,
      result: trace.getResult(),
      failed_step: failing ? trace.actions.indexOf(failing) + 1 : null,
      recovered_errors: recoveredJson(trace),
      actions: trace.actions.map((action, i) => ({
        step: i + 1,
        status: action.status,
        recovered: Boolean(action.recovered),
        // Only groups fail because of a step in them
        ...(action.isGroup && { failed_step: action.failedStep ?? null }),
        method: displayMethod(action),
        target: describeTarget(trace, action),
        selector: action.params?.selector || null,
        duration_ms: action.duration,
        step_title: action.stepTitle || null,
        tab: multiTab ? trace.tabNumber(action.pageId) : null,
        nesting_depth: action.nestingDepth || 0,
        source: action.sourceLocation || null,
        source_from_group: Boolean(action.sourceFromGroup),
        error: errorMessage(action, 500),
      })),
      errors_outside_steps: outsideSteps.map((m) => safe(m, 2000)),
    });
    return;
  }

  // [header, value(action, index)]; Tab only with several tabs. A group's
  // title is its Target; the actions in it are indented under it.
  const columns = [
    ["#", (a, i) => String(i + 1)],
    ["Status", (a) => (a.status === "passed" ? "✓" : "✗")],
    ["Action", formatAction],
    ["Target", (a) => describeTarget(trace, a, { short: true })],
    ["Duration", (a) => formatDuration(a.duration)],
    multiTab && ["Tab", (a) => String(trace.tabNumber(a.pageId) ?? "")],
    ["Source", formatSource],
    // Runner errors run to many lines (expected/received, call log)
    ["Error", (a) => errorSummary(a, 400)],
  ].filter(Boolean);

  console.log();
  console.log(
    `Duration: ${formatDuration(duration)} | Actions: ${trace.actions.length}`,
  );
  console.log(`Result: ${describeOutcome(trace)}`);
  for (const message of outsideSteps) {
    console.log(`Error (not in any step): ${firstLine(safe(message, 400))}`);
  }
  const recovered = recoveredLines(trace);
  if (recovered.length > 0) {
    console.log("Recovered errors:");
    for (const line of recovered) console.log(`  ${line}`);
  }
  // A column with nothing in it (e.g. Error, when nothing failed) is left out
  const cells = trace.actions.map((action, i) =>
    columns.map(([, value]) => value(action, i)),
  );
  const shown = columns
    .map((_, c) => c)
    .filter((c) => cells.length === 0 || cells.some((row) => row[c] !== ""));
  console.log();
  console.log(
    formatTable(
      shown.map((c) => columns[c][0]),
      cells.map((row) => shown.map((c) => row[c])),
      { maxWidth: tableWidth(options) },
    ),
  );
  if (trace.actions.some((a) => a.sourceLocation && a.sourceFromGroup)) {
    console.log();
    console.log(GROUP_SOURCE_NOTE);
  }
  console.log();
}

module.exports = showCommand;
