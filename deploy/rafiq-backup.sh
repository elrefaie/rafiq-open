#!/usr/bin/env bash
# Backup of the Rafiq database plus the notes files.
# Usage:  sudo rafiq-backup
set -euo pipefail

ENV_FILE=/opt/rafiq/.env
BACKUP_DIR=/var/backups/rafiq
KEEP_DAYS=${KEEP_DAYS:-14}

[[ ${EUID:-0} -eq 0 ]] || { echo "run it with sudo: sudo rafiq-backup" >&2; exit 1; }
[[ -f "$ENV_FILE" ]] || { echo "cannot find $ENV_FILE" >&2; exit 1; }

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

[[ -n "${DATABASE_URL:-}" ]] || { echo "DATABASE_URL is not set in $ENV_FILE" >&2; exit 1; }

install -d -m 700 "$BACKUP_DIR"
stamp=$(date +%Y%m%d-%H%M%S)
dump="$BACKUP_DIR/rafiq-$stamp.dump"

pg_dump "$DATABASE_URL" --format=custom --file="$dump"
chmod 600 "$dump"

notes_dir="${RF_NOTES_DIR:-/var/lib/rafiq/notes}"
if [[ -d "$notes_dir" ]]; then
  tar -czf "$BACKUP_DIR/notes-$stamp.tgz" -C "$(dirname "$notes_dir")" "$(basename "$notes_dir")" 2>/dev/null || true
  chmod 600 "$BACKUP_DIR/notes-$stamp.tgz" 2>/dev/null || true
fi

find "$BACKUP_DIR" -name 'rafiq-*.dump' -mtime "+$KEEP_DAYS" -delete
find "$BACKUP_DIR" -name 'notes-*.tgz' -mtime "+$KEEP_DAYS" -delete

size=$(du -h "$dump" | cut -f1)
echo "done: $dump ($size)"
echo "keeping the last $KEEP_DAYS days in $BACKUP_DIR"
