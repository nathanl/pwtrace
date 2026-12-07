# `show` targets hide useful details

## Problem

The `show` table's Target column comes from `params.url`, `params.selector` or `params.expression`. As a result:

- `fill` shows the selector but not the value typed.
- `waitForURL` shows nothing (its pattern is in another param).
- `waitForFunction`'s expression is not shown, and `step --format json` reports `params.expression: null` for it.
- Locator selectors appear in Playwright's internal form, e.g. `internal:role=button[name="Nope"i]`, rather than something readable like `getByRole('button', { name: 'Nope' })`.
- Internal calls such as `__waitInfo__` (from `waitForURL`) appear as steps.

## Proposed approach

- Per method, choose the most useful params: `fill`/`type`/`press` value (redact password fields if the selector suggests one, or always truncate), `waitForURL` URL pattern, `waitForFunction` expression, `selectOption` values, `setInputFiles` file names.
- Convert common `internal:` selectors to Playwright locator syntax (Playwright has `asLocator` logic that could be copied or reimplemented for the common cases: role, text, label, placeholder, testid).
- Hide methods starting with `__` from `show` (or mark them), keeping step numbering stable. Decide whether hidden calls still count as steps.
- Include all params in `step --format json`.

## Done when

- `show` gives an LLM enough to know what each action did without running `step` on each.
- Tests cover fill values, waitForURL and internal selector conversion.
