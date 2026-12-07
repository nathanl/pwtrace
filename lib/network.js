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

// A URL with its IDs (UUIDs, numbers, long hex or random-looking tokens in
// the path) replaced by "*" and any query by "?…", so requests for
// different files of one kind can be grouped, e.g.
// "https://s3.test/uploads/*.jpg?…"
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
function isIdLike(text) {
  return (
    /^\d+$/.test(text) ||
    /^[0-9a-f]{16,}$/i.test(text) ||
    (text.length >= 20 && /^[\w-]+$/.test(text) && /\d/.test(text)) ||
    // e.g. AB12CD3456789Q12: letters and several digits
    (text.length >= 10 &&
      /^[a-z0-9]+$/i.test(text) &&
      /[a-z]/i.test(text) &&
      (text.match(/\d/g) || []).length >= 3)
  );
}
function urlPattern(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return shortUrl(url);
  }
  if (!/^(https?|wss?):$/.test(parsed.protocol)) return shortUrl(url);
  const path = parsed.pathname
    .split("/")
    .map((segment) => {
      const [, name, ext] = segment.match(/^(.*?)((?:\.[a-z0-9]{1,5})?)$/i);
      if (isIdLike(name)) return `*${ext}`;
      return segment.replace(UUID, "*");
    })
    .join("/");
  return `${parsed.origin}${path}${parsed.search ? "?…" : ""}`;
}

module.exports = {
  shortUrl,
  urlPattern,
  getNetworkRequests,
  isFailed,
  statusLabel,
  readTextBody,
};
