#!/usr/bin/env bash
# LUDUZO health check — runs on a timer, writes a durable log, mails on CHANGE.
#
# Until this existed, the way you learned LUDUZO was down was a gym owner
# telephoning you. That is the definition of the operations layer being
# unfinished, and no amount of test coverage substitutes for it: every assertion
# in this repo describes the system at the moment a human ran it.
#
# WHAT IT WILL NOT DO: mail you every five minutes because something is broken.
# An alert that repeats becomes noise, and noise becomes a filter rule, and a
# filter rule is the same as having no monitor. It mails only on a TRANSITION —
# healthy to unhealthy, and unhealthy back to healthy — and the log carries the
# detail for everything in between.
#
# The email goes through the box's own postfix, which is the same path OpenDKIM
# signs. Until the DKIM record at mail._domainkey.luduzo is corrected that mail
# will not authenticate and may not arrive; the log is written regardless, and
# starts arriving by mail the moment the record is fixed, with no change here.
#
# Every threshold is env-overridable, specifically so the alerting path can be
# driven into a failure and OBSERVED working. A monitor nobody has ever seen
# fire is a hypothesis (05-DEPLOYMENT-METHOD §10, the same argument as backups).
set -uo pipefail

APP_UNIT="${APP_UNIT:-luduzo}"
PGRST_UNIT="${PGRST_UNIT:-luduzo-postgrest}"
HEALTH_URL="${HEALTH_URL:-https://luduzo.snapaweb.com/login}"
BACKUP_DIR="${BACKUP_DIR:-/var/lib/luduzo/backups}"
STATE_DIR="${STATE_DIR:-/var/lib/luduzo}"
LOG="${HEALTH_LOG:-$STATE_DIR/health.log}"
STATE="${HEALTH_STATE:-$STATE_DIR/health.state}"
ALERT_TO="${ALERT_TO:-johnsyramos@gmail.com}"
ALERT_FROM="${ALERT_FROM:-alerts@luduzo.snapaweb.com}"
DISK_MAX_PCT="${DISK_MAX_PCT:-85}"
BACKUP_MAX_HOURS="${BACKUP_MAX_HOURS:-26}"
CERT_MIN_DAYS="${CERT_MIN_DAYS:-14}"
QUEUE_MAX_STUCK="${QUEUE_MAX_STUCK:-25}"

# Only one check at a time. Observed on install: a manual run and the timer
# fired in the same second, both read the state as "unknown", and both sent the
# same alert. Duplicate alerts are the thing this script exists not to do, so
# the second caller simply leaves rather than queueing behind the first — a
# health check that waited would just report stale facts a moment later anyway.
LOCK="${HEALTH_LOCK:-$STATE_DIR/health.lock}"
mkdir -p "$(dirname "$LOCK")" 2>/dev/null || true
# NOT `exec 9>"$LOCK" 2>/dev/null` — that form redirects stderr for the WHOLE
# remaining script, not just this command, which silently swallowed every later
# diagnostic and made the lock look broken when it was working.
exec 9>"$LOCK"
if command -v flock >/dev/null 2>&1; then
  if ! flock -n 9; then
    # Say so in the log. A run that exits silently is indistinguishable from a
    # run that succeeded, which is the wrong thing for a health check to be.
    echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ')  skipped  another check was already running"       >> "${HEALTH_LOG:-$STATE_DIR/health.log}"
    exit 0
  fi
fi

NOW=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
PROBLEMS=()

note() { PROBLEMS+=("$1"); }

# ── services ────────────────────────────────────────────────────────────────
for unit in "$APP_UNIT" "$PGRST_UNIT" postgresql nginx; do
  state=$(systemctl is-active "$unit" 2>/dev/null || true)
  [ "$state" = "active" ] || note "service $unit is $state"
done

# ── the site, as the public sees it ─────────────────────────────────────────
# Through nginx and TLS, not a loopback port: a 200 on 127.0.0.1 says nothing
# about whether a customer can reach the thing.
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$HEALTH_URL" || echo "000")
[ "$code" = "200" ] || note "$HEALTH_URL answered $code"

# ── certificate ─────────────────────────────────────────────────────────────
host=$(printf '%s' "$HEALTH_URL" | sed -e 's|https\?://||' -e 's|/.*||')
end=$(echo | timeout 15 openssl s_client -servername "$host" -connect "$host:443" 2>/dev/null \
      | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
if [ -n "$end" ]; then
  left=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
  [ "$left" -ge "$CERT_MIN_DAYS" ] || note "TLS certificate expires in ${left}d"
else
  note "could not read the TLS certificate for $host"
fi

# ── disk ────────────────────────────────────────────────────────────────────
# A full disk takes down Postgres, and it does it quietly.
used=$(df --output=pcent / | tail -1 | tr -dc '0-9')
[ "${used:-0}" -lt "$DISK_MAX_PCT" ] || note "disk is ${used}% full"

# ── database, and the things only it can tell us ────────────────────────────
if [ -n "${DATABASE_URL:-}" ]; then
  if ! psql "$DATABASE_URL" -tAc 'select 1' >/dev/null 2>&1; then
    note "the database did not answer"
  else
    # A delivery queue that only grows means the runner is wedged. This is the
    # kind of failure that shows nothing on a dashboard and loses a gym's
    # integrations silently.
    stuck=$(psql "$DATABASE_URL" -tAc \
      "select count(*) from webhook_deliveries where status in ('pending','failed') and next_attempt_at < now() - interval '2 hours'" 2>/dev/null || echo 0)
    [ "${stuck:-0}" -le "$QUEUE_MAX_STUCK" ] || note "$stuck webhook deliveries are overdue"
  fi
else
  note "DATABASE_URL is not set for the health check"
fi

# ── backups ─────────────────────────────────────────────────────────────────
# A backup that silently stopped running is worse than none, because you believe
# you have one.
if [ -d "$BACKUP_DIR" ]; then
  newest=$(find "$BACKUP_DIR" -type f -name '*.dump' -printf '%T@\n' 2>/dev/null | sort -n | tail -1)
  if [ -z "$newest" ]; then
    note "no backup files in $BACKUP_DIR"
  else
    age=$(( ( $(date +%s) - ${newest%.*} ) / 3600 ))
    [ "$age" -le "$BACKUP_MAX_HOURS" ] || note "the newest backup is ${age}h old"
  fi
else
  note "$BACKUP_DIR does not exist"
fi

# ── verdict ─────────────────────────────────────────────────────────────────
mkdir -p "$(dirname "$LOG")" 2>/dev/null || true

if [ "${#PROBLEMS[@]}" -eq 0 ]; then
  VERDICT="ok"
  SUMMARY="all checks passed"
else
  VERDICT="problem"
  SUMMARY=$(printf '%s; ' "${PROBLEMS[@]}"); SUMMARY=${SUMMARY%; }
fi

printf '%s  %-7s  %s\n' "$NOW" "$VERDICT" "$SUMMARY" >> "$LOG"

PREV=$(cat "$STATE" 2>/dev/null || echo "unknown")
printf '%s\n' "$VERDICT" > "$STATE"

# Only a CHANGE is worth an email. Everything else is in the log.
if [ "$VERDICT" != "$PREV" ]; then
  if [ "$VERDICT" = "problem" ]; then
    SUBJECT="LUDUZO: $SUMMARY"
    BODY="LUDUZO health check failed at $NOW UTC.

What is wrong:
$(printf '  - %s\n' "${PROBLEMS[@]}")

Recent history:
$(tail -12 "$LOG")

This message is sent once, when the state changes. It will not repeat while the
problem persists. You will get one more when it recovers."
  else
    SUBJECT="LUDUZO: recovered"
    BODY="LUDUZO health check is passing again at $NOW UTC.

Recent history:
$(tail -12 "$LOG")"
  fi

  if command -v sendmail >/dev/null 2>&1; then
    printf 'To: %s\nFrom: %s\nSubject: %s\n\n%s\n' \
      "$ALERT_TO" "$ALERT_FROM" "$SUBJECT" "$BODY" | sendmail -t 2>/dev/null \
      && echo "$NOW  mailed    state change: $PREV -> $VERDICT" >> "$LOG" \
      || echo "$NOW  MAILFAIL  could not hand the alert to sendmail" >> "$LOG"
  else
    echo "$NOW  MAILFAIL  sendmail is not installed" >> "$LOG"
  fi
fi

# Exit non-zero on a problem so `systemctl status` and the journal agree with
# the log rather than reporting a cheerful success.
[ "$VERDICT" = "ok" ]
