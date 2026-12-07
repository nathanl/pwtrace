const Trace = require("../trace");
const { describeTarget, displayMethod } = require("../describe");
const { formatTable, tableWidth } = require("../table");
const { safe } = require("../sanitize");
const { parsePositiveInt } = require("../errors");
const {
  formatDuration,
  printJson,
  errorMessage,
  errorSummary,
  describeOutcome,
  recoveredLines,
  recoveredJson,
  nearTimeoutLines,
  nearTimeoutJson,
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

// --slowest [n]: true (no number) for the default
const DEFAULT_SLOWEST = 10;
function parseSlowest(value) {
  if (value === undefined || value === false) return null;
  if (value === true) return DEFAULT_SLOWEST;
  return parsePositiveInt(value, "--slowest");
}

async function showCommand(tracefile, options) {
  const slowest = parseSlowest(options.slowest);
  const trace = new Trace(tracefile).load();
  const duration = trace.getTotalDuration();
  const failing = trace.getFailingAction();
  const outsideSteps = trace.getErrorsOutsideSteps();
  const multiTab = trace.pages.length > 1;
  const stepOf = new Map(trace.actions.map((a, i) => [a, i + 1]));
  // Every action in order; with --slowest, the n slowest actions (test
  // steps left out, as they last as long as what's in them), slowest first
  const listed =
    slowest === null
      ? trace.actions
      : trace.actions
          .filter((a) => !a.isGroup)
          .sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0))
          .slice(0, slowest);

  if (options.format === "json") {
    printJson({
      duration_ms: duration,
      trace_start_ms: trace.startTime,
      result: trace.getResult(),
      failed_step: failing ? trace.actions.indexOf(failing) + 1 : null,
      recovered_errors: recoveredJson(trace),
      near_timeouts: nearTimeoutJson(trace),
      ...(slowest !== null && { slowest }),
      actions: listed.map((action) => ({
        step: stepOf.get(action),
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
  // With --slowest, rows aren't in order, so the test step each action is
  // in gets a column instead of indenting.
  const columns = [
    ["#", (a) => String(stepOf.get(a))],
    ["Status", (a) => (a.status === "passed" ? "✓" : "✗")],
    ["Action", slowest === null ? formatAction : displayMethod],
    ["Target", (a) => describeTarget(trace, a, { short: true })],
    ["Duration", (a) => formatDuration(a.duration)],
    slowest !== null && ["Test Step", (a) => safe(a.stepTitle || "", 80)],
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
  const near = nearTimeoutLines(trace, (a) =>
    describeTarget(trace, a, { short: true }),
  );
  if (near.length > 0) {
    console.log(
      "Close to timeout (passed with under 30% of the time to spare):",
    );
    for (const line of near) console.log(`  ${line}`);
  }
  for (const message of outsideSteps) {
    console.log(`Error (not in any step): ${firstLine(safe(message, 400))}`);
  }
  const recovered = recoveredLines(trace);
  if (recovered.length > 0) {
    console.log("Recovered errors:");
    for (const line of recovered) console.log(`  ${line}`);
  }
  // A column with nothing in it (e.g. Error, when nothing failed) is left out
  const cells = listed.map((action) =>
    columns.map(([, value]) => value(action)),
  );
  const shown = columns
    .map((_, c) => c)
    .filter((c) => cells.length === 0 || cells.some((row) => row[c] !== ""));
  console.log();
  // With --slowest, the table's heading, just above it
  if (slowest !== null) {
    const of = trace.actions.filter((a) => !a.isGroup).length;
    console.log(
      `Slowest ${listed.length} of ${of} actions (test steps left out), slowest first:`,
    );
  }
  console.log(
    formatTable(
      shown.map((c) => columns[c][0]),
      cells.map((row) => shown.map((c) => row[c])),
      { maxWidth: tableWidth(options) },
    ),
  );
  if (listed.some((a) => a.sourceLocation && a.sourceFromGroup)) {
    console.log();
    console.log(GROUP_SOURCE_NOTE);
  }
  console.log();
}

module.exports = showCommand;
