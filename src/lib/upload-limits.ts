const MIB = 1024 * 1024;
export const JSON_LIMIT = 4 * MIB;
export const IMPORT_LIMIT = 5 * MIB;
export const BACKUP_LIMIT = 50 * MIB;

export function uploadLimitMessage(bytes: number) {
  return `Choose a file no larger than ${bytes / MIB} MiB.`;
}
