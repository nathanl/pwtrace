# iframe contents missing from `dom`

## Problem

`dom` only shows the main frame's snapshot. An `<iframe>` appears empty (`<iframe id="fr"></iframe>`), and `--selector` / `--interactive` can't find elements inside it, even though the trace has a separate `frame-snapshot` for the iframe (`isMainFrame: false`, its own `frameId` and `frameUrl`).

`--raw` shows the iframe with `src="/snapshot/frame@…"`, which is how Playwright's viewer links to the child frame's snapshot.

## Proposed approach

- For the chosen action and phase, collect all frame snapshots (main and child frames).
- When rendering an `<IFRAME>` whose `src` points at `/snapshot/<frameId>`, inline that frame's resolved snapshot as its children, or render it as a separate labelled section ("Frame: <url>").
- Include iframe elements in `--interactive` and `--selector` results, labelled with their frame.

## Done when

- Elements inside an iframe are shown in `dom` output and found by `--selector` and `--interactive`.
- Tests use a recorded fixture with an iframe.
