const { expect } = require("chai");
const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const ROOT = path.join(__dirname, "..");
const FIXTURES = path.join(__dirname, "fixtures");

function cli(...args) {
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, "bin/cli.js"), ...args],
    { cwd: ROOT, encoding: "utf8" },
  );
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

describe("triage", () => {
  let dir;
  before(() => {
    // A folder of traces, one in a subfolder, and one that isn't a zip
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-triage-"));
    fs.mkdirSync(path.join(dir, "retry"));
    fs.copyFileSync(
      path.join(FIXTURES, "local-login-pass.zip"),
      path.join(dir, "pass.zip"),
    );
    fs.copyFileSync(
      path.join(FIXTURES, "runner.zip"),
      path.join(dir, "retry", "runner.zip"),
    );
    fs.writeFileSync(path.join(dir, "broken.zip"), "not a zip");
    fs.writeFileSync(path.join(dir, "notes.txt"), "ignored");
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("lists every trace in a folder, worst first", () => {
    const res = cli("triage", dir, "--wide");
    expect(res.code).to.equal(0);
    expect(res.stdout).to.include(
      "3 traces: 1 failed, 1 unreadable, 1 passed (0 with recovered errors)",
    );
    expect(res.stdout).to.include(`In ${dir}:`);
    const rows = res.stdout
      .split("\n")
      .filter((line) => /\.zip/.test(line))
      .map((line) => line.split("|").map((cell) => cell.trim()));
    expect(rows.map((r) => [r[0], r[1]])).to.deep.equal([
      ["broken.zip", "UNREADABLE"],
      [path.join("retry", "runner.zip"), "FAILED"],
      ["pass.zip", "PASSED"],
    ]);
    // Failed at step 10, with the first line of its error
    expect(rows[1][3]).to.equal("10");
    expect(rows[1][7]).to.equal("expect(locator).toHaveText(expected) failed");
  });

  it("--failed leaves out passing traces", () => {
    const text = cli("triage", dir, "--failed").stdout;
    expect(text).to.include("runner.zip");
    expect(text).not.to.include("pass.zip |");
  });

  it("JSON has totals and a record per trace", () => {
    const out = JSON.parse(cli("triage", dir, "--format", "json").stdout);
    expect(out.totals).to.deep.equal({
      traces: 3,
      failed: 1,
      unreadable: 1,
      passed: 1,
      passed_with_recovered_errors: 0,
      near_timeouts: 0,
      console_errors: 2,
    });
    const runner = out.traces.find((t) => t.file.endsWith("runner.zip"));
    expect(runner).to.include({
      result: "FAILED",
      failed_step: 10,
      recovered_errors: 0,
    });
    expect(runner.console_errors).to.be.greaterThan(0);
    const broken = out.traces.find((t) => t.file.endsWith("broken.zip"));
    expect(broken.result).to.equal("UNREADABLE");
    expect(broken.error).to.include("Failed to read zip file");
  });

  it("takes files as well as folders", () => {
    const out = JSON.parse(
      cli(
        "triage",
        path.join(FIXTURES, "runner.zip"),
        path.join(FIXTURES, "local-login-pass.zip"),
        "--format",
        "json",
      ).stdout,
    );
    expect(out.totals.traces).to.equal(2);
  });

  it("exits 1 for a missing path or a folder with no traces", () => {
    const missing = cli("triage", path.join(dir, "nope"));
    expect(missing.code).to.equal(1);
    expect(missing.stderr).to.include("No such file or directory");
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-empty-"));
    const none = cli("triage", empty);
    fs.rmSync(empty, { recursive: true, force: true });
    expect(none.code).to.equal(1);
    expect(none.stderr).to.include("No trace files (.zip) found");
  });
});
