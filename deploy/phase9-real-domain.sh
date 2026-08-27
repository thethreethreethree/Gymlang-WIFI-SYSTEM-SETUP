#!/usr/bin/env bash
# Move LUDUZO onto luduzo.snapaweb.com. Runs ON the box.
#
# BOTH hostnames stay live. The nip.io name is what the founder is using right
# now, and silently breaking the URL someone has open is not an upgrade. One
# certificate covers both; the nip.io name can be retired later, deliberately.
#
# ORDER, and why:
#   1. server_name first, because certbot --nginx finds the block by matching it
#   2. certificate second, so TLS exists before the name serves anything (C13)
#   3. NEXT_PUBLIC_APP_URL and a REBUILD last — that variable is baked in at
#      BUILD time (kit 05 §8/§12), so editing .env and restarting changes
#      nothing and looks like a caching mystery.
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

NEW=luduzo.snapaweb.com
OLD=luduzo.178.104.130.122.nip.io
SITE=/etc/nginx/sites-available/luduzo

echo "=== 0. does the new name actually reach THIS box? ==="
RESOLVED=$(dig +short "$NEW" @dns1.registrar-servers.com | head -1)
echo "  $NEW -> ${RESOLVED:-nothing}"
[ "$RESOLVED" = "178.104.130.122" ] || { echo "REFUSING: it does not point here yet"; exit 1; }

echo "=== 1. neighbour baseline BEFORE touching nginx ==="
while read -r line; do
  h=$(echo "$line" | awk '{print $1}'); [ -n "$h" ] || continue
  case "$h" in "_"|"==="*|"---"*) continue ;; esac
  printf "  %-34s %s\n" "$h" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 12 "https://$h/")"
done < ~/luduzo-db/neighbour-baseline.txt

echo "=== 2. add the new name to server_name (keeping the old one) ==="
s cp "$SITE" "${SITE}.bak.$(date +%s)"
if s grep -q "$NEW" "$SITE"; then
  echo "  already present"
else
  s sed -i "s/server_name ${OLD};/server_name ${OLD} ${NEW};/" "$SITE"
  s grep -q "$NEW" "$SITE" || { echo "REFUSING: server_name edit did not apply"; exit 1; }
  echo "  server_name now covers both"
fi
s nginx -t 2>&1 | tail -1
s systemctl reload nginx

echo "=== 3. one certificate covering both names ==="
s certbot --nginx -d "$OLD" -d "$NEW" --expand --non-interactive --agree-tos \
   --register-unsafely-without-email --redirect 2>&1 | tail -6
s nginx -t 2>&1 | tail -1
s systemctl reload nginx

echo "=== 4. point the app at its real home, and REBUILD ==="
# Editing this without rebuilding changes nothing: NEXT_PUBLIC_* is substituted
# into the bundle at build time. This is the trap kit 05 §12 names explicitly.
sed -i "s#^NEXT_PUBLIC_APP_URL=.*#NEXT_PUBLIC_APP_URL=https://${NEW}#" /home/deploy/luduzo/.env
grep '^NEXT_PUBLIC_APP_URL=' /home/deploy/luduzo/.env | sed 's/^/  /'
cd /home/deploy/luduzo && npm run build 2>&1 | grep -E "Compiled|error" | head -3
s systemctl restart luduzo
sleep 8
echo "  luduzo: $(systemctl is-active luduzo)"

echo "=== 5. verify BOTH names, from the box ==="
for h in "$NEW" "$OLD"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "https://$h/login")
  body=$(curl -s --max-time 25 "https://$h/login" | grep -ci "sign in")
  printf "  https://%-38s /login -> %s   renders form: %s\n" "$h" "$code" "$([ "$body" -gt 0 ] && echo yes || echo NO)"
done

echo "=== 6. is the canonical URL now the real one? ==="
curl -s --max-time 25 "https://${NEW}/login" | grep -oE '<meta property="og:image" content="[^"]*"' | head -1 | sed 's/^/  /'

echo "=== 7. NEIGHBOURS compared to the baseline ==="
while read -r line; do
  h=$(echo "$line" | awk '{print $1}'); was=$(echo "$line" | awk '{print $2}')
  [ -n "$h" ] || continue
  case "$h" in "_"|"==="*|"---"*) continue ;; esac
  now=$(curl -s -o /dev/null -w "%{http_code}" --max-time 12 "https://$h/")
  [ "$now" = "$was" ] || { sleep 2; now=$(curl -s -o /dev/null -w "%{http_code}" --max-time 12 "https://$h/"); }
  if [ "$now" = "$was" ]; then printf "  OK      %-34s %s\n" "$h" "$now"
  else printf "  CHANGED %-34s was %s now %s  <-- INVESTIGATE\n" "$h" "$was" "$now"; fi
done < ~/luduzo-db/neighbour-baseline.txt
