#!/usr/bin/env bash
# Phase 11 — install the health monitor, and PROVE it detects a failure.
#
# The install is the easy half. The half that matters is the last section, which
# drives the check into a failing state on purpose and confirms it notices,
# writes the log line, and hands an alert to sendmail. A monitor nobody has ever
# seen fire is a hypothesis, exactly like an unrestored backup (05 §10).
#
# The proof runs against a deliberately wrong URL rather than by stopping a real
# service, so nothing on the live box is disturbed to test it.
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

echo "=== 1. install the script ==="
install -m 750 /home/deploy/healthcheck.sh /home/deploy/luduzo-health.sh
mkdir -p /var/lib/luduzo 2>/dev/null || s mkdir -p /var/lib/luduzo
s chown deploy:deploy /var/lib/luduzo
touch /var/lib/luduzo/health.log
echo "  /home/deploy/luduzo-health.sh"

echo "=== 2. service ==="
TMP=$(mktemp)
cat > "$TMP" <<'UNIT'
[Unit]
Description=LUDUZO health check
After=network-online.target

[Service]
Type=oneshot
User=deploy
# DATABASE_URL comes from the app's env so the check can ask the database about
# the webhook queue. It reads; it never writes anything but its own log.
EnvironmentFile=-/home/deploy/luduzo/.env
ExecStart=/home/deploy/luduzo-health.sh
TimeoutStartSec=120
# Deliberately NOT Restart=always (05 §7). A failing health check must surface
# as failed, not be hidden behind a restart loop - the failure IS the signal.
[Install]
WantedBy=multi-user.target
UNIT
s cp "$TMP" /etc/systemd/system/luduzo-health.service
rm -f "$TMP"
echo "  luduzo-health.service"

echo "=== 3. timer ==="
TMP=$(mktemp)
cat > "$TMP" <<'TIMER'
[Unit]
Description=Run the LUDUZO health check every five minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
AccuracySec=30s
Unit=luduzo-health.service

[Install]
WantedBy=timers.target
TIMER
s cp "$TMP" /etc/systemd/system/luduzo-health.timer
rm -f "$TMP"
echo "  luduzo-health.timer"

echo "=== 4. enable ==="
s systemctl daemon-reload
s systemctl enable --now luduzo-health.timer
echo

echo "=== 5. one real run ==="
set -a; . /home/deploy/luduzo/.env 2>/dev/null; set +a
/home/deploy/luduzo-health.sh && echo "  healthy" || echo "  reported a problem (see the log below)"
tail -3 /var/lib/luduzo/health.log

echo
echo "=== 6. PROVE it detects a failure and tries to alert ==="
# A wrong URL, its own log and its own state file: the real ones are untouched.
FAKELOG=$(mktemp); FAKESTATE=$(mktemp)
printf 'ok\n' > "$FAKESTATE"          # start from healthy, so this is a TRANSITION
HEALTH_URL="https://luduzo.snapaweb.com/definitely-not-a-real-page" \
HEALTH_LOG="$FAKELOG" HEALTH_STATE="$FAKESTATE" \
  /home/deploy/luduzo-health.sh
RC=$?
echo "  exit code with a broken url: $RC  (must be non-zero)"
echo "  what it wrote:"
sed 's/^/    /' "$FAKELOG"

if [ "$RC" -eq 0 ]; then
  echo "FAILED: the check passed while pointed at a 404. It is not checking anything."
  rm -f "$FAKELOG" "$FAKESTATE"; exit 1
fi
if ! grep -q "problem" "$FAKELOG"; then
  echo "FAILED: it did not record the problem."
  rm -f "$FAKELOG" "$FAKESTATE"; exit 1
fi
if ! grep -qE "mailed|MAILFAIL" "$FAKELOG"; then
  echo "FAILED: it did not even attempt an alert on a state change."
  rm -f "$FAKELOG" "$FAKESTATE"; exit 1
fi
echo "  detected the failure, logged it, and attempted the alert"

echo
echo "=== 7. and that it does NOT alert twice for the same problem ==="
HEALTH_URL="https://luduzo.snapaweb.com/definitely-not-a-real-page" \
HEALTH_LOG="$FAKELOG" HEALTH_STATE="$FAKESTATE" \
  /home/deploy/luduzo-health.sh
if [ "$(grep -cE 'mailed|MAILFAIL' "$FAKELOG")" -gt 1 ]; then
  echo "FAILED: it alerted twice for one continuing problem — that is how a monitor becomes a filter rule."
  rm -f "$FAKELOG" "$FAKESTATE"; exit 1
fi
echo "  second run stayed quiet, as intended"
rm -f "$FAKELOG" "$FAKESTATE"

echo
echo "=== 8. schedule ==="
systemctl list-timers 'luduzo*' --no-pager | head -5
echo
echo "INSTALLED and PROVEN. Checks every 5 minutes: the four services, the site"
echo "through TLS as the public sees it, certificate expiry, disk, the database,"
echo "the webhook queue, and backup freshness."
echo
echo "The log is /var/lib/luduzo/health.log and is written every run."
echo "Email is handed to postfix and will not authenticate until the DKIM record"
echo "at mail._domainkey.luduzo is corrected — no change needed here when it is."
