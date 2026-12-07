// Playwright Test traces: <n>-trace.trace per browser context plus
// test.trace from the runner (see test/record-test-runner.js)
const { expect } = require("chai");
const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const AdmZip = require("adm-zip");

const ROOT = path.join(__dirname, "..");
const RUNNER = path.join(__dirname, "fixtures", "runner.zip");
const THROW = path.join(__dirname, "fixtures", "runner-throw.zip");

function cli(...args) {
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, "bin/cli.js"), ...args],
    { cwd: ROOT, encoding: "utf8" },
  );
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

function json(...args) {
  const res = cli(...args, "--format", "json");
  expect(res.code, res.stderr).to.equal(0);
  return JSON.parse(res.stdout);
}

describe("Playwright Test traces", () => {
  let show;
  before(() => {
    show = json("show", RUNNER);
  });

  it("lists browser actions, hooks, test.step blocks and assertions", () => {
    expect(show.actions.map((a) => `${a.method} ${a.target}`)).to.deep.equal([
      "hook Before Hooks",
      "hook beforeEach hook",
      "newPage ",
      `goto ${show.actions[3].target}`,
      "test.step log in",
      'fill #user = "alice"',
      "test.step submit",
      "click #go",
      'expect Expect "toBe"',
      "expect #status to.have.text",
      "hook After Hooks",
      "hook Worker Cleanup",
    ]);
    expect(show.actions[3].target).to.match(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  });

  it("puts actions inside the hooks and steps that ran them", () => {
    const where = show.actions.map((a) => [a.step_title, a.nesting_depth]);
    expect(where[2]).to.deep.equal(["beforeEach hook", 2]); // newPage
    expect(where[5]).to.deep.equal(["log in", 1]); // fill
    expect(where[6]).to.deep.equal(["submit", 1]); // the nested step
    expect(where[7]).to.deep.equal(["submit", 2]); // click
    expect(where[8]).to.deep.equal([null, 0]); // expect(n).toBe
  });

  it("gives each step its line in the spec", () => {
    const lines = show.actions.map((a) => a.source?.line ?? null);
    expect(lines.slice(4, 10)).to.deep.equal([8, 9, 10, 11, 14, 15]);
    expect(show.actions[5].source.file).to.match(/runner\.spec\.js$/);
  });

  it("shows the runner's full assertion error, first line in the table", () => {
    expect(show.result).to.equal("FAILED");
    expect(show.actions[9].status).to.equal("failed");
    expect(show.actions[9].error).to.include('Received: "Not found"');
    expect(show.errors_outside_steps).to.deep.equal([]);

    const text = cli("show", RUNNER).stdout;
    expect(text).to.match(
      /^ 10 \| ✗ .*\| expect\(locator\)\.toHaveText\(expected\) failed *$/m,
    );
    expect(text).to.match(/\| {3}test\.step +\| submit +\|/);
    expect(text).to.match(/\| {5}click +\| #go +\|/);
    expect(text).to.not.include("Received:");
  });

  it("step shows the full error, indented", () => {
    const text = cli("step", RUNNER, "10").stdout;
    expect(text).to.include(
      "Error:\n  Error: expect(locator).toHaveText(expected) failed\n",
    );
    expect(text).to.include('  Received: "Not found"');
  });

  it("finds console messages, requests, DOM and screenshots by step", () => {
    expect(cli("console", RUNNER, "--step", "8").stdout).to.include(
      "Lookup failed",
    );
    const requests = json("network", RUNNER);
    expect(requests.map((r) => [r.status, r.step])).to.deep.equal([
      [200, 4],
      [404, 8],
    ]);
    const dom = json("dom", RUNNER, "--step", "8", "--selector", "#user");
    expect(dom.elements[0].attrs.value).to.equal("alice");
    const shots = json("screenshot", RUNNER, "--step", "8", "--list");
    expect(shots.screenshots.length).to.be.greaterThan(0);
  });

  it("summary counts the runner's steps", () => {
    const summary = json("summary", RUNNER);
    expect(summary.result).to.equal("FAILED");
    expect(summary.failed_step).to.equal(10);
    expect(summary.actions.by_method).to.include({ hook: 4, "test.step": 2 });
  });

  describe("a test that fails outside any step", () => {
    it("is FAILED, with the error reported", () => {
      const out = json("show", THROW);
      expect(out.result).to.equal("FAILED");
      expect(out.actions.every((a) => a.status === "passed")).to.equal(true);
      expect(out.errors_outside_steps).to.deep.equal([
        "Error: Something broke outside any step",
      ]);
      expect(cli("show", THROW).stdout).to.include(
        "Result: FAILED\nError (not in any step): Something broke outside any step",
      );
    });

    it("summary says so", () => {
      const text = cli("summary", THROW).stdout;
      expect(text).to.include("Result:       FAILED\n");
      expect(text).to.include(
        "Error:        Something broke outside any step (not in any step)",
      );
      expect(json("summary", THROW).failed_step).to.equal(null);
    });
  });

  it("without test.trace, describes a failed expect from the call", () => {
    // The browser's own record says only "Expect failed"
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-runner-"));
    try {
      const zip = new AdmZip(RUNNER);
      zip.deleteFile("test.trace");
      const file = path.join(dir, "browser-only.zip");
      zip.writeZip(file);
      const step = json("step", file, "5");
      expect(step.method).to.equal("expect");
      expect(step.error).to.equal(
        'Expected #status to have text "Welcome", received "Not found" (timed out after 500ms)',
      );
      expect(step.error_raw).to.equal("Expect failed");
      expect(cli("show", file).stdout).to.include(
        'Expected #status to have text "Welcome"',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("puts browser times on the runner's clock", () => {
    // A browser whose monotonic clock started 10s later than the runner's
    // (e.g. one in another process) gives the same steps, requests and
    // console messages
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-runner-"));
    try {
      const zip = new AdmZip(RUNNER);
      const shift = (name, change) => {
        const lines = zip.readAsText(name).split("\n").filter(Boolean);
        const out = lines.map((line) =>
          JSON.stringify(change(JSON.parse(line))),
        );
        zip.updateFile(name, Buffer.from(out.join("\n")));
      };
      const later = (obj, key) => {
        if (typeof obj?.[key] === "number") obj[key] += 10000;
      };
      shift("1-trace.trace", (e) => {
        for (const key of [
          "monotonicTime",
          "startTime",
          "endTime",
          "time",
          "timestamp",
        ]) {
          later(e, key);
        }
        later(e.snapshot, "timestamp");
        return e;
      });
      shift("1-trace.network", (e) => {
        later(e.snapshot, "_monotonicTime");
        return e;
      });
      const file = path.join(dir, "later-clock.zip");
      zip.writeZip(file);

      // (Text, which rounds times, so float error doesn't count)
      for (const command of ["show", "network", "console"]) {
        expect(cli(command, file).stdout, command).to.equal(
          cli(command, RUNNER).stdout,
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("show --slowest", () => {
  it("lists the slowest actions, slowest first, without test steps", () => {
    const out = json("show", RUNNER, "--slowest", "3");
    expect(out.slowest).to.equal(3);
    expect(out.actions.map((a) => a.step)).to.deep.equal([10, 3, 6]);
    const durations = out.actions.map((a) => a.duration_ms);
    expect(durations).to.deep.equal([...durations].sort((a, b) => b - a));
    expect(out.actions.every((a) => a.method !== "hook")).to.equal(true);

    const text = cli("show", RUNNER, "--slowest", "3").stdout;
    // The heading sits directly above the table
    expect(text).to.include(
      "\nSlowest 3 of 6 actions (test steps left out), slowest first:\n #",
    );
    expect(text).to.match(/\| Test Step +\|/);
    expect(text).to.match(/^ 6 +\| ✓ +\| fill +\| .*\| log in +\|/m);
  });

  it("lists 10 without a number, and rejects 0", () => {
    expect(json("show", RUNNER, "--slowest").slowest).to.equal(10);
    const res = cli("show", RUNNER, "--slowest", "0");
    expect(res.code).to.equal(1);
    expect(res.stderr).to.include("--slowest must be a positive integer");
  });
});
