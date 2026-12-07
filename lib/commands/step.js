const Trace = require("../trace");
const { stripAnsi, truncate } = require("../sanitize");
const { parsePositiveInt } = require("../errors");
const {
  describeTarget,
  displayMethod,
  toLocator,
  targetsPassword,
  redactedLog,
  collapseCallLog,
  REDACTED,
} = require("../describe");
const { getNetworkRequests, isFailed, statusLabel } = require("../network");

function formatDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function safe(s, max = 400) {
  return truncate(stripAnsi(String(s ?? "")), max);
}

function formatSelector(selector) {
  if (!selector) return "";
  return safe(selector, 200);
}

async function stepCommand(tracefile, stepNumber, options) {
  const step = parsePositiveInt(stepNumber, "Step number");

  const trace = new Trace(tracefile);
  trace.load();

  const action = trace.requireAction(step);

  const consoleNearby = trace.getConsoleMessagesForAction(action);
  const errors = consoleNearby.filter((e) => e.messageType === "error");
  const callLog = redactedLog(trace, action);
  const selector = action.params?.selector || null;
  const locator = selector ? toLocator(selector) : null;
  const rawValue = action.params?.value ?? action.params?.text;
  const inputValue =
    rawValue === undefined
      ? null
      : targetsPassword(trace, action)
        ? REDACTED
        : safe(rawValue, 400);
  const failedRequests = getNetworkRequests(trace).filter(
    (req) => req.step === step && isFailed(req),
  );

  // Screenshot from this step's own tab
  const { screenshots } = trace.getScreenshotsForAction(action);
  const beforeScreenshot = screenshots
    .filter((s) => s.timestamp && s.timestamp <= action.startTime)
    .sort((a, b) => b.timestamp - a.timestamp)[0];

  if (options.format === "json") {
    const output = {
      step: step,
      method: displayMethod(action),
      target: describeTarget(trace, action),
      status: action.status,
      duration_ms: action.duration,
      step_title: action.stepTitle || null,
      tab: trace.pages.length > 1 ? trace.tabNumber(action.pageId) : null,
      source: action.sourceLocation || null,
      params: {
        url: action.params.url || null,
        selector,
        locator: locator !== selector ? locator : null,
        value: inputValue,
        expression: action.params.expression || null,
      },
      error: action.error
        ? safe(
            action.error.error?.message ||
              action.error.message ||
              JSON.stringify(action.error),
            800,
          )
        : null,
      call_log: callLog.map((line) => safe(line, 400)),
      console_errors: errors.map((e) => safe(e.text, 400)),
      failed_requests: failedRequests.map((req) => ({
        method: req.request.method,
        url: req.request.url,
        status: req.response?.status ?? null,
        failure: req.response?._failureText
          ? safe(req.response._failureText, 200)
          : null,
      })),
      screenshot: beforeScreenshot?.name || null,
    };
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log();
  console.log(`Step ${step}: ${displayMethod(action)}`);
  if (action.stepTitle) {
    console.log(`Test Step: ${safe(action.stepTitle, 200)}`);
  }
  const tab = trace.tabNumber(action.pageId);
  if (trace.pages.length > 1 && tab) {
    console.log(`Tab: ${tab} of ${trace.pages.length}`);
  }
  // Always show Source line
  if (action.sourceLocation) {
    const { file, line, column } = action.sourceLocation;
    console.log(`Source: ${file}:${line}`);
  } else {
    console.log(`Source: (Not captured)`);
  }
  console.log("═".repeat(60));
  const errorLabel =
    action.error &&
    (typeof action.error === "string"
      ? action.error
      : JSON.stringify(action.error)
    )
      .toLowerCase()
      .includes("timeout")
      ? " (timeout)"
      : "";
  console.log(`Status:   ${action.status.toUpperCase()}${errorLabel}`);
  console.log(`Duration: ${formatDuration(action.duration)}`);

  if (action.params.url) {
    console.log(`URL:      ${safe(action.params.url, 400)}`);
  }

  if (selector) {
    if (locator !== selector) {
      console.log(`Locator:  ${formatSelector(locator)}`);
    }
    console.log(`Selector: ${formatSelector(selector)}`);
  }

  if (inputValue !== null) {
    console.log(`Value:    ${inputValue}`);
  }

  if (action.method === "__waitInfo__") {
    const target = describeTarget(trace, action);
    if (target) console.log(`Waiting:  ${target}`);
  }

  if (action.params.expression) {
    console.log(`Expected: ${formatSelector(action.params.expression)}`);
  }

  if (action.error) {
    console.log();
    console.log("Error:");
    const errorMsg =
      action.error.error?.message ||
      action.error.message ||
      JSON.stringify(action.error);
    console.log(`  ${safe(errorMsg, 800)}`);
  }

  // Playwright's call log explains waits and retries, e.g. why a click
  // timed out (element disabled, not visible, or matched several elements)
  if (callLog.length > 0) {
    const MAX_LOG_LINES = 30;
    // Repeated retry blocks are collapsed here; JSON has the full log
    const lines = collapseCallLog(callLog);
    const shown =
      lines.length > MAX_LOG_LINES ? lines.slice(-MAX_LOG_LINES) : lines;
    console.log();
    console.log("Call Log:");
    if (shown.length < lines.length) {
      console.log(`  ... ${lines.length - shown.length} earlier lines omitted`);
    }
    shown.forEach((line) => console.log(`  ${safe(line, 400)}`));
  }

  if (errors.length > 0) {
    console.log();
    console.log("Console Errors (during this step):");
    errors.forEach((e) => {
      // Time since the step started, e.g. +1.50s for a delayed error
      const offset = ((e.time - action.startTime) / 1000).toFixed(2);
      console.log(`  [error] +${offset}s  ${safe(e.text, 400)}`);
    });
  }

  if (failedRequests.length > 0) {
    console.log();
    console.log("Failed Requests (during this step):");
    failedRequests.forEach((req) => {
      console.log(
        `  ${req.request.method} ${req.request.url} → ${statusLabel(req)}`,
      );
    });
  }

  if (beforeScreenshot) {
    console.log();
    console.log(`Screenshot: ${safe(beforeScreenshot.name, 400)}`);
  }

  console.log();
}

module.exports = stepCommand;
