const { safe } = require("./sanitize");

function formatTableRow(values, columnWidths) {
  return values
    .map((value, i) => ` ${safe(value).padEnd(columnWidths[i])} `)
    .join("|");
}

function calculateColumnWidths(rows) {
  if (rows.length === 0) return [];
  return rows[0].map((_, i) =>
    Math.max(...rows.map((row) => safe(row[i]).length)),
  );
}

function formatTable(headers, rows) {
  const widths = calculateColumnWidths([headers, ...rows]);
  const separator = widths.map((w) => "─".repeat(w + 2)).join("─");
  return [
    formatTableRow(headers, widths),
    separator,
    ...rows.map((row) => formatTableRow(row, widths)),
  ].join("\n");
}

module.exports = { formatTable, formatTableRow, calculateColumnWidths };
