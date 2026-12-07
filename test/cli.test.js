const { expect } = require("chai");
const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const AdmZip = require("adm-zip");
const Trace = require("../lib/trace");

const ROOT = path.join(__dirname, "..");
const CLI = path.join(ROOT, "bin", "cli.js");
const TRACE = path.join(__dirname, "fixtures", "local-login-pass-v8.zip");

// Run the CLI without a shell; returns stdout as a Buffer for binary checks
function cli(args, env = {}) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      PWTRACE_MAX_ENTRIES: "",
      PWTRACE_MAX_ENTRY_SIZE: "",
      PWTRACE_MAX_TOTAL_UNCOMPRESSED: "",
      ...env,
    },
  });
  return {
    code: res.status,
    stdout: res.stdout,
    stderr: res.stderr.toString(),
  };
}

describe("CLI exit codes", () => {
  let tmpDir;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-cli-test-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exits 0 on success", () => {
    expect(cli(["summary", TRACE]).code).to.equal(0);
  });

  describe("exit 1: usage errors", () => {
    it("rejects a non-numeric step", () => {
      const res = cli(["step", TRACE, "abc"]);
      expect(res.code).to.equal(1);
      expect(res.stderr).to.include("Step number must be a positive integer");
    });

    it("rejects a non-numeric --step for dom", () => {
      expect(cli(["dom", TRACE, "--step", "2x"]).code).to.equal(1);
    });

    it("rejects a non-numeric --step for console", () => {
      const res = cli(["console", TRACE, "--step", "nope"]);
      expect(res.code).to.equal(1);
      expect(res.stderr).to.include("--step must be a positive integer");
    });

    it("rejects an unknown console --level", () => {
      const res = cli(["console", TRACE, "--level", "bogus"]);
      expect(res.code).to.equal(1);
      expect(res.stderr).to.include("--level must be one of");
    });

    it("rejects conflicting dom flags", () => {
      const res = cli(["dom", TRACE, "--step", "1", "--action", "--after"]);
      expect(res.code).to.equal(1);
    });

    it("rejects screenshot without --list or --index", () => {
      expect(cli(["screenshot", TRACE, "--step", "1"]).code).to.equal(1);
    });

    it("rejects an out-of-range screenshot --index", () => {
      const res = cli(["screenshot", TRACE, "--step", "1", "--index", "999"]);
      expect(res.code).to.equal(1);
      expect(res.stderr).to.include("Invalid index 999");
    });

    it("rejects invalid limit values", () => {
      for (const flag of ["--max-entries", "--max-entry-size", "--max-total"]) {
        const res = cli([flag, "abc", "summary", TRACE]);
        expect(res.code, flag).to.equal(1);
        expect(res.stderr).to.include(`${flag} must be a positive integer`);
      }
    });

    it("suggests the closest command for a typo", () => {
      for (const [typo, command] of [
        ["sumary", "summary"],
        ["scrnshot", "screenshot"],
        ["netwrok", "network"],
      ]) {
        const res = cli([typo, TRACE]);
        expect(res.code, typo).to.equal(1);
        expect(res.stderr).to.equal(
          `Error: '${typo}' is not a command or a trace file. Did you mean 'pwtrace ${command}'?\n`,
        );
      }
    });

    it("finds the typo after global options", () => {
      const res = cli(["--max-entries", "100", "sumary", TRACE]);
      expect(res.stderr).to.include("Did you mean 'pwtrace summary'?");
    });

    it("lists the commands for an unknown word before a trace file", () => {
      const res = cli(["bogus", TRACE]);
      expect(res.code).to.equal(1);
      expect(res.stderr).to.include(
        "'bogus' is not a command or a trace file. Commands: show, summary,",
      );
    });

    it("treats a lone word unlike any command as a missing trace file", () => {
      for (const args of [["mytrace"], ["trace", "--format", "json"]]) {
        const res = cli(args);
        expect(res.code, args.join(" ")).to.equal(2);
        expect(res.stderr).to.equal(
          `Error: Trace file not found: ${args[0]}\n`,
        );
      }
    });

    it("still treats paths and .zip names as trace files", () => {
      expect(cli(["missing.zip"]).stderr).to.include("Trace file not found");
      expect(cli(["dir/missing"]).stderr).to.include("Trace file not found");
      expect(cli([TRACE]).code).to.equal(0);
    });

    it("runs show for an existing trace file without an extension", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-noext-"));
      try {
        fs.copyFileSync(TRACE, path.join(dir, "mytrace"));
        const res = spawnSync(process.execPath, [CLI, "mytrace"], {
          cwd: dir,
          encoding: "utf8",
        });
        expect(res.status).to.equal(0);
        expect(res.stdout).to.include("Result: PASSED");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("rejects unknown options", () => {
      expect(cli(["--safe", "show", TRACE]).code).to.equal(1);
    });

    it("rejects an unknown --format on every command", () => {
      const commands = [
        ["show", TRACE],
        ["summary", TRACE],
        ["step", TRACE, "1"],
        ["console", TRACE],
        ["dom", TRACE, "--step", "1"],
        ["screenshot", TRACE, "--step", "1", "--list"],
        ["network", TRACE],
      ];
      for (const args of commands) {
        const res = cli([...args, "--format", "xml"]);
        expect(res.code, args[0]).to.equal(1);
        expect(res.stderr, args[0]).to.include("Allowed choices are");
      }
    });

    it("accepts text and table for show and network", () => {
      for (const cmd of ["show", "network"]) {
        for (const format of ["text", "table"]) {
          expect(cli([cmd, TRACE, "--format", format]).code).to.equal(0);
        }
      }
    });

    it("rejects dom --raw with --interactive or --selector", () => {
      for (const flag of [["--interactive"], ["--selector", "a"]]) {
        const res = cli(["dom", TRACE, "--step", "2", "--raw", ...flag]);
        expect(res.code, flag[0]).to.equal(1);
        expect(res.stderr).to.include("--raw only applies to the full DOM");
      }
    });

    it("rejects conflicting screenshot output flags", () => {
      const base = ["screenshot", TRACE, "--step", "2", "--index", "1"];
      const cases = [
        [["--base64", "--binary"], "mutually exclusive"],
        [["--binary", "--format", "json"], "can't be JSON"],
        [["--base64", "--output", "x"], "--output saves a file"],
      ];
      for (const [flags, message] of cases) {
        const res = cli([...base, ...flags]);
        expect(res.code, flags.join(" ")).to.equal(1);
        expect(res.stderr).to.include(message);
      }
    });

    it("prints a single Error: prefix", () => {
      const res = cli(["screenshot", TRACE, "--step", "1"]);
      expect(res.stderr).to.match(/^Error: Must specify/);
      expect(res.stderr).to.not.include("Error: Error:");
    });
  });

  describe("exit 2: unreadable traces", () => {
    it("fails on a missing file", () => {
      const res = cli(["show", path.join(tmpDir, "missing.zip")]);
      expect(res.code).to.equal(2);
      expect(res.stderr).to.include("Trace file not found");
    });

    it("fails on a file that is not a zip", () => {
      const file = path.join(tmpDir, "not-a-zip.zip");
      fs.writeFileSync(file, "hello");
      expect(cli(["summary", file]).code).to.equal(2);
    });

    it("fails on a zip without trace.trace", () => {
      const file = path.join(tmpDir, "no-trace.zip");
      const zip = new AdmZip();
      zip.addFile("hello.txt", Buffer.from("hi"));
      zip.writeZip(file);
      const res = cli(["show", file]);
      expect(res.code).to.equal(2);
      expect(res.stderr).to.include("missing trace.trace");
    });

    it("applies to every command", () => {
      const missing = path.join(tmpDir, "missing.zip");
      const commands = [
        ["show", missing],
        ["summary", missing],
        ["step", missing, "1"],
        ["console", missing],
        ["dom", missing, "--step", "1"],
        ["screenshot", missing, "--step", "1", "--list"],
        ["network", missing],
      ];
      for (const args of commands) {
        expect(cli(args).code, args[0]).to.equal(2);
      }
    });
  });

  describe("exit 3: step not found", () => {
    const commands = [
      ["step", TRACE, "99"],
      ["dom", TRACE, "--step", "99"],
      ["console", TRACE, "--step", "99"],
      ["screenshot", TRACE, "--step", "99", "--list"],
    ];
    for (const args of commands) {
      it(`for ${args[0]}`, () => {
        const res = cli(args);
        expect(res.code).to.equal(3);
        expect(res.stderr).to.include("Step 99 not found");
      });
    }
  });
});

describe("CLI limit flags", () => {
  it("--max-entries is enforced", () => {
    const res = cli(["--max-entries", "2", "summary", TRACE]);
    expect(res.code).to.equal(2);
    expect(res.stderr).to.match(/Zip too large: \d+ entries \(max 2\)/);
  });

  it("--max-entry-size is enforced", () => {
    const res = cli(["--max-entry-size", "10", "summary", TRACE]);
    expect(res.code).to.equal(2);
    expect(res.stderr).to.include("Zip entry too large");
  });

  it("--max-total is enforced", () => {
    const res = cli(["--max-total", "10", "summary", TRACE]);
    expect(res.code).to.equal(2);
    expect(res.stderr).to.include("exceeds limit (10 bytes)");
  });

  it("CLI flags take precedence over environment variables", () => {
    expect(
      cli(["--max-entries", "100000", "summary", TRACE], {
        PWTRACE_MAX_ENTRIES: "2",
      }).code,
    ).to.equal(0);
    expect(
      cli(["--max-entries", "2", "summary", TRACE], {
        PWTRACE_MAX_ENTRIES: "100000",
      }).code,
    ).to.equal(2);
  });

  it("rejects invalid limit environment variables with exit 1", () => {
    const vars = [
      "PWTRACE_MAX_ENTRIES",
      "PWTRACE_MAX_ENTRY_SIZE",
      "PWTRACE_MAX_TOTAL_UNCOMPRESSED",
    ];
    for (const name of vars) {
      for (const value of ["abc", "0", "10abc", "-5"]) {
        const res = cli(["summary", TRACE], { [name]: value });
        expect(res.code, `${name}=${value}`).to.equal(1);
        expect(res.stderr).to.equal(
          `Error: ${name} must be a positive integer\n`,
        );
      }
    }
  });

  it("treats an empty limit environment variable as unset", () => {
    for (const value of ["", " "]) {
      expect(
        cli(["summary", TRACE], { PWTRACE_MAX_ENTRIES: value }).code,
      ).to.equal(0);
    }
  });

  it("ignores an invalid environment variable when the flag is given", () => {
    const res = cli(["--max-entries", "100000", "summary", TRACE], {
      PWTRACE_MAX_ENTRIES: "abc",
    });
    expect(res.code).to.equal(0);
  });
});

describe("screenshot stdout", () => {
  it("--binary writes only image bytes to stdout", () => {
    const res = cli([
      "screenshot",
      TRACE,
      "--step",
      "2",
      "--index",
      "1",
      "--binary",
    ]);
    expect(res.code).to.equal(0);
    expect(res.stdout[0]).to.equal(0xff);
    expect(res.stdout[1]).to.equal(0xd8);
  });

  it("--base64 writes only the data URI to stdout", () => {
    const res = cli([
      "screenshot",
      TRACE,
      "--step",
      "2",
      "--index",
      "1",
      "--base64",
    ]);
    expect(res.code).to.equal(0);
    expect(res.stdout.toString().trim()).to.match(
      /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/,
    );
  });
});

describe("Trace limits", () => {
  const saved = process.env.PWTRACE_MAX_ENTRIES;

  afterEach(() => {
    Trace.setLimits({});
    if (saved === undefined) delete process.env.PWTRACE_MAX_ENTRIES;
    else process.env.PWTRACE_MAX_ENTRIES = saved;
  });

  it("reads environment variables at call time, not require time", () => {
    process.env.PWTRACE_MAX_ENTRIES = "7";
    expect(Trace.getLimits().maxEntries).to.equal(7);
  });

  it("setLimits overrides environment variables", () => {
    process.env.PWTRACE_MAX_ENTRIES = "7";
    Trace.setLimits({ maxEntries: 3 });
    expect(Trace.getLimits().maxEntries).to.equal(3);
    expect(() => new Trace(TRACE)).to.throw(/Zip too large/);
  });

  it("falls back to defaults", () => {
    delete process.env.PWTRACE_MAX_ENTRIES;
    expect(Trace.getLimits().maxEntries).to.equal(
      Trace.DEFAULT_LIMITS.maxEntries,
    );
  });
});

describe("flag combinations", () => {
  const LOGIN = path.join(__dirname, "fixtures", "local-login.zip");

  it("dom --interactive --selector lists interactive matches", () => {
    const out = JSON.parse(
      cli([
        "dom",
        LOGIN,
        "--step",
        "8",
        "--interactive",
        "--selector",
        "form *",
        "--format",
        "json",
      ]).stdout.toString(),
    );
    expect(out.elements.map((e) => e.attrs.id)).to.deep.equal([
      "email",
      "password",
      "remember",
      "submit",
    ]);
  });

  it("screenshot --index --format json describes the saved file", () => {
    const dir = fs.mkdtempSync(path.join(ROOT, ".tmp-shot-"));
    try {
      const res = spawnSync(
        process.execPath,
        [CLI, "screenshot", TRACE, "--step", "2", "--index", "1"].concat([
          "--format",
          "json",
        ]),
        { cwd: dir, encoding: "utf8" },
      );
      expect(res.status).to.equal(0);
      const out = JSON.parse(res.stdout);
      expect(out).to.include({ step: 2, index: 1 });
      expect(out.path).to.equal(
        path.join(fs.realpathSync(dir), "step-2-screenshot-1.jpeg"),
      );
      expect(fs.existsSync(out.path)).to.equal(true);
      expect(out.width).to.be.a("number");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("screenshot --base64 --format json includes the data URI", () => {
    const res = cli([
      "screenshot",
      TRACE,
      "--step",
      "2",
      "--index",
      "1",
      "--base64",
      "--format",
      "json",
    ]);
    expect(res.code).to.equal(0);
    const out = JSON.parse(res.stdout.toString());
    expect(out.data_uri).to.match(/^data:image\/jpeg;base64,/);
    expect(out).to.not.have.property("path");
  });
});

describe("screenshot --output", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwtrace-out-test-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const extract = (output) =>
    cli([
      "screenshot",
      TRACE,
      "--step",
      "2",
      "--index",
      "1",
      "--output",
      output,
    ]);

  it("writes outside the current directory, creating missing folders", () => {
    const target = path.join(dir, "a", "b");
    const res = extract(target);
    expect(res.code).to.equal(0);
    expect(
      fs.existsSync(path.join(target, "step-2-screenshot-1.jpeg")),
    ).to.equal(true);
  });

  it("leaves no temp directories behind", () => {
    const tempDirs = () =>
      fs.readdirSync(os.tmpdir()).filter((f) => /^pwtrace-[^-]+$/.test(f));
    const before = tempDirs();
    expect(extract(dir).code).to.equal(0);
    expect(tempDirs()).to.deep.equal(before);
  });

  it("exits 1 when a file is in the way", () => {
    fs.writeFileSync(path.join(dir, "file"), "");
    const res = extract(path.join(dir, "file", "sub"));
    expect(res.code).to.equal(1);
    expect(res.stderr).to.include("Cannot create output directory");
    expect(res.stderr).to.include("a file with that name is in the way");
  });

  it("exits 1 when the directory isn't writable", function () {
    if (process.getuid && process.getuid() === 0) this.skip();
    const ro = path.join(dir, "ro");
    fs.mkdirSync(ro, { mode: 0o555 });
    try {
      const res = extract(ro);
      expect(res.code).to.equal(1);
      expect(res.stderr).to.match(/Cannot write .*: permission denied/);
    } finally {
      fs.chmodSync(ro, 0o755);
    }
  });
});
