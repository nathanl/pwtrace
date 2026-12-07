// Errors that carry the process exit code documented in README.md

const EXIT_CODES = {
  USAGE: 1, // CLI usage error or invalid arguments
  TRACE: 2, // trace could not be read or parsed
  STEP_NOT_FOUND: 3, // requested step not found or out of range
};

class CliError extends Error {
  constructor(message, exitCode = EXIT_CODES.USAGE) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
  }
}

class UsageError extends CliError {
  constructor(message) {
    super(message, EXIT_CODES.USAGE);
    this.name = "UsageError";
  }
}

class TraceError extends CliError {
  constructor(message) {
    super(message, EXIT_CODES.TRACE);
    this.name = "TraceError";
  }
}

class StepNotFoundError extends CliError {
  constructor(message) {
    super(message, EXIT_CODES.STEP_NOT_FOUND);
    this.name = "StepNotFoundError";
  }
}

// Parse a step-like option as a positive integer or throw a UsageError
function parsePositiveInt(value, label) {
  const str = String(value ?? "").trim();
  const n = Number(str);
  if (!/^\d+$/.test(str) || !Number.isSafeInteger(n) || n < 1) {
    throw new UsageError(`${label} must be a positive integer`);
  }
  return n;
}

module.exports = {
  EXIT_CODES,
  CliError,
  UsageError,
  TraceError,
  StepNotFoundError,
  parsePositiveInt,
};
