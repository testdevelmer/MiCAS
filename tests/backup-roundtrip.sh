#!/usr/bin/env bash
# Requires the same sqlite3 and openssl tools as the native installer.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
fixture="$(mktemp -d)"
trap 'rm -rf -- "$fixture"' EXIT
export SMDR_DATA_DIR="$fixture"
export SMDR_BACKUP_ENCRYPT=true
export SMDR_BACKUP_PASSPHRASE
SMDR_BACKUP_PASSPHRASE="$(openssl rand -hex 32)"
sqlite3 "$fixture/smdr-insight.db" 'CREATE TABLE sample(id INTEGER PRIMARY KEY); INSERT INTO sample VALUES (101);'
if env -u SMDR_BACKUP_ENCRYPT -u SMDR_BACKUP_PASSPHRASE bash scripts/backup.sh >/dev/null 2>&1; then
  echo 'An unconfigured backup must not silently create a plaintext file.' >&2
  exit 1
fi
for invalid in '' '   '; do
  if SMDR_BACKUP_PASSPHRASE="$invalid" bash scripts/backup.sh >/dev/null 2>&1; then
    echo 'Backup should have rejected a missing passphrase.' >&2
    exit 1
  fi
done
if SMDR_BACKUP_ENCRYPT=invalid bash scripts/backup.sh >/dev/null 2>&1; then
  echo 'Backup should have rejected an invalid encryption setting.' >&2
  exit 1
fi
bash scripts/backup.sh >/dev/null
files=("$fixture"/backups/*)
[[ "${#files[@]}" -eq 1 && "${files[0]}" == *.db.enc ]]
[[ "$(stat -c %a "${files[0]}")" == 600 ]]
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:SMDR_BACKUP_PASSPHRASE \
  -in "${files[0]}" -out "$fixture/restored.db"
[[ "$(sqlite3 -readonly "$fixture/restored.db" 'PRAGMA quick_check; PRAGMA foreign_key_check; SELECT id FROM sample;')" == $'ok\n101' ]]
echo 'Encrypted timer backup and recovery passed.'
