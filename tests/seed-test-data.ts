import { db } from '../src/server/db.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { ingestRawSmdrLine } from '../src/server/smdr/collector.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';
import { SIMULATOR_PORT } from '../src/server/smdr/simulator.ts';

// Explicitly populate a new, isolated test database. Never modify an existing directory.
export function seedTestData(): void {
  if (db.prepare('SELECT 1 FROM enterprises LIMIT 1').get()) return;
  db.transaction(() => {
    seedInitialData();
    const siteManilaId = 1;
    const pbxHqId = 1;
    const standardPlanId = 1;
    const regionalPlanId = 2;
    db.prepare("UPDATE enterprises SET name = 'Sample Enterprise', commissioned = 1 WHERE id = 1").run();
    db.prepare("UPDATE sites SET name = 'Manila HQ' WHERE id = ?").run(siteManilaId);
    db.prepare(`UPDATE pbx_systems SET name = 'MiVB-HQ (Live Simulator)', ip_address = '127.0.0.1',
      smdr_port = ?, collection_enabled = 1 WHERE id = ?`).run(SIMULATOR_PORT, pbxHqId);

    const deptIT = Number(
      db.prepare("INSERT INTO departments (site_id, name, division, manager_name) VALUES (?, 'IT Infrastructure', 'Technology', 'Marco Villanueva')").run(siteManilaId).lastInsertRowid
    );
    const deptSales = Number(
      db.prepare("INSERT INTO departments (site_id, name, division, manager_name) VALUES (?, 'Enterprise Sales', 'Commercial', 'Clarissa Mendoza')").run(siteManilaId).lastInsertRowid
    );
    const deptFinance = Number(
      db.prepare("INSERT INTO departments (site_id, name, division, manager_name) VALUES (?, 'Finance & Accounting', 'Corporate', 'Rafael Santos')").run(siteManilaId).lastInsertRowid
    );

    const ccIT = Number(db.prepare("INSERT INTO cost_centers (code, name, department_id) VALUES ('CC-100-IT', 'IT & Network Ops', ?)").run(deptIT).lastInsertRowid);
    const ccSales = Number(db.prepare("INSERT INTO cost_centers (code, name, department_id) VALUES ('CC-200-SLS', 'Enterprise Sales', ?)").run(deptSales).lastInsertRowid);
    const ccFin = Number(db.prepare("INSERT INTO cost_centers (code, name, department_id) VALUES ('CC-300-FIN', 'Corporate Finance', ?)").run(deptFinance).lastInsertRowid);

    // Trunk Groups & Trunks (Carrier-Neutral)
    const tgPrimary = Number(
      db
        .prepare(
          "INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, tariff_plan_id, sip_host, pilot_did, channel_count, transport, notes) VALUES (?, 'TG1', 'Primary Public SIP Trunk', 'public', ?, '10.20.1.10:5060', '0288102000', 30, 'UDP', 'Primary outbound & inbound SIP SBC route')"
        )
        .run(pbxHqId, standardPlanId).lastInsertRowid
    );
    const tgSecondary = Number(
      db
        .prepare(
          "INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, tariff_plan_id, sip_host, pilot_did, channel_count, transport, notes) VALUES (?, 'TG2', 'Secondary Public Breakout', 'public', ?, '10.20.2.10:5061', '0288103000', 15, 'TLS', 'Mobile & secondary overflow SIP trunk')"
        )
        .run(pbxHqId, regionalPlanId).lastInsertRowid
    );
    const tgTie = Number(
      db
        .prepare(
          "INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, tariff_plan_id, sip_host, pilot_did, channel_count, transport, notes) VALUES (?, 'TG9', 'Inter-Office SIP Tie Trunk', 'private', NULL, '10.30.0.5:5060', '', 16, 'TCP', 'Private inter-PBX internal SIP tie trunk')"
        )
        .run(pbxHqId).lastInsertRowid
    );

    db.prepare("INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier, description) VALUES (?, ?, 'T001', 'Public SIP Channel 1')").run(pbxHqId, tgPrimary);
    db.prepare("INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier, description) VALUES (?, ?, 'T002', 'Public SIP Channel 2')").run(pbxHqId, tgPrimary);
    db.prepare("INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier, description) VALUES (?, ?, 'T003', 'Secondary Public PRI')").run(pbxHqId, tgSecondary);
    db.prepare("INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier, description) VALUES (?, ?, 'X010', 'Inter-PBX Tie Trunk')").run(pbxHqId, tgTie);

    // Employees & Extensions
    const employeesData = [
      { code: 'EMP-101', name: 'Andrea Bautista', email: 'andrea.bautista@example.invalid', dept: deptSales, cc: ccSales, site: siteManilaId, pbx: pbxHqId, ext: '2001' },
      { code: 'EMP-102', name: 'Marco Villanueva', email: 'marco.v@example.invalid', dept: deptIT, cc: ccIT, site: siteManilaId, pbx: pbxHqId, ext: '2002' },
      { code: 'EMP-103', name: 'Clarissa Mendoza', email: 'clarissa.m@example.invalid', dept: deptSales, cc: ccSales, site: siteManilaId, pbx: pbxHqId, ext: '2003' },
      { code: 'EMP-104', name: 'Rafael Santos', email: 'rafael.s@example.invalid', dept: deptFinance, cc: ccFin, site: siteManilaId, pbx: pbxHqId, ext: '2004' },
      { code: 'EMP-105', name: 'Gabriel Lim', email: 'gabriel.l@example.invalid', dept: deptSales, cc: ccSales, site: siteManilaId, pbx: pbxHqId, ext: '2005' },
      { code: 'EMP-106', name: 'Patricia Navarro', email: 'patricia.n@example.invalid', dept: deptIT, cc: ccIT, site: siteManilaId, pbx: pbxHqId, ext: '2006' },
    ];

    for (const e of employeesData) {
      const empId = Number(
        db
          .prepare('INSERT INTO employees (employee_code, full_name, email, department_id, cost_center_id, site_id) VALUES (?, ?, ?, ?, ?, ?)')
          .run(e.code, e.name, e.email, e.dept, e.cc, e.site).lastInsertRowid
      );
      const extId = Number(
        db
          .prepare("INSERT INTO extensions (pbx_id, extension_number, label, extension_type) VALUES (?, ?, ?, 'station')")
          .run(e.pbx, e.ext, e.name).lastInsertRowid
      );
      db.prepare("INSERT INTO extension_assignments (extension_id, employee_id, effective_from) VALUES (?, ?, '2026-01-01')").run(extId, empId);
    }

    // Account Codes
    db.prepare("INSERT INTO account_codes (code, description, cost_center_id, billable) VALUES ('1001', 'Client Advisory Engagement', ?, 1)").run(ccSales);
    db.prepare("INSERT INTO account_codes (code, description, cost_center_id, billable) VALUES ('2001', 'Cloud Migration Project', ?, 1)").run(ccIT);
    db.prepare("INSERT INTO account_codes (code, description, cost_center_id, billable) VALUES ('3001', 'Audit & Tax Compliance', ?, 1)").run(ccFin);

    // Report Schedules
    db.prepare("INSERT INTO report_schedules (name, report_type, frequency, format, recipients, enabled) VALUES ('Daily Executive Call Accounting', 'department_summary', 'daily', 'pdf', 'finance@example.invalid', 1)").run();
    db.prepare("INSERT INTO report_schedules (name, report_type, frequency, format, recipients, enabled) VALUES ('Weekly Toll Fraud & Unrated Audit', 'unrated_calls', 'weekly', 'xlsx', 'it-voice@example.invalid', 1)").run();

    db.prepare(`UPDATE billing_periods SET period_code='2026-11', start_date='2026-11-01', end_date='2026-11-30',
      status='locked', locked_at='2026-12-01T08:00:00Z', locked_by='system' WHERE id=1`).run();
    db.prepare("INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2026-12', '2026-12-01', '2026-12-31', 'open')").run();
  })();

  // Seed authentic fixed-width SMDR records through the real ingestion pipeline (never mocked summary rows!)
  const seedCalls: Array<{ pbxId: number; raw: string }> = [
    // Manila HQ Level 2 (207 chars) calls across Local, NDD, Mobile, IDD, Inbound, Internal, Transfer
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '08:42:11', duration: '00:03:25', calling_party: '2001',
        time_to_answer: '0004', called_party: 'T003', completion_status: 'A', dialed_digits: '09989448018',
        account_code: '1001', system_id: '001', ani: '0288102001', call_identifier: 'M0000101', call_sequence_id: '1', network_oli: '0001',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '09:15:22', duration: '00:06:18', calling_party: '2003',
        time_to_answer: '0003', called_party: 'T001', completion_status: 'A', dialed_digits: '0321234567',
        account_code: '1001', system_id: '001', ani: '0288102003', call_identifier: 'M0000102', call_sequence_id: '1', network_oli: '0001',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '09:44:05', duration: '00:02:10', calling_party: '2004',
        time_to_answer: '0002', called_party: 'T002', completion_status: 'A', dialed_digits: '0284226888',
        account_code: '3001', system_id: '001', ani: '0288102004', call_identifier: 'M0000103', call_sequence_id: '1', network_oli: '0001',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        long_call_flag: '%', date: '12/05', start_time: '10:12:40', duration: '00:11:30', calling_party: '2005',
        time_to_answer: '0005', called_party: 'T001', completion_status: 'A', dialed_digits: '0012121234567',
        account_code: '1001', system_id: '001', ani: '0288102005', call_identifier: 'M0000104', call_sequence_id: '1', network_oli: '0001',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '10:35:00', duration: '00:00:34', calling_party: 'T001',
        time_to_answer: '0003', called_party: '2001', completion_status: 'A', transfer_flag: 'T', third_party: '2003',
        system_id: '001', ani: '09171234567', dnis: '88102000', call_identifier: 'M0000105', call_sequence_id: '1', associated_call_id: 'M0000105',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '10:35:34', duration: '00:04:48', calling_party: '2001',
        time_to_answer: '0002', called_party: '2003', completion_status: 'A', transfer_flag: 'T', third_party: 'T001',
        system_id: '001', ani: '09171234567', dnis: '88102000', call_identifier: 'M0000106', call_sequence_id: '2', associated_call_id: 'M0000105',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '11:02:19', duration: '00:01:45', calling_party: '2002',
        time_to_answer: '0001', called_party: '2006', completion_status: 'A',
        system_id: '001', call_identifier: 'M0000107', call_sequence_id: '1',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '11:25:09', duration: '00:00:00', calling_party: '2006',
        time_to_answer: '****', called_party: 'T001', completion_status: 'U', dialed_digits: '09178889900',
        system_id: '001', call_identifier: 'M0000108', call_sequence_id: '1',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '13:10:42', duration: '00:05:12', calling_party: '2003',
        time_to_answer: '0004', called_party: 'T003', completion_status: 'A', dialed_digits: '09175559921',
        account_code: '1001', system_id: '001', ani: '0288102003', call_identifier: 'M0000109', call_sequence_id: '1',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '14:18:30', duration: '00:03:05', calling_party: '2002',
        time_to_answer: '0002', called_party: 'X010', completion_status: 'A', dialed_digits: '2008',
        account_code: '2001', system_id: '001', call_identifier: 'M0000110', call_sequence_id: '1',
      }),
    },
    {
      pbxId: 1,
      raw: encodeFixedWidthRecord('level2_207', {
        date: '12/05', start_time: '15:05:14', duration: '00:04:19', calling_party: '2004',
        time_to_answer: '0003', called_party: 'T001', completion_status: 'A', dialed_digits: '09991234',
        system_id: '001', call_identifier: 'M0000111', call_sequence_id: '1',
      }),
    },
    // Quarantined sample record (unknown 74-char custom/truncated output for SMDR Inspector troubleshooting demo)
    {
      pbxId: 1,
      raw: ' 12/05 16:02:00 00:01:12 2001 0003 T001 A 09175550100   TRUNCATED_TEST_74',
    },
  ];

  for (const item of seedCalls) {
    ingestRawSmdrLine(item.pbxId, item.raw, 'import', {
      // These yearless December records belong to the seeded December period,
      // even when the suite runs in January or before December 5.
      receivedAt: new Date('2026-12-06T00:00:00Z'),
      importYear: 2026,
      sourceFile: 'initial_mivb_capture.smdr',
      sourceChecksum: `seed_${item.pbxId}`,
    });
  }
}
