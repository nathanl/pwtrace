// Output helpers shared by the commands
const { safe } = require("./sanitize");
const { describeExpectFailure, displayMethod } = require("./describe");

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
  return line.replace(/^Error:\s*/, "").trimEnd();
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

// The result, and where and why the test failed, e.g.
// "FAILED at step 27: Expected #status to be visible (timed out after 5000ms)"
function describeOutcome(trace) {
  const failing = trace.getFailingAction();
  if (!failing) return describeResult(trace);
  const message = errorMessage(failing, 400);
  const step = trace.actions.indexOf(failing) + 1;
  return `${describeResult(trace)} at step ${step}${message ? `: ${firstLine(message)}` : ""}`;
}

// "3, 4, 5, 9" -> "3–5, 9"; with max, at most that many ranges, then "…"
function formatRanges(numbers, max = Infinity) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const ranges = [];
  for (const n of sorted) {
    const last = ranges.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else ranges.push([n, n]);
  }
  const shown = ranges
    .slice(0, max)
    .map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`));
  if (ranges.length > max) shown.push("…");
  return shown.join(", ");
}

// What a recovered error usually means, for errors that are common or
// easy to miss
const RECOVERED_NOTES = [
  [/Execution context was destroyed/i, "navigation; usually harmless"],
  [
    /while parsing (css )?selector|is not a valid selector|Unknown engine/i,
    "invalid selector: probably a test bug, as it can never match",
  ],
];
function recoveredNote(message) {
  const found = RECOVERED_NOTES.find(([re]) => re.test(message || ""));
  return found ? found[1] : null;
}

// Recovered errors grouped by action and message, most frequent first:
// [{ count, method, message, note, steps }]
function groupRecovered(trace) {
  const groups = new Map();
  for (const action of trace.getRecoveredActions()) {
    const method = displayMethod(action);
    const message = firstLine(errorMessage(action, 400) || "");
    const key = `${method}\n${message}`;
    if (!groups.has(key)) {
      groups.set(key, {
        method,
        message,
        note: recoveredNote(message),
        steps: [],
      });
    }
    groups.get(key).steps.push(trace.actions.indexOf(action) + 1);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, count: g.steps.length }))
    .sort((a, b) => b.count - a.count);
}

// Lines listing recovered errors, e.g.
// "12× evaluateExpression: Execution context was destroyed (navigation;
// usually harmless) — steps 232, 255, …"
const MAX_RECOVERED_GROUPS = 10;
function recoveredLines(trace) {
  const groups = groupRecovered(trace);
  const width = Math.max(0, ...groups.map((g) => String(g.count).length));
  const lines = groups.slice(0, MAX_RECOVERED_GROUPS).map((g) => {
    const note = g.note ? ` (${g.note})` : "";
    const steps = `${g.count > 1 ? "steps" : "step"} ${formatRanges(g.steps, 6)}`;
    return `${String(g.count).padStart(width)}× ${g.method}: ${safe(g.message, 120)}${note} — ${steps}`;
  });
  const more = groups.length - MAX_RECOVERED_GROUPS;
  if (more > 0) lines.push(`… and ${more} more (see --format json)`);
  return lines;
}

// Lines listing actions that passed close to their timeout, e.g.
// "step 27 expect: 4.7s of 5.0s (94%) — #status to.be.visible"
const MAX_NEAR_TIMEOUTS = 10;
function nearTimeoutLines(trace, describe) {
  const near = trace.getNearTimeouts();
  const lines = near.slice(0, MAX_NEAR_TIMEOUTS).map(({ action, ratio }) => {
    const step = trace.actions.indexOf(action) + 1;
    const target = describe(action);
    return `step ${step} ${displayMethod(action)}: ${formatDuration(action.duration)} of ${formatDuration(action.params.timeout)} (${Math.round(ratio * 100)}%)${target ? ` — ${target}` : ""}`;
  });
  const more = near.length - MAX_NEAR_TIMEOUTS;
  if (more > 0) lines.push(`… and ${more} more (see --format json)`);
  return lines;
}

function nearTimeoutJson(trace) {
  return trace.getNearTimeouts().map(({ action, ratio }) => ({
    step: trace.actions.indexOf(action) + 1,
    method: action.method,
    duration_ms: action.duration,
    timeout_ms: action.params.timeout,
    ratio: Math.round(ratio * 100) / 100,
  }));
}

// JSON for failures the test carried on from
function recoveredJson(trace) {
  return trace.getRecoveredActions().map((a) => {
    const error = errorMessage(a, 500);
    return {
      step: trace.actions.indexOf(a) + 1,
      method: a.method,
      error,
      note: recoveredNote(error),
    };
  });
}

module.exports = {
  errorSummary,
  describeResult,
  describeOutcome,
  formatRanges,
  recoveredLines,
  nearTimeoutLines,
  nearTimeoutJson,
  recoveredJson,
  formatDuration,
  formatTime,
  firstLine,
  printJson,
  errorMessage,
  rawErrorMessage,
};
