# Tidy recording scripts and package contents

## Problems

- `test/record-trace-with-steps.js` contains TypeScript (`(this as any)`) in a `.js` file. It can't run under Node, and it makes `npx prettier --check .` fail.
- Most `test/record-*.js` scripts load live websites (github.com, example.com), so re-recording gives different results, and some write directly over committed fixtures (`record-trace.js`, `record-failing-trace.js`). Others write to the repo root (`test-trace-*.zip`).
- Fixtures recorded from github.com contain real session cookies (redacted in output now, but still in the repo).
- The published npm package includes `CLAUDE.md` and `RELEASING.md`, which users don't need.
- `test/table.test.js` uses `node:test` while everything else uses mocha, so `npm test` prints two sets of results.
- `lib/dom.js` exports `findNodeBySelector` and `matchesSelector`, which nothing uses (see also [dom-selector-support.md](dom-selector-support.md)).

## Proposed approach

- Fix or delete `record-trace-with-steps.js`.
- Replace the live-site recorders with offline ones like `test/record-local-login.js`, and re-record the fixtures that tests depend on. Make every recorder write only to `test/fixtures/` with a clear name.
- Add `CLAUDE.md` and `RELEASING.md` to `.npmignore` (or switch to a `files` allowlist in `package.json`: `bin/`, `lib/`).
- Convert `test/table.test.js` to mocha.
- Remove unused exports.

## Done when

- `npx prettier --check .` passes.
- Every fixture can be re-recorded offline and deterministically.
- `npm pack --dry-run` lists only `bin/`, `lib/`, `README.md`, `CHANGELOG.md`, `LICENSE` and `package.json`.
