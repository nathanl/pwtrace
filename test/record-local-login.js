// Records test/fixtures/local-login.zip with the installed Playwright version.
// Deterministic and offline: serves a small login page from a local server.
// Covers nested tracing groups, goto/fill/click, console log/warn/error,
// a 401 request with an Authorization header, and a failing click.
//
// Usage: node test/record-local-login.js
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");

const OUT = path.join(__dirname, "fixtures", "local-login.zip");

const PAGE = `<!doctype html>
<html><head><title>Login</title></head>
<body>
  <h1>Sign in</h1>
  <form id="login" onsubmit="event.preventDefault(); go()">
    <input id="email" placeholder="Email Address">
    <input id="password" type="password" placeholder="Password">
    <button id="submit" type="submit">Sign In</button>
  </form>
  <div id="msg"></div>
  <script>
    console.log("page loaded");
    console.warn("deprecated thing");
    async function go() {
      const r = await fetch("/api/login", {
        method: "POST",
        headers: { Authorization: "Bearer secret" },
      });
      document.getElementById("msg").textContent = "status " + r.status;
      console.error("login failed: " + r.status);
    }
  </script>
</body></html>`;

const server = http.createServer((req, res) => {
  if (req.url === "/api/login") {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end('{"error":"bad credentials"}');
  }
  res.writeHead(200, { "content-type": "text/html" });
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
    await page.fill("#password", "pw");
    await page.click("#submit");
    await page.waitForSelector("#msg:has-text('status')");
    await context.tracing.groupEnd();
    await context.tracing.groupEnd();
    await page.click("button#does-not-exist", { timeout: 1000 });
  } catch (e) {
    console.log("Expected failure:", e.message.split("\n")[0]);
  }
  await context.tracing.stop({ path: OUT });
  await browser.close();
  server.close();
  console.log(`Trace saved to: ${OUT}`);
})();
