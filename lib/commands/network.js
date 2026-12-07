const Trace = require("../trace");
const { formatTable } = require("../table");
const { stripAnsi, truncate, redactHeaders } = require("../sanitize");
const { TraceError } = require("../errors");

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

function networkCommand(tracefile, options) {
  const trace = new Trace(tracefile);
  trace.load();

  const networkContent = trace.zip.readAsText("trace.network");
  if (!networkContent) {
    console.log("No network data found in trace");
    return;
  }

  const requests = networkContent
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        throw new TraceError(`Failed to parse trace.network: ${err.message}`);
      }
    })
    .filter((event) => event.type === "resource-snapshot")
    .map((event) => event.snapshot)
    .map((snap) => ({
      ...snap,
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
    }));

  const { failed } = options;

  const filtered = failed ? requests.filter(isFailed) : requests;

  if (filtered.length === 0) {
    if (failed) {
      console.log("No failed requests found");
    } else {
      console.log("No network requests found");
    }
    return;
  }

  if (options.format === "json") {
    const output = filtered.map((req) => ({
      method: req.request.method,
      url: req.request.url,
      status: req.response.status,
      failure: req.response._failureText
        ? safe(req.response._failureText, 200)
        : null,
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

  if (failed) {
    filtered.forEach((req) => {
      const method = req.request.method;
      const url = req.request.url;
      const time = (req.time ?? 0).toFixed(0);

      console.log(`\n${method} ${url} → ${statusLabel(req)} (${time}ms)`);

      const body = readTextBody(trace, req.response?.content);
      if (body) console.log(`  Response: ${safe(body, 4000)}`);
    });
  } else {
    const headers = ["Method", "URL", "Status", "Duration"];
    const rows = filtered.map((req) => {
      return [
        req.request.method,
        req.request.url,
        statusLabel(req),
        `${(req.time ?? 0).toFixed(0)}ms`,
      ];
    });

    console.log(formatTable(headers, rows));
  }
}

module.exports = networkCommand;
