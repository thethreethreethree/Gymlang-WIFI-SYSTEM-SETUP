/**
 * File storage on our own disk — replaces the two Supabase Storage buckets.
 *
 * Governed by 02-BACKEND-BLUEPRINT §11, which this implements point by point:
 *   - sniff the MAGIC BYTES, because "content-type is whatever the client
 *     claimed. An extension check is not a check."
 *   - cap the size, and state the ACTUAL limit in the error
 *   - write OUTSIDE the deploy path, so shipping code can never delete an
 *     owner's uploads — hence UPLOADS_DIR, created on deploy, served by an
 *     nginx alias
 *   - timestamp the stored filename so replacing an asset busts caches
 *   - never trust a client-supplied filename as a path
 *
 * The path convention is inherited from the migrations this replaces and MUST
 * NOT drift: the first segment is the organization_id, which is exactly what
 * `storage.foldername(name)[1]` was checking in 0004/0061. The access rules
 * those policies encoded are preserved verbatim in those files.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const MAX_UPLOAD_BYTES = 2_000_000;

/** Root of the upload tree. Outside the deploy path, always. */
export function uploadsRoot(): string {
  // public/uploads is a LOCAL DEV fallback only (§11). On the box this is
  // /var/lib/luduzo/files, which `git push` can never touch.
  return process.env.UPLOADS_DIR || path.join(process.cwd(), "public", "uploads");
}

/**
 * Magic-byte signatures. An image is what its first bytes say it is, not what
 * its name or its Content-Type header claims.
 */
const SIGNATURES: Array<{ ext: string; mime: string; test: (b: Buffer) => boolean }> = [
  { ext: "png", mime: "image/png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: "jpg", mime: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: "gif", mime: "image/gif", test: (b) => b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a" },
  { ext: "webp", mime: "image/webp", test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
  // SVG is text and cannot be identified by magic bytes with any confidence —
  // and an SVG is a script-execution vector when served from our own origin.
  // Deliberately NOT accepted. That is a real limitation, not an oversight.
];

/** Documents may also be PDFs — a signed waiver usually is one. */
const DOC_SIGNATURES: typeof SIGNATURES = [
  ...SIGNATURES,
  { ext: "pdf", mime: "application/pdf", test: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-" },
];

/** Waivers scan at higher resolution than a logo, and PDFs carry fonts. */
export const MAX_DOCUMENT_BYTES = 8_000_000;

export interface StoredFile {
  /** Public URL path, served by nginx. */
  url: string;
  /** Path on disk, relative to uploadsRoot(). */
  relPath: string;
}

/**
 * Validate and store one uploaded image under `<bucket>/<orgId>/<kind>-<ts>.<ext>`.
 *
 * `orgId` and `kind` are the ONLY things that shape the path. The client's
 * filename is read for nothing at all — not even its extension, which comes
 * from the sniffed signature instead.
 */
export async function storeImage(
  bucket: "brand" | "member-documents",
  orgId: string,
  kind: string,
  file: File,
): Promise<{ ok: true; file: StoredFile } | { ok: false; error: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(orgId)) {
    return { ok: false, error: "internal error: bad organization reference." };
  }
  if (file.size === 0) return { ok: false, error: "that file was empty." };
  if (file.size > MAX_UPLOAD_BYTES) {
    // §11: state the ACTUAL limit.
    return { ok: false, error: `must be under ${(MAX_UPLOAD_BYTES / 1_000_000).toFixed(0)} MB — that one is ${(file.size / 1_000_000).toFixed(1)} MB.` };
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const sig = SIGNATURES.find((s) => s.test(bytes));
  if (!sig) {
    return { ok: false, error: "must be a PNG, JPEG, GIF or WebP image." };
  }

  // Timestamped so replacing an asset busts every cache that holds the old URL.
  const safeKind = kind.replace(/[^a-z0-9-]/gi, "").slice(0, 32) || "file";
  const name = `${safeKind}-${Date.now()}.${sig.ext}`;
  const relPath = path.posix.join(bucket, orgId, name);
  const abs = path.join(uploadsRoot(), bucket, orgId, name);

  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, bytes);

  return { ok: true, file: { url: `/uploads/${relPath}`, relPath } };
}

/**
 * Store a member document — a signed waiver, a medical clearance, a photo of one.
 *
 * Separate from storeImage because the accepted types and the size cap differ,
 * NOT because the validation differs: the magic-byte check is the same rule
 * applied to a wider set. Everything 02-BACKEND-BLUEPRINT §11 requires still
 * holds — sniffed, capped, outside the deploy path, timestamped, and the
 * client's filename used for nothing.
 *
 * The path convention is the one migration 0004's storage policies encoded and
 * which its replacement comment preserves verbatim:
 *     member-documents/<organization_id>/<member_id>/<file>
 */
export async function storeDocument(
  orgId: string,
  memberId: string,
  file: File,
): Promise<{ ok: true; file: StoredFile } | { ok: false; error: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !/^[0-9a-f-]{36}$/i.test(memberId)) {
    return { ok: false, error: "internal error: bad member or gym reference." };
  }
  if (file.size === 0) return { ok: false, error: "that file was empty." };
  if (file.size > MAX_DOCUMENT_BYTES) {
    return {
      ok: false,
      error: `must be under ${(MAX_DOCUMENT_BYTES / 1_000_000).toFixed(0)} MB — that one is ${(file.size / 1_000_000).toFixed(1)} MB.`,
    };
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const sig = DOC_SIGNATURES.find((s) => s.test(bytes));
  if (!sig) return { ok: false, error: "must be a PDF, PNG, JPEG, GIF or WebP file." };

  const name = `doc-${Date.now()}.${sig.ext}`;
  const relPath = path.posix.join("member-documents", orgId, memberId, name);
  const abs = path.join(uploadsRoot(), "member-documents", orgId, memberId, name);

  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, bytes);

  // The url is intentionally EMPTY. member-documents is never served by nginx,
  // and a document is fetched by its ROW ID, not its path — /documents/<id>/file.
  // Addressing by path would mean re-deriving "may this person see it" from the
  // path itself; addressing by id lets RLS answer, which is the only copy of
  // that rule (A13: ask the thing that owns it).
  return { ok: true, file: { url: "", relPath } };
}

/** Content type for a stored document, derived from what was actually sniffed. */
export function contentTypeFor(relPath: string): string {
  const ext = relPath.split(".").pop()?.toLowerCase();
  const hit = DOC_SIGNATURES.find((s) => s.ext === ext);
  return hit?.mime ?? "application/octet-stream";
}
