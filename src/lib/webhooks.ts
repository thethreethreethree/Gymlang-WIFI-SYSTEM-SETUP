/**
 * Webhook delivery rules — and the reason this file is mostly a firewall.
 *
 * A webhook is the one feature in LUDUZO where a URL typed by a user causes OUR
 * server to make a request. That inverts the normal trust direction. Everywhere
 * else the internet talks to us and we decide what to answer; here, someone
 * else decides what we go and talk to, from inside our own network.
 *
 * What that gets you if it is unguarded (SSRF):
 *
 *   http://127.0.0.1:3114/organizations   → PostgREST, which is bound to
 *                                            loopback precisely because it is
 *                                            not supposed to be reachable
 *   http://127.0.0.1:5432                 → Postgres itself
 *   http://169.254.169.254/               → the cloud metadata service on most
 *                                            providers; on some, credentials
 *   http://10.0.0.5/                      → anything else on the private network
 *
 * The attacker does not need to break in. They sign up for a gym account, paste
 * the address into the webhook form, and we fetch it for them. Blocking this is
 * not defence in depth; it is the feature's actual boundary.
 *
 * TWO CHECKS, DELIBERATELY:
 *   1. `checkWebhookUrl` runs when the owner SAVES the webhook, so they are told
 *      no immediately, in words, instead of watching deliveries fail forever.
 *   2. `resolveWebhookTarget` runs again at DELIVERY time, because a name that
 *      resolved to a public address on Tuesday can resolve to 127.0.0.1 today.
 *      A save-time check alone is a check of the past.
 *
 * WHAT THIS DOES NOT CLOSE, stated plainly: between our DNS lookup and fetch's
 * own lookup there is a window in which an authoritative server with a
 * one-second TTL could answer differently (DNS rebinding). Closing it properly
 * means pinning the connection to the address we validated, which Node's fetch
 * does not expose. Redirects are blocked outright, which removes the far easier
 * version of the same attack, and the window is measured in milliseconds against
 * an attacker who must already control a domain. It is a known, bounded residual
 * — not an oversight.
 */
import { lookup } from "node:dns/promises";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/** A receiver that cannot answer in ten seconds is down, not slow. */
export const WEBHOOK_TIMEOUT_MS = 10_000;

/** Six tries across roughly a day, then the delivery is dead and stays dead. */
export const MAX_ATTEMPTS = 6;

/** How long we wait before attempt N+1. Spread wide enough to outlast a deploy. */
export function backoffSeconds(attempts: number): number {
  const ladder = [30, 120, 600, 3_600, 21_600];
  return ladder[Math.min(attempts, ladder.length - 1)] ?? 21_600;
}

/* ────────────────────────────── address rules ────────────────────────────── */

const v4 = (a: number, b: number, c: number, d: number) => ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;

/**
 * IPv4 ranges that must never be a webhook target, with the reason each is here.
 * Loopback and the private ranges are the obvious ones; the rest are the ones
 * that get forgotten and then used.
 */
const BLOCKED_V4: Array<{ net: number; bits: number; why: string }> = [
  { net: v4(0, 0, 0, 0), bits: 8, why: "this host" },
  { net: v4(10, 0, 0, 0), bits: 8, why: "a private network" },
  { net: v4(100, 64, 0, 0), bits: 10, why: "carrier-grade NAT space" },
  { net: v4(127, 0, 0, 0), bits: 8, why: "this server itself" },
  { net: v4(169, 254, 0, 0), bits: 16, why: "link-local — this is where cloud metadata services live" },
  { net: v4(172, 16, 0, 0), bits: 12, why: "a private network" },
  { net: v4(192, 0, 0, 0), bits: 24, why: "IETF protocol assignments" },
  { net: v4(192, 0, 2, 0), bits: 24, why: "documentation-only space" },
  { net: v4(192, 88, 99, 0), bits: 24, why: "deprecated 6to4 relay space" },
  { net: v4(192, 168, 0, 0), bits: 16, why: "a private network" },
  { net: v4(198, 18, 0, 0), bits: 15, why: "benchmarking space" },
  { net: v4(198, 51, 100, 0), bits: 24, why: "documentation-only space" },
  { net: v4(203, 0, 113, 0), bits: 24, why: "documentation-only space" },
  { net: v4(224, 0, 0, 0), bits: 4, why: "multicast" },
  { net: v4(240, 0, 0, 0), bits: 4, why: "reserved space" },
];

function checkV4(ip: string): string | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return "that is not a usable address";
  }
  const addr = v4(parts[0], parts[1], parts[2], parts[3]);
  for (const range of BLOCKED_V4) {
    const mask = range.bits === 0 ? 0 : (0xffffffff << (32 - range.bits)) >>> 0;
    if ((addr & mask) >>> 0 === range.net) return range.why;
  }
  return null;
}

function checkV6(ip: string): string | null {
  const lower = ip.toLowerCase().split("%")[0]; // strip any zone index

  // ::ffff:127.0.0.1 is 127.0.0.1 wearing a hat. Unwrap it and judge the v4.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return checkV4(mapped[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
    return checkV4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join("."));
  }

  if (lower === "::1") return "this server itself";
  if (lower === "::") return "this host";
  const head = lower.split(":")[0];
  const first = parseInt(head || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return "a private network";
  if ((first & 0xffc0) === 0xfe80) return "link-local — this is where cloud metadata services live";
  if ((first & 0xff00) === 0xff00) return "multicast";
  // 2002::/16 (6to4) and 64:ff9b::/96 (NAT64) both embed an IPv4 address that
  // would otherwise skip the v4 rules entirely.
  if (first === 0x2002) return "6to4 space, which can encode a private address";
  if (lower.startsWith("64:ff9b:")) return "NAT64 space, which can encode a private address";
  return null;
}

/** Why this address may not be a webhook target, or null if it is fine. */
export function blockedReason(ip: string): string | null {
  const kind = isIP(ip);
  if (kind === 4) return checkV4(ip);
  if (kind === 6) return checkV6(ip);
  return "that is not a usable address";
}

/* ────────────────────────────── the url itself ───────────────────────────── */

export interface UrlVerdict {
  ok: boolean;
  error?: string;
}

/**
 * Save-time check: shape only, no DNS. Fast enough to run on every keystroke and
 * honest about what it cannot know yet.
 */
export function checkWebhookUrl(raw: string): UrlVerdict {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: "that is not a valid URL — it should start with https:// and include a host." };
  }

  if (url.protocol !== "https:") {
    // Not pedantry: the payload carries member names and check-in times.
    return { ok: false, error: "the address must start with https:// — this sends member data, and http would send it in the clear." };
  }
  if (url.username || url.password) {
    return { ok: false, error: "remove the username and password from the address; send credentials in a query parameter or rely on the signature instead." };
  }
  if (url.port && !["", "443", "8443"].includes(url.port)) {
    return { ok: false, error: `port ${url.port} is not allowed — use the standard https port.` };
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    const why = blockedReason(host);
    if (why) return { ok: false, error: `${host} is ${why}, so it cannot receive webhooks.` };
    return { ok: true };
  }
  if (/^localhost$/i.test(host) || /\.localhost$/i.test(host) || /\.internal$/i.test(host) || /\.local$/i.test(host)) {
    return { ok: false, error: `${host} points back at this server, so it cannot receive webhooks.` };
  }
  if (!host.includes(".")) {
    return { ok: false, error: "use a full domain name, like hooks.example.com." };
  }
  return { ok: true };
}

/**
 * Delivery-time check: the shape rules again, then DNS. Every address the name
 * resolves to must be public — one bad answer among four is still a way in.
 */
export async function resolveWebhookTarget(raw: string): Promise<UrlVerdict> {
  const shape = checkWebhookUrl(raw);
  if (!shape.ok) return shape;

  const host = new URL(raw.trim()).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return { ok: true }; // already judged above

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    return { ok: false, error: `${host} does not resolve.` };
  }
  if (addresses.length === 0) return { ok: false, error: `${host} does not resolve.` };

  for (const { address } of addresses) {
    const why = blockedReason(address);
    if (why) return { ok: false, error: `${host} resolves to ${address}, which is ${why}.` };
  }
  return { ok: true };
}

/* ────────────────────────────── the signature ────────────────────────────── */

/**
 * Sign like Stripe does, and for the same reason: the timestamp is INSIDE the
 * signed material, so a captured payload cannot be replayed at a receiver that
 * checks it. A bare HMAC of the body cannot express "this was sent now".
 */
export function signPayload(secret: string, body: string, timestamp: number): string {
  const mac = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

/** Provided so a receiver's implementation can be tested against ours. */
export function verifySignature(secret: string, body: string, header: string, toleranceSeconds = 300): boolean {
  const t = /t=(\d+)/.exec(header)?.[1];
  const v1 = /v1=([0-9a-f]+)/.exec(header)?.[1];
  if (!t || !v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const a = Buffer.from(expected, "hex"), b = Buffer.from(v1, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ────────────────────────────── the delivery ─────────────────────────────── */

export interface DeliveryResult {
  ok: boolean;
  status?: number;
  error?: string;
}

/**
 * Send one payload. Nothing here reads the database — that belongs to the runner,
 * so this stays testable without one.
 */
export async function deliver(url: string, secret: string, payload: unknown): Promise<DeliveryResult> {
  const guard = await resolveWebhookTarget(url);
  if (!guard.ok) return { ok: false, error: guard.error };

  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "LUDUZO-Webhooks/1.0",
        "X-Luduzo-Signature": signPayload(secret, body, timestamp),
        "X-Luduzo-Delivery-Timestamp": String(timestamp),
      },
      body,
      // A 302 to http://169.254.169.254 would defeat every check above, and
      // fetch follows redirects by default. This is the single most important
      // line in the request.
      redirect: "manual",
      signal: controller.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      return { ok: false, status: res.status, error: "the receiver redirected; webhooks are posted to the exact address given, never followed elsewhere." };
    }
    if (res.ok) return { ok: true, status: res.status };
    return { ok: false, status: res.status, error: `the receiver answered ${res.status}.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: /abort/i.test(msg) ? `no answer within ${WEBHOOK_TIMEOUT_MS / 1000} seconds.` : msg };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A 4xx other than 408/429 means the receiver understood us and said no. Retrying
 * that is not persistence, it is noise — the answer will not change.
 */
export function isPermanent(status?: number): boolean {
  if (status === undefined) return false;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}
