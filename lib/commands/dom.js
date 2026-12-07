const Trace = require("../trace");
const { hasContent } = Trace;
const {
  htmlArrayToString,
  findAllNodes,
  isInteractive,
  applyLiveState,
} = require("../dom");
const { stripAnsi, truncate } = require("../sanitize");
const { UsageError, TraceError, parsePositiveInt } = require("../errors");

function safe(s, max = 1000) {
  return truncate(stripAnsi(String(s ?? "")), max);
}

async function domCommand(tracefile, options) {
  // Validate options
  const step = parsePositiveInt(options.step, "--step");

  if (options.action && options.after) {
    throw new UsageError("--action and --after are mutually exclusive");
  }

  const trace = new Trace(tracefile);
  trace.load();

  const action = trace.requireAction(step);

  // Requested phase, then fallbacks when that snapshot is missing or empty
  const FALLBACKS = {
    before: ["action", "after"],
    action: [],
    after: ["action", "before"],
  };
  const snapshotType = options.action
    ? "action"
    : options.after
      ? "after"
      : "before";

  let snapshot = trace.getPhaseSnapshot(action, snapshotType);
  let fallbackUsed = false;
  let fallbackType = null;

  if (snapshotType === "action" && !hasContent(snapshot)) {
    throw new TraceError(
      `No action snapshot found for step ${step}. Only some actions (e.g. click, fill) record one.`,
    );
  }

  if (!hasContent(snapshot)) {
    fallbackUsed = true;
    snapshot = null;
    for (const phase of FALLBACKS[snapshotType]) {
      const candidate = trace.getPhaseSnapshot(action, phase);
      if (hasContent(candidate)) {
        snapshot = candidate;
        fallbackType = phase;
        break;
      }
    }
    if (!snapshot) {
      snapshot = trace.getSnapshotNearTime(
        snapshotType === "after" ? action.endTime : action.startTime,
      );
      fallbackType = "closest";
    }
  }

  if (!snapshot) {
    throw new TraceError("No full DOM snapshot found near this step");
  }

  // Fill in iframe contents, then show current form values/checked state
  // (redacting password values)
  snapshot = trace.withFrames(snapshot);
  snapshot = { ...snapshot, html: applyLiveState(snapshot.html) };

  if (options.format === "json") {
    let elements;

    if (options.interactive) {
      const interactiveElements = findAllNodes(snapshot.html, isInteractive);
      elements = interactiveElements.map((node) => ({
        tag: node.tag,
        attrs: node.attrs,
        text: node.text,
      }));
    } else if (options.selector) {
      const matchingElements = findAllNodes(snapshot.html, (tagName, attrs) => {
        if (options.selector.startsWith("#")) {
          return attrs?.id === options.selector.substring(1);
        }
        if (options.selector.startsWith(".")) {
          const className = options.selector.substring(1);
          const classes = (attrs?.class || "").split(/\s+/);
          return classes.includes(className);
        }
        return tagName.toLowerCase() === options.selector.toLowerCase();
      });
      elements = matchingElements.map((node) => ({
        tag: node.tag,
        attrs: node.attrs,
        text: node.text,
        children: node.children,
      }));
    } else {
      elements = snapshot.html;
    }

    const output = {
      step: step,
      timing: snapshotType,
      url: snapshot.frameUrl,
      fallbackUsed: fallbackUsed,
      fallbackType: fallbackUsed ? fallbackType : null,
      elements: elements,
    };
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  // Text output
  console.log();
  console.log(`DOM at step ${step} (${snapshotType})`);
  if (fallbackUsed) {
    console.log(
      `Note: ${snapshotType}@ snapshot was empty, showing ${fallbackType}@ snapshot instead`,
    );
  }
  console.log(`URL: ${safe(snapshot.frameUrl, 400)}`);
  console.log("─".repeat(60));
  console.log();

  if (options.interactive) {
    const interactiveElements = findAllNodes(snapshot.html, isInteractive);

    if (interactiveElements.length === 0) {
      console.log("No interactive elements found");
    } else {
      console.log(
        `Found ${interactiveElements.length} interactive element(s):\n`,
      );
      interactiveElements.forEach((node, idx) => {
        console.log(`Element ${idx + 1}:`);
        console.log(`  Tag: ${node.tag}`);

        const relevantAttrs = Object.entries(node.attrs)
          .filter(([key]) => !key.startsWith("__playwright"))
          .filter(([_, val]) => val !== undefined && val !== null);

        if (relevantAttrs.length > 0) {
          console.log(`  Attributes:`);
          relevantAttrs.forEach(([key, val]) => {
            console.log(`    ${key}="${safe(String(val), 100)}"`);
          });
        }

        if (node.text && node.text.trim()) {
          console.log(`  Text: "${safe(node.text.trim(), 200)}"`);
        }

        const html = htmlArrayToString(node.html, { indent: 0, maxDepth: 0 });
        console.log(`  HTML: ${safe(html, 400)}`);
        console.log();
      });
    }
  } else if (options.selector) {
    const matchingElements = findAllNodes(snapshot.html, (tagName, attrs) => {
      if (options.selector.startsWith("#")) {
        return attrs?.id === options.selector.substring(1);
      }
      if (options.selector.startsWith(".")) {
        const className = options.selector.substring(1);
        const classes = (attrs?.class || "").split(/\s+/);
        return classes.includes(className);
      }
      return tagName.toLowerCase() === options.selector.toLowerCase();
    });

    if (matchingElements.length === 0) {
      console.log(
        `No elements matching "${safe(options.selector, 200)}" found`,
      );
    } else {
      console.log(
        `Found ${matchingElements.length} element(s) matching "${safe(options.selector, 200)}":\n`,
      );
      matchingElements.forEach((node, idx) => {
        console.log(`Element ${idx + 1}:`);
        console.log(`  Tag: ${node.tag}`);

        const relevantAttrs = Object.entries(node.attrs)
          .filter(([key]) => !key.startsWith("__playwright"))
          .filter(([_, val]) => val !== undefined && val !== null);

        if (relevantAttrs.length > 0) {
          console.log(`  Attributes:`);
          relevantAttrs.forEach(([key, val]) => {
            console.log(`    ${key}="${safe(String(val), 100)}"`);
          });
        }

        if (node.text && node.text.trim()) {
          console.log(`  Text: "${safe(node.text.trim(), 200)}"`);
        }

        const html = htmlArrayToString(node.html, { indent: 0, maxDepth: 2 });
        console.log(`  HTML:`);
        console.log(
          safe(html, 2000)
            .split("\n")
            .map((line) => `    ${line}`)
            .join("\n"),
        );
        console.log();
      });
    }
  } else {
    const maxDepth = options.raw ? 999 : 10;
    const html = htmlArrayToString(snapshot.html, {
      indent: 0,
      maxDepth,
      simplified: !options.raw,
    });
    console.log(safe(html, 20000));
  }

  console.log();
}

module.exports = domCommand;
