/**
 * Can the APPLICATION actually send an email?
 *
 * There are two mail paths on this box and they behave differently, which is
 * how this stayed confusing for so long:
 *
 *   health check ->  sendmail -> postfix -> Gmail        WORKS today
 *   application  ->  relay API (127.0.0.1:3006)          403, refused
 *
 * Generalising from the first to the second is exactly the mistake that made an
 * earlier report say email was fine. It is not: the relay gates every domain
 * behind verify-client-domain.sh, which checks that the LOCAL private key
 * matches the PUBLISHED DKIM record. The record at mail._domainkey.luduzo
 * currently contains an instruction sentence rather than a key, so:
 *
 *   opendkim-testkey: syntax error in key data (ASCII 0x44 at offset 4)
 *
 * 0x44 is "D" — the D of "the DKIM string above". The domain is therefore never
 * activated and the relay refuses everything the app sends, including every
 * password reset.
 *
 * This suite FAILS while that is true, and that is the point. It is the honest
 * signal for a gap that three other green suites could not see, and it turns
 * green by itself the moment the DNS record is corrected and the domain is
 * verified — no change needed here.
 */
import { sendMail } from "../src/lib/mail.ts";

let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

check("the relay is configured", !!process.env.MAILRELAY_URL && !!process.env.MAILRELAY_API_KEY && !!process.env.MAILRELAY_FROM,
      "MAILRELAY_URL / MAILRELAY_API_KEY / MAILRELAY_FROM must all be set");

const r = await sendMail({
  to: "postmaster@luduzo.snapaweb.com",
  subject: "LUDUZO mail-path check",
  text: "Automated check that the application can hand a message to the relay.",
  idempotencyKey: `mailpath-${Math.floor(Date.now() / 60000)}`,
});

check("the application can send an email", r.ok === true, r.error ?? "");

if (!r.ok && /not active/i.test(r.error ?? "")) {
  console.log("");
  console.log("  The domain is not activated at the relay. The fix, in order:");
  console.log("    1. Correct the TXT record at mail._domainkey.luduzo");
  console.log("       (the exact value is in docs/DKIM-RECORD.txt)");
  console.log("    2. sudo bash /opt/mailrelay/scripts/verify-client-domain.sh luduzo.snapaweb.com");
  console.log("    3. re-run this check");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
