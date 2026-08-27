#!/usr/bin/env bash
# Phase 8 — install, schedule, run and RESTORE FROM a backup. Runs ON the box.
#
# 05-DEPLOYMENT-METHOD §10. The deliverable is not the dump; it is the restore.
# "A backup you have never restored from is a hypothesis."
#
# Scheduled at 04:40 UTC, deliberately away from the box's other jobs:
# wds-backup runs 03:17 and dpkg-db-backup runs 00:00.
#
# Grants luduzo_owner CREATEDB so the restore CHECK can run unattended, without
# sudo. That is a direct answer to an entry in the founder's own residuals queue:
# "The database backup cannot be VERIFIED from here … /var/lib/postgresql/backups
# is drwx------ postgres postgres and cannot be listed", which left the honest
# state as UNVERIFIED. A verification that needs a human password is a
# verification that stops happening.
set -uo pipefail

read -r SUDOPW
ASKPASS=$(mktemp)
cat > "$ASKPASS" <<'ASK'
#!/bin/sh
printf '%s\n' "$LUDUZO_SUDO"
ASK
chmod 700 "$ASKPASS"
export LUDUZO_SUDO="$SUDOPW"
trap 'rm -f "$ASKPASS"' EXIT
s() { SUDO_ASKPASS="$ASKPASS" sudo -A "$@"; }

echo "=== 1. let the owner create databases, so verification needs no sudo ==="
s -u postgres psql -q -c "alter role luduzo_owner createdb" && echo "  luduzo_owner may now createdb"

echo "=== 2. install the backup script ==="
install -m 700 /home/deploy/backup.sh /home/deploy/luduzo-backup.sh
mkdir -p /var/lib/luduzo/backups 2>/dev/null || s mkdir -p /var/lib/luduzo/backups
s chown deploy:deploy /var/lib/luduzo/backups
chmod 700 /var/lib/luduzo/backups
echo "  $(stat -c '%n %U:%G %a' /var/lib/luduzo/backups)"

echo "=== 3. systemd service + timer ==="
TMP=$(mktemp)
cat > "$TMP" <<'UNIT'
[Unit]
Description=LUDUZO database backup
After=postgresql.service

[Service]
Type=oneshot
User=deploy
ExecStart=/home/deploy/luduzo-backup.sh
UNIT
s cp "$TMP" /etc/systemd/system/luduzo-backup.service

cat > "$TMP" <<'TIMER'
[Unit]
Description=LUDUZO database backup, daily

[Timer]
# 04:40 UTC — away from wds-backup (03:17) and dpkg-db-backup (00:00), because
# two heavy jobs at once on a shared box is how a neighbour falls over.
OnCalendar=*-*-* 04:40:00
Persistent=true

[Install]
WantedBy=timers.target
TIMER
s cp "$TMP" /etc/systemd/system/luduzo-backup.timer
rm -f "$TMP"

s systemctl daemon-reload
s systemctl enable --now luduzo-backup.timer
echo "  timer: $(systemctl is-active luduzo-backup.timer) / $(systemctl is-enabled luduzo-backup.timer)"
systemctl list-timers luduzo-backup.timer --no-pager 2>/dev/null | sed -n '2p' | sed 's/^/  next: /'

echo "=== 4. run it once, now ==="
/home/deploy/luduzo-backup.sh || { echo "BACKUP FAILED"; exit 1; }

DUMP=$(ls -t /var/lib/luduzo/backups/luduzo-*.dump 2>/dev/null | head -1)
echo "  artefact: $(basename "$DUMP")  $(stat -c %s "$DUMP") bytes"

echo "=== 5. THE ACTUAL TEST: restore it and read data back out ==="
# Restoring into a SCRATCH database. The live one is never touched.
SCRATCH="luduzo_restore_check"
psql -h 127.0.0.1 -U luduzo_owner -d postgres -q -c "drop database if exists $SCRATCH" 2>/dev/null
psql -h 127.0.0.1 -U luduzo_owner -d postgres -q -c "create database $SCRATCH" || { echo "could not create the scratch database"; exit 1; }

pg_restore -h 127.0.0.1 -U luduzo_owner -d "$SCRATCH" --no-owner --no-privileges "$DUMP" 2>/dev/null
echo "  restored into $SCRATCH"

echo "  --- data read back OUT of the restored copy ---"
psql -h 127.0.0.1 -U luduzo_owner -d "$SCRATCH" -tA -F' | ' -c "
  select 'organizations', count(*)::text from organizations
  union all select 'auth.users', count(*)::text from auth.users
  union all select 'organization_members', count(*)::text from organization_members
  union all select 'tables', count(*)::text from information_schema.tables where table_schema='public'
" | sed 's/^/    /'

echo "  --- the gym itself, by name, out of the restored copy ---"
psql -h 127.0.0.1 -U luduzo_owner -d "$SCRATCH" -tA -c "select name || ' (' || slug || ')' from organizations" | sed 's/^/    /'

ORGS=$(psql -h 127.0.0.1 -U luduzo_owner -d "$SCRATCH" -tAc "select count(*) from organizations")
if [ "${ORGS:-0}" -lt 1 ]; then
  echo "  VERIFY FAILED: the restored copy has no organizations. The backup is NOT proven."
  psql -h 127.0.0.1 -U luduzo_owner -d postgres -q -c "drop database $SCRATCH"
  exit 1
fi

psql -h 127.0.0.1 -U luduzo_owner -d postgres -q -c "drop database $SCRATCH"
echo "  scratch database dropped"
echo
echo "RESTORE PROVEN: data was read back out of the artefact, not merely written to it."
echo "OPEN ITEM: these dumps live on the same box as the database. That protects"
echo "against a bad change, NOT against losing the server. Copying them off-box"
echo "remains unaddressed and is the founder's call."
