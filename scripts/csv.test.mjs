/**
 * CSV export safety — 02-BACKEND-BLUEPRINT §12.
 *
 * Needs no database, so unlike the db/auth suites this one runs in `npm test`
 * and cannot rot quietly.
 *
 * The attack this guards is not abstract: the person who opens the exported
 * spreadsheet is the gym OWNER, and the cell content came from a member-supplied
 * name. An export is a delivery mechanism.
 */
import { csvCell, CSV_BOM, csvDocument } from "../src/lib/csv.ts";

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? " — " + detail : ""}`); }
};

/* ── formula injection, the whole point ─────────────────────────────────── */

for (const lead of ["=", "+", "-", "@"]) {
  const evil = `${lead}HYPERLINK("http://evil","click")`;
  const out = csvCell(evil);
  check(`a cell starting with "${lead}" cannot be evaluated`, out.startsWith(`"'`) || out.startsWith("'"),
        `got ${out.slice(0, 12)}`);
}
check("tab-led content is neutralised too", csvCell("\tcmd").startsWith("'"));
// A carriage return ALSO forces quoting, so the guard lands INSIDE the quotes.
// The first version of this assertion only allowed a bare leading apostrophe and
// failed on correct output — 06-VERIFICATION §3: the test was wrong, not the code.
// Assert the property (the lead is neutralised), not one spelling of it.
const cr = csvCell("\r=1+1");
check("a carriage-return lead is neutralised", cr.includes("'\r=1+1"), cr);

/* ── quoting, which the old copies did get right ────────────────────────── */

check("a comma forces quoting", csvCell("Smith, John") === '"Smith, John"');
check("internal quotes are doubled", csvCell('He said "hi"') === '"He said ""hi"""');
check("a newline forces quoting", csvCell("line1\nline2") === '"line1\nline2"');
check("a plain value is left alone", csvCell("Ada") === "Ada");
check("null becomes empty, not the string null", csvCell(null) === "");
check("undefined becomes empty", csvCell(undefined) === "");
check("a number survives", csvCell(4200) === "4200");

/* ── a normal name must NOT be mangled by the guard ─────────────────────── */

check("an ordinary name is untouched", csvCell("Ada Lovelace") === "Ada Lovelace");
check("an email is untouched", csvCell("ada@example.com") === "ada@example.com");
check("a negative NUMBER is quoted-safe but still readable",
      csvCell(-42).includes("42"), csvCell(-42));

/* ── the document ───────────────────────────────────────────────────────── */

const doc = csvDocument(["name", "note"], [{ name: "Ada", note: "=1+1" }]);
check("the document starts with a BOM", doc.startsWith(CSV_BOM));
check("the BOM is exactly U+FEFF", CSV_BOM.charCodeAt(0) === 0xfeff);
check("the formula in a row is neutralised in the document", doc.includes("'=1+1"));
check("headers are present", doc.includes("name,note"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
