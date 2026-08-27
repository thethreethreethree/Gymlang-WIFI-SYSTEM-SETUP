/**
 * CSV export helpers — one implementation, used by every export route.
 *
 * There were FIVE copies of a `csvCell` function, one per export route, all
 * identical and all missing the same two things. A13: author the space, not the
 * instance — a rule that lives in five places is a rule that gets fixed in one.
 *
 * 02-BACKEND-BLUEPRINT §12, in full:
 *   - quote every cell; double internal quotes            (the copies did this)
 *   - neutralise leading =, +, -, @                       (none of them did)
 *   - emit a UTF-8 BOM or non-ASCII names mangle in Excel (none of them did)
 *   - authorise the export route itself — it is a data egress path, not a page
 *     (each route still does this; it is not this file's job)
 */

/**
 * U+FEFF. Without it Excel reads the file as the local codepage and any
 * non-ASCII name — which on a Philippine gym's member list is most of them —
 * arrives mangled. 02-BACKEND-BLUEPRINT §12.
 */
export const CSV_BOM = "﻿";

/** Excel and Sheets treat a leading =, +, - or @ as the start of a FORMULA. */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

/**
 * One CSV cell.
 *
 * The formula guard prefixes a single quote, which spreadsheets strip on display
 * while refusing to evaluate what follows. Without it a member whose name is
 * `=HYPERLINK("http://evil","click")` becomes a live link in the owner's
 * spreadsheet — the export is the attack delivery, and the person who opens it
 * is the gym owner.
 *
 * Note the guard runs BEFORE quoting, so the apostrophe ends up inside the
 * quotes where it belongs.
 */
export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (FORMULA_LEAD.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A whole CSV document: header row, data rows, and the BOM Excel needs. */
export function csvDocument(headers: string[], rows: Array<Record<string, unknown>>): string {
  const body = [
    headers.map(csvCell).join(","),
    ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(",")),
  ].join("\n");
  // U+FEFF. Without it Excel reads the file as the local codepage and any
  // non-ASCII name — which on a Philippine gym's member list is most of them —
  // arrives mangled.
  return "﻿" + body;
}

/** Response headers for a CSV download. */
export function csvHeaders(filename: string): HeadersInit {
  return {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
  };
}
