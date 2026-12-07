const Trace = require("../trace");
const { formatTable } = require("../table");
const { parsePositiveInt } = require("../errors");
const {
  getNetworkRequests,
  isFailed,
  statusLabel,
  readTextBody,
  safe,
} = require("../network");

function formatTime(ms) {
  return ms === null ? "" : `${(ms / 1000).toFixed(2)}s`;
}

function networkCommand(tracefile, options) {
  const step =
    options.step !== undefined
      ? parsePositiveInt(options.step, "--step")
      : null;

  const trace = new Trace(tracefile);
  trace.load();
  if (step !== null) trace.requireAction(step);

  if (!trace.zip.getEntry("trace.network")) {
    console.log("No network data found in trace");
    return;
  }

  const { failed } = options;
  const multiTab = trace.pages.length > 1;

  const filtered = getNetworkRequests(trace).filter(
    (req) => (!failed || isFailed(req)) && (step === null || req.step === step),
  );

  if (options.format === "json") {
    const output = filtered.map((req) => ({
      method: req.request.method,
      url: req.request.url,
      status: req.response.status,
      failure: req.response._failureText
        ? safe(req.response._failureText, 200)
        : null,
      time_ms: req.startTime,
      step: req.step,
      tab: multiTab ? trace.tabNumber(req.pageId) : null,
      duration_ms: req.time,
      mime_type: req.response.content?.mimeType ?? null,
      request_headers: req.request.headers,
      response_headers: req.response.headers,
      ...(failed && {
        response_body: (() => {
          const body = readTextBody(trace, req.response.content);
          return body ? safe(body, 4000) : null;
        })(),
      }),
    }));
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  if (filtered.length === 0) {
    const what = failed ? "failed requests" : "network requests";
    console.log(
      step === null ? `No ${what} found` : `No ${what} found for step ${step}`,
    );
    return;
  }

  if (failed) {
    filtered.forEach((req) => {
      const method = req.request.method;
      const url = req.request.url;
      const duration = (req.time ?? 0).toFixed(0);
      const where = [
        req.startTime !== null && `at ${formatTime(req.startTime)}`,
        req.step !== null && `step ${req.step}`,
        multiTab &&
          trace.tabNumber(req.pageId) &&
          `tab ${trace.tabNumber(req.pageId)}`,
      ]
        .filter(Boolean)
        .join(", ");

      console.log(
        `\n${method} ${url} → ${statusLabel(req)} (${duration}ms${where ? `; ${where}` : ""})`,
      );

      const body = readTextBody(trace, req.response?.content);
      if (body) console.log(`  Response: ${safe(body, 4000)}`);
    });
    console.log();
    return;
  }

  // [header, value(request)]; Tab only when the trace has several tabs
  const columns = [
    ["Time", (req) => formatTime(req.startTime)],
    ["Step", (req) => (req.step === null ? "" : String(req.step))],
    multiTab && ["Tab", (req) => String(trace.tabNumber(req.pageId) ?? "")],
    ["Method", (req) => req.request.method],
    ["URL", (req) => req.request.url],
    ["Status", (req) => statusLabel(req)],
    ["Duration", (req) => `${(req.time ?? 0).toFixed(0)}ms`],
  ].filter(Boolean);

  console.log(
    formatTable(
      columns.map(([header]) => header),
      filtered.map((req) => columns.map(([, value]) => value(req))),
    ),
  );
}

module.exports = networkCommand;
