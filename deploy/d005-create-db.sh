#!/usr/bin/env bash
# D005 — create the luduzo role and database. Runs ON the box.
#
# Reads the sudo password from the FIRST LINE OF STDIN so it never appears in a
# command line, a process list, or a transcript. Same effect as the runbook's
# `echo '<pass>' | sudo -S`, without the literal being written anywhere.
#
# Generates the database password itself, writes ~/.pgpass, and prints nothing
# secret. Idempotent: safe to re-run.
set -uo pipefail

read -r SUDOPW

as_pg() { printf '%s\n' "$SUDOPW" | sudo -S -u postgres "$@" 2>&1 | grep -v '^\[sudo\]' ; }

umask 077
mkdir -p "$HOME/luduzo-db"

DBPW=$(openssl rand -hex 24)

echo "--- role ---"
if as_pg psql -tAc "select 1 from pg_roles where rolname='luduzo_owner'" | grep -q 1; then
  as_pg psql -q -c "alter role luduzo_owner login createrole password '$DBPW'" >/dev/null
  echo "luduzo_owner existed; password rotated"
else
  as_pg psql -q -c "create role luduzo_owner login createrole password '$DBPW'" >/dev/null
  echo "luduzo_owner created"
fi

echo "--- database ---"
if as_pg psql -tAc "select 1 from pg_database where datname='luduzo'" | grep -q 1; then
  echo "luduzo database already exists"
else
  as_pg createdb -O luduzo_owner luduzo >/dev/null
  echo "luduzo database created, owned by luduzo_owner"
fi

# pgpass so nothing afterwards needs a password on a command line.
printf '127.0.0.1:5432:luduzo:luduzo_owner:%s\n' "$DBPW" > "$HOME/.pgpass"
chmod 600 "$HOME/.pgpass"
echo "~/.pgpass written (0600)"

echo "--- verify, as the app will connect ---"
psql -h 127.0.0.1 -U luduzo_owner -d luduzo -tAc \
  "select current_user || ' | ' || current_database() || ' | pg ' || current_setting('server_version')"
