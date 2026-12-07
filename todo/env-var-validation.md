# Validate `PWTRACE_*` environment variables like the flags

## Problem

The limit flags (`--max-entries`, `--max-entry-size`, `--max-total`) reject anything but positive integers. The matching environment variables don't:

- `PWTRACE_MAX_ENTRIES=abc` is silently ignored (the default is used).
- `PWTRACE_MAX_ENTRIES=0` is accepted, so every trace fails with "Zip too large: N entries (max 0)".
- `PWTRACE_MAX_ENTRIES=10abc` is accepted as 10 (`parseInt`).

## Proposed approach

In `getLimits()` (`lib/trace.js`), validate with the same rule as the flags (`parsePositiveInt` from `lib/errors.js`) and throw a `UsageError` naming the variable, e.g. `PWTRACE_MAX_ENTRIES must be a positive integer`.

## Done when

- Invalid values exit 1 with a message naming the variable.
- Tests cover `abc`, `0`, `10abc` and empty (empty = unset).
