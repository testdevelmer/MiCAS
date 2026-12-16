import express from 'express';
import fs from 'fs';
import http from 'http';
import { afterAll, describe, expect, it, vi } from 'vitest';

const tempDir = vi.hoisted(() => {
  const dir = `/tmp/smdr-emp-ext-edit-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import {
  formatEmployeeExtension,
  formatPartyWithEmployee,
} from '../src/lib/formatEmployeeExtension.ts';
import { hashPassword, signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { buildReportDataset } from '../src/server/reports.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';

afterAll(() => {
  try {
    db.close();
  } catch {
    // ignore close error
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function startTestServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { server, baseUrl: `http://127.0.0.1:${port}/api/v1` };
}

describe('Employee & Extension Editing and Call Records Attribution', () => {
  it('supports editing/deleting Employees & Extensions, attributes calls as Employee + Extension, and tracks unassociated extensions in Unknown Extensions', async () => {
    initSchema();
    seedInitialData({ cleanProduction: true });

    const site = db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').get() as { id: number };
    const pbx = db.prepare('SELECT id FROM pbx_systems ORDER BY id LIMIT 1').get() as { id: number };

    const sysId = Number(
      db
        .prepare(
          "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES ('sysadmin_emp_test', 'System Admin', 'sysadmin@example.com', 'System Administrator', NULL, ?, 1)"
        )
        .run(hashPassword('AdminPass123!')).lastInsertRowid
    );

    const viewerId = Number(
      db
        .prepare(
          "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES ('viewer_emp_test', 'Viewer User', 'viewer@example.com', 'Report Viewer', NULL, ?, 1)"
        )
        .run(hashPassword('ViewerPass123!')).lastInsertRowid
    );

    const sysToken = signToken({
      id: sysId,
      username: 'sysadmin_emp_test',
      fullName: 'System Admin',
      email: 'sysadmin@example.com',
      role: 'System Administrator',
      departmentId: null,
    });
    const viewerToken = signToken({
      id: viewerId,
      username: 'viewer_emp_test',
      fullName: 'Viewer User',
      email: 'viewer@example.com',
      role: 'Report Viewer',
      departmentId: null,
    });

    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400 * 1000).toISOString().slice(0, 10);

    // Seed two calls BEFORE assigning extension 3400:
    // 1. Outbound call from 3400 yesterday
    const call3400OutId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, calling_party, called_party, dialed_digits,
            normalized_number, extension_number, employee_id, department_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos
          ) VALUES (?, ?, ?, ?, ?, 120, 120, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '3400', '09171234567', '09171234567', '09171234567', '3400', NULL, NULL, 500, 600, 72)`
        )
        .run('test-3400-out', pbx.id, site.id, `${yesterday}T10:00:00Z`, `${yesterday}T10:02:00Z`).lastInsertRowid
    );

    // 2. Outbound call from 3400 today
    const call3400TodayId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, calling_party, called_party, dialed_digits,
            normalized_number, extension_number, employee_id, department_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos
          ) VALUES (?, ?, ?, ?, ?, 90, 90, 'OUTBOUND', 'LOCAL', 'ANSWERED', 'RATED', '3400', '8881234', '8881234', '8881234', '3400', NULL, NULL, 0, 0, 0)`
        )
        .run('test-3400-today', pbx.id, site.id, `${today}T11:00:00Z`, `${today}T11:01:30Z`).lastInsertRowid
    );

    // 3. Internal call 1001 -> 3400 today (where 1001 is assigned to Alice and 3400 is initially unassociated)
    const callInternalId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, calling_party, called_party, dialed_digits,
            normalized_number, extension_number, employee_id, department_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos
          ) VALUES (?, ?, ?, ?, ?, 167, 167, 'INTERNAL', 'INTERNAL', 'ANSWERED', 'FREE', '1001', '3400', '3400', '3400', '1001', NULL, NULL, 0, 0, 0)`
        )
        .run('test-1001-3400-int', pbx.id, site.id, `${today}T16:53:02Z`, `${today}T16:55:49Z`).lastInsertRowid
    );

    // 4. Historical outbound call from 1001 yesterday (so Alice's assignment covers yesterday & today)
    const call1001YesterdayId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, calling_party, called_party, dialed_digits,
            normalized_number, extension_number, employee_id, department_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos
          ) VALUES (?, ?, ?, ?, ?, 65, 65, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '1001', '09179998888', '09179998888', '09179998888', '1001', NULL, NULL, 300, 400, 48)`
        )
        .run('test-1001-yesterday', pbx.id, site.id, `${yesterday}T09:00:00Z`, `${yesterday}T09:01:05Z`).lastInsertRowid
    );

    const { server, baseUrl } = await startTestServer();
    try {
      const headers = { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' };

      // Create department & Alice on extension 1001
      const deptRes = await fetch(`${baseUrl}/organization/departments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ siteId: site.id, name: 'Front Desk', division: 'Operations' }),
      });
      expect(deptRes.status).toBe(201);
      const { id: deptId } = (await deptRes.json()) as { id: number };

      const aliceRes = await fetch(`${baseUrl}/organization/employees`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeCode: 'EMP-100',
          fullName: 'Alice Cruz',
          email: 'alice@company.ph',
          departmentId: deptId,
          siteId: site.id,
          pbxId: pbx.id,
          extensionNumber: '1001',
        }),
      });
      expect(aliceRes.status).toBe(201);
      const aliceCreated = (await aliceRes.json()) as { id: number };
      const aliceId = aliceCreated.id;

      // Before 3400 is associated:
      // - GET /calls shows resolved_extension '3400' and employee_name null for call3400OutId & call3400TodayId
      // - Internal call shows calling_employee_name 'Alice Cruz', called_employee_name null
      // - Unknown Extensions has records for 3400 (including on the internal call 1001 -> 3400!)
      const callsBefore = (await (await fetch(`${baseUrl}/calls`, { headers })).json()) as {
        items: Array<{
          id: number;
          resolved_extension: string | null;
          employee_name: string | null;
          calling_employee_name: string | null;
          called_employee_name: string | null;
        }>;
      };
      const outBefore = callsBefore.items.find((c) => c.id === call3400OutId);
      expect(outBefore?.resolved_extension).toBe('3400');
      expect(outBefore?.employee_name).toBeNull();
      expect(callsBefore.items.find((c) => c.id === call3400TodayId)?.employee_name).toBeNull();

      const intBefore = callsBefore.items.find((c) => c.id === callInternalId);
      expect(intBefore?.calling_employee_name).toBe('Alice Cruz');
      expect(intBefore?.called_employee_name).toBeNull();

      const unkBefore = (await (
        await fetch(`${baseUrl}/calls/exceptions?view=unknown_extensions`, { headers })
      ).json()) as {
        summaryByExtension: Array<{ extensionNumber: string; exceptionCode: string; callCount: number }>;
        items: Array<{ id: number; resolved_extension: string }>;
      };
      expect(unkBefore.summaryByExtension.some((u) => u.extensionNumber === '3400' && u.callCount === 3)).toBe(true);
      expect(unkBefore.items.some((i) => i.id === call3400OutId && i.resolved_extension === '3400')).toBe(true);
      expect(unkBefore.items.some((i) => i.id === call3400TodayId && i.resolved_extension === '3400')).toBe(true);
      expect(unkBefore.items.some((i) => i.id === callInternalId && i.resolved_extension === '3400')).toBe(true);

      // Rename Alice Cruz -> Alice Reyes and verify sync across Extension label, Calls, Dashboard, and Reports
      const orgBeforeAliceRename = (await (await fetch(`${baseUrl}/organization`, { headers })).json()) as {
        extensions: Array<{ id: number; extension_number: string; label: string | null; assigned_employee: string | null }>;
      };
      expect(orgBeforeAliceRename.extensions.find((x) => x.extension_number === '1001')).toMatchObject({
        label: 'Alice Cruz',
        assigned_employee: 'Alice Cruz',
      });

      const renameAliceRes = await fetch(`${baseUrl}/organization/employees/${aliceId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          employeeCode: 'EMP-100',
          fullName: 'Alice Reyes',
          email: 'alice@company.ph',
          departmentId: deptId,
          siteId: site.id,
          pbxId: pbx.id,
          extensionNumber: '1001',
        }),
      });
      expect(renameAliceRes.status).toBe(200);

      const orgAfterAliceRename = (await (await fetch(`${baseUrl}/organization`, { headers })).json()) as {
        extensions: Array<{ id: number; extension_number: string; label: string | null; assigned_employee: string | null }>;
      };
      expect(orgAfterAliceRename.extensions.find((x) => x.extension_number === '1001')).toMatchObject({
        label: 'Alice Reyes',
        assigned_employee: 'Alice Reyes',
      });

      const aliceCallsAfterRename = (await (
        await fetch(`${baseUrl}/calls?employeeId=${aliceId}`, { headers })
      ).json()) as {
        items: Array<{ id: number; employee_name: string | null; calling_employee_name: string | null }>;
      };
      expect(aliceCallsAfterRename.items.find((c) => c.id === callInternalId)).toMatchObject({
        employee_name: 'Alice Reyes',
        calling_employee_name: 'Alice Reyes',
      });
      expect(aliceCallsAfterRename.items.find((c) => c.id === call1001YesterdayId)).toMatchObject({
        employee_name: 'Alice Reyes',
      });

      const aliceCallDetail = (await (await fetch(`${baseUrl}/calls/${callInternalId}`, { headers })).json()) as {
        call: { employee_name: string | null; calling_employee_name: string | null };
      };
      expect(aliceCallDetail.call).toMatchObject({
        employee_name: 'Alice Reyes',
        calling_employee_name: 'Alice Reyes',
      });

      const dashAfterAliceRename = (await (
        await fetch(`${baseUrl}/dashboard/summary?startDate=${yesterday}&endDate=${today}`, { headers })
      ).json()) as {
        topExtensions: Array<{ extension: string; employeeName: string }>;
      };
      expect(dashAfterAliceRename.topExtensions.find((x) => x.extension === '1001')?.employeeName).toBe('Alice Reyes');

      const reportAfterRename = buildReportDataset('extension_call_detail', { groupBy: 'call' });
      const extColIdx = reportAfterRename.columns.indexOf('Extension');
      expect(extColIdx).toBeGreaterThanOrEqual(0);
      expect(reportAfterRename.rows.some((row) => row[extColIdx] === 'Alice Reyes (1001)')).toBe(true);
      expect(reportAfterRename.rows.some((row) => String(row[extColIdx]).includes(' - '))).toBe(false);

      const reportByEmp = (await (
        await fetch(`${baseUrl}/reports/preview`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            reportType: 'detailed_calls',
            groupBy: 'emp',
            startDate: yesterday,
            endDate: today,
          }),
        })
      ).json()) as {
        rows: Array<Array<string | number>>;
      };
      expect(reportByEmp.rows.some((r) => r[0] === 'Alice Reyes')).toBe(true);
      expect(reportByEmp.rows.some((r) => r[0] === 'Alice Cruz')).toBe(false);

      // Reassign ext 1001 to Bob Tan effective today, then rename Alice Reyes -> Alice Santos:
      // - Ext 1001 label & assigned_employee should become Bob Tan
      // - Past Holder History (previous_employee) on 1001 & yesterday's call should update to Alice Santos
      // - Ext 1001's current label must stay Bob Tan
      const bobRes = await fetch(`${baseUrl}/organization/employees`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeCode: 'EMP-101',
          fullName: 'Bob Tan',
          email: 'bob@company.ph',
          departmentId: deptId,
          siteId: site.id,
          pbxId: pbx.id,
          extensionNumber: '1001',
          effectiveFrom: today,
        }),
      });
      expect(bobRes.status).toBe(201);

      const renameAlicePastRes = await fetch(`${baseUrl}/organization/employees/${aliceId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          employeeCode: 'EMP-100',
          fullName: 'Alice Santos',
          email: 'alice@company.ph',
          departmentId: deptId,
          siteId: site.id,
        }),
      });
      expect(renameAlicePastRes.status).toBe(200);

      const orgAfterPastRename = (await (await fetch(`${baseUrl}/organization`, { headers })).json()) as {
        extensions: Array<{
          extension_number: string;
          label: string | null;
          assigned_employee: string | null;
          previous_employee: string | null;
        }>;
      };
      expect(orgAfterPastRename.extensions.find((x) => x.extension_number === '1001')).toMatchObject({
        label: 'Bob Tan',
        assigned_employee: 'Bob Tan',
        previous_employee: 'Alice Santos',
      });

      const callsAfterPastRename = (await (await fetch(`${baseUrl}/calls`, { headers })).json()) as {
        items: Array<{ id: number; employee_name: string | null; calling_employee_name: string | null }>;
      };
      expect(callsAfterPastRename.items.find((c) => c.id === call1001YesterdayId)?.employee_name).toBe('Alice Santos');
      expect(callsAfterPastRename.items.find((c) => c.id === callInternalId)).toMatchObject({
        employee_name: 'Bob Tan',
        calling_employee_name: 'Bob Tan',
      });

      // Create standalone extension 3400 (still unassigned) -> still in Unknown Extensions (unassigned_on_date)
      const ext3400Res = await fetch(`${baseUrl}/organization/extensions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ pbxId: pbx.id, extensionNumber: '3400', label: 'Lobby Desk', extensionType: 'station' }),
      });
      expect(ext3400Res.status).toBe(201);
      const { id: ext3400Id } = (await ext3400Res.json()) as { id: number };

      const unkStillUnassigned = (await (
        await fetch(`${baseUrl}/calls/exceptions?view=unknown_extensions`, { headers })
      ).json()) as {
        summaryByExtension: Array<{ extensionNumber: string; exceptionCode: string }>;
      };
      expect(
        unkStillUnassigned.summaryByExtension.some(
          (u) => u.extensionNumber === '3400' && u.exceptionCode === 'unassigned_on_date'
        )
      ).toBe(true);

      // Create Receptionist (without ext first)
      const recRes = await fetch(`${baseUrl}/organization/employees`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeCode: 'EMP-340',
          fullName: 'Receptionist',
          email: '',
          departmentId: deptId,
          siteId: site.id,
        }),
      });
      expect(recRes.status).toBe(201);
      const { id: recId } = (await recRes.json()) as { id: number };

      // Non-admin RBAC enforcement on PUT/DELETE employees & extensions
      const viewerPutEmp = await fetch(`${baseUrl}/organization/employees/${recId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeCode: 'EMP-340',
          fullName: 'Unauthorized Edit',
          email: '',
          departmentId: deptId,
          siteId: site.id,
        }),
      });
      expect(viewerPutEmp.status).toBe(403);

      const viewerPutExt = await fetch(`${baseUrl}/organization/extensions/${ext3400Id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pbxId: pbx.id,
          extensionNumber: '3400',
          label: 'Lobby',
          extensionType: 'station',
        }),
      });
      expect(viewerPutExt.status).toBe(403);

      // Edit extension 3400 via PUT to associate it with Receptionist
      const putExtRes = await fetch(`${baseUrl}/organization/extensions/${ext3400Id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          pbxId: pbx.id,
          extensionNumber: '3400',
          label: 'Main Reception Desk',
          extensionType: 'station',
          employeeId: recId,
        }),
      });
      expect(putExtRes.status).toBe(200);

      // Verify Call Records now associate 3400 with Receptionist (even yesterday's call!) & Unknown Extensions clears 3400
      const callsAssigned = (await (
        await fetch(`${baseUrl}/calls?search=Receptionist&searchField=emp`, { headers })
      ).json()) as {
        items: Array<{
          id: number;
          resolved_extension: string | null;
          employee_name: string | null;
          called_employee_name: string | null;
        }>;
      };
      const outAssigned = callsAssigned.items.find((c) => c.id === call3400OutId);
      expect(outAssigned?.employee_name).toBe('Receptionist');
      expect(outAssigned?.resolved_extension).toBe('3400');
      expect(callsAssigned.items.find((c) => c.id === call3400TodayId)?.employee_name).toBe('Receptionist');

      const allCallsNow = (await (await fetch(`${baseUrl}/calls`, { headers })).json()) as {
        items: Array<{ id: number; called_employee_name: string | null }>;
      };
      expect(allCallsNow.items.find((c) => c.id === callInternalId)?.called_employee_name).toBe('Receptionist');

      const unkAfterAssign = (await (
        await fetch(`${baseUrl}/calls/exceptions?view=unknown_extensions`, { headers })
      ).json()) as {
        summaryByExtension: Array<{ extensionNumber: string }>;
      };
      expect(unkAfterAssign.summaryByExtension.some((u) => u.extensionNumber === '3400')).toBe(false);

      // Edit Employee Receptionist -> Front Desk Receptionist via PUT /organization/employees/:id
      const dupEmpPut = await fetch(`${baseUrl}/organization/employees/${recId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          employeeCode: 'EMP-100',
          fullName: 'Duplicate Code Fail',
          email: '',
          departmentId: deptId,
          siteId: site.id,
        }),
      });
      expect(dupEmpPut.status).toBe(409);

      const putEmpRes = await fetch(`${baseUrl}/organization/employees/${recId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          employeeCode: 'EMP-340',
          fullName: 'Front Desk Receptionist',
          email: 'reception@company.ph',
          departmentId: deptId,
          siteId: site.id,
          pbxId: pbx.id,
          extensionNumber: '3400',
        }),
      });
      expect(putEmpRes.status).toBe(200);

      const orgAfterEmpEdit = (await (await fetch(`${baseUrl}/organization`, { headers })).json()) as {
        employees: Array<{ id: number; full_name: string; active_extension: string | null }>;
        extensions: Array<{ extension_number: string; label: string | null; assigned_employee: string | null }>;
      };
      expect(orgAfterEmpEdit.employees.find((e) => e.id === recId)).toMatchObject({
        full_name: 'Front Desk Receptionist',
        active_extension: '3400',
      });
      expect(orgAfterEmpEdit.extensions.find((x) => x.extension_number === '3400')).toMatchObject({
        label: 'Main Reception Desk',
        assigned_employee: 'Front Desk Receptionist',
      });

      const callDetailAfterEdit = (await (await fetch(`${baseUrl}/calls/${call3400OutId}`, { headers })).json()) as {
        call: { employee_name: string | null; resolved_extension: string | null };
      };
      expect(callDetailAfterEdit.call.employee_name).toBe('Front Desk Receptionist');
      expect(callDetailAfterEdit.call.resolved_extension).toBe('3400');

      // Same-day unassign MUST clear today's call associations & put 3400 back into Unknown Extensions!
      const unassignRes = await fetch(`${baseUrl}/organization/extensions/${ext3400Id}/unassign`, {
        method: 'POST',
        headers,
      });
      expect(unassignRes.status).toBe(200);

      const callsAfterUnassign = (await (await fetch(`${baseUrl}/calls`, { headers })).json()) as {
        items: Array<{ id: number; employee_name: string | null; called_employee_name: string | null }>;
      };
      expect(callsAfterUnassign.items.find((c) => c.id === call3400TodayId)?.employee_name).toBeNull();
      expect(callsAfterUnassign.items.find((c) => c.id === callInternalId)?.called_employee_name).toBeNull();

      const unkAfterUnassign = (await (
        await fetch(`${baseUrl}/calls/exceptions?view=unknown_extensions`, { headers })
      ).json()) as {
        summaryByExtension: Array<{ extensionNumber: string; callCount: number }>;
      };
      expect(unkAfterUnassign.summaryByExtension.some((u) => u.extensionNumber === '3400' && u.callCount === 2)).toBe(true);

      // Delete Employee & Delete Extension succeed cleanly and clear even historical calls
      const delEmpRes = await fetch(`${baseUrl}/organization/employees/${recId}`, {
        method: 'DELETE',
        headers,
      });
      expect(delEmpRes.status).toBe(200);

      const callsAfterDeleteEmp = (await (await fetch(`${baseUrl}/calls`, { headers })).json()) as {
        items: Array<{ id: number; employee_name: string | null }>;
      };
      expect(callsAfterDeleteEmp.items.find((c) => c.id === call3400OutId)?.employee_name).toBeNull();

      const delExtRes = await fetch(`${baseUrl}/organization/extensions/${ext3400Id}`, {
        method: 'DELETE',
        headers,
      });
      expect(delExtRes.status).toBe(200);

      const orgFinal = (await (await fetch(`${baseUrl}/organization`, { headers })).json()) as {
        employees: Array<{ id: number }>;
        extensions: Array<{ id: number }>;
      };
      expect(orgFinal.employees.some((e) => e.id === recId)).toBe(false);
      expect(orgFinal.extensions.some((x) => x.id === ext3400Id)).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('formats employee name and extension number consistently with parentheses', () => {
    expect(formatEmployeeExtension('Rafael Santos', '2004')).toBe('Rafael Santos (2004)');
    expect(formatEmployeeExtension(null, '3400')).toBe('3400');
    expect(formatEmployeeExtension('Rafael Santos', null)).toBe('Rafael Santos');
    expect(formatEmployeeExtension(null, null, 'Site A')).toBe('Site A');

    expect(formatPartyWithEmployee('2004', 'Rafael Santos')).toBe('Rafael Santos (2004)');
    expect(formatPartyWithEmployee('09171234567', null)).toBe('09171234567');
    expect(formatPartyWithEmployee(null, 'Rafael Santos')).toBe('—');
  });
});
