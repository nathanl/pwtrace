const { expect } = require("chai");
const { spawnSync } = require("child_process");
const path = require("path");
const { toLocator, describeTarget, displayMethod } = require("../lib/describe");

const ROOT = path.join(__dirname, "..");
const LOGIN = path.join(__dirname, "fixtures", "local-login.zip");
const NESTED = path.join(__dirname, "fixtures", "trace-with-nested-groups.zip");

function json(...args) {
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, "bin/cli.js"), ...args, "--format", "json"],
    { cwd: ROOT, encoding: "utf8" },
  );
  expect(res.status, res.stderr).to.equal(0);
  return JSON.parse(res.stdout);
}

// A trace stand-in with no DOM snapshots
const noSnapshots = { getPhaseSnapshot: () => null };
const action = (method, params, extra = {}) => ({
  method,
  params,
  callId: "c@1",
  log: [],
  ...extra,
});

describe("toLocator()", () => {
  const cases = [
    ["#email", "#email"],
    ["css=button.primary", "button.primary"],
    ["text=Crash", "text=Crash"],
    ["input:visible", "input:visible"],
    [
      'internal:role=button[name="Nope"i]',
      "getByRole('button', { name: 'Nope' })",
    ],
    [
      'internal:role=checkbox[checked=true][name="A >> B"s]',
      "getByRole('checkbox', { checked: true, name: 'A >> B', exact: true })",
    ],
    ["internal:role=link", "getByRole('link')"],
    [
      "#fr >> internal:control=enter-frame >> #fb",
      "locator('#fr').contentFrame().locator('#fb')",
    ],
    [
      'internal:label="Email Address"s >> visible=true',
      "getByLabel('Email Address', { exact: true }).filter({ visible: true })",
    ],
    ['internal:testid=[data-testid="save"s]', "getByTestId('save')"],
    ['internal:attr=[placeholder="Name"i]', "getByPlaceholder('Name')"],
    ['internal:attr=[alt="Logo"i]', "getByAltText('Logo')"],
    ["li >> nth=0", "locator('li').first()"],
    ["li >> nth=-1", "locator('li').last()"],
    ["li >> nth=2", "locator('li').nth(2)"],
    [
      'li >> internal:has-text="Done"i',
      "locator('li').filter({ hasText: 'Done' })",
    ],
    ['internal:text="it\'s"i', "getByText('it\\'s')"],
    // Unrecognized internal parts are left as they are
    ["internal:unknown=x", "internal:unknown=x"],
  ];
  for (const [selector, expected] of cases) {
    it(`${selector} -> ${expected}`, () => {
      expect(toLocator(selector)).to.equal(expected);
    });
  }
});

describe("describeTarget()", () => {
  it("shows fill values", () => {
    expect(
      describeTarget(
        noSnapshots,
        action("fill", { selector: "#name", value: "Bob" }),
      ),
    ).to.equal('#name = "Bob"');
  });

  it("redacts fill values for password-looking selectors without snapshots", () => {
    for (const selector of ["#password", "input[name=pwd]", "#user-passwd"]) {
      expect(
        describeTarget(
          noSnapshots,
          action("fill", { selector, value: "hunter2" }),
        ),
      ).to.equal(`${selector} = <redacted>`);
    }
  });

  it("describes other methods by their key argument", () => {
    expect(
      describeTarget(
        noSnapshots,
        action("waitForTimeout", { waitTimeout: 300 }),
      ),
    ).to.equal("300ms");
    expect(
      describeTarget(
        noSnapshots,
        action("press", { selector: "#q", key: "Enter" }),
      ),
    ).to.equal('#q key "Enter"');
    expect(
      describeTarget(
        noSnapshots,
        action("expect", {
          selector: "#x",
          expression: "to.be.visible",
          isNot: true,
        }),
      ),
    ).to.equal("#x not.to.be.visible");
    expect(
      describeTarget(
        noSnapshots,
        action("waitForFunction", { expression: "window.ready\n  === true" }),
      ),
    ).to.equal("window.ready === true");
  });

  it("shows the URL pattern for waitForURL (__waitInfo__)", () => {
    const wait = action(
      "__waitInfo__",
      { waitId: "x" },
      {
        title: "Wait for navigation",
        log: ['waiting for navigation to "**/done" until "load"'],
      },
    );
    expect(displayMethod(wait)).to.equal("waitForNavigation");
    expect(describeTarget(noSnapshots, wait)).to.equal("**/done");
  });
});

describe("show/step targets", () => {
  it("show includes fill values and redacts password fields by DOM type", () => {
    // local-login fills #email and #password; the password field is detected
    // from the DOM snapshot (type="password")
    const targets = json("show", LOGIN).actions.map((a) => a.target);
    expect(targets[5]).to.equal('#email = "a@b.c"');
    expect(targets[6]).to.equal("#password = <redacted>");
  });

  it("show converts internal selectors and keeps the raw one in JSON", () => {
    const fill = json("show", NESTED).actions[2];
    expect(fill.target).to.match(
      /^getByLabel\('Email Address', \{ exact: true \}\)\.filter\(\{ visible: true \}\) = "/,
    );
    expect(fill.selector).to.match(/^internal:label=/);
    const password = json("show", NESTED).actions[4];
    expect(password.target).to.match(/= <redacted>$/);
  });

  it("step shows locator, selector and value", () => {
    const out = json("step", NESTED, "3");
    expect(out.params.locator).to.match(/^getByLabel\(/);
    expect(out.params.selector).to.match(/^internal:label=/);
    expect(out.params.value).to.be.a("string").and.not.equal("<redacted>");
    expect(json("step", NESTED, "5").params.value).to.equal("<redacted>");
  });

  it("no output mode reveals a typed password", () => {
    // local-login types "pw" into #password (step 7); the nested-groups
    // fixture types a fake password into a password field (step 5)
    const run = (...args) =>
      spawnSync(process.execPath, ["bin/cli.js", ...args], {
        cwd: ROOT,
        encoding: "utf8",
      }).stdout;
    const outputs = (trace, step) => [
      run("show", trace),
      run("show", trace, "--format", "json"),
      run("step", trace, step),
      run("step", trace, step, "--format", "json"),
      run("dom", trace, "--step", step, "--after"),
      run("dom", trace, "--step", step, "--after", "--format", "json"),
    ];
    for (const out of outputs(LOGIN, "7")) {
      expect(out).to.not.match(/"pw"|\\"pw\\"|Value:\s+pw\b|value="pw"/);
    }
    for (const out of outputs(NESTED, "5")) {
      expect(out).to.not.include("FakePassword123!");
    }
    // Non-password values are still shown
    expect(run("step", LOGIN, "6")).to.include('fill("a@b.c")');
  });
});

describe("collapseCallLog()", () => {
  const { collapseCallLog } = require("../lib/describe");
  const retry = (wait) => [
    "retrying click action",
    ...(wait ? [`  waiting ${wait}ms`] : []),
    "  waiting for element to be visible, enabled and stable",
    "  element is not enabled",
  ];

  it("collapses repeated retry blocks, ignoring back-off waits", () => {
    const log = [
      "waiting for locator('#d')",
      "  locator resolved to <button disabled>",
      "attempting click action",
      "  waiting for element to be visible, enabled and stable",
      "  element is not enabled",
      ...retry(),
      ...retry(20),
      ...retry(100),
      "retrying click action",
      "  waiting 500ms",
    ];
    expect(collapseCallLog(log)).to.deep.equal([
      "waiting for locator('#d')",
      "  locator resolved to <button disabled>",
      "attempting click action",
      "  waiting for element to be visible, enabled and stable",
      "  element is not enabled",
      "retrying click action (×4)",
      "  waiting for element to be visible, enabled and stable",
      "  element is not enabled",
    ]);
  });

  it("keeps blocks whose details differ", () => {
    const log = [
      ...retry(),
      "retrying click action",
      "  element is not visible",
    ];
    expect(collapseCallLog(log)).to.deep.equal(log);
  });

  it("leaves a log without repeats unchanged", () => {
    const log = ["waiting for locator('#x')", "  waiting 100ms"];
    expect(collapseCallLog(log)).to.deep.equal(log);
  });
});
