const Trace = require("../trace");
const { REDACTED, safe } = require("../sanitize");
const {
  formatDuration,
  printJson,
  errorMessage,
  rawErrorMessage,
} = require("../format");
const { TraceError, parsePositiveInt } = require("../errors");
const {
  describeTarget,
  displayMethod,
  actionLocator,
  targetsPassword,
  redactedLog,
  collapseCallLog,
} = require("../describe");
const { getNetworkRequests, isFailed, statusLabel } = require("../network");

const MAX_LOG_LINES = 30;

// Network data is a side note here: if trace.network is corrupt, say so
// and show the rest of the step
function stepRequests(trace) {
  try {
    return getNetworkRequests(trace);
  } catch (err) {
    if (!(err instanceof TraceError)) throw err;
    console.error(`Warning: ${err.message}; failed requests not shown`);
    return [];
  }
}

async function stepCommand(tracefile, stepNumber, options) {
  const step = parsePositiveInt(stepNumber, "Step number");
  const trace = new Trace(tracefile).load();
  const action = trace.requireAction(step);
  const params = action.params || {};

  const consoleErrors = trace
    .getConsoleMessagesForAction(action)
    .filter((m) => Trace.consoleLevel(m.messageType) === "error");
  const callLog = redactedLog(trace, action);
  const selector = params.selector || null;
  const locator = selector ? actionLocator(action) : null;
  const typed = params.value ?? params.text;
  const inputValue =
    typed === undefined
      ? null
      : targetsPassword(trace, action)
        ? REDACTED
        : safe(typed, 400);
  const failedRequests = stepRequests(trace).filter(
    (req) => req.step === step && isFailed(req),
  );
  // The last screenshot from this step's tab taken before it started
  const screenshot = trace
    .getScreenshotsForAction(action)
    .screenshots.filter((s) => s.timestamp && s.timestamp <= action.startTime)
    .at(-1);

  if (options.format === "json") {
    printJson({
      step,
      method: displayMethod(action),
      target: describeTarget(trace, action),
      status: action.status,
      recovered: Boolean(action.recovered),
      // Only groups fail because of a step in them
      ...(action.isGroup && { failed_step: action.failedStep ?? null }),
      duration_ms: action.duration,
      step_title: action.stepTitle || null,
      tab: trace.pages.length > 1 ? trace.tabNumber(action.pageId) : null,
      source: action.sourceLocation || null,
      source_from_group: Boolean(action.sourceFromGroup),
      params: {
        url: params.url || null,
        selector,
        locator: locator !== selector ? locator : null,
        value: inputValue,
        expression: params.expression || null,
      },
      error: errorMessage(action, 800),
      error_raw: rawErrorMessage(action, 800),
      call_log: callLog.map((line) => safe(line, 400)),
      console_errors: consoleErrors.map((m) => safe(m.text, 400)),
      failed_requests: failedRequests.map((req) => ({
        method: req.request.method,
        url: req.request.url,
        status: req.response.status ?? null,
        failure: req.response._failureText
          ? safe(req.response._failureText, 200)
          : null,
      })),
      screenshot: screenshot?.name || null,
    });
    return;
  }

  const section = (title, lines) => {
    if (lines.length === 0) return;
    console.log();
    console.log(title);
    for (const line of lines) console.log(`  ${line}`);
  };

  console.log();
  console.log(`Step ${step}: ${displayMethod(action)}`);
  if (action.stepTitle)
    console.log(`Test Step: ${safe(action.stepTitle, 200)}`);
  const tab = trace.tabNumber(action.pageId);
  if (trace.pages.length > 1 && tab) {
    console.log(`Tab: ${tab} of ${trace.pages.length}`);
  }
  const source = action.sourceLocation;
  const fromGroup = action.sourceFromGroup
    ? " (the line of the test step it's in: the trace has none for the call itself)"
    : "";
  console.log(
    `Source: ${source ? `${source.file}:${source.line}${fromGroup}` : "not recorded in the trace"}`,
  );
  console.log("═".repeat(60));

  const timedOut =
    action.error &&
    /timeout|timed out/i.test(
      `${JSON.stringify(action.error)} ${errorMessage(action, 800)}`,
    );
  const notes = [
    timedOut && "timeout",
    action.recovered && "recovered: the test carried on",
    action.failedStep && `step ${action.failedStep} failed`,
  ].filter(Boolean);
  console.log(
    `Status:   ${action.status.toUpperCase()}${notes.map((n) => ` (${n})`).join("")}`,
  );
  console.log(`Duration: ${formatDuration(action.duration)}`);
  if (params.url) console.log(`URL:      ${safe(params.url, 400)}`);
  if (selector) {
    if (locator !== selector) console.log(`Locator:  ${safe(locator, 200)}`);
    console.log(`Selector: ${safe(selector, 200)}`);
  }
  if (inputValue !== null) console.log(`Value:    ${inputValue}`);
  if (action.method === "__waitInfo__") {
    const target = describeTarget(trace, action);
    if (target) console.log(`Waiting:  ${target}`);
  }
  if (params.expression) {
    console.log(`Expected: ${safe(params.expression, 200)}`);
  }

  section(
    "Error:",
    action.error ? errorMessage(action, 800).trimEnd().split("\n") : [],
  );

  // Playwright's call log explains waits and retries, e.g. why a click
  // timed out (element disabled, not visible, or matched several
  // elements). Repeated retry blocks are collapsed; JSON has the full log.
  const log = collapseCallLog(callLog);
  const omitted = Math.max(0, log.length - MAX_LOG_LINES);
  section("Call Log:", [
    ...(omitted > 0 ? [`... ${omitted} earlier lines omitted`] : []),
    ...log.slice(omitted).map((line) => safe(line, 400)),
  ]);

  // Time since the step started, e.g. +1.50s for a delayed error
  section(
    "Console Errors (during this step):",
    consoleErrors.map((m) => {
      const offset = ((m.time - action.startTime) / 1000).toFixed(2);
      return `[error] +${offset}s  ${safe(m.text, 400)}`;
    }),
  );

  section(
    "Failed Requests (during this step):",
    failedRequests.map(
      (req) => `${req.request.method} ${req.request.url} → ${statusLabel(req)}`,
    ),
  );

  if (screenshot) {
    console.log();
    console.log(`Screenshot: ${safe(screenshot.name, 400)}`);
  }
  console.log();
}

module.exports = stepCommand;
