const Trace = require("../trace");
const { CONSOLE_LEVELS: LEVELS, consoleLevel } = Trace;
const { safe } = require("../sanitize");
const { formatTime, printJson } = require("../format");
const { shortUrl } = require("../network");
const { UsageError, parseOptionalPositiveInt } = require("../errors");

const OBJECT_NOTE =
  "Note: logged objects and arrays are shown as the trace records them: the browser's preview, one level deep (nested values show as Object or Array(n)) and only the first few properties. The trace doesn't have their full contents.";

// Where the message was logged: { url, line, column }, or null
function locationJson(m) {
  const loc = m.location;
  if (!loc?.url) return null;
  return {
    url: safe(loc.url, 400),
    // The trace counts from 0; editors from 1
    line: typeof loc.lineNumber === "number" ? loc.lineNumber + 1 : null,
    column: typeof loc.columnNumber === "number" ? loc.columnNumber + 1 : null,
  };
}

// Message text; in an object preview, empty values (empty strings, as the
// browser previews them) are shown as ""
function messageText(m) {
  const text = safe(m.text);
  return m.objectPreview ? text.replace(/: (?=[,}\]])/g, ': ""') : text;
}

// Runs of the same message (level, kind and text) logged one after another
function collapseRepeats(messages) {
  const runs = [];
  for (const m of messages) {
    const last = runs.at(-1);
    const same =
      last &&
      last.first.messageType === m.messageType &&
      last.first.kind === m.kind &&
      last.first.text === m.text;
    if (same) {
      last.count++;
      last.last = m;
    } else {
      runs.push({ first: m, last: m, count: 1 });
    }
  }
  return runs;
}

async function consoleCommand(tracefile, options) {
  const level = options.level || "info";
  if (!LEVELS.includes(level)) {
    throw new UsageError(`--level must be one of: ${LEVELS.join(", ")}`);
  }
  const step = parseOptionalPositiveInt(options.step, "--step");

  const trace = new Trace(tracefile).load();
  const all =
    step === null
      ? trace.getConsoleMessages()
      : trace.getConsoleMessagesForAction(trace.requireAction(step));

  // Each level includes the more severe ones
  const maxRank = LEVELS.indexOf(level);
  const shown = (m) => LEVELS.indexOf(consoleLevel(m.messageType)) <= maxRank;
  const messages = all.filter(shown);
  const hidden = all.length - messages.length;

  if (options.format === "json") {
    printJson(
      messages.map((m) => ({
        level: m.messageType,
        kind: m.kind,
        time_ms: m.time,
        text: safe(m.text),
        location: locationJson(m),
        object_preview: Boolean(m.objectPreview),
      })),
    );
    return;
  }

  // Only the default level hides messages the user didn't ask to filter out
  const hiddenNote =
    hidden > 0 && level === "info"
      ? `(${hidden} debug message${hidden === 1 ? "" : "s"} hidden; see --level debug)`
      : null;

  console.log();
  if (messages.length === 0) {
    console.log("No console messages found");
    if (hiddenNote) console.log(hiddenNote);
  } else {
    for (const { first: m, last, count } of collapseRepeats(messages)) {
      const type = String(m.messageType || "").padEnd(7);
      const repeats =
        count > 1
          ? ` (×${count}, last at ${formatTime(trace.sinceStart(last.time))})`
          : "";
      console.log(
        `[${type}] ${formatTime(trace.sinceStart(m.time))}  ${messageText(m)}${repeats}`,
      );
      // Where errors were logged, to find their source
      const loc = locationJson(m);
      if (loc && consoleLevel(m.messageType) === "error") {
        const at = loc.line === null ? "" : `:${loc.line}`;
        console.log(`          at ${shortUrl(loc.url)}${at}`);
      }
    }
    if (messages.some((m) => m.objectPreview)) {
      console.log(`\n${OBJECT_NOTE}`);
    }
    if (hiddenNote) console.log(`\n${hiddenNote}`);
  }
  console.log();
}

module.exports = consoleCommand;
