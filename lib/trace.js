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

// Resolved at call time so env vars and CLI flags set after require() apply
function getLimits() {
  return {
    maxEntries:
      limitOverrides.maxEntries ??
      envInt("PWTRACE_MAX_ENTRIES") ??
      DEFAULT_LIMITS.maxEntries,
    maxEntrySize:
      limitOverrides.maxEntrySize ??
      envInt("PWTRACE_MAX_ENTRY_SIZE") ??
      DEFAULT_LIMITS.maxEntrySize,
    maxTotal:
      limitOverrides.maxTotal ??
      envInt("PWTRACE_MAX_TOTAL_UNCOMPRESSED") ??
      DEFAULT_LIMITS.maxTotal,
  };
}

function validateZip(zip, limits) {
  const {
    maxEntries: MAX_TOTAL_ENTRIES,
    maxEntrySize: MAX_ENTRY_SIZE,
    maxTotal: MAX_TOTAL_UNCOMPRESSED,
  } = limits;
  let total = 0;
  const entries = zip.getEntries();
  if (entries.length > MAX_TOTAL_ENTRIES) {
    throw new Error(
      `Zip too large: ${entries.length} entries (max ${MAX_TOTAL_ENTRIES})`,
    );
  }
  for (const e of entries) {
    const name = e.entryName.replace(/\\/g, "/");
    if (name.startsWith("/") || name.includes("../")) {
      throw new Error(`Unsafe zip entry path: ${e.entryName}`);
    }
    // Size checks (best-effort: adm-zip exposes header size via header.size?)
    const size =
      e.header && typeof e.header.size === "number"
        ? e.header.size
        : (e.getData && e.getData().length) || 0;
    if (size > MAX_ENTRY_SIZE) {
      throw new Error(`Zip entry too large: ${e.entryName} (${size} bytes)`);
    }
    total += size;
    if (total > MAX_TOTAL_UNCOMPRESSED) {
      throw new Error(
        `Zip uncompressed size exceeds limit (${MAX_TOTAL_UNCOMPRESSED} bytes)`,
      );
    }
  }
}

// Screencast frame files are named <pageId>-<wallTimeMs>.jpeg
function pageIdFromFrameName(name) {
  const match = String(name || "").match(/(page@[0-9a-f]+)-\d+\.jpeg$/);
  return match ? match[1] : null;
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

    this.events = [];
    this.actions = [];
    this.metadata = null;
  }

  load() {
    let traceContent;
    try {
      // readAsText returns "" (not an error) for a missing entry
      if (!this.zip.getEntry("trace.trace")) throw new Error("missing");
      traceContent = this.zip.readAsText("trace.trace");
    } catch (err) {
      throw new TraceError(
        `Invalid trace file: missing trace.trace entry. Is this a Playwright trace?`,
      );
    }

    if (!traceContent) {
      throw new TraceError(
        `Invalid trace file: trace.trace is empty. Is this a Playwright trace?`,
      );
    }

    const stats = {};
    try {
      this.events = parseTrace(traceContent, stats);
    } catch (err) {
      throw new TraceError(`Failed to parse trace: ${err.message}`);
    }

    // Every Playwright trace starts with a context-options event
    if (!this.events.some((e) => e.type === "context-options")) {
      throw new TraceError(
        stats.skipped > 0
          ? `Failed to parse trace: trace.trace is corrupt (${stats.skipped} unparseable lines)`
          : `Invalid trace file: trace.trace has no context-options event. Is this a Playwright trace?`,
      );
    }
    this.skippedLines = stats.skipped;
    if (stats.skipped > 0) {
      // A trace cut short (e.g. the test process crashed) can still be useful
      console.error(
        `Warning: skipped ${stats.skipped} unparseable line(s) in trace.trace; results may be incomplete`,
      );
    }

    this.metadata = this._extractMetadata();
    this.callStacks = this._readCallStacks();
    this.actions = this._buildActions();
    this._indexSnapshots();
    this._assignPages();
    return this;
  }

  _extractMetadata() {
    const contextEvent = this.events.find((e) => e.type === "context-options");
    return {
      browserName: contextEvent?.browserName,
      viewport: contextEvent?.options?.viewport,
      baseURL: contextEvent?.options?.baseURL,
      wallTime: contextEvent?.wallTime,
      monotonicTime: contextEvent?.monotonicTime,
    };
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
      } else if (e.type === "screencast-frame") {
        seen(e.pageId || pageIdFromFrameName(e.file || e.sha1));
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

  // Map callId -> { file, line, column } from trace.stacks, which Playwright
  // writes when tracing with `sources: true`. Format:
  //   {"files": [path, ...], "stacks": [[callId, [[fileIndex, line, column, fn], ...]], ...]}
  // Older traces use a number N for callId "call@N". The first frame is the
  // innermost user-code frame (Playwright's own frames are already removed).
  _readCallStacks() {
    const stacks = new Map();
    const entry = this.zip.getEntry("trace.stacks");
    if (!entry) return stacks;
    let data;
    try {
      data = JSON.parse(entry.getData().toString("utf8"));
    } catch (err) {
      console.error(
        "Warning: could not parse trace.stacks; source locations may be missing",
      );
      return stacks;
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
      const callId = typeof id === "number" ? `call@${id}` : String(id);
      stacks.set(callId, { file, line, column });
    }
    return stacks;
  }

  _buildActions() {
    const beforeEvents = this.events.filter((e) => e.type === "before");
    const actions = [];
    const tracingGroups = new Map();

    // Index "after" events and Playwright call-log lines by callId
    const afterById = new Map();
    const logById = new Map();
    for (const e of this.events) {
      if (e.type === "after" && !afterById.has(e.callId)) {
        afterById.set(e.callId, e);
      } else if (e.type === "log" && typeof e.message === "string") {
        if (!logById.has(e.callId)) logById.set(e.callId, []);
        logById.get(e.callId).push(e.message);
      }
    }

    for (const before of beforeEvents) {
      const after = afterById.get(before.callId);

      if (!after) continue;

      if (before.method === "tracingGroup") {
        tracingGroups.set(before.callId, {
          title: before.title || null,
          parentId: before.parentId,
          stack: before.stack || null,
        });
      }

      const getNestingDepth = (parentId) => {
        let depth = 0;
        let current = parentId;
        while (current && tracingGroups.has(current)) {
          depth++;
          current = tracingGroups.get(current).parentId;
        }
        return depth;
      };

      let stepTitle = null;
      let nestingDepth = 0;
      let sourceLocation = null;

      if (before.method === "tracingGroup") {
        stepTitle = before.title;
        nestingDepth = getNestingDepth(before.parentId);
        // Extract source location from stack
        if (before.stack && before.stack.length > 0) {
          sourceLocation = before.stack[0];
        }
      } else if (before.parentId && tracingGroups.has(before.parentId)) {
        const group = tracingGroups.get(before.parentId);
        stepTitle = group.title;
        nestingDepth = getNestingDepth(before.parentId);
        sourceLocation =
          group.stack && group.stack.length > 0 ? group.stack[0] : null;
      }

      // Prefer the call's own location: trace.stacks (recorded with
      // `sources: true`), then a stack on the event itself. The group's
      // location above is the fallback.
      const ownStack = this.callStacks.get(before.callId);
      if (ownStack) {
        sourceLocation = ownStack;
      } else if (before.stack && before.stack.length > 0) {
        sourceLocation = before.stack[0];
      }

      actions.push({
        callId: before.callId,
        method: before.method,
        title: before.title || null,
        params: before.params,
        startTime: before.startTime,
        endTime: after.endTime,
        duration: after.endTime - before.startTime,
        error: after.error,
        status: after.error ? "failed" : "passed",
        beforeSnapshot: before.beforeSnapshot,
        afterSnapshot: after.afterSnapshot,
        stepTitle: stepTitle,
        nestingDepth: nestingDepth,
        sourceLocation: sourceLocation,
        pageId: before.pageId || null,
        log: logById.get(before.callId) || [],
      });
    }

    return actions;
  }

  // Console messages plus uncaught page errors (exceptions and unhandled
  // rejections), sorted by time. Page errors have messageType "error" and
  // kind "pageerror"; their text starts with "Uncaught".
  getConsoleMessages() {
    const messages = [];
    for (const e of this.events) {
      if (e.type === "console") {
        messages.push({ ...e, kind: "console" });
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
    const i = this.actions.indexOf(action);
    const sameTab = this.pages.length > 1 && action.pageId;
    const next = this.actions
      .slice(i + 1)
      .find(
        (a) =>
          a.startTime > action.startTime &&
          (!sameTab || a.pageId === action.pageId),
      );
    const traceEnd = Math.max(...this.actions.map((a) => a.endTime));
    const end = next
      ? Math.max(action.endTime, next.startTime)
      : Math.max(action.endTime, traceEnd) + LAST_STEP_GRACE_MS;
    return { start: action.startTime, end };
  }

  // 1-based number of the step running at `time` (monotonic ms): the
  // innermost step whose time range contains it, on the same tab when the
  // trace has several tabs. Null if none.
  stepAt(time, pageId = null) {
    if (!this._stepRanges) {
      this._stepRanges = this.actions.map((a) => this.getStepTimeRange(a));
    }
    const sameTab = this.pages.length > 1 && pageId;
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

  getFailedActions() {
    return this.actions.filter((a) => a.status === "failed");
  }

  getTotalDuration() {
    // Calculate total duration as max(endTime) - min(startTime) to avoid double-counting nested actions
    if (this.actions.length === 0) return 0;
    const startTime = Math.min(...this.actions.map((a) => a.startTime));
    const endTime = Math.max(...this.actions.map((a) => a.endTime));
    return endTime - startTime;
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
  // as action startTime/endTime). Frames are listed by "screencast-frame"
  // events: older traces name the file in `sha1` under resources/, newer ones
  // (Playwright 1.6x+) give a full path in `file`, e.g. screencast/....jpeg
  getScreenshots() {
    const frames = this.events
      .filter((e) => e.type === "screencast-frame" && (e.file || e.sha1))
      .map((e) => ({
        name: e.file || `resources/${e.sha1}`,
        pageId: e.pageId || pageIdFromFrameName(e.file || e.sha1),
        timestamp: e.timestamp,
        wallTime: e.frameSwapWallTime ?? null,
        width: e.width ?? null,
        height: e.height ?? null,
      }))
      .filter(
        (s) => typeof s.timestamp === "number" && this.zip.getEntry(s.name),
      );

    if (frames.length > 0) {
      return frames.sort((a, b) => a.timestamp - b.timestamp);
    }

    // Fallback for traces without screencast-frame events: frame files are
    // named <pageId>-<wallTimeMs>.jpeg; convert wall time to monotonic
    const { wallTime, monotonicTime } = this.metadata || {};
    const canConvert =
      typeof wallTime === "number" && typeof monotonicTime === "number";
    return this.zip
      .getEntries()
      .map((entry) => entry.entryName)
      .filter((name) => /(^|\/)page@[^/]*-\d+\.jpeg$/.test(name))
      .map((name) => {
        const wall = this._extractTimestamp(name);
        return {
          name,
          pageId: pageIdFromFrameName(name),
          timestamp: canConvert ? wall - wallTime + monotonicTime : null,
          wallTime: wall,
          width: null,
          height: null,
        };
      })
      .filter((s) => s.timestamp !== null)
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

    for (const e of this.events) {
      if (e.type !== "frame-snapshot" || !e.snapshot) continue;
      const snap = e.snapshot;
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

  // Look up a snapshot by legacy name (e.g. "before@call@8")
  getSnapshot(snapshotName) {
    if (!snapshotName) return null;
    const snapshotEvent = this.events.find(
      (e) =>
        e.type === "frame-snapshot" &&
        e.snapshot?.snapshotName === snapshotName,
    );
    return this._resolveSnapshot(snapshotEvent?.snapshot);
  }

  // Snapshot for an action at a phase: "before", "action" or "after"
  // (the three tabs of Playwright's Trace Viewer). Supports both trace
  // formats: legacy snapshotName ("before@call@8", "input@call@8",
  // "after@call@8") and newer callId + phase fields (Playwright 1.6x+).
  getPhaseSnapshot(action, phase) {
    const candidates = this.events
      .filter(
        (e) =>
          e.type === "frame-snapshot" &&
          e.snapshot?.callId === action.callId &&
          e.snapshot?.phase === phase,
      )
      .map((e) => e.snapshot);
    if (candidates.length > 0) {
      const main = candidates.find((s) => s.isMainFrame) || candidates[0];
      return this._resolveSnapshot(main);
    }

    if (phase === "before") return this.getSnapshot(action.beforeSnapshot);
    if (phase === "after") return this.getSnapshot(action.afterSnapshot);
    if (phase === "action") return this.getActionSnapshot(action);
    return null;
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
      list.find(
        (s) =>
          s.callId === parent.callId &&
          (s.phase === parent.phase ||
            (s.snapshotName &&
              parent.snapshotName &&
              s.snapshotName === parent.snapshotName)),
      );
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

  getSnapshotNearTime(timestamp) {
    const snapshots = this.events
      .filter((e) => e.type === "frame-snapshot" && e.snapshot?.html)
      .map((e) => this._resolveSnapshot(e.snapshot))
      .filter((s) => hasContent(s));

    if (snapshots.length === 0) return null;

    snapshots.sort((a, b) => {
      const diffA = Math.abs(a.timestamp - timestamp);
      const diffB = Math.abs(b.timestamp - timestamp);
      return diffA - diffB;
    });

    return snapshots[0];
  }

  // Legacy-format "action" snapshot (input@call@N)
  getActionSnapshot(action) {
    const name = action.beforeSnapshot || action.afterSnapshot;
    const match = name && name.match(/@(call@\d+)$/);
    if (!match) return null;
    return this.getSnapshot(`input@${match[1]}`);
  }

  _extractTimestamp(filename) {
    const match = filename.match(/-(\d+)\.jpeg$/);
    return match ? parseInt(match[1], 10) : null;
  }
}

// Most to least severe. Each level shows its own messages and everything
// more severe. Message types other than these (dir, table, trace, ...)
// count as "info"; console.assert failures count as errors.
const CONSOLE_LEVELS = ["error", "warning", "info", "debug"];

function consoleLevel(messageType) {
  if (messageType === "error" || messageType === "assert") return "error";
  if (messageType === "warning") return "warning";
  if (messageType === "debug") return "debug";
  return "info";
}

module.exports = Trace;
module.exports.setLimits = setLimits;
module.exports.getLimits = getLimits;
module.exports.DEFAULT_LIMITS = DEFAULT_LIMITS;
module.exports.hasContent = hasContent;
module.exports.CONSOLE_LEVELS = CONSOLE_LEVELS;
module.exports.consoleLevel = consoleLevel;
