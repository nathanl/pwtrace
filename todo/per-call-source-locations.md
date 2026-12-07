# Per-call source locations

## Problem

`show` and `step` take an action's source location from its enclosing `tracing.group()`. So:

- Actions outside any group show `Source: (Not captured)`, even when the trace was recorded with `sources: true`.
- Every action inside a group shows the group's line, not the line of the call itself.

The trace already has this information. `trace.stacks` (recorded with `tracing.start({ sources: true })`) maps every callId to its stack:

```json
{"files":["/path/to/test.js"],"stacks":[["iwrr@6",[[0,19,21,"fn"]]], ...]}
```

Each frame is `[fileIndex, line, column, functionName]`.

## Proposed approach

- Parse `trace.stacks` in `Trace.load()` when present and attach `action.sourceLocation` from the first frame of the action's own stack.
- Fall back to the group's location (current behaviour), then to "(Not captured)".
- Check how test-runner traces (`@playwright/test`) record stacks; they may also put a `stack` on the `before` event.
- Explain "(Not captured)" in the README: it means the trace has no source info (recorded without `sources: true`).

## Done when

- Actions outside groups show their own `file:line` when `trace.stacks` exists.
- Actions inside groups show their own line, not the group's.
- Tests cover a trace with and without `trace.stacks` (`test/fixtures/local-login.zip` has one).
