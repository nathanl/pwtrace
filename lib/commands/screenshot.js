const fs = require("fs");
const path = require("path");
const Trace = require("../trace");
const { UsageError, TraceError, parsePositiveInt } = require("../errors");

// A readable reason for a failed file system call
function fsReason(err) {
  const reasons = {
    EACCES: "permission denied",
    EPERM: "permission denied",
    EEXIST: "a file with that name is in the way",
    ENOTDIR: "a file with that name is in the way",
    EROFS: "read-only file system",
    ENOSPC: "no space left on device",
  };
  return reasons[err.code] || err.message;
}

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

function getImageDimensions(buffer) {
  if (!buffer || buffer.length < 24) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset < buffer.length - 8) {
      if (buffer[offset] === 0xff) {
        const marker = buffer[offset + 1];
        if (marker >= 0xc0 && marker <= 0xc3) {
          const height = buffer.readUInt16BE(offset + 5);
          const width = buffer.readUInt16BE(offset + 7);
          return { width, height };
        }
        const segmentLength = buffer.readUInt16BE(offset + 2);
        offset += segmentLength + 2;
      } else {
        offset++;
      }
    }
  }

  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    return { width, height };
  }

  return null;
}

function determinePosition(timestamp, startTime, endTime) {
  if (timestamp < startTime) return "before";
  if (timestamp <= endTime) return "during";
  return "after";
}

function listScreenshotsForStep(trace, stepNum, format, allPages) {
  const action = trace.getAction(stepNum);
  const { screenshots, pageFiltered } = trace.getScreenshotsForAction(action, {
    allPages,
  });
  const tab = trace.tabNumber(action.pageId);

  if (screenshots.length === 0) {
    if (format === "json") {
      console.log(
        JSON.stringify(
          {
            step: stepNum,
            method: action.method,
            startTime: action.startTime,
            endTime: action.endTime,
            duration: action.duration,
            screenshots: [],
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`Step ${stepNum}: ${action.method}`);
      console.log("Timing:");
      console.log(`  Start: ${action.startTime.toFixed(2)}ms`);
      console.log(`  End: ${action.endTime.toFixed(2)}ms`);
      console.log(`  Duration: ${action.duration.toFixed(2)}ms`);
      console.log();
      console.log("No screenshots available in trace");
    }
    return;
  }

  // Calculate info for each screenshot
  const screenshotInfo = screenshots.map((s, idx) => {
    // Screenshot timestamps are monotonic, like action start/end times
    const relTime = s.timestamp;
    const relToStart = relTime - action.startTime;
    const relToEnd = relTime - action.endTime;
    const position = determinePosition(
      relTime,
      action.startTime,
      action.endTime,
    );

    const entry = trace.zip.getEntry(s.name);
    const data = entry.getData();
    const dimensions = getImageDimensions(data);

    return {
      index: idx + 1,
      tab: trace.pages.length > 1 ? trace.tabNumber(s.pageId) : null,
      timestamp: relTime,
      position,
      relativeToStart: relToStart,
      relativeToEnd: relToEnd,
      sizeKB: parseFloat((data.length / 1024).toFixed(1)),
      dimensions,
    };
  });

  if (format === "json") {
    console.log(
      JSON.stringify(
        {
          step: stepNum,
          method: action.method,
          startTime: action.startTime,
          endTime: action.endTime,
          duration: action.duration,
          tab: trace.pages.length > 1 ? tab : null,
          page_filtered: pageFiltered,
          screenshots: screenshotInfo,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`Step ${stepNum}: ${action.method}`);
    console.log("Timing:");
    console.log(`  Start: ${action.startTime.toFixed(2)}ms`);
    console.log(`  End: ${action.endTime.toFixed(2)}ms`);
    console.log(`  Duration: ${action.duration.toFixed(2)}ms`);
    console.log();
    console.log(`Available screenshots (${screenshots.length} total):`);
    if (pageFiltered) {
      console.log(
        `  Showing tab ${tab} only (this step's tab); use --all-pages to include other tabs`,
      );
    }

    for (const info of screenshotInfo) {
      const dimStr = info.dimensions
        ? `${info.dimensions.width}x${info.dimensions.height}px`
        : "unknown";

      let timingStr = "";
      if (info.position === "before") {
        timingStr = `${Math.abs(info.relativeToStart).toFixed(2)}ms before start`;
      } else if (info.position === "during") {
        timingStr = `${info.relativeToStart.toFixed(2)}ms after start, ${Math.abs(info.relativeToEnd).toFixed(2)}ms before end`;
      } else {
        timingStr = `${info.relativeToEnd.toFixed(2)}ms after end`;
      }

      console.log(
        `  [${info.index}] at ${info.timestamp.toFixed(1)}ms (${timingStr}) - ${info.sizeKB}KB - ${dimStr}`,
      );

      const positionLabel =
        info.position === "before"
          ? "Before this step"
          : info.position === "during"
            ? "During this step"
            : "After this step";
      console.log(`      ${positionLabel}`);
    }

    console.log();
    console.log("To extract a specific screenshot:");
    console.log(
      `  pwtrace screenshot <tracefile> --step ${stepNum} --index <number>`,
    );
  }
}

function extractScreenshotByIndex(trace, stepNum, index, options) {
  // Same list (and so the same indexes) as --list
  const { screenshots } = trace.getScreenshotsForAction(
    trace.getAction(stepNum),
    { allPages: options.allPages },
  );

  if (screenshots.length === 0) {
    throw new TraceError("No screenshots available in trace");
  }

  if (index > screenshots.length) {
    throw new UsageError(
      `Invalid index ${index}. Valid range: 1-${screenshots.length}\n` +
        `  Use --list to see available screenshots`,
    );
  }

  const selected = screenshots[index - 1];
  const entry = trace.zip.getEntry(selected.name);
  if (!entry) {
    throw new TraceError(`Screenshot not found in trace archive`);
  }

  const data = entry.getData();
  if (data.length > 25 * 1024 * 1024) {
    throw new TraceError("Screenshot too large (>25MB)");
  }

  const dimensions = getImageDimensions(data);

  if (!dimensions) {
    console.error(
      `Warning: Could not determine image dimensions. File may be invalid.`,
    );
  } else if (dimensions.width < 10 || dimensions.height < 10) {
    console.error(
      `Warning: Screenshot appears unusually small (${dimensions.width}x${dimensions.height}px). File may be invalid.`,
    );
  }

  if (data.length < 5000) {
    console.error(
      `Warning: Screenshot file size is unusually small (${(data.length / 1024).toFixed(1)}KB). File may be invalid or empty.`,
    );
  }

  // Binary output
  if (options.binary) {
    process.stdout.write(data);
    return;
  }

  // Describes the extracted screenshot in --format json
  const info = (extra) =>
    JSON.stringify(
      {
        step: stepNum,
        index,
        ...extra,
        size_kb: parseFloat((data.length / 1024).toFixed(1)),
        width: dimensions?.width ?? null,
        height: dimensions?.height ?? null,
      },
      null,
      2,
    );

  // Base64 output
  if (options.base64) {
    const base64Data = data.toString("base64");
    const mimeType = "image/jpeg";
    const dataUri = `data:${mimeType};base64,${base64Data}`;

    if (options.format === "json") {
      console.log(info({ data_uri: dataUri }));
      return;
    }

    console.log(dataUri);

    if (dimensions) {
      console.error(
        `Image dimensions: ${dimensions.width}x${dimensions.height}px`,
      );
    }
    console.error(`Image size: ${(data.length / 1024).toFixed(1)}KB`);
    return;
  }

  // File output
  const outputDir = outputDirectory(options.output || process.cwd());
  const filename = `step-${stepNum}-screenshot-${index}.jpeg`;
  const outputPath = path.join(outputDir, filename);

  try {
    fs.writeFileSync(outputPath, data);
  } catch (err) {
    throw new UsageError(`Cannot write ${outputPath}: ${fsReason(err)}`);
  }

  if (options.format === "json") {
    console.log(info({ path: outputPath }));
    return;
  }

  const stats = fs.statSync(outputPath);
  const kb = (stats.size / 1024).toFixed(1);

  let output_str = `Extracted: ${outputPath} (${kb}KB)`;
  if (dimensions) {
    output_str += ` [${dimensions.width}x${dimensions.height}px]`;
  }

  console.log(output_str);
}

function screenshotCommand(tracefile, options) {
  const { step, list, index, format, output, base64, binary, allPages } =
    options;

  // Validate arguments before reading the trace
  const stepNum = parsePositiveInt(step, "--step");

  if (list && index) {
    throw new UsageError("Cannot use --list and --index together");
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
        `  To see available screenshots: pwtrace screenshot ${tracefile} --step ${stepNum} --list\n` +
        `  To extract a screenshot: pwtrace screenshot ${tracefile} --step ${stepNum} --index <number>`,
    );
  }

  const idx = index ? parsePositiveInt(index, "--index") : null;

  const trace = new Trace(tracefile);
  trace.load();

  trace.requireAction(stepNum);

  if (list) {
    return listScreenshotsForStep(trace, stepNum, format, allPages);
  }

  return extractScreenshotByIndex(trace, stepNum, idx, {
    output,
    base64,
    binary,
    allPages,
    format,
  });
}

module.exports = screenshotCommand;
