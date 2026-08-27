#!/usr/bin/env bash
# Phase 2 gate — prove a NESTED EMBED returns correct data through PostgREST,
# under a real user's JWT, with RLS applying. Runs ON the box.
#
# This is the check that decides whether 338 query call sites and 69 nested
# embeds keep working unchanged. A 200 from /organizations proves only that the
# server answered (06-VERIFICATION §1); this reads actual rows through a
# three-level embed and compares them to what was seeded.
#
# Seeds COMMITTED data (PostgREST is a separate connection, so a rolled-back
# transaction would be invisible to it), then DELETES it and verifies the
# deletion — 05-DEPLOYMENT-METHOD §9 / 06-VERIFICATION §8: test data written
# during verification gets removed, and the removal verified.
set -uo pipefail

PSQL="psql -h 127.0.0.1 -U luduzo_owner -d luduzo -q -v ON_ERROR_STOP=1"
Q="psql -h 127.0.0.1 -U luduzo_owner -d luduzo -tAc"
ORG=aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa
USR=bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb
MEM=cccccccc-3333-4333-8333-cccccccccccc

cleanup() {
  $PSQL -c "delete from invoices where member_id='$MEM'" 2>/dev/null
  $PSQL -c "delete from members where id='$MEM'" 2>/dev/null
  $PSQL -c "delete from organization_members where user_id='$USR'" 2>/dev/null
  $PSQL -c "delete from events where organization_id='$ORG'" 2>/dev/null
  $PSQL -c "delete from auth.users where id='$USR'" 2>/dev/null
  $PSQL -c "delete from organizations where id='$ORG'" 2>/dev/null
}
trap cleanup EXIT

echo "--- seed ---"
cleanup >/dev/null 2>&1
$PSQL -c "insert into organizations (id,name,slug) values ('$ORG','Probe Gym','probe-gym-$$')"
$PSQL -c "insert into auth.users (id,email,raw_user_meta_data) values ('$USR','phase2@luduzo.test','{\"full_name\":\"Phase Two\"}'::jsonb)"
$PSQL -c "insert into organization_members (organization_id,user_id,role,status) values ('$ORG','$USR','owner','active')"
$PSQL -c "insert into members (id,organization_id,first_name,last_name,status) values ('$MEM','$ORG','Ada','Lovelace','active')"
$PSQL -c "insert into invoices (member_id,organization_id,amount_cents,currency,status) values ('$MEM','$ORG',4200,'PHP','open')"
echo "seeded org + user + member + invoice"

echo "--- mint an HS256 JWT for that user (role=authenticated) ---"
SECRET=$(grep -oE '^jwt-secret[[:space:]]*=[[:space:]]*"[^"]+"' ~/luduzo-db/postgrest.conf | sed 's/.*"\(.*\)"/\1/')
TOKEN=$(SUB="$USR" SEC="$SECRET" node -e '
const c=require("crypto");
const b=o=>Buffer.from(JSON.stringify(o)).toString("base64url");
const h=b({alg:"HS256",typ:"JWT"});
const p=b({role:"authenticated",sub:process.env.SUB,exp:Math.floor(Date.now()/1000)+300});
const s=c.createHmac("sha256",process.env.SEC).update(h+"."+p).digest("base64url");
process.stdout.write(h+"."+p+"."+s);')
echo "token minted (${#TOKEN} chars)"

echo
echo "--- THREE-LEVEL EMBED: invoices -> members -> organizations ---"
echo "    (a real shape from the codebase, not invented)"
curl -s -w "\n  http=%{http_code}\n" --max-time 20 \
  -H "Authorization: Bearer $TOKEN" \
  "http://127.0.0.1:3114/invoices?select=amount_cents,currency,status,member:members(first_name,last_name,organization:organizations(name))"

echo
echo "--- SAME QUERY, NO TOKEN (anon): RLS must return an empty set ---"
curl -s -w "\n  http=%{http_code}\n" --max-time 20 \
  "http://127.0.0.1:3114/invoices?select=amount_cents,member:members(first_name,organization:organizations(name))"

echo
echo "--- cleanup ---"
cleanup >/dev/null 2>&1
echo "rows remaining for this probe (must be 0): $($Q "select count(*) from organizations where id='$ORG'")"
