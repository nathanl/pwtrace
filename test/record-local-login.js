// Records test/fixtures/local-login.zip (or the given output file).
// Deterministic and offline: serves a small login page from a local server.
// Covers nested tracing groups, goto/fill/click, console log/warn/error,
// an uncaught page error, a 401 request with an Authorization header,
// a request with no response (blocked port), live form state (typed values,
// a password, a checkbox checked by script), a link, a hidden input, and a
// failing click. The page sets a (fake) session cookie, which the browser
// sends with later requests. --pass skips the failing click, for a trace
// whose result is PASSED.
//
// Records with the installed Playwright unless PWTRACE_PLAYWRIGHT points to
// another Playwright package directory, e.g. to record the older trace
// format with Playwright 1.57 (see "Test fixtures" in README.md).
//
// Usage: node test/record-local-login.js [--pass] [output.zip]
//   node test/record-local-login.js
//   node test/record-local-login.js --pass test/fixtures/local-login-pass.zip
const http = require("http");
const path = require("path");
const { chromium } = require(process.env.PWTRACE_PLAYWRIGHT || "playwright");

const args = process.argv.slice(2);
const PASS = args.includes("--pass");
const OUT = path.resolve(
  args.find((a) => !a.startsWith("--")) ||
    path.join(__dirname, "fixtures", "local-login.zip"),
);

const PAGE = `<!doctype html>
<html><head><title>Login</title></head>
<body>
  <h1>Sign in</h1>
  <form id="login" onsubmit="event.preventDefault(); go()">
    <input id="email" placeholder="Email Address">
    <label>Password <input id="password" type="password" placeholder="Password"></label>
    <input type="hidden" name="csrf" value="token123">
    <label><input id="remember" type="checkbox"> Remember me</label>
    <button id="submit" type="submit">Sign In</button>
  </form>
  <div id="msg"></div>
  <a href="/help">Help</a>
  <script>
    console.log("page loaded");
    console.warn("deprecated thing");
    async function go() {
      const r = await fetch("/api/login", {
        method: "POST",
        headers: { Authorization: "Bearer secret" },
      });
      // Port 1 is blocked by Chromium: a request that never gets a response
      await fetch("http://127.0.0.1:1/unreachable").catch(() => {});
      document.getElementById("remember").checked = true;
      document.getElementById("msg").textContent = "status " + r.status;
      console.error("login failed: " + r.status);
      setTimeout(() => {
        throw new Error("boom after login");
      }, 0);
    }
  </script>
</body></html>`;

const server = http.createServer((req, res) => {
  if (req.url === "/api/login") {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end('{"error":"bad credentials"}');
  }
  res.writeHead(200, {
    "content-type": "text/html",
    "set-cookie": "session=fake-session-id; Path=/",
  });
  res.end(PAGE);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const context = await browser.newContext();
  await context.tracing.start({
    screenshots: true,
    snapshots: true,
    sources: true,
  });
  const page = await context.newPage();
  try {
    await context.tracing.group("Login flow");
    await context.tracing.group("Open page");
    await page.goto(`${base}/login`);
    await context.tracing.groupEnd();
    await context.tracing.group("Submit credentials");
    await page.fill("#email", "a@b.c");
    await page.getByLabel("Password").fill("FakePassword123!");
    await page.click("#submit");
    await page.waitForSelector("#msg:has-text('status')");
    await context.tracing.groupEnd();
    await context.tracing.groupEnd();
    if (!PASS) await page.click("button#does-not-exist", { timeout: 1000 });
  } catch (e) {
    console.log("Expected failure:", e.message.split("\n")[0]);
  }
  await context.tracing.stop({ path: OUT });
  await browser.close();
  server.close();
  console.log(`Trace saved to: ${OUT}`);
})();
