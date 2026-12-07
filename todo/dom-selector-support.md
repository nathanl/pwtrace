# `dom --selector` silently supports only tag, #id, .class

## Problem

`dom --selector` handles a bare tag, `#id` or `.class`. Anything else silently matches nothing:

```
pwtrace dom trace.zip --step 5 --selector 'a[href]'      # No elements matching ... found
pwtrace dom trace.zip --step 5 --selector 'button.x, h1' # No elements matching ... found (h1 exists)
pwtrace dom trace.zip --step 5 --selector 'div > p'      # No elements matching ... found
```

"Not found" is a wrong answer here, and an LLM will believe it. The help does say "(tag, #id, .class)", but that's easy to miss.

Related: selector matching is implemented twice in `lib/commands/dom.js` (text and JSON paths), and `lib/dom.js` has an unused `matchesSelector`/`findNodeBySelector`.

## Proposed approach

Either:

1. **Real CSS selectors**: convert the snapshot tree to a DOM (e.g. `domhandler` nodes) and use `css-select`. Small, well-maintained dependencies.
2. **Strict validation**: keep the simple matcher but reject anything that isn't `tag`, `#id` or `.class` with a usage error (exit 1) saying what's supported.

Option 1 is more useful. Option 2 is a quick fix if dependencies are unwanted.

Either way, deduplicate the matching code.

## Done when

- Supported selectors work, and unsupported ones produce an error rather than "not found".
- Tests cover attribute selectors, combinators and selector lists (or their rejection).
