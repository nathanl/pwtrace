const Trace = require("../trace");
const { hasContent } = Trace;
const {
  htmlArrayToString,
  findAllNodes,
  isInteractive,
  applyLiveState,
  selectNodes,
  isTarget,
} = require("../dom");
const { stripAnsi, truncate } = require("../sanitize");
const { UsageError, TraceError, parsePositiveInt } = require("../errors");

function safe(s, max = 1000) {
  return truncate(stripAnsi(String(s ?? "")), max);
}

// Attributes worth listing: not Playwright's markers, and not event
// handlers, which Playwright records with their code blanked out
function listedAttrs(attrs) {
  return Object.entries(attrs).filter(
    ([key, val]) =>
      !key.startsWith("__playwright") &&
      !(/^on/i.test(key) && val === "") &&
      val !== undefined &&
      val !== null,
  );
}

// JSON for a matched element; "target" marks the element the step acted on
function elementJson(node, withChildren) {
  return {
    tag: node.tag,
    attrs: node.attrs,
    text: node.text,
    ...(isTarget(node.attrs) ? { target: true } : {}),
    ...(withChildren ? { children: node.children } : {}),
  };
}

function printElements(nodes, htmlDepth) {
  nodes.forEach((node, idx) => {
    const target = isTarget(node.attrs) ? " (target of this step)" : "";
    console.log(`Element ${idx + 1}${target}:`);
    console.log(`  Tag: ${node.tag}`);

    const attrs = listedAttrs(node.attrs);
    if (attrs.length > 0) {
      console.log(`  Attributes:`);
      attrs.forEach(([key, val]) => {
        console.log(`    ${key}="${safe(String(val), 100)}"`);
      });
    }

    if (node.text && node.text.trim()) {
      console.log(`  Text: "${safe(node.text.trim(), 200)}"`);
    }

    const html = htmlArrayToString(node.html, {
      indent: 0,
      maxDepth: htmlDepth,
    });
    if (htmlDepth === 0) {
      console.log(`  HTML: ${safe(html, 400)}`);
    } else {
      console.log(`  HTML:`);
      console.log(
        safe(html, 2000)
          .split("\n")
          .map((line) => `    ${line}`)
          .join("\n"),
      );
    }
    console.log();
  });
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
      elements = interactiveElements.map((node) => elementJson(node, false));
    } else if (options.selector) {
      const matchingElements = selectNodes(snapshot.html, options.selector);
      elements = matchingElements.map((node) => elementJson(node, true));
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
      printElements(interactiveElements, 0);
    }
  } else if (options.selector) {
    const matchingElements = selectNodes(snapshot.html, options.selector);

    if (matchingElements.length === 0) {
      console.log(
        `No elements matching "${safe(options.selector, 200)}" found`,
      );
    } else {
      console.log(
        `Found ${matchingElements.length} element(s) matching "${safe(options.selector, 200)}":\n`,
      );
      printElements(matchingElements, 2);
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
