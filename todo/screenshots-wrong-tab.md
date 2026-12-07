# Screenshots from the wrong tab

## Problem

`getScreenshots()` returns screencast frames from every page in the trace. In a trace with several tabs:

- `screenshot --step N --list` mixes frames from other tabs into the list, labelled "Before/During/After this step".
- `step N` reports "the screenshot before this step", which can come from a different tab than the one the step ran on. For a failed step, that's the wrong picture.

Repro: record a trace that opens a second page (`context.newPage()`), then fails a click on the first page. `pwtrace step trace.zip <failing step>` reports a `screencast/page@<other page>-….jpeg` file.

## Proposed approach

- Work out each action's page. `before` events don't carry a `pageId` for `Frame` calls, but the action's frame snapshots do (`snapshot.pageId`), and `screencast-frame` events have `pageId`.
- Filter screenshots to the action's page in `step` and `screenshot --list`, falling back to all frames when the page is unknown.
- Consider a `--all-pages` flag for `screenshot --list`, and showing the page in `--list` output.
- Consider adding a page/tab indicator to `show` when a trace has more than one page.

## Done when

- In a multi-tab trace, `step` and `screenshot --list` only show frames from the step's own page.
- Tests use a recorded multi-page fixture (extend `test/record-local-login.js` or add a new offline recorder).
