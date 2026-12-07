const { expect } = require("chai");
const path = require("path");
const { execSync } = require("child_process");
const { redactHeaders } = require("../lib/sanitize");

const PASSING_TRACE = path.join(__dirname, "fixtures", "github-signin.zip");
const SENSITIVE =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-access-token|api-key|bearer|token)$/i;

describe("Network redaction", () => {
  it("redacts sensitive headers in json output", () => {
    const out = execSync(
      `node bin/cli.js network ${PASSING_TRACE} --format json`,
      { encoding: "utf8", cwd: path.join(__dirname, "..") },
    );
    const requests = JSON.parse(out);
    const all = requests.flatMap((r) => [
      ...r.request_headers,
      ...r.response_headers,
    ]);
    const sensitive = all.filter((h) => SENSITIVE.test(h.name));
    // The fixture includes cookie and set-cookie headers
    expect(sensitive.length).to.be.greaterThan(0);
    for (const h of sensitive) {
      expect(h.value, h.name).to.equal("<redacted>");
    }
  });

  describe("redactHeaders()", () => {
    it("redacts arrays of { name, value }, case-insensitively", () => {
      const out = redactHeaders([
        { name: "Authorization", value: "Bearer secret" },
        { name: "content-type", value: "text/html" },
        { name: "Set-Cookie", value: "a=b" },
      ]);
      expect(out).to.deep.equal([
        { name: "Authorization", value: "<redacted>" },
        { name: "content-type", value: "text/html" },
        { name: "Set-Cookie", value: "<redacted>" },
      ]);
    });

    it("redacts plain objects", () => {
      expect(redactHeaders({ Cookie: "a=b", Accept: "*/*" })).to.deep.equal({
        Cookie: "<redacted>",
        Accept: "*/*",
      });
    });

    it("passes through non-objects", () => {
      expect(redactHeaders(undefined)).to.equal(undefined);
    });
  });
});
