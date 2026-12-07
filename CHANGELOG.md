# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-07

### Added

- `compare <a> <b>` compares two runs of the same test, e.g. a passing and a failing one. Steps are matched by what they did (test step, action, locator or URL), ignoring values that change from run to run (emails, IDs and tokens in step titles and URLs, ports, queries), as step numbers differ between runs; repeats such as polling count once. It shows the first difference side by side, responses, failed requests and console errors that happened at a different point (a race shows up as a change of order, especially across the failing step), those only one run had, and waiting steps whose duration changed by 2× and 200ms or more. Steps at the same point that differ only in quoted text that looks generated (a number of 3 or more digits, e.g. a link named `'Alpha Town 14562'` in one run and `'Beta 16834'` in the other) are matched, marked `≈`, and listed when the runs otherwise did the same; "Outcome differs" pairs the first step that passed in one run and failed in the other, with its share of its timeout in each; and a request with a different result in each run is listed once, under "Different result"
- `triage <paths...>` reads many traces at once (files, or folders searched for `.zip` files) and lists them worst first: unreadable, failed (with the step and why), passed with recovered errors, near timeouts or console errors, then clean passes. `--failed` lists only the failures; JSON has totals and a record per trace
- `show` and `summary` list actions that passed but used 70% or more of their timeout ("Close to timeout" / "Near timeout"), e.g. `step 27 expect: 4.7s of 5.0s (94%)`: they'd fail on a slightly slower run, so they're likely causes of flaky failures. JSON has `near_timeouts`
- `show --slowest [n]` lists only the `n` slowest actions (default 10), slowest first, with the test step each is in, to find where a test's time went. Test steps are left out. JSON has just those actions, and `slowest`
- `console` shows a message logged several times in a row once, e.g. `polling (×5, last at 2.10s)`, and shows where errors were logged (`at https://example.com/app.js:212`). JSON messages have a `location` (`url`, `line`, `column`, counted from 1) and still list every repeat. Empty values in logged objects' previews show as `""` (`{3: "", 6: Object}`)
- `show` sizes its columns by their content: a column made wide by a few long cells (e.g. Error, with one failure in a long run) is narrowed first, leaving the room to columns that need it, such as Target. A column with nothing in it (Error, when nothing failed) is left out, and lines have no trailing spaces (`--wide` padded every row to the longest error)
- `show` and `summary` say why the test failed on the result line: `Result: FAILED at step 27: <first line of its error>`, so the table's Error column, which is cut to fit, isn't needed to see it. `show`'s header is now two lines (`Duration | Actions`, then `Result`)
- `show` and `summary` list recovered errors under the result, grouped by action and message with the steps they happened at, and note common kinds: "Execution context was destroyed" (a navigation race; usually harmless) and invalid selectors (probably a test bug, as they can never match). JSON `recovered_errors` entries have a `note`
- `console` says when messages include logged objects or arrays, which the trace only records as the browser's one-level preview (e.g. `{user: Object, n: 3}`), so their contents can't be shown. JSON messages have `object_preview`
- Playwright Test traces: the zips the test runner writes (`trace: 'on'`, `retain-on-failure`, ...), which hold `test.trace` and a `<n>-trace.trace` per browser context instead of `trace.trace`, were rejected as "missing trace.trace entry". pwtrace now reads them, merging the runner's record into the steps: hooks and `test.step()` blocks appear as test step rows around the actions they ran, assertions with no browser call (e.g. `expect(n).toBe(2)`) are listed, a failed assertion shows the runner's full error (first line in `show`, all of it in `step`), and a test that fails outside any step (an error thrown in the test body, a test timeout) is FAILED, with the error printed by `show` and `summary` and listed in their JSON as `errors_outside_steps`
- Support for traces from Playwright 1.65.1 and later (trace format v10), which store screencast frames under `screencast/` and identify DOM snapshots by call ID and phase
- `test/record-local-login.js` records a deterministic, offline fixture trace (`test/fixtures/local-login.zip`)
- `console`, `step` and `summary` now include uncaught page errors (exceptions and unhandled promise rejections) as errors starting with "Uncaught". JSON console output has a `kind` field (`console` or `pageerror`); `summary` JSON has `console.page_errors`
- `step` shows Playwright's call log for the action ("Call Log" section; `call_log` in JSON), which explains timeouts: no match, several matches, element disabled, hidden or covered
- `network --failed` shows the failure reason for requests that got no response (e.g. `net::ERR_CONNECTION_REFUSED`) and text response bodies (also as `failure` and `response_body` in JSON)
- Traces with several pages (tabs): `show` adds a "Tab" column, `step` shows the step's tab, and JSON output has a `tab` field
- `screenshot --all-pages` lists screenshots from every tab
- `network` shows each request's start time and the step (and tab) it was made during, sorted by start time; `--step N` shows requests from one step. JSON output has `time_ms`, `step` and `tab`
- `show` targets are more informative: locators in test syntax (e.g. `getByRole('button', { name: 'Save' })` instead of `internal:role=button[name="Save"i]`), `fill` values, `press` keys, `waitForTimeout` durations, `waitForFunction` expressions and `waitForURL` patterns. Playwright's internal `__waitInfo__` step is shown as `waitForNavigation`. JSON output keeps the raw `selector`. Strings containing `'` are double-quoted rather than escaped, and in the table a CSS locator narrowed with `.and(getBy…)` (e.g. `locator('input,textarea').and(getByLabel('Email'))`) shows just the `getBy…` part; `step` and JSON show it in full
- `step` shows "Locator" (readable form of the selector) and "Value" (text entered by `fill`/`type`) lines; JSON `params` has `locator` and `value`
- `step` lists failed requests made during the step ("Failed Requests"; `failed_requests` in JSON)
- `dom --selector` supports any CSS selector (attribute selectors, combinators, selector lists, pseudo-classes) and `:contains("text")`, using `css-select`. Previously anything but a tag, `#id` or `.class` silently matched nothing; invalid selectors now exit 1 with an error
- `dom` shows iframe contents inside their `<iframe>` elements, and `--selector`/`--interactive` search them
- `dom` shows live form state (typed values, checked boxes, selected options) instead of the original HTML attributes
- `dom` marks the element the step acted on: `<!-- ← target -->` in the tree, "(target of this step)" in `--selector`/`--interactive` listings, `"target": true` in their JSON
- `screenshot --index --format json` prints the extracted screenshot's path (or data URI with `--base64`), size and dimensions
- `dom --interactive --selector <sel>` lists the interactive elements that match the selector
- `show` and `network` accept `--format text` as well as `table`
- `console --level debug` shows `console.debug` messages. The default level (`info`) hides them, and now says how many it hid

### Fixed

- `step --format json` and the actions in `show --format json` had `"failed_step": null` on every action; it's now only on groups, the only actions it applies to
- `Duration` in `show` and `summary` (`duration_ms` in JSON) ran from the first action's start, not the trace's, so it was shorter than the end of the last step as shown by other commands, which time from the trace's start. It now runs from the trace's start too
- A failed `expect` in traces without the test runner's record said only "Expect failed". pwtrace now describes it from the call: the locator, what was expected, the last value received and the timeout, e.g. `Expected #status to have text "Welcome", received "Not found" (timed out after 500ms)`, in `show`, `step` and JSON. `step --format json` keeps the recorded message as `error_raw`, and `step` marks such failures "(timeout)"
- `Result: FAILED` for runs that passed: any failed action failed the run, even one the test caught and carried on from (e.g. an `evaluateExpression` interrupted by a navigation). Playwright Test traces now use the runner's record of whether the test failed; for other traces, the run FAILED if its last action (other than a test step) did. Other failed actions are "recovered errors": still ✗, marked "(recovered)", and counted in the result (`Result: PASSED (2 recovered errors)`). JSON adds `failed_step` and `recovered_errors` to `show`, `recovered_errors` to `summary`, and `recovered` and `failed_step` to each action. `summary`'s "at step N" is now the step that failed the test, not the first failed action
- A test step (`tracingGroup`) showed ✓ when the step that failed the test was inside it. It's now ✗, with "step N failed" as its error in `show` and in `step`'s Status
- `network --format json` printed plain text ("No network data found in trace") for a trace with no network data; it now prints `[]`
- A line in `trace.network` that is valid JSON but not an object (e.g. `null`) crashed `network` and `step` with exit code 1; it is now skipped. A corrupt `trace.network` no longer stops `step`: it warns and shows the step without failed requests
- `step` now lists failed `console.assert` calls under "Console Errors", as `console --level error` and `summary` already did
- `dom --interactive` missed elements recorded with no attributes and no children (e.g. an empty `<textarea>`)
- A mistyped command (e.g. `pwtrace sumary trace.zip`) was read as a trace file for the default `show` command, giving "too many arguments for 'show'" or "Trace file not found". It now says the word isn't a command and suggests the closest one (`Did you mean 'pwtrace summary'?`), or lists the commands when a trace file follows the word. Other words are still taken as a trace file name, so `pwtrace mytrace` reports "Trace file not found" (exit code 2)
- `PWTRACE_MAX_ENTRIES`, `PWTRACE_MAX_ENTRY_SIZE` and `PWTRACE_MAX_TOTAL_UNCOMPRESSED` are validated like the matching flags: invalid values (`abc`, `0`, `10abc`) exit 1 with an error naming the variable. Previously `abc` was ignored, `0` made every trace fail, and `10abc` was read as 10
- `screenshot --output` outside the current directory (e.g. `/tmp/shots` or `../shots`) silently saved to a new temp directory instead; it now saves where asked. Directories that can't be created or written to exit 1 with an error. `screenshot` no longer leaves an empty `pwtrace-*` directory in the system temp folder on every run
- Unknown `--format` values (e.g. `--format xml`) were silently treated as text; they now exit 1 and list the valid values
- Conflicting flags that were silently ignored now exit 1 with an error: `dom --raw` with `--interactive` or `--selector`, and `screenshot --base64 --binary`, `--binary --format json` and `--output` with `--base64`/`--binary`
- `dom` output no longer has runs of blank lines (whitespace-only text), Playwright's injected `<base>` element, or empty `on*` attributes; text is indented with its element. `--raw` keeps them. Short text is shown even at the depth limit (`<a href="/help">Help</a>` instead of `<a href="/help">...</a>`)
- `step` collapses Playwright's repeated retry blocks in the call log (`retrying click action (×5)`), so a timed-out click's log fits in a few lines; JSON keeps every line
- `console` silently dropped `console.debug` messages at every level, so `summary` counted messages that `console` never showed. Failed `console.assert` calls now count as errors in both
- In traces with several tabs, `step` and `screenshot --list` showed screenshots from other tabs as if they belonged to the step; they now use the step's own tab
- `console --step` and `step`'s console errors now cover the step's own time span (until the next step starts) instead of ±1 second around its start, which missed late errors and included unrelated earlier ones. In traces with several tabs, they only include the step's own tab. `step` shows each error's time relative to the step's start
- Source locations now point to each call's own line in the test, read from the trace's `trace.stacks`. Previously calls outside a test step showed "(Not captured)" and calls inside one showed the step's line
- **Security**: password field values are redacted everywhere they now appear: `dom` live form values, `show`/`step` fill values, and typed text in `step`'s call log
- **Security**: `network` now actually redacts sensitive headers (Authorization, Cookie, Set-Cookie, etc.). Playwright stores headers as `{ name, value }` lists, which the redaction never handled, so their values were printed in full
- `dom`: snapshots that reference parts of earlier snapshots are now resolved into the full DOM. Previously these were treated as empty (falling back to a different phase, e.g. showing the "after" DOM when "before" was requested) or rendered with parts of the page missing
- `step` now shows the screenshot taken before the step; a time-unit mismatch meant it never did
- `dom --interactive` now lists links (`<a href>`), which it always skipped, and elements with clickable ARIA roles as documented; hidden inputs are no longer listed
- `network --failed` now includes requests that got no response, as the README said; they are also marked ✗ in the table
- `network --failed`: JSON response bodies were not shown for traces from newer Playwright versions
- A `trace.trace` with no valid events now fails with exit code 2 instead of reporting "Result: PASSED"; a partly unreadable trace prints one warning instead of one per line
- `summary`: the console breakdown now adds up to the total (info/debug messages are counted as "other")
- Faster loading of large traces (actions were matched to their end events in quadratic time)
- `summary` and `screenshot` no longer count images loaded by the page (e.g. JPEG assets) as screenshots
- Global `--max-entries`, `--max-entry-size` and `--max-total` flags now take effect; previously they were silently ignored. Environment variables are also now read when a trace is opened rather than when the module loads
- Exit codes now match the documentation: 2 when a trace can't be read or parsed, 3 when a step is not found (previously every error exited with 1)
- `screenshot --binary` and `--base64`: warnings about suspicious image sizes now go to stderr instead of corrupting the image data on stdout
- A zip with no `trace.trace` entry is now reported as "missing trace.trace" instead of "trace.trace is empty"
- `network`: a malformed `trace.network` now gives a clear error instead of a stack trace
- `network --format json` printed plain text instead of `[]` when no requests matched
- `--help` now links to the correct GitHub repository

### Changed

- Faster on long traces: `show`, `step`, `network`, `compare` and other commands no longer slow down with the square of the trace's length. On a trace of 11,000 actions and 20,000 requests, `show` went from 5.0s to 0.3s, `step` and `network` from 2.1s to 0.3s, and `compare` from 4.8s to 0.8s. Output is unchanged
- A missing source location shows as "—" in `show` (was "(Not captured)"), and as "not recorded in the trace" in `step`. When pwtrace falls back to the line of the test step a call is in (the trace has none for the call itself), `show` marks it with `*` and a footnote, `step` says so, and JSON has `source_from_group`
- `dom`'s simplified HTML keeps test ID attributes (`data-testid`, `data-test-id`, `data-test`, `data-qa`, `data-cy`), and in `--selector` and `--interactive` listings is labelled "HTML (main attributes only)", since "Attributes" above it lists every one
- `dom --action`, for a step with no action snapshot, suggests `--after` or the default (before) snapshot
- `screenshot --list` lists the screenshots taken during the step and the nearest one before and after it, instead of every screenshot in the trace; `--all` lists every one. Indexes are unchanged, so `--index` works either way. JSON adds `time_filtered` and `total`
- `network` text output cuts query strings (often long signed tokens) and `data:` URLs after 40 characters; `--full-urls` shows them in full, and JSON is unchanged. `network --failed` lists repeated failures once, including requests whose URLs (`http`, `https`, `ws`, `wss`) differ only by IDs in the path (e.g. a UUID file name) or the query, e.g. `20× GET https://cdn.example.com/uploads/*.jpg?… → ✗ net::ERR_ABORTED (1ms–40ms; first at 2.10s, steps 18–20)` (a single duration when both ends of the range round the same); `--no-group` lists each one, and explains that `net::ERR_ABORTED` (a request the browser cancelled) is rarely the cause of a failure
- `show` no longer has a "Test Step" column, which repeated each group's title on every row in it: a test step's (or `tracingGroup`'s) title is its Target, and the actions inside it are indented under it in the Action column. `tracingGroup` is shown as `group` (also in JSON `method`)
- `show` and `network` cut their tables to fit the terminal (160 columns when not a terminal, or `COLUMNS`), ending cut cells in `…`. `--wide` shows them in full
- Targets in Playwright Test traces show the locator as the test wrote it (e.g. `getByLabel('Email')`), which the runner records, instead of one rebuilt from the selector. Rebuilt locators now handle `and()`, `or()`, `filter({ has })`, `filter({ hasNot })` and `filter({ hasNotText })`; these were shown as raw selectors (`... >> internal:and="internal:label=..."`)
- Times in text output (`console`, `network`, `screenshot --list`) count from the start of the trace. They used Playwright's clock, which starts with the browser, so in a browser reused across tests the first request could show as minutes in. JSON keeps Playwright's clock and adds `trace_start_ms` to `show` and `summary` (and `screenshot --list`) to subtract

- **BREAKING**: Requires Node.js 22.12 or later (Node 18 and 20 are end-of-life)
- New runtime dependencies: `css-select` and `domhandler` (for `dom --selector`)
- Updated dependencies: commander 15, adm-zip 0.6; dev: Playwright 1.65, mocha 12, chai 6.3, prettier 3.10
- Extra positional arguments are now rejected (e.g. `pwtrace show trace.zip extra`)
- **BREAKING**: The global `--max-size` flag is renamed to `--max-total`, matching the README and the `PWTRACE_MAX_TOTAL_UNCOMPRESSED` environment variable (`--max-size` never worked)
- Invalid numeric arguments (`step` number, `--step`, `--index`, limit flags) and unknown `console --level` values are now rejected with exit code 1; previously some were silently accepted
- `screenshot` now validates its options before reading the trace
- All error messages now use a consistent `Error: <message>` format on stderr; set `DEBUG=1` to print a stack trace
- Test fixtures are all recorded offline from local pages with the installed Playwright, replacing traces recorded from live websites, and include Playwright Test runner traces. Recorders accept an output file
- The npm package lists its contents in `package.json` (`files`) instead of `.npmignore`, so it no longer includes `CLAUDE.md` or `RELEASING.md`
- `npm test` runs every test with mocha (the table tests used `node:test`)

### Removed

- **BREAKING**: Traces from Playwright before 1.65.1 (trace format v8 and older) are no longer read. They exit with code 2 and "Unsupported trace format vN"
- **BREAKING**: The global `--safe` and `--no-color` flags, which had no effect (sanitization is always on and output has no colors)

## [0.3.0] - 2026-02-18

### Added

- In `show` command, new "Source" column displays source file location (file:line) from test step annotations when available
- In `step` command, source file location now displayed in detail view when available (full path)
- JSON output: `source` field added to action objects in both `show` and `step` commands, containing `file`, `line`, and `column` properties
- New `getTotalDuration()` method on Trace class to calculate total trace duration without double-counting nested actions
- Metadata now includes `monotonicTime` from trace context

### Fixed

- Screenshot timing calculations now correctly convert wall time to monotonic time, showing accurate relative timestamps (e.g., "37ms after start" instead of huge negative values)
- Total duration in `show` and `summary` commands now calculated as span from first action start to last action end, preventing double-counting of nested `tracingGroup` actions
- Status labels in `step` command now only show "(timeout)" for actual timeout errors, not all error types

## [0.2.0] - 2026-01-30

### Added

- `dom` command: New `--action` flag to show DOM snapshot during the action (the `input@` snapshot), matching the "Action" tab in Playwright Trace Viewer GUI
- `dom` command: Transparency warnings when snapshot fallback occurs (e.g., "Note: before@ snapshot was empty, showing action@ snapshot instead")
- `dom` command: JSON output now includes `fallbackUsed` and `fallbackType` fields to indicate when fallback occurred
- `screenshot` command: New `--list` flag shows all available screenshots for a step with detailed timing information (absolute timestamp, relative timing, position, size, dimensions)
- `screenshot` command: New `--index <N>` flag extracts a specific screenshot by its index number
- `screenshot` command: New `--format` flag for `--list` mode supports `text` (default) and `json` output
- `screenshot` command: Extracted screenshots now use format `step-N-screenshot-M.jpeg` (e.g., `step-2-screenshot-5.jpeg`)

### Changed

- **BREAKING**: `screenshot` command now requires either `--list` or `--index <N>` flag instead of automatically selecting a screenshot. This removes heuristic-based screenshot selection in favor of transparent information exposure.
- **BREAKING**: `screenshot` command: `--step` is now required (was optional when using `--failure`)
- `dom` command: `--action` and `--after` are mutually exclusive
- `dom` command: Improved fallback behavior to prefer action@ snapshot when before@ or after@ snapshots are empty

### Removed

- **BREAKING**: `screenshot` command: Removed `--failure` flag. Users should use `--list` to see available screenshots and choose based on timing.

## [0.1.0] - 2025-01-30

### Added

- Initial release
- `show` command: Overview of trace actions with failures highlighted
- `step` command: Deep dive into specific step with context
- `summary` command: Quick stats for CI logs
- `console` command: Console messages filtering by level
- `dom` command: DOM state and element queries at any step
- `screenshot` command: Extract screenshots at steps or failures
- `network` command: Network request table or JSON output
- JSON output support for most commands
- Test step support via `tracingGroup` metadata
- Security features: zip validation, redaction of sensitive headers, output sanitization
- Environment variables for tuning safety limits

[Unreleased]: https://github.com/nathanl/pwtrace/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/nathanl/pwtrace/compare/v0.3.0...v1.0.0
[0.3.0]: https://github.com/nathanl/pwtrace/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/nathanl/pwtrace/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/nathanl/pwtrace/releases/tag/v0.1.0
