#!/usr/bin/env bash
# Phase 2 — PostgREST on the box. Runs ON the box as `deploy`. No sudo needed.
#
# Creates the authenticator role, writes the config, and leaves PostgREST ready
# to run on 127.0.0.1:3114 — LOOPBACK ONLY. It is never proxied by nginx: the
# browser must not be able to reach the database layer directly.
#
# The authenticator connects with NO privileges of its own and SWITCHES to anon
# or authenticated per request, based on the JWT the auth service mints. That is
# what makes auth.uid() resolve, and therefore what keeps all 132 RLS policies
# working exactly as they did under Supabase.
#
# Idempotent.
set -euo pipefail

CONF="$HOME/luduzo-db/postgrest.conf"
PSQL="psql -h 127.0.0.1 -U luduzo_owner -d luduzo -q -v ON_ERROR_STOP=1"

umask 077
mkdir -p "$HOME/luduzo-db"

# Reuse the existing secrets if this has run before, so restarting does not
# invalidate tokens already issued.
if [ -f "$CONF" ]; then
  AUTHPW=$(grep -oE 'postgres://luduzo_authenticator:[^@]+' "$CONF" | cut -d: -f3)
  JWTSEC=$(grep -oE '^jwt-secret[[:space:]]*=[[:space:]]*"[^"]+"' "$CONF" | sed 's/.*"\(.*\)"/\1/')
  echo "reusing existing authenticator password and jwt secret"
else
  AUTHPW=$(openssl rand -hex 24)
  JWTSEC=$(openssl rand -hex 32)
fi

echo "--- authenticator role ---"
if $PSQL -tAc "select 1 from pg_roles where rolname='luduzo_authenticator'" | grep -q 1; then
  $PSQL -c "alter role luduzo_authenticator login noinherit password '$AUTHPW'"
  echo "luduzo_authenticator existed; password set"
else
  $PSQL -c "create role luduzo_authenticator login noinherit password '$AUTHPW'"
  echo "luduzo_authenticator created"
fi

# NOINHERIT + membership: it can BECOME these, it does not hold their rights.
$PSQL -c "grant anon, authenticated to luduzo_authenticator"
echo "granted anon, authenticated"

echo "--- config ---"
cat > "$CONF" <<CONF_EOF
db-uri = "postgres://luduzo_authenticator:${AUTHPW}@127.0.0.1:5432/luduzo"
db-schemas = "public"
db-anon-role = "anon"

jwt-secret = "${JWTSEC}"
jwt-secret-is-base64 = false

# LOOPBACK ONLY. Never expose this and never proxy it through nginx.
server-host = "127.0.0.1"
server-port = 3114

db-pool = 10
db-max-rows = 1000
CONF_EOF
chmod 600 "$CONF"
echo "$CONF written (0600)"

echo "--- jwt secret, for the app's .env (POSTGREST_JWT_SECRET) ---"
echo "$JWTSEC"
