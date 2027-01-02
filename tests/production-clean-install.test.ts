import { execFileSync } from 'node:child_process';
import express from 'express';
import fs from 'fs';
import http from 'http';
import net from 'node:net';
import { afterAll, describe, expect, it, vi } from 'vitest';

const cleanDataDir = vi.hoisted(() => {
  const dir = `/tmp/smdr-insight-clean-install-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { importHistoricalSmdrContent, smdrCollector } from '../src/server/smdr/collector.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';
import type { SmdrLiveSnapshot } from '../src/types/smdr.ts';

afterAll(() => {
  try {
    smdrCollector.stopAll();
  } catch {
    // Ignore stop errors
  }
  try {
    db.close();
  } catch {
    // Ignore close errors
  }
  fs.rmSync(cleanDataDir, { recursive: true, force: true });
});

it('keeps the npm lockfile aligned with the production and development dependencies', () => {
  const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const { packages } = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
  for (const group of ['dependencies', 'devDependencies']) {
    expect(packages[''][group]).toEqual(manifest[group]);
    for (const name of Object.keys(manifest[group])) {
      expect(packages['node_modules/' + name], name).toBeDefined();
    }
  }
});

it('keeps the Bun workspace aligned with the same dependencies', () => {
  const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(fs.readFileSync('bun.lock', 'utf8').replace(/,(\s*[}\]])/g, '$1'));
  for (const group of ['dependencies', 'devDependencies']) {
    expect(lock.workspaces[''][group]).toEqual(manifest[group]);
  }
});

it('fills missing setup tokens on installer reruns without changing existing secrets', () => {
  const script = fs.readFileSync('scripts/install.sh', 'utf8');
  // Exercise only the isolated env helper. Never run the root installer in tests.
  const helper = script.match(/^ensure_bootstrap_token\(\) \{[\s\S]*?^\}/m)?.[0];
  expect(helper).toBeDefined();
  const dir = fs.mkdtempSync(cleanDataDir + '-setup-');
  const file = dir + '/secrets.env';
  try {
    for (const suffix of ['', 'SMDR_BOOTSTRAP_TOKEN=  ', 'SMDR_BOOTSTRAP_TOKEN=""']) {
      fs.writeFileSync(file, 'PORT=3030\n' + suffix, { mode: 0o600 });
      const run = () => execFileSync('bash', ['-eu', '-c', helper + '\nensure_bootstrap_token "$1"', 'test', file]);
      expect(run().length).toBe(0);
      const first = fs.readFileSync(file, 'utf8');
      expect(/^SMDR_BOOTSTRAP_TOKEN=[a-f0-9]{48}$/m.test(first)).toBe(true);
      expect(first.startsWith('PORT=3030\n')).toBe(true);
      run();
      expect(fs.readFileSync(file, 'utf8') === first).toBe(true);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Brand-New Production Install Clean Seeding', () => {
  it('starts with empty Departments, Cost Centers, Employees, Extensions, Trunks, Account Codes, and Call records while retaining catalogs & full configurability', async () => {
    initSchema();
    // February has begun in Manila, while the UTC host is still in January.
    vi.setSystemTime(new Date('2028-01-31T16:00:00Z'));
    try {
      seedInitialData();
      expect(db.prepare('SELECT period_code, start_date, end_date FROM billing_periods').all()).toEqual([
        { period_code: '2028-02', start_date: '2028-02-01', end_date: '2028-02-29' },
      ]);
    } finally {
      vi.useRealTimers();
    }

    const countOf = (table: string) => (db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number }).c;

    expect(countOf('users')).toBe(0);
    expect(db.prepare('SELECT name FROM enterprises').get()).toEqual({ name: '' });
    expect(db.prepare('SELECT name FROM sites').get()).toEqual({ name: '' });
    expect(db.prepare('SELECT collection_enabled FROM pbx_systems').get()).toEqual({ collection_enabled: 0 });
    // Organization & operational directory tables start empty
    expect(countOf('departments')).toBe(0);
    expect(countOf('cost_centers')).toBe(0);
    expect(countOf('employees')).toBe(0);
    expect(countOf('extensions')).toBe(0);
    expect(countOf('extension_assignments')).toBe(0);
    expect(countOf('trunk_groups')).toBe(0);
    expect(countOf('trunks')).toBe(0);
    expect(countOf('account_codes')).toBe(0);
    expect(countOf('logical_calls')).toBe(0);
    expect(countOf('call_legs')).toBe(0);
    expect(countOf('raw_smdr_records')).toBe(0);
    expect(countOf('report_schedules')).toBe(0);

    // Essential baseline infrastructure & rating catalogs are seeded
    expect(countOf('sites')).toBe(1);
    expect(countOf('pbx_systems')).toBe(1);
    const initialPbx = db.prepare('SELECT name, ip_address, smdr_port FROM pbx_systems LIMIT 1').get() as {
      name: string;
      ip_address: string;
      smdr_port: number;
    };
    expect(initialPbx.ip_address).toBe('192.168.10.10');
    expect(initialPbx.smdr_port).toBe(1752);
    expect(countOf('parser_profiles')).toBeGreaterThan(0);
    expect(countOf('area_codes')).toBeGreaterThan(0);
    expect(countOf('tariff_plans')).toBeGreaterThan(0);
    expect(countOf('rate_versions')).toBeGreaterThan(0);
    expect(countOf('digit_patterns')).toBeGreaterThan(0);
    expect(countOf('alert_rules')).toBeGreaterThan(0);
    expect(countOf('billing_periods')).toBe(1);

    const enterprise = db.prepare('SELECT commissioned FROM enterprises LIMIT 1').get() as { commissioned: number };
    expect(enterprise.commissioned).toBe(0);

    // Mount Express router to verify bootstrapping & full configurability on top of clean install
    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ADMIN_PASSCODE', 'test-only-demo-passcode');
    try {
      // Fresh uncommissioned install must present blank company name and MiVB location for setup
      const preStatusRes = await fetch(`${baseUrl}/auth/status`);
      expect(preStatusRes.status).toBe(200);
      const preStatus = (await preStatusRes.json()) as {
        needsBootstrap: boolean;
        bootstrapTokenRequired: boolean;
        enterpriseName: string;
        pbxLocation: string;
        pbxIpAddress: string;
        pbxSmdrPort: number;
      };
      expect(preStatus.needsBootstrap).toBe(true);
      expect(preStatus.bootstrapTokenRequired).toBe(true);
      expect(preStatus).toMatchObject({ envPasscodeActive: false });
      expect(preStatus.enterpriseName).toBe('');
      expect(preStatus.pbxLocation).toBe('');
      expect(preStatus.pbxIpAddress).toBe('192.168.10.10');
      expect(preStatus.pbxSmdrPort).toBe(1752);

      const postJson = (endpoint: string, body: object) => fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const setup = {
        username: 'rootadmin',
        fullName: 'Root Super Admin',
        email: 'root@company.ph',
        password: 'ProductionPass!2026',
        enterpriseName: 'Production Corp',
        pbxLocation: 'Manila HQ',
        pbxHomeAreaCode: '02',
        pbxIpAddress: '10.10.10.20',
        pbxSmdrPort: 1752,
        bootstrapToken: 'Prod-Bootstrap-Token-2026!',
      };

      expect((await postJson('/auth/login', {
        username: 'admin', password: 'test-only-demo-passcode',
      })).status).toBe(401);
      expect(countOf('users')).toBe(0);

      // Fresh production install must fail closed when SMDR_BOOTSTRAP_TOKEN is unset
      expect((await postJson('/auth/bootstrap', setup)).status).toBe(503);
      expect(countOf('users')).toBe(0);

      vi.stubEnv('SMDR_BOOTSTRAP_TOKEN', 'Prod-Bootstrap-Token-2026!');

      // Missing or wrong token must be rejected during first-time setup
      expect((await postJson('/auth/bootstrap', { ...setup, bootstrapToken: 'wrong' })).status).toBe(403);
      expect(countOf('users')).toBe(0);

      for (const [username, field, message] of [
        ['ab', 'username', 'Enter a username'],
        [setup.username, 'pbxIpAddress', 'Enter a PBX IP address'],
      ]) {
        const invalid = await postJson('/auth/bootstrap', { ...setup, username, pbxIpAddress: 'https://example.invalid' });
        expect(invalid.status).toBe(400);
        const body = await invalid.json() as { error: string; issues: { path: string[] }[] };
        expect(body.issues[0].path[0]).toBe(field);
        expect(body.error).toContain(message);
      }

      // An unavailable audit log must leave commissioning retryable.
      db.exec(`CREATE TEMP TRIGGER reject_setup_audit BEFORE INSERT ON audit_logs
        BEGIN SELECT RAISE(ABORT, 'simulated audit failure'); END`);
      try {
        const failed = await postJson('/auth/bootstrap', setup);
        expect(failed.status).toBe(500);
        expect(failed.headers.has('set-cookie')).toBe(false);
        expect(countOf('users')).toBe(0);
        expect(db.prepare('SELECT name, commissioned FROM enterprises').get()).toEqual({ name: '', commissioned: 0 });
        expect(db.prepare('SELECT name FROM sites').get()).toEqual({ name: '' });
        expect(db.prepare('SELECT name, ip_address, smdr_port FROM pbx_systems LIMIT 1').get()).toEqual(initialPbx);
      } finally {
        db.exec('DROP TRIGGER reject_setup_audit');
      }

      const bootRes = await postJson('/auth/bootstrap', setup);
      expect(bootRes.status).toBe(201);
      const bootJson = (await bootRes.json()) as { token: string; user: { role: string } };
      expect(bootJson.user.role).toBe('Super Administrator');

      // Once claimed, subsequent bootstrap attempts must fail closed and token is no longer required
      expect((await postJson('/auth/bootstrap', setup)).status).toBe(409);

      const postStatusRes = await fetch(`${baseUrl}/auth/status`);
      expect(postStatusRes.status).toBe(200);
      const postStatus = (await postStatusRes.json()) as Record<string, unknown>;
      expect(postStatus.needsBootstrap).toBe(false);
      expect(postStatus.bootstrapTokenRequired).toBe(false);
      expect(postStatus.enterpriseName).toBe('Production Corp');
      expect(postStatus).not.toHaveProperty('pbxLocation');
      expect(postStatus).not.toHaveProperty('pbxHomeAreaCode');
      expect(postStatus).not.toHaveProperty('pbxIpAddress');
      expect(postStatus).not.toHaveProperty('pbxSmdrPort');
      expect(postStatus).not.toHaveProperty('areaCodes');

      const headers = {
        Authorization: `Bearer ${bootJson.token}`,
        'Content-Type': 'application/json',
      };

      const orgEmpty = (await (await fetch(`${baseUrl}/organization`, { headers })).json()) as {
        sites: Array<{ id: number }>;
        departments: unknown[];
        costCenters: unknown[];
        employees: unknown[];
        extensions: unknown[];
        trunkGroups: unknown[];
        trunks: unknown[];
        accountCodes: unknown[];
      };
      expect(orgEmpty.sites).toHaveLength(1);
      expect(orgEmpty.departments).toHaveLength(0);
      expect(orgEmpty.costCenters).toHaveLength(0);
      expect(orgEmpty.employees).toHaveLength(0);
      expect(orgEmpty.extensions).toHaveLength(0);
      expect(orgEmpty.trunkGroups).toHaveLength(0);
      expect(orgEmpty.trunks).toHaveLength(0);
      expect(orgEmpty.accountCodes).toHaveLength(0);

      // Configure Department + Cost Center + Employee + Extension from empty state
      const siteId = orgEmpty.sites[0].id;
      const pbxRow = db.prepare('SELECT id, name, ip_address FROM pbx_systems ORDER BY id LIMIT 1').get() as {
        id: number;
        name: string;
        ip_address: string;
      };
      expect(pbxRow.ip_address).toBe('10.10.10.20');
      expect(pbxRow.name).toBe('Manila HQ MiVB');

      const deptRes = await fetch(`${baseUrl}/organization/departments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          siteId,
          name: 'Finance',
          division: 'Corporate',
          costCenterCode: 'CC-FIN',
        }),
      });
      expect(deptRes.status).toBe(201);
      const { id: deptId } = (await deptRes.json()) as { id: number };

      const empRes = await fetch(`${baseUrl}/organization/employees`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeCode: 'EMP-001',
          fullName: 'Elena Cruz',
          email: 'elena@company.ph',
          departmentId: deptId,
          siteId,
          pbxId: pbxRow.id,
          extensionNumber: '3001',
        }),
      });
      expect(empRes.status).toBe(201);

      const tgRes = await fetch(`${baseUrl}/organization/trunk-groups`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          pbxId: pbxRow.id,
          groupCode: 'SIP-01',
          name: 'Primary Carrier SIP',
          trunkType: 'public',
          sipHost: '10.10.250.5:5060',
          channelCount: 60,
          transport: 'UDP',
        }),
      });
      expect(tgRes.status).toBe(201);
      const { id: tgId } = (await tgRes.json()) as { id: number };

      const trunkRes = await fetch(`${baseUrl}/organization/trunks`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          pbxId: pbxRow.id,
          trunkGroupId: tgId,
          trunkIdentifier: 'T001',
          description: 'SIP Channel 1',
        }),
      });
      expect(trunkRes.status).toBe(201);

      // Restarting a commissioned installation must not clear or repopulate its directory.
      initSchema();
      seedInitialData();
      expect(countOf('report_schedules')).toBe(0);
      expect(db.prepare('SELECT name FROM enterprises').get()).toEqual({ name: 'Production Corp' });
      const orgAfter = (await (await fetch(`${baseUrl}/organization`, { headers })).json()) as {
        departments: Array<{ id: number }>;
        costCenters: Array<{ id: number }>;
        employees: Array<{ id: number }>;
        extensions: Array<{ extension_number: string; assigned_employee: string | null }>;
        trunks: Array<{ trunk_identifier: string; trunk_group_id: number | null }>;
      };
      expect(orgAfter.departments).toHaveLength(1);
      expect(orgAfter.costCenters).toHaveLength(1);
      expect(orgAfter.employees).toHaveLength(1);
      expect(orgAfter.extensions).toHaveLength(1);
      expect(orgAfter.extensions[0].assigned_employee).toBe('Elena Cruz');
      expect(orgAfter.trunks).toHaveLength(1);
      expect(orgAfter.trunks[0].trunk_group_id).toBe(tgId);

      // Verify the live view against real loopback TCP captures and their stored results.
      const streamUrl = `${baseUrl}/smdr/stream?pbxId=${pbxRow.id}&source=tcp`;
      async function readLiveSnapshot(): Promise<SmdrLiveSnapshot> {
        const response = await fetch(streamUrl, { headers });
        expect(response.status).toBe(200);
        return response.json() as Promise<SmdrLiveSnapshot>;
      }

      importHistoricalSmdrContent(pbxRow.id, 'historical.log', 'HISTORICAL_RECORD');
      const disabled = await readLiveSnapshot();
      expect(disabled.lines).toEqual([]);
      expect(disabled.controllers).toContainEqual(expect.objectContaining({
        id: pbxRow.id, collection_enabled: 0, last_tcp_record_at: null,
      }));

      const tcpServer = net.createServer();
      try {
        await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', resolve));
        const tcpPort = (tcpServer.address() as net.AddressInfo).port;
        db.prepare(`
          UPDATE pbx_systems SET ip_address = '127.0.0.1', smdr_port = ?, collection_enabled = 1 WHERE id = ?
        `).run(tcpPort, pbxRow.id);
        const socketReady = new Promise<net.Socket>((resolve) => tcpServer.once('connection', resolve));
        smdrCollector.connectController(pbxRow.id);
        const socket = await socketReady;

        await vi.waitFor(async () => {
          const connected = await readLiveSnapshot();
          expect(connected.lines).toEqual([]);
          expect(connected.controllers).toContainEqual(expect.objectContaining({
            id: pbxRow.id, status: 'connected', last_tcp_record_at: null,
          }));
        });

        const rawCall = encodeFixedWidthRecord('level2_207', {
          date: '12/05',
          start_time: '09:15:00',
          duration: '00:01:12',
          calling_party: '3001',
          called_party: 'T001',
          completion_status: 'A',
          dialed_digits: '09175550123',
        });
        socket.write(rawCall.slice(0, 40));
        socket.end(rawCall.slice(40) + '\rINVALID_TCP_RECORD');

        await vi.waitFor(async () => {
          const captured = await readLiveSnapshot();
          expect(captured.lines).toHaveLength(2);
          expect(captured.lines[0]).toMatchObject({
            raw_text: rawCall,
            source_type: 'tcp',
            parse_status: 'parsed',
            detected_profile: 'level2_207',
            parsed: { recordType: 'call', callingParty: '3001', dialedDigits: '09175550123', durationSec: 72 },
            parseError: null,
          });
          expect(captured.lines[1]).toMatchObject({
            raw_text: 'INVALID_TCP_RECORD',
            parse_status: 'quarantined',
            parsed: null,
            parseError: { code: 'UNKNOWN_FORMAT_LENGTH' },
          });
          expect(captured.controllers).toContainEqual(expect.objectContaining({
            id: pbxRow.id, last_tcp_record_at: captured.lines[1].received_at,
          }));
        });
      } finally {
      vi.unstubAllEnvs();
        smdrCollector.disconnectController(pbxRow.id);
        db.prepare('UPDATE pbx_systems SET collection_enabled = 0 WHERE id = ?').run(pbxRow.id);
        await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
      }

    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rolls back an interrupted historical import so the entire file can be retried', () => {
    initSchema();
    seedInitialData();
    const pbx = db.prepare('SELECT id FROM pbx_systems ORDER BY id LIMIT 1').get() as { id: number };
    const fileName = 'interrupted.log';
    const content = 'INVALID_FIRST_RECORD\nINVALID_SECOND_RECORD';
    db.exec(`
      CREATE TEMP TRIGGER interrupt_smdr_import BEFORE INSERT ON raw_smdr_records
      WHEN NEW.source_file = 'interrupted.log' AND NEW.source_line = 2
      BEGIN
        SELECT RAISE(ABORT, 'simulated import failure');
      END;
    `);
    try {
      expect(() => importHistoricalSmdrContent(pbx.id, fileName, content)).toThrow('simulated import failure');
      expect(db.prepare('SELECT id FROM raw_smdr_records WHERE source_file = ?').all(fileName)).toHaveLength(0);
    } finally {
      db.exec('DROP TRIGGER interrupt_smdr_import');
    }

    expect(importHistoricalSmdrContent(pbx.id, fileName, content)).toEqual({
      imported: 0,
      quarantined: 2,
      skippedDuplicateFile: false,
    });
    expect(importHistoricalSmdrContent(pbx.id, fileName, content).skippedDuplicateFile).toBe(true);
  });

});
