#!/usr/bin/env node
/**
 * LUDUZO migration runner.
 *
 * The post-receive hook calls `npm run db:migrate`. LUDUZO has 61 raw .sql files
 * and, until now, nothing to call — so this is the missing piece between the
 * box's existing deploy system and this project's schema.
 *
 * WHY psql AND NOT A NODE DRIVER. These migrations are full-fat PostgreSQL:
 * dollar-quoted function bodies, DO blocks, enum guards. psql parses that
 * correctly by definition, it is already on the box (18.6), and it means the
 * deploy path gains no dependency. The cost is that psql must be on PATH.
 *
 * ORDER, and why grants are not tracked:
 *   1. db/0000_bootstrap.sql        the auth schema that replaces GoTrue
 *   2. supabase/migrations/*.sql    numeric order, 0001 .. 0061
 *   3. db/0000b_grants.sql          ALWAYS re-run, never recorded
 * GRANT ... ON ALL TABLES only affects tables that exist when it runs, so it has
 * to run after every batch. It is idempotent, so re-running costs nothing.
 *
 * DRIFT. Each applied file's sha256 is stored. If a recorded file changes on
 * disk the runner STOPS rather than silently skipping it — an edited migration
 * that has already run is a divergence between the code and the database, and
 * the deploy is the wrong moment to discover it quietly.
 *
 * Safe to re-run by construction (ThinkerThinker A12): every migration in this
 * project is written with IF NOT EXISTS / guarded DO blocks / DROP-IF-EXISTS.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const URL_ = process.env.DATABASE_URL;
const ALWAYS = "db/0000b_grants.sql";

if (!URL_) {
  console.error("DATABASE_URL is not set. It is written on the box, never copied from a laptop.");
  process.exit(1);
}

const sql = (args, input) =>
  execFileSync("psql", [URL_, "-v", "ON_ERROR_STOP=1", "--no-psqlrc", ...args], {
    input,
    encoding: "utf8",
    stdio: input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });

const list = (dir, filter) => {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs).filter((f) => f.endsWith(".sql") && filter(f)).sort()
    .map((f) => `${dir}/${f}`);
};

const pending = [
  ...list("db", (f) => f !== path.basename(ALWAYS)),
  ...list("supabase/migrations", () => true),
];

/**
 * Hash the NORMALISED content, not the bytes.
 *
 * Line endings are not part of what a migration means, and they change without
 * anyone editing anything: these files were first applied from a tar upload with
 * LF endings, then git checked the same files out with CRLF, and every hash
 * moved. The runner correctly refused to continue — on a difference that was not
 * a difference. Normalising CRLF to LF and trimming the trailing newline makes
 * drift detection mean "someone edited an applied migration", which is the only
 * thing it should ever mean.
 */
const sha = (rel) =>
  crypto
    .createHash("sha256")
    .update(
      fs
        .readFileSync(path.join(ROOT, rel), "utf8")
        .split(String.fromCharCode(13))
        .join("")
        .trimEnd(),
    )
    .digest("hex");

/* ------------------------------------------------------------- run */

sql(["-q", "-c",
  "create table if not exists schema_migrations (" +
  " filename text primary key, sha256 text not null, applied_at timestamptz not null default now())"]);

const appliedRows = sql(["-tAF", "", "-c", "select filename, sha256 from schema_migrations"]);
const applied = new Map(
  appliedRows.split("\n").filter(Boolean).map((l) => l.split("")).map(([f, h]) => [f, h])
);

let ran = 0;
for (const rel of pending) {
  const hash = sha(rel);
  const prev = applied.get(rel);

  if (prev && prev === hash) continue;

  if (prev && prev !== hash) {
    console.error(`\nDRIFT: ${rel} has changed since it was applied.`);
    console.error("  A migration that already ran must not be edited — add a new one instead.");
    console.error("  Nothing further was applied. Resolve this before deploying.\n");
    process.exit(1);
  }

  process.stdout.write(`[migrate] ${rel} ... `);
  try {
    sql(["-q", "-f", path.join(ROOT, rel)]);
  } catch (err) {
    console.error("FAILED\n");
    console.error(String(err.stderr || err.message).trim());
    console.error(`\n[migrate] stopped at ${rel}. ${ran} applied before it.\n`);
    process.exit(1);
  }
  sql(["-q", "-c", "insert into schema_migrations (filename, sha256) values ($$" + rel + "$$, $$" + hash + "$$)" +
      " on conflict (filename) do update set sha256 = excluded.sha256, applied_at = now()"]);
  console.log("ok");
  ran += 1;
}

process.stdout.write(`[migrate] ${ALWAYS} (always) ... `);
try {
  sql(["-q", "-f", path.join(ROOT, ALWAYS)]);
  console.log("ok");
} catch (err) {
  console.error("FAILED\n" + String(err.stderr || err.message).trim());
  process.exit(1);
}

console.log(`[migrate] done — ${ran} newly applied, ${applied.size} already present.`);
