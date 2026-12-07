# Confusing error for a mistyped subcommand

## Problem

`show` is the default command, so any unknown word is treated as a trace file:

```
$ pwtrace sumary trace.zip
error: too many arguments for 'show'. Expected 1 argument but got 2: sumary, trace.zip.
$ pwtrace bogus
Error: Trace file not found: bogus
```

Neither suggests that the user mistyped a command.

## Proposed approach

When the trace file doesn't exist and the argument has no path separator or `.zip` extension, and it's close to a command name, add a hint: `Did you mean 'pwtrace summary'?`. Commander has built-in suggestions for unknown commands; check whether they can work alongside a default command.

## Done when

- `pwtrace sumary trace.zip` and `pwtrace bogus` mention the available commands or suggest the closest one.
- `pwtrace trace.zip` still works as `show`.
