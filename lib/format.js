// Output helpers shared by the commands
const { safe } = require("./sanitize");
const { describeExpectFailure } = require("./describe");

// 850 -> "850ms", 2345 -> "2.3s"
function formatDuration(ms) {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

// Monotonic ms -> "12.34s"; null (unknown) -> ""
function formatTime(ms) {
  return ms === null ? "" : `${(ms / 1000).toFixed(2)}s`;
}

// The gist of an error message: its first non-blank line, without the
// "Error: " prefix the test runner adds
function firstLine(text) {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  return line.replace(/^Error:\s*/, "");
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

// A failed action's error message as recorded (null if it passed)
function rawErrorMessage(action, max) {
  const { error } = action;
  if (!error) return null;
  return safe(
    error.error?.message || error.message || JSON.stringify(error),
    max,
  );
}

// A failed action's error message (null if it passed). Playwright's bare
// "Expect failed" is replaced by a description of what was expected.
function errorMessage(action, max) {
  const raw = rawErrorMessage(action, max);
  if (raw === "Expect failed" && action.method === "expect") {
    return safe(describeExpectFailure(action), max);
  }
  return raw;
}

// What went wrong in a step, on one line: its error's first line, marked
// "(recovered)" if the test carried on; for a group, which step in it failed
function errorSummary(action, max) {
  const message = errorMessage(action, max);
  if (message) {
    return `${action.recovered ? "(recovered) " : ""}${firstLine(message)}`;
  }
  return action.failedStep ? `step ${action.failedStep} failed` : "";
}

// "PASSED", "FAILED", "PASSED (2 recovered errors)"
function describeResult(trace) {
  const recovered = trace.getRecoveredActions().length;
  const note =
    recovered > 0
      ? ` (${recovered} recovered error${recovered === 1 ? "" : "s"})`
      : "";
  return `${trace.getResult()}${note}`;
}

// JSON for failures the test carried on from
function recoveredJson(trace) {
  return trace.getRecoveredActions().map((a) => ({
    step: trace.actions.indexOf(a) + 1,
    method: a.method,
    error: errorMessage(a, 500),
  }));
}

module.exports = {
  errorSummary,
  describeResult,
  recoveredJson,
  formatDuration,
  formatTime,
  firstLine,
  printJson,
  errorMessage,
  rawErrorMessage,
};
