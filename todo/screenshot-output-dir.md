# `screenshot --output` silently writes to a temp dir

## Problem

`ensureSafeDir()` in `lib/commands/screenshot.js`:

- If `--output` points outside the current directory (e.g. `/tmp/shots` or `../shots`), it silently saves to a new temp directory instead and exits 0. The printed path reveals this, but nothing says why.
- It also calls `fs.mkdtempSync()` on every run, even when the temp dir isn't used, leaving an empty `pwtrace-XXXX` directory in the system temp folder each time.
- `--output /nonexistent/x/y` also goes to a temp dir silently.

The intent was presumably to prevent untrusted input from writing outside the working directory, but `--output` comes from the user, not from the trace. The filename (`step-N-screenshot-M.jpeg`) is built from validated integers, so there's no path traversal risk from the trace.

## Proposed approach

- Write to the directory the user asked for (creating it if needed), wherever it is.
- If it can't be created or written, exit 1 with an error instead of falling back.
- Only create a temp dir if that's an explicit feature; otherwise remove `mkdtempSync`.

## Done when

- `--output /tmp/shots` writes to `/tmp/shots`.
- No empty temp directories are left behind.
- Unwritable paths fail with a clear error and exit 1.
