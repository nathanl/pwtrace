# To do

Stories for known problems and improvements, mostly from hands-on testing before 0.4.0. Each file describes the problem, how to reproduce it, and what "done" looks like. Delete a story's file when it's done, and add a CHANGELOG entry as usual.

Ordered roughly by value for LLM debugging:

1. [Per-call source locations](per-call-source-locations.md)
2. [Screenshots from the wrong tab](screenshots-wrong-tab.md)
3. [Console messages "around a step" use a fixed window](console-step-window.md)
4. [iframe contents missing from `dom`](dom-iframes.md)
5. [`dom --selector` silently supports only tag, #id, .class](dom-selector-support.md)
6. [Correlate network requests with steps and pages](network-step-correlation.md)
7. [`show` targets hide useful details](show-target-details.md)
8. [Reduce noise in `dom` and call log output](output-noise.md)
9. [Reject invalid and conflicting flags](flag-validation.md)
10. [`screenshot --output` silently writes to a temp dir](screenshot-output-dir.md)
11. [Validate `PWTRACE_*` environment variables like the flags](env-var-validation.md)
12. [Confusing error for a mistyped subcommand](mistyped-subcommand.md)
13. [Tidy recording scripts and package contents](repo-housekeeping.md)
