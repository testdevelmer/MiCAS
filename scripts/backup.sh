#!/usr/bin/env bash
set -euo pipefail
umask 077
DATA_DIR="${SMDR_DATA_DIR:-/var/lib/smdr-insight}"
DB_FILE="${DATA_DIR}/smdr-insight.db"
BACKUP_DIR="${DATA_DIR}/backups"
STAMP="$(date -u +%Y%m%dT%H%M%S%NZ)"
if [[ ! -f "$DB_FILE" ]]; then
  echo "Database file not found at ${DB_FILE}; skipping backup." >&2
  exit 0
fi
mkdir -p "$BACKUP_DIR"
DB_FILE="$(realpath "$DB_FILE")"
DEST="${BACKUP_DIR}/smdr-insight-${STAMP}.db"
# Keep partial snapshots out of the download list and retention count.
STAGING="$(mktemp -d "${BACKUP_DIR}/.snapshot-XXXXXXXX")"
trap 'rm -f -- "$STAGING"/snapshot.db{,-wal,-shm,-journal}; rmdir -- "$STAGING"' EXIT
(
  cd "$STAGING"
  sqlite3 -readonly -bail "$DB_FILE" ".timeout 5000" ".backup snapshot.db"
  CHECK="$(sqlite3 -readonly -bail snapshot.db 'PRAGMA quick_check; PRAGMA foreign_key_check;')"
  if [[ ! -s snapshot.db || "$CHECK" != ok ]]; then
    echo "Database snapshot failed integrity verification." >&2
    exit 1
  fi
)
mv -- "$STAGING/snapshot.db" "$DEST"
# Rotate only this timer's snapshots, including the original second-resolution names.
find "$BACKUP_DIR" -maxdepth 1 -type f -regextype posix-extended \
  -regex '.*/smdr-insight-[0-9]{8}T[0-9]{6}([0-9]{9})?Z\.db' -mtime +30 -delete
echo "Backup written: ${DEST}"
