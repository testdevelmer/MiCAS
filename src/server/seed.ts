import { db } from './db.ts';
import { DEFAULT_PH_AREA_CODES } from './smdr/classifier.ts';
import { SMDR_PROFILES, RECOMMENDED_MIVB_SMDR_OPTIONS } from './smdr/profiles.ts';

// Startup always initializes an empty organization, regardless of the launch environment.
export function seedInitialData(): void {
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
      .run('', 'PHP', 'Asia/Manila', 0);
    const enterpriseId = Number(entRes.lastInsertRowid);

    const siteManilaId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, home_area_code, timezone) VALUES (?, ?, 'MNL-HQ', '02', 'Asia/Manila')")
        .run(enterpriseId, '').lastInsertRowid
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
        'MiVB-HQ Primary',
        '192.168.10.10',
        1752,
        0,
        standardPlanId,
        smdrOpts
      );

    // Billing Periods
    const now = new Date();
    const currentCode = now.toISOString().slice(0, 7);
    const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    db.prepare("INSERT OR IGNORE INTO billing_periods (period_code, start_date, end_date, status) VALUES (?, ?, ?, 'open')").run(
      currentCode,
      `${currentCode}-01`,
      `${currentCode}-${String(lastDay).padStart(2, '0')}`
    );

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
}
