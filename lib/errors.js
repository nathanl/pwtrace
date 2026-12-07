// Errors that carry the process exit code documented in README.md

const EXIT_CODES = {
  USAGE: 1, // CLI usage error or invalid arguments
  TRACE: 2, // trace could not be read or parsed
  STEP_NOT_FOUND: 3, // requested step not found or out of range
};

class CliError extends Error {
  exitCode = EXIT_CODES.USAGE;

  constructor(message) {
    super(message);
    this.name = new.target.name;
  }
}

class UsageError extends CliError {}

class TraceError extends CliError {
  exitCode = EXIT_CODES.TRACE;
}

class StepNotFoundError extends CliError {
  exitCode = EXIT_CODES.STEP_NOT_FOUND;
}

// Parse an option as a positive integer or throw a UsageError
function parsePositiveInt(value, label) {
  const str = String(value ?? "").trim();
  const n = Number(str);
  if (!/^\d+$/.test(str) || !Number.isSafeInteger(n) || n < 1) {
    throw new UsageError(`${label} must be a positive integer`);
  }
  return n;
}

// Like parsePositiveInt, but an option that wasn't given is null
function parseOptionalPositiveInt(value, label) {
  return value === undefined ? null : parsePositiveInt(value, label);
}

module.exports = {
  EXIT_CODES,
  CliError,
  UsageError,
  TraceError,
  StepNotFoundError,
  parsePositiveInt,
  parseOptionalPositiveInt,
};
