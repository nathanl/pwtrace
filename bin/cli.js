#!/usr/bin/env node

const fs = require("fs");
const { Command, Option } = require("commander");
const showCommand = require("../lib/commands/show");
const summaryCommand = require("../lib/commands/summary");
const stepCommand = require("../lib/commands/step");
const consoleCommand = require("../lib/commands/console");
const domCommand = require("../lib/commands/dom");
const screenshotCommand = require("../lib/commands/screenshot");
const networkCommand = require("../lib/commands/network");
const triageCommand = require("../lib/commands/triage");
const compareCommand = require("../lib/commands/compare");
const { version } = require("../package.json");
const { setLimits } = require("../lib/trace");
const {
  CliError,
  EXIT_CODES,
  parseOptionalPositiveInt,
} = require("../lib/errors");

// Run a command action, mapping errors to the documented exit codes
function run(action) {
  return async (...args) => {
    try {
      await action(...args);
    } catch (err) {
      const message = String(err.message || err).replace(/^Error:\s*/, "");
      console.error(`Error: ${message}`);
      if (process.env.DEBUG && err.stack) console.error(err.stack);
      process.exitCode =
        err instanceof CliError ? err.exitCode : EXIT_CODES.USAGE;
    }
  };
}

// --format with its valid values; anything else exits 1. "table" is an
// alias for "text" on the commands whose text output is a table.
function formatOption({ table = false } = {}) {
  const choices = table ? ["table", "text", "json"] : ["text", "json"];
  return new Option("--format <format>", "Output format")
    .choices(choices)
    .default(table ? "table" : "text");
}

const program = new Command();

const WIDE_HELP =
  "Show the table in full instead of cutting it to fit the terminal (160 columns when not a terminal)";

program
  .name("pwtrace")
  .description(
    "Extract and analyze Playwright trace files from the command line",
  )
  .version(version)
  .option(
    "--max-entries <count>",
    "Max number of zip entries (default: 5000, env: PWTRACE_MAX_ENTRIES)",
  )
  .option(
    "--max-entry-size <bytes>",
    "Max uncompressed size per zip entry (default: 10485760, env: PWTRACE_MAX_ENTRY_SIZE)",
  )
  .option(
    "--max-total <bytes>",
    "Max total uncompressed zip size (default: 524288000, env: PWTRACE_MAX_TOTAL_UNCOMPRESSED)",
  )
  .addHelpText(
    "after",
    `
 TYPICAL WORKFLOW:
   1. Get overview:      pwtrace trace.zip
   2. Inspect failure:   pwtrace step trace.zip 4
   3. Check DOM state:   pwtrace dom trace.zip --step 4 --interactive
   4. View console:      pwtrace console trace.zip --step 4 --level error
   5. List screenshots:  pwtrace screenshot trace.zip --step 4 --list
   6. Get screenshot:    pwtrace screenshot trace.zip --step 4 --index 2

 COMMON PATTERNS:
   Quick diagnosis:      pwtrace trace.zip
   Failed step details:  pwtrace step trace.zip <N>
   All interactive UI:   pwtrace dom trace.zip --step <N> --interactive
   Find element:         pwtrace dom trace.zip --step <N> --selector "#login"
   Network failures:     pwtrace network trace.zip --failed
   Many traces at once:  pwtrace triage test-results/
   Flaky test:           pwtrace compare passing.zip failing.zip
   JSON for piping:      pwtrace show trace.zip --format json | jq '.actions'

 OUTPUT FORMATS:
   Most commands support --format json for programmatic use
   Examples: --format json, --format text, --format table

 LEARN MORE:
   pwtrace <command> --help    Show detailed help for any command
   https://github.com/nathanl/pwtrace

 EXIT CODES:
   0  Success (even if the trace's test FAILED; use --format json to check)
   1  Usage error, invalid arguments or mistyped command
   2  Trace could not be read or parsed, or lacks the requested data
   3  Requested step not found
`,
  );

program
  .command("show <tracefile>", { isDefault: true })
  .description("Show trace overview with action table highlighting failures")
  .addOption(formatOption({ table: true }))
  .option("--wide", WIDE_HELP)
  .option(
    "--slowest [n]",
    "List only the n slowest actions (default 10), slowest first, leaving out test steps",
  )
  .addHelpText(
    "after",
    `
 EXAMPLES:
   pwtrace trace.zip                  (show is default)
   pwtrace show trace.zip
   pwtrace show trace.zip --format json
   pwtrace show trace.zip --slowest 5   (where the time went)
 
 OUTPUT:
   Duration: 2.3s | Actions: 4
   Result: FAILED at step 4: Timeout 5000ms exceeded.
   
    # | Status | Action | Target          | Duration | Source | Error
   ─────────────────────────────────────────────────────────────────────────────────────
    1 | ✓      | goto   | /users/login    | 209ms    | —      |
    2 | ✓      | fill   | "Email Address" | 21ms     | —      |
    3 | ✓      | fill   | "Password"      | 18ms     | —      |
    4 | ✗      | click  | "Sign In"       | 5000ms   | —      | Timeout 5000ms exceeded.
 
 NOTES:
   - "Source" shows the test file:line that made each call, when the trace
     has source info (recorded with tracing option sources: true)
   - Shows "—" when source info is not available, and "file:line*"
     when the trace has only the line of the test step the call is in
   - "Tab" column appears when the trace has more than one page
   - Target shows locators as you'd write them, fill values (passwords
     redacted), wait times, and URL patterns. A CSS locator narrowed by
     .and(getBy...) shows just the getBy part (in full in step and JSON)
   - Duration runs from the start of the trace to the end of its last step
   - Step numbers count every row (newPage, test steps and hooks, internal
     calls), so they differ from your test's own steps. Use them with
     other commands
   - Playwright Test traces also list hooks, test.step blocks and
     assertions, and errors outside any step ("Error (not in any step)")
   - A group's (hook's, test step's) title is its Target; the actions in
     it are indented under it in the Action column
   - The table is cut to fit the terminal (160 columns when piped), cells
     ending in "…"; columns wide for only a few rows are cut first, and
     Error is left out when nothing failed. --wide shows it in full
   - Result: Playwright Test traces record whether the test failed; for
     other traces, the run FAILED if its last action did. Other failed
     actions are "(recovered)": the test carried on. A test step is ✗
     when the failure was inside it ("step N failed")
   - "Close to timeout" lists actions that passed using 70% or more of
     their timeout: they'd fail on a slightly slower run (flaky tests)
   - The Result line says which step failed and why; recovered errors
     are listed under it, grouped by message, with a note for common
     kinds (a navigation race: usually harmless; an invalid selector:
     probably a test bug)
   - A bare "Expect failed" is replaced by what was expected, e.g.
     Expected #status to have text "Welcome", received "Not found"
`,
  )
  .action(run(showCommand));

program
  .command("summary <tracefile>")
  .description("Quick stats overview (duration, actions, console, screenshots)")
  .addOption(formatOption())
  .addHelpText(
    "after",
    `
 EXAMPLES:
   pwtrace summary trace.zip
   pwtrace summary trace.zip --format json
 
 OUTPUT:
   Trace Summary
   ────────────────────────────────────────
   Duration:     1.3s
   Result:       FAILED at step 25: Timeout 5000ms exceeded.
   Recovered:    1× evaluateExpression: Execution context was destroyed
                 (navigation; usually harmless) — step 7
   Near timeout: step 21 expect: 4.7s of 5.0s (94%) — #status to.be.visible
   Actions:      25 (1 goto, 2 fill, 8 click, 12 expect)
   Console:      13 messages (1 errors, 0 warnings, 12 logs, 0 other)
   Page errors:  1 uncaught (see: pwtrace console <trace> --level error)
   Screenshots:  37 captured
`,
  )
  .action(run(summaryCommand));

program
  .command("step <tracefile> <stepNumber>")
  .description(
    "Deep dive into a specific step (status, selector, error, console)",
  )
  .addOption(formatOption())
  .addHelpText(
    "after",
    `
 EXAMPLES:
   pwtrace step trace.zip 4
   pwtrace step trace.zip 4 --format json
 
 OUTPUT:
   Step 4: click
   Test Step: Click non-existent button
   Source: /path/to/test/homepage_test.ts:25
   Status:   FAILED (timeout)
   Duration: 5.0s
   Locator:  getByRole('button', { name: 'Sign In' })
   Selector: internal:role=button[name="Sign In"i]
   
   Error:
     Timeout 5000ms exceeded.
   
   Call Log:
     waiting for locator('button:has-text("Sign In")')
       locator resolved to <button disabled type="submit">Sign In</button>
       element is not enabled

   Console Errors (during this step):
     [error] +0.12s  Cannot read property 'id' of undefined
 
 TIP:
   Use 'pwtrace show' to see all step numbers, then drill into specific steps
 
 NOTES:
   - Source shows the full file path when available, and says when it's
     the line of the test step the call is in
   - Repeated retries in the call log are collapsed, e.g.
     "retrying click action (×5)"; --format json has every line
`,
  )
  .action(run(stepCommand));

program
  .command("console <tracefile>")
  .description("Show console output (logs, warnings, errors)")
  .option(
    "--level <level>",
    "Minimum level: error, warning, info, debug",
    "info",
  )
  .option(
    "--step <number>",
    "Show messages logged during a step (until the next step starts)",
  )
  .addOption(formatOption())
  .addHelpText(
    "after",
    `
 EXAMPLES:
   pwtrace console trace.zip
   pwtrace console trace.zip --level error
   pwtrace console trace.zip --step 4
   pwtrace console trace.zip --step 4 --level warning
 
 OUTPUT:
   [warning] 1.44s  GPU stall due to ReadPixels (×4, last at 1.52s)
   [error  ] 2.00s  Cannot read property 'id' of undefined
             at https://example.com/assets/app.js:212
 
 Times are seconds since the trace started. A message repeated in a row
 is shown once with a count; errors show where they were logged (JSON
 has a location for every message). Uncaught page errors
 (exceptions, unhandled rejections) are included as errors whose text
 starts with "Uncaught". Logged objects show only the browser's preview
 (e.g. {user: Object, n: 3}): the trace doesn't have their contents.

 LEVELS:
   error    - Errors and failed console.assert calls
   warning  - Warnings and errors
   info     - Everything except console.debug (default)
   debug    - Everything
`,
  )
  .action(run(consoleCommand));

program
  .command("dom <tracefile>")
  .description(
    "Show DOM state at a specific step (useful for debugging element issues)",
  )
  .requiredOption("--step <number>", "Step number to show DOM for (required)")
  .option("--action", "Show DOM during the action (matches GUI 'Action' tab)")
  .option("--after", "Show DOM after the action completes")
  .option(
    "--interactive",
    "Show only interactive elements (buttons, inputs, links, etc.)",
  )
  .option(
    "--selector <selector>",
    'Find elements by CSS selector (also :contains("text"))',
  )
  .option("--raw", "Show full DOM without simplification")
  .addOption(formatOption())
  .addHelpText(
    "after",
    `
 SNAPSHOT TIMING:
   (default)  Before action starts (matches GUI 'Before' tab)
   --action   During the action (matches GUI 'Action' tab)
   --after    After action completes (matches GUI 'After' tab)
   
   These match the three tabs in the Playwright Trace Viewer.
   Note: --action and --after are mutually exclusive.

 EXAMPLES:
   pwtrace dom trace.zip --step 4
   pwtrace dom trace.zip --step 4 --action
   pwtrace dom trace.zip --step 4 --after
   pwtrace dom trace.zip --step 4 --interactive
   pwtrace dom trace.zip --step 4 --selector button
   pwtrace dom trace.zip --step 4 --selector "#submit-btn"
   pwtrace dom trace.zip --step 4 --selector 'form button:contains("Sign in")'
   pwtrace dom trace.zip --step 4 --interactive --selector "#login *"
   pwtrace dom trace.zip --step 4 --raw
 
 OUTPUT:
   DOM at step 4 (before)
   URL: https://example.com/login
   ────────────────────────────────────────
   
   <html>
     <body>
       <button id="submit-btn">Sign In</button>
       <input type="text" placeholder="Email" />
     </body>
   </html>
 
 USE CASES:
   Element not found?     Use --interactive to see what's clickable
   Wrong selector?        Use --selector to test if element exists
   State changed?         Compare --step N vs --step N --after
   Page navigated?        Use --action to see DOM during navigation
   Need raw HTML?         Use --raw for unprocessed DOM

 NOTES:
   - With --action or --after, the element the step acted on is marked
     <!-- ← target --> ("target": true in --selector/--interactive JSON)
   - Simplified output keeps only the main attributes (id, class, name,
     type, href, value, role, aria-label, test IDs such as data-testid,
     ...), and leaves out whitespace-only text and Playwright's <base>.
     --selector and --interactive list every attribute of each match
   - With --action, a step with no action snapshot exits 2: only some
     actions (e.g. click, fill) record one
   - --interactive with --selector lists interactive elements that match
   - --raw only applies to the full DOM (not --interactive or --selector)
`,
  )
  .action(run(domCommand));

program
  .command("screenshot <tracefile>")
  .description("Extract screenshot from trace to JPEG file")
  .requiredOption("--step <number>", "Step number (required)")
  .option(
    "--list",
    "List the screenshots taken during the step, and the nearest before and after it, with timing info",
  )
  .option("--all", "With --list, list every screenshot in the trace")
  .option("--index <number>", "Extract specific screenshot by index")
  .addOption(formatOption())
  .option(
    "--output <dir>",
    "Output directory, created if needed (default: current directory)",
  )
  .option("--base64", "Output base64-encoded image data instead of saving file")
  .option("--binary", "Output raw binary image data to stdout (for piping)")
  .option(
    "--all-pages",
    "Include screenshots from all tabs (default: only the step's tab)",
  )
  .addHelpText(
    "after",
    `
 WORKFLOW:
   1. List available screenshots for a step
   2. Choose which screenshot to extract by index

 --list shows the screenshots taken during the step and the nearest one
 before and after it; --all lists every one. Indexes are the same either
 way. Times in the list are ms since the trace started.
 
 EXAMPLES:
   # List available screenshots for step 2
   pwtrace screenshot trace.zip --step 2 --list
   
   # List in JSON format
   pwtrace screenshot trace.zip --step 2 --list --format json
   
   # Extract specific screenshot by index
   pwtrace screenshot trace.zip --step 2 --index 2
   
   # Extract as base64 (useful for LLMs)
   pwtrace screenshot trace.zip --step 2 --index 2 --base64
   
   # Extract as binary (for piping)
   pwtrace screenshot trace.zip --step 2 --index 2 --binary > output.jpg

   # Extract and describe the file (path, size, dimensions) as JSON
   pwtrace screenshot trace.zip --step 2 --index 2 --format json
 
 OUTPUT FILES:
   --step 2 --index 5  saves as: step-2-screenshot-5.jpeg
 
 NOTES:
   - Must specify either --list or --index (not both)
   - --base64 and --binary only work with --index, and not together
   - --binary can't be used with --output or --format json
   - Use --list first to see available screenshots and their timing
   - With several tabs, only the step's tab is listed; add --all-pages
     to see all (use the same flag with --index)
`,
  )
  .action(run(screenshotCommand));

program
  .command("network <tracefile>")
  .description("Show network requests (method, URL, status, duration)")
  .option(
    "--failed",
    "Show only failed requests (status >= 400 or no response), with failure reason and response body",
  )
  .option("--wide", WIDE_HELP)
  .option(
    "--full-urls",
    "Show URLs in full (query strings and data: URLs are cut after 40 characters)",
  )
  .option(
    "--no-group",
    "With --failed, list every failed request (repeats are grouped by default)",
  )
  .option(
    "--step <number>",
    "Show only requests made during a step (until the next step starts)",
  )
  .addOption(formatOption({ table: true }))
  .addHelpText(
    "after",
    `
 EXAMPLES:
   pwtrace network trace.zip
   pwtrace network trace.zip --failed
   pwtrace network trace.zip --step 4
   pwtrace network trace.zip --format json
 
 OUTPUT:
    Time  | Step | Method | URL                           | Status | Duration
   ──────────────────────────────────────────────────────────────────────────
    1.44s | 4    | GET    | https://example.com/login     | 200    | 72ms
    1.47s | 4    | GET    | https://example.com/app.css   | 200    | 17ms
    1.61s | 8    | POST   | https://example.com/api/login | 401 ✗  | 238ms

 Time is when the request started, in seconds since the trace started.
 Step is the step running when the request started. Query strings (often
 long signed tokens) are cut after 40 characters: --full-urls shows them.

 --failed lists repeats together: the same method, result and URL, but
 for IDs in its path (UUIDs, numbers, random tokens) and its query, e.g.
   20× GET https://cdn.example.com/uploads/*.jpg?… → ✗ net::ERR_ABORTED
 --full-urls groups only identical URLs; --no-group lists every request.
 net::ERR_ABORTED means the browser cancelled the request (the page
 navigated or closed), which is rarely the cause of a failure.
 
 USE CASES:
   API failures?          Use --failed to see only errors
   Slow requests?         Check duration column
   Missing requests?      Look for expected URLs
`,
  )
  .action(run(networkCommand));

program
  .command("triage <paths...>")
  .description(
    "Sort many traces (files, or folders searched for .zip files) by what went wrong",
  )
  .option("--failed", "List only traces that failed or couldn't be read")
  .option("--wide", WIDE_HELP)
  .addOption(formatOption({ table: true }))
  .addHelpText(
    "after",
    `
 EXAMPLES:
   pwtrace triage test-results/
   pwtrace triage test-results/ --failed
   pwtrace triage a.zip b.zip --format json

 OUTPUT:
   3 traces: 1 failed, 2 passed (1 with recovered errors)
   1 trace with steps close to timeout, 1 with console errors

    Trace     | Result | Duration | Step | Recovered | Near timeout | Console errors | Error
   ───────────────────────────────────────────────────────────────────────────────────────────
    login.zip | FAILED | 5.6s     | 27   | 1         |              | 2              | Expected #status …
    cart.zip  | PASSED | 3.1s     |      | 13        | 1            |                |
    home.zip  | PASSED | 1.2s     |      |           |              |                |

 Worst first: traces that couldn't be read (UNREADABLE, with the reason),
 failed, passed with recovered errors, near timeouts or console errors,
 then clean passes. Step and Error say where and why a trace failed.
 Recovered, Near timeout and Console errors are counts; see show and
 console for each trace. JSON has the totals and a record per trace.
`,
  )
  .action(run(triageCommand));

program
  .command("compare <a> <b>")
  .description(
    "Compare two runs of the same test (e.g. passing A, failing B): where they first differ",
  )
  .option("--wide", WIDE_HELP)
  .addOption(formatOption())
  .addHelpText(
    "after",
    `
 EXAMPLES:
   pwtrace compare passing.zip failing.zip
   pwtrace compare passing.zip failing.zip --format json

 OUTPUT:
   A: passing.zip  190ms, 5 actions  PASSED
   B: failing.zip  2.1s, 7 actions  FAILED at step 7: Expected #status ...

   Steps: 3 matched, 0 only in A, 0 only in B (matched by test step, ...)

   First difference:
    A #  | A                                      | B #  | B
   ──────────────────────────────────────────────────────────────────────
    2–4  | ✓ evaluateExpression ready() (10ms) ×3 | 2–6  | ✓ ... ×5
    5    | ✓ expect #status to.have.text (100ms)  | 7    | ✗ ... (2.0s)

   Order changed (happened at a different point among the matched steps):
     GET http://127.0.0.1/api/status/* → 200: A step 2, B step 7  ← before
     the failing step in one run only

   Outcome differs at A step 5, B step 7: expect #status to.have.text
     A: ✓ passed in 100ms (5% of its 2.0s timeout)
     B: ✗ failed in 2.0s (100% of its 2.0s timeout): Expected ...

   Timing (waiting steps that took 2× as long and 200ms+ more):
     expect #status to.have.text: A step 5 100ms, B step 7 2.0s

 Step numbers differ between runs, so steps are matched by what they did:
 their test step, action and locator or URL. Typed values, ports,
 queries, and emails, IDs and tokens in URLs and step titles are
 ignored. Repeats in a row, e.g. a check retried until it passes, count
 as one ("×3"). Steps at the same point that differ only in quoted text
 that looks generated (with a 3+ digit number, e.g. 'Alpha Town 14562'
 and 'Beta 16834') are matched too, marked "≈"; 'Add X' and 'Add Y'
 are different steps.

 The sections, each shown only when it has something to say:
   First difference   The first step only one run did, or that passed in
                      one and failed in the other, with the steps around it
   Outcome differs    The first matched step that passed in one run and
                      failed in the other, with its duration and share of
                      its timeout in each: little to spare in A and a
                      timeout in B points to a timing threshold
   Order changed      Responses, failed requests and console errors that
                      happened during a different (matched) step: a race
                      shows up as order, not duration. Those that came
                      before the failing step in only one run are marked
   Different result   The same request with a different result in each
                      run (e.g. a different error), grouped
   Only in A / B      Responses and failed requests one run had and the
                      other didn't (for A, up to where B failed), and
                      console errors only B had
   Timing             Waiting steps (assertions, navigation, waits) that
                      took 2× as long and 200ms more; smaller changes are
                      normal variation between runs
`,
  )
  .action(run(compareCommand));

// Apply global limit flags once they have been parsed
program.hook("preAction", (thisCommand) => {
  const opts = thisCommand.opts();
  try {
    setLimits({
      maxEntries: parseOptionalPositiveInt(opts.maxEntries, "--max-entries"),
      maxEntrySize: parseOptionalPositiveInt(
        opts.maxEntrySize,
        "--max-entry-size",
      ),
      maxTotal: parseOptionalPositiveInt(opts.maxTotal, "--max-total"),
    });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(EXIT_CODES.USAGE);
  }
});

// Number of single-character edits to turn a into b
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length];
}

// "show" is the default command, so commander reads any unknown first word
// as a trace file ("pwtrace sumary t.zip" -> show with two arguments).
// Catch words that are probably mistyped commands, and say so: those close
// to a command name, and those followed by a trace file. Anything else
// (e.g. "pwtrace mytrace") is left to show to report as a missing file.
function checkCommandName(argv) {
  const valueOptions = new Set(
    program.options.filter((o) => o.required || o.optional).map((o) => o.long),
  );
  let wordIndex = -1;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") return;
    if (arg.startsWith("-")) {
      if (valueOptions.has(arg)) i++;
      continue;
    }
    wordIndex = i;
    break;
  }
  if (wordIndex < 0) return;
  const word = argv[wordIndex];

  const names = program.commands.map((c) => c.name());
  const looksLikeFile = (arg) =>
    /[\\/]/.test(arg) || /\.zip$/i.test(arg) || fs.existsSync(arg);
  if (names.includes(word) || word === "help" || looksLikeFile(word)) return;

  const closest = names
    .map((name) => ({ name, distance: editDistance(word, name) }))
    .sort((a, b) => a.distance - b.distance)[0];
  const isClose =
    closest && closest.distance <= Math.max(2, Math.floor(word.length / 3));
  const traceFollows = argv
    .slice(wordIndex + 1)
    .some((arg) => !arg.startsWith("-") && looksLikeFile(arg));
  if (!isClose && !traceFollows) return;
  const hint = isClose
    ? `Did you mean 'pwtrace ${closest.name}'?`
    : `Commands: ${names.join(", ")} (see pwtrace --help)`;
  console.error(`Error: '${word}' is not a command or a trace file. ${hint}`);
  process.exit(EXIT_CODES.USAGE);
}

checkCommandName(process.argv.slice(2));
program.parseAsync();
