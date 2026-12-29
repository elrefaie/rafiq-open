#!/usr/bin/env bash
# ============================================================
#  Rafiq - installation on an Ubuntu 22.04 / 24.04 server
#  Usage:  sudo bash setup.sh
#  Dry run with no changes:  sudo DRY_RUN=1 bash setup.sh
# ============================================================
set -euo pipefail

APP_USER=rafiq
APP_DIR=/opt/rafiq
DATA_DIR=/var/lib/rafiq
BACKUP_DIR=/var/backups/rafiq
DB_NAME=rafiq
DB_USER=rafiq
NODE_MAJOR=22
APP_PORT=3000
DRY_RUN=${DRY_RUN:-0}
ASSUME_YES=${ASSUME_YES:-0}

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

green=$'\033[1;32m'; red=$'\033[1;31m'; dim=$'\033[2m'; off=$'\033[0m'
log()  { printf '\n%s==> %s%s\n' "$green" "$*" "$off"; }
warn() { printf '%s[!] %s%s\n' "$dim" "$*" "$off"; }
die()  { printf '\n%sERROR: %s%s\n' "$red" "$*" "$off" >&2; exit 1; }
run()  { if [[ "$DRY_RUN" == "1" ]]; then printf '   [dry-run] %s\n' "$*"; else "$@"; fi; }

# ---------- 0) Early checks ----------
[[ ${EUID:-0} -eq 0 || "$DRY_RUN" == "1" ]] || die "run the script with sudo:  sudo bash setup.sh"
[[ -f "$SRC_DIR/package.json" ]] || die "run the script from inside the project folder (package.json not found)"
command -v apt-get >/dev/null || die "this script is for Ubuntu/Debian with apt"
. /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || die "built for Ubuntu 22.04 or 24.04. Your system: ${PRETTY_NAME:-unknown}"
log "System: ${PRETTY_NAME:-Ubuntu} - dry run only: $([[ "$DRY_RUN" == "1" ]] && echo yes || echo no)"

# ---------- 1) Inputs ----------
# If a variable is already set in the environment (DOMAIN=... etc) we use it without asking
ask() { # ask VAR "question" "default"
  local __var=$1 __prompt=$2 __default=${3:-} __answer
  if [[ -n "${!__var:-}" ]]; then return 0; fi
  if [[ -n "$__default" ]]; then
    read -rp "$__prompt [$__default]: " __answer || true
    printf -v "$__var" '%s' "${__answer:-$__default}"
  else
    read -rp "$__prompt: " __answer || true
    [[ -n "$__answer" ]] || die "a value is required for: $__prompt"
    printf -v "$__var" '%s' "$__answer"
  fi
}
ask_secret() { # ask_secret VAR "question"
  local __var=$1 __prompt=$2 __answer
  if [[ -n "${!__var:-}" ]]; then return 0; fi
  read -rsp "$__prompt: " __answer || true
  echo
  [[ -n "$__answer" ]] || die "a value is required for: $__prompt"
  printf -v "$__var" '%s' "$__answer"
}

log "Required input"
ask DOMAIN "Domain pointing at the server (for example: rafiq.example.com)"
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$ ]] || die "the domain does not look valid: $DOMAIN"
ask_secret BOT_TOKEN "Bot token from @BotFather (it will not be shown on screen)"
ask_secret GEMINI_KEY "Gemini API key (it will not be shown on screen)"
ask OWNER_NAME "Owner display name" "Owner"
ask DAILY_AT "Daily summary time HH:MM (leave empty to disable)" "21:00"
ask TZ_NAME "Timezone" "Africa/Cairo"

WEBHOOK_SECRET=$(openssl rand -hex 24)
ADMIN_TOKEN=$(openssl rand -hex 24)
DB_PASSWORD=$(openssl rand -hex 18)

if [[ "$DRY_RUN" == "1" ]]; then
  log "Execution plan (dry run, nothing will change)"
  cat <<PLAN
1. apt update + install: curl ca-certificates gnupg lsb-release openssl rsync postgresql postgresql-contrib
2. Install Node.js $NODE_MAJOR from NodeSource, and Caddy (automatic SSL) from the official Caddy repo
3. Create the system user $APP_USER and copy the project to $APP_DIR (without node_modules, .git and .env)
4. npm ci --omit=dev
5. Create the Postgres role "$DB_USER" and the database "$DB_NAME" with a generated password
6. Write $APP_DIR/.env with mode 600 (all variables plus the generated tokens)
7. Install the systemd service rafiq.service and start it
8. Caddy: a block for $DOMAIN forwarding HTTPS to 127.0.0.1:$APP_PORT
9. Open 80/443 in ufw if it is active
10. Check /health locally and at https://$DOMAIN
11. Install the rafiq-backup command plus a daily timer at 03:30
PLAN
  exit 0
fi

# ---------- 2) System packages ----------
log "Updating apt and installing the base packages"
export DEBIAN_FRONTEND=noninteractive
run apt-get update -qq
run apt-get install -y -qq curl ca-certificates gnupg lsb-release openssl rsync postgresql postgresql-contrib

log "Installing Node.js $NODE_MAJOR"
if ! command -v node >/dev/null || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]]; then
  run bash -c "curl -fsSL https://deb.nodesource.com/setup_${NODE_MAJOR}.x | bash -"
  run apt-get install -y -qq nodejs
fi
node -v

log "Installing Caddy (automatic HTTPS)"
if ! command -v caddy >/dev/null; then
  run bash -c "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg"
  run bash -c "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list"
  run apt-get update -qq
  run apt-get install -y -qq caddy
fi
caddy version

# ---------- 3) User and directories ----------
log "Creating the system user and directories"
if ! id "$APP_USER" >/dev/null 2>&1; then
  run useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi
run install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$APP_DIR"
run install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$DATA_DIR"
run install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$DATA_DIR/notes"
run install -d -o root -g root -m 700 "$BACKUP_DIR"

log "Copying the project to $APP_DIR"
run rsync -a --delete \
  --exclude 'node_modules' --exclude '.git' --exclude '.env' --exclude 'data' \
  "$SRC_DIR/" "$APP_DIR/"
run chown -R "$APP_USER:$APP_USER" "$APP_DIR"

log "Installing Node packages"
run sudo -u "$APP_USER" -H bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund"

# ---------- 4) Database ----------
log "Setting up Postgres"
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1; then
  run sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASSWORD'"
else
  run sudo -u postgres psql -v ON_ERROR_STOP=1 -c "ALTER ROLE $DB_USER WITH LOGIN PASSWORD '$DB_PASSWORD'"
fi
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
  run sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"
fi

# ---------- 5) Environment file ----------
log "Writing $APP_DIR/.env (mode 600)"
umask 077
cat > "$APP_DIR/.env" <<ENVFILE
DATABASE_URL=postgresql://$DB_USER:$DB_PASSWORD@127.0.0.1:5432/$DB_NAME
RF_PGSSL=false
RF_TELEGRAM_BOT_TOKEN=$BOT_TOKEN
RF_TELEGRAM_WEBHOOK_SECRET=$WEBHOOK_SECRET
RF_GEMINI_API_KEY=$GEMINI_KEY
RF_GEMINI_MODEL=gemini-3.5-flash-lite
RF_PUBLIC_URL=https://$DOMAIN
RF_HOST=127.0.0.1
PORT=$APP_PORT
TZ=$TZ_NAME
RF_OWNER_NAME="$OWNER_NAME"
RF_DAILY_SUMMARY_AT=$DAILY_AT
RF_NOTES_DIR=$DATA_DIR/notes
RF_ADMIN_TOKEN=$ADMIN_TOKEN
ENVFILE
chown root:root "$APP_DIR/.env"
chmod 600 "$APP_DIR/.env"

# ---------- 6) systemd service ----------
log "Installing the systemd service"
run install -o root -g root -m 644 "$SRC_DIR/deploy/rafiq.service" /etc/systemd/system/rafiq.service
run systemctl daemon-reload
run systemctl enable rafiq.service
run systemctl restart rafiq.service

# ---------- 7) Caddy ----------
log "Configuring Caddy for $DOMAIN"
CADDYFILE=/etc/caddy/Caddyfile
if [[ -f "$CADDYFILE" ]]; then
  run cp -a "$CADDYFILE" "$CADDYFILE.bak-$(date +%s)"
fi
if grep -q "reverse_proxy 127.0.0.1:$APP_PORT" "$CADDYFILE" 2>/dev/null; then
  warn "a Rafiq block already exists in the Caddyfile, not repeating it"
elif grep -q "/usr/share/caddy" "$CADDYFILE" 2>/dev/null; then
  # this is the default Caddy file: we replace it
  cat > "$CADDYFILE" <<CADDY
# Rafiq
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$APP_PORT
}
CADDY
else
  cat >> "$CADDYFILE" <<CADDY

# Rafiq
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$APP_PORT
}
CADDY
fi
run caddy validate --config "$CADDYFILE" --adapter caddyfile
run systemctl reload caddy || run systemctl restart caddy

# ---------- 8) Firewall ----------
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
  log "Opening 80/443 in ufw"
  run ufw allow 80/tcp
  run ufw allow 443/tcp
fi

# ---------- 9) Backups ----------
log "Installing the backup command"
run install -o root -g root -m 755 "$SRC_DIR/deploy/rafiq-backup.sh" /usr/local/bin/rafiq-backup
run install -o root -g root -m 644 "$SRC_DIR/deploy/rafiq-backup.service" /etc/systemd/system/rafiq-backup.service
run install -o root -g root -m 644 "$SRC_DIR/deploy/rafiq-backup.timer" /etc/systemd/system/rafiq-backup.timer
run systemctl daemon-reload
run systemctl enable --now rafiq-backup.timer

# ---------- 10) Verification ----------
log "Checking the service"
healthy=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$APP_PORT/health" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
[[ "$healthy" == "1" ]] || { warn "the service did not answer /health - see: journalctl -u rafiq -n 50 --no-pager"; }

tls=0
for _ in $(seq 1 20); do
  if curl -fsS "https://$DOMAIN/health" >/dev/null 2>&1; then tls=1; break; fi
  sleep 3
done
if [[ "$tls" == "1" ]]; then
  log "https://$DOMAIN/health is up"
else
  warn "https://$DOMAIN does not answer yet. Usually DNS has not propagated, or ports 80/443 are blocked by the firewall or the provider."
  warn "see the log: journalctl -u caddy -n 50 --no-pager"
fi

cat <<SUMMARY

============================================================
Rafiq is installed.

  Service:     systemctl status rafiq
  Log:         journalctl -u rafiq -f
  Config:      /opt/rafiq/.env   (mode 600, holds all tokens)
  Notes:       $DATA_DIR/notes
  Backup:      sudo rafiq-backup    (plus a daily timer at 03:30)

  Generated tokens (webhook and admin) are in .env:
    sudo grep -E 'RF_ADMIN_TOKEN|RF_TELEGRAM_WEBHOOK_SECRET' /opt/rafiq/.env

  Quick check:
    curl https://$DOMAIN/health

  Then: open https://t.me/Rafiqegbot and send /start from your account.
============================================================
SUMMARY