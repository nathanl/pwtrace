# Reduce noise in `dom` and call log output

## Problem

Several things make output longer or harder to read than needed, which costs LLM context:

- **Blank lines in `dom`**: whitespace-only text nodes print as empty lines (2–4 in a row after `<button>` and inside `<body>`).
- **Injected `<base href>`**: Playwright adds a `<BASE>` element to every snapshot's head. It isn't part of the page.
- **Event handler attributes**: `onclick=""` / `onsubmit=""` appear with empty values (Playwright blanks them).
- **Repetitive call logs**: `step` on a timed-out click prints the same "retrying click action / waiting for element to be visible, enabled and stable / element is not enabled" block many times.
- **Acted-on element not highlighted**: Playwright marks the target element with `__playwright_target__` in action snapshots. Highlighting it (e.g. `<!-- target -->` or `*`) in `dom --action` would show exactly which element was clicked.
- **Step numbering**: `tracingGroup` rows and internal calls count as steps, so pwtrace's step numbers don't match the test's own steps. At least document this.

## Proposed approach

- Skip whitespace-only text nodes and `<BASE>` in simplified output (keep them in `--raw`).
- Drop empty `on*` attributes in simplified output.
- Collapse repeated call-log blocks: "retrying click action (×12): element is not enabled".
- Mark `__playwright_target__` elements in `dom` output and JSON (`"target": true`).

## Done when

- `dom` output for the fixtures has no runs of blank lines and no `<base>`.
- A timed-out click's call log fits in a few lines.
- `dom --action` marks the acted-on element.
