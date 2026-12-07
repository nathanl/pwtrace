const { expect } = require("chai");
const { execSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const AdmZip = require("adm-zip");

// Recorded by test/record-local-login.js; see README.md "Test fixtures".
// Passing, and failing at step 10
const PASSING_TRACE = path.join(__dirname, "fixtures", "local-login-pass.zip");
const FAILING_TRACE = path.join(__dirname, "fixtures", "local-login.zip");
// Current format, with nested test steps and source lines
const LOGIN_TRACE = path.join(__dirname, "fixtures", "local-login.zip");

function runCommand(cmd) {
  try {
    const output = execSync(cmd, {
      encoding: "utf8",
      cwd: path.join(__dirname, ".."),
    });
    return { stdout: output, stderr: "", exitCode: 0 };
  } catch (error) {
    return {
      stdout: error.stdout || "",
      stderr: error.stderr || "",
      exitCode: error.status || 1,
    };
  }
}

// FAILING_TRACE without source information: no trace.stacks, and no call
// locations in its events. Tracing groups keep their own, as some clients
// record only those.
let NO_SOURCE_TRACE;
let noSourceDir;
before(() => {
  noSourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-nosource-"));
  NO_SOURCE_TRACE = path.join(noSourceDir, "no-source.zip");
  const zip = new AdmZip(FAILING_TRACE);
  zip.deleteFile("trace.stacks");
  const events = zip
    .readAsText("trace.trace")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const event = JSON.parse(line);
      if (event.method !== "tracingGroup") delete event.stack;
      return JSON.stringify(event);
    });
  zip.updateFile("trace.trace", Buffer.from(events.join("\n")));
  zip.writeZip(NO_SOURCE_TRACE);
});
after(() => fs.rmSync(noSourceDir, { recursive: true, force: true }));

describe("CLI Commands", () => {
  describe("show", () => {
    it("should show overview of passing trace", () => {
      const result = runCommand(`node bin/cli.js show ${PASSING_TRACE}`);

      expect(result.stdout).to.include("Duration:");
      expect(result.stdout).to.include("Actions: 9");
      expect(result.stdout).to.include("Result: PASSED");
      expect(result.stdout).to.include("✓");
      expect(result.stdout).to.include("|");
    });

    it("should show overview of failing trace", () => {
      const result = runCommand(`node bin/cli.js show ${FAILING_TRACE}`);

      expect(result.stdout).to.include("Result: FAILED");
      expect(result.stdout).to.include("✗");
      expect(result.stdout).to.include("|");
      expect(result.stdout).to.include("Timeout");
    });

    it("should show table with pipe separators", () => {
      const result = runCommand(`node bin/cli.js show ${PASSING_TRACE}`);

      expect(result.stdout).to.include("Status");
      expect(result.stdout).to.include("Action");
      expect(result.stdout).to.include("Target");
      expect(result.stdout).to.include("Duration");
      // Nothing failed, so there's no Error column
      expect(result.stdout).to.not.include("Error");
      expect(result.stdout).to.match(/\d+ \| [✓✗]/);
      expect(
        runCommand(`node bin/cli.js show ${FAILING_TRACE}`).stdout,
      ).to.match(/\| Error\n/);
    });

    it("should output JSON with --format json", () => {
      const result = runCommand(
        `node bin/cli.js show ${PASSING_TRACE} --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const json = JSON.parse(result.stdout);
      expect(json).to.have.property("duration_ms");
      expect(json).to.have.property("result");
      expect(json).to.have.property("actions");
      expect(json.actions).to.be.an("array");
      expect(json.result).to.equal("PASSED");
    });

    it("shows groups by title, with their actions indented under them", () => {
      const result = runCommand(`node bin/cli.js show ${LOGIN_TRACE}`);

      expect(result.stdout).to.not.include("Test Step");
      expect(result.stdout).to.match(/\| group +\| Login flow +\|/);
      expect(result.stdout).to.match(/\| {3}group +\| Submit credentials +\|/);
      expect(result.stdout).to.match(/\| {5}fill +\| #email = "a@b.c" +\|/);
      // A group's title appears only on its own row
      expect(result.stdout.match(/Submit credentials/g)).to.have.length(1);
    });

    it("should include nesting depth in JSON output", () => {
      const result = runCommand(
        `node bin/cli.js show ${LOGIN_TRACE} --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const json = JSON.parse(result.stdout);

      const nestedGroupAction = json.actions.find(
        (a) =>
          a.step_title &&
          a.step_title === "Submit credentials" &&
          a.nesting_depth === 1,
      );
      expect(nestedGroupAction).to.exist;
      expect(nestedGroupAction.nesting_depth).to.equal(1);

      const childOfNestedGroup = json.actions.find(
        (a) => a.step_title === "Submit credentials" && a.nesting_depth === 2,
      );
      expect(childOfNestedGroup).to.exist;
      expect(childOfNestedGroup.nesting_depth).to.equal(2);
    });

    it("should show Source column in table output", () => {
      const result = runCommand(`node bin/cli.js show ${LOGIN_TRACE}`);

      expect(result.stdout).to.include("Source");
      expect(result.stdout).to.include("record-local-login.js:84");
      expect(result.stdout).to.include("record-local-login.js:91");
      expect(result.stdout).to.include("record-local-login.js:97");
    });

    it("shows — for no source, and marks a group's line used for a call", () => {
      const result = runCommand(`node bin/cli.js show ${NO_SOURCE_TRACE}`);

      expect(result.stdout).to.include("Source");
      expect(result.stdout).to.match(/^ 1 +\|.*\| — +(\||$)/m);
      expect(result.stdout).to.match(
        /^ 6 +\|.*\| record-local-login\.js:90\* +(\||$)/m,
      );
      expect(result.stdout).to.include(
        "\n* The line of the test step the call is in: the trace has none for the call itself.\n",
      );
      const json = JSON.parse(
        runCommand(`node bin/cli.js show ${NO_SOURCE_TRACE} --format json`)
          .stdout,
      );
      expect(json.actions[5].source_from_group).to.equal(true);
      expect(json.actions[4].source_from_group).to.equal(false);
    });

    it("should include source in JSON output when available", () => {
      const result = runCommand(
        `node bin/cli.js show ${LOGIN_TRACE} --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const json = JSON.parse(result.stdout);

      const actionWithSource = json.actions.find((a) => a.source !== null);
      expect(actionWithSource).to.exist;
      expect(actionWithSource.source).to.have.property("file");
      expect(actionWithSource.source).to.have.property("line");
      expect(actionWithSource.source).to.have.property("column");
      expect(actionWithSource.source.file).to.include("record-local-login.js");
      expect(actionWithSource.source.line).to.equal(84);
    });

    it("should have null source in JSON output when not available", () => {
      const result = runCommand(
        `node bin/cli.js show ${NO_SOURCE_TRACE} --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const json = JSON.parse(result.stdout);

      // Only groups record a line; calls outside them have none
      for (const step of [1, 10]) {
        expect(json.actions[step - 1]).to.have.property("source");
        expect(json.actions[step - 1].source).to.be.null;
      }
    });
  });

  describe("summary", () => {
    it("should show trace summary", () => {
      const result = runCommand(`node bin/cli.js summary ${PASSING_TRACE}`);

      expect(result.stdout).to.include("Trace Summary");
      expect(result.stdout).to.include("Duration:");
      expect(result.stdout).to.include("Actions:");
      expect(result.stdout).to.include("PASSED");
    });

    it("should show failed result in summary", () => {
      const result = runCommand(`node bin/cli.js summary ${FAILING_TRACE}`);

      expect(result.stdout).to.include("FAILED");
    });
  });

  describe("step", () => {
    it("should show details for specific step", () => {
      const result = runCommand(`node bin/cli.js step ${PASSING_TRACE} 4`);

      expect(result.stdout).to.include("Step 4");
      expect(result.stdout).to.include("goto");
      expect(result.stdout).to.include("PASSED");
    });

    it("should show error details for failed step", () => {
      const result = runCommand(`node bin/cli.js step ${FAILING_TRACE} 10`);

      expect(result.stdout).to.include("Step 10");
      expect(result.stdout).to.include("FAILED");
      expect(result.stdout).to.include("Error:");
      expect(result.stdout).to.include("Timeout");
    });

    it("should handle invalid step number", () => {
      const result = runCommand(`node bin/cli.js step ${PASSING_TRACE} 999`);

      const output = result.stdout + result.stderr;
      expect(output).to.include("not found");
    });

    it("should output JSON with --format json", () => {
      const result = runCommand(
        `node bin/cli.js step ${PASSING_TRACE} 2 --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const json = JSON.parse(result.stdout);
      expect(json).to.have.property("step");
      expect(json).to.have.property("method");
      expect(json).to.have.property("status");
      expect(json).to.have.property("duration_ms");
      expect(json.step).to.equal(2);
    });

    it("should show source location in text output when available", () => {
      const result = runCommand(`node bin/cli.js step ${LOGIN_TRACE} 10`);

      expect(result.stdout).to.include("Source:");
      expect(result.stdout).to.match(/Source:.*record-local-login\.js:97/);
    });

    it("says when the source isn't recorded, or is the group's line", () => {
      const none = runCommand(`node bin/cli.js step ${NO_SOURCE_TRACE} 1`);
      expect(none.stdout).to.include("Source: not recorded in the trace");
      const group = runCommand(`node bin/cli.js step ${NO_SOURCE_TRACE} 6`);
      expect(group.stdout).to.match(
        /Source: .*record-local-login\.js:90 \(the line of the test step it's in: the trace has none for the call itself\)/,
      );
    });

    it("should include source in JSON output when available", () => {
      const result = runCommand(
        `node bin/cli.js step ${LOGIN_TRACE} 2 --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const json = JSON.parse(result.stdout);
      expect(json).to.have.property("source");
      expect(json.source).to.not.be.null;
      expect(json.source).to.have.property("file");
      expect(json.source).to.have.property("line");
      expect(json.source).to.have.property("column");
      expect(json.source.file).to.include("record-local-login.js");
      expect(json.source.line).to.equal(86);
    });

    it("should have null source in JSON output when not available", () => {
      const result = runCommand(
        `node bin/cli.js step ${NO_SOURCE_TRACE} 1 --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const json = JSON.parse(result.stdout);
      expect(json).to.have.property("source");
      expect(json.source).to.be.null;
      expect(json.source_from_group).to.equal(false);
    });
  });

  describe("console", () => {
    it("should show console output", () => {
      const result = runCommand(`node bin/cli.js console ${PASSING_TRACE}`);

      expect(result.exitCode).to.equal(0);
    });

    it("should filter by error level", () => {
      const result = runCommand(
        `node bin/cli.js console ${PASSING_TRACE} --level error`,
      );

      expect(result.exitCode).to.equal(0);
    });

    it("should filter by step", () => {
      const result = runCommand(
        `node bin/cli.js console ${PASSING_TRACE} --step 2`,
      );

      expect(result.exitCode).to.equal(0);
    });
  });

  describe("dom", () => {
    it("should show DOM at specific step", () => {
      const result = runCommand(
        `node bin/cli.js dom ${PASSING_TRACE} --step 2`,
      );

      expect(result.stdout).to.include("<");
      expect(result.stdout).to.include(">");
    });

    it("should show DOM with --action flag", () => {
      const result = runCommand(
        `node bin/cli.js dom ${PASSING_TRACE} --step 8 --action`,
      );

      expect(result.exitCode).to.equal(0);
      expect(result.stdout).to.include("DOM at step 8 (action)");
      expect(result.stdout).to.include("<");
    });

    it("should show DOM with --after flag", () => {
      const result = runCommand(
        `node bin/cli.js dom ${PASSING_TRACE} --step 3 --after`,
      );

      expect(result.exitCode).to.equal(0);
      expect(result.stdout).to.include("DOM at step 3 (after)");
      expect(result.stdout).to.include("<");
    });

    it("should error when --action and --after are both used", () => {
      const result = runCommand(
        `node bin/cli.js dom ${PASSING_TRACE} --step 3 --action --after`,
      );

      expect(result.exitCode).to.not.equal(0);
      expect(result.stderr).to.include("mutually exclusive");
    });

    it("should show fallback warning when snapshot is empty", () => {
      const result = runCommand(
        `node bin/cli.js dom ${PASSING_TRACE} --step 3`,
      );

      expect(result.exitCode).to.equal(0);
      // Step 3 has empty before@ snapshot, should fallback to action@
      if (result.stdout.includes("Note:")) {
        expect(result.stdout).to.include("snapshot was empty");
      }
    });

    it("should include fallback info in JSON output", () => {
      const result = runCommand(
        `node bin/cli.js dom ${PASSING_TRACE} --step 3 --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const output = JSON.parse(result.stdout);
      expect(output).to.have.property("timing");
      expect(output).to.have.property("fallbackUsed");
      if (output.fallbackUsed) {
        expect(output).to.have.property("fallbackType");
      }
    });

    it("should filter interactive elements", () => {
      const result = runCommand(
        `node bin/cli.js dom ${PASSING_TRACE} --step 3 --interactive`,
      );

      expect(result.exitCode).to.equal(0);
      if (result.stdout.includes("Found")) {
        expect(result.stdout).to.include("Element");
        expect(result.stdout).to.include("Tag:");
      }
    });

    it("should filter by selector", () => {
      const result = runCommand(
        `node bin/cli.js dom ${PASSING_TRACE} --step 2 --selector button`,
      );

      expect(result.exitCode).to.equal(0);
      if (result.stdout.includes("Found")) {
        expect(result.stdout).to.include("Element");
        expect(result.stdout).to.include("Tag:");
      }
    });

    it("should require --step option", () => {
      const result = runCommand(`node bin/cli.js dom ${PASSING_TRACE}`);

      expect(result.exitCode).to.not.equal(0);
    });
  });

  describe("screenshot", () => {
    const outputDir = path.join(__dirname, "tmp");
    const SCREENSHOT_TRACE = LOGIN_TRACE;

    beforeEach(() => {
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }
    });

    afterEach(() => {
      if (fs.existsSync(outputDir)) {
        fs.rmSync(outputDir, { recursive: true });
      }
    });

    it("should list screenshots for a step", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 2 --list`,
      );

      expect(result.exitCode).to.equal(0);
      expect(result.stdout).to.include("Step 2:");
      expect(result.stdout).to.include("Timing:");
      expect(result.stdout).to.include("Available screenshots");
      expect(result.stdout).to.include("[1]");
      expect(result.stdout).to.include("To extract a specific screenshot:");
    });

    it("should list screenshots in JSON format", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 2 --list --format json`,
      );

      expect(result.exitCode).to.equal(0);
      const json = JSON.parse(result.stdout);
      expect(json).to.have.property("step");
      expect(json).to.have.property("method");
      expect(json).to.have.property("startTime");
      expect(json).to.have.property("endTime");
      expect(json).to.have.property("duration");
      expect(json).to.have.property("screenshots");
      expect(json.screenshots).to.be.an("array");
      expect(json.step).to.equal(2);

      // Check screenshot object structure
      if (json.screenshots.length > 0) {
        const screenshot = json.screenshots[0];
        expect(screenshot).to.have.property("index");
        expect(screenshot).to.have.property("timestamp");
        expect(screenshot).to.have.property("position");
        expect(screenshot).to.have.property("relativeToStart");
        expect(screenshot).to.have.property("relativeToEnd");
        expect(screenshot).to.have.property("sizeKB");
        expect(screenshot).to.have.property("dimensions");
        expect(screenshot.position).to.be.oneOf(["before", "during", "after"]);
      }
    });

    it("should extract screenshot by step and index", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 2 --index 2 --output ${outputDir}`,
      );

      expect(result.exitCode).to.equal(0);
      expect(result.stdout).to.include("Extracted:");
      expect(result.stdout).to.include("step-2-screenshot-2.jpeg");

      const screenshotPath = path.join(outputDir, "step-2-screenshot-2.jpeg");
      expect(fs.existsSync(screenshotPath)).to.be.true;
    });

    it("should require --step option", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --list`,
      );

      expect(result.exitCode).to.not.equal(0);
      expect(result.stderr).to.include(
        "required option '--step <number>' not specified",
      );
    });

    it("should require either --list or --index", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 2`,
      );

      expect(result.exitCode).to.not.equal(0);
      expect(result.stderr).to.include("Must specify either --list or --index");
    });

    it("should not allow both --list and --index", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 2 --list --index 1`,
      );

      expect(result.exitCode).to.not.equal(0);
      expect(result.stderr).to.include(
        "Cannot use --list and --index together",
      );
    });

    it("should validate index range", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 2 --index 999`,
      );

      expect(result.exitCode).to.not.equal(0);
      expect(result.stderr).to.include("Invalid index");
      expect(result.stderr).to.include("Valid range:");
    });

    it("should require --index for --base64", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 2 --base64`,
      );

      expect(result.exitCode).to.not.equal(0);
      expect(result.stderr).to.include(
        "--base64 and --binary can only be used with --index",
      );
    });

    it("should output base64 data URI with --base64 flag", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 2 --index 2 --base64 2>&1`,
      );

      expect(result.exitCode).to.equal(0);
      const lines = result.stdout.split("\n");
      expect(lines[0]).to.match(/^data:image\/jpeg;base64,/);
      expect(result.stdout).to.include("Image dimensions:");
      expect(result.stdout).to.include("Image size:");
    });

    it("should handle invalid step number", () => {
      const result = runCommand(
        `node bin/cli.js screenshot ${SCREENSHOT_TRACE} --step 999 --list`,
      );

      expect(result.exitCode).to.not.equal(0);
      expect(result.stderr).to.include("not found");
    });
  });

  describe("network", () => {
    it("should list network requests", () => {
      const result = runCommand(`node bin/cli.js network ${PASSING_TRACE}`);

      expect(result.stdout).to.include("Method");
      expect(result.stdout).to.include("URL");
      expect(result.stdout).to.include("Status");
      expect(result.stdout).to.include("Duration");
    });

    it("should filter failed requests", () => {
      const result = runCommand(
        `node bin/cli.js network ${PASSING_TRACE} --failed`,
      );

      expect(result.exitCode).to.equal(0);
    });
  });
});
