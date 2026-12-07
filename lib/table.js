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

// Narrow the widest columns until the table fits maxWidth; no column goes
// below its header or 10 characters
function fitWidths(widths, headers, maxWidth) {
  const fitted = [...widths];
  const total = () => fitted.reduce((sum, w) => sum + w + 3, -1);
  const floor = headers.map((h, i) =>
    Math.min(widths[i], Math.max(safe(h).length, 10)),
  );
  while (total() > maxWidth) {
    const widest = fitted.reduce(
      (best, w, i) => (w - floor[i] > fitted[best] - floor[best] ? i : best),
      0,
    );
    if (fitted[widest] <= floor[widest]) break;
    fitted[widest] -= 1;
  }
  return fitted;
}

// Table with a header row; cells that don't fit maxWidth end in "…"
function formatTable(headers, rows, { maxWidth = Infinity } = {}) {
  const widths = fitWidths(
    calculateColumnWidths([headers, ...rows]),
    headers,
    maxWidth,
  );
  const separator = widths.map((w) => "─".repeat(w + 2)).join("─");
  return [
    formatTableRow(headers, widths),
    separator,
    ...rows.map((row) => formatTableRow(row, widths)),
  ].join("\n");
}

module.exports = {
  formatTable,
  formatTableRow,
  calculateColumnWidths,
  tableWidth,
};
