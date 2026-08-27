#!/usr/bin/env bash
# Phase 7, step 2 — the environment, the upload store, and both systemd units.
# Runs ON the box. Sudo via askpass, never via stdin (see phase7-https-first.sh).
#
# Does NOT start the app: that happens on the first `git push`, because the hook
# is what installs dependencies, builds and migrates. Starting a unit whose
# WorkingDirectory has no build in it just produces a restart loop.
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

APP_URL="https://luduzo.178.104.130.122.nip.io"
PORT=3113
UPLOADS=/var/lib/luduzo/files

echo "=== 1. upload store, OUTSIDE the deploy path ==="
# 02-BACKEND-BLUEPRINT §11: "Write to a directory OUTSIDE the deploy path, so
# shipping code can never delete the owner's uploads." deploy writes, nginx
# reads; the setgid bit keeps new files in the right group.
s mkdir -p "$UPLOADS/brand" "$UPLOADS/member-documents"
s chown -R deploy:www-data /var/lib/luduzo
s chmod -R 2755 /var/lib/luduzo
echo "$(s stat -c '%U:%G %a' "$UPLOADS")  $UPLOADS"

echo "=== 2. .env, written ON the box ==="
# Secrets are assembled here from files already on the box; none of this is ever
# copied from a laptop or committed (HETZNER-DEPLOY-RUNBOOK §4.1).
JWT=$(s grep -oE '^jwt-secret[[:space:]]*=[[:space:]]*"[^"]+"' /home/deploy/luduzo-db/postgrest.conf | sed 's/.*"\(.*\)"/\1/')
APPDB=$(grep -oE 'postgresql://[^"]+' /home/deploy/luduzo-db/app-db.env)
[ -n "$JWT" ] && [ -n "$APPDB" ] || { echo "REFUSING: could not read the jwt secret or the app db url"; exit 1; }

umask 077
cat > /home/deploy/luduzo/.env <<ENVEOF
NODE_ENV=production
PORT=${PORT}

# The app connects as a NON-owner role so RLS applies to it.
LUDUZO_APP_DATABASE_URL=${APPDB}

# Loopback only; never proxied by nginx.
POSTGREST_URL=http://127.0.0.1:3114
POSTGREST_JWT_SECRET=${JWT}

# NEXT_PUBLIC_* are baked in AT BUILD TIME (kit 05 sections 8 and 12). Changing
# this needs a REBUILD, not a restart. Without it, sitemap, robots and share-card
# URLs all point at localhost.
NEXT_PUBLIC_APP_URL=${APP_URL}

# Uploads live outside the deploy path so a push can never delete them.
UPLOADS_DIR=${UPLOADS}
ENVEOF
chmod 600 /home/deploy/luduzo/.env
echo ".env written ($(wc -l < /home/deploy/luduzo/.env) lines, 0600)"

echo "=== 3. PostgREST as a unit (it is currently a nohup that dies on reboot) ==="
TMP=$(mktemp)
cat > "$TMP" <<'UNIT'
[Unit]
Description=PostgREST for LUDUZO (loopback only)
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=deploy
ExecStart=/home/deploy/bin/postgrest /home/deploy/luduzo-db/postgrest.conf
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
s cp "$TMP" /etc/systemd/system/luduzo-postgrest.service
rm -f "$TMP"

echo "=== 4. the app unit ==="
TMP=$(mktemp)
cat > "$TMP" <<UNIT
[Unit]
Description=LUDUZO — multi-tenant gym management
After=network.target postgresql.service luduzo-postgrest.service
Wants=postgresql.service luduzo-postgrest.service

[Service]
Type=simple
User=deploy
WorkingDirectory=/home/deploy/luduzo
Environment=NODE_ENV=production
Environment=PORT=${PORT}
EnvironmentFile=/home/deploy/luduzo/.env

# Next 16 IGNORES HOSTNAME; only the -H flag actually binds loopback (kit 05 §4).
# Without it the app answers on the public IP regardless of nginx — the single
# exposure the founder's own queue records against website-dev-sales on :3004.
ExecStart=/usr/bin/env npm run start -- -H 127.0.0.1 -p ${PORT}

# ALWAYS, not on-failure: "on-failure does not cover a clean termination signal,
# which is exactly how a site stays down after a careless stop" (kit 05 §4).
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
s cp "$TMP" /etc/systemd/system/luduzo.service
rm -f "$TMP"

echo "=== 5. narrow sudo grant, so the deploy hook needs no stored password ==="
TMP=$(mktemp)
cat > "$TMP" <<'SUDOERS'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart luduzo, /usr/bin/systemctl start luduzo, /usr/bin/systemctl stop luduzo, /usr/bin/systemctl status luduzo, /usr/bin/systemctl restart luduzo-postgrest, /usr/bin/systemctl start luduzo-postgrest, /usr/bin/systemctl status luduzo-postgrest
SUDOERS
s cp "$TMP" /etc/sudoers.d/luduzo
rm -f "$TMP"
s chmod 440 /etc/sudoers.d/luduzo
# An invalid file in sudoers.d breaks sudo for EVERYTHING on the box. Validate
# the file AND the whole config before trusting it.
s visudo -c -f /etc/sudoers.d/luduzo || { echo "SUDOERS INVALID — removing"; s rm -f /etc/sudoers.d/luduzo; exit 1; }
s visudo -c | tail -1

echo "=== 6. start PostgREST under systemd ==="
pkill -f "$HOME/bin/postgrest" 2>/dev/null || true
sleep 1
s systemctl daemon-reload
s systemctl enable --now luduzo-postgrest
sleep 3
echo "luduzo-postgrest: $(systemctl is-active luduzo-postgrest)  enabled=$(systemctl is-enabled luduzo-postgrest)"
curl -s -o /dev/null -w "  postgrest anon probe -> %{http_code}\n" --max-time 10 "http://127.0.0.1:3114/organizations?select=id"

echo "=== 7. app unit enabled but NOT started (no build yet) ==="
s systemctl enable luduzo
echo "luduzo: enabled=$(systemctl is-enabled luduzo)  active=$(systemctl is-active luduzo)"
echo "Next: git push hetzner main — the hook installs, builds, migrates and restarts."
