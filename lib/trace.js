const AdmZip = require("adm-zip");
const { parseTrace } = require("./parser");
const fs = require("fs");
const { TraceError, StepNotFoundError, parsePositiveInt } = require("./errors");

const DEFAULT_LIMITS = {
  maxEntries: 5000,
  maxEntrySize: 10485760, // 10MB
  maxTotal: 524288000, // 500MB
};

// Overrides set from CLI flags; take precedence over environment variables
let limitOverrides = {};

function setLimits(limits = {}) {
  limitOverrides = { ...limits };
}

// A limit from the environment, held to the same rule as the flags.
// Unset or empty means "not set".
function envInt(name) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  return parsePositiveInt(raw, name);
}

const LIMIT_ENV_VARS = {
  maxEntries: "PWTRACE_MAX_ENTRIES",
  maxEntrySize: "PWTRACE_MAX_ENTRY_SIZE",
  maxTotal: "PWTRACE_MAX_TOTAL_UNCOMPRESSED",
};

// Each limit from a CLI flag, else the environment, else the default.
// Resolved at call time so env vars and flags set after require() apply.
function getLimits() {
  return Object.fromEntries(
    Object.entries(DEFAULT_LIMITS).map(([key, fallback]) => [
      key,
      limitOverrides[key] ?? envInt(LIMIT_ENV_VARS[key]) ?? fallback,
    ]),
  );
}

function validateZip(zip, { maxEntries, maxEntrySize, maxTotal }) {
  const entries = zip.getEntries();
  if (entries.length > maxEntries) {
    throw new Error(
      `Zip too large: ${entries.length} entries (max ${maxEntries})`,
    );
  }
  let total = 0;
  for (const e of entries) {
    const name = e.entryName.replace(/\\/g, "/");
    if (name.startsWith("/") || name.includes("../")) {
      throw new Error(`Unsafe zip entry path: ${e.entryName}`);
    }
    // The uncompressed size from the zip header, else from the data itself
    const size =
      typeof e.header?.size === "number"
        ? e.header.size
        : e.getData?.().length || 0;
    if (size > maxEntrySize) {
      throw new Error(`Zip entry too large: ${e.entryName} (${size} bytes)`);
    }
    total += size;
    if (total > maxTotal) {
      throw new Error(
        `Zip uncompressed size exceeds limit (${maxTotal} bytes)`,
      );
    }
  }
}

// Console messages up to this long after the last step ends belong to it
const LAST_STEP_GRACE_MS = 1000;

// Caps for inlining snapshot subtree references
const MAX_RESOLVED_NODES = 200000;
const MAX_REFERENCE_DEPTH = 100;
const MAX_FRAME_DEPTH = 5;

// True when a snapshot has a real document (not empty or unresolved)
function hasContent(snapshot) {
  const html = snapshot?.html;
  return Array.isArray(html) && typeof html[0] === "string" && html.length > 2;
}

// Runner steps shown as groups, like test.step() blocks
const RUNNER_GROUPS = new Set(["test.step", "hook"]);

// Calls that finished (have a "before" and an "after"), in "before" order,
// with their call-log lines
function finishedCalls(events) {
  const afterById = new Map();
  const logById = new Map();
  for (const e of events) {
    if (e.type === "after" && !afterById.has(e.callId)) {
      afterById.set(e.callId, e);
    } else if (e.type === "log" && typeof e.message === "string") {
      if (!logById.has(e.callId)) logById.set(e.callId, []);
      logById.get(e.callId).push(e.message);
    }
  }
  return events
    .filter((e) => e.type === "before" && afterById.has(e.callId))
    .map((before) => ({
      before,
      after: afterById.get(before.callId),
      log: logById.get(before.callId) || [],
    }));
}

// A console argument the trace only has the browser's preview of: an
// object or array, one level deep and cut after a few properties, e.g.
// "{user: Object, n: 3}". Primitives also have a `value`.
function isObjectPreview(arg) {
  return (
    arg?.value === undefined &&
    /^(\{|\[|(Map|Set)\(\d+\))/.test(String(arg?.preview ?? ""))
  );
}

// Sort out which failed actions failed the test. Playwright Test traces
// say: the test failed with the errors in test.trace's "error" events.
// Other traces don't, so a run failed when its last action (other than a
// group) did. Any other failure was caught by the test, which carried on:
// it's marked `recovered`. A group that a fatal failure happened inside is
// failed too, with `failedStep` naming that step (1-based).
function classifyFailures(actions, fromRunner, testErrors) {
  const last = actions.filter((a) => !a.isGroup).at(-1);
  const isFatal = (a) =>
    fromRunner ? testErrors.includes(a.error?.message) : a === last;
  const byId = new Map(actions.map((a) => [a.callId, a]));
  actions.forEach((a, i) => {
    if (a.status !== "failed") return;
    if (!isFatal(a)) {
      // A group's own error comes from inside it; only its steps can recover
      if (!a.isGroup || fromRunner) a.recovered = true;
      return;
    }
    for (const id of a.groupIds) {
      const group = byId.get(id);
      if (!group) continue;
      group.status = "failed";
      group.recovered = false;
      group.failedStep ??= i + 1;
    }
  });
}

// Wall-clock time at monotonic time 0 for a context
function clockOrigin(context) {
  const { wallTime, monotonicTime } = context.options || {};
  return wallTime - monotonicTime;
}

// Move a context's events by `delta` ms of monotonic time
function shiftTimes(events, delta) {
  if (!delta) return;
  const shift = (obj, key) => {
    if (typeof obj?.[key] === "number") obj[key] += delta;
  };
  for (const e of events) {
    for (const key of ["startTime", "endTime", "time", "timestamp"]) {
      shift(e, key);
    }
    shift(e.snapshot, "timestamp");
  }
}

class Trace {
  constructor(zipPath) {
    if (!fs.existsSync(zipPath)) {
      throw new TraceError(`Trace file not found: ${zipPath}`);
    }

    this.zipPath = zipPath;
    // Before the try: a bad PWTRACE_* value is a usage error, not a bad zip
    const limits = getLimits();

    try {
      this.zip = new AdmZip(zipPath);
      validateZip(this.zip, limits);
    } catch (err) {
      throw new TraceError(`Failed to read zip file: ${err.message}`);
    }

    this.events = []; // browser contexts' events
    this.runnerEvents = []; // test.trace's, in Playwright Test traces
    this.testErrors = [];
    this.networkFiles = [];
    this.actions = [];
    this.metadata = null;
  }

  // A trace zip holds one or more <name>.trace files, each with optional
  // <name>.network and <name>.stacks beside it. context.tracing writes
  // trace.trace; Playwright Test writes <n>-trace.trace per browser context
  // plus test.trace, the runner's own record of hooks, steps and assertions.
  load() {
    const names = this.zip
      .getEntries()
      .map((e) => e.entryName)
      .filter((name) => name.endsWith(".trace"))
      .map((name) => name.slice(0, -".trace".length));
    if (names.length === 0) {
      throw new TraceError(
        `Invalid trace file: missing trace.trace entry. Is this a Playwright trace?`,
      );
    }
    const files = names.map((name) => `${name}.trace`).join(", ");

    let skipped = 0;
    const contexts = names.map((name) => {
      const text = this.zip.readAsText(`${name}.trace`);
      const stats = {};
      const events = parseTrace(text, stats);
      skipped += stats.skipped;
      const options = events.find((e) => e.type === "context-options");
      return { name, text, events, options };
    });

    if (contexts.every((c) => !c.text)) {
      throw new TraceError(
        `Invalid trace file: ${files} is empty. Is this a Playwright trace?`,
      );
    }
    // Every Playwright trace starts with a context-options event
    if (!contexts.some((c) => c.options)) {
      throw new TraceError(
        skipped > 0
          ? `Failed to parse trace: ${files} is corrupt (${skipped} unparseable lines)`
          : `Invalid trace file: ${files} has no context-options event. Is this a Playwright trace?`,
      );
    }
    const version = contexts.find((c) => c.options)?.options.version;
    if (typeof version === "number" && version < 10) {
      throw new TraceError(
        `Unsupported trace format v${version}: pwtrace reads format v10, from Playwright 1.65.1 and later`,
      );
    }
    this.skippedLines = skipped;
    if (skipped > 0) {
      // A trace cut short (e.g. the test process crashed) can still be useful
      console.error(
        `Warning: skipped ${skipped} unparseable line(s) in ${files}; results may be incomplete`,
      );
    }

    const runner = contexts.find((c) => c.options?.origin === "testRunner");
    const library = contexts.filter((c) => c !== runner);
    // Put browser contexts on the runner's clock, as Playwright's viewer does
    for (const c of library) {
      c.timeShift = runner ? clockOrigin(c) - clockOrigin(runner) || 0 : 0;
      shiftTimes(c.events, c.timeShift);
    }

    this.events = library.flatMap((c) => c.events);
    this.runnerEvents = runner ? runner.events : [];
    // Test-level errors: why the test failed, whether or not a step did
    this.testErrors = this.runnerEvents
      .filter((e) => e.type === "error" && e.message)
      .map((e) => e.message);
    this.networkFiles = library
      .map((c) => ({ name: `${c.name}.network`, timeShift: c.timeShift }))
      .filter((f) => this.zip.getEntry(f.name));

    const main = library.find((c) => c.options)?.options || runner.options;
    const clock = runner?.options || main;
    this.metadata = {
      browserName: main.browserName,
      viewport: main.options?.viewport,
      baseURL: main.options?.baseURL,
      wallTime: clock.wallTime,
      monotonicTime: clock.monotonicTime,
    };
    this.callStacks = this._readCallStacks(library.map((c) => c.name));
    // Trace times count from when the browser (or test runner) started,
    // which may be long before this trace began (e.g. a browser reused
    // across tests). Text output shows times from here instead.
    this.hasStartTime = typeof clock.monotonicTime === "number";
    this.startTime = this.hasStartTime ? clock.monotonicTime : 0;
    this.actions = this._buildActions();
    this._indexSnapshots();
    this._assignPages();
    return this;
  }

  // Work out which page each action ran on, and list pages in order of first
  // appearance (tab 1, tab 2, ...). "before" events don't record the page for
  // Frame calls, but the action's DOM snapshots do. Actions with no snapshots
  // (e.g. newPage) keep pageId null.
  _assignPages() {
    const snapshotPage = new Map();
    const pages = [];
    const seen = (pageId) => {
      if (pageId && !pages.includes(pageId)) pages.push(pageId);
    };
    for (const e of this.events) {
      if (e.type === "frame-snapshot" && e.snapshot) {
        const { callId, pageId, isMainFrame } = e.snapshot;
        seen(pageId);
        if (callId && pageId && (isMainFrame || !snapshotPage.has(callId))) {
          snapshotPage.set(callId, pageId);
        }
      } else if (e.pageId) {
        seen(e.pageId);
      }
    }
    for (const action of this.actions) {
      if (!action.pageId)
        action.pageId = snapshotPage.get(action.callId) || null;
    }
    this.pages = pages;
  }

  // Map callId -> { file, line, column } from each context's <name>.stacks,
  // which Playwright writes when tracing with `sources: true`. Format:
  //   {"files": [path, ...], "stacks": [[callId, [[fileIndex, line, column, fn], ...]], ...]}
  // The first frame is the innermost user-code frame (Playwright's own
  // frames are already removed).
  _readCallStacks(names) {
    const stacks = new Map();
    for (const name of names) {
      const entry = this.zip.getEntry(`${name}.stacks`);
      if (!entry) continue;
      let data;
      try {
        data = JSON.parse(entry.getData().toString("utf8"));
      } catch (err) {
        console.error(
          `Warning: could not parse ${name}.stacks; source locations may be missing`,
        );
        continue;
      }
      const files = Array.isArray(data?.files) ? data.files : [];
      for (const item of Array.isArray(data?.stacks) ? data.stacks : []) {
        if (!Array.isArray(item) || !Array.isArray(item[1])) continue;
        const [id, frames] = item;
        const frame = frames[0];
        if (!Array.isArray(frame)) continue;
        const [fileIndex, line, column] = frame;
        const file = files[fileIndex];
        if (typeof file !== "string" || typeof line !== "number") continue;
        stacks.set(String(id), { file, line, column });
      }
    }
    return stacks;
  }

  // The trace's steps: every browser call, plus, in Playwright Test traces,
  // the runner's hooks, test.step blocks and assertions, and anything else
  // of the runner's that failed. A browser call the runner also recorded
  // (same callId) is one step, with the runner's error message, which is
  // fuller. Each step gets the title and nesting depth of the groups
  // (tracing groups, test.step blocks, hooks) it's inside.
  _buildActions() {
    const runnerSteps = new Map(
      finishedCalls(this.runnerEvents).map((c) => [c.before.callId, c]),
    );
    const firstFrame = (stack) => (stack?.length > 0 ? stack[0] : null);
    const step = (before, after, fields) => ({
      callId: before.callId,
      parentId: before.parentId,
      method: before.method,
      title: before.title || null,
      params: before.params,
      startTime: before.startTime,
      endTime: after.endTime,
      duration: after.endTime - before.startTime,
      error: after.error,
      status: after.error ? "failed" : "passed",
      pageId: before.pageId || null,
      log: [],
      ...fields,
    });

    const actions = finishedCalls(this.events).map(({ before, after, log }) => {
      const runner = runnerSteps.get(before.callId);
      return step(before, after, {
        parentId: runner ? runner.before.parentId : before.parentId,
        isGroup: before.method === "tracingGroup",
        // The locator as written in the test, e.g. "getByLabel('Email')"
        locator: runner?.before.params?.locator || null,
        error: runner?.after.error || after.error,
        status: runner?.after.error || after.error ? "failed" : "passed",
        // Prefer the call's own location: <name>.stacks (recorded with
        // `sources: true`), then a stack on the event or the runner's step
        sourceLocation:
          this.callStacks.get(before.callId) ||
          firstFrame(before.stack) ||
          firstFrame(runner?.before.stack),
        log,
      });
    });

    const inBrowser = new Set(actions.map((a) => a.callId));
    for (const { before, after } of runnerSteps.values()) {
      if (inBrowser.has(before.callId)) continue;
      const isGroup = RUNNER_GROUPS.has(before.method);
      if (!isGroup && before.method !== "expect" && !after.error) continue;
      actions.push(
        step(before, after, {
          isGroup,
          fromRunner: true,
          sourceLocation: firstFrame(before.stack),
        }),
      );
    }
    if (runnerSteps.size > 0) actions.sort((a, b) => a.startTime - b.startTime);

    // Who's inside what: the runner's steps (fixtures included, so an action
    // in a fixture is still inside the hook that set it up), else the
    // trace's own tracing groups
    const nodes = new Map();
    for (const { before } of runnerSteps.values()) {
      nodes.set(before.callId, {
        parentId: before.parentId,
        isGroup: RUNNER_GROUPS.has(before.method),
        title: before.title || null,
        location: firstFrame(before.stack),
      });
    }
    for (const a of actions) {
      if (nodes.has(a.callId)) continue;
      nodes.set(a.callId, {
        parentId: a.parentId,
        isGroup: a.isGroup,
        title: a.title,
        location: a.sourceLocation,
      });
    }
    // Groups an action is inside, innermost first, as [id, node]
    const groupsAbove = (id) => {
      const groups = [];
      const seen = new Set();
      for (let n = nodes.get(id); n && !seen.has(n); n = nodes.get(id)) {
        seen.add(n);
        if (n.isGroup) groups.push([id, n]);
        id = n.parentId;
      }
      return groups;
    };

    for (const a of actions) {
      const groups = groupsAbove(a.parentId);
      a.stepTitle = a.isGroup ? a.title : (groups[0]?.[1].title ?? null);
      a.nestingDepth = groups.length;
      // Without the call's own line, the line of the group it's in
      if (!a.sourceLocation && groups[0]?.[1].location) {
        a.sourceLocation = groups[0][1].location;
        a.sourceFromGroup = true;
      }
      a.sourceLocation ||= null;
      a.groupIds = groups.map(([id]) => id);
    }
    classifyFailures(actions, this.runnerEvents.length > 0, this.testErrors);
    return actions;
  }

  // Console messages plus uncaught page errors (exceptions and unhandled
  // rejections), sorted by time. Page errors have messageType "error" and
  // kind "pageerror"; their text starts with "Uncaught".
  getConsoleMessages() {
    const messages = [];
    for (const e of this.events) {
      if (e.type === "console") {
        messages.push({
          ...e,
          kind: "console",
          objectPreview: (e.args || []).some(isObjectPreview),
        });
      } else if (e.type === "event" && e.method === "pageError") {
        const err = e.params?.error?.error || e.params?.error || {};
        const name = err.name || "Error";
        const message = err.message ?? e.params?.error?.value ?? "";
        const loc = e.params?.location;
        messages.push({
          type: "console",
          kind: "pageerror",
          messageType: "error",
          text: `Uncaught ${name}: ${message}`,
          stack: err.stack || null,
          location: loc
            ? { url: loc.url, lineNumber: loc.line, columnNumber: loc.column }
            : null,
          time: e.time,
          pageId: e.pageId,
        });
      }
    }
    return messages.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  }

  // Time range attributed to a step: from its start until the next step
  // starts or it ends, whichever is later (so effects that show up between
  // steps belong to the step before them). In traces with several tabs, the
  // "next step" is the next one on the same tab. A step with no next step
  // runs to the end of the trace, plus a grace period.
  getStepTimeRange(action) {
    const i = this._actionIndex().get(action) ?? -1;
    const sameTab = this.pages.length > 1 && action.pageId;
    let next;
    for (let j = i + 1; j < this.actions.length; j++) {
      const a = this.actions[j];
      if (
        a.startTime > action.startTime &&
        (!sameTab || a.pageId === action.pageId)
      ) {
        next = a;
        break;
      }
    }
    if (this._traceEnd === undefined) {
      this._traceEnd = this.actions.reduce(
        (max, a) => Math.max(max, a.endTime),
        -Infinity,
      );
    }
    const end = next
      ? Math.max(action.endTime, next.startTime)
      : Math.max(action.endTime, this._traceEnd) + LAST_STEP_GRACE_MS;
    return { start: action.startTime, end };
  }

  // 1-based step number of an action; 0 if it isn't one of this trace's
  stepNumber(action) {
    return (this._actionIndex().get(action) ?? -1) + 1;
  }

  // Map of action -> its index in this.actions, built once
  _actionIndex() {
    if (!this._actionIndexes) {
      this._actionIndexes = new Map(this.actions.map((a, i) => [a, i]));
    }
    return this._actionIndexes;
  }

  // 1-based number of the step running at `time` (monotonic ms): the
  // innermost step whose time range contains it, on the same tab when the
  // trace has several tabs. Null if none.
  stepAt(time, pageId = null) {
    if (!this._stepRanges) {
      this._stepRanges = this.actions.map((a) => this.getStepTimeRange(a));
      // Action indexes by start time, ties in action order
      this._byStart = this.actions
        .map((_, i) => i)
        .sort(
          (x, y) =>
            this.actions[x].startTime - this.actions[y].startTime || x - y,
        );
      this._numericStarts = this.actions.every(
        (a) => typeof a.startTime === "number" && !Number.isNaN(a.startTime),
      );
    }
    const sameTab = this.pages.length > 1 && pageId;
    if (
      !this._numericStarts ||
      typeof time !== "number" ||
      Number.isNaN(time)
    ) {
      return this._stepAtLinear(time, sameTab, pageId);
    }
    const order = this._byStart;
    // The last action that started at or before `time`
    let lo = 0;
    let hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.actions[order[mid]].startTime <= time) lo = mid + 1;
      else hi = mid;
    }
    // Going back from there, the first whose range contains `time` is the
    // one that started last (and, of those starting together, comes last)
    for (let k = lo - 1; k >= 0; k--) {
      const i = order[k];
      const { start, end } = this._stepRanges[i];
      if (time < start || time >= end) continue;
      if (sameTab && this.actions[i].pageId !== pageId) continue;
      return i + 1;
    }
    return null;
  }

  // stepAt by checking every step, for traces with steps that have no
  // start time (or a time that isn't a number)
  _stepAtLinear(time, sameTab, pageId) {
    let best = -1;
    this.actions.forEach((action, i) => {
      const { start, end } = this._stepRanges[i];
      if (time < start || time >= end) return;
      if (sameTab && action.pageId !== pageId) return;
      if (best < 0 || action.startTime >= this.actions[best].startTime)
        best = i;
    });
    return best < 0 ? null : best + 1;
  }

  // Console messages and page errors within a step's time range, from the
  // step's own tab when the trace has several tabs
  getConsoleMessagesForAction(action) {
    const { start, end } = this.getStepTimeRange(action);
    const filterPage = this.pages.length > 1 && action.pageId;
    return this.getConsoleMessages().filter(
      (m) =>
        typeof m.time === "number" &&
        m.time >= start &&
        m.time < end &&
        (!filterPage || !m.pageId || m.pageId === action.pageId),
    );
  }

  getAction(index) {
    return this.actions[index - 1];
  }

  // Like getAction, but throws StepNotFoundError when out of range
  requireAction(index) {
    const action = this.getAction(index);
    if (!action) {
      throw new StepNotFoundError(
        `Step ${index} not found (trace has ${this.actions.length} actions)`,
      );
    }
    return action;
  }

  // A trace time (monotonic ms) as ms since the trace began; null stays null
  sinceStart(ms) {
    return typeof ms === "number" ? ms - this.startTime : null;
  }

  // Failed actions, including failures the test recovered from
  getFailedActions() {
    return this.actions.filter((a) => a.status === "failed");
  }

  // Actions that passed but used most of their timeout (by default 70% or
  // more), slowest share first: likely to fail on a slower run.
  // Returns [{ action, ratio }].
  getNearTimeouts(threshold = NEAR_TIMEOUT) {
    return this.actions
      .filter(
        (a) =>
          a.status === "passed" &&
          !a.isGroup &&
          a.params?.timeout > 0 &&
          a.duration >= a.params.timeout * threshold,
      )
      .map((action) => ({
        action,
        ratio: action.duration / action.params.timeout,
      }))
      .sort((a, b) => b.ratio - a.ratio);
  }

  // Failures the test caught and carried on from (see classifyFailures)
  getRecoveredActions() {
    return this.actions.filter((a) => a.recovered);
  }

  // The first action whose failure failed the test (not a group), or null
  getFailingAction() {
    return (
      this.actions.find(
        (a) => a.status === "failed" && !a.recovered && !a.isGroup,
      ) ?? null
    );
  }

  // FAILED when a step's failure, or an error outside any step, failed it
  getResult() {
    const failed = this.getFailingAction() || this.testErrors.length > 0;
    return failed ? "FAILED" : "PASSED";
  }

  // Test errors that aren't a step's own error, e.g. thrown outside any
  // step, or a test timeout
  getErrorsOutsideSteps() {
    const stepErrors = new Set(this.actions.map((a) => a.error?.message));
    return this.testErrors.filter((message) => !stepErrors.has(message));
  }

  // From the start of the trace (or the first action, if earlier or the
  // trace has no start time) to the last action's end, so it matches the
  // times shown from the trace's start. Summing would double-count nested
  // actions.
  getTotalDuration() {
    if (this.actions.length === 0) return 0;
    const first = Math.min(...this.actions.map((a) => a.startTime));
    const start = this.hasStartTime ? Math.min(first, this.startTime) : first;
    const end = Math.max(...this.actions.map((a) => a.endTime));
    return end - start;
  }

  // Screenshots relevant to an action: frames from the action's page when
  // it's known (in multi-tab traces, other tabs' frames are misleading).
  // Returns { screenshots, pageFiltered }.
  getScreenshotsForAction(action, { allPages = false } = {}) {
    const all = this.getScreenshots();
    if (allPages || !action?.pageId || this.pages.length < 2) {
      return { screenshots: all, pageFiltered: false };
    }
    const own = all.filter((s) => s.pageId === action.pageId);
    if (own.length === 0) return { screenshots: all, pageFiltered: false };
    return { screenshots: own, pageFiltered: own.length < all.length };
  }

  // 1-based tab number for a pageId, in order of first appearance
  tabNumber(pageId) {
    const i = pageId ? this.pages.indexOf(pageId) : -1;
    return i >= 0 ? i + 1 : null;
  }

  // Screencast frames, sorted by time. `timestamp` is monotonic (same clock
  // as action startTime/endTime).
  getScreenshots() {
    return this.events
      .filter((e) => e.type === "screencast-frame" && e.file)
      .map((e) => ({
        name: e.file,
        pageId: e.pageId || null,
        timestamp: e.timestamp,
        wallTime: e.frameSwapWallTime ?? null,
        width: e.width ?? null,
        height: e.height ?? null,
      }))
      .filter(
        (s) => typeof s.timestamp === "number" && this.zip.getEntry(s.name),
      )
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  // Index frame snapshots per frame, in trace order, so subtree references
  // ([[distance, nodeIndex]]) can be resolved like Playwright's viewer does.
  // Main-frame snapshots are also indexed under their pageId.
  _indexSnapshots() {
    this._frameSnapshots = new Map(); // key -> raw snapshot list
    this._snapshotPos = new Map(); // raw snapshot -> { list, index }
    this._resolved = new Map(); // raw snapshot -> resolved snapshot
    this._nodeLists = new Map(); // raw snapshot -> post-order node list
    this._phaseSnapshots = new Map(); // "callId\nphase" -> raw snapshots

    for (const e of this.events) {
      if (e.type !== "frame-snapshot" || !e.snapshot) continue;
      const snap = e.snapshot;
      const phaseKey = `${snap.callId}\n${snap.phase}`;
      let forPhase = this._phaseSnapshots.get(phaseKey);
      if (!forPhase) this._phaseSnapshots.set(phaseKey, (forPhase = []));
      forPhase.push(snap);
      let list = this._frameSnapshots.get(snap.frameId);
      if (!list) {
        list = [];
        this._frameSnapshots.set(snap.frameId, list);
        if (snap.isMainFrame && snap.pageId) {
          this._frameSnapshots.set(snap.pageId, list);
        }
      }
      this._snapshotPos.set(snap, { list, index: list.length });
      list.push(snap);
    }
  }

  // Post-order list of a snapshot's own nodes (references are not counted)
  _snapshotNodes(snap) {
    let nodes = this._nodeLists.get(snap);
    if (!nodes) {
      nodes = [];
      const visit = (n) => {
        if (typeof n === "string") {
          nodes.push(n);
        } else if (Array.isArray(n) && typeof n[0] === "string") {
          for (const child of n.slice(2)) visit(child);
          nodes.push(n);
        }
      };
      visit(snap.html);
      this._nodeLists.set(snap, nodes);
    }
    return nodes;
  }

  // Return a copy of the snapshot whose html has all references inlined.
  // Unresolvable references are dropped. Expansion is capped to protect
  // against hostile traces whose references multiply.
  _resolveSnapshot(snap) {
    if (!snap) return null;
    const cached = this._resolved.get(snap);
    if (cached) return cached;

    const pos = this._snapshotPos.get(snap);
    let budget = MAX_RESOLVED_NODES;

    const visit = (n, list, index, depth) => {
      if (budget-- <= 0 || depth > MAX_REFERENCE_DEPTH) return null;
      if (typeof n === "string") return n;
      if (!Array.isArray(n)) return null;
      if (typeof n[0] === "string") {
        const [tag, attrs, ...children] = n;
        const out = n.length > 1 ? [tag, attrs] : [tag];
        for (const child of children) {
          const r = visit(child, list, index, depth);
          if (r !== null) out.push(r);
        }
        return out;
      }
      // Subtree reference: [[distance, nodeIndex]]
      if (Array.isArray(n[0]) && list) {
        const [distance, nodeIndex] = n[0];
        const refIndex = index - distance;
        if (
          Number.isInteger(refIndex) &&
          refIndex >= 0 &&
          refIndex <= index &&
          !(distance === 0 && depth > 0)
        ) {
          const nodes = this._snapshotNodes(list[refIndex]);
          if (
            Number.isInteger(nodeIndex) &&
            nodeIndex >= 0 &&
            nodeIndex < nodes.length
          ) {
            return visit(nodes[nodeIndex], list, refIndex, depth + 1);
          }
        }
      }
      return null;
    };

    const html = visit(snap.html, pos?.list, pos?.index ?? 0, 0);
    const resolved = { ...snap, html };
    this._resolved.set(snap, resolved);
    return resolved;
  }

  // Snapshot for an action at a phase: "before", "action" or "after"
  // (the three tabs of Playwright's Trace Viewer), from its main frame
  getPhaseSnapshot(action, phase) {
    const candidates =
      this._phaseSnapshots.get(`${action.callId}\n${phase}`) || [];
    const main = candidates.find((s) => s.isMainFrame) || candidates[0];
    return main ? this._resolveSnapshot(main) : null;
  }

  // Return a copy of a (resolved) snapshot with each <iframe> filled in with
  // its child frame's DOM. Playwright links them via src="/snapshot/<frameId>".
  // The child snapshot is the one for the same action and phase when present,
  // otherwise the frame's latest snapshot taken at or before the parent's.
  // The iframe's src is replaced with the child frame's URL.
  withFrames(snapshot, depth = 0) {
    if (!snapshot || !Array.isArray(snapshot.html)) return snapshot;
    const visit = (n) => {
      if (!Array.isArray(n) || typeof n[0] !== "string") return n;
      const [tag, attrs, ...children] = n;
      const match =
        tag.toUpperCase() === "IFRAME" &&
        typeof attrs?.src === "string" &&
        attrs.src.match(/^\/snapshot\/(frame@[^/?#]+)$/);
      if (match && depth < MAX_FRAME_DEPTH) {
        const child = this._childFrameSnapshot(match[1], snapshot);
        if (child) {
          const inner = this.withFrames(child, depth + 1);
          return [tag, { ...attrs, src: child.frameUrl || "" }, inner.html];
        }
      }
      const out = n.length > 1 ? [tag, attrs] : [tag];
      for (const c of children) out.push(visit(c));
      return out;
    };
    return { ...snapshot, html: visit(snapshot.html) };
  }

  _childFrameSnapshot(frameId, parent) {
    const list = this._frameSnapshots.get(frameId);
    if (!list || list.length === 0) return null;
    let raw =
      parent.callId &&
      list.find((s) => s.callId === parent.callId && s.phase === parent.phase);
    if (!raw) {
      const before = list.filter(
        (s) =>
          typeof s.timestamp === "number" && s.timestamp <= parent.timestamp,
      );
      raw = before[before.length - 1];
    }
    const resolved = this._resolveSnapshot(raw);
    return hasContent(resolved) ? resolved : null;
  }

  // The snapshot with content taken closest to `timestamp`
  getSnapshotNearTime(timestamp) {
    const distance = (s) => Math.abs(s.timestamp - timestamp);
    return this.events
      .filter((e) => e.type === "frame-snapshot" && e.snapshot?.html)
      .map((e) => this._resolveSnapshot(e.snapshot))
      .filter(hasContent)
      .reduce(
        (best, s) => (!best || distance(s) < distance(best) ? s : best),
        null,
      );
  }
}

// Most to least severe. Each level shows its own messages and everything
// more severe. Message types other than these (dir, table, trace, ...)
// count as "info"; console.assert failures count as errors.
const CONSOLE_LEVELS = ["error", "warning", "info", "debug"];

// Share of its timeout a passing action can use before it's flagged
const NEAR_TIMEOUT = 0.7;

function consoleLevel(messageType) {
  if (messageType === "assert") return "error";
  return CONSOLE_LEVELS.includes(messageType) ? messageType : "info";
}

module.exports = Object.assign(Trace, {
  setLimits,
  getLimits,
  DEFAULT_LIMITS,
  hasContent,
  CONSOLE_LEVELS,
  consoleLevel,
});
