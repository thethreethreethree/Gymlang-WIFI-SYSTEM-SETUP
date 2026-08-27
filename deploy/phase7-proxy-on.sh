#!/usr/bin/env bash
# Phase 7, step 3 — point nginx at the running app. Runs ON the box.
#
# Only now, and deliberately in this order: the certificate exists, the app is
# built, migrated, active and answering /login with real content on loopback.
# Turning the proxy on before any of that is what C13 forbids.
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

SITE=/etc/nginx/sites-available/luduzo
HOSTNAME_="luduzo.178.104.130.122.nip.io"
PORT=3113

echo "=== 0. the app must already be healthy on loopback ==="
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "http://127.0.0.1:${PORT}/login")
body=$(curl -s --max-time 20 "http://127.0.0.1:${PORT}/login")
echo "  loopback /login -> $code"
[ "$code" = "200" ] || { echo "REFUSING to proxy: the app is not answering"; exit 1; }
case "$body" in *"Sign in"*) echo "  and it renders the sign-in form" ;; *) echo "REFUSING: 200 with no form"; exit 1 ;; esac

echo "=== 1. swap the 503 for the proxy ==="
s cp "$SITE" "${SITE}.bak.$(date +%s)"
TMP=$(mktemp)
cat > "$TMP" <<'PROXY'
    location / {
        proxy_pass http://127.0.0.1:3113;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_read_timeout 60s;

        # next.config sets a 2mb server-action body limit for logo uploads;
        # nginx's own default is 1m, which would reject them at the proxy with a
        # 413 the application never sees.
        client_max_body_size 2m;
    }

    # Uploads live OUTSIDE the deploy path so a push can never delete an owner's
    # logo. `brand` is public by design — member apps render it unauthenticated.
    # `member-documents` is NOT served here: it goes through an authenticated
    # route handler that checks the documents row first.
    location /uploads/brand/ {
        alias /var/lib/luduzo/files/brand/;
        autoindex off;
        expires 7d;
    }
PROXY

# Replace only the 503 stub, leaving certbot's TLS lines untouched.
s python3 - "$SITE" "$TMP" <<'PY'
import sys
site, block = sys.argv[1], sys.argv[2]
s = open(site).read()
new = open(block).read()
stub = "    location / { return 503; }"
if stub in s:
    s = s.replace(stub, new.rstrip("\n"))
    open(site, "w").write(s)
    print("  503 stub replaced with the proxy")
elif "proxy_pass http://127.0.0.1:3113" in s:
    print("  proxy already present")
else:
    print("  COULD NOT FIND the 503 stub and no proxy present — not touching the file")
    sys.exit(1)
PY
rm -f "$TMP"

echo "=== 2. test before reload, always ==="
s nginx -t 2>&1 | tail -2 || { echo "CONFIG TEST FAILED — reverting"; s cp "$(ls -t ${SITE}.bak.* | head -1)" "$SITE"; exit 1; }
s systemctl reload nginx

echo "=== 3. verify over HTTPS, from the box ==="
for p in / /login; do
  printf "  https://%s%s -> %s\n" "$HOSTNAME_" "$p" \
    "$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "https://${HOSTNAME_}${p}")"
done
echo "  does /login RENDER the form?"
curl -s --max-time 25 "https://${HOSTNAME_}/login" | grep -qi "sign in" && echo "    yes" || echo "    NO — 200 but empty"

echo "=== 4. the raw app port must NOT be reachable from outside ==="
# kit 05 section 2: the app listens on loopback and is reached ONLY through nginx.
ss -tln | grep ":${PORT}" | sed 's/^/    /'

echo "=== 5. NEIGHBOURS — compared to the baseline ==="
while read -r line; do
  h=$(echo "$line" | awk '{print $1}'); was=$(echo "$line" | awk '{print $2}')
  [ -n "$h" ] || continue
  case "$h" in "_"|"==="*|"---"*) continue ;; esac
  now=$(curl -s -o /dev/null -w "%{http_code}" --max-time 12 "https://$h/" 2>/dev/null)
  [ "$now" = "$was" ] || { sleep 2; now=$(curl -s -o /dev/null -w "%{http_code}" --max-time 12 "https://$h/" 2>/dev/null); }
  if [ "$now" = "$was" ]; then printf "  OK      %-34s %s\n" "$h" "$now"
  else printf "  CHANGED %-34s was %s now %s  <-- INVESTIGATE\n" "$h" "$was" "$now"; fi
done < ~/luduzo-db/neighbour-baseline.txt
