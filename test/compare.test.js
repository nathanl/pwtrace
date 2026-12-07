// compare: two synthetic runs of the same test, one passing, one failing
const { expect } = require("chai");
const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const AdmZip = require("adm-zip");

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

describe("compare", () => {
  let tmpDir;
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-compare-"));
  });
  after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  function makeTrace(name, events, requests) {
    const file = path.join(tmpDir, `${name}.zip`);
    const zip = new AdmZip();
    const all = [
      { version: 10, type: "context-options", wallTime: 0, monotonicTime: 0 },
      ...events,
    ];
    zip.addFile(
      "trace.trace",
      Buffer.from(all.map((e) => JSON.stringify(e)).join("\n")),
    );
    zip.addFile(
      "trace.network",
      Buffer.from(
        requests
          .map(([url, time, status]) =>
            JSON.stringify({
              type: "resource-snapshot",
              snapshot: {
                _monotonicTime: time,
                request: { method: "GET", url, headers: [] },
                response: { status, headers: [] },
                time: 5,
              },
            }),
          )
          .join("\n"),
      ),
    );
    zip.writeZip(file);
    return file;
  }

  let n = 0;
  const call = (start, end, method, params, error) => {
    const callId = `c@${++n}`;
    return [
      { type: "before", callId, startTime: start, method, params },
      error
        ? { type: "after", callId, endTime: end, error: { message: error } }
        : { type: "after", callId, endTime: end },
    ];
  };

  // Both runs: open the page (on a different port each run), poll until
  // ready (3 times in A, 5 in B), check the status. In A the status update
  // arrives before the check; in B, only after it has started, and the
  // check fails.
  const run = (port, polls, updateAt, checkFails) => {
    const events = [
      ...call(10, 20, "goto", { url: `http://127.0.0.1:${port}/app` }),
    ];
    let t = 30;
    for (let i = 0; i < polls; i++) {
      events.push(
        ...call(t, t + 10, "evaluateExpression", { expression: "ready()" }),
      );
      t += 20;
    }
    events.push(
      ...call(
        t,
        t + (checkFails ? 2000 : 100),
        "expect",
        { selector: "#status", expression: "to.have.text", timeout: 2000 },
        checkFails ? "Expect failed" : null,
      ),
    );
    return {
      events,
      requests: [
        [`http://127.0.0.1:${port}/app`, 12, 200],
        [`http://127.0.0.1:${port}/api/status/42`, updateAt, 200],
      ],
      checkAt: t,
    };
  };

  let fileA;
  let fileB;
  before(() => {
    const a = run(4001, 3, 40, false);
    fileA = makeTrace("a", a.events, a.requests);
    const b = run(4002, 5, 0, true);
    // The update lands during B's check (after it started)
    b.requests[1][1] = b.checkAt + 50;
    fileB = makeTrace("b", b.events, b.requests);
  });

  it("matches steps across runs despite a different number of retries", () => {
    const out = JSON.parse(
      cli("compare", fileA, fileB, "--format", "json").stdout,
    );
    expect(out.a.result).to.equal("PASSED");
    expect(out.b.result).to.equal("FAILED");
    // goto, the polling run (×3 vs ×5), expect
    expect(out.steps).to.deep.equal({ matched: 3, only_in_a: 0, only_in_b: 0 });
    // The first difference is the check, passing in A and failing in B
    const { context, row } = out.first_difference;
    expect(row).to.equal(2);
    const diff = context.find((r) => r.a === "5");
    expect(diff).to.include({ b: "7" });
    expect(diff.a_action).to.match(/^✓ expect #status/);
    expect(diff.b_action).to.match(/^✗ expect #status/);
    expect(context.find((r) => r.a === "2–4")).to.include({ b: "2–6" });
  });

  it("reports an event that happened after the failing step started", () => {
    const out = JSON.parse(
      cli("compare", fileA, fileB, "--format", "json").stdout,
    );
    expect(out.order_changed).to.have.length(1);
    expect(out.order_changed[0]).to.deep.include({
      event: "GET http://127.0.0.1/api/status/* → 200",
      across_failing_step: true,
    });
    expect(out.order_changed[0].a.step).to.equal(2);
    expect(out.order_changed[0].b.step).to.equal(7);

    const text = cli("compare", fileA, fileB).stdout;
    expect(text).to.include("Steps: 3 matched, 0 only in A, 0 only in B");
    expect(text).to.match(
      /^ 2–4 +\| ✓ evaluateExpression ready\(\) .*×3 +\| 2–6 +\| .*×5$/m,
    );
    expect(text).to.include(
      "GET http://127.0.0.1/api/status/* → 200: A step 2, B step 7  ← before the failing step in one run only",
    );
  });

  it("reports big timing changes in waiting steps only", () => {
    const out = JSON.parse(
      cli("compare", fileA, fileB, "--format", "json").stdout,
    );
    expect(out.timing).to.deep.equal([
      {
        a_step: 5,
        b_step: 7,
        method: "expect",
        a_duration_ms: 100,
        b_duration_ms: 2000,
      },
    ]);
  });

  it("says when two runs did the same", () => {
    const pass = path.join(FIXTURES, "local-login-pass.zip");
    const text = cli("compare", pass, pass).stdout;
    expect(text).to.include(
      "The runs did the same steps, with the same results.",
    );
  });

  it("exits 2 when a trace can't be read", () => {
    const res = cli("compare", fileA, path.join(tmpDir, "missing.zip"));
    expect(res.code).to.equal(2);
  });
});
