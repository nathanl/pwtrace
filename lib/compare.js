// Compare two traces of the same test, e.g. a passing and a failing run:
// line up their steps, then find what happened differently. Step numbers
// don't line up between runs (a retried check runs a different number of
// times), so steps are matched by what they did.
const { displayMethod, actionLocator } = require("./describe");
const {
  getNetworkRequests,
  isFailed,
  statusLabel,
  urlPattern,
} = require("./network");
const { consoleLevel } = require("./trace");
const { safe } = require("./sanitize");

// Actions that wait for something, where timing can change the outcome
const WAITING = new Set([
  "expect",
  "goto",
  "reload",
  "goBack",
  "goForward",
  "waitForSelector",
  "waitForFunction",
  "waitForLoadState",
  "waitForURL",
  "waitForResponse",
  "waitForRequest",
  "waitForEvent",
  "waitForTimeout",
  "__waitInfo__",
]);
// A duration change worth reporting: at least this many times as long,
// and by at least this much
const TIMING_RATIO = 2;
const TIMING_MIN_MS = 200;
// Largest middle section (after common start and end) to align exactly
const MAX_ALIGN_CELLS = 4_000_000;

// A URL as compared between runs: IDs and query left out (see urlPattern),
// and the port, as test servers often get a new one each run
function compareUrl(url) {
  return urlPattern(url).replace(/^((?:https?|wss?):\/\/[^/:]+):\d+/, "$1");
}

// Text with the values that change from run to run (emails, UUIDs, long
// numbers, hex and random-looking tokens) replaced by "*", e.g.
// "Log in as user_-5764…@example.com" -> "Log in as *"
function normalizeText(text) {
  return String(text ?? "")
    .replace(/[\w.+…-]+@[\w-]+(\.[\w-]+)+/g, "*")
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      "*",
    )
    .replace(/\b[0-9a-f]{16,}\b/gi, "*")
    .replace(/[\w-]{20,}/g, (token) => (/\d/.test(token) ? "*" : token))
    .replace(/-?\d{4,}/g, "*");
}

// What an action did, ignoring what varies between runs of the same test
// (typed values, IDs in URLs): its test step, method and locator or URL
function actionKey(action) {
  const p = action.params || {};
  const what = p.selector
    ? actionLocator(action)
    : p.url
      ? compareUrl(p.url)
      : action.isGroup || action.fromRunner
        ? action.title || ""
        : "";
  const expr = action.method === "expect" ? ` ${p.expression || ""}` : "";
  return normalizeText(
    `${action.stepTitle || ""}\n${displayMethod(action)}\n${what}${expr}`,
  );
}

// A key with its quoted strings left out, e.g. getByRole('link', { name:
// '…' }): steps that differ only in test data generated per run (names,
// labels) have the same shape
function shapeOf(key) {
  return key.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''");
}

// Do two keys differ only in quoted text that looks generated per run,
// e.g. 'Alpha Town 14562' and 'Beta 16834'? Text that differs otherwise,
// e.g. 'Add X' and 'Add Y', is a different step.
const QUOTED = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g;
function generatedDifference(keyA, keyB) {
  if (shapeOf(keyA) !== shapeOf(keyB)) return false;
  const quotedA = keyA.match(QUOTED) || [];
  const quotedB = keyB.match(QUOTED) || [];
  // Keys are normalized, so long numbers already show as "*"
  const generated = (text) => /\d{3,}|\*/.test(text);
  return quotedA.every(
    (text, i) =>
      text === quotedB[i] || (generated(text) && generated(quotedB[i])),
  );
}

// Runs of actions with the same key (e.g. polling retries) as units:
// [{ key, shape, first, last }] with indexes into trace.actions
function toUnits(trace) {
  const units = [];
  trace.actions.forEach((action, i) => {
    const key = actionKey(action);
    const last = units.at(-1);
    if (last && last.key === key) last.last = i;
    else units.push({ key, shape: shapeOf(key), first: i, last: i });
  });
  return units;
}

// Between matched rows, pair a step only A did with one only B did when
// they differ only in quoted text that looks generated (see
// generatedDifference), e.g. a link named with data made up each run.
// Paired rows are marked `similar`.
function pairSimilar(rows, unitsA, unitsB) {
  const out = [];
  let gap = [];
  const flush = () => {
    const onlyA = gap.filter((r) => r.b === null).map((r) => r.a);
    const onlyB = gap.filter((r) => r.a === null).map((r) => r.b);
    let j = 0;
    for (const ua of onlyA) {
      const k = onlyB.findIndex(
        (ub, idx) =>
          idx >= j && generatedDifference(unitsA[ua].key, unitsB[ub].key),
      );
      if (k < 0) {
        out.push({ a: ua, b: null });
        continue;
      }
      // B's unpaired steps before the partner come first
      for (; j < k; j++) out.push({ a: null, b: onlyB[j] });
      out.push({ a: ua, b: onlyB[k], similar: true });
      j = k + 1;
    }
    for (; j < onlyB.length; j++) out.push({ a: null, b: onlyB[j] });
    gap = [];
  };
  for (const row of rows) {
    if (row.a !== null && row.b !== null) {
      flush();
      out.push(row);
    } else {
      gap.push(row);
    }
  }
  flush();
  return out;
}

// Line up two unit lists: rows of { a, b }, unit indexes or null where a
// unit has no match. Longest common subsequence, after taking off the
// common start and end.
function align(unitsA, unitsB) {
  const a = unitsA.map((u) => u.key);
  const b = unitsB.map((u) => u.key);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const rows = [];
  for (let i = 0; i < start; i++) rows.push({ a: i, b: i });

  const n = endA - start;
  const m = endB - start;
  if (n * m <= MAX_ALIGN_CELLS) {
    // lcs[i][j]: length of the LCS of a[start+i..] and b[start+j..]
    const width = m + 1;
    const lcs = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * width + j] =
          a[start + i] === b[start + j]
            ? lcs[(i + 1) * width + j + 1] + 1
            : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        rows.push({ a: start + i++, b: start + j++ });
      } else if (
        j >= m ||
        (i < n && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])
      ) {
        rows.push({ a: start + i++, b: null });
      } else {
        rows.push({ a: null, b: start + j++ });
      }
    }
  } else {
    for (let i = start; i < endA; i++) rows.push({ a: i, b: null });
    for (let j = start; j < endB; j++) rows.push({ a: null, b: j });
  }
  for (let k = 0; k < a.length - endA; k++) {
    rows.push({ a: endA + k, b: endB + k });
  }
  return rows;
}

// For each action index, the row its unit is on
function rowOfAction(units, rows, side) {
  const rowOfUnit = new Map();
  rows.forEach((row, r) => {
    if (row[side] !== null) rowOfUnit.set(row[side], r);
  });
  const byAction = [];
  units.forEach((unit, u) => {
    for (let i = unit.first; i <= unit.last; i++) {
      byAction[i] = rowOfUnit.get(u);
    }
  });
  return byAction;
}

// Things that happened alongside the steps: responses, failed requests,
// console errors. Each has a key (to find it in the other run), its
// occurrence of that key (1st, 2nd, ...), a label and the step (1-based)
// it happened during.
function sideEvents(trace) {
  const events = [];
  const add = (key, label, time, pageId, extra = {}) => {
    if (typeof time !== "number") return;
    const step = trace.stepAt(time, pageId);
    if (step === null || step === undefined) return;
    events.push({ key, label, step, ...extra });
  };
  for (const req of getNetworkRequests(trace)) {
    if (req.startTime === null) continue;
    const what = `${req.request.method} ${compareUrl(req.request.url)}`;
    const result = statusLabel(req);
    // When the response arrived (or the request failed)
    const end = req.startTime + Math.max(0, req.time ?? 0);
    add(
      `${isFailed(req) ? "failed" : "response"}\n${what}\n${result}`,
      `${what} → ${result}`,
      end,
      req.pageId,
      { what, result },
    );
  }
  for (const m of trace.getConsoleMessages()) {
    if (consoleLevel(m.messageType) !== "error") continue;
    const text = safe(String(m.text || "").split("\n")[0], 200);
    add(
      `console\n${normalizeText(text)}`,
      `console error: ${text}`,
      m.time,
      m.pageId,
    );
  }
  const seen = new Map();
  for (const e of events) {
    const n = (seen.get(e.key) || 0) + 1;
    seen.set(e.key, n);
    e.occurrence = n;
  }
  return events;
}

// Compare traces a and b (Trace objects, loaded)
function compareTraces(a, b) {
  const unitsA = toUnits(a);
  const unitsB = toUnits(b);
  const rows = pairSimilar(align(unitsA, unitsB), unitsA, unitsB);
  const rowA = rowOfAction(unitsA, rows, "a");
  const rowB = rowOfAction(unitsB, rows, "b");
  const unitAction = (units, u, trace) =>
    u === null ? null : trace.actions[units[u].first];
  const status = (action) =>
    action.status === "failed" && !action.recovered && !action.isGroup
      ? "failed"
      : action.status;

  // The first row where the runs differ: a step only one of them did, or
  // a matched step whose result differs. Groups are skipped, as they fail
  // only because of a step in them; so are steps that differ only in
  // quoted text (similar), unless their result differs.
  const outcomeDiffers = (row) => {
    const actA = unitAction(unitsA, row.a, a);
    const actB = unitAction(unitsB, row.b, b);
    return actA && actB && !actA.isGroup && status(actA) !== status(actB);
  };
  const firstDifference = rows.findIndex((row) => {
    const actA = unitAction(unitsA, row.a, a);
    const actB = unitAction(unitsB, row.b, b);
    if (!actA || !actB) return !(actA || actB)?.isGroup;
    return outcomeDiffers(row);
  });
  // The first matched step that passed in one run and failed in the other
  const outcomeRow = rows.findIndex(outcomeDiffers);
  const outcome =
    outcomeRow < 0
      ? null
      : {
          row: outcomeRow,
          a: unitAction(unitsA, rows[outcomeRow].a, a),
          b: unitAction(unitsB, rows[outcomeRow].b, b),
        };

  // Side events: matched by key and occurrence; moved if they happened
  // on a different row, missing if only one run has them
  const failingB = b.getFailingAction();
  const failRow = failingB ? rowB[b.actions.indexOf(failingB)] : null;
  const eventsA = sideEvents(a).map((e) => ({ ...e, row: rowA[e.step - 1] }));
  const eventsB = sideEvents(b).map((e) => ({ ...e, row: rowB[e.step - 1] }));
  const id = (e) => `${e.key}\n${e.occurrence}`;
  const inB = new Map(eventsB.map((e) => [id(e), e]));
  const inA = new Map(eventsA.map((e) => [id(e), e]));
  const matchedRow = (r) =>
    r !== undefined && rows[r].a !== null && rows[r].b !== null;
  const moved = [];
  const onlyA = [];
  for (const e of eventsA) {
    const other = inB.get(id(e));
    if (!other) {
      // Only what the passing run had by the time the failing run failed
      if (failRow === null || e.row <= failRow) onlyA.push(e);
    } else if (
      e.row !== other.row &&
      matchedRow(e.row) &&
      matchedRow(other.row)
    ) {
      // Only between steps both runs did: a step only one run did has no
      // counterpart to be "the same point" in the other
      const crosses =
        failRow !== null && e.row < failRow !== other.row < failRow;
      moved.push({ label: e.label, a: e, b: other, crosses });
    }
  }
  let onlyB = eventsB.filter((e) => !inA.has(id(e)));
  // The same request with a different result in each run (e.g. failing
  // with a different error) is one difference, not one in each list
  const differentResult = [];
  const unpairedB = [...onlyB];
  const onlyAUnpaired = [];
  for (const e of onlyA) {
    const k = e.what ? unpairedB.findIndex((o) => o.what === e.what) : -1;
    if (k < 0) {
      onlyAUnpaired.push(e);
      continue;
    }
    differentResult.push({ what: e.what, a: e, b: unpairedB[k] });
    unpairedB.splice(k, 1);
  }
  onlyB = unpairedB;
  // Events that moved across the failing step first, then in row order
  moved.sort(
    (x, y) =>
      y.crosses - x.crosses ||
      Math.min(x.a.row, x.b.row) - Math.min(y.a.row, y.b.row),
  );

  // Large duration changes in matched waiting steps
  const timing = [];
  for (const row of rows) {
    const actA = unitAction(unitsA, row.a, a);
    const actB = unitAction(unitsB, row.b, b);
    if (!actA || !actB || !WAITING.has(actA.method)) continue;
    const [da, db] = [actA.duration ?? 0, actB.duration ?? 0];
    const ratio = Math.max(da, db) / Math.max(1, Math.min(da, db));
    if (ratio >= TIMING_RATIO && Math.abs(da - db) >= TIMING_MIN_MS) {
      timing.push({ a: actA, b: actB });
    }
  }

  return {
    rows,
    unitsA,
    unitsB,
    rowA,
    rowB,
    firstDifference: firstDifference < 0 ? null : firstDifference,
    matched: rows.filter((r) => r.a !== null && r.b !== null).length,
    similar: rows.filter((r) => r.similar).length,
    outcome,
    differentResult,
    onlyInA: rows.filter((r) => r.b === null).length,
    onlyInB: rows.filter((r) => r.a === null).length,
    moved,
    onlyEventsA: onlyAUnpaired.filter((e) => !e.key.startsWith("console")),
    onlyEventsB: onlyB,
    timing,
    failRow,
  };
}

module.exports = { compareTraces, actionKey, normalizeText, align, WAITING };
