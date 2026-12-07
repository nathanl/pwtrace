const fs = require("fs");
const path = require("path");
const Trace = require("../trace");
const { printJson } = require("../format");
const { UsageError, TraceError, parsePositiveInt } = require("../errors");

const MAX_SCREENSHOT_BYTES = 25 * 1024 * 1024;

const FS_REASONS = {
  EACCES: "permission denied",
  EPERM: "permission denied",
  EEXIST: "a file with that name is in the way",
  ENOTDIR: "a file with that name is in the way",
  EROFS: "read-only file system",
  ENOSPC: "no space left on device",
};

// A readable reason for a failed file system call
const fsReason = (err) => FS_REASONS[err.code] || err.message;

// "12.3" (text); JSON gives it as a number
const kilobytes = (data) => (data.length / 1024).toFixed(1);

// The directory to save into, created if needed. --output comes from the
// user, so any path is allowed; the file name is built from validated
// numbers, so nothing from the trace decides where files go.
function outputDirectory(dir) {
  const resolved = path.resolve(dir);
  try {
    fs.mkdirSync(resolved, { recursive: true });
  } catch (err) {
    throw new UsageError(
      `Cannot create output directory ${resolved}: ${fsReason(err)}`,
    );
  }
  if (!fs.statSync(resolved).isDirectory()) {
    throw new UsageError(`Output path is not a directory: ${resolved}`);
  }
  return resolved;
}

// { width, height } of a JPEG or PNG, or null
function getImageDimensions(buffer) {
  if (!buffer || buffer.length < 24) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    // JPEG: walk the segments to a start-of-frame (SOF0-SOF3) marker
    let offset = 2;
    while (offset < buffer.length - 8) {
      if (buffer[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker >= 0xc0 && marker <= 0xc3) {
        return {
          width: buffer.readUInt16BE(offset + 7),
          height: buffer.readUInt16BE(offset + 5),
        };
      }
      offset += buffer.readUInt16BE(offset + 2) + 2;
    }
  }

  if (buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  return null;
}

const describeDimensions = (d) => (d ? `${d.width}x${d.height}px` : "unknown");

// When a screenshot was taken, relative to the step
function timing(info) {
  const ms = (n) => `${Math.abs(n).toFixed(2)}ms`;
  if (info.position === "before") {
    return `${ms(info.relativeToStart)} before start`;
  }
  if (info.position === "during") {
    return `${ms(info.relativeToStart)} after start, ${ms(info.relativeToEnd)} before end`;
  }
  return `${ms(info.relativeToEnd)} after end`;
}

// Indexes (into screenshots, sorted by time) of those taken during the
// step, and the nearest one before and after it
function aroundStep(screenshots, { startTime, endTime }) {
  const during = [];
  let before = null;
  let after = null;
  screenshots.forEach((s, i) => {
    if (s.timestamp < startTime) before = i;
    else if (s.timestamp <= endTime) during.push(i);
    else if (after === null) after = i;
  });
  return [before, ...during, after].filter((i) => i !== null);
}

function listScreenshots(trace, step, { format, allPages, all }) {
  const action = trace.getAction(step);
  const { screenshots, pageFiltered } = trace.getScreenshotsForAction(action, {
    allPages,
  });
  const multiTab = trace.pages.length > 1;
  const tab = trace.tabNumber(action.pageId);
  const { method, startTime, endTime, duration } = action;
  // Indexes stay those of the full list, so --index works either way
  const shown = all
    ? screenshots.map((_, i) => i)
    : aroundStep(screenshots, action);
  const timeFiltered = shown.length < screenshots.length;

  const infos = shown.map((i) => {
    const s = screenshots[i];
    const data = trace.zip.getEntry(s.name).getData();
    return {
      index: i + 1,
      tab: multiTab ? trace.tabNumber(s.pageId) : null,
      timestamp: s.timestamp,
      position:
        s.timestamp < startTime
          ? "before"
          : s.timestamp <= endTime
            ? "during"
            : "after",
      relativeToStart: s.timestamp - startTime,
      relativeToEnd: s.timestamp - endTime,
      sizeKB: parseFloat(kilobytes(data)),
      dimensions: getImageDimensions(data),
    };
  });

  if (format === "json") {
    printJson({
      step,
      method,
      startTime,
      endTime,
      duration,
      trace_start_ms: trace.startTime,
      ...(infos.length > 0 && {
        tab: multiTab ? tab : null,
        page_filtered: pageFiltered,
      }),
      time_filtered: timeFiltered,
      total: screenshots.length,
      screenshots: infos,
    });
    return;
  }

  console.log(`Step ${step}: ${method}`);
  console.log("Timing:");
  // Times from the start of the trace
  const since = (ms) => `${trace.sinceStart(ms).toFixed(2)}ms`;
  console.log(`  Start: ${since(startTime)}`);
  console.log(`  End: ${since(endTime)}`);
  console.log(`  Duration: ${duration.toFixed(2)}ms`);
  console.log();

  if (infos.length === 0) {
    console.log("No screenshots available in trace");
    return;
  }

  if (timeFiltered) {
    console.log(
      `Screenshots around this step (${infos.length} of ${screenshots.length}; --all lists every one):`,
    );
  } else {
    console.log(`Available screenshots (${infos.length} total):`);
  }
  if (pageFiltered) {
    console.log(
      `  Showing tab ${tab} only (this step's tab); use --all-pages to include other tabs`,
    );
  }
  for (const info of infos) {
    console.log(
      `  [${info.index}] at ${trace.sinceStart(info.timestamp).toFixed(1)}ms (${timing(info)}) - ${info.sizeKB}KB - ${describeDimensions(info.dimensions)}`,
    );
    const when = { before: "Before", during: "During", after: "After" };
    console.log(`      ${when[info.position]} this step`);
  }
  console.log();
  console.log("To extract a specific screenshot:");
  console.log(
    `  pwtrace screenshot <tracefile> --step ${step} --index <number>`,
  );
}

function extractScreenshot(trace, step, index, options) {
  // Same list (and so the same indexes) as --list
  const { screenshots } = trace.getScreenshotsForAction(trace.getAction(step), {
    allPages: options.allPages,
  });
  if (screenshots.length === 0) {
    throw new TraceError("No screenshots available in trace");
  }
  if (index > screenshots.length) {
    throw new UsageError(
      `Invalid index ${index}. Valid range: 1-${screenshots.length}\n` +
        `  Use --list to see available screenshots`,
    );
  }

  const entry = trace.zip.getEntry(screenshots[index - 1].name);
  if (!entry) throw new TraceError(`Screenshot not found in trace archive`);
  const data = entry.getData();
  if (data.length > MAX_SCREENSHOT_BYTES) {
    throw new TraceError("Screenshot too large (>25MB)");
  }

  const dimensions = getImageDimensions(data);
  const warn = (problem) => console.error(`Warning: ${problem}`);
  if (!dimensions) {
    warn("Could not determine image dimensions. File may be invalid.");
  } else if (dimensions.width < 10 || dimensions.height < 10) {
    warn(
      `Screenshot appears unusually small (${describeDimensions(dimensions)}). File may be invalid.`,
    );
  }
  if (data.length < 5000) {
    warn(
      `Screenshot file size is unusually small (${kilobytes(data)}KB). File may be invalid or empty.`,
    );
  }

  if (options.binary) {
    process.stdout.write(data);
    return;
  }

  // Describes the extracted screenshot in --format json
  const json = (extra) =>
    printJson({
      step,
      index,
      ...extra,
      size_kb: parseFloat(kilobytes(data)),
      width: dimensions?.width ?? null,
      height: dimensions?.height ?? null,
    });

  if (options.base64) {
    const dataUri = `data:image/jpeg;base64,${data.toString("base64")}`;
    if (options.format === "json") return json({ data_uri: dataUri });
    console.log(dataUri);
    if (dimensions) {
      console.error(`Image dimensions: ${describeDimensions(dimensions)}`);
    }
    console.error(`Image size: ${kilobytes(data)}KB`);
    return;
  }

  const dir = outputDirectory(options.output || process.cwd());
  const outputPath = path.join(dir, `step-${step}-screenshot-${index}.jpeg`);
  try {
    fs.writeFileSync(outputPath, data);
  } catch (err) {
    throw new UsageError(`Cannot write ${outputPath}: ${fsReason(err)}`);
  }

  if (options.format === "json") return json({ path: outputPath });
  const size = dimensions ? ` [${describeDimensions(dimensions)}]` : "";
  console.log(`Extracted: ${outputPath} (${kilobytes(data)}KB)${size}`);
}

function screenshotCommand(tracefile, options) {
  const { list, index, format, output, base64, binary } = options;

  // Validate arguments before reading the trace
  const step = parsePositiveInt(options.step, "--step");
  if (list && index) {
    throw new UsageError("Cannot use --list and --index together");
  }
  if (options.all && !list) {
    throw new UsageError("--all can only be used with --list");
  }
  if ((base64 || binary) && !index) {
    throw new UsageError("--base64 and --binary can only be used with --index");
  }
  if (base64 && binary) {
    throw new UsageError("--base64 and --binary are mutually exclusive");
  }
  if (binary && format === "json") {
    throw new UsageError("--binary writes image data; it can't be JSON");
  }
  if (output && (base64 || binary)) {
    throw new UsageError(
      "--output saves a file; it can't be used with --base64 or --binary",
    );
  }
  if (!list && !index) {
    throw new UsageError(
      "Must specify either --list or --index\n" +
        `  To see available screenshots: pwtrace screenshot ${tracefile} --step ${step} --list\n` +
        `  To extract a screenshot: pwtrace screenshot ${tracefile} --step ${step} --index <number>`,
    );
  }
  const indexNum = index ? parsePositiveInt(index, "--index") : null;

  const trace = new Trace(tracefile).load();
  trace.requireAction(step);
  if (list) return listScreenshots(trace, step, options);
  return extractScreenshot(trace, step, indexNum, options);
}

module.exports = screenshotCommand;
