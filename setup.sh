#!/usr/bin/env bash
# ============================================================
#  رفيق (Rafiq) — تنصيب على سيرفر Ubuntu 22.04 / 24.04
#  الاستخدام:  sudo bash setup.sh
#  معاينة من غير أي تعديل:  sudo DRY_RUN=1 bash setup.sh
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

# ---------- ٠) فحوصات أولية ----------
[[ ${EUID:-0} -eq 0 || "$DRY_RUN" == "1" ]] || die "شغّل السكربت بـ sudo:  sudo bash setup.sh"
[[ -f "$SRC_DIR/package.json" ]] || die "شغّل السكربت من جوه مجلد المشروع (مش لاقي package.json)"
command -v apt-get >/dev/null || die "السكربت ده لـ Ubuntu/Debian بـ apt"
. /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || die "معمول لـ Ubuntu 22.04 أو 24.04. النظام عندك: ${PRETTY_NAME:-غير معروف}"
log "النظام: ${PRETTY_NAME:-Ubuntu} — معاينة فقط: $([[ "$DRY_RUN" == "1" ]] && echo نعم || echo لا)"

# ---------- ١) المدخلات ----------
# لو المتغير متظبط في البيئة من قبل (DOMAIN=... إلخ) بنستخدمه من غير سؤال
ask() { # ask VAR "السؤال" "الافتراضي"
  local __var=$1 __prompt=$2 __default=${3:-} __answer
  if [[ -n "${!__var:-}" ]]; then return 0; fi
  if [[ -n "$__default" ]]; then
    read -rp "$__prompt [$__default]: " __answer || true
    printf -v "$__var" '%s' "${__answer:-$__default}"
  else
    read -rp "$__prompt: " __answer || true
    [[ -n "$__answer" ]] || die "لازم قيمة لـ: $__prompt"
    printf -v "$__var" '%s' "$__answer"
  fi
}
ask_secret() { # ask_secret VAR "السؤال"
  local __var=$1 __prompt=$2 __answer
  if [[ -n "${!__var:-}" ]]; then return 0; fi
  read -rsp "$__prompt: " __answer || true
  echo
  [[ -n "$__answer" ]] || die "لازم قيمة لـ: $__prompt"
  printf -v "$__var" '%s' "$__answer"
}

log "البيانات المطلوبة"
ask DOMAIN "الدومين اللي بيشاور على السيرفر (مثال: rafiq.example.com)"
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$ ]] || die "الدومين مش شكله صح: $DOMAIN"
ask_secret BOT_TOKEN "توكن البوت من @BotFather (مش هيظهر على الشاشة)"
ask_secret GEMINI_KEY "مفتاح Gemini API (مش هيظهر على الشاشة)"
ask OWNER_NAME "اسم صاحب البوت" "المالك"
ask DAILY_AT "وقت الملخص اليومي HH:MM (سيبه فاضي لو مش عايزه)" "21:00"
ask TZ_NAME "التوقيت" "Africa/Cairo"

WEBHOOK_SECRET=$(openssl rand -hex 24)
ADMIN_TOKEN=$(openssl rand -hex 24)
DB_PASSWORD=$(openssl rand -hex 18)

if [[ "$DRY_RUN" == "1" ]]; then
  log "خطة التنفيذ (معاينة، مفيش أي حاجة هتتغير)"
  cat <<PLAN
1. apt update + تنصيب: curl ca-certificates gnupg lsb-release openssl rsync postgresql postgresql-contrib
2. تنصيب Node.js $NODE_MAJOR من NodeSource، وCaddy (SSL أوتوماتيك) من مستودع Caddy الرسمي
3. إنشاء مستخدم النظام $APP_USER ونسخ المشروع إلى $APP_DIR (من غير node_modules و.git و.env)
4. npm ci --omit=dev
5. إنشاء دور Postgres "$DB_USER" وداتابيز "$DB_NAME" بكلمة سر مولّدة
6. كتابة $APP_DIR/.env بصلاحيات 600 (فيه كل المتغيرات + التوكنات المولّدة)
7. تركيب خدمة systemd: rafiq.service + تشغيلها
8. Caddy: بلوك لـ $DOMAIN يوجّه HTTPS إلى 127.0.0.1:$APP_PORT
9. فتح 80/443 في ufw لو شغال
10. فحص /health محلياً وعلى https://$DOMAIN
11. تركيب أمر النسخ الاحتياطي rafiq-backup + مؤقت يومي 03:30
PLAN
  exit 0
fi

# ---------- ٢) حزم النظام ----------
log "تحديث apt وتنصيب الحزم الأساسية"
export DEBIAN_FRONTEND=noninteractive
run apt-get update -qq
run apt-get install -y -qq curl ca-certificates gnupg lsb-release openssl rsync postgresql postgresql-contrib

log "تنصيب Node.js $NODE_MAJOR"
if ! command -v node >/dev/null || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]]; then
  run bash -c "curl -fsSL https://deb.nodesource.com/setup_${NODE_MAJOR}.x | bash -"
  run apt-get install -y -qq nodejs
fi
node -v

log "تنصيب Caddy (HTTPS أوتوماتيك)"
if ! command -v caddy >/dev/null; then
  run bash -c "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg"
  run bash -c "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list"
  run apt-get update -qq
  run apt-get install -y -qq caddy
fi
caddy version

# ---------- ٣) مستخدم ومجلدات ----------
log "إنشاء مستخدم النظام والمجلدات"
if ! id "$APP_USER" >/dev/null 2>&1; then
  run useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi
run install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$APP_DIR"
run install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$DATA_DIR"
run install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$DATA_DIR/notes"
run install -d -o root -g root -m 700 "$BACKUP_DIR"

log "نسخ المشروع إلى $APP_DIR"
run rsync -a --delete \
  --exclude 'node_modules' --exclude '.git' --exclude '.env' --exclude 'data' \
  "$SRC_DIR/" "$APP_DIR/"
run chown -R "$APP_USER:$APP_USER" "$APP_DIR"

log "تنصيب حزم Node"
run sudo -u "$APP_USER" -H bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund"

# ---------- ٤) قاعدة البيانات ----------
log "إعداد Postgres"
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1; then
  run sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASSWORD'"
else
  run sudo -u postgres psql -v ON_ERROR_STOP=1 -c "ALTER ROLE $DB_USER WITH LOGIN PASSWORD '$DB_PASSWORD'"
fi
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
  run sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"
fi

# ---------- ٥) ملف البيئة ----------
log "كتابة $APP_DIR/.env (صلاحيات 600)"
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

# ---------- ٦) خدمة systemd ----------
log "تركيب خدمة systemd"
run install -o root -g root -m 644 "$SRC_DIR/deploy/rafiq.service" /etc/systemd/system/rafiq.service
run systemctl daemon-reload
run systemctl enable rafiq.service
run systemctl restart rafiq.service

# ---------- ٧) Caddy ----------
log "إعداد Caddy لـ $DOMAIN"
CADDYFILE=/etc/caddy/Caddyfile
if [[ -f "$CADDYFILE" ]]; then
  run cp -a "$CADDYFILE" "$CADDYFILE.bak-$(date +%s)"
fi
if grep -q "reverse_proxy 127.0.0.1:$APP_PORT" "$CADDYFILE" 2>/dev/null; then
  warn "بلوك رفيق موجود في Caddyfile، مش هتكرره"
elif grep -q "/usr/share/caddy" "$CADDYFILE" 2>/dev/null; then
  # ده ملف Caddy الافتراضي: بنستبدله
  cat > "$CADDYFILE" <<CADDY
# رفيق (Rafiq)
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$APP_PORT
}
CADDY
else
  cat >> "$CADDYFILE" <<CADDY

# رفيق (Rafiq)
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$APP_PORT
}
CADDY
fi
run caddy validate --config "$CADDYFILE" --adapter caddyfile
run systemctl reload caddy || run systemctl restart caddy

# ---------- ٨) الفايروول ----------
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
  log "فتح 80/443 في ufw"
  run ufw allow 80/tcp
  run ufw allow 443/tcp
fi

# ---------- ٩) النسخ الاحتياطي ----------
log "تركيب أمر النسخ الاحتياطي"
run install -o root -g root -m 755 "$SRC_DIR/deploy/rafiq-backup.sh" /usr/local/bin/rafiq-backup
run install -o root -g root -m 644 "$SRC_DIR/deploy/rafiq-backup.service" /etc/systemd/system/rafiq-backup.service
run install -o root -g root -m 644 "$SRC_DIR/deploy/rafiq-backup.timer" /etc/systemd/system/rafiq-backup.timer
run systemctl daemon-reload
run systemctl enable --now rafiq-backup.timer

# ---------- ١٠) الفحص ----------
log "فحص الخدمة"
healthy=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$APP_PORT/health" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
[[ "$healthy" == "1" ]] || { warn "الخدمة ماردتش على /health — شوف: journalctl -u rafiq -n 50 --no-pager"; }

tls=0
for _ in $(seq 1 20); do
  if curl -fsS "https://$DOMAIN/health" >/dev/null 2>&1; then tls=1; break; fi
  sleep 3
done
if [[ "$tls" == "1" ]]; then
  log "https://$DOMAIN/health شغال ✅"
else
  warn "https://$DOMAIN ماردش لسه. غالباً الـ DNS لسه ماعملش propagate، أو البورت 80/443 مقفول من الفايروول/المزوّد."
  warn "شوف اللوج: journalctl -u caddy -n 50 --no-pager"
fi

cat <<SUMMARY

============================================================
رفيق اتنصب.

  الخدمة:      systemctl status rafiq
  اللوج:       journalctl -u rafiq -f
  الإعدادات:   /opt/rafiq/.env   (صلاحيات 600، فيه كل التوكنات)
  الملاحظات:   $DATA_DIR/notes
  باك أب:      sudo rafiq-backup    (وفي مؤقت يومي 03:30)

  التوكنات المولّدة (ويبهوك/إدارة) في .env:
    sudo grep -E 'RF_ADMIN_TOKEN|RF_TELEGRAM_WEBHOOK_SECRET' /opt/rafiq/.env

  فحص سريع:
    curl https://$DOMAIN/health

  بعد كده: افتح https://t.me/Rafiqegbot وابعت /start من حسابك.
============================================================
SUMMARY
