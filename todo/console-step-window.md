# Console messages "around a step" use a fixed window

## Problem

`console --step N` and the "Console Errors (around this step)" block in `step` show messages within ±1 second of the step's **start** (`timeWindow = 1000` in `lib/commands/console.js` and `lib/commands/step.js`).

- Messages logged later in a long step, or shortly after it, are missed. Example: a click whose handler logs an error 2.5s later shows "No console messages found".
- In short traces, every step returns the same messages, so the filter is meaningless.
- Messages from before the step started are included, even though the step can't have caused them.

## Proposed approach

- Use the step's own time range: from `startTime` to the next action's `startTime` (or `endTime` plus a grace period for the last action).
- Optionally add `--window <ms>` for a custom range.
- Show each message's time relative to the step's start, e.g. `+0.42s`.
- Share one helper between `console` and `step`.

## Done when

- A message logged during or just after a step is attributed to that step and not to unrelated ones.
- README and help describe the rule.
- Tests cover a delayed error (record a page whose click handler logs after a `setTimeout`).
