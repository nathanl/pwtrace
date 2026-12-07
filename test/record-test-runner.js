// Records Playwright Test traces: the zips the test runner writes with
// `trace: "on"`, which hold one <n>-trace.trace per browser context plus
// test.trace (the runner's hooks, fixtures, steps and assertions).
// Deterministic and offline: the tests use a page from a local server.
//
// Two tests, two traces:
//   <out>.zip       - fails on a locator assertion. Has an action in
//                     beforeEach, nested test.step blocks, an assertion with
//                     no browser call (expect(n).toBe), a console error and
//                     a 404 response
//   <out>-throw.zip - fails with an error thrown outside any step, so no
//                     action failed
//
// Usage: node test/record-test-runner.js [output.zip]
//   (default test/fixtures/runner.zip, and runner-throw.zip beside it)
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const PLAYWRIGHT = path.dirname(require.resolve("playwright/package.json"));
const OUT = path.resolve(
  process.argv[2] || path.join(__dirname, "fixtures", "runner.zip"),
);

const PAGE = `<!doctype html>
<html><head><title>Runner</title></head>
<body>
  <input id="user" placeholder="Username">
  <button id="go" onclick="go()">Go</button>
  <p id="status">Waiting</p>
  <script>
    function go() {
      console.error("Lookup failed");
      fetch("/api/missing").then(() => {
        document.getElementById("status").textContent = "Not found";
      });
    }
  </script>
</body></html>`;

// Line numbers matter: tests check the source lines of these calls
const SPEC = (playwright) => `const { test, expect } = require(${JSON.stringify(
  path.join(playwright, "test"),
)});

test.beforeEach(async ({ page }) => {
  await page.goto(process.env.RUNNER_URL);
});

test("fails on an assertion", async ({ page }) => {
  await test.step("log in", async () => {
    await page.fill("#user", "alice");
    await test.step("submit", async () => {
      await page.click("#go");
    });
  });
  expect(1 + 1).toBe(2);
  await expect(page.locator("#status")).toHaveText("Welcome", {
    timeout: 500,
  });
});

test("fails with a thrown error", async ({ page }) => {
  await page.click("#go");
  throw new Error("Something broke outside any step");
});
`;

const CONFIG = (playwright) => `module.exports = require(${JSON.stringify(
  path.join(playwright, "test"),
)}).defineConfig({
  testDir: ".",
  outputDir: "./results",
  workers: 1,
  retries: 0,
  reporter: "line",
  use: { trace: "on" },
});
`;

const server = http.createServer((req, res) => {
  if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(PAGE);
  } else {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  }
});

// Run the tests (asynchronously, so this process's server can answer them)
function runTests(dir) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(PLAYWRIGHT, "cli.js"), "test"],
      {
        cwd: dir,
        stdio: "inherit",
        env: {
          ...process.env,
          RUNNER_URL: `http://127.0.0.1:${server.address().port}/`,
        },
      },
    );
    // Both tests fail on purpose, so the exit status is ignored
    child.on("exit", resolve);
    child.on("error", reject);
  });
}

server.listen(0, "127.0.0.1", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-runner-"));
  try {
    fs.writeFileSync(
      path.join(dir, "playwright.config.js"),
      CONFIG(PLAYWRIGHT),
    );
    fs.writeFileSync(path.join(dir, "runner.spec.js"), SPEC(PLAYWRIGHT));
    await runTests(dir);
    const traces = {
      "fails-on-an-assertion": OUT,
      "fails-with-a-thrown-error": OUT.replace(/\.zip$/, "-throw.zip"),
    };
    const results = fs.readdirSync(path.join(dir, "results"));
    for (const [test, out] of Object.entries(traces)) {
      const found = results.find((d) => d.includes(test));
      if (!found) throw new Error(`No results for "${test}"`);
      fs.copyFileSync(path.join(dir, "results", found, "trace.zip"), out);
      console.log(`Wrote ${out}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.close();
  }
});
