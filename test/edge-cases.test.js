// Behaviour that the recorded fixtures don't exercise, using small
// synthetic traces
const { expect } = require("chai");
const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const AdmZip = require("adm-zip");

const ROOT = path.join(__dirname, "..");
const LOGIN = path.join(__dirname, "fixtures", "local-login.zip");

function cli(...args) {
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, "bin/cli.js"), ...args],
    { cwd: ROOT, encoding: "utf8" },
  );
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

describe("Edge cases", () => {
  let tmpDir;
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-edge-"));
  });
  after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Zip with the given trace.trace events and extra files
  function makeTrace(name, events, files = {}, monotonicTime = 0) {
    const file = path.join(tmpDir, `${name}.zip`);
    const zip = new AdmZip();
    const all = [
      { version: 10, type: "context-options", wallTime: 0, monotonicTime },
      ...events,
    ];
    zip.addFile(
      "trace.trace",
      Buffer.from(all.map((e) => JSON.stringify(e)).join("\n")),
    );
    for (const [entry, content] of Object.entries(files)) {
      zip.addFile(entry, Buffer.from(content));
    }
    zip.writeZip(file);
    return file;
  }

  const click = (callId, start, end, extra = {}) => [
    {
      type: "before",
      callId,
      startTime: start,
      method: "click",
      params: { selector: "#b" },
      ...extra,
    },
    { type: "after", callId, endTime: end },
  ];

  it("show's table shortens a CSS locator and(getBy...); JSON doesn't", () => {
    const selector = `css=input:not([type='hidden']),textarea >> internal:and="internal:label=\\"Email Address\\"i" >> visible=true`;
    const file = makeTrace(
      "short-locator",
      click("c@1", 10, 20, {
        method: "fill",
        params: { selector, value: "a@b.c" },
      }),
    );
    expect(cli("show", file).stdout).to.include(
      `| getByLabel('Email Address').filter({ visible: true }) = "a@b.c" |`,
    );
    const json = JSON.parse(cli("show", file, "--format", "json").stdout);
    expect(json.actions[0].target).to.equal(
      `locator("input:not([type='hidden']),textarea").and(getByLabel('Email Address')).filter({ visible: true }) = "a@b.c"`,
    );
  });

  it("step shows only the last 30 call log lines", () => {
    const log = Array.from({ length: 40 }, (_, i) => ({
      type: "log",
      callId: "c@1",
      time: 10 + i,
      message: `line ${i + 1}`,
    }));
    const file = makeTrace("long-log", [...click("c@1", 10, 60), ...log]);
    const text = cli("step", file, "1").stdout;
    expect(text).to.include("... 10 earlier lines omitted");
    expect(text).to.include("line 11\n");
    expect(text).to.not.include("line 10\n");
    expect(text).to.include("line 40");
    // JSON has the full log
    const out = JSON.parse(cli("step", file, "1", "--format", "json").stdout);
    expect(out.call_log).to.have.length(40);
  });

  it("warns and continues when trace.stacks is unreadable", () => {
    const file = makeTrace("bad-stacks", click("c@1", 10, 20), {
      "trace.stacks": "{not json",
    });
    const res = cli("show", file);
    expect(res.code).to.equal(0);
    expect(res.stderr).to.include("could not parse trace.stacks");
    expect(res.stdout).to.match(/^ 1 +\|.*\| —$/m);
  });

  it("network --format json prints [] when nothing matches", () => {
    const res = cli("network", LOGIN, "--step", "2", "--format", "json");
    expect(res.code).to.equal(0);
    expect(JSON.parse(res.stdout)).to.deep.equal([]);
  });

  it("summary text shows the page error count", () => {
    expect(cli("summary", LOGIN).stdout).to.match(
      /Page errors: +1 uncaught \(see: pwtrace console <trace> --level error\)/,
    );
  });

  it("summary text omits the page error line when there are none", () => {
    const file = makeTrace("no-errors", click("c@1", 10, 20));
    expect(cli("summary", file).stdout).to.not.include("Page errors");
  });
  it("step collapses repeated retries; JSON keeps the full log", () => {
    const lines = [
      "attempting click action",
      "  element is not enabled",
      ...Array.from({ length: 6 }, (_, i) => [
        "retrying click action",
        `  waiting ${(i + 1) * 100}ms`,
        "  element is not enabled",
      ]).flat(),
    ];
    const log = lines.map((message, i) => ({
      type: "log",
      callId: "c@1",
      time: 10 + i,
      message,
    }));
    const file = makeTrace("retries", [...click("c@1", 10, 60), ...log]);
    const text = cli("step", file, "1").stdout;
    expect(text).to.include("  retrying click action (×6)\n");
    expect(text.match(/element is not enabled/g)).to.have.length(2);
    const out = JSON.parse(cli("step", file, "1", "--format", "json").stdout);
    expect(out.call_log).to.have.length(lines.length);
  });

  describe("dom target marker", () => {
    it("marks the clicked element in the action snapshot", () => {
      const text = cli("dom", LOGIN, "--step", "8", "--action").stdout;
      expect(text).to.include(
        '<button id="submit" type="submit">Sign In</button>  <!-- ← target -->',
      );
      expect(text).to.not.include("<base");
      expect(text).to.not.match(/\n\s*\n\s*\n/);
    });

    it("labels the target in --interactive and JSON", () => {
      const text = cli(
        "dom",
        LOGIN,
        "--step",
        "8",
        "--action",
        "--interactive",
      ).stdout;
      expect(text).to.match(
        /Element \d+ \(target of this step\):\n {2}Tag: BUTTON/,
      );
      const out = JSON.parse(
        cli(
          "dom",
          LOGIN,
          "--step",
          "8",
          "--action",
          "--interactive",
          "--format",
          "json",
        ).stdout,
      );
      const targets = out.elements.filter((e) => e.target);
      expect(targets).to.have.length(1);
      expect(targets[0].attrs.id).to.equal("submit");
    });

    it("dom --action suggests other snapshots when the step has none", () => {
      const res = cli("dom", LOGIN, "--step", "4", "--action");
      expect(res.code).to.equal(2);
      expect(res.stderr).to.include(
        "Try --after, or the default (before) snapshot: pwtrace dom <tracefile> --step 4",
      );
    });

    it("dom HTML keeps test IDs, and says it shows only the main attributes", () => {
      const snapshot = {
        callId: "c@1",
        phase: "before",
        frameId: "f@1",
        isMainFrame: true,
        timestamp: 10,
        html: [
          "HTML",
          {},
          [
            "BODY",
            {},
            [
              "BUTTON",
              { id: "go", "data-testid": "go-btn", "data-v-1a2b": "" },
              "Go",
            ],
          ],
        ],
      };
      const file = makeTrace("testids", [
        ...click("c@1", 10, 20),
        { type: "frame-snapshot", snapshot },
      ]);
      const text = cli(
        "dom",
        file,
        "--step",
        "1",
        "--selector",
        "button",
      ).stdout;
      expect(text).to.include('    data-v-1a2b=""');
      expect(text).to.include(
        'HTML (main attributes only):\n    <button id="go" data-testid="go-btn">Go</button>',
      );
      expect(cli("dom", file, "--step", "1").stdout).to.include(
        'data-testid="go-btn"',
      );
    });

    it("omits blanked-out event handler attributes from listings", () => {
      const text = cli(
        "dom",
        LOGIN,
        "--step",
        "8",
        "--selector",
        "form",
      ).stdout;
      expect(text).to.include('id="login"');
      expect(text).to.not.include("onsubmit");
    });
  });

  describe("console levels", () => {
    const msg = (messageType, text, time) => ({
      type: "console",
      messageType,
      text,
      time,
    });
    let file;
    before(() => {
      file = makeTrace("console-levels", [
        ...click("c@1", 10, 100),
        msg("log", "a log", 20),
        msg("debug", "a debug", 21),
        msg("table", "a table", 22),
        msg("warning", "a warning", 23),
        msg("assert", "an assert", 24),
      ]);
    });

    it("hides debug messages by default and says so", () => {
      const text = cli("console", file).stdout;
      expect(text).to.include("a log");
      expect(text).to.include("a table");
      expect(text).to.not.include("a debug");
      expect(text).to.include("(1 debug message hidden; see --level debug)");
    });

    it("--level debug shows everything", () => {
      const out = JSON.parse(
        cli("console", file, "--level", "debug", "--format", "json").stdout,
      );
      expect(out.map((m) => m.text)).to.deep.equal([
        "a log",
        "a debug",
        "a table",
        "a warning",
        "an assert",
      ]);
    });

    it("--level error includes failed asserts, without a hidden note", () => {
      const text = cli("console", file, "--level", "error").stdout;
      expect(text).to.include("an assert");
      expect(text).to.not.include("a warning");
      expect(text).to.not.include("hidden");
    });

    it("summary counts failed asserts as errors", () => {
      expect(cli("summary", file).stdout).to.include(
        "5 messages (1 errors, 1 warnings, 1 logs, 2 other)",
      );
    });

    it("step lists failed asserts with the step's console errors", () => {
      expect(cli("step", file, "1").stdout).to.include("an assert");
      const out = JSON.parse(cli("step", file, "1", "--format", "json").stdout);
      expect(out.console_errors).to.deep.equal(["an assert"]);
    });
  });

  describe("result and recovered failures", () => {
    const failed = (callId, start, end, method, message, extra = {}) => [
      {
        type: "before",
        callId,
        startTime: start,
        method,
        params: {},
        ...extra,
      },
      { type: "after", callId, endTime: end, error: { message } },
    ];
    const group = (callId, start, end, title) => [
      {
        type: "before",
        callId,
        startTime: start,
        method: "tracingGroup",
        title,
      },
      { type: "after", callId, endTime: end },
    ];
    // Step 1 fails but the test carries on; step 2 passes
    const recoveredEvents = [
      ...failed(
        "c@1",
        10,
        20,
        "evaluateExpression",
        "Execution context was destroyed",
      ),
      ...click("c@2", 30, 40),
    ];

    it("a failure the test carried on from doesn't fail the run", () => {
      const file = makeTrace("recovered", recoveredEvents);
      const show = JSON.parse(cli("show", file, "--format", "json").stdout);
      expect(show.result).to.equal("PASSED");
      expect(show.failed_step).to.equal(null);
      expect(show.recovered_errors).to.deep.equal([
        {
          step: 1,
          method: "evaluateExpression",
          error: "Execution context was destroyed",
          note: "navigation; usually harmless",
        },
      ]);
      expect(show.actions[0]).to.include({ status: "failed", recovered: true });

      const text = cli("show", file).stdout;
      expect(text).to.include(
        "Result: PASSED (1 recovered error)\nRecovered errors:\n" +
          "  1× evaluateExpression: Execution context was destroyed (navigation; usually harmless) — step 1\n",
      );
      expect(text).to.include("(recovered) Execution context was destroyed");
      expect(cli("summary", file).stdout).to.include(
        "Result:       PASSED (1 recovered error)\n" +
          "Recovered:    1× evaluateExpression: Execution context was destroyed (navigation; usually harmless) — step 1\n",
      );
      expect(cli("step", file, "1").stdout).to.include(
        "Status:   FAILED (recovered: the test carried on)",
      );
    });

    it("the last action failing fails the run, and the groups it's in", () => {
      const file = makeTrace("group-fails", [
        ...recoveredEvents,
        ...group("g@1", 50, 5070, "Check status"),
        ...failed("c@3", 60, 5060, "expect", "Expect failed", {
          parentId: "g@1",
        }),
      ]);
      const show = JSON.parse(cli("show", file, "--format", "json").stdout);
      expect(show.result).to.equal("FAILED");
      expect(show.failed_step).to.equal(4);
      expect(show.recovered_errors.map((e) => e.step)).to.deep.equal([1]);
      expect(show.actions[2]).to.include({
        method: "group",
        status: "failed",
        recovered: false,
        failed_step: 4,
      });
      // Only groups have failed_step
      expect(show.actions[3]).not.to.have.property("failed_step");
      expect(
        JSON.parse(cli("step", file, "4", "--format", "json").stdout),
      ).not.to.have.property("failed_step");
      expect(
        JSON.parse(cli("step", file, "3", "--format", "json").stdout)
          .failed_step,
      ).to.equal(4);

      const text = cli("show", file).stdout;
      expect(text).to.include(
        "Result: FAILED (1 recovered error) at step 4: Expected the page\n",
      );
      expect(text).to.match(/^ 3 \| ✗ .*\| step 4 failed *$/m);
      expect(cli("summary", file).stdout).to.include(
        "Result:       FAILED (1 recovered error) at step 4: Expected the page\n",
      );
      expect(cli("step", file, "3").stdout).to.include(
        "Status:   FAILED (step 4 failed)",
      );
    });

    it("lists recovered errors grouped by message, flagging bad selectors", () => {
      const destroyed = "Execution context was destroyed";
      const badSelector =
        'Unexpected token "" while parsing css selector "[data-x=foo"';
      const file = makeTrace("recovered-groups", [
        ...failed("c@1", 10, 20, "evaluateExpression", destroyed),
        ...failed("c@2", 30, 40, "hover", badSelector),
        ...failed("c@3", 50, 60, "evaluateExpression", destroyed),
        ...failed("c@4", 70, 80, "evaluateExpression", destroyed),
        ...click("c@5", 90, 100),
      ]);
      const lines = [
        "3× evaluateExpression: Execution context was destroyed (navigation; usually harmless) — steps 1, 3–4",
        `1× hover: ${badSelector} (invalid selector: probably a test bug, as it can never match) — step 2`,
      ];
      expect(cli("show", file).stdout).to.include(
        `Recovered errors:\n  ${lines[0]}\n  ${lines[1]}\n`,
      );
      expect(cli("summary", file).stdout).to.include(
        `Recovered:    ${lines[0]}\n              ${lines[1]}\n`,
      );
      const json = JSON.parse(cli("show", file, "--format", "json").stdout);
      expect(json.recovered_errors[1].note).to.match(/invalid selector/);
    });

    it("flags actions that passed with little of their timeout to spare", () => {
      const file = makeTrace("near-timeout", [
        // 4.7s of 5s: flagged; 1s of 5s: not
        ...click("c@1", 10, 4710, {
          method: "expect",
          params: {
            selector: "#status",
            expression: "to.be.visible",
            timeout: 5000,
          },
        }),
        ...click("c@2", 4800, 5800, {
          params: { selector: "#b", timeout: 5000 },
        }),
      ]);
      const line = "step 1 expect: 4.7s of 5.0s (94%) — #status to.be.visible";
      expect(cli("show", file).stdout).to.include(
        `Close to timeout (passed with under 30% of the time to spare):\n  ${line}\n`,
      );
      expect(cli("summary", file).stdout).to.include(`Near timeout: ${line}\n`);
      const json = JSON.parse(cli("summary", file, "--format", "json").stdout);
      expect(json.near_timeouts).to.deep.equal([
        {
          step: 1,
          method: "expect",
          duration_ms: 4700,
          timeout_ms: 5000,
          ratio: 0.94,
        },
      ]);
    });

    it("a group's earlier failed child doesn't fail the group", () => {
      const file = makeTrace("group-recovers", [
        ...group("g@1", 10, 50, "Try twice"),
        ...failed("c@1", 15, 20, "click", "Timeout", { parentId: "g@1" }),
        ...click("c@2", 25, 40, { parentId: "g@1" }),
      ]);
      const show = JSON.parse(cli("show", file, "--format", "json").stdout);
      expect(show.result).to.equal("PASSED");
      expect(show.actions.map((a) => a.status)).to.deep.equal([
        "passed",
        "failed",
        "passed",
      ]);
    });
  });

  describe("logged objects", () => {
    // As Chromium records them: primitives have a value, objects only a
    // shallow preview
    const log = (text, args, time) => ({
      type: "console",
      messageType: "log",
      text,
      args,
      time,
    });
    let file;
    before(() => {
      file = makeTrace("objects", [
        ...click("c@1", 10, 100),
        log("plain", [{ preview: "plain", value: "plain" }], 20),
        log(
          "update: {3: , 6: Object}",
          [
            { preview: "update:", value: "update:" },
            { preview: "{3: , 6: Object}" },
          ],
          30,
        ),
      ]);
    });

    it("says once that the trace only has a preview of them", () => {
      const text = cli("console", file).stdout;
      // Empty values in the preview are empty strings
      expect(text).to.include('update: {3: "", 6: Object}');
      expect(text.match(/Note: logged objects/g)).to.have.length(1);
      const json = JSON.parse(cli("console", file, "--format", "json").stdout);
      expect(json.map((m) => m.object_preview)).to.deep.equal([false, true]);
    });

    it("says nothing when no objects were logged", () => {
      const text = cli("console", LOGIN).stdout;
      expect(text).not.to.include("Note: logged objects");
    });
  });

  describe("console repeats and locations", () => {
    const message = (messageType, text, time, lineNumber) => ({
      type: "console",
      messageType,
      text,
      args: [{ preview: text, value: text }],
      location: {
        url: "https://app.test/main.js",
        lineNumber,
        columnNumber: 4,
      },
      time,
    });
    let file;
    before(() => {
      file = makeTrace("console-repeats", [
        ...click("c@1", 10, 100),
        ...[20, 30, 40].map((t) => message("log", "polling", t, 1)),
        message("error", "boom", 50, 41),
        message("log", "polling", 60, 1),
      ]);
    });

    it("text collapses a message logged several times in a row", () => {
      const text = cli("console", file).stdout;
      expect(text).to.include("[log    ] 0.02s  polling (×3, last at 0.04s)\n");
      expect(text).to.include("[log    ] 0.06s  polling\n");
    });

    it("text says where errors were logged; JSON where every message was", () => {
      expect(cli("console", file).stdout).to.include(
        "[error  ] 0.05s  boom\n          at https://app.test/main.js:42\n",
      );
      const json = JSON.parse(cli("console", file, "--format", "json").stdout);
      expect(json).to.have.length(5);
      expect(json[3].location).to.deep.equal({
        url: "https://app.test/main.js",
        line: 42,
        column: 5,
      });
    });
  });

  describe("table width", () => {
    let file;
    before(() => {
      file = makeTrace(
        "wide",
        click("c@1", 10, 60, {
          params: { selector: `#${"very-long-id-".repeat(10)}` },
        }),
      );
    });
    const width = (text) =>
      Math.max(...text.split("\n").map((line) => line.length));

    it("show and network fit 160 columns when piped, or COLUMNS", () => {
      const text = cli("show", file).stdout;
      expect(width(text)).to.equal(160);
      expect(text).to.include("…");
      const narrow = spawnSync(
        process.execPath,
        [path.join(ROOT, "bin/cli.js"), "show", file],
        { encoding: "utf8", env: { ...process.env, COLUMNS: "100" } },
      ).stdout;
      expect(width(narrow)).to.equal(100);
    });

    it("--wide shows the table in full", () => {
      const text = cli("show", file, "--wide").stdout;
      expect(text).to.include("very-long-id-".repeat(10));
      expect(text).not.to.include("…");
    });
  });

  describe("times from the start of the trace", () => {
    // A browser reused across tests: its clock started long before this trace
    const START = 500000;
    let file;
    before(() => {
      const request = {
        type: "resource-snapshot",
        snapshot: {
          _monotonicTime: START + 50,
          request: { method: "GET", url: "http://x.test/a", headers: [] },
          response: { status: 500, headers: [] },
          time: 5,
        },
      };
      file = makeTrace(
        "late-clock",
        [
          ...click("c@1", START + 10, START + 1000),
          {
            type: "console",
            messageType: "error",
            text: "boom",
            time: START + 120,
          },
        ],
        { "trace.network": JSON.stringify(request) },
        START,
      );
    });

    it("console and network text show times since the trace began", () => {
      expect(cli("console", file).stdout).to.include("[error  ] 0.12s  boom");
      const network = cli("network", file, "--failed").stdout;
      expect(network).to.include("at 0.05s");
      expect(network).not.to.include("500.05s");
    });

    it("JSON keeps trace times and gives the trace start", () => {
      const show = JSON.parse(cli("show", file, "--format", "json").stdout);
      expect(show.trace_start_ms).to.equal(START);
      const summary = JSON.parse(
        cli("summary", file, "--format", "json").stdout,
      );
      expect(summary.trace_start_ms).to.equal(START);
      const [msg] = JSON.parse(cli("console", file, "--format", "json").stdout);
      expect(msg.time_ms).to.equal(START + 120);
    });
  });

  describe("network --failed and long URLs", () => {
    const signed = (n) =>
      `https://cdn.test/img${n % 2}.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=${String(n).repeat(64)}`;
    let file;
    before(() => {
      const requests = [1, 2, 3, 4].map((n) => ({
        type: "resource-snapshot",
        snapshot: {
          _monotonicTime: 10 + n * 10,
          request: { method: "GET", url: signed(n), headers: [] },
          response: {
            status: -1,
            headers: [],
            _failureText: "net::ERR_ABORTED",
          },
          time: n,
        },
      }));
      requests.push({
        type: "resource-snapshot",
        snapshot: {
          _monotonicTime: 80,
          request: { method: "GET", url: signed(3), headers: [] },
          response: { status: 500, headers: [] },
          time: 7,
        },
      });
      file = makeTrace(
        "signed-urls",
        [...click("c@1", 5, 30), ...click("c@2", 30, 100)],
        { "trace.network": requests.map((r) => JSON.stringify(r)).join("\n") },
      );
    });

    it("cuts query strings after 40 characters; --full-urls and JSON keep them", () => {
      const short = `https://cdn.test/img1.png?${signed(1).split("?")[1].slice(0, 39)}…`;
      expect(cli("network", file, "--wide").stdout).to.include(short);
      expect(cli("network", file, "--wide", "--full-urls").stdout).to.include(
        signed(1),
      );
      const json = JSON.parse(cli("network", file, "--format", "json").stdout);
      expect(json[0].url).to.equal(signed(1));
    });

    it("--failed lists repeats once, with a count, and explains ERR_ABORTED", () => {
      const text = cli("network", file, "--failed").stdout;
      // Requests to the same image, with different signatures, go together
      expect(text).to.match(
        /^2× GET https:\/\/cdn\.test\/img1\.png\?\S+… → ✗ net::ERR_ABORTED \(1ms–3ms; first at 0\.02s, steps 1–2\)$/m,
      );
      expect(text).to.match(
        /^2× GET https:\/\/cdn\.test\/img0\.png\?\S+… → ✗ net::ERR_ABORTED \(2ms–4ms; first at 0\.03s, step 2\)$/m,
      );
      expect(text).to.match(
        /^GET https:\/\/cdn\.test\/img1\.png\?\S+… → 500 ✗ \(7ms; at 0\.08s, step 2\)$/m,
      );
      expect(text).to.include("Note: net::ERR_ABORTED: the browser cancelled");
      // With full URLs, the signatures differ, so nothing repeats
      const full = cli("network", file, "--failed", "--full-urls").stdout;
      expect(full).not.to.include("×");
    });
  });

  describe("network --failed with a different file per request", () => {
    const uuid = (n) =>
      `${String(n).repeat(8)}-aaaa-bbbb-cccc-${"d".repeat(12)}`;
    const upload = (n) =>
      `https://storage.test/bucket/uploads/${uuid(n)}.jpg?X-Amz-Signature=${n}`;
    let file;
    before(() => {
      const requests = [1, 2, 3].map((n) => ({
        type: "resource-snapshot",
        snapshot: {
          _monotonicTime: 10 + n * 10,
          request: { method: "GET", url: upload(n), headers: [] },
          response: {
            status: -1,
            headers: [],
            _failureText: "net::ERR_ABORTED",
          },
          time: n,
        },
      }));
      file = makeTrace("uploads", click("c@1", 5, 100), {
        "trace.network": requests.map((r) => JSON.stringify(r)).join("\n"),
      });
    });

    it("groups requests whose paths differ only by IDs", () => {
      expect(cli("network", file, "--failed").stdout).to.include(
        "\n3× GET https://storage.test/bucket/uploads/*.jpg?… → ✗ net::ERR_ABORTED (1ms–3ms; first at 0.02s, step 1)\n",
      );
    });

    it("shows one duration when the range's ends round the same", () => {
      const requests = [28.9, 29.1].map((time, i) => ({
        type: "resource-snapshot",
        snapshot: {
          _monotonicTime: 10 + i,
          request: {
            method: "GET",
            url: `https://x.test/f/${i}123456`,
            headers: [],
          },
          response: {
            status: -1,
            headers: [],
            _failureText: "net::ERR_ABORTED",
          },
          time,
        },
      }));
      const same = makeTrace("same-duration", click("c@1", 5, 100), {
        "trace.network": requests.map((r) => JSON.stringify(r)).join("\n"),
      });
      expect(cli("network", same, "--failed").stdout).to.include(
        "2× GET https://x.test/f/* → ✗ net::ERR_ABORTED (29ms; first at",
      );
    });

    it("--no-group lists each request", () => {
      const text = cli("network", file, "--failed", "--no-group").stdout;
      expect(text).not.to.include("×");
      expect(text).to.include(`GET ${upload(2)} → ✗ net::ERR_ABORTED`);
    });
  });

  describe("network data", () => {
    it("network --format json prints [] when the trace has no network data", () => {
      const file = makeTrace("no-network", click("c@1", 10, 100));
      const res = cli("network", file, "--format", "json");
      expect(res.code).to.equal(0);
      expect(JSON.parse(res.stdout)).to.deep.equal([]);
      expect(cli("network", file).stdout).to.include(
        "No network data found in trace",
      );
    });

    it("a trace.network line that isn't an object is skipped", () => {
      const file = makeTrace("null-network", click("c@1", 10, 100), {
        "trace.network": "null\n42\n",
      });
      const res = cli("network", file, "--format", "json");
      expect(res.code).to.equal(0);
      expect(JSON.parse(res.stdout)).to.deep.equal([]);
    });

    it("step still shows a step when trace.network is corrupt", () => {
      const file = makeTrace("bad-network", click("c@1", 10, 100), {
        "trace.network": "{not json\n",
      });
      expect(cli("network", file).code).to.equal(2);
      const res = cli("step", file, "1");
      expect(res.code).to.equal(0);
      expect(res.stdout).to.include("Step 1: click");
      expect(res.stderr).to.include("Warning: Failed to parse trace.network");
    });
  });
});
