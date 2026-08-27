#!/usr/bin/env bash
# Phase 10 — install the webhook delivery runner. Runs ON the box.
#
# The `webhooks` table has existed since migration 0030 and nothing ever sent
# anything; the admin screen said so out loud. Migration 0068 adds the queue and
# the trigger that fills it. This installs the process that empties it.
#
# WHY A TIMER AND NOT A LONG-RUNNING SERVICE.
# The runner supports both. A timer was chosen because a gym integration is not
# a real-time channel — a member check-in reaching Zapier within a minute is
# indistinguishable, to every human involved, from reaching it instantly. A
# oneshot that exits also cannot leak memory, cannot hold a pooled connection
# open all night, and cannot sit wedged pretending to work. If a gym ever needs
# sub-minute delivery, drop --once and change Type to simple; the script already
# handles that mode and SIGTERM.
#
# 05-DEPLOYMENT-METHOD §7: Restart=on-failure, never `always`. A oneshot that
# keeps failing must show up as failed, not be hidden by an infinite restart.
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

APP=/home/deploy/luduzo

echo "=== 1. the runner must be present in the deployed tree ==="
if [ ! -f "$APP/scripts/webhook-runner.mjs" ]; then
  echo "  MISSING: $APP/scripts/webhook-runner.mjs — push the app first, then re-run."
  exit 1
fi
echo "  found"

echo "=== 2. service ==="
TMP=$(mktemp)
cat > "$TMP" <<'UNIT'
[Unit]
Description=LUDUZO webhook delivery
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=oneshot
User=deploy
WorkingDirectory=/home/deploy/luduzo
# DATABASE_URL is the OWNER url. The runner has no user and processes every
# gym's queue, so there is no auth.uid() to set — this is the one genuinely
# tenant-less job in the system. It reads a payload the trigger already built
# and the webhook row saying where to send it, and nothing else.
EnvironmentFile=/home/deploy/luduzo/.env
ExecStart=/usr/bin/env node --experimental-strip-types --import ./scripts/register-tsalias.mjs scripts/webhook-runner.mjs --once
# A pass that cannot finish in five minutes is stuck on a receiver that will not
# answer; the per-request timeout is ten seconds, so this can only be reached by
# something pathological. Kill it and let the next tick try.
TimeoutStartSec=300
# NOT Restart=always (05 §7). A oneshot that keeps failing must surface as
# failed rather than be masked by an endless restart loop.
Restart=on-failure
RestartSec=60
# It needs the network and the database socket and nothing else on this disk.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only

[Install]
WantedBy=multi-user.target
UNIT
s cp "$TMP" /etc/systemd/system/luduzo-webhooks.service
rm -f "$TMP"
echo "  /etc/systemd/system/luduzo-webhooks.service written"

echo "=== 3. timer ==="
TMP=$(mktemp)
cat > "$TMP" <<'TIMER'
[Unit]
Description=Run LUDUZO webhook delivery every minute

[Timer]
OnBootSec=90s
OnUnitActiveSec=60s
# Without this a box that was asleep fires every missed tick at once.
Persistent=false
AccuracySec=10s
Unit=luduzo-webhooks.service

[Install]
WantedBy=timers.target
TIMER
s cp "$TMP" /etc/systemd/system/luduzo-webhooks.timer
rm -f "$TMP"
echo "  /etc/systemd/system/luduzo-webhooks.timer written"

echo "=== 4. enable ==="
s systemctl daemon-reload
s systemctl enable --now luduzo-webhooks.timer
echo

echo "=== 5. prove it actually runs, rather than assume it ==="
s systemctl start luduzo-webhooks.service
sleep 3
STATE=$(systemctl show -p Result --value luduzo-webhooks.service)
echo "  one manual pass result: $STATE"
if [ "$STATE" != "success" ]; then
  echo "  --- journal ---"
  s journalctl -u luduzo-webhooks.service -n 30 --no-pager
  echo "FAILED: the runner does not complete a pass. Not installing over a broken job."
  exit 1
fi

echo
echo "=== 6. next scheduled run ==="
systemctl list-timers luduzo-webhooks.timer --no-pager | head -3
echo
echo "INSTALLED. Deliveries are attempted every 60s; a failing endpoint is retried"
echo "on a widening ladder (30s, 2m, 10m, 1h, 6h) for six tries, then marked dead."
echo "Health per webhook is visible to the owner at /dashboard/admin."
