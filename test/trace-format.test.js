// Trace format compatibility: legacy (format v8, Playwright 1.57) and
// newer (format v10, Playwright 1.65) traces, plus DOM snapshot references.
const { expect } = require("chai");
const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const AdmZip = require("adm-zip");
const Trace = require("../lib/trace");

const ROOT = path.join(__dirname, "..");
const V10_TRACE = path.join(__dirname, "fixtures", "local-login.zip");
const V8_TRACE = path.join(__dirname, "fixtures", "github-signin.zip");

function cli(...args) {
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, "bin/cli.js"), ...args],
    {
      cwd: ROOT,
      encoding: "utf8",
    },
  );
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

function json(...args) {
  const res = cli(...args, "--format", "json");
  expect(res.code, res.stderr).to.equal(0);
  return JSON.parse(res.stdout);
}

describe("Trace format v10 (Playwright 1.65)", () => {
  // Steps: 1 newPage, 2-3 groups, 4 goto, 5 group, 6-7 fill, 8 click,
  // 9 waitForSelector, 10 failing click
  it("lists actions with nested groups and source", () => {
    const out = json("show", V10_TRACE);
    expect(out.result).to.equal("FAILED");
    expect(out.actions).to.have.length(10);
    expect(out.actions[3]).to.include({
      method: "goto",
      step_title: "Open page",
    });
    expect(out.actions[3].nesting_depth).to.equal(2);
    expect(out.actions[3].source.file).to.match(/record-local-login\.js$/);
    expect(out.actions[9].status).to.equal("failed");
  });

  it("counts screencast frames stored under screencast/", () => {
    const out = json("summary", V10_TRACE);
    expect(out.screenshots).to.be.greaterThan(0);
    const trace = new Trace(V10_TRACE).load();
    for (const s of trace.getScreenshots()) {
      expect(s.name).to.match(/^screencast\/.+\.jpeg$/);
      expect(trace.zip.getEntry(s.name)).to.be.ok;
    }
  });

  it("lists and extracts screenshots", () => {
    const list = json("screenshot", V10_TRACE, "--step", "8", "--list");
    expect(list.screenshots.length).to.be.greaterThan(0);
    const res = spawnSync(
      process.execPath,
      [
        "bin/cli.js",
        "screenshot",
        V10_TRACE,
        "--step",
        "8",
        "--index",
        "1",
        "--binary",
      ],
      { cwd: ROOT },
    );
    expect(res.status).to.equal(0);
    expect([res.stdout[0], res.stdout[1]]).to.deep.equal([0xff, 0xd8]);
  });

  it("shows the screenshot before a step", () => {
    const out = json("step", V10_TRACE, "8");
    expect(out.screenshot).to.match(/^screencast\//);
  });

  it("shows console messages", () => {
    const out = json("console", V10_TRACE, "--level", "error");
    expect(out.map((m) => m.text)).to.include("login failed: 401");
  });

  it("shows failed requests with redacted headers and response body", () => {
    const out = json("network", V10_TRACE, "--failed");
    const login = out.find((r) => r.status === 401);
    const auth = login.request_headers.find((h) =>
      /^authorization$/i.test(h.name),
    );
    expect(auth.value).to.equal("<redacted>");
    expect(login.response_body).to.equal('{"error":"bad credentials"}');
  });

  it("treats requests with no response as failed", () => {
    const out = json("network", V10_TRACE, "--failed");
    const blocked = out.find((r) => r.url.endsWith("/unreachable"));
    expect(blocked.status).to.be.at.most(0);
    expect(blocked.failure).to.match(/^net::ERR_/);
    const text = cli("network", V10_TRACE, "--failed").stdout;
    expect(text).to.match(/unreachable → ✗ net::ERR_/);
    expect(text).to.include('Response: {"error":"bad credentials"}');
  });

  for (const [flag, phase] of [
    [[], "before"],
    [["--action"], "action"],
    [["--after"], "after"],
  ]) {
    it(`finds the ${phase} DOM snapshot without fallback`, () => {
      const out = json("dom", V10_TRACE, "--step", "8", ...flag);
      expect(out.timing).to.equal(phase);
      expect(out.fallbackUsed).to.equal(false);
      expect(out.url).to.match(/^http:\/\/127\.0\.0\.1:\d+\/login$/);
    });
  }

  it("resolves snapshot references (before-click DOM has the form)", () => {
    const res = cli("dom", V10_TRACE, "--step", "8", "--interactive");
    expect(res.stdout).to.include('id="email"');
    expect(res.stdout).to.include('id="submit"');
  });

  it("shows DOM changes after an action", () => {
    const res = cli(
      "dom",
      V10_TRACE,
      "--step",
      "9",
      "--after",
      "--selector",
      "#msg",
    );
    expect(res.stdout).to.include('Text: "status 401"');
  });
});

describe("Trace format v8 (Playwright 1.57)", () => {
  it("does not count page images as screenshots", () => {
    const trace = new Trace(V8_TRACE).load();
    const shots = trace.getScreenshots();
    expect(shots.length).to.be.greaterThan(0);
    for (const s of shots)
      expect(s.name).to.match(/^resources\/page@.+\.jpeg$/);
  });

  it("uses monotonic screenshot timestamps", () => {
    const trace = new Trace(V8_TRACE).load();
    const last = trace.actions[trace.actions.length - 1];
    for (const s of trace.getScreenshots()) {
      // Monotonic ms since trace start, not epoch ms
      expect(s.timestamp).to.be.below(last.endTime + 60000);
    }
  });

  it("shows the screenshot before a step", () => {
    const out = json("step", V8_TRACE, "3");
    expect(out.screenshot).to.match(/^resources\/page@/);
  });
});

describe("DOM snapshot references", () => {
  let tmpDir;
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-format-test-"));
  });
  after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Build a minimal v10-style trace with one action and the given snapshots
  function makeTrace(name, snapshots) {
    const events = [
      { version: 10, type: "context-options", wallTime: 0, monotonicTime: 0 },
      {
        type: "before",
        callId: "c@1",
        startTime: 10,
        method: "click",
        params: {},
      },
      ...snapshots.map((s, i) => ({
        type: "frame-snapshot",
        snapshot: {
          callId: "c@1",
          frameId: "frame@1",
          pageId: "page@1",
          isMainFrame: true,
          frameUrl: "http://x/",
          timestamp: 10 + i,
          ...s,
        },
      })),
      { type: "after", callId: "c@1", endTime: 20 },
    ];
    const file = path.join(tmpDir, `${name}.zip`);
    const zip = new AdmZip();
    zip.addFile(
      "trace.trace",
      Buffer.from(events.map((e) => JSON.stringify(e)).join("\n")),
    );
    zip.writeZip(file);
    return new Trace(file).load();
  }

  const doc = ["HTML", {}, ["BODY", {}, ["BUTTON", { id: "b" }, "Go"]]];

  it("resolves a whole-document reference", () => {
    // Post-order nodes of doc: "Go", BUTTON, BODY, HTML -> HTML is index 3
    const trace = makeTrace("whole", [
      { phase: "before", html: doc },
      { phase: "after", html: [[1, 3]] },
    ]);
    const after = trace.getPhaseSnapshot(trace.actions[0], "after");
    expect(after.html).to.deep.equal(doc);
  });

  it("resolves a nested subtree reference", () => {
    const trace = makeTrace("nested", [
      { phase: "before", html: doc },
      {
        phase: "after",
        html: ["HTML", {}, ["BODY", {}, [[1, 1]], ["P", {}, "new"]]],
      },
    ]);
    const after = trace.getPhaseSnapshot(trace.actions[0], "after");
    expect(after.html).to.deep.equal([
      "HTML",
      {},
      ["BODY", {}, ["BUTTON", { id: "b" }, "Go"], ["P", {}, "new"]],
    ]);
  });

  it("drops out-of-range references instead of crashing", () => {
    const trace = makeTrace("bad-ref", [
      { phase: "before", html: ["HTML", {}, [[5, 0]], [[0, 999]], ["BODY"]] },
    ]);
    const before = trace.getPhaseSnapshot(trace.actions[0], "before");
    expect(before.html).to.deep.equal(["HTML", {}, ["BODY"]]);
  });

  it("caps expansion of references that multiply", () => {
    // Each snapshot's root holds 4 references to the previous root, so
    // full expansion would be 4^30 nodes
    const snaps = [{ phase: "before", html: ["DIV", {}, "x"] }];
    for (let i = 0; i < 30; i++) {
      snaps.push({
        phase: i === 29 ? "after" : "action",
        html: ["DIV", {}, [[1, 1]], [[1, 1]], [[1, 1]], [[1, 1]]],
      });
    }
    const trace = makeTrace("bomb", snaps);
    const started = Date.now();
    const after = trace.getPhaseSnapshot(trace.actions[0], "after");
    expect(after.html[0]).to.equal("DIV");
    expect(Date.now() - started).to.be.below(5000);
  });
});

describe("Debugging signals", () => {
  it("includes uncaught page errors in console output", () => {
    const out = json("console", V10_TRACE, "--level", "error");
    const pageError = out.find((m) => m.kind === "pageerror");
    expect(pageError.text).to.equal("Uncaught Error: boom after login");
    expect(pageError.level).to.equal("error");
  });

  it("counts page errors in summary and breakdown adds up", () => {
    const out = json("summary", V10_TRACE);
    const c = out.console;
    expect(c.page_errors).to.equal(1);
    expect(c.errors + c.warnings + c.logs + c.other).to.equal(c.total);
  });

  it("shows Playwright's call log for a step", () => {
    const out = json("step", V10_TRACE, "10");
    expect(out.call_log.join("\n")).to.include("waiting for locator");
    const text = cli("step", V10_TRACE, "10").stdout;
    expect(text).to.include("Call Log:");
    expect(text).to.include("waiting for locator('button#does-not-exist')");
  });

  it("shows live form state and redacts passwords", () => {
    const text = cli("dom", V10_TRACE, "--step", "9", "--after").stdout;
    expect(text).to.include('id="email" value="a@b.c"');
    expect(text).to.match(/id="password" type="password" value="<redacted>"/);
    expect(text).to.match(/id="remember" type="checkbox"[^>]* checked/);
    // The real password never appears, in any mode
    for (const args of [[], ["--raw"], ["--format", "json"]]) {
      const res = cli("dom", V10_TRACE, "--step", "9", "--after", ...args);
      expect(res.stdout).to.not.include('"pw"');
      expect(res.stdout).to.not.include('value="pw"');
      expect(res.stdout).to.not.include("__playwright_value_");
    }
  });

  it("lists links but not hidden inputs as interactive", () => {
    const text = cli("dom", V10_TRACE, "--step", "9", "--interactive").stdout;
    expect(text).to.include('<a href="/help">');
    expect(text).to.not.include("csrf");
  });
});

describe("Corrupt traces", () => {
  let tmpDir;
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-corrupt-test-"));
  });
  after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  function zipWith(name, traceText) {
    const file = path.join(tmpDir, `${name}.zip`);
    const zip = new AdmZip();
    zip.addFile("trace.trace", Buffer.from(traceText));
    zip.writeZip(file);
    return file;
  }

  it("fails with exit 2 when nothing parses", () => {
    const res = cli("summary", zipWith("garbage", "{not json\nalso not\n"));
    expect(res.code).to.equal(2);
    expect(res.stderr).to.include("corrupt");
  });

  it("fails with exit 2 for JSON that is not a Playwright trace", () => {
    const res = cli("show", zipWith("other", '{"hello":"world"}\n'));
    expect(res.code).to.equal(2);
    expect(res.stderr).to.include("no context-options event");
  });

  it("loads a truncated trace with a single warning", () => {
    const text = new AdmZip(V10_TRACE).readAsText("trace.trace");
    const cut = text.slice(0, Math.floor(text.length * 0.6));
    const res = cli("summary", zipWith("truncated", cut));
    expect(res.code).to.equal(0);
    expect(
      res.stderr.match(/Warning: skipped \d+ unparseable/g),
    ).to.have.length(1);
  });
});
