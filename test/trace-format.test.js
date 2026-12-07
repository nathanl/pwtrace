// Trace format v10 (Playwright 1.65.1 and later), plus DOM snapshot
// references. Older formats are rejected.
const { expect } = require("chai");
const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const AdmZip = require("adm-zip");
const Trace = require("../lib/trace");

const ROOT = path.join(__dirname, "..");
const V10_TRACE = path.join(__dirname, "fixtures", "local-login.zip");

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

  it("uses each call's own source line from trace.stacks", () => {
    const out = json("show", V10_TRACE);
    const lines = out.actions.map((a) => a.source && a.source.line);
    // newPage, 3 group calls, goto, fill, fill, click, waitForSelector, click:
    // consecutive lines of the recorder, except groupEnd() calls in between
    expect(out.actions[0].source).to.not.equal(null);
    expect(out.actions[9].source).to.not.equal(null);
    expect(new Set(lines).size).to.equal(lines.length);
    expect(lines[5] + 1).to.equal(lines[6]); // fill, fill on adjacent lines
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

describe("Older trace formats", () => {
  it("are rejected with the version pwtrace needs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-v8-"));
    try {
      const file = path.join(dir, "v8.zip");
      const zip = new AdmZip();
      const options = { version: 8, type: "context-options", wallTime: 0 };
      zip.addFile("trace.trace", Buffer.from(JSON.stringify(options)));
      zip.writeZip(file);
      const res = cli("show", file);
      expect(res.code).to.equal(2);
      expect(res.stderr).to.equal(
        "Error: Unsupported trace format v8: pwtrace reads format v10, from Playwright 1.65.1 and later\n",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
      expect(res.stdout).to.not.include("FakePassword123!");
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

describe("Multi-tab traces", () => {
  // See test/record-multi-page.js for the steps
  const MULTI = path.join(__dirname, "fixtures", "multi-page.zip");

  it("shows which tab each step ran on", () => {
    const out = json("show", MULTI);
    expect(out.actions.map((a) => a.tab)).to.deep.equal([
      null,
      1,
      1,
      1,
      null,
      2,
      2,
      2,
      1,
      1,
    ]);
    expect(cli("show", MULTI).stdout).to.match(/\| Tab \|/);
  });

  it("omits tabs for single-tab traces", () => {
    expect(cli("show", V10_TRACE).stdout).to.not.match(/\| Tab \|/);
    expect(json("show", V10_TRACE).actions[3].tab).to.equal(null);
  });

  it("step uses a screenshot from the step's own tab", () => {
    const trace = new Trace(MULTI).load();
    const tab1 = trace.getAction(10).pageId;
    const out = json("step", MULTI, "10");
    expect(out.tab).to.equal(1);
    expect(out.screenshot).to.include(tab1);
  });

  it("screenshot --list shows the step's window unless --all", () => {
    const around = json("screenshot", V10_TRACE, "--step", "8", "--list");
    const all = json("screenshot", V10_TRACE, "--step", "8", "--list", "--all");
    expect(around.time_filtered).to.equal(true);
    expect(all.time_filtered).to.equal(false);
    expect(around.total).to.equal(all.screenshots.length);
    // One before, those during, one after; indexes from the full list
    const positions = around.screenshots.map((s) => s.position);
    expect(positions[0]).to.equal("before");
    expect(positions.at(-1)).to.equal("after");
    expect(positions.filter((p) => p !== "during")).to.have.length(2);
    for (const s of around.screenshots) {
      expect(all.screenshots[s.index - 1]).to.deep.equal(s);
    }
    const text = spawnSync(
      process.execPath,
      ["bin/cli.js", "screenshot", V10_TRACE, "--step", "8", "--list"],
      { cwd: ROOT, encoding: "utf8" },
    ).stdout;
    expect(text).to.include(
      `Screenshots around this step (${around.screenshots.length} of ${all.screenshots.length}; --all lists every one):`,
    );
  });

  it("--all needs --list", () => {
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
        "--all",
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    expect(res.status).to.equal(1);
    expect(res.stderr).to.include("--all can only be used with --list");
  });

  it("screenshot --list shows only the step's tab unless --all-pages", () => {
    const own = json("screenshot", MULTI, "--step", "10", "--list");
    const all = json(
      "screenshot",
      MULTI,
      "--step",
      "10",
      "--list",
      "--all-pages",
      "--all",
    );
    expect(own.page_filtered).to.equal(true);
    expect(own.screenshots.every((s) => s.tab === 1)).to.equal(true);
    expect(all.screenshots.length).to.be.greaterThan(own.screenshots.length);
    expect(new Set(all.screenshots.map((s) => s.tab))).to.deep.equal(
      new Set([1, 2]),
    );
  });

  it("--index uses the same numbering as --list", () => {
    const own = json("screenshot", MULTI, "--step", "10", "--list");
    const last = own.screenshots.at(-1).index;
    const res = spawnSync(
      process.execPath,
      [
        "bin/cli.js",
        "screenshot",
        MULTI,
        "--step",
        "10",
        "--index",
        String(last),
        "--binary",
      ],
      { cwd: ROOT },
    );
    expect(res.status).to.equal(0);
    const trace = new Trace(MULTI).load();
    const { screenshots } = trace.getScreenshotsForAction(trace.getAction(10));
    const expected = trace.zip.getEntry(screenshots[last - 1].name).getData();
    expect(Buffer.compare(res.stdout, expected)).to.equal(0);
  });
});

describe("Console messages for a step", () => {
  const MULTI = path.join(__dirname, "fixtures", "multi-page.zip");
  const texts = (...args) => json("console", MULTI, ...args).map((m) => m.text);

  it("attributes a delayed error to the step running when it was logged", () => {
    // Step 3 clicks a button that logs an error 1.5s later, during step 4
    expect(texts("--step", "3")).to.deep.equal([]);
    expect(texts("--step", "4")).to.deep.equal(["delayed error after click"]);
    expect(texts("--step", "2")).to.deep.equal([]);
  });

  it("uses the next step on the same tab in multi-tab traces", () => {
    // Step 8 (tab 2) triggers a 500 that's logged after step 9 (tab 1) starts
    const step8 = texts("--step", "8");
    expect(step8).to.have.length(1);
    expect(step8[0]).to.include("status of 500");
    expect(texts("--step", "9")).to.deep.equal([]);
  });

  it("step shows console errors with time since the step started", () => {
    const res = cli("step", MULTI, "4");
    expect(res.stdout).to.match(
      /Console Errors \(during this step\):\n {2}\[error\] \+1\.\d\ds {2}delayed error after click/,
    );
  });
});

describe("iframes in dom", () => {
  const MULTI = path.join(__dirname, "fixtures", "multi-page.zip");

  it("shows iframe contents with the frame's URL", () => {
    const text = cli("dom", MULTI, "--step", "9").stdout;
    expect(text).to.match(
      /<iframe [^>]*src="http:\/\/127\.0\.0\.1:\d+\/frame"/,
    );
    expect(text).to.include('<p id="inframe">Inside the frame</p>');
    expect(text).to.not.include("/snapshot/frame@");
  });

  it("finds elements inside iframes with --selector and --interactive", () => {
    const after = cli(
      "dom",
      MULTI,
      "--step",
      "9",
      "--after",
      "--selector",
      "#inframe-btn",
    );
    expect(after.stdout).to.include('Text: "Clicked"');
    const interactive = json("dom", MULTI, "--step", "9", "--interactive");
    expect(interactive.elements.map((e) => e.attrs.id)).to.include(
      "inframe-btn",
    );
  });
});

describe("dom --selector", () => {
  const ids = (...selector) =>
    json(
      "dom",
      V10_TRACE,
      "--step",
      "9",
      "--after",
      "--selector",
      ...selector,
    ).elements.map((e) => e.attrs.id || e.tag.toLowerCase());

  it("supports full CSS selectors", () => {
    expect(ids("form > button")).to.deep.equal(["submit"]);
    expect(ids("a[href]")).to.deep.equal(["a"]);
    expect(ids("input[type=password], #email")).to.deep.equal([
      "email",
      "password",
    ]);
    expect(ids('button:contains("Sign")')).to.deep.equal(["submit"]);
    expect(ids("H1")).to.deep.equal(["h1"]);
  });

  it("matches live form values but not redacted passwords", () => {
    expect(ids('input[value="a@b.c"]')).to.deep.equal(["email"]);
    expect(ids('input[value="FakePassword123!"]')).to.deep.equal([]);
  });

  it("rejects invalid selectors with exit 1", () => {
    const res = cli("dom", V10_TRACE, "--step", "9", "--selector", "div >>>");
    expect(res.code).to.equal(1);
    expect(res.stderr).to.include('Invalid CSS selector "div >>>"');
  });
});

describe("Network requests and steps", () => {
  const MULTI = path.join(__dirname, "fixtures", "multi-page.zip");

  it("shows each request's time, step and tab", () => {
    const out = json("network", MULTI);
    const save = out.find((r) => r.url.endsWith("/api/save"));
    expect(save).to.include({ status: 500, step: 8, tab: 2 });
    expect(save.time_ms).to.be.a("number");
    const times = out.map((r) => r.time_ms);
    expect(times).to.deep.equal([...times].sort((a, b) => a - b));
    expect(cli("network", MULTI).stdout).to.match(/Time\s+\| Step \| Tab \|/);
  });

  it("filters by --step", () => {
    const out = json("network", V10_TRACE, "--step", "8");
    expect(out.map((r) => r.status)).to.deep.equal([401]);
    expect(
      cli("network", V10_TRACE, "--step", "4", "--failed").stdout,
    ).to.include("No failed requests found for step 4");
    expect(cli("network", V10_TRACE, "--step", "99").code).to.equal(3);
  });

  it("step lists failed requests made during it", () => {
    const out = json("step", V10_TRACE, "8");
    expect(out.failed_requests).to.have.length(1);
    expect(out.failed_requests[0]).to.include({ method: "POST", status: 401 });
    expect(cli("step", V10_TRACE, "8").stdout).to.match(
      /Failed Requests \(during this step\):\n {2}POST http:\/\/127\.0\.0\.1:\d+\/api\/login → 401 ✗/,
    );
  });
});
