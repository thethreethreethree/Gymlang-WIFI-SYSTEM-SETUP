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
