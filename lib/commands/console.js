const Trace = require("../trace");
const { CONSOLE_LEVELS: LEVELS, consoleLevel: levelOf } = Trace;
const { stripAnsi, truncate } = require("../sanitize");
const { UsageError, parsePositiveInt } = require("../errors");

function formatTime(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function safeText(s) {
  return truncate(stripAnsi(String(s ?? "")), 2000);
}

async function consoleCommand(tracefile, options) {
  if (options.level && !LEVELS.includes(options.level)) {
    throw new UsageError(`--level must be one of: ${LEVELS.join(", ")}`);
  }
  const step =
    options.step !== undefined
      ? parsePositiveInt(options.step, "--step")
      : null;

  const trace = new Trace(tracefile);
  trace.load();

  let consoleEvents =
    step !== null
      ? trace.getConsoleMessagesForAction(trace.requireAction(step))
      : trace.getConsoleMessages();

  const maxRank = LEVELS.indexOf(options.level || "info");
  const hidden = consoleEvents.filter(
    (e) => LEVELS.indexOf(levelOf(e.messageType)) > maxRank,
  ).length;
  consoleEvents = consoleEvents.filter(
    (e) => LEVELS.indexOf(levelOf(e.messageType)) <= maxRank,
  );
  // Only the default level hides messages the user didn't ask to filter out.
  const hiddenNote =
    hidden > 0 && maxRank === LEVELS.indexOf("info")
      ? `(${hidden} debug message${hidden === 1 ? "" : "s"} hidden; see --level debug)`
      : null;

  if (consoleEvents.length === 0) {
    if (options.format === "json") {
      console.log(JSON.stringify([], null, 2));
    } else {
      console.log("\nNo console messages found");
      if (hiddenNote) console.log(hiddenNote);
      console.log();
    }
    return;
  }

  if (options.format === "json") {
    const output = consoleEvents.map((e) => ({
      level: e.messageType,
      kind: e.kind,
      time_ms: e.time,
      text: safeText(e.text),
    }));
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log();
  consoleEvents.forEach((e) => {
    const level = String(e.messageType || "").padEnd(7);
    const time = formatTime(e.time);
    console.log(`[${level}] ${time}  ${safeText(e.text)}`);
  });
  if (hiddenNote) console.log(`\n${hiddenNote}`);
  console.log();
}

module.exports = consoleCommand;
