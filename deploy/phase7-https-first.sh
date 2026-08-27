#!/usr/bin/env bash
# Phase 7, step 1 — HTTPS BEFORE THE APP. Runs ON the box.
#
# Order is not negotiable. The founder's own residuals queue, C13:
#   "PHASE 1 is not a deployment path for this application. Deploy PHASE 2
#    (domain + HTTPS) from the start, or do not expose it."  — pre-deploy blocker
# LUDUZO is cookie-authenticated, so on plain HTTP sign-in would appear to work
# and the next request would be anonymous, with no error anywhere.
#
# The hostname is a wildcard-DNS name (kit 05 section 3): it resolves publicly
# with no DNS access, so a CA will issue for it. FIVE SITES ON THIS BOX ALREADY
# USE THIS CONVENTION. Swapping to luduzo.snapaweb.com later is one certbot run.
#
# ─── WHY sudo IS DRIVEN BY ASKPASS AND NOT BY STDIN ──────────────────────────
# The first version of this script did `printf "$PASS" | sudo -S tee FILE`.
# sudo consumed the password line and `tee` got the empty remainder, so the vhost
# was written as a ZERO-BYTE FILE — and certbot then issued a certificate it
# could not install, because there was no server block to find. With the reads
# ordered differently, that same pattern writes the SUDO PASSWORD into a
# world-readable nginx config. SUDO_ASKPASS leaves stdin alone entirely.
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

HOSTNAME_="luduzo.178.104.130.122.nip.io"
SITE=/etc/nginx/sites-available/luduzo

echo "=== 1. write the vhost (port 80 only; no proxy yet) ==="
TMP=$(mktemp)
cat > "$TMP" <<VHOST
server {
    listen 80;
    listen [::]:80;
    server_name ${HOSTNAME_};

    # Certbot HTTP-01. Kept after TLS lands, for renewals.
    location /.well-known/acme-challenge/ { root /var/www/html; }

    # Until the app is deployed and verified, this is honestly unavailable
    # rather than half-served over plain HTTP.
    location / { return 503; }
}
VHOST
s cp "$TMP" "$SITE"
rm -f "$TMP"
s ln -sf "$SITE" /etc/nginx/sites-enabled/luduzo

SIZE=$(s stat -c %s "$SITE")
echo "vhost written: ${SIZE} bytes"
# Verify the write actually landed. The empty-file failure above was invisible
# until certbot complained two steps later.
if [ "${SIZE:-0}" -lt 100 ]; then echo "REFUSING: the vhost is empty or truncated"; exit 1; fi
s grep -q "server_name ${HOSTNAME_};" "$SITE" || { echo "REFUSING: server_name missing"; exit 1; }

echo "=== 2. nginx config test (never reload an untested config) ==="
s nginx -t 2>&1 | tail -2 || { echo "CONFIG TEST FAILED — not reloading"; exit 1; }
s systemctl reload nginx
echo "nginx reloaded"

echo "=== 3. certificate ==="
if s test -d "/etc/letsencrypt/live/${HOSTNAME_}"; then
  echo "certificate already issued for ${HOSTNAME_}"
else
  s certbot certonly --webroot -w /var/www/html -d "${HOSTNAME_}" \
     --non-interactive --agree-tos --register-unsafely-without-email 2>&1 | tail -6
fi

echo "=== 4. install it into the vhost ==="
# Issuing and installing are separate, and the first run proved it: the cert was
# saved while the install failed. Ask for the install unconditionally when the
# vhost has no TLS listener yet; certbot is idempotent about it.
if s grep -q "listen 443" "$SITE"; then
  echo "vhost already has a TLS listener"
else
  s certbot install --cert-name "${HOSTNAME_}" --nginx --non-interactive 2>&1 | tail -6
fi
s nginx -t 2>&1 | tail -1
s systemctl reload nginx

echo "=== 5. does it answer over HTTPS? ==="
curl -s -o /dev/null -w "  https://${HOSTNAME_}/ -> %{http_code}   (503 is CORRECT — the app is not deployed yet)\n" \
  --max-time 20 "https://${HOSTNAME_}/"

echo "=== 6. renewal timer (a certificate that never renews is a future outage) ==="
systemctl is-active certbot.timer

echo "=== 7. NEIGHBOURS — compared against the baseline, not re-asserted ==="
while read -r line; do
  h=$(echo "$line" | awk '{print $1}')
  was=$(echo "$line" | awk '{print $2}')
  [ -n "$h" ] || continue
  case "$h" in "_"|"==="*|"---"*) continue ;; esac
  now=$(curl -s -o /dev/null -w "%{http_code}" --max-time 12 "https://$h/" 2>/dev/null)
  # A transient 000 from a flaky link reads identically to an outage (kit 05
  # section 9), so re-check once before shouting.
  if [ "$now" != "$was" ]; then sleep 2; now=$(curl -s -o /dev/null -w "%{http_code}" --max-time 12 "https://$h/" 2>/dev/null); fi
  if [ "$now" = "$was" ]; then printf "  OK      %-34s %s\n" "$h" "$now"
  else printf "  CHANGED %-34s was %s now %s  <-- INVESTIGATE\n" "$h" "$was" "$now"; fi
done < ~/luduzo-db/neighbour-baseline.txt
