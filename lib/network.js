// Network requests from a trace's trace.network file
const { stripAnsi, truncate, redactHeaders } = require("./sanitize");
const { TraceError } = require("./errors");

function safe(s, max = 2000) {
  return truncate(stripAnsi(String(s ?? "")), max);
}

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
// Newer traces reference the file in `_file`, older ones in `_sha1`.
function readTextBody(trace, content) {
  if (!content) return null;
  const file =
    content._file || (content._sha1 ? `resources/${content._sha1}` : null);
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
  const content = trace.zip.readAsText("trace.network");
  if (!content) return [];
  return (
    content
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch (err) {
          throw new TraceError(`Failed to parse trace.network: ${err.message}`);
        }
      })
      .filter((event) => event.type === "resource-snapshot" && event.snapshot)
      .map((event, order) => {
        const snap = event.snapshot;
        const startTime =
          typeof snap._monotonicTime === "number" ? snap._monotonicTime : null;
        const pageId = snap.pageref || null;
        return {
          ...snap,
          order,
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
      })
      // trace.network is in completion order; sort by start time
      .sort(
        (a, b) =>
          (a.startTime ?? Infinity) - (b.startTime ?? Infinity) ||
          a.order - b.order,
      )
  );
}

module.exports = {
  getNetworkRequests,
  isFailed,
  statusLabel,
  readTextBody,
  safe,
};
