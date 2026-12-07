// Records test/fixtures/multi-page.zip (or the given output file).
// Deterministic and offline: serves pages from a local server.
// Covers two tabs (screencast frames from both), an iframe, a console error
// logged 1.5s after a click, a 500 response from the second tab, and a
// failing click on the first tab after the second tab was used.
//
// Steps:
//   1 newPage (tab 1)         6 goto /form (tab 2)
//   2 goto / (tab 1)          7 fill #name (tab 2)
//   3 click #delayed (tab 1)  8 click #save (tab 2) -> POST /api/save 500
//   4 waitForTimeout 2000     9 click button in iframe (tab 1)
//   5 newPage (tab 2)        10 click #loadd (tab 1, typo) -> fails
//
// Records with the installed Playwright unless PWTRACE_PLAYWRIGHT points to
// another Playwright package directory, e.g. to record the older trace
// format with Playwright 1.57 (see "Test fixtures" in README.md).
//
// Usage: node test/record-multi-page.js [output.zip]
const http = require("http");
const path = require("path");
const { chromium } = require(process.env.PWTRACE_PLAYWRIGHT || "playwright");

const OUT = path.resolve(
  process.argv[2] || path.join(__dirname, "fixtures", "multi-page.zip"),
);

const HOME = `<!doctype html>
<html><head><title>Home</title></head>
<body>
  <h1>Home</h1>
  <button id="delayed" onclick="later()">Delayed error</button>
  <button id="load">Load</button>
  <iframe id="fr" src="/frame" width="300" height="80"></iframe>
  <script>
    function later() {
      setTimeout(() => console.error("delayed error after click"), 1500);
    }
  </script>
</body></html>`;

const FRAME = `<!doctype html>
<html><body>
  <p id="inframe">Inside the frame</p>
  <button id="inframe-btn" onclick="this.textContent='Clicked'">Frame button</button>
</body></html>`;

const FORM = `<!doctype html>
<html><head><title>Form</title></head>
<body>
  <h1>Form</h1>
  <input id="name" placeholder="Name">
  <button id="save" onclick="save()">Save</button>
  <div id="result"></div>
  <script>
    async function save() {
      const r = await fetch("/api/save", { method: "POST" });
      document.getElementById("result").textContent = "save " + r.status;
    }
  </script>
</body></html>`;

const server = http.createServer((req, res) => {
  const html = (body) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(body);
  };
  if (req.url === "/") return html(HOME);
  if (req.url === "/frame") return html(FRAME);
  if (req.url === "/form") return html(FORM);
  if (req.url === "/api/save") {
    res.writeHead(500, { "content-type": "text/plain" });
    return res.end("database unavailable");
  }
  res.writeHead(404);
  res.end();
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
  try {
    const page1 = await context.newPage();
    await page1.goto(`${base}/`);
    await page1.click("#delayed");
    await page1.waitForTimeout(2000);
    const page2 = await context.newPage();
    await page2.goto(`${base}/form`);
    await page2.fill("#name", "Ada");
    await page2.click("#save");
    await page1.frameLocator("#fr").locator("#inframe-btn").click();
    await page1.click("#loadd", { timeout: 1000 });
  } catch (e) {
    console.log("Expected failure:", e.message.split("\n")[0]);
  }
  await context.tracing.stop({ path: OUT });
  await browser.close();
  server.close();
  console.log(`Trace saved to: ${OUT}`);
})();
