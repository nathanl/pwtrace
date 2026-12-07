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
const { safe } = require("../sanitize");
const { printJson } = require("../format");
const { UsageError, TraceError, parsePositiveInt } = require("../errors");

// Snapshots to try, in order, when the requested one is missing or empty
const FALLBACKS = {
  before: ["action", "after"],
  action: [],
  after: ["action", "before"],
};

// Attributes worth listing: not Playwright's markers, and not event
// handlers, which Playwright records with their code blanked out
function listedAttrs(attrs) {
  return Object.entries(attrs).filter(
    ([key, val]) =>
      !key.startsWith("__playwright") &&
      !(/^on/i.test(key) && val === "") &&
      val != null,
  );
}

// JSON for a matched element; "target" marks the element the step acted on
function elementJson(node, withChildren) {
  return {
    tag: node.tag,
    attrs: node.attrs,
    text: node.text,
    ...(isTarget(node.attrs) && { target: true }),
    ...(withChildren && { children: node.children }),
  };
}

function printElements(nodes, htmlDepth) {
  nodes.forEach((node, i) => {
    const target = isTarget(node.attrs) ? " (target of this step)" : "";
    console.log(`Element ${i + 1}${target}:`);
    console.log(`  Tag: ${node.tag}`);
    const attrs = listedAttrs(node.attrs);
    if (attrs.length > 0) {
      console.log(`  Attributes:`);
      for (const [key, val] of attrs) {
        console.log(`    ${key}="${safe(val, 100)}"`);
      }
    }
    if (node.text.trim()) {
      console.log(`  Text: "${safe(node.text.trim(), 200)}"`);
    }
    const html = htmlArrayToString(node.html, { maxDepth: htmlDepth });
    // Like the full DOM, the HTML keeps only the main attributes
    const label = attrs.length > 0 ? "HTML (main attributes only)" : "HTML";
    if (htmlDepth === 0) {
      console.log(`  ${label}: ${safe(html, 400)}`);
    } else {
      console.log(`  ${label}:`);
      console.log(safe(html, 2000).replace(/^/gm, "    "));
    }
    console.log();
  });
}

// The requested snapshot, or the best stand-in when it's missing or empty.
// Returns { snapshot, fallback } where fallback names the stand-in, if any.
function findSnapshot(trace, action, phase, step) {
  const snapshot = trace.getPhaseSnapshot(action, phase);
  if (hasContent(snapshot)) return { snapshot, fallback: null };
  if (phase === "action") {
    throw new TraceError(
      `No action snapshot found for step ${step}. Only some actions (e.g. click, fill) record one.\n` +
        `  Try --after, or the default (before) snapshot: pwtrace dom <tracefile> --step ${step}`,
    );
  }
  for (const other of FALLBACKS[phase]) {
    const candidate = trace.getPhaseSnapshot(action, other);
    if (hasContent(candidate)) return { snapshot: candidate, fallback: other };
  }
  const nearest = trace.getSnapshotNearTime(
    phase === "after" ? action.endTime : action.startTime,
  );
  if (!nearest)
    throw new TraceError("No full DOM snapshot found near this step");
  return { snapshot: nearest, fallback: "closest" };
}

async function domCommand(tracefile, options) {
  const step = parsePositiveInt(options.step, "--step");
  if (options.action && options.after) {
    throw new UsageError("--action and --after are mutually exclusive");
  }
  if (options.raw && (options.interactive || options.selector)) {
    throw new UsageError(
      "--raw only applies to the full DOM, not --interactive or --selector",
    );
  }

  const trace = new Trace(tracefile).load();
  const action = trace.requireAction(step);
  const phase = options.action ? "action" : options.after ? "after" : "before";
  const found = findSnapshot(trace, action, phase, step);
  // Fill in iframe contents, then show current form values/checked state
  // (redacting password values)
  const snapshot = trace.withFrames(found.snapshot);
  const html = applyLiveState(snapshot.html);

  // --selector and --interactive list elements; together, they list the
  // interactive elements that match the selector
  let matches = null;
  if (options.selector) {
    matches = selectNodes(html, options.selector);
    if (options.interactive) matches = matches.filter(isInteractive);
  } else if (options.interactive) {
    matches = findAllNodes(html, isInteractive);
  }

  if (options.format === "json") {
    printJson({
      step,
      timing: phase,
      url: snapshot.frameUrl,
      fallbackUsed: Boolean(found.fallback),
      fallbackType: found.fallback,
      elements: matches
        ? matches.map((node) => elementJson(node, !options.interactive))
        : html,
    });
    return;
  }

  console.log();
  console.log(`DOM at step ${step} (${phase})`);
  if (found.fallback) {
    console.log(
      `Note: ${phase}@ snapshot was empty, showing ${found.fallback}@ snapshot instead`,
    );
  }
  console.log(`URL: ${safe(snapshot.frameUrl, 400)}`);
  console.log("─".repeat(60));
  console.log();

  if (!matches) {
    const text = htmlArrayToString(html, {
      maxDepth: options.raw ? 999 : 10,
      simplified: !options.raw,
    });
    console.log(safe(text, 20000));
  } else {
    const kind = options.interactive ? "interactive element" : "element";
    const matching = options.selector
      ? ` matching "${safe(options.selector, 200)}"`
      : "";
    if (matches.length === 0) {
      console.log(`No ${kind}s${matching} found`);
    } else {
      console.log(`Found ${matches.length} ${kind}(s)${matching}:\n`);
      // Interactive elements are shown on one line each
      printElements(matches, options.interactive ? 0 : 2);
    }
  }
  console.log();
}

module.exports = domCommand;
