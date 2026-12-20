import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-appearance-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});
import { normalizeUiTheme } from '../src/lib/theme.ts';
import { hashPassword } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { getUiThemeSettings } from '../src/server/theme.ts';

let server: http.Server;
let base: string;
const password = 'AppearanceTest123!';

beforeAll(async () => {
  initSchema();
  const insert = db.prepare('INSERT INTO users (username, full_name, email, role, password_hash) VALUES (?, ?, ?, ?, ?)');
  const hash = hashPassword(password);
  insert.run('operator', 'Operator', 'operator@example.test', 'Report Viewer', hash);
  insert.run('owner', 'Owner', 'owner@example.test', 'System Administrator', hash);
  server = http.createServer(express().use(express.json()).use('/api/v1', apiRouter));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function login(username: string) {
  const res = await fetch(base + '/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(200);
  const { token, user } = await res.json();
  const request = (path: string, body?: object) => fetch(base + path, {
    method: body ? 'PUT' : 'GET', body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  });
  return { request, user };
}

it.each(['solid', 'console'])('migrates %s to Glass without losing existing defaults', async style => {
  db.prepare("UPDATE system_settings SET value = ? WHERE key = 'ui_design_style'").run(style);
  db.prepare("UPDATE system_settings SET value = 'teal' WHERE key = 'ui_accent_hue'").run();
  initSchema();
  expect(db.prepare("SELECT value FROM system_settings WHERE key = 'ui_design_style'").get()).toEqual({ value: 'glass' });
  expect(getUiThemeSettings()).toMatchObject({ designStyle: 'glass', accentHue: 'teal' });
  expect(normalizeUiTheme({ designStyle: style }).designStyle).toBe('glass');
  const admin = await login('owner');
  expect((await admin.request('/system/theme', { designStyle: style })).status).toBe(400);
});

it('keeps personal changes isolated, validates settings, and restores shared defaults', async () => {
  const owner = await login('owner');
  const operator = await login('operator');
  const initial = getUiThemeSettings();
  const path = '/me/appearance';
  const changes = { colorMode: 'dark', glassBlurPx: 9, glassTintPct: 85, accentHue: 'wooden' };
  expect((await fetch(base + path, { method: 'PUT' })).status).toBe(401);
  expect((await operator.request('/system/theme', changes)).status).toBe(403);
  expect((await operator.request(path, changes)).status).toBe(200);
  for (const invalid of [{ userId: owner.user.id }, { phoneSoundEnabled: false }, { glassTintPct: 100 },
    { glassBlurPx: 7 }, { accentHue: 'unknown' }, { designStyle: 'solid' }]) {
    expect((await operator.request(path, invalid)).status).toBe(400);
  }
  expect((await login('operator')).user.appearance).toEqual(changes);
  expect((await (await operator.request('/auth/me')).json()).user.appearance).toEqual(changes);
  expect((await (await owner.request('/auth/me')).json()).user.appearance).toEqual({});
  expect(getUiThemeSettings()).toEqual(initial);
  expect((await operator.request(path, {})).status).toBe(200);
  expect((await login('operator')).user.appearance).toEqual({});
});
