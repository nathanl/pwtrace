const Trace = require("../trace");
const { formatTable } = require("../table");
const { stripAnsi, truncate } = require("../sanitize");

function formatDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function safe(s, max = 400) {
  return truncate(stripAnsi(String(s ?? "")), max);
}

function formatTarget(action) {
  if (action.params.url) {
    return safe(action.params.url, 200);
  }
  if (action.params.selector) {
    const selector = action.params.selector;
    return safe(selector, 200);
  }
  if (action.method === "expect") {
    return safe(action.params.expression || "", 200);
  }
  return "";
}

function formatSource(sourceLocation) {
  if (!sourceLocation) return "(Not captured)";
  const { file, line } = sourceLocation;
  // Extract basename or last 2-3 path segments for brevity
  const parts = file.split("/");
  const filename = parts[parts.length - 1];
  return `${filename}:${line}`;
}

function formatStepTitle(action) {
  const title = safe(action.stepTitle || "", 200);
  if (!title || !(action.nestingDepth > 0)) return title;
  const indent = "  ".repeat(action.nestingDepth);
  const prefix = action.method === "tracingGroup" ? "→ " : "";
  return `${indent}${prefix}${title}`;
}

async function showCommand(tracefile, options) {
  const trace = new Trace(tracefile);
  trace.load();

  const totalDuration = trace.getTotalDuration();
  const failed = trace.getFailedActions();
  const result = failed.length > 0 ? "FAILED" : "PASSED";
  const multiTab = trace.pages.length > 1;

  if (options.format === "json") {
    const output = {
      duration_ms: totalDuration,
      result: result,
      actions: trace.actions.map((action, i) => ({
        step: i + 1,
        status: action.status,
        method: action.method,
        target: formatTarget(action),
        duration_ms: action.duration,
        step_title: action.stepTitle || null,
        tab: multiTab ? trace.tabNumber(action.pageId) : null,
        nesting_depth: action.nestingDepth || 0,
        source: action.sourceLocation || null,
        error: action.error
          ? safe(
              action.error.error?.message ||
                action.error.message ||
                "Unknown error",
              500,
            )
          : null,
      })),
    };
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log();
  console.log(
    `Duration: ${formatDuration(totalDuration)} | Actions: ${trace.actions.length} | Result: ${result}`,
  );
  console.log();

  const hasStepTitles = trace.actions.some((a) => a.stepTitle);

  // [header, value(action, index)]; Tab and Test Step only when relevant
  const columns = [
    ["#", (a, i) => String(i + 1)],
    ["Status", (a) => (a.status === "passed" ? "✓" : "✗")],
    ["Action", (a) => a.method],
    ["Target", (a) => formatTarget(a)],
    ["Duration", (a) => formatDuration(a.duration)],
    multiTab && ["Tab", (a) => String(trace.tabNumber(a.pageId) ?? "")],
    hasStepTitles && ["Test Step", (a) => formatStepTitle(a)],
    ["Source", (a) => formatSource(a.sourceLocation)],
    [
      "Error",
      (a) =>
        a.error
          ? safe(
              a.error.error?.message || a.error.message || "Unknown error",
              400,
            )
          : "",
    ],
  ].filter(Boolean);

  const headers = columns.map(([header]) => header);
  const rows = trace.actions.map((action, i) =>
    columns.map(([, value]) => value(action, i)),
  );

  console.log(formatTable(headers, rows));

  console.log();
}

module.exports = showCommand;
