const Trace = require("../trace");
const { formatTable, tableWidth } = require("../table");
const { safe } = require("../sanitize");
const { formatTime, printJson, formatRanges } = require("../format");
const { parseOptionalPositiveInt } = require("../errors");
const {
  getNetworkRequests,
  isFailed,
  statusLabel,
  readTextBody,
  shortUrl,
  urlPattern,
} = require("../network");

const formatMs = (ms) => `${(ms ?? 0).toFixed(0)}ms`;

// Requests the browser cancelled, e.g. by navigating away or closing the page
const ABORTED_NOTE =
  "net::ERR_ABORTED: the browser cancelled the request, usually because the page navigated or closed. It's rarely the cause of a failure.";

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
  const url = (req) =>
    options.fullUrls ? req.request.url : shortUrl(req.request.url);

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
    // Repeats (same method, URL but for its IDs, result and response) go
    // together, e.g. "20× GET https://cdn.example.com/*.png?… → ✗
    // net::ERR_ABORTED". With --full-urls only identical URLs do, and with
    // --no-group nothing does.
    const groups = new Map();
    const pattern = options.fullUrls
      ? url
      : (req) => urlPattern(req.request.url);
    requests.forEach((req, i) => {
      const text = body(req);
      const key = JSON.stringify([
        options.group === false ? i : "",
        req.request.method,
        pattern(req),
        statusLabel(req),
        text,
      ]);
      if (!groups.has(key)) groups.set(key, { text, reqs: [] });
      groups.get(key).reqs.push(req);
    });
    for (const { text, reqs } of groups.values()) {
      const [first] = reqs;
      // The URL itself if they all had the same one, else the pattern
      const urls = new Set(reqs.map(url));
      const shown = urls.size === 1 ? url(first) : pattern(first);
      const line = `${first.request.method} ${shown} → ${statusLabel(first)}`;
      const durations = reqs.map((r) => r.time ?? 0);
      const [min, max] = [Math.min(...durations), Math.max(...durations)];
      const steps = reqs.map((r) => r.step).filter((s) => s !== null);
      const tabs = reqs.map(tab).filter(Boolean);
      const at =
        first.startTime !== null &&
        `${reqs.length > 1 ? "first at" : "at"} ${formatTime(trace.sinceStart(first.startTime))}`;
      const where = [
        at,
        steps.length > 0 &&
          `${new Set(steps).size > 1 ? "steps" : "step"} ${formatRanges(steps)}`,
        tabs.length > 0 &&
          `${new Set(tabs).size > 1 ? "tabs" : "tab"} ${formatRanges(tabs)}`,
      ]
        .filter(Boolean)
        .join(", ");
      const duration =
        // One value when both ends show the same (e.g. 28.9ms and 29.1ms)
        formatMs(min) === formatMs(max)
          ? formatMs(min)
          : `${formatMs(min)}–${formatMs(max)}`;
      const count = reqs.length > 1 ? `${reqs.length}× ` : "";
      console.log(
        `\n${count}${line} (${duration}${where ? `; ${where}` : ""})`,
      );
      if (text) console.log(`  Response: ${text}`);
    }
    if (requests.some((req) => /ERR_ABORTED/.test(req.response._failureText))) {
      console.log(`\nNote: ${ABORTED_NOTE}`);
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
    ["URL", url],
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
