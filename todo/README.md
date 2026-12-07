# To do

Stories for known problems and improvements, mostly from hands-on testing before 0.4.0. Each file describes the problem, how to reproduce it, and what "done" looks like. Delete a story's file when it's done, and add a CHANGELOG entry as usual.

Ordered roughly by value for LLM debugging:

1. [`dom --selector` silently supports only tag, #id, .class](dom-selector-support.md)
1. [Correlate network requests with steps and pages](network-step-correlation.md)
1. [`show` targets hide useful details](show-target-details.md)
1. [Reduce noise in `dom` and call log output](output-noise.md)
1. [Reject invalid and conflicting flags](flag-validation.md)
1. [`screenshot --output` silently writes to a temp dir](screenshot-output-dir.md)
1. [Validate `PWTRACE_*` environment variables like the flags](env-var-validation.md)
1. [Confusing error for a mistyped subcommand](mistyped-subcommand.md)
1. [Tidy recording scripts and package contents](repo-housekeeping.md)
