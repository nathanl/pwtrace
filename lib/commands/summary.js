const Trace = require("../trace");
const { safe } = require("../sanitize");
const { describeTarget } = require("../describe");
const {
  formatDuration,
  printJson,
  firstLine,
  describeOutcome,
  recoveredLines,
  recoveredJson,
  nearTimeoutLines,
  nearTimeoutJson,
} = require("../format");

async function summaryCommand(tracefile, options) {
  const trace = new Trace(tracefile).load();
  const duration = trace.getTotalDuration();
  const failing = trace.getFailingAction();
  const outsideSteps = trace.getErrorsOutsideSteps();
  const failedStep = failing ? trace.actions.indexOf(failing) + 1 : null;

  const methodCounts = {};
  for (const { method } of trace.actions) {
    methodCounts[method] = (methodCounts[method] || 0) + 1;
  }

  const messages = trace.getConsoleMessages();
  const count = (test) => messages.filter(test).length;
  const errors = count((m) => Trace.consoleLevel(m.messageType) === "error");
  const warnings = count(
    (m) => Trace.consoleLevel(m.messageType) === "warning",
  );
  const logs = count((m) => m.messageType === "log");
  // info, debug, etc., so the breakdown adds up to the total
  const other = messages.length - errors - warnings - logs;
  const pageErrors = count((m) => m.kind === "pageerror");

  const screenshots = trace.getScreenshots().length;

  if (options.format === "json") {
    printJson({
      duration_ms: duration,
      trace_start_ms: trace.startTime,
      result: trace.getResult(),
      failed_step: failedStep,
      recovered_errors: recoveredJson(trace),
      near_timeouts: nearTimeoutJson(trace),
      errors_outside_steps: outsideSteps.map((m) => safe(m, 2000)),
      actions: { total: trace.actions.length, by_method: methodCounts },
      console: {
        total: messages.length,
        errors,
        warnings,
        logs,
        other,
        page_errors: pageErrors,
      },
      screenshots,
    });
    return;
  }

  const actionSummary = Object.entries(methodCounts)
    .map(([method, n]) => `${n} ${safe(method, 40)}`)
    .join(", ");

  console.log();
  console.log("Trace Summary");
  console.log("─".repeat(40));
  console.log(`Duration:     ${formatDuration(duration)}`);
  console.log(`Result:       ${describeOutcome(trace)}`);
  for (const message of outsideSteps) {
    console.log(
      `Error:        ${firstLine(safe(message, 400))} (not in any step)`,
    );
  }
  recoveredLines(trace).forEach((line, i) => {
    console.log(`${i === 0 ? "Recovered:   " : "             "} ${line}`);
  });
  nearTimeoutLines(trace, (a) =>
    describeTarget(trace, a, { short: true }),
  ).forEach((line, i) => {
    console.log(`${i === 0 ? "Near timeout:" : "             "} ${line}`);
  });
  console.log(`Actions:      ${trace.actions.length} (${actionSummary})`);
  console.log(
    `Console:      ${messages.length} messages (${errors} errors, ${warnings} warnings, ${logs} logs, ${other} other)`,
  );
  if (pageErrors > 0) {
    console.log(
      `Page errors:  ${pageErrors} uncaught (see: pwtrace console <trace> --level error)`,
    );
  }
  console.log(`Screenshots:  ${screenshots} captured`);
  console.log();
}

module.exports = summaryCommand;
