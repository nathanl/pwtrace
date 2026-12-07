// Human-readable descriptions of actions for `show` and `step`
const { REDACTED, safe } = require("./sanitize");
const { isPasswordInput, isTarget } = require("./dom");

// Split a Playwright selector chain on ">>" outside quotes
function splitChain(selector) {
  const parts = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && i + 1 < selector.length) current += selector[++i];
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
    } else if (selector.startsWith(">>", i)) {
      parts.push(current.trim());
      current = "";
      i++;
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

// "text"i / "text"s -> { text, exact }
function parseQuoted(body) {
  const m = String(body).match(/^"((?:[^"\\]|\\.)*)"([is]?)$/);
  if (!m) return null;
  let text = m[1];
  try {
    text = JSON.parse(`"${m[1]}"`);
  } catch (e) {}
  return { text, exact: m[2] === "s" };
}

// Quote a string for a locator: in single quotes, or in double quotes when
// it has a ' (and no "), as Playwright does, to save escaping
function q(text) {
  const str = String(text).replace(/\\/g, "\\\\");
  if (str.includes("'") && !str.includes('"')) return `"${str}"`;
  return `'${str.replace(/'/g, "\\'")}'`;
}

function withExact(args, exact) {
  return exact ? `${args}, { exact: true }` : args;
}

// One selector part -> locator method call, or null if not recognized
function partToLocator(part) {
  let m;
  if ((m = part.match(/^internal:role=([a-z]+)(.*)$/i))) {
    const [, role, rest] = m;
    const opts = [];
    const re = /\[([a-z-]+)(?:=("(?:[^"\\]|\\.)*"[is]?|[^\]]*))?\]/gi;
    let a;
    while ((a = re.exec(rest))) {
      const [, key, raw] = a;
      if (key === "name") {
        const parsed = parseQuoted(raw);
        if (!parsed) return null;
        opts.push(`name: ${q(parsed.text)}`);
        if (parsed.exact) opts.push("exact: true");
      } else if (raw === undefined) {
        opts.push(`${key}: true`);
      } else {
        opts.push(`${key}: ${raw}`);
      }
    }
    return opts.length
      ? `getByRole(${q(role)}, { ${opts.join(", ")} })`
      : `getByRole(${q(role)})`;
  }
  if ((m = part.match(/^internal:(text|label)=(.*)$/))) {
    const parsed = parseQuoted(m[2]);
    const method = m[1] === "text" ? "getByText" : "getByLabel";
    return parsed
      ? `${method}(${withExact(q(parsed.text), parsed.exact)})`
      : null;
  }
  if ((m = part.match(/^internal:testid=\[([a-z-]+)=(.*)\]$/i))) {
    const parsed = parseQuoted(m[2]);
    return parsed ? `getByTestId(${q(parsed.text)})` : null;
  }
  if ((m = part.match(/^internal:attr=\[(placeholder|alt|title)=(.*)\]$/i))) {
    const parsed = parseQuoted(m[2]);
    const method = {
      placeholder: "getByPlaceholder",
      alt: "getByAltText",
      title: "getByTitle",
    }[m[1].toLowerCase()];
    return parsed
      ? `${method}(${withExact(q(parsed.text), parsed.exact)})`
      : null;
  }
  if (part === "internal:control=enter-frame") return "contentFrame()";
  if (part === "visible=true") return "filter({ visible: true })";
  if ((m = part.match(/^nth=(-?\d+)$/))) {
    return { 0: "first()", "-1": "last()" }[m[1]] || `nth(${m[1]})`;
  }
  if ((m = part.match(/^internal:(has-text|has-not-text)=(.*)$/))) {
    const parsed = parseQuoted(m[2]);
    const key = m[1] === "has-text" ? "hasText" : "hasNotText";
    return parsed ? `filter({ ${key}: ${q(parsed.text)} })` : null;
  }
  // Locators combined with another: and(), or(), filter({ has }), ...
  if ((m = part.match(/^internal:(and|or|has|has-not)=(.*)$/))) {
    const inner = parseQuoted(m[2]);
    const locator = inner && !inner.exact && chainToLocator(inner.text);
    if (!locator) return null;
    if (m[1] === "has") return `filter({ has: ${locator} })`;
    if (m[1] === "has-not") return `filter({ hasNot: ${locator} })`;
    return `${m[1]}(${locator})`;
  }
  if (part.startsWith("internal:")) return null;
  return `locator(${q(part.replace(/^css=/, ""))})`;
}

// Playwright selector -> locator-style text, e.g.
// 'internal:role=button[name="Save"i]' -> "getByRole('button', { name: 'Save' })".
// Returns the selector unchanged if any part isn't recognized, and a plain
// single CSS selector as-is (minus "css="), since that's already readable.
// With short, a CSS locator narrowed by and(getBy...()) is shown as just
// the getBy...() part, which says more: "getByLabel('Email')" for
// "locator('input,textarea').and(getByLabel('Email'))".
function toLocator(selector, { short = false } = {}) {
  if (typeof selector !== "string" || !selector) return selector;
  const chain = splitChain(selector);
  if (chain.length === 1 && !chain[0].startsWith("internal:")) {
    return chain[0].replace(/^css=/, "");
  }
  const parts = chain.map(partToLocator);
  if (parts.includes(null)) return selector;
  if (
    short &&
    !chain[0].startsWith("internal:") &&
    /^and\(getBy/.test(parts[1] || "")
  ) {
    parts.splice(0, 2, parts[1].slice("and(".length, -1));
  }
  return parts.join(".");
}

// Selector -> chained locator calls, or null if any part isn't recognized
function chainToLocator(selector) {
  const parts = splitChain(selector).map(partToLocator);
  return parts.length > 0 && !parts.includes(null) ? parts.join(".") : null;
}

// The action's locator as written in the test, which the test runner
// records (a plain locator('css') shown as just the CSS); otherwise one
// rebuilt from the selector
function actionLocator(action, { short = false } = {}) {
  const written = action.locator;
  if (typeof written === "string" && written) {
    const css = written.match(
      /^locator\((?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\)$/,
    );
    return css ? (css[1] ?? css[2]).replace(/\\(.)/g, "$1") : written;
  }
  return toLocator(action.params?.selector, { short });
}

// Was the element this action acted on a password field? Uses the target
// marker in the action's own DOM snapshots, falling back to the selector.
function targetsPassword(trace, action) {
  for (const phase of ["action", "after", "before"]) {
    const snap = trace.getPhaseSnapshot(action, phase);
    const target = snap && findTarget(snap.html);
    if (target) return isPasswordInput(target[0], target[1]);
  }
  return /pass(word)?|passwd|pwd/i.test(String(action.params?.selector || ""));
}

// The element marked as the action's target in its own snapshot
function findTarget(node) {
  if (!Array.isArray(node) || typeof node[0] !== "string") return null;
  const [, attrs, ...children] = node;
  if (isTarget(attrs)) return node;
  for (const child of children) {
    const found = findTarget(child);
    if (found) return found;
  }
  return null;
}

// Method name to display; Playwright's internal __waitInfo__ (used by
// waitForURL, waitForEvent, etc.) is shown by its title
function displayMethod(action) {
  if (action.method === "__waitInfo__") {
    return action.title === "Wait for navigation"
      ? "waitForNavigation"
      : safe(action.title || "wait", 60);
  }
  if (action.method === "tracingGroup") return "group";
  return action.method;
}

// What the action acted on, with its key argument. For the test runner's
// own steps (hooks, test.step, assertions), their title. With short (for
// tables), locators are shortened (see toLocator).
function describeTarget(trace, action, { short = false } = {}) {
  if (action.fromRunner || action.isGroup) return safe(action.title || "", 200);
  const p = action.params || {};
  const target = (p.selector && actionLocator(action, { short })) || "";
  const value = (v) =>
    targetsPassword(trace, action) ? REDACTED : JSON.stringify(safe(v, 100));
  switch (action.method) {
    case "goto":
      return safe(p.url, 200);
    case "fill":
    case "type":
      return `${safe(target, 200)} = ${value(p.value ?? p.text ?? "")}`;
    case "press":
      return `${safe(target, 200)} key ${JSON.stringify(safe(p.key, 40))}`;
    case "selectOption": {
      const opts = (p.options || []).map(
        (o) => o.valueOrLabel ?? o.value ?? o.label ?? o.index,
      );
      return `${safe(target, 200)} = ${safe(JSON.stringify(opts), 100)}`;
    }
    case "setInputFiles": {
      const files = (p.payloads || p.localPaths || []).map((f) => f.name || f);
      return `${safe(target, 200)} = ${safe(JSON.stringify(files), 100)}`;
    }
    case "waitForTimeout":
      return p.waitTimeout !== undefined ? `${p.waitTimeout}ms` : "";
    case "expect": {
      const expr = `${p.isNot ? "not." : ""}${safe(p.expression || "", 60)}`;
      return target ? `${safe(target, 200)} ${expr}` : expr;
    }
    case "__waitInfo__": {
      const line = (action.log || []).find((l) => /waiting for/.test(l));
      const m = line && line.match(/waiting for navigation to "(.*?)"/);
      return m ? safe(m[1], 200) : "";
    }
  }
  if (target) return safe(target, 200);
  if (p.url) return safe(p.url, 200);
  if (p.expression) return safe(p.expression.replace(/\s+/g, " "), 100);
  return "";
}

// The action's call log, with typed text removed when the target is a
// password field (Playwright logs e.g. fill("secret") and type("secret"))
function redactedLog(trace, action) {
  const log = action.log || [];
  const typed = action.params?.value ?? action.params?.text;
  if (typed === undefined || typed === "" || !targetsPassword(trace, action)) {
    return log;
  }
  const quoted = JSON.stringify(String(typed));
  return log.map((line) =>
    line
      .split(quoted)
      .join(`"${REDACTED}"`)
      .replace(
        /\b(fill|type|pressSequentially)\((".*")\)/g,
        `$1("${REDACTED}")`,
      ),
  );
}

// Shorten a call log for display: Playwright logs a block per retry
// ("retrying click action" plus indented details), usually identical but
// for its "waiting 100ms" back-off line. Consecutive blocks with the same
// first line and details become one, e.g. "retrying click action (×5)".
// A last, unfinished block (details cut short by the timeout) joins the run.
function collapseCallLog(lines) {
  const blocks = [];
  for (const line of lines) {
    if (/^\S/.test(line) || blocks.length === 0) {
      blocks.push({ head: line, body: [] });
    } else {
      blocks[blocks.length - 1].body.push(line);
    }
  }
  const isBackoff = (line) => /^\s*(- )?waiting \d+ms$/.test(line);
  const runs = [];
  for (const block of blocks) {
    const details = block.body.filter((line) => !isBackoff(line));
    const run = runs[runs.length - 1];
    const continues =
      run &&
      run.head === block.head &&
      details.length <= run.details.length &&
      details.every((line, i) => line === run.details[i]);
    if (continues) {
      run.count++;
    } else {
      runs.push({ ...block, details, count: 1 });
    }
  }
  return runs.flatMap((r) =>
    r.count > 1
      ? [`${r.head} (×${r.count})`, ...r.details]
      : [r.head, ...r.body],
  );
}

// Playwright's own error for a failed expect() is just "Expect failed"; the
// test runner adds details, but other clients don't. Build a message from
// the call instead: what was expected of which element, the last value
// seen (from the call log) and the timeout, e.g.
//   Expected #status to have text "Welcome", received "Not found"
//   (timed out after 500ms)
function describeExpectFailure(action) {
  const p = action.params || {};
  const target = p.selector ? safe(actionLocator(action), 200) : "the page";
  const matcher = String(p.expression || "").replace(/\./g, " ");
  const expected = [
    ...(p.expectedText || []).map((t) =>
      t.string !== undefined
        ? JSON.stringify(safe(t.string, 100))
        : t.regexSource !== undefined
          ? `/${safe(t.regexSource, 100)}/${t.regexFlags || ""}`
          : null,
    ),
    typeof p.expectedNumber === "number" ? String(p.expectedNumber) : null,
  ].filter(Boolean);
  const received = (action.log || [])
    .map((line) => line.match(/^\s*unexpected value (.*)$/)?.[1])
    .filter(Boolean)
    .at(-1);
  return [
    `Expected ${target} ${p.isNot ? "not " : ""}${matcher}`,
    expected.length > 0 && ` ${expected.join(", ")}`,
    received && `, received ${safe(received, 100)}`,
    typeof p.timeout === "number" && ` (timed out after ${p.timeout}ms)`,
  ]
    .filter(Boolean)
    .join("");
}

module.exports = {
  describeExpectFailure,
  collapseCallLog,
  redactedLog,
  toLocator,
  actionLocator,
  describeTarget,
  displayMethod,
  targetsPassword,
};
