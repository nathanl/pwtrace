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
          .map(([url, time, status, failure]) =>
            JSON.stringify({
              type: "resource-snapshot",
              snapshot: {
                _monotonicTime: time,
                request: { method: "GET", url, headers: [] },
                response: {
                  status,
                  headers: [],
                  ...(failure && { _failureText: failure }),
                },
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
    expect(out.steps).to.deep.equal({
      matched: 3,
      only_in_a: 0,
      only_in_b: 0,
      with_different_values: 0,
    });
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

  describe("values that change each run", () => {
    // Both runs: a test step titled with a fresh username, with a fill and
    // a check in it; a websocket with a random CSRF token in its query;
    // the check fails in B
    const login = (user, token, fails, extraPoll, place, imageError) => {
      const group = `c@${++n}`;
      const events = [
        {
          type: "before",
          callId: group,
          startTime: 10,
          method: "tracingGroup",
          title: `Log in as ${user}@example.com`,
        },
        { type: "after", callId: group, endTime: 900 },
        ...call(20, 30, "fill", { selector: "#user", value: user }).map(
          (e) => ({ ...e, parentId: group }),
        ),
      ];
      // A link named with generated data
      events.push(
        ...call(32, 35, "click", {
          selector: `internal:role=link[name="${place}"i]`,
        }).map((e) => ({ ...e, parentId: group })),
      );
      if (extraPoll) {
        events.push(
          ...call(40, 50, "evaluateExpression", { expression: "url()" }).map(
            (e) => ({ ...e, parentId: group }),
          ),
        );
      }
      events.push(
        ...call(
          60,
          fails ? 800 : 100,
          "expect",
          { selector: "#status", expression: "to.be.visible", timeout: 700 },
          fails ? "Expect failed" : null,
        ).map((e) => ({ ...e, parentId: group })),
      );
      return makeTrace(`login-${user}`, events, [
        [
          `wss://app.test/live/websocket?_csrf_token=${token}&vsn=2.0.0`,
          25,
          101,
        ],
        // During the poll in B, which A doesn't have
        ["https://app.test/api/ping", 45, 200],
        // Fails in both runs, differently
        ["https://app.test/img/photo.png", 33, -1, imageError],
      ]);
    };

    it("are ignored when matching steps and requests", () => {
      const a = login(
        "user_-5764120",
        "Zk3x9QpLm2",
        false,
        false,
        "Alpha Town 14562",
        "net::ERR_BLOCKED_BY_ORB",
      );
      const b = login(
        "user_-9911873",
        "Ab7Yt2RrW1",
        true,
        true,
        "Beta 16834",
        "net::ERR_ABORTED",
      );
      const out = JSON.parse(cli("compare", a, b, "--format", "json").stdout);
      // The group, fill, link click (named differently) and check match;
      // only B's extra poll doesn't
      expect(out.steps).to.deep.equal({
        matched: 4,
        only_in_a: 0,
        only_in_b: 1,
        with_different_values: 1,
      });
      // The check passed in A and failed in B
      expect(out.outcome_differs).to.deep.equal({
        a_step: 4,
        b_step: 5,
        method: "expect",
        a_status: "passed",
        b_status: "failed",
        a_duration_ms: 40,
        b_duration_ms: 740,
        timeout_ms: 700,
      });
      // The image failed in both runs, with a different error: one entry
      expect(out.different_result).to.deep.equal([
        {
          request: "GET https://app.test/img/photo.png",
          count: 1,
          a: "✗ net::ERR_BLOCKED_BY_ORB",
          b: "✗ net::ERR_ABORTED",
          a_steps: [3],
          b_steps: [3],
        },
      ]);
      // The websocket is the same in both
      const labels = [...out.only_in_a, ...out.only_in_b].map((e) => e.event);
      expect(labels.some((l) => l.includes("websocket"))).to.equal(false);
      // The ping happened during the poll only B did: not "order changed"
      expect(out.order_changed).to.deep.equal([]);
      // The first difference is the poll only B did, inside the group
      const text = cli("compare", a, b).stdout;
      expect(text).to.match(/^ +\| — +\| 4 +\| ✓ evaluateExpression/m);
      expect(text).to.include(
        "Steps: 4 matched (1 with different values, marked ≈), 0 only in A, 1 only in B",
      );
      expect(text).to.match(
        /^ 3 +\| ✓ click getByRole\('link', \{ name: 'Alpha Town 14562' \}\) .*\| ≈ 3 +\| ✓ click getByRole\('link', \{ name: 'Beta 16834' \}\)/m,
      );
      expect(text).to.include(
        "Outcome differs at A step 4, B step 5: expect #status to.be.visible\n" +
          "  A: ✓ passed in 40ms (6% of its 700ms timeout)\n" +
          "  B: ✗ failed in 740ms (106% of its 700ms timeout): Expected #status to be visible (timed out after 700ms)\n",
      );
      expect(text).to.include(
        "Different result (the same request in both runs):\n" +
          "  GET https://app.test/img/photo.png: A ✗ net::ERR_BLOCKED_BY_ORB (step 3), B ✗ net::ERR_ABORTED (step 3)\n",
      );
      expect(text).not.to.include("Only in A");
    });
  });

  describe("steps that differ only in quoted text", () => {
    const button = (name, label, api) =>
      makeTrace(
        name,
        call(10, 20, "click", {
          selector: `internal:role=button[name="${label}"i]`,
        }),
        [[`https://app.test/api/${api}`, 15, 200]],
      );

    it("aren't matched when the text doesn't look generated", () => {
      const a = button("add-x", "Add X", "x");
      const b = button("add-y", "Add Y", "y");
      const out = JSON.parse(cli("compare", a, b, "--format", "json").stdout);
      expect(out.steps).to.deep.equal({
        matched: 0,
        only_in_a: 1,
        only_in_b: 1,
        with_different_values: 0,
      });
      const text = cli("compare", a, b).stdout;
      expect(text).to.include("First difference:");
      // B passed, so A's list isn't cut at B's failure
      expect(text).to.include(
        "Only in A (responses and failed requests):\n  GET https://app.test/api/x → 200",
      );
    });

    it("are matched, and listed, when it does", () => {
      const a = button("place-a", "Alpha Town 14562", "x");
      const b = button("place-b", "Beta 16834", "x");
      const out = JSON.parse(cli("compare", a, b, "--format", "json").stdout);
      expect(out.steps.with_different_values).to.equal(1);
      expect(out.different_values).to.have.length(1);
      expect(out.different_values[0]).to.include({
        a: "1",
        b: "1",
        similar: true,
      });
      const text = cli("compare", a, b).stdout;
      expect(text).to.include(
        "The runs did the same steps, with the same results, but 1 differ in values that look generated each run (≈):",
      );
      expect(text).to.match(
        /^ 1 +\| ✓ click getByRole\('button', \{ name: 'Alpha Town 14562' \}\) .*\| ≈ 1 +\|/m,
      );
    });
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
