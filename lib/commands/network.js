const Trace = require("../trace");
const { formatTable, tableWidth } = require("../table");
const { safe } = require("../sanitize");
const { formatTime, printJson } = require("../format");
const { parseOptionalPositiveInt } = require("../errors");
const {
  getNetworkRequests,
  isFailed,
  statusLabel,
  readTextBody,
} = require("../network");

const formatMs = (ms) => `${(ms ?? 0).toFixed(0)}ms`;

function networkCommand(tracefile, options) {
  const step = parseOptionalPositiveInt(options.step, "--step");

  const trace = new Trace(tracefile).load();
  if (step !== null) trace.requireAction(step);

  const { failed } = options;
  if (trace.networkFiles.length === 0) {
    if (options.format === "json") printJson([]);
    else console.log("No network data found in trace");
    return;
  }

  const tab = (req) =>
    trace.pages.length > 1 ? trace.tabNumber(req.pageId) : null;
  const body = (req) => {
    const text = readTextBody(trace, req.response.content);
    return text ? safe(text, 4000) : null;
  };
  const requests = getNetworkRequests(trace).filter(
    (req) => (!failed || isFailed(req)) && (step === null || req.step === step),
  );

  if (options.format === "json") {
    printJson(
      requests.map((req) => ({
        method: req.request.method,
        url: req.request.url,
        status: req.response.status,
        failure: req.response._failureText
          ? safe(req.response._failureText, 200)
          : null,
        time_ms: req.startTime,
        step: req.step,
        tab: tab(req),
        duration_ms: req.time,
        mime_type: req.response.content?.mimeType ?? null,
        request_headers: req.request.headers,
        response_headers: req.response.headers,
        ...(failed && { response_body: body(req) }),
      })),
    );
    return;
  }

  if (requests.length === 0) {
    const what = failed ? "failed requests" : "network requests";
    console.log(`No ${what} found${step === null ? "" : ` for step ${step}`}`);
    return;
  }

  if (failed) {
    for (const req of requests) {
      const where = [
        req.startTime !== null &&
          `at ${formatTime(trace.sinceStart(req.startTime))}`,
        req.step !== null && `step ${req.step}`,
        tab(req) && `tab ${tab(req)}`,
      ]
        .filter(Boolean)
        .join(", ");
      console.log(
        `\n${req.request.method} ${req.request.url} → ${statusLabel(req)} (${formatMs(req.time)}${where ? `; ${where}` : ""})`,
      );
      const text = body(req);
      if (text) console.log(`  Response: ${text}`);
    }
    console.log();
    return;
  }

  // [header, value(request)]; Tab only when the trace has several tabs
  const columns = [
    ["Time", (req) => formatTime(trace.sinceStart(req.startTime))],
    ["Step", (req) => String(req.step ?? "")],
    trace.pages.length > 1 && ["Tab", (req) => String(tab(req) ?? "")],
    ["Method", (req) => req.request.method],
    ["URL", (req) => req.request.url],
    ["Status", (req) => statusLabel(req)],
    ["Duration", (req) => formatMs(req.time)],
  ].filter(Boolean);

  console.log(
    formatTable(
      columns.map(([header]) => header),
      requests.map((req) => columns.map(([, value]) => value(req))),
      { maxWidth: tableWidth(options) },
    ),
  );
}

module.exports = networkCommand;
