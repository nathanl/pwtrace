// Network requests from a trace's .network files
const { safe, redactHeaders } = require("./sanitize");
const { TraceError } = require("./errors");

// HTTP errors (>= 400) and requests that got no response at all (DNS or
// connection failures, aborted requests), which Playwright records with
// status -1 or 0 and a _failureText such as "net::ERR_CONNECTION_REFUSED"
function isFailed(req) {
  const status = req.response?.status ?? 0;
  return status >= 400 || status <= 0 || Boolean(req.response?._failureText);
}

function statusLabel(req) {
  const status = req.response?.status;
  const failure = req.response?._failureText;
  if (failure) return `✗ ${safe(failure, 80)}`;
  if (status === undefined || status <= 0) return "✗ no response";
  return isFailed(req) ? `${status} ✗` : String(status);
}

// Response body as text, if the trace stored it and it looks like text.
// The trace references the file in `_file`.
function readTextBody(trace, content) {
  if (!content) return null;
  const file = content._file;
  if (!file) return null;
  const mimeType = String(content.mimeType || "");
  const textMime = /json|^text\/|xml|javascript/i.test(mimeType);
  const unknownMime = !mimeType || /x-unknown|octet-stream/i.test(mimeType);
  if (!textMime && !unknownMime) return null;
  try {
    const entry = trace.zip.getEntry(file);
    if (!entry) return null;
    const data = entry.getData();
    if (unknownMime && data.includes(0)) return null; // binary
    let text = data.toString("utf8").trim();
    if (/json/i.test(mimeType)) {
      try {
        text = JSON.stringify(JSON.parse(text));
      } catch (e) {}
    }
    return text || null;
  } catch (e) {
    return null;
  }
}

// Requests sorted by start time, with sanitized URL/method, redacted headers,
// `startTime` (monotonic ms, same clock as steps, or null), `pageId`, and
// `step` (1-based number of the step running when the request started on
// the same tab, or null)
function getNetworkRequests(trace) {
  const requests = trace.networkFiles.flatMap(({ name, timeShift }) =>
    readNetworkFile(trace, name, timeShift),
  );
  // Files are in completion order. Sort (stably) by start time, with
  // requests that have none last.
  const start = (req) => req.startTime ?? Infinity;
  return requests.sort((a, b) => start(a) - start(b) || 0);
}

// Requests from one <name>.network file, with start times moved onto the
// steps' clock (see Trace#load)
function readNetworkFile(trace, name, timeShift) {
  const parse = (line) => {
    try {
      return JSON.parse(line);
    } catch (err) {
      throw new TraceError(`Failed to parse ${name}: ${err.message}`);
    }
  };
  return trace.zip
    .readAsText(name)
    .split("\n")
    .filter((line) => line.trim())
    .map(parse)
    .filter((event) => event?.type === "resource-snapshot" && event.snapshot)
    .map(({ snapshot: snap }) => {
      const startTime =
        typeof snap._monotonicTime === "number"
          ? snap._monotonicTime + timeShift
          : null;
      const pageId = snap.pageref || null;
      return {
        ...snap,
        startTime,
        pageId,
        step: startTime === null ? null : trace.stepAt(startTime, pageId),
        request: {
          ...snap.request,
          headers: redactHeaders(snap.request?.headers || {}),
          url: safe(snap.request?.url, 400),
          method: safe(snap.request?.method, 20),
        },
        response: {
          ...snap.response,
          headers: redactHeaders(snap.response?.headers || {}),
        },
      };
    });
}

// URL for text output: query strings (often long signed tokens) and data:
// URLs are cut after QUERY_CHARS characters, ending in "…"
const QUERY_CHARS = 40;
function shortUrl(url) {
  const text = String(url ?? "");
  const cut = text.startsWith("data:") ? 0 : text.search(/[?#]/);
  if (cut < 0 || text.length - cut <= QUERY_CHARS + 1) return text;
  return `${text.slice(0, cut + QUERY_CHARS)}…`;
}

module.exports = {
  shortUrl,
  getNetworkRequests,
  isFailed,
  statusLabel,
  readTextBody,
};
