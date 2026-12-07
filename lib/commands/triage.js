const fs = require("fs");
const path = require("path");
const Trace = require("../trace");
const { formatTable, tableWidth } = require("../table");
const { safe } = require("../sanitize");
const { UsageError } = require("../errors");
const {
  formatDuration,
  printJson,
  errorMessage,
  firstLine,
} = require("../format");

// The trace zips among the paths given: files as they are, and every .zip
// in a directory, searched recursively. Sorted, without repeats.
function findTraces(paths) {
  const found = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".zip")) found.add(full);
    }
  };
  for (const p of paths) {
    let stat;
    try {
      stat = fs.statSync(p);
    } catch {
      throw new UsageError(`No such file or directory: ${p}`);
    }
    if (stat.isDirectory()) walk(p);
    else found.add(p);
  }
  return [...found].sort();
}

// What one trace says: its result, why it failed and what else went wrong.
// A trace that can't be read is reported with its error.
function triageTrace(file) {
  let trace;
  try {
    trace = new Trace(file).load();
  } catch (err) {
    return {
      file,
      result: "UNREADABLE",
      error: safe(String(err.message || err), 500),
    };
  }
  const failing = trace.getFailingAction();
  const outside = trace.getErrorsOutsideSteps();
  const message = failing
    ? errorMessage(failing, 500)
    : outside.length > 0
      ? safe(outside[0], 500)
      : null;
  const consoleErrors = trace
    .getConsoleMessages()
    .filter((m) => Trace.consoleLevel(m.messageType) === "error").length;
  return {
    file,
    result: trace.getResult(),
    duration_ms: trace.getTotalDuration(),
    actions: trace.actions.length,
    failed_step: failing ? trace.actions.indexOf(failing) + 1 : null,
    error: message ? firstLine(message) : null,
    recovered_errors: trace.getRecoveredActions().length,
    near_timeouts: trace.getNearTimeouts().length,
    console_errors: consoleErrors,
  };
}

// Worst first: unreadable, failed, then passed runs with recovered errors,
// near timeouts or console errors, then clean passes
function rank(t) {
  if (t.result === "UNREADABLE") return 0;
  if (t.result === "FAILED") return 1;
  if (t.recovered_errors || t.near_timeouts || t.console_errors) return 2;
  return 3;
}

// The deepest folder that holds all the files
function commonDir(files) {
  const split = files.map((f) => path.dirname(f).split(path.sep));
  const common = [];
  for (let i = 0; split.every((parts) => i < parts.length); i++) {
    if (!split.every((parts) => parts[i] === split[0][i])) break;
    common.push(split[0][i]);
  }
  return common.join(path.sep) || path.sep;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

async function triageCommand(paths, options) {
  const files = findTraces(paths);
  if (files.length === 0) {
    throw new UsageError(`No trace files (.zip) found in: ${paths.join(", ")}`);
  }
  const all = files
    .map(triageTrace)
    .sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file));
  const shown = options.failed ? all.filter((t) => t.result !== "PASSED") : all;

  const count = (test) => all.filter(test).length;
  const totals = {
    traces: all.length,
    failed: count((t) => t.result === "FAILED"),
    unreadable: count((t) => t.result === "UNREADABLE"),
    passed: count((t) => t.result === "PASSED"),
    passed_with_recovered_errors: count(
      (t) => t.result === "PASSED" && t.recovered_errors > 0,
    ),
    near_timeouts: count((t) => t.near_timeouts > 0),
    console_errors: count((t) => t.console_errors > 0),
  };

  if (options.format === "json") {
    printJson({ totals, traces: shown });
    return;
  }

  console.log();
  console.log(
    [
      `${plural(totals.traces, "trace")}: ${totals.failed} failed`,
      totals.unreadable > 0 && `${totals.unreadable} unreadable`,
      `${totals.passed} passed (${totals.passed_with_recovered_errors} with recovered errors)`,
    ]
      .filter(Boolean)
      .join(", "),
  );
  console.log(
    `${plural(totals.near_timeouts, "trace")} with steps close to timeout, ${totals.console_errors} with console errors`,
  );
  console.log();
  if (shown.length === 0) {
    console.log("No failed traces");
    console.log();
    return;
  }

  // Paths relative to the folder all the traces are in, so the table
  // doesn't repeat (and cut to fit) the same long folder on every row
  const base = commonDir(all.map((t) => path.resolve(t.file)));
  const name = (file) => path.relative(base, path.resolve(file));
  console.log(`In ${base}:`);
  console.log();
  const num = (n) => (n ? String(n) : "");
  const columns = [
    ["Trace", (t) => name(t.file)],
    ["Result", (t) => t.result],
    [
      "Duration",
      (t) => (t.duration_ms === undefined ? "" : formatDuration(t.duration_ms)),
    ],
    ["Step", (t) => num(t.failed_step)],
    ["Recovered", (t) => num(t.recovered_errors)],
    ["Near timeout", (t) => num(t.near_timeouts)],
    ["Console errors", (t) => num(t.console_errors)],
    ["Error", (t) => t.error || ""],
  ];
  console.log(
    formatTable(
      columns.map(([header]) => header),
      shown.map((t) => columns.map(([, value]) => value(t))),
      { maxWidth: tableWidth(options) },
    ),
  );
  console.log();
}

module.exports = triageCommand;
module.exports.findTraces = findTraces;
