# Reject invalid and conflicting flags

## Problem

Some flag combinations are accepted and silently ignored:

- `--format xml` (or any unknown value) is accepted by `show`, `summary`, `step`, `console`, `network` and `dom`, and falls back to text.
- `dom --interactive --selector button`: `--selector` is ignored.
- `dom --interactive --raw` / `dom --selector x --raw`: `--raw` is ignored.
- `screenshot --base64 --binary`: outputs binary, no error.
- `screenshot --index N --format json`: accepted, prints text. (README also says `screenshot` doesn't support `--format json`, but `--list --format json` does.)

## Proposed approach

- Use commander's `.choices()` for `--format` on each command, so bad values fail with exit 1 and list valid choices. Note: `show` and `network` use `table`/`json`, others `text`/`json`. Consider accepting both `text` and `table` everywhere for consistency.
- Throw `UsageError` for the conflicting combinations above, or define and document how they combine (e.g. `--interactive --selector` = interactive elements matching the selector).
- Make `screenshot --index --format json` either work (print a JSON object with path, size, dimensions) or be rejected.
- Fix the README's JSON Output section to say exactly which commands and modes support JSON.

## Done when

- Every invalid or conflicting combination either works as documented or exits 1 with a clear message.
- Tests in `test/cli.test.js` cover each case.
