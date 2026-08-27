import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { uploadsRoot, contentTypeFor } from "@/lib/uploads";

/**
 * Serve one member document.
 *
 * This route exists because migration 0004's storage policies had to go when
 * Supabase Storage did, and something had to carry the rule they encoded. It
 * carries it by NOT reimplementing it.
 *
 * ─── HOW AUTHORISATION WORKS HERE ────────────────────────────────────────────
 * The document is addressed by its ROW ID, and the row is fetched as the signed-
 * in user. Three policies already decide who may see it:
 *
 *   member_documents_select      staff of the gym
 *   member_documents_select_own  the member the document belongs to
 *   member_documents_write       owner / admin / manager / front_desk
 *
 * If RLS returns the row, the caller is allowed to see it — that is the whole
 * check, and it is the same check the rest of the application gets. Writing a
 * second copy of those conditions in TypeScript would create two rules that
 * drift, and the copy in the file server is the one nobody would remember to
 * update. 07-HANDOVER-GATE §F: an export or data route authorises independently
 * of the page that linked to it; this does, and it does so through the database.
 *
 * A missing row and a forbidden row both return 404, deliberately. Distinguishing
 * them would confirm that a document exists at that id for some other gym.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return new NextResponse("Not found", { status: 404 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });

  const { data } = await supabase
    .from("member_documents")
    .select("id, file_path, kind")
    .eq("id", id)
    .limit(1);

  const doc = (data ?? [])[0] as { file_path: string | null; kind: string | null } | undefined;
  if (!doc?.file_path) return new NextResponse("Not found", { status: 404 });

  // The stored path came from us, but treat it as hostile anyway: resolve it and
  // confirm it lands INSIDE the upload root. If a path ever reaches the database
  // by another route, this is what stops "../../etc/passwd" being served.
  const root = path.resolve(uploadsRoot());
  const abs = path.resolve(root, doc.file_path);
  if (!abs.startsWith(root + path.sep)) {
    return new NextResponse("Not found", { status: 404 });
  }

  try {
    const info = await stat(abs);
    if (!info.isFile()) return new NextResponse("Not found", { status: 404 });
    const bytes = await readFile(abs);

    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": contentTypeFor(doc.file_path),
        "Content-Length": String(info.size),
        // inline: a waiver is usually read, not filed. The browser still offers
        // a download, and the filename is ours, never the uploader's.
        "Content-Disposition": `inline; filename="${(doc.kind ?? "document").replace(/[^a-z0-9-]/gi, "-")}${path.extname(abs)}"`,
        // Private and revalidated: the file sits behind per-user authorisation,
        // so a shared cache must never hold it.
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    // The row says there is a file and the disk disagrees. That is worth knowing
    // about, but it is still a 404 to the person asking.
    console.error(`[documents] row ${id} references a missing file: ${doc.file_path}`);
    return new NextResponse("Not found", { status: 404 });
  }
}
