# Correlate network requests with steps and pages

## Problem

`network` lists requests with no timing or page information, so you can't tell which step triggered a failing request, or which tab made it. Meanwhile the console message `Failed to load resource: the server responded with a status of 404` has no URL, so matching console errors to requests is guesswork.

The data is there: each request snapshot has `_monotonicTime` (same clock as actions), `pageref` (page ID) and `_frameref`.

## Proposed approach

- Add a "Time" column (ms since trace start) and, when a request falls within a step's time range, a "Step" column to `network`.
- Add `--step N` to `network` to show requests made during a step.
- In `step`, list failed requests made during the step ("Failed Requests" section), like console errors.
- Include `time_ms`, `step` and `page` in JSON output.

## Done when

- `pwtrace step trace.zip N` shows failed requests made during that step.
- `network` output can be matched to steps without guesswork.
- Tests use the 401 and blocked-port requests in `test/fixtures/local-login.zip`.
