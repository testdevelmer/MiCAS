import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';

export interface SendmailAttachment {
  filename: string;
  content: Buffer;
}

export interface SendmailMessageOptions {
  to: string;
  subject: string;
  text: string;
  attachment?: SendmailAttachment;
  transportLabel?: string;
}

export function sanitizeAttachmentFilename(filename: string): string {
  return path.basename(filename).replace(/[\x00-\x1f\x7f"\\;]/g, '_');
}

export function isSendmailConfigured(isValidFrom: (address: string) => boolean): boolean {
  const command = process.env.SMDR_REPORT_SENDMAIL;
  const from = process.env.SMDR_REPORT_FROM;
  return Boolean(command && from && isValidFrom(from));
}

export async function submitSendmailMessage(
  opts: SendmailMessageOptions,
  isValidFrom: (address: string) => boolean
): Promise<boolean> {
  const command = process.env.SMDR_REPORT_SENDMAIL;
  const from = process.env.SMDR_REPORT_FROM;
  if (!command || !from || !isSendmailConfigured(isValidFrom)) {
    return false;
  }
  const safeFrom = from.trim();
  const safeTo = opts.to.trim();
  if (/[\r\n\x00]/.test(safeFrom) || /[\r\n\x00]/.test(safeTo)) {
    throw new Error('Invalid email header characters.');
  }
  const label = opts.transportLabel || 'Mail transport';
  const boundary = crypto.randomUUID();
  const encodedSubject = Buffer.from(opts.subject).toString('base64');
  const lines = [
    `Date: ${new Date().toUTCString()}`,
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: =?UTF-8?B?${encodedSubject}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    '',
    opts.text,
  ];
  if (opts.attachment) {
    const safeAttachName = sanitizeAttachmentFilename(opts.attachment.filename);
    const b64 = opts.attachment.content.toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? '';
    lines.push(
      `--${boundary}`,
      'Content-Type: application/octet-stream',
      `Content-Disposition: attachment; filename="${safeAttachName}"`,
      'Content-Transfer-Encoding: base64',
      '',
      b64
    );
  }
  lines.push(`--${boundary}--`, '');

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    const child = spawn(command, ['-i', '-t'], { stdio: ['pipe', 'ignore', 'ignore'], timeout: 30_000 });
    child.on('error', (err) => finish(err));
    child.stdin.on('error', (err) => finish(err));
    child.on('close', (code, signal) => {
      if (code === 0) {
        finish();
      } else if (signal === 'SIGTERM' || child.killed) {
        finish(new Error(`${label} timed out.`));
      } else {
        finish(new Error(`${label} rejected the message.`));
      }
    });
    child.stdin.end(lines.join('\r\n'));
  });
  return true;
}
