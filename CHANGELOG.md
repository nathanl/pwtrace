# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Support for traces from newer Playwright versions (trace format v10, tested with Playwright 1.65), which store screencast frames under `screencast/` and identify DOM snapshots by call ID and phase
- `test/record-local-login.js` records a deterministic, offline fixture trace (`test/fixtures/local-login.zip`)

### Fixed

- **Security**: `network` now actually redacts sensitive headers (Authorization, Cookie, Set-Cookie, etc.). Playwright stores headers as `{ name, value }` lists, which the redaction never handled, so their values were printed in full
- `dom`: snapshots that reference parts of earlier snapshots are now resolved into the full DOM. Previously these were treated as empty (falling back to a different phase, e.g. showing the "after" DOM when "before" was requested) or rendered with parts of the page missing
- `step` now shows the screenshot taken before the step; a time-unit mismatch meant it never did
- `summary` and `screenshot` no longer count images loaded by the page (e.g. JPEG assets) as screenshots
- Global `--max-entries`, `--max-entry-size` and `--max-total` flags now take effect; previously they were silently ignored. Environment variables are also now read when a trace is opened rather than when the module loads
- Exit codes now match the documentation: 2 when a trace can't be read or parsed, 3 when a step is not found (previously every error exited with 1)
- `screenshot --binary` and `--base64`: warnings about suspicious image sizes now go to stderr instead of corrupting the image data on stdout
- A zip with no `trace.trace` entry is now reported as "missing trace.trace" instead of "trace.trace is empty"
- `network`: a malformed `trace.network` now gives a clear error instead of a stack trace
- `--help` now links to the correct GitHub repository

### Changed

- **BREAKING**: Requires Node.js 22.12 or later (Node 18 and 20 are end-of-life)
- Updated dependencies: commander 15, adm-zip 0.6; dev: Playwright 1.65, mocha 12, chai 6.3, prettier 3.10
- Extra positional arguments are now rejected (e.g. `pwtrace show trace.zip extra`)
- **BREAKING**: The global `--max-size` flag is renamed to `--max-total`, matching the README and the `PWTRACE_MAX_TOTAL_UNCOMPRESSED` environment variable (`--max-size` never worked)
- Invalid numeric arguments (`step` number, `--step`, `--index`, limit flags) and unknown `console --level` values are now rejected with exit code 1; previously some were silently accepted
- `screenshot` now validates its options before reading the trace
- All error messages now use a consistent `Error: <message>` format on stderr; set `DEBUG=1` to print a stack trace

### Removed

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

[Unreleased]: https://github.com/nathanl/pwtrace/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/nathanl/pwtrace/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/nathanl/pwtrace/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/nathanl/pwtrace/releases/tag/v0.1.0
