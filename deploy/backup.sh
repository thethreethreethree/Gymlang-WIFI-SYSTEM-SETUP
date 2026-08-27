#!/usr/bin/env bash
# LUDUZO database backup. Runs ON the box as `deploy`, on a timer. No sudo.
#
# 05-DEPLOYMENT-METHOD §10, point by point:
#   - the database's OWN online backup command, never a file copy (copying a live
#     database in write-ahead mode can capture a torn state)
#   - VERIFY the artefact: integrity checked, suspiciously small output rejected
#   - log every run WITH A ROW COUNT, so a silently-empty backup is visible
#   - rolling retention: the point is recovering from a bad change noticed late
#   - scheduled AWAY from other jobs (wds-backup runs 03:17; this runs 04:40)
#
# WHERE IT WRITES, AND WHY IT MATTERS. /var/lib/luduzo/backups is owned by
# `deploy`, not by `postgres`. The founder's own residuals queue records the
# alternative as a real problem: "/var/lib/postgresql/backups is drwx------
# postgres postgres and cannot be listed" — so the backup check could not run
# without a sudo password and the honest state was UNVERIFIED. Ours is
# verifiable by the same user that writes it, unattended.
#
# The custom format (-Fc) is compressed AND selectively restorable, and
# `pg_restore --list` on it is a genuine integrity check: it parses the archive's
# table of contents and fails on a truncated or corrupt file.
set -uo pipefail

DB=luduzo
USER_=luduzo_owner
DIR=/var/lib/luduzo/backups
LOG=$DIR/backup.log
KEEP_DAYS=14
MIN_BYTES=20000          # a dump of this schema is far larger; below this is a failure

mkdir -p "$DIR"
chmod 700 "$DIR"

TS=$(date -u +%Y%m%dT%H%M%SZ)
OUT="$DIR/luduzo-$TS.dump"

log() { printf '%s  %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" | tee -a "$LOG"; }

# A row count taken BEFORE the dump, recorded beside it. §10: "Log every run with
# a row count, so a silently-empty backup is visible." A backup of an empty
# database is not an error — but it must never look like a backup of a full one.
ROWS=$(psql -h 127.0.0.1 -U "$USER_" -d "$DB" -tAc "
  select coalesce(sum(n_live_tup),0) from pg_stat_user_tables" 2>/dev/null || echo "?")

if ! pg_dump -h 127.0.0.1 -U "$USER_" -d "$DB" -Fc -f "$OUT" 2>>"$LOG"; then
  log "FAILED: pg_dump returned non-zero. No artefact trusted."
  rm -f "$OUT"
  exit 1
fi

SIZE=$(stat -c %s "$OUT" 2>/dev/null || echo 0)
if [ "$SIZE" -lt "$MIN_BYTES" ]; then
  log "FAILED: artefact is ${SIZE} bytes, below the ${MIN_BYTES} floor. Rejected and deleted."
  rm -f "$OUT"
  exit 1
fi

# Integrity: parse the archive's table of contents. A truncated or corrupt dump
# fails here, and this is the difference between "a file exists" and "a backup
# exists" — the distinction AMD-013 exists because of.
TOC=$(pg_restore --list "$OUT" 2>>"$LOG" | grep -c ';' || echo 0)
if [ "$TOC" -lt 50 ]; then
  log "FAILED: archive lists only ${TOC} entries — not a complete dump. Rejected."
  rm -f "$OUT"
  exit 1
fi

log "OK  $(basename "$OUT")  bytes=${SIZE}  toc_entries=${TOC}  live_rows=${ROWS}"

# Rolling retention.
DELETED=$(find "$DIR" -name 'luduzo-*.dump' -mtime "+$KEEP_DAYS" -print -delete | wc -l)
[ "$DELETED" -gt 0 ] && log "retention: removed ${DELETED} dump(s) older than ${KEEP_DAYS} days"

# ⚠ A SAME-MACHINE BACKUP PROTECTS AGAINST MISTAKES, NOT AGAINST LOSING THE
# MACHINE. §10 requires this be said to the owner in writing, so it is also said
# here, in the log, on every single run.
log "NOTE: these dumps live on the same box as the database. That protects against a bad change, NOT against losing the server. Copying them off-box is an open item."
exit 0
