/**
 * Escape HTML special characters to prevent XSS when building printable markup.
 */
export function escapeHtml(value: unknown): string {
  const str = value === null || value === undefined ? "" : String(value);
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Neutralize spreadsheet formula injection (CSV / Excel CWE-1236).
 * Prefixes cells starting with `=`, `+`, `-`, `@`, tab, or CR with a single quote.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Export data as CSV file download.
 */
export function exportToCSV(data: Record<string, unknown>[], filename: string) {
  if (!data.length) return;
  const headers = Object.keys(data[0]);
  const csvRows = [
    headers.map((h) => sanitizeCsvCell(h)).join(","),
    ...data.map((row) => headers.map((h) => sanitizeCsvCell(row[h])).join(",")),
  ];
  const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Export data as a simple PDF (HTML-based print) with full HTML escaping.
 */
export function exportToPDF(title: string, data: Record<string, unknown>[], filename: string) {
  if (!data.length) return;
  const headers = Object.keys(data[0]);
  const safeDocTitle = escapeHtml(filename || title);
  const safeHeading = escapeHtml(title);
  const tableRows = data
    .map(
      (row) =>
        `<tr>${headers
          .map(
            (h) =>
              `<td style="padding:6px 10px;border:1px solid #ddd;font-size:12px">${escapeHtml(row[h])}</td>`
          )
          .join("")}</tr>`
    )
    .join("");

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${safeDocTitle}</title><style>
    body{font-family:system-ui,sans-serif;padding:24px}
    h1{font-size:18px;margin-bottom:16px}
    table{border-collapse:collapse;width:100%}
    th{padding:8px 10px;border:1px solid #ccc;background:#f5f5f5;font-size:12px;text-align:left}
  </style></head><body>
    <h1>${safeHeading}</h1>
    <table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${tableRows}</tbody></table>
  </body></html>`;

  const blob = new Blob([html], { type: "text/html;charset=utf-8;" });
  const blobUrl = URL.createObjectURL(blob);
  const win = window.open(blobUrl, "_blank", "noopener,noreferrer");
  if (win) {
    setTimeout(() => {
      try {
        win.print();
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }, 300);
  } else {
    URL.revokeObjectURL(blobUrl);
  }
}
