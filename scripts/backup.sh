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
ENCRYPT_BACKUP="${SMDR_BACKUP_ENCRYPT:-true}"
if [[ "$ENCRYPT_BACKUP" != "true" && "$ENCRYPT_BACKUP" != "false" ]]; then
  echo "SMDR_BACKUP_ENCRYPT must be true or false." >&2
  exit 1
fi
if [[ "$ENCRYPT_BACKUP" == "true" ]]; then
  if [[ ! "${SMDR_BACKUP_PASSPHRASE:-}" =~ [^[:space:]] ]]; then
    echo "SMDR_BACKUP_ENCRYPT=true requires SMDR_BACKUP_PASSPHRASE to be set." >&2
    exit 1
  fi
  DEST="${DEST}.enc"
fi
# Keep partial snapshots out of the download list and retention count.
STAGING="$(mktemp -d "${BACKUP_DIR}/.snapshot-XXXXXXXX")"
trap 'rm -f -- "$STAGING"/snapshot.db{,-wal,-shm,-journal,.enc}; rmdir -- "$STAGING"' EXIT
(
  cd "$STAGING"
  sqlite3 -readonly -bail "$DB_FILE" ".timeout 5000" ".backup snapshot.db"
  CHECK="$(sqlite3 -readonly -bail snapshot.db 'PRAGMA quick_check; PRAGMA foreign_key_check;')"
  if [[ ! -s snapshot.db || "$CHECK" != ok ]]; then
    echo "Database snapshot failed integrity verification." >&2
    exit 1
  fi
  if [[ "$ENCRYPT_BACKUP" == "true" ]]; then
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in snapshot.db -out snapshot.db.enc -pass env:SMDR_BACKUP_PASSPHRASE
    rm -f -- snapshot.db
    chmod 600 snapshot.db.enc
  else
    chmod 600 snapshot.db
  fi
)
if [[ "$ENCRYPT_BACKUP" == "true" ]]; then
  mv -- "$STAGING/snapshot.db.enc" "$DEST"
else
  mv -- "$STAGING/snapshot.db" "$DEST"
fi
# Rotate only this timer's snapshots, including the original second-resolution names.
find "$BACKUP_DIR" -maxdepth 1 -type f -regextype posix-extended \
  -regex '.*/smdr-insight-[0-9]{8}T[0-9]{6}([0-9]{9})?Z\.db(\.enc)?' -mtime +30 -delete
echo "Backup written: ${DEST}"
