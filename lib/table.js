const { safe } = require("./sanitize");

// Width to fit tables to: the terminal's, or 160 columns when output isn't
// a terminal (COLUMNS overrides). --wide turns fitting off.
const DEFAULT_WIDTH = 160;
function tableWidth(options = {}) {
  if (options.wide) return Infinity;
  return process.stdout.columns || Number(process.env.COLUMNS) || DEFAULT_WIDTH;
}

// Cut text to width, ending in "…" if cut
function fit(text, width) {
  return text.length > width ? `${text.slice(0, width - 1)}…` : text;
}

function formatTableRow(values, columnWidths) {
  return values
    .map(
      (value, i) =>
        ` ${fit(safe(value), columnWidths[i]).padEnd(columnWidths[i])} `,
    )
    .join("|");
}

function calculateColumnWidths(rows) {
  if (rows.length === 0) return [];
  return rows[0].map((_, i) =>
    Math.max(...rows.map((row) => safe(row[i]).length)),
  );
}

// Width most of a column's cells fit in (its 90th percentile), so a column
// with one long cell, e.g. the one error in a run, isn't sized by it
function typicalWidth(rows, i) {
  if (rows.length === 0) return 0;
  const lengths = rows.map((row) => safe(row[i]).length).sort((a, b) => a - b);
  return lengths[Math.floor(0.9 * (lengths.length - 1))];
}

// Narrow columns until the table fits maxWidth: first those with a few
// cells much longer than the rest (down to their typical width), then the
// widest. No column goes below its header or 10 characters.
function fitWidths(widths, headers, maxWidth, rows = []) {
  const fitted = [...widths];
  const total = () => fitted.reduce((sum, w) => sum + w + 3, -1);
  const floor = headers.map((h, i) =>
    Math.min(widths[i], Math.max(safe(h).length, 10)),
  );
  const typical = headers.map((_, i) =>
    Math.max(floor[i], typicalWidth(rows, i)),
  );
  for (const target of [typical, floor]) {
    while (total() > maxWidth) {
      const widest = fitted.reduce(
        (best, w, i) =>
          w - target[i] > fitted[best] - target[best] ? i : best,
        0,
      );
      if (fitted[widest] <= target[widest]) break;
      fitted[widest] -= 1;
    }
  }
  return fitted;
}

// Table with a header row; cells that don't fit maxWidth end in "…". Lines
// have no trailing spaces.
function formatTable(headers, rows, { maxWidth = Infinity } = {}) {
  const widths = fitWidths(
    calculateColumnWidths([headers, ...rows]),
    headers,
    maxWidth,
    rows,
  );
  const separator = widths.map((w) => "─".repeat(w + 2)).join("─");
  return [
    formatTableRow(headers, widths).trimEnd(),
    separator,
    ...rows.map((row) => formatTableRow(row, widths).trimEnd()),
  ].join("\n");
}

module.exports = {
  formatTable,
  formatTableRow,
  calculateColumnWidths,
  tableWidth,
};
