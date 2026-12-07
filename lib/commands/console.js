const Trace = require("../trace");
const { CONSOLE_LEVELS: LEVELS, consoleLevel } = Trace;
const { safe } = require("../sanitize");
const { formatTime, printJson } = require("../format");
const { UsageError, parseOptionalPositiveInt } = require("../errors");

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
    if (hiddenNote) console.log(`\n${hiddenNote}`);
  }
  console.log();
}

module.exports = consoleCommand;
