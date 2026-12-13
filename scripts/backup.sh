#!/usr/bin/env bash
set -euo pipefail
DATA_DIR="${SMDR_DATA_DIR:-/var/lib/smdr-insight}"
DB_FILE="${DATA_DIR}/smdr-insight.db"
BACKUP_DIR="${DATA_DIR}/backups"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"
sqlite3 "$DB_FILE" ".backup '${BACKUP_DIR}/smdr-insight-${STAMP}.db'"
find "$BACKUP_DIR" -name "smdr-insight-*.db" -mtime +30 -delete
echo "Backup written: ${BACKUP_DIR}/smdr-insight-${STAMP}.db"
