const Trace = require("../trace");
const { describeTarget, displayMethod } = require("../describe");
const { formatTable } = require("../table");
const { safe } = require("../sanitize");
const { formatDuration, printJson, errorMessage } = require("../format");

// "login.spec.ts:12"
function formatSource(location) {
  if (!location) return "(Not captured)";
  return `${location.file.split("/").pop()}:${location.line}`;
}

// Test step title, indented by nesting; a group's own row gets an arrow
function formatStepTitle(action) {
  const title = safe(action.stepTitle || "", 200);
  if (!title || !(action.nestingDepth > 0)) return title;
  const prefix = action.method === "tracingGroup" ? "→ " : "";
  return `${"  ".repeat(action.nestingDepth)}${prefix}${title}`;
}

async function showCommand(tracefile, options) {
  const trace = new Trace(tracefile).load();
  const duration = trace.getTotalDuration();
  const result = trace.getFailedActions().length > 0 ? "FAILED" : "PASSED";
  const multiTab = trace.pages.length > 1;

  if (options.format === "json") {
    printJson({
      duration_ms: duration,
      result,
      actions: trace.actions.map((action, i) => ({
        step: i + 1,
        status: action.status,
        method: displayMethod(action),
        target: describeTarget(trace, action),
        selector: action.params?.selector || null,
        duration_ms: action.duration,
        step_title: action.stepTitle || null,
        tab: multiTab ? trace.tabNumber(action.pageId) : null,
        nesting_depth: action.nestingDepth || 0,
        source: action.sourceLocation || null,
        error: errorMessage(action, 500),
      })),
    });
    return;
  }

  // [header, value(action, index)]; Tab and Test Step only when relevant
  const columns = [
    ["#", (a, i) => String(i + 1)],
    ["Status", (a) => (a.status === "passed" ? "✓" : "✗")],
    ["Action", (a) => displayMethod(a)],
    ["Target", (a) => describeTarget(trace, a)],
    ["Duration", (a) => formatDuration(a.duration)],
    multiTab && ["Tab", (a) => String(trace.tabNumber(a.pageId) ?? "")],
    trace.actions.some((a) => a.stepTitle) && ["Test Step", formatStepTitle],
    ["Source", (a) => formatSource(a.sourceLocation)],
    ["Error", (a) => errorMessage(a, 400) ?? ""],
  ].filter(Boolean);

  console.log();
  console.log(
    `Duration: ${formatDuration(duration)} | Actions: ${trace.actions.length} | Result: ${result}`,
  );
  console.log();
  console.log(
    formatTable(
      columns.map(([header]) => header),
      trace.actions.map((action, i) =>
        columns.map(([, value]) => value(action, i)),
      ),
    ),
  );
  console.log();
}

module.exports = showCommand;
