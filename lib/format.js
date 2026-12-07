// Output helpers shared by the commands
const { safe } = require("./sanitize");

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

// A failed action's error message (null if it passed)
function errorMessage(action, max) {
  const { error } = action;
  if (!error) return null;
  return safe(
    error.error?.message || error.message || JSON.stringify(error),
    max,
  );
}

module.exports = {
  formatDuration,
  formatTime,
  firstLine,
  printJson,
  errorMessage,
};
