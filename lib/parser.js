// Parse newline-delimited JSON. Unparseable lines are skipped; pass
// `stats` to receive the count in stats.skipped.
function parseTrace(content, stats = {}) {
  stats.skipped = 0;
  return content
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        stats.skipped++;
        return null;
      }
    })
    .filter(Boolean);
}

module.exports = { parseTrace };
