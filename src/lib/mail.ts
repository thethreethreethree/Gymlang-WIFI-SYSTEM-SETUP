/**
 * Transactional mail, through the box's own relay on loopback.
 *
 * Adapted from the relay project's own `api/client.mjs` — its contract, its
 * retry shape, and its hard-won rules kept verbatim:
 *
 *   - `text` is REQUIRED. HTML-only mail is a documented spam signal and the
 *     relay rejects it outright.
 *   - the idempotency key must derive from the THING being sent about, never
 *     from the moment of sending. If the POST times out AFTER the relay accepted
 *     the message, the retry must carry the SAME key or the person gets two
 *     emails. A key from the reset token is safe; a UUID per call is a duplicate.
 *   - 409 means "already accepted" and is a SUCCESS for the caller — the person
 *     has their email.
 *   - 4xx other than 409/429 is our bug: fail fast, do not retry.
 *
 * D3: transactional only. Bulk gym announcements do not go through here — the
 * relay shares one IP with eleven client sites, and a stale member list is how
 * that IP's reputation dies.
 */

const RELAY_URL = process.env.MAILRELAY_URL || "http://127.0.0.1:3006/internal/send";

export interface MailResult {
  ok: boolean;
  duplicate?: boolean;
  error?: string;
}

/**
 * Never throws. A booking, a signup or a password reset must not fail because
 * the confirmation email did — the relay queues and retries on its own, so a
 * transient problem here does not lose the message.
 */
export async function sendMail(opts: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  idempotencyKey: string;
  fromName?: string;
  fromLocal?: string;
  replyTo?: string;
}): Promise<MailResult> {
  const key = process.env.MAILRELAY_API_KEY;
  const fromDomain = process.env.MAILRELAY_FROM;

  if (!key || !fromDomain) {
    // Fail closed and SAY SO. Silently doing nothing is how a password reset
    // becomes "the email never arrived" with no trace anywhere.
    console.error("[mail] MAILRELAY_API_KEY or MAILRELAY_FROM is not set — nothing was sent");
    return { ok: false, error: "mail is not configured" };
  }
  if (!opts.text) return { ok: false, error: "text is required" };

  const body = JSON.stringify({
    fromDomain,
    fromName: opts.fromName ?? "LUDUZO",
    fromLocal: opts.fromLocal ?? "noreply",
    to: opts.to,
    replyTo: opts.replyTo,
    subject: opts.subject,
    text: opts.text,
    html: opts.html,
  });

  let lastError = "unknown";
  for (let attempt = 0; attempt <= 2; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10_000);
    try {
      const res = await fetch(RELAY_URL, {
        method: "POST",
        signal: ac.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
          "Idempotency-Key": opts.idempotencyKey,
        },
        body,
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };

      if (res.status === 202) return { ok: true };
      if (res.status === 409) return { ok: true, duplicate: true };

      // Our bug — retrying will not fix a bad payload, a wrong domain or a
      // revoked key.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        console.error(`[mail] relay rejected the message (${res.status}): ${data.error}`);
        return { ok: false, error: data.error ?? `rejected (${res.status})` };
      }
      lastError = data.error ?? `relay ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
  }

  console.error(`[mail] FAILED for ${opts.to}: ${lastError}`);
  return { ok: false, error: lastError };
}
