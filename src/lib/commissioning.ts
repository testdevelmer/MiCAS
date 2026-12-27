export const WIZARD_STEPS: Array<{ id: string; title: string; detail: string }> = [
  { id: 'site_area', title: 'Configure Enterprise Sites & PH Area Codes', detail: 'Tie every MiVB branch to its official NTC area code (02, 032, 082, etc.).' },
  { id: 'mivb_smdr', title: 'Enable MiVB SMDR TCP Output (Port 1752)', detail: 'Set Extended Level 2 reporting, External Callers, and Account Codes on MiVB.' },
  { id: 'tcp_probe', title: 'Verify Live TCP Connectivity', detail: 'Run Test TCP in PBX Systems and confirm records stream into SMDR Inspector.' },
  { id: 'tariff_assign', title: 'Assign Carrier-Neutral Tariff Plans', detail: 'Verify Local free/billed policy, NDD, Mobile, and IDD rules per controller or trunk.' },
  { id: 'dept_map', title: 'Map Extensions & Department Cost Centers', detail: 'Import employees and assign cost centers for clean monthly chargeback.' },
];

export const ACCEPTANCE_ITEMS: Array<{ id: string; label: string }> = [
  { id: 'acc_parse', label: 'Sample SMDR capture parses with 0 unresolved quarantine records' },
  { id: 'acc_rate', label: 'Simulated 3m NDD/Mobile/IDD call matches carrier invoice to the centavo' },
  { id: 'acc_period', label: 'Open billing period reconciled and verified before month-end lock' },
  { id: 'acc_backup', label: 'Manual SQLite backup snapshot created and verified downloadable' },
  { id: 'acc_systemd', label: 'Systemd service & firewall allowlist documented for on-prem cutover' },
];

export interface CommissioningState {
  wizard: Record<string, boolean>;
  acceptance: Record<string, boolean>;
  updatedAt?: string;
}
