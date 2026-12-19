import { db } from './db.ts';
import { DEFAULT_PH_AREA_CODES } from './smdr/classifier.ts';
import { ingestRawSmdrLine } from './smdr/collector.ts';
import { encodeFixedWidthRecord, RECOMMENDED_MIVB_SMDR_OPTIONS, SMDR_PROFILES } from './smdr/profiles.ts';
import { SIMULATOR_PORT } from './smdr/simulator.ts';

export function seedInitialData(options?: { cleanProduction?: boolean }): void {
  const isProductionClean =
    options?.cleanProduction ?? (process.env.NODE_ENV === 'production' || process.env.SMDR_CLEAN_INSTALL === 'true');

  // Always sync parser_profiles catalog
  const upsertProfile = db.prepare(
    `INSERT OR REPLACE INTO parser_profiles (code, name, record_length, description, config_requirements, fields_json)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const p of Object.values(SMDR_PROFILES)) {
    upsertProfile.run(
      p.code,
      p.name,
      p.recordLength,
      p.description,
      p.configRequirements,
      JSON.stringify(p.fields)
    );
  }

  // Always sync complete Philippine NTC area codes (for fresh and existing databases)
  const syncAreaCode = db.prepare(
    `INSERT OR IGNORE INTO area_codes (country, country_code, area_code, area_name, region, subscriber_length, verified, source_reference, status)
     VALUES ('Philippines', ?, ?, ?, ?, ?, 1, 'NTC Numbering Plan', ?)`
  );
  db.transaction(() => {
    for (const a of DEFAULT_PH_AREA_CODES) {
      syncAreaCode.run(a.countryCode, a.areaCode, a.areaName, a.region ?? a.areaName, a.subscriberLength, a.status);
    }
  })();

  const enterpriseCount = (db.prepare('SELECT COUNT(*) as c FROM enterprises').get() as { c: number }).c;
  if (enterpriseCount > 0) return;

  db.transaction(() => {
    const entRes = db
      .prepare('INSERT INTO enterprises (name, currency, timezone, commissioned) VALUES (?, ?, ?, ?)')
      .run(isProductionClean ? '' : 'Nexus Metro Holdings Corp.', 'PHP', 'Asia/Manila', isProductionClean ? 0 : 1);
    const enterpriseId = Number(entRes.lastInsertRowid);

    const siteManilaId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, home_area_code, timezone) VALUES (?, ?, 'MNL-HQ', '02', 'Asia/Manila')")
        .run(enterpriseId, isProductionClean ? '' : 'Manila HQ').lastInsertRowid
    );

    // Carrier-Neutral Tariff Plans & Outbound Rules
    const standardPlanId = Number(
      db
        .prepare(
          "INSERT INTO tariff_plans (name, description, currency, is_default, local_calls_free, tax_percent) VALUES ('Standard Corporate Outbound Plan', 'Carrier-neutral outbound rate plan for Long Distance (NDD), Mobile, International (IDD), and optional Local calls', 'PHP', 1, 1, 12)"
        )
        .run().lastInsertRowid
    );
    const regionalPlanId = Number(
      db
        .prepare(
          "INSERT INTO tariff_plans (name, description, currency, is_default, local_calls_free, tax_percent) VALUES ('Regional Branch Outbound Plan', 'Secondary outbound tariff plan for NDD, Mobile, IDD, and optional Local calls', 'PHP', 0, 1, 12)"
        )
        .run().lastInsertRowid
    );

    const standardRvId = Number(
      db.prepare("INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, is_active) VALUES (?, '2026 Enterprise Tariff v1', '2026-01-01', 1)").run(standardPlanId).lastInsertRowid
    );
    const regionalRvId = Number(
      db.prepare("INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, is_active) VALUES (?, '2026 Secondary Outbound Tariff v1', '2026-01-01', 1)").run(regionalPlanId).lastInsertRowid
    );

    const insertPattern = db.prepare(
      `INSERT INTO digit_patterns (
        rate_version_id, rate_name, call_type, pattern, priority,
        initial_charge_centavos, initial_interval_sec, subsequent_charge_centavos, subsequent_interval_sec,
        subscriber_markup_pct, min_duration_sec, connection_fee_centavos, rounding_mode, time_band, tax_percent, enabled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );

    // Standard Corporate Plan Rules (values in centavos: 500 = ₱5.00; Local free by default via local_calls_free=1)
    insertPattern.run(standardRvId, 'Local Landline (Optional)', 'LOCAL', '*', 10, 200, 180, 100, 60, 15, 0, 0, 'ceil', 'all', 12);
    insertPattern.run(standardRvId, 'Domestic Long Distance (NDD)', 'NDD', '^0[2-8]', 20, 500, 60, 500, 60, 15, 0, 0, 'ceil', 'all', 12);
    insertPattern.run(standardRvId, 'Philippine Mobile Outbound', 'MOBILE', '^09', 30, 650, 60, 650, 60, 20, 0, 0, 'ceil', 'all', 12);
    insertPattern.run(standardRvId, 'IDD North America (001)', 'IDD', '^001', 40, 1800, 60, 1800, 60, 20, 0, 0, 'ceil', 'all', 12);
    insertPattern.run(standardRvId, 'IDD Asia-Pacific / Rest of World', 'IDD', '^00', 35, 2200, 60, 2200, 60, 20, 0, 0, 'ceil', 'all', 12);

    // Secondary Plan Rules
    insertPattern.run(regionalRvId, 'Secondary Local Landline (Optional)', 'LOCAL', '*', 10, 180, 180, 90, 60, 15, 0, 0, 'ceil', 'all', 12);
    insertPattern.run(regionalRvId, 'Secondary NDD Landline', 'NDD', '^0[2-8]', 20, 450, 60, 450, 60, 15, 0, 0, 'ceil', 'all', 12);
    insertPattern.run(regionalRvId, 'Secondary Mobile Outbound', 'MOBILE', '^09', 30, 550, 60, 550, 60, 18, 0, 0, 'ceil', 'all', 12);
    insertPattern.run(regionalRvId, 'Secondary IDD Standard', 'IDD', '^00', 35, 2000, 60, 2000, 60, 20, 0, 0, 'ceil', 'all', 12);

    // Primary HQ PBX Controller
    const smdrOpts = JSON.stringify(RECOMMENDED_MIVB_SMDR_OPTIONS);
    const pbxHqId = Number(
      db
        .prepare(
          `INSERT INTO pbx_systems (
            site_id, name, ip_address, smdr_port, system_id, software_version, parser_profile,
            connection_mode, collection_enabled, home_area_code, trunk_access_code, digit_input_mode,
            default_tariff_plan_id, status, smdr_options_json
          ) VALUES (?, ?, ?, ?, '001', '10.6', 'auto', 'tcp_client', ?, '02', '9', 'smdr', ?, 'disconnected', ?)`
        )
        .run(
          siteManilaId,
          isProductionClean ? 'MiVB-HQ Primary' : 'MiVB-HQ (Live Simulator)',
          isProductionClean ? '192.168.10.10' : '127.0.0.1',
          isProductionClean ? 1752 : SIMULATOR_PORT,
          isProductionClean ? 0 : 1,
          standardPlanId,
          smdrOpts
        ).lastInsertRowid
    );

    if (!isProductionClean) {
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
        { code: 'EMP-101', name: 'Andrea Bautista', email: 'andrea.bautista@nexusmetro.ph', dept: deptSales, cc: ccSales, site: siteManilaId, pbx: pbxHqId, ext: '2001' },
        { code: 'EMP-102', name: 'Marco Villanueva', email: 'marco.v@nexusmetro.ph', dept: deptIT, cc: ccIT, site: siteManilaId, pbx: pbxHqId, ext: '2002' },
        { code: 'EMP-103', name: 'Clarissa Mendoza', email: 'clarissa.m@nexusmetro.ph', dept: deptSales, cc: ccSales, site: siteManilaId, pbx: pbxHqId, ext: '2003' },
        { code: 'EMP-104', name: 'Rafael Santos', email: 'rafael.s@nexusmetro.ph', dept: deptFinance, cc: ccFin, site: siteManilaId, pbx: pbxHqId, ext: '2004' },
        { code: 'EMP-105', name: 'Gabriel Lim', email: 'gabriel.l@nexusmetro.ph', dept: deptSales, cc: ccSales, site: siteManilaId, pbx: pbxHqId, ext: '2005' },
        { code: 'EMP-106', name: 'Patricia Navarro', email: 'patricia.n@nexusmetro.ph', dept: deptIT, cc: ccIT, site: siteManilaId, pbx: pbxHqId, ext: '2006' },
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
      db.prepare("INSERT INTO report_schedules (name, report_type, frequency, format, recipients, enabled) VALUES ('Daily Executive Call Accounting', 'department_summary', 'daily', 'pdf', 'finance@nexusmetro.ph', 1)").run();
      db.prepare("INSERT INTO report_schedules (name, report_type, frequency, format, recipients, enabled) VALUES ('Weekly Toll Fraud & Unrated Audit', 'unrated_calls', 'weekly', 'xlsx', 'it-voice@nexusmetro.ph', 1)").run();
    }

    // Philippine NTC Area Codes (synced above)
    const insertArea = db.prepare(
      "INSERT OR IGNORE INTO area_codes (country, country_code, area_code, area_name, region, subscriber_length, verified, source_reference, status) VALUES ('Philippines', ?, ?, ?, ?, ?, 1, 'NTC Numbering Plan', ?)"
    );
    for (const a of DEFAULT_PH_AREA_CODES) {
      insertArea.run(a.countryCode, a.areaCode, a.areaName, a.region ?? a.areaName, a.subscriberLength, a.status);
    }

    // Billing Periods
    const now = new Date();
    const currentCode = now.toISOString().slice(0, 7);
    const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    if (isProductionClean) {
      db.prepare("INSERT OR IGNORE INTO billing_periods (period_code, start_date, end_date, status) VALUES (?, ?, ?, 'open')").run(
        currentCode,
        `${currentCode}-01`,
        `${currentCode}-${String(lastDay).padStart(2, '0')}`
      );
    } else {
      db.prepare("INSERT INTO billing_periods (period_code, start_date, end_date, status, locked_at, locked_by) VALUES ('2026-11', '2026-11-01', '2026-11-30', 'locked', '2026-12-01T08:00:00Z', 'system')").run();
      db.prepare("INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2026-12', '2026-12-01', '2026-12-31', 'open')").run();
    }

    // Alert Rules
    db.prepare("INSERT OR IGNORE INTO alert_rules (name, rule_type, threshold_value, severity, enabled, description) VALUES ('High-cost call', 'high_cost_centavos', 15000, 'warning', 1, 'Outbound or billed calls costing at least this amount.')").run();
    db.prepare("INSERT OR IGNORE INTO alert_rules (name, rule_type, threshold_value, severity, enabled, description) VALUES ('Excessive duration', 'long_duration_sec', 900, 'warning', 1, 'Calls connected for at least this many minutes.')").run();
    db.prepare("INSERT OR IGNORE INTO alert_rules (name, rule_type, threshold_value, severity, enabled, description) VALUES ('International IDD call', 'idd_call', 1, 'info', 1, 'Outbound international direct-dialed calls.')").run();
    db.prepare("INSERT OR IGNORE INTO alert_rules (name, rule_type, threshold_value, severity, enabled, description) VALUES ('Outside business hours', 'after_hours', 1, 'warning', 1, 'Outbound calls before 07:00, after 20:00, or on weekends.')").run();
    db.prepare("INSERT OR IGNORE INTO alert_rules (name, rule_type, threshold_value, severity, enabled, description) VALUES ('Repeated destination', 'repeated_destination', 3, 'warning', 1, 'Same external number called at least this many times.')").run();
    db.prepare("INSERT OR IGNORE INTO alert_rules (name, rule_type, threshold_value, severity, enabled, description) VALUES ('Department spending limit', 'dept_spend_limit', 20000, 'warning', 1, 'Billed price per department against the configured spending limit.')").run();

    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('single_hq_topology_migrated', '1')").run();
    db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('ui_design_style', 'glass')").run();
    db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('ui_color_mode', 'light')").run();
    db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('ui_glass_blur', '20')").run();
    db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('ui_glass_tint', '78')").run();
    db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('ui_accent_hue', 'burgundy')").run();
    db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('ui_phone_sound_enabled', '1')").run();
  })();

  if (isProductionClean) return;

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
      sourceFile: 'initial_mivb_capture.smdr',
      sourceChecksum: `seed_${item.pbxId}`,
    });
  }
}
