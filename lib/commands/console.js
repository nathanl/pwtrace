const Trace = require("../trace");
const { CONSOLE_LEVELS: LEVELS, consoleLevel } = Trace;
const { safe } = require("../sanitize");
const { formatTime, printJson } = require("../format");
const { UsageError, parseOptionalPositiveInt } = require("../errors");

const OBJECT_NOTE =
  "Note: logged objects and arrays are shown as the trace records them: the browser's preview, one level deep (nested values show as Object or Array(n)) and only the first few properties. The trace doesn't have their full contents.";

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
    for (const m of messages) {
      const type = String(m.messageType || "").padEnd(7);
      console.log(
        `[${type}] ${formatTime(trace.sinceStart(m.time))}  ${safe(m.text)}`,
      );
    }
    if (messages.some((m) => m.objectPreview)) {
      console.log(`\n${OBJECT_NOTE}`);
    }
    if (hiddenNote) console.log(`\n${hiddenNote}`);
  }
  console.log();
}

module.exports = consoleCommand;
