import { isDepartmentScopedRole } from '../lib/permissions.ts';
import {
  ArrowRight,
  Banknote,
  BookOpen,
  Calculator,
  Download,
  FileBarChart2,
  FileText,
  HelpCircle,
  LayoutDashboard,
  Network,
  PhoneCall,
  ScrollText,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { MIVB_SMDR_GOLDEN_RULES } from '../lib/mivbGuidelines.ts';
import type { UserRole } from '../types/smdr.ts';

export type HelpTargetModule =
  | 'dashboard'
  | 'calls'
  | 'accounting'
  | 'tariffs'
  | 'pbx'
  | 'organization'
  | 'reports'
  | 'alerts'
  | 'inspector'
  | 'audit'
  | 'admin';

interface HelpViewProps {
  userRole: UserRole;
  onNavigate: (tab: HelpTargetModule) => void;
}

type HelpSectionId =
  | 'overview'
  | 'modules'
  | 'smdr'
  | 'rating'
  | 'billing'
  | 'rbac'
  | 'ops'
  | 'faq';

interface HelpSectionMeta {
  id: HelpSectionId;
  title: string;
  summary: string;
  keywords: string;
}

const HELP_SECTIONS: HelpSectionMeta[] = [
  {
    id: 'overview',
    title: '01. Getting Started & Architecture',
    summary: 'End-to-end call flow, first-time installation checklist, and workspace navigation.',
    keywords: 'setup install bootstrap pipeline architecture tcp flow onboarding timezone unsaved changes workspace notifications confirmation messages errors retry tabs',
  },
  {
    id: 'modules',
    title: '02. Modules & Workspace Guide',
    summary: 'Detailed walkthrough of every screen, tab, filter, and interactive drawer.',
    keywords: 'dashboard call records export disabled clear scope accounting volume trends hourly extension echarts tariffs refresh tariff plans pbx coverage keyboard organization reports copy csv enable runs retry run alerts inspector 5 mib audit admin unsaved changes discard',
  },
  {
    id: 'smdr',
    title: '03. MiVB SMDR Profiles & Parsing',
    summary: 'All 10 SMDR profiles (90–207 chars), Auto-Detect, and 36-field MiVB SMDR Options Guidelines.',
    keywords:
      'mitel mivb smdr 90 101 112 120 131 139 169 207 auto detect level1 level2 native standard tcp 1752 quarantine pending smdr captures discrepancy audit live verification pause resume 5 mib import transfer correlation options configuration guidelines golden rules meter pulses standardized call id network oli ani dnis mcd report transfers hot desk attendant',
  },
  {
    id: 'rating',
    title: '04. PH Numbering & Tariff Rating',
    summary: 'Philippine NTC area codes, User vs SMDR digit modes, business timezone rating, and VAT formulas.',
    keywords: 'philippines ntc area code 02 032 082 ndd mobile idd toll free private tie trunk markup vat formula rounding timezone enterprise site effective date override refresh tariff plans expectedrevision conflict 409',
  },
  {
    id: 'billing',
    title: '05. Billing Periods, Chargebacks & Alerts',
    summary: 'Open vs locked accounting periods, adjustments, cost centers, and fraud monitoring rules.',
    keywords: 'billing period lock adjustment chargeback cost center account code carrier invoice reconciliation csv rollback variance smtp webhook slack teams delivery retry alert acknowledge all high cost after hours repeated destination spend limit unrated call exception conflict keep my edit use saved value enable runs retry run',
  },
  {
    id: 'rbac',
    title: '06. Roles & Permissions (RBAC)',
    summary: 'Access boundaries across all 8 operator roles, password management, and department isolation.',
    keywords: 'rbac role super administrator system billing department manager supervisor auditor report viewer employee permissions password reset change',
  },
  {
    id: 'ops',
    title: '07. Audit Logs, Backups & Retention',
    summary: 'Peer change tracking, time zone conventions, database snapshots, verified restores, and .json.gz archival.',
    keywords: 'audit logs security configuration other users export csv backup restore checkpoint 50 mib sqlite sqlite3 check on upload archive only exceeds upload limit restore_backup quick_check diagnostics commissioning checklist saved appearance theme dark mode light mode sound mute login phone node 26 secrets key retention archival purge json gz timezone utc local',
  },
  {
    id: 'faq',
    title: '08. Troubleshooting & FAQ',
    summary: 'Common diagnostic checks for UNRATED calls, INVALID digits, upload limits, conflicts, and locked periods.',
    keywords: 'troubleshoot faq notifications confirmation messages errors retry tabs unrated invalid disconnected zero records employee attribution locked period timezone midnight unsaved discard upload limit 5 mib 50 mib 4 mib concurrent conflict 409 stale revision export disabled',
  },
];

const SMDR_PROFILE_ROWS = [
  {
    code: 'auto',
    name: 'Auto-Detect (90–207 chars)',
    length: 'Adaptive',
    timeRes: 'HH:MM or HH:MM:SS',
    extensions: '4 or 7 chars',
    aniDnis: 'Auto (0, 10, or 20)',
    callIds: 'When present',
    bestFor: 'Default recommended profile — adapts per record including space-trimmed lines.',
  },
  {
    code: 'standard_90',
    name: 'Standard SMDR',
    length: '90 chars',
    timeRes: 'HH:MM',
    extensions: '4 chars',
    aniDnis: 'No',
    callIds: 'No',
    bestFor: 'Legacy MiVB setups with Extended Digit Length and ANI/DNIS disabled.',
  },
  {
    code: 'mivb_standard_90',
    name: 'MiVB Native Standard',
    length: '90 chars',
    timeRes: 'HH:MM (optional P)',
    extensions: '4 chars',
    aniDnis: 'No',
    callIds: 'No',
    bestFor: 'Native MiVoice Business DIS 90-char layout (HH:MM:SS duration, Digits Dialed before Called Party).',
  },
  {
    code: 'extended_101',
    name: 'Extended Digit Length',
    length: '101 chars',
    timeRes: 'HH:MM',
    extensions: '7 chars',
    aniDnis: 'No',
    callIds: 'No',
    bestFor: '7-digit directory numbers and extended answer delay without ANI/DNIS.',
  },
  {
    code: 'standard_112',
    name: 'Standard + ANI/DNIS',
    length: '112 chars',
    timeRes: 'HH:MM',
    extensions: '4 chars',
    aniDnis: '10 chars',
    callIds: 'No',
    bestFor: 'Inbound DID/caller delivery on standard 4-digit extension plans.',
  },
  {
    code: 'extended_120',
    name: 'Extended Digit + ANI/DNIS',
    length: '120 chars',
    timeRes: 'HH:MM',
    extensions: '7 chars',
    aniDnis: '10 chars',
    callIds: 'No',
    bestFor: '7-digit numbering with 10-char ANI/DNIS delivery.',
  },
  {
    code: 'standard_131',
    name: 'Standard + Call IDs',
    length: '131 chars',
    timeRes: 'HH:MM',
    extensions: '4 chars',
    aniDnis: '10 chars',
    callIds: 'Yes (Call + Assoc ID)',
    bestFor: 'Standard digit plans needing transfer correlation via Call IDs.',
  },
  {
    code: 'extended_139',
    name: 'Extended Digit + Call IDs',
    length: '139 chars',
    timeRes: 'HH:MM',
    extensions: '7 chars',
    aniDnis: '10 chars',
    callIds: 'Yes (Call + Assoc ID)',
    bestFor: '7-digit plans with Call IDs before Extended Reporting Level 1.',
  },
  {
    code: 'level1_169',
    name: 'Extended Reporting Level 1',
    length: '169 chars',
    timeRes: 'HH:MM:SS',
    extensions: '7 chars',
    aniDnis: '20 chars',
    callIds: 'Yes + Network OLI',
    bestFor: 'Second-resolution timestamps, 20-char ANI/DNIS, and clustered Network OLI.',
  },
  {
    code: 'level2_207',
    name: 'Extended Reporting Level 2',
    length: '207 chars',
    timeRes: 'HH:MM:SS',
    extensions: '7 chars',
    aniDnis: '20 chars',
    callIds: 'Yes + OLI + Hot-Desk',
    bestFor: 'Preferred simulator / synthetic Level 2 profile with Location IDs & Hot-Desk data.',
  },
  {
    code: 'mivb_level2_207',
    name: 'MiVB Native Extended Level 2',
    length: '207 chars',
    timeRes: 'HH:MM:SS',
    extensions: '7 chars',
    aniDnis: '20 / 10 chars',
    callIds: 'Yes + TBCT + Hot-Desk',
    bestFor: 'Native MiVoice Business DIS 207-char stream (HHHH:MM:SS duration, Digits Dialed before Called Party).',
  },
];

const MODULE_GUIDE: Array<{
  tab: HelpTargetModule;
  title: string;
  icon: typeof LayoutDashboard;
  roles: string;
  subTabs?: string[];
  description: string;
  keyActions: string[];
}> = [
  {
    tab: 'dashboard',
    title: 'Dashboard',
    icon: LayoutDashboard,
    roles: 'All signed-in roles',
    description:
      'Executive overview of telephony traffic, charges, hourly/daily trends, destination mix, department spend, top extensions, and real-time MiVB collector status.',
    keyActions: [
      'Switch date windows (All Time, Today, 7 Days, 30 Days) or filter globally by Site from the top bar.',
      'Click KPI cards or destination bars to drill directly into pre-filtered Call Records.',
      'Collectors online counts only enabled controllers. Disabled controllers appear separately. Check the quarantine backlog and open alerts for collection issues.',
    ],
  },
  {
    tab: 'calls',
    title: 'Call Records',
    icon: PhoneCall,
    roles: 'All signed-in roles (Department Manager, Supervisor & Employee scoped to own department)',
    subTabs: ['All Calls', 'Unknown Extensions', 'Unknown Trunks', 'Unknown Account Codes', 'Zero Usage'],
    description:
      'High-density correlated call log with Inbound, Outbound, Internal and Private Trunk cards, independent Carrier Cost / Subscriber Subtotal / Total incl. Tax filters, Unknown Extensions & Zero Usage exception views (with site collection gap flags), and full rating calculation trace.',
    keyActions: [
      'Switch to Unknown Extensions to catch calls from unregistered or unassigned extensions on the call date, or Zero Usage to find quiet assigned extensions.',
      'Enterprise Zero Usage counts all activity on a desk, even on unassigned days. Department views count activity during matching assignments. Internal recipients and transfer participants count as active. Each quiet desk shows its latest matching assignment and the last call on that assignment through the period end.',
      'Leave both dates blank to use the current billing period when available. Check Applied period for the exact dates. A shared PBX can be healthy even when your department shows zero calls.',
      'In Unknown Extensions, choose Assign to select an employee or create one with a department. Review the start date. The assignment ends before any later assignment.',
      'Use Add to Organization in Unknown Trunks to map a channel on its PBX, or in Unknown Account Codes to link a code across all sites to a cost center. These changes apply to open calls.',
      'Filter independently by Carrier Cost, Subscriber Subtotal, and Total incl. Tax ranges alongside direction, destination, outcome, and text search. Percent signs and underscores match those characters literally.',
      'Open a call and select Inspect leg on the Timeline to review its fields. Choose a field to highlight and auto-center it in the raw record, if retained (re-centers automatically on resize). Accounting shows the saved totals and labels any reconstructed calculation.',
      'Export stays visible in the header across all tabs but is enabled on All Calls only (greyed out on exception and Zero Usage tabs). Use Clear scope when returning from a report drill-through to remove template and filter restrictions.',
    ],
  },
  {
    tab: 'accounting',
    title: 'Call Accounting',
    icon: Calculator,
    roles: 'Read: All · Write Periods / Adjustments / Markup: Super Admin & Billing Admin',
    description:
      'Departmental chargeback ledger, interactive Call Volume Trends by Hour & Extension, monthly accounting period control, carrier invoice reconciliation, cost-center billing, manual adjustments, subscriber markup modeling, and direct drill-through to exact underlying calls.',
    keyActions: [
      'Explore Call Volume Trends by Hour & Extension with backend-computed billable vs. non-billable duration/charge splits, metric-aware peak hours, and click-through drill-down to Call Records (including Unassigned extensions).',
      'If a period or trunk re-rate cannot be confirmed, retry in the same view. MiCAS checks the previous request before applying charges. After leaving the view, check Audit Logs first.',
      'Create monthly Billing Periods (YYYY-MM) and Lock closed months so historical rates and call charges cannot be altered retroactively. Select the month, choose Re-rate Open Period, then check the month and confirm. This recalculates open calls across all sites and plans for that month.',
      'If call details change or an older batch lacks verification data, re-run matching before reviewing those rows. MiCAS keeps notes on unchanged pairs and reopens approvals when the underlying call evidence changes.',
      'Upload carrier invoice CSVs with custom column mapping to match against SMDR base cost (before markup & tax), review discrepancies, bulk resolve items, export CSV, and check lock-period warnings. A failed initial match rolls back the invoice and lines together so you can retry the same file.',
      'Click any department’s Billable Calls, Total Due, Calls button, or Statement category row (Local, NDD, Mobile, IDD) to open the exact matching calls with tariff version, matched rule, and charge calculation.',
      'Manage departments and cost centers under Organization → Structure & Sites (System Administrator). The Chargeback by department table is a read-only live summary; post credits or charges under Adjustments (Billing Administrator) to modify a period’s billed total.',
      'Enter a markup percentage and select Apply to review the total including VAT. Confirm markup updates active rules across all plans and country profiles. Only open calls in the selected month are re-rated. If calls or rates change during review, refresh the preview and check the new total.',
    ],
  },
  {
    tab: 'tariffs',
    title: 'Tariff Plans',
    icon: Banknote,
    roles: 'Read: All · Write Plans / Rules / Versions: Super Admin & Billing Admin',
    subTabs: ['Rates and markup', 'Dialing classifier', 'Costing simulator'],
    description:
      'Carrier-neutral rate management supporting effective-dated rate versions, regex digit matching, initial/subsequent intervals, rounding modes, and pre-publish impact previews.',
    keyActions: [
      'Create multiple Tariff Plans with custom VAT % and effective-dated Rate Versions. Local landline calls are free by default; use the Local: Free / Local: Billed toggle switch in the Plan toolbar to control whether local calls are free (rates shown as 0 and disabled) or billed using your configured Local tariff rules. Switching to Local: Free preserves your saved Local rates so they restore when switched back to Local: Billed.',
      'Type 0 to set a tariff amount to zero. Clearing an amount or entering an invalid price restores the previous value when you leave the field. Check any adjustment message below a numeric field before saving.',
      'Choose Add country / IDD profile in the Tariff by call classification header, pick a country template (or custom prefix/regex), set the profile name, cost per minute, and markup %, then click Add. Select any IDD row to fine-tune its rules or click Save tariff changes to save a version.',
      'In Version history, select Review draft. Save any edits with Update draft, check the net change including VAT and private trunk credits, then choose Publish draft. A different start date creates a separate version.',
      'Preview how draft rate edits impact historical open-period calls before publishing a new version. The bulk re-rate button names the newest open month and applies across all plans. If a save succeeds but reloading fails, choose Refresh tariff plans to fetch saved data without repeating the change. Which published version counts as “today” follows the controller’s site timezone, then enterprise timezone (fallback Asia/Manila).',
      'If you change a draft after loading it into the simulator, choose Load updated tariff to replace the previous inputs and VAT rate together. Your test duration stays the same.',
      'Test Philippine number classification (16-case verification suite). In Price preview, click Try in simulator (beside Save tariff changes) to jump to Costing Simulator without discarding unsaved rate edits; the simulator validates and calculates charges via the server rating engine. Scrollable classification, preview, and area code tables can be focused with Tab and scrolled via keyboard.',
    ],
  },
  {
    tab: 'pbx',
    title: 'PBX Systems',
    icon: Network,
    roles: 'Read: All · Configure / Test / Toggle: Super Admin & System Admin (Billing can assign plan)',
    description:
      'Manage Mitel MiVoice Business controllers, live TCP Port 1752 listeners, SMDR profile selection, reconnect backoff, and hourly ingestion health.',
    keyActions: [
      'Run Test TCP to verify network and firewall reachability to each MiVB controller on port 1752.',
      'Inspect the 7-day × 24-hour Hourly call coverage matrix (seven days ending with the latest call in scope, or today if none). Select any hour or use arrow, Home, and End keys to inspect counts and connection gaps (!), which mark hours with a disconnect/error and no calls; reconnecting cannot recover records already sent by the PBX.',
      'Set Parser Profile to Auto-Detect (90–207 chars) or pin a specific format, and link each controller to its NTC Home Area Code and Site Timezone. Connection timestamps (“since …”) display in your browser’s local time zone.',
      'Unsaved controller edits prompt “Discard unsaved changes?” before leaving for another module or closing the tab.',
    ],
  },
  {
    tab: 'organization',
    title: 'Organization',
    icon: Users,
    roles: 'Read: All · Configure Structure / Extensions / Trunks: Super Admin & System Admin (Billing can manage Cost Centers & Account Codes)',
    subTabs: ['Structure & Sites', 'Employees & Import', 'Extensions & History', 'PH Numbering & Classifier', 'Trunks & Account Codes'],
    description:
      'Enterprise profile, multi-site hierarchy, departments, cost centers, employees, effective-dated extension assignments, Philippine NTC area codes, SIP trunk groups, and account codes.',
    keyActions: [
      'In Trunks & Account Codes, map incoming private links and outgoing public carrier channels separately. Extension calls across a private link are free. Calls that continue to a carrier use its tariff.',
      'Save trunk changes before selecting Sync & Re-rate Open Calls. Confirm only after reviewing the mappings. This can add or remove charges across all sites and open periods. Locked periods stay unchanged.',
      'In Structure & Sites, choose Remove to review the affected departments, cost centers and employees. Cancel keeps the site. If the site or its linked records change during review, MiCAS stops the deletion and refreshes the list. Check the updated counts before confirming again. Remove site permanently deletes those records and their extension assignments and signs out affected operators.',
      'A site or company edit stays open if another administrator changes the settings. Copy your draft before loading the saved profile or reopening the site. Site edits leave controller area overrides in place unless you select Sync.',
      'Configure Enterprise and Site timezones in Structure & Sites (defaults to Asia/Manila). Site timezones override the enterprise timezone when resolving “today” for server tariff rating and current-active rate version overrides.',
      'In Employees & Import, choose an available extension; if a number is already assigned, MiCAS blocks the save and directs you to Extensions & History to transfer it. After a partial CSV import, correct the remaining rows or choose Clear rows to discard them.',
      'In Extensions & History, select an extension, choose an employee and an effective date, then save. Select Unassigned and save to end the current assignment today. View history lists past and scheduled holders. Assignments use the enterprise time zone and include the end date.',
      'For CSV imports, choose the site first. Only controllers at that site are available for extensions. If the destination changes, review it again before retrying. Employee profiles can retain a site inherited from the department.',
      'Use Account Codes to mark client or project calls as billable or non-billable.',
    ],
  },
  {
    tab: 'reports',
    title: 'Reports',
    icon: FileBarChart2,
    roles: 'All signed-in roles (Department-scoped roles receive own-department data; Schedules writable by Super/System/Billing Admin)',
    subTabs: ['Summary', 'Usage View', 'Cost View'],
    description:
      '25-report enterprise reporting catalog with Usage View (volume & talk time by site, trunk, and destination), Cost View (carrier cost, internal charge, and VAT), and shared 1-to-1 call reconciliation drill-down.',
    keyActions: [
      'Switch any report—including Department Accounting Summary and Outbound Call Detail—between Summary, Usage View (telecom), and Cost View (finance).',
      'In Summary, change the chart metric, expand a bar for details, or move the slider to inspect a day or hour. Select a ring segment or its legend entry to open the matching calls.',
      'Trunk Concurrency Analysis includes calls already in progress at the start of the period. Peaks use time on public channels within the selected dates. Usage and cost count each full call once under its primary route, even after a transfer.',
      'Click any Site, Trunk / Route, Destination, or combined breakdown row in either Usage or Cost view to drill into the exact same underlying call records.',
      'Copy CSV copies the current preview rows (up to 500 calls in batches of 100), while Export CSV, Excel, and PDF include all matching rows. Open in Call Records preserves your report template and filters across reloads.',
      'Unmapped trunks are identified by PBX and trunk number. Select a route to inspect calls from that PBX even if another controller uses the same number.',
      'If confirmation is lost, Retry export uses the original filters and reuses the file if it was saved. Retry download retrieves an existing file. After leaving Reports, check the export archive before creating another file.',
      'Save filtered reports and columns, compare periods, and configure scheduled exports via SMTP or sendmail.',
      'If a saved report change cannot be confirmed, check the refreshed list before repeating the action. Retry saved reports reloads the list without repeating a save or removal.',
      'Needs attention means the report settings or a selected site, department or trunk group is unavailable. Pause the schedule, review History and create a replacement with current filters. A failed check produces no export.',
      'The weekly and monthly presets use the selected site. Current and saved reports keep their own filters. Each run covers the previous completed period. Previously saved schedules require Enable runs before automatic execution begins.',
      'Edit recipients to stop queued deliveries to removed addresses. Pause stops future automatic runs. Run now sends a one-time report even when paused; if a confirmation drops, Retry run checks the existing attempt without sending twice.',
      'Open History to check mail submission and download exports. If mail is unconfigured, the file is still available. Review email and webhook retries in the delivery log.',
    ],
  },
  {
    tab: 'alerts',
    title: 'Alerts',
    subTabs: ['Alert Feed', 'Call Accounting Rules', 'Delivery Log & Retries'],
    icon: ShieldAlert,
    roles: 'View: All · Acknowledge: Super/System/Billing Admin, Dept Manager, Supervisor · Edit Rules: Super/System/Billing Admin · SMTP & Webhooks: Super/System Admin (read: Billing Admin, Auditor)',
    description:
      'Automated toll-fraud and telephony anomaly detection with Direct SMTP Delivery, Webhook Endpoints, and a retryable Notification Delivery Log.',
    keyActions: [
      'Tune thresholds (in PHP, Minutes, or Call Count) and enable/disable rules for High-Cost, Long Duration, IDD, After-Hours, Repeated Destination, Department Spend Limit, and Unrated Call Exception (off by default). If another administrator changes a rule threshold while you are editing, choose Use saved value or Keep my edit before saving.',
      'Configure Direct SMTP Delivery and HMAC-signed JSON, Slack, or Microsoft Teams webhook endpoints (with encrypted secret storage or server env variables) for alert events, PBX collector alerts, and scheduled reports. Saves, tests, and deletes check for concurrent edits first.',
      'Delivery Log & Retries covers all sites. A standard delivery gets up to three attempts including the initial send. Tests run once. Manual Retry restarts the attempt count.',
      'Acknowledge individual events or use Acknowledge all open (scoped to the selected site when a site filter is active). Confirmation dialogs close immediately on error so any error banner is visible right away.',
      'Unsaved SMTP and Webhook configuration changes prompt “Discard unsaved changes?” before navigating to another module.',
    ],
  },
  {
    tab: 'inspector',
    title: 'SMDR Inspector',
    icon: Terminal,
    roles: 'View: Users with organization-wide access · Import, Reprocess & Delete Quarantine: Super Admin & System Admin',
    subTabs: ['Live Verification', 'Raw vs Parsed', 'Quarantine', 'Import Capture', 'Field Offset Map'],
    description:
      'Low-level fixed-width SMDR diagnostic workbench for inspecting raw ASCII records, byte offsets, live TCP stream lines, and malformed record recovery.',
    keyActions: [
      'Select a site in the header to limit captures, quarantine records and import destinations. The discrepancy audit always covers all sites and lists Pending SMDR captures left on disk for manual review.',
      'Use Live Verification during a test call to compare the raw TCP capture with its stored parser result and check the controller connection state. Updates refresh every 2 seconds with Pause/Resume controls and automatic retry on transient connection errors.',
      'In Raw vs Parsed, focus a field name with Tab or point to a row to highlight its bytes. The ruler starts at 1. The Field Offset Map uses zero-based offsets and excludes the end position.',
      'Review records in Quarantine. Select Auto-Detect or a specific profile to retry eligible rows on the page. Year and date overrides apply only to historical imports. Administrators can also delete individual records or clear the current page permanently; unlinked raw captures are removed without triggering spool replay while captures linked to billed calls are preserved.',
      'You can delete a resolved match while other rows from the same import are open. MiCAS keeps a temporary link to the posted call leg so a retry cannot use the same match twice. The link expires when the batch has no open rows or the leg is removed. If deletion cannot be confirmed, check the refreshed list before retrying.',
      'In Import Capture, choose the destination PBX and year context before uploading a file (up to 5 MiB) or pasting records, keeping leading spaces intact. Upload File starts processing as soon as you select a file.',
    ],
  },
  {
    tab: 'audit',
    title: 'Audit Logs',
    icon: ScrollText,
    roles: 'Super Administrator, System Administrator, Auditor',
    description:
      'Dedicated accountability ledger tracking security events, configuration updates, sign-ins, tariff edits, billing locks, carrier reconciliations, user changes, notification tests, and exports across all operators.',
    keyActions: [
      'Switch to Other Users Only to isolate actions made by colleagues separate from your own session.',
      'Changes Only hides both sign-ins and sign-outs. Operator names match the capitalization used at sign-in.',
      'Filter by specific operator, module category, date range, or text search, and export up to 5,000 events as CSV.',
    ],
  },
  {
    tab: 'admin',
    title: 'Administration',
    icon: Settings,
    roles: 'Super Administrator, System Administrator, Auditor (operator changes and database snapshots require Super Administrator)',
    subTabs: ['Users & Access', 'System & Appearance', 'Backups', 'Commissioning'],
    description:
      'Operator RBAC management, admin password resets, workspace appearance & login phone sound defaults, SQLite & runtime health diagnostics, database backups, automated data retention & archival, and MiVB go-live checklists.',
    keyActions: [
      'For sensitive actions, verify your identity when prompted and retry the action. If MFA is enabled, use a fresh six-digit authenticator code. Recovery codes work at sign-in.',
      'Create operator accounts across 8 roles, reset operator passwords (revoking older sessions immediately), and activate/deactivate access safely.',
      'Select the palette in the top bar to preview and save your personal accent, Light/Dark mode, and Glass blur and opacity. Administrators manage shared defaults and login phone sound under System & Appearance.',
      'Configure Automated Data Retention & Archival to preview impact, archive historical records to .json.gz bundles, and prune excess .db backups while protecting open billing periods.',
      'Use System Doctor to verify SQLite integrity, writable directories, Node.js 26 LTS runtime status, and configured session/encryption secrets, and track server-saved go-live steps and cutover sign-offs in Commissioning (read-only for Auditors).',
    ],
  },
];

const RBAC_ROWS: Array<{
  role: string;
  scope: string;
  callsReports: string;
  accountingTariffs: string;
  pbxOrg: string;
  auditAdmin: string;
}> = [
  {
    role: 'Super Administrator',
    scope: 'Enterprise-wide',
    callsReports: 'All sites · Preview & export',
    accountingTariffs: 'Full write (plans, versions, locks, markup)',
    pbxOrg: 'Full write (controllers, sites, trunks, extensions)',
    auditAdmin: 'Full access + Create/toggle users & Super Admins',
  },
  {
    role: 'System Administrator',
    scope: 'Enterprise-wide',
    callsReports: 'All sites · Preview & export',
    accountingTariffs: 'Re-rate open calls & edit alert rules',
    pbxOrg: 'Full write (controllers, SMDR import, trunks, org)',
    auditAdmin: 'Audit Logs + System, Appearance & Retention + SMTP/Webhooks on Alerts',
  },
  {
    role: 'Billing Administrator',
    scope: 'Enterprise-wide',
    callsReports: 'All sites · Preview, export & schedules',
    accountingTariffs: 'Full write (tariffs, periods, locks, adjustments, markup)',
    pbxOrg: 'Assign PBX/trunk tariff plans, cost centers & account codes',
    auditAdmin: 'View delivery log & retry (no Admin/Audit access)',
  },
  {
    role: 'Department Manager',
    scope: 'Assigned Department only',
    callsReports: 'Own department calls, summaries & reports',
    accountingTariffs: 'View own department chargebacks',
    pbxOrg: 'Read-only directory & numbering',
    auditAdmin: 'Acknowledge own-dept alerts only · No Admin/Audit access',
  },
  {
    role: 'Supervisor',
    scope: 'Assigned Department only',
    callsReports: 'Own department calls, previews & exports',
    accountingTariffs: 'View own department chargebacks',
    pbxOrg: 'Read-only directory & numbering',
    auditAdmin: 'Acknowledge own-dept alerts only · No Admin/Audit access',
  },
  {
    role: 'Auditor',
    scope: 'Enterprise-wide (Read-Only)',
    callsReports: 'All sites · Read, preview & export',
    accountingTariffs: 'Read-only inspection',
    pbxOrg: 'Read-only inspection',
    auditAdmin: 'Read-only Audit Logs + CSV export + System, Backups & delivery log',
  },
  {
    role: 'Report Viewer',
    scope: 'Enterprise-wide (Read-Only)',
    callsReports: 'All sites · Preview & export reports',
    accountingTariffs: 'Read-only',
    pbxOrg: 'Read-only',
    auditAdmin: 'No access',
  },
  {
    role: 'Employee',
    scope: 'Assigned Department only',
    callsReports: 'Own department calls & reports only',
    accountingTariffs: 'Read-only (own department)',
    pbxOrg: 'Read-only',
    auditAdmin: 'No access',
  },
];

const FAQ_ITEMS: Array<{ q: string; symptom: string; fix: string }> = [
  {
    q: 'Where do save confirmations and error notifications appear?',
    symptom: 'You saved a change and want to check whether it succeeded.',
    fix: 'After adding a department in Organization, look beside Trunks & Account Codes. In Reports, look beside Cost View. On narrow screens, check below the tabs. Field and dialog errors appear with the affected controls.',
  },
  {
    q: 'Why are outbound answered calls showing as UNRATED?',
    symptom: 'Calls appear in Call Records with direction OUTBOUND and outcome ANSWERED, but billing_status is UNRATED.',
    fix: 'Verify the call’s destination type (LOCAL, NDD, MOBILE, IDD) has an enabled pattern rule in the active Rate Version of the resolved Tariff Plan, and check if the dialed number was marked INVALID due to wrong Home Area Code or digit length. Once corrected, choose the month in Call Accounting, select Re-rate Open Period and confirm.',
  },
  {
    q: 'Why are local or domestic calls marked INVALID in classification?',
    symptom: 'Destination shows INVALID with a reason mentioning missing trunk access code or wrong subscriber length.',
    fix: 'Check Organization / PBX Systems settings: (1) Metro Manila (02) expects 8 subscriber digits while provincial Philippine area codes (032, 082, etc.) expect 7 digits. (2) Set Digit Input Mode to SMDR Trunk Digits when the MiVB strips the trunk access digit (e.g. 9) before outputting SMDR, or User Dialed if raw dialed digits still include the leading 9.',
  },
  {
    q: 'What is the difference between Internal and Private Trunk calls?',
    symptom: 'Both categories show FREE (₱0.00). Internal calls stay on one PBX. Private Trunk calls connect extensions across PBXs.',
    fix: 'Use Private Trunk Call Detail to review inter-office traffic. MiCAS recognizes matching extension pairs in the SMDR digits, such as 2701 calling 5504 through T3. For dedicated links, select Private Inter-PBX Tie Trunk in Organization. Keep mixed PSTN channels public.',
  },
  {
    q: 'How are Trunk-to-Trunk calls billed?',
    symptom: 'An NEC extension such as 5501 can reach a MiVB extension for free or dial a landline such as 84226888 through the MiVB carrier.',
    fix: 'In Organization, map the incoming trunk to Private Inter-PBX Tie Trunk and the outgoing trunk to Public PSTN / SIP Carrier. When MiVB reports both trunks and an external destination, look under Outbound in Call Records. Only the provider leg uses the carrier tariff. Local calls stay free if the plan has Local billing off. Review older single-leg transit records before re-rating open calls.',
  },
  {
    q: 'Why is an extension call not attributed to the new employee?',
    symptom: 'Recent or older calls show Site Name instead of an employee, or show the previous owner.',
    fix: 'Extension assignments in Organization -> Extensions & History are effective-dated. Assign the extension with an Effective From date earlier than the call timestamps you want attributed, or check that the extension exists on the exact PBX controller that recorded the call.',
  },
  {
    q: 'Why does a PBX controller show Disconnected or 0 records received?',
    symptom: 'PBX Systems shows status disconnected/error or empty 24-hour coverage cells.',
    fix: 'Use Test TCP in PBX Systems to verify the server host can reach the MiVB IP on TCP port 1752 (check firewall/VLAN ACLs). On the MiVoice Business controller, verify SMDR Port Enabled = Yes, SMDR Real Time Reporting = Yes, and SMDR File Transfer = No.',
  },
  {
    q: 'Why cannot past-month call charges or tariff versions be modified?',
    symptom: 'Re-rating or publishing a rate version backdated to an earlier month returns a conflict notice.',
    fix: 'Once a monthly Billing Period is set to Locked in Call Accounting, its calls and effective dates are frozen for audit integrity. Use an effective date after the latest locked period end date.',
  },
  {
    q: 'How do I check only configuration or billing changes made by other administrators?',
    symptom: 'Audit logs contain many routine sign-in events from your own session.',
    fix: 'Open Audit Logs, select Other Users Only in the scope switcher, and toggle Changes Only (Hide Logins). You can further filter by Operator, Module (Tariffs, Users, PBX, Accounting, etc.), date range, or export the filtered trail to CSV.',
  },
  {
    q: 'Why does a scheduled tariff version become active on a different date than UTC?',
    symptom: 'Around midnight UTC, a newly effective rate version activates earlier or later than expected for a branch controller.',
    fix: 'Server tariff rating evaluates “today” in the business timezone rather than UTC: first the PBX controller’s site timezone, then the requested site timezone, then the enterprise timezone, falling back to Asia/Manila. Update the site or enterprise timezone under Organization → Structure & Sites (or the controller’s site in PBX Systems) if a branch operates in another zone.',
  },
  {
    q: 'When does “Discard unsaved changes?” appear?',
    symptom: 'A confirmation modal asks whether to stay on the page or discard edits when switching screens.',
    fix: 'Edits in PBX Systems, Organization, Tariff Plans, and Alerts (SMTP/Webhook settings) are guarded against accidental navigation away to another module or browser refresh/close. Switching sub-tabs inside the same module—for example, clicking Try in simulator in Tariff Plans—keeps your in-progress edits without prompting.',
  },
  {
    q: 'Why does a save show a concurrent-change conflict (HTTP 409) or ask me to refresh?',
    symptom: 'Saving a tariff plan, draft version, PBX controller, alert rule, SMTP/webhook setting, report schedule, retention policy, or operator account is rejected after another edit.',
    fix: 'MiCAS checks a record revision before saving so two administrators cannot silently overwrite each other. Reload or review the latest saved values first: in Alert Rules choose Use saved value or Keep my edit; in Tariff Plans use Refresh tariff plans; in Retention compare your draft against the saved policy before saving again.',
  },
  {
    q: 'What file types and upload size limits apply?',
    symptom: 'Selecting a file for SMDR import or database restore is rejected immediately before upload.',
    fix: 'SMDR Capture Import accepts text files up to 5 MiB (keep leading spaces intact). Database backup restore accepts .db, .sqlite, or .sqlite3 files up to 50 MiB (compressed .tar.gz archives cannot be uploaded here). Standard JSON API payloads are capped at 4 MiB.',
  },
  {
    q: 'Why is the Export button in Call Records greyed out?',
    symptom: 'The Export button stays visible in the toolbar but cannot be clicked.',
    fix: 'Export applies only to the All Calls view and is disabled on Unknown Extensions, Unknown Trunks, Unknown Account Codes, and Zero Usage tabs (as well as while loading, after an error, during pending search debounce, or when there are 0 rows). Switch back to All Calls to export CSV.',
  },
];

export function HelpView({ userRole, onNavigate }: HelpViewProps) {
  const [activeSection, setActiveSection] = useState<HelpSectionId>('overview');
  const [search, setSearch] = useState('');
  const [guidelineFilter, setGuidelineFilter] = useState<'all' | 'required' | 'disable' | 'optional'>('all');
  const [guidelineSearch, setGuidelineSearch] = useState('');

  const canAccessAdminAudit =
    userRole === 'Super Administrator' || userRole === 'System Administrator' || userRole === 'Auditor';

  const normalizedQuery = search.trim().toLowerCase();

  const matchingSections = useMemo(() => {
    if (!normalizedQuery) return HELP_SECTIONS;
    return HELP_SECTIONS.filter(
      (s) =>
        s.title.toLowerCase().includes(normalizedQuery) ||
        s.summary.toLowerCase().includes(normalizedQuery) ||
        s.keywords.toLowerCase().includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const filteredModules = useMemo(() => {
    const modules = MODULE_GUIDE.filter((module) => module.tab !== 'inspector' || !isDepartmentScopedRole(userRole));
    if (!normalizedQuery) return modules;
    return modules.filter(
      (m) =>
        m.title.toLowerCase().includes(normalizedQuery) ||
        m.description.toLowerCase().includes(normalizedQuery) ||
        m.keyActions.some((a) => a.toLowerCase().includes(normalizedQuery)) ||
        (m.subTabs?.some((st) => st.toLowerCase().includes(normalizedQuery)) ?? false)
    );
  }, [normalizedQuery, userRole]);

  const filteredFaqs = useMemo(() => {
    if (!normalizedQuery) return FAQ_ITEMS;
    return FAQ_ITEMS.filter(
      (f) =>
        f.q.toLowerCase().includes(normalizedQuery) ||
        f.symptom.toLowerCase().includes(normalizedQuery) ||
        f.fix.toLowerCase().includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const effectiveGuidelineQuery = (guidelineSearch.trim() || search.trim()).toLowerCase();
  const filteredGuidelines = useMemo(() => {
    return MIVB_SMDR_GOLDEN_RULES.filter((row) => {
      if (guidelineFilter === 'required') {
        if (!row.requiredVal || row.requiredVal === 'No') return false;
      } else if (guidelineFilter === 'disable') {
        if (row.requiredVal !== 'No') return false;
      } else if (guidelineFilter === 'optional') {
        if (row.requiredVal !== '') return false;
      }
      if (!effectiveGuidelineQuery) return true;
      return (
        row.field.toLowerCase().includes(effectiveGuidelineQuery) ||
        row.requiredVal.toLowerCase().includes(effectiveGuidelineQuery) ||
        row.notes.toLowerCase().includes(effectiveGuidelineQuery)
      );
    });
  }, [guidelineFilter, effectiveGuidelineQuery]);

  const requiredGuidelineCount = MIVB_SMDR_GOLDEN_RULES.filter((r) => r.requiredVal && r.requiredVal !== 'No').length;
  const disableGuidelineCount = MIVB_SMDR_GOLDEN_RULES.filter((r) => r.requiredVal === 'No').length;
  const optionalGuidelineCount = MIVB_SMDR_GOLDEN_RULES.filter((r) => r.requiredVal === '').length;

  function canOpenModule(tab: HelpTargetModule): boolean {
    if (tab === 'inspector') return !isDepartmentScopedRole(userRole);
    if (tab === 'admin' || tab === 'audit') return canAccessAdminAudit;
    return true;
  }

  return (
    <div className="space-y-4">
      {/* Header + Search Bar */}
      <div className="glass-panel p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 max-w-2xl">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--dashboard-accent)]">
            <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>MiCAS Documentation &amp; Operations Manual</span>
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1">
            Application Help &amp; System Reference
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            Complete reference covering Mitel MiVoice Business TCP SMDR ingestion, auto-detection (90–207 chars), Philippine NTC classification, tariff rating formulas, chargebacks, RBAC, audit trails, and commissioning.
          </p>
        </div>

        <div className="relative w-full max-w-80 min-w-0">
          <Search className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-2.5 pointer-events-none" aria-hidden="true" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              const next = e.target.value;
              setSearch(next);
              const q = next.trim().toLowerCase();
              if (q) {
                const matches = HELP_SECTIONS.filter(
                  (s) =>
                    s.title.toLowerCase().includes(q) ||
                    s.summary.toLowerCase().includes(q) ||
                    s.keywords.toLowerCase().includes(q)
                );
                if (matches.length > 0 && !matches.some((m) => m.id === activeSection)) {
                  setActiveSection(matches[0].id);
                }
              }
            }}
            placeholder="Search help topics, SMDR, tariffs, RBAC..."
            aria-label="Search help topics"
            className="glass-input w-full pl-9 pr-8 py-2 text-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              aria-label="Clear help search"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Main Split: Left Topic Rail + Right Content Viewport */}
      <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4 items-start">
        <nav
          aria-label="Help chapters"
          className="glass-panel p-2.5 space-y-1 lg:sticky lg:top-20"
        >
          {HELP_SECTIONS.map((sec) => {
            const active = activeSection === sec.id;
            const matched = !normalizedQuery || matchingSections.some((m) => m.id === sec.id);
            return (
              <button
                key={sec.id}
                type="button"
                aria-current={active ? 'location' : undefined}
                onClick={() => setActiveSection(sec.id)}
                className={`w-full text-left px-3 py-2 rounded-[11px] text-xs transition-colors ${
                  active
                    ? 'nav-item-active font-semibold'
                    : matched
                    ? 'text-slate-700 dark:text-slate-300 hover:bg-white/55 dark:hover:bg-white/8 font-medium'
                    : 'text-slate-400 dark:text-slate-500 hover:bg-white/35 dark:hover:bg-white/5'
                }`}
              >
                <div className="truncate">{sec.title}</div>
                <div className={`text-[11px] font-normal truncate mt-0.5 ${active ? 'text-white/80' : 'text-slate-500 dark:text-slate-400'}`}>
                  {sec.summary}
                </div>
              </button>
            );
          })}
        </nav>

        <div className="space-y-4 min-w-0">
          {normalizedQuery && (
            <div className="glass-panel p-4 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Search matches for &ldquo;{search.trim()}&rdquo;
                </span>
                <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                  {matchingSections.length} chapter(s) · {filteredModules.length} module(s) · {filteredGuidelines.length} MiVB option(s) · {filteredFaqs.length} FAQ(s)
                </span>
              </div>
              {matchingSections.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {matchingSections.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setActiveSection(s.id)}
                      className={`px-2.5 py-1 text-xs rounded-lg border transition-colors ${
                        activeSection === s.id
                          ? 'bg-[var(--accent-primary)] text-white border-[var(--accent-primary)] font-semibold'
                          : 'glass-btn-secondary text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {s.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 01. Getting Started & Architecture */}
          {activeSection === 'overview' && (
            <div className="space-y-4">
              <section className="glass-panel p-5 space-y-3">
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  01. How MiCAS Works End-to-End
                </h2>
                <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  MiCAS collects fixed-width Station Message Detail Recording (SMDR) streams from Mitel MiVoice Business (MiVB) controllers, preserves raw lines in an on-disk spool, correlates multi-leg transfers into logical calls, normalizes and classifies destinations using Philippine NTC numbering rules, rates outbound calls to the centavo, and produces departmental chargebacks, fraud alerts, audit trails, and on-demand reports.
                </p>

                <h3 className="text-sm font-semibold">Workspace notifications</h3>
                <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  On tabbed pages, look beside the tabs for confirmations and errors. On smaller screens, messages wrap
                  below the tabs. If a refresh fails, use the retry control to reload the data without repeating a save.
                  Call Records export errors stay on screen until you dismiss them.
                </p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                  {[
                    {
                      step: 'Step 1 · Capture & Spool',
                      detail:
                        'TCP Collector connects to each MiVB on Port 1752 (or imports files), buffers TCP fragments cleanly, auto-detects 90–207 char profiles, and writes raw records before parsing.',
                    },
                    {
                      step: 'Step 2 · Correlate & Classify',
                      detail:
                        'Multi-leg transfers stitch via Call ID + Associated Call ID per controller. Calling/Called/DNIS determine INBOUND, OUTBOUND, INTERNAL or PRIVATE_TRUNK, and PH NTC rules classify LOCAL, NDD, MOBILE, IDD, or TOLL_FREE.',
                    },
                    {
                      step: 'Step 3 · Rate, Bill & Audit',
                      detail:
                        'Trunk Group -> Controller -> Enterprise tariff hierarchy calculates base cost, markup, fixed fee, and VAT. Results feed Billing Periods, Alerts, 25 Reports, and Audit Logs.',
                    },
                  ].map((item) => (
                    <div key={item.step} className="glass-subsurface rounded-[14px] p-3.5 space-y-1">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{item.step}</div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">{item.detail}</p>
                    </div>
                  ))}
                </div>
              </section>

              <section className="glass-panel p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Production Commissioning Order (Fresh Install)
                </h3>
                <ol className="space-y-2 text-xs text-slate-700 dark:text-slate-300 list-decimal list-inside">
                  <li>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">First-Run Setup:</span> Claim the initial Super Administrator account, set Company Name, MiVB Site Location, Enterprise / Site Timezone (governs tariff effective-date activation; default <span className="font-mono">Asia/Manila</span>), NTC Home Area Code (e.g., <span className="font-mono">02</span> NCR or <span className="font-mono">032</span> Cebu), and controller IP/port. New databases start with an empty directory, no calls and no scheduled report recipients.
                  </li>
                  <li>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">MiVB Options &amp; TCP Probe:</span> Enable MiVB SMDR Port, Real Time Reporting, Extended Level 1 &amp; 2, 24-Hr Time, and Standardized Call IDs. Verify reachability with <span className="font-medium">Test TCP</span> in PBX Systems.
                  </li>
                  <li>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">Map Trunks &amp; Account Codes:</span> In Organization &rarr; Trunks &amp; Account Codes, assign detected SMDR Trunk IDs (<span className="font-mono">T001</span>, etc.) to Public SIP/PRI Trunk Groups or Private Tie-Trunks, and register client/project Account Codes.
                  </li>
                  <li>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">Verify Tariff Plans &amp; Extensions:</span> Confirm Local Calls Free/Billed policy, NDD/Mobile/IDD rates, and effective-dated Extension-to-Employee mappings.
                  </li>
                  <li>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">Open Billing Period &amp; Roles:</span> Open the current <span className="font-mono">YYYY-MM</span> billing period in Call Accounting and create operator accounts in Administration &rarr; Users &amp; Access.
                  </li>
                </ol>
                <div className="flex flex-wrap gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('pbx')}
                    className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                  >
                    <span>Open PBX Systems</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('organization')}
                    className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                  >
                    <span>Configure Organization &amp; Trunks</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </section>
            </div>
          )}

          {/* 02. Modules & Workspace Guide */}
          {activeSection === 'modules' && (
            <div className="space-y-3">
              <div className="glass-panel p-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    02. Application Modules &amp; Controls
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Every sidebar workspace, sub-tab, and role boundary across MiCAS.
                  </p>
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {filteredModules.length} module(s)
                </span>
              </div>

              {filteredModules.length === 0 ? (
                <div className="glass-panel p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No modules matched your search query.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {filteredModules.map((mod) => {
                    const Icon = mod.icon;
                    const accessible = canOpenModule(mod.tab);
                    return (
                      <div key={mod.tab} className="glass-panel p-4 flex flex-col justify-between gap-3">
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="w-7 h-7 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center shrink-0">
                                <Icon className="w-3.5 h-3.5 text-[var(--dashboard-accent)]" aria-hidden="true" />
                              </span>
                              <div className="min-w-0">
                                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {mod.title}
                                </h3>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                  {mod.roles}
                                </div>
                              </div>
                            </div>
                          </div>

                          {mod.subTabs && (
                            <div className="text-[11px] text-slate-600 dark:text-slate-400">
                              <span className="font-medium text-slate-800 dark:text-slate-200">Tabs: </span>
                              {mod.subTabs.join(' · ')}
                            </div>
                          )}

                          <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                            {mod.description}
                          </p>

                          <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-400 list-disc list-inside">
                            {mod.keyActions.map((act) => (
                              <li key={act}>{act}</li>
                            ))}
                          </ul>
                        </div>

                        <div className="pt-2 border-t border-slate-200/60 dark:border-white/10 flex items-center justify-between">
                          {accessible ? (
                            <button
                              type="button"
                              onClick={() => onNavigate(mod.tab)}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--dashboard-accent)] hover:underline"
                            >
                              <span>Open {mod.title}</span>
                              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Restricted to System Admin / Auditor
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 03. MiVB SMDR Profiles & Parsing */}
          {activeSection === 'smdr' && (
            <div className="space-y-4">
              <section className="glass-panel p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      03. Mitel MiVB SMDR Format Profiles (90–207 Chars)
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      Supports Auto-Detect across ten fixed-width profiles (eight standard/extended/level layouts plus both MiVB Native DIS layouts: Standard 90 and Extended Level 2 207), including records trimmed of trailing spaces during TCP transmission or text file export.
                    </p>
                  </div>
                  {!isDepartmentScopedRole(userRole) && <button
                    type="button"
                    onClick={() => onNavigate('inspector')}
                    className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                  >
                    <span>Open SMDR Inspector</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>}
                </div>

                <div tabIndex={0} role="region" aria-label="SMDR parser profiles table" className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface border-b text-slate-600 dark:text-slate-400">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Profile</th>
                        <th className="text-left px-3 py-2 font-medium">Length</th>
                        <th className="text-left px-3 py-2 font-medium">Start Time</th>
                        <th className="text-left px-3 py-2 font-medium">Party Width</th>
                        <th className="text-left px-3 py-2 font-medium">ANI / DNIS</th>
                        <th className="text-left px-3 py-2 font-medium">Call IDs</th>
                        <th className="text-left px-3 py-2 font-medium">Usage Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                      {SMDR_PROFILE_ROWS.map((row) => (
                        <tr key={row.code} className="hover:bg-white/40 dark:hover:bg-white/5 align-top">
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">{row.name}</div>
                            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{row.code}</div>
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap">{row.length}</td>
                          <td className="px-3 py-2 font-mono whitespace-nowrap">{row.timeRes}</td>
                          <td className="px-3 py-2 whitespace-nowrap">{row.extensions}</td>
                          <td className="px-3 py-2 whitespace-nowrap">{row.aniDnis}</td>
                          <td className="px-3 py-2 whitespace-nowrap">{row.callIds}</td>
                          <td className="px-3 py-2 text-slate-600 dark:text-slate-400 min-w-[200px]">{row.bestFor}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="glass-panel p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Call Correlation, Quarantine &amp; Recommended MiVB Flags
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-slate-700 dark:text-slate-300">
                  <div className="glass-subsurface rounded-[14px] p-3.5 space-y-1.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Multi-Leg Transfer Stitching &amp; Isolation
                    </div>
                    <p className="leading-relaxed text-slate-600 dark:text-slate-400">
                      When <span className="font-medium text-slate-800 dark:text-slate-200">Standardized Call ID Format</span> and <span className="font-medium text-slate-800 dark:text-slate-200">MCD – Report Transfers = All</span> are active, transferred legs sharing a Call ID / Associated Call ID are stitched into one logical call per PBX controller. If an internal transfer leg later bridges out over an IDD/PSTN trunk, the correlated call automatically promotes, re-rates, and evaluates IDD/toll alerts without duplicating alerts.
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-[14px] p-3.5 space-y-1.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Calendar Validation &amp; Quarantine Recovery
                    </div>
                    <p className="leading-relaxed text-slate-600 dark:text-slate-400">
                      Every incoming record undergoes strict date validation (rejecting impossible calendar dates such as <span className="font-mono">02/30</span> or non-leap <span className="font-mono">02/29</span>) and duplicate checksum protection. Malformed lines land in the Quarantine Queue inside SMDR Inspector where you can inspect field byte positions and batch reprocess eligible rows on the displayed page. Run <span className="font-medium text-slate-800 dark:text-slate-200">Discrepancy Audit · All sites</span> to check <span className="font-medium text-slate-800 dark:text-slate-200">Pending SMDR captures</span> left on disk (unverified database origin, invalid metadata, incomplete historical import, or awaiting recovery/acknowledgment) before manually importing.
                    </p>
                  </div>
                </div>
              </section>

              <section className="glass-panel overflow-hidden">
                <div className="px-5 py-4 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <FileText className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        MiVoice Business SMDR Options Configuration Guidelines
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                        MiVB Platform Golden Rules Settings · Document Version 1.0 · Complete 36-field SMDR Options baseline
                      </p>
                    </div>
                  </div>
                  <a
                    href="/api/v1/docs/smdr-options"
                    download="SMDR_Options_MIVB.pdf"
                    className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px] whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download Reference PDF</span>
                  </a>
                </div>

                <div className="px-5 py-3 border-b border-[var(--glass-line)] glass-subsurface space-y-3">
                  <div className="glass-notice px-3.5 py-2.5 rounded-[12px] text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                    <span className="font-semibold">Live TCP Collector Note:</span> When collecting real-time SMDR directly over TCP port{' '}
                    <span className="font-mono font-semibold">1752</span> with MiCAS, set{' '}
                    <span className="font-semibold">SMDR Real Time Reporting</span> to{' '}
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">Yes</span> alongside{' '}
                    <span className="font-semibold">SMDR Port Enabled = Yes</span> and{' '}
                    <span className="font-semibold">SMDR Extended Reporting Level 1 &amp; 2 = Yes</span>, and assign a unique{' '}
                    <span className="font-semibold">System Identification</span> (<span className="font-mono">0–999</span>). Keep{' '}
                    <span className="font-semibold">Report Meter Pulses</span> and{' '}
                    <span className="font-semibold">SMDR Meter Unit Per Station</span> disabled (<span className="font-semibold">No</span>) to prevent trailing zeros or malformed fixed-width fields.
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
                    <div className="glass-seg" role="group" aria-label="Filter MiVB SMDR options">
                      {(
                        [
                          ['all', `All (${MIVB_SMDR_GOLDEN_RULES.length})`],
                          ['required', `Required / Conditional (${requiredGuidelineCount})`],
                          ['disable', `Keep No (${disableGuidelineCount})`],
                          ['optional', `Optional (${optionalGuidelineCount})`],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          aria-pressed={guidelineFilter === id}
                          onClick={() => setGuidelineFilter(id)}
                          className="glass-seg-btn text-slate-700 dark:text-slate-300"
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="relative w-full sm:w-72">
                      <Search className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                      <input
                        type="text"
                        value={guidelineSearch}
                        onChange={(e) => setGuidelineSearch(e.target.value)}
                        placeholder="Filter MiVB field name or note..."
                        aria-label="Filter MiVB SMDR options"
                        className="glass-input w-full pl-8 pr-7 py-1.5 rounded-[11px] text-xs"
                      />
                      {guidelineSearch && (
                        <button
                          type="button"
                          onClick={() => setGuidelineSearch('')}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          aria-label="Clear MiVB option filter"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div tabIndex={0} role="region" aria-label="MiVoice Business SMDR options table" className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-medium w-10">#</th>
                        <th className="text-left px-4 py-2.5 font-medium min-w-[260px]">Field Name</th>
                        <th className="text-left px-4 py-2.5 font-medium whitespace-nowrap">Default Value</th>
                        <th className="text-left px-4 py-2.5 font-medium whitespace-nowrap">Required Value</th>
                        <th className="text-left px-4 py-2.5 font-medium min-w-[300px]">MCX Notes &amp; Guidance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--glass-line)]">
                      {filteredGuidelines.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                            No MiVB SMDR options match the current filter.
                          </td>
                        </tr>
                      ) : (
                        filteredGuidelines.map((row) => {
                          const rowNum = MIVB_SMDR_GOLDEN_RULES.indexOf(row) + 1;
                          const reqClass =
                            row.requiredVal === 'No'
                              ? 'text-amber-700 dark:text-amber-300 font-semibold'
                              : row.requiredVal === 'No/Yes'
                                ? 'text-sky-700 dark:text-sky-300 font-semibold'
                                : row.requiredVal
                                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                  : 'text-slate-400 dark:text-slate-500';
                          return (
                            <tr key={row.field} className="hover:bg-[var(--glass-hover)] align-top">
                              <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {rowNum}
                              </td>
                              <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-slate-100">
                                {row.field}
                              </td>
                              <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                {row.defaultVal || '—'}
                              </td>
                              <td className={`px-4 py-2.5 font-mono whitespace-nowrap ${reqClass}`}>
                                {row.requiredVal || '—'}
                              </td>
                              <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300 leading-relaxed">
                                {row.notes || <span className="text-slate-400 dark:text-slate-500">—</span>}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* 04. PH Numbering & Tariff Rating */}
          {activeSection === 'rating' && (
            <div className="space-y-4">
              <section className="glass-panel p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      04. Philippine Numbering Classification &amp; Rating Engine
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      Compliant with Philippine NTC 8-digit Metro Manila (<span className="font-mono">02</span>) and 7-digit provincial numbering across 37+ active area codes.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('tariffs')}
                    className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                  >
                    <span>Open Tariff Plans</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="glass-subsurface rounded-[14px] p-3.5 space-y-1.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Dialing Modes (User Dialed vs SMDR Trunk Digits)
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      <span className="font-medium text-slate-800 dark:text-slate-200">User Dialed:</span> Expects the configured Trunk Access Code (default <span className="font-mono">9</span>) at the start and strips it before classification.<br />
                      <span className="font-medium text-slate-800 dark:text-slate-200">SMDR Trunk Digits:</span> Handles ARS-stripped digits directly and normalizes <span className="font-mono">+63</span> / <span className="font-mono">0063</span> prefixes into domestic <span className="font-mono">0</span>-prefixed numbers.
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-[14px] p-3.5 space-y-1.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Destination Categories &amp; Zero-Rating Rules
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      Numbers match in priority order: <span className="font-mono">SPECIAL_SERVICE</span> (<span className="font-mono">911, 117, 143, 122, 166</span>) &rarr; <span className="font-mono">TOLL_FREE</span> (<span className="font-mono">1800...</span>) &rarr; <span className="font-mono">IDD</span> (<span className="font-mono">00...</span>) &rarr; <span className="font-mono">MOBILE</span> (11-digit <span className="font-mono">09XXXXXXXXX</span>) &rarr; <span className="font-mono">LOCAL</span> (matches PBX home area) or <span className="font-mono">NDD</span> (other PH NTC area code). Internal, Private Tie-Trunk, Unanswered, and standard Inbound calls are rated <span className="font-mono font-semibold">FREE (₱0.00)</span>.
                    </p>
                  </div>
                </div>
              </section>

              <section className="glass-panel p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Tariff Hierarchy &amp; Exact Centavo Rating Formula
                </h3>
                <div className="text-xs text-slate-700 dark:text-slate-300 space-y-2">
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">1. Tariff Plan Resolution Priority: </span>
                    Assigned <span className="font-medium">SIP Trunk Group Tariff Plan</span> &rarr; <span className="font-medium">PBX Controller Default Plan</span> &rarr; <span className="font-medium">Enterprise Default Plan</span> (overridden immediately to <span className="font-mono">FREE</span> if the trunk group type is <span className="font-mono">private</span>).
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">2. Base Cost Calculation: </span>
                    If duration &ge; <span className="font-mono">minDurationSec</span>, add <span className="font-mono">connectionFee + initialCharge</span> for the first <span className="font-mono">initialIntervalSec</span>. Any remaining seconds divide by <span className="font-mono">subsequentIntervalSec</span> using either <span className="font-mono">ceil</span> (whole-interval rounding) or <span className="font-mono">proportional</span> (exact rational rounding), then enforce <span className="font-mono">minimumCharge</span> floor.
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">3. Subscriber Charge &amp; VAT: </span>
                    <span className="font-mono">subscriberCharge = round(baseCost &times; (100 + markupPct) / 100) + fixedFee</span>, followed by <span className="font-mono">tax = round(subscriberCharge &times; taxPct / 100)</span>.
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">4. Business Timezone for Active Rate Versions: </span>
                    When saving or publishing a rate version, refreshing the active published version, or running a re-rate with a current-active tariff override, MiCAS resolves &ldquo;today&rdquo; in <span className="font-medium">PBX Site Timezone</span> &rarr; <span className="font-medium">Site Timezone</span> &rarr; <span className="font-medium">Enterprise Timezone</span> (fallback <span className="font-mono">Asia/Manila</span>) instead of UTC.
                  </div>
                </div>

                <div className="glass-subsurface rounded-[14px] p-3.5 text-xs space-y-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Worked Example (135s Mobile Call · 60s/60s @ ₱6.50 · 20% Markup · ₱1.00 Fixed Fee · 12% VAT)
                  </div>
                  <div className="font-mono text-slate-600 dark:text-slate-300 tabular-nums leading-relaxed">
                    Initial 60s = ₱6.50 · Remaining 75s = ceil(75/60) = 2 intervals &times; ₱6.50 = ₱13.00 &rarr; Base Cost = ₱19.50<br />
                    Markup 20% = ₱3.90 + ₱1.00 fixed fee &rarr; Subscriber Charge = ₱24.40 · VAT (12%) = ₱2.93 &rarr; Total Incl. VAT = ₱27.33
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* 05. Billing Periods, Chargebacks & Alerts */}
          {activeSection === 'billing' && (
            <div className="space-y-4">
              <section className="glass-panel p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      05. Billing Periods, Cost Centers &amp; Chargebacks
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      Financial controls that protect closed monthly statements while allowing live re-rating of open periods.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('accounting')}
                    className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                  >
                    <span>Open Call Accounting</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="glass-subsurface rounded-[14px] p-3.5 space-y-1.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">Open vs Locked Periods</div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      Re-rating, markup bulk updates, and backdated tariff versions only recalculate calls in <span className="font-medium text-slate-800 dark:text-slate-200">Open</span> periods. Once a month-end statement is reconciled and <span className="font-medium text-slate-800 dark:text-slate-200">Locked</span>, historical call charges and adjustments cannot be overwritten.
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-[14px] p-3.5 space-y-1.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">Account Codes &amp; Adjustments</div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      Dialed MiVB Account Codes link calls case-insensitively to projects, client matters, and Cost Centers (<span className="font-medium text-slate-800 dark:text-slate-200">Billable</span> vs <span className="font-medium text-slate-800 dark:text-slate-200">Non-Billable</span>). Billing Administrators can also post positive or negative manual Adjustments with an audit reason.
                    </p>
                  </div>
                </div>

                <div className="glass-subsurface rounded-[14px] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Chargeback by Department (Read-Only Summary)
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                    The <span className="font-medium text-slate-800 dark:text-slate-200">Chargeback by department</span> table is a live-calculated summary built from your configured departments, rated calls, and approved adjustments — rows cannot be edited or deleted directly inside Call Accounting. To edit or remove departments and cost centers, go to <span className="font-medium text-slate-800 dark:text-slate-200">Organization &rarr; Structure &amp; Sites</span> (System Administrator). To change a department’s billed amount for an open period, post a credit or charge under <span className="font-medium text-slate-800 dark:text-slate-200">Adjustments</span> (Billing Administrator).
                  </p>
                </div>

                <div className="glass-subsurface rounded-[14px] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Carrier Invoice Reconciliation (Call Accounting)
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                    Upload carrier invoice CSVs for any open billing period with flexible column mapping and PH number normalization. MiCAS matches lines one-to-one against rated SMDR <span className="font-medium text-slate-800 dark:text-slate-200">base cost before markup and tax</span> using configurable time, duration, and amount tolerances (including a ±1 day boundary window for clock skew), flags variances / carrier-only / SMDR-only exceptions, supports inline and bulk resolution notes, and warns before locking a period with unreconciled or disputed items. For transfers, MiCAS uses the linked external leg’s start time when available. Caller and trunk help distinguish equally close matches. Export results as CSV includes all pages matching your filters and search. When several invoices cover the same call, the period total uses its latest reconciled cost once. Each batch retains its own review queue.
                  </p>
                </div>
              </section>

              <section className="glass-panel p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Automated Toll-Fraud &amp; Exception Alert Rules
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('alerts')}
                    className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                  >
                    <span>Open Alerts</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
                <div tabIndex={0} role="region" aria-label="Automated alert rules table" className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface border-b text-slate-600 dark:text-slate-400">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Alert Rule</th>
                        <th className="text-left px-3 py-2 font-medium">Trigger Condition</th>
                        <th className="text-left px-3 py-2 font-medium">Configurable Unit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                      {[
                        ['High-Cost Single Call', 'Subscriber charge meets or exceeds threshold.', 'PHP'],
                        ['Long Duration Call', 'Call talk duration meets or exceeds threshold.', 'Minutes'],
                        ['International IDD Call', 'Any correlated outbound call classified as IDD.', 'Toggle On/Off'],
                        ['After-Hours Outbound Call', 'Outbound call placed on Sat/Sun or before 07:00 / from 20:00 onward.', 'Toggle On/Off'],
                        ['Repeated Destination', 'Same normalized outbound number dialed at least N times on one PBX.', 'Call count (>= 2)'],
                        ['Department Spend Limit', 'Cumulative subscriber charges reach the department limit during call processing.', 'PHP'],
                        ['Unrated Call Exception', 'Answered outbound call has no applicable tariff. Off by default.', 'Toggle On/Off'],
                      ].map(([rule, cond, unit]) => (
                        <tr key={rule}>
                          <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">{rule}</td>
                          <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{cond}</td>
                          <td className="px-3 py-2 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">{unit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="glass-subsurface rounded-[14px] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Direct SMTP Delivery, Webhooks &amp; Retry Log
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                    System and Super Administrators configure <span className="font-medium text-slate-800 dark:text-slate-200">Direct SMTP Delivery</span> (with local sendmail fallback when disabled) and <span className="font-medium text-slate-800 dark:text-slate-200">Webhook Endpoints</span> (HMAC-SHA256 signed JSON, Slack, or Microsoft Teams) directly on the <span className="font-medium text-slate-800 dark:text-slate-200">Alerts</span> page. Secrets are stored encrypted or read from server environment variables (<span className="font-mono">SMDR_SMTP_PASSWORD</span>, <span className="font-mono">SMDR_WEBHOOK_SECRET</span>, <span className="font-mono">SMDR_SECRETS_KEY</span>), PBX collector connect/disconnect alerts are rate-limited with a 10-minute cooldown, and failed deliveries retry automatically up to 3 times with exponential backoff plus a manual <span className="font-medium text-slate-800 dark:text-slate-200">Retry</span> button in the delivery log.
                  </p>
                </div>
              </section>
            </div>
          )}

          {/* 06. Roles & Permissions (RBAC) */}
          {activeSection === 'rbac' && (
            <section className="glass-panel p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    06. Role-Based Access Control (RBAC) Matrix
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Permissions are enforced server-side on every API route. Your signed-in role is <span className="font-semibold text-slate-900 dark:text-slate-100">{userRole}</span>.
                  </p>
                </div>
                {canAccessAdminAudit && (
                  <button
                    type="button"
                    onClick={() => onNavigate('admin')}
                    className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                  >
                    <span>Manage Users</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div tabIndex={0} role="region" aria-label="Role-based access control matrix" className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="glass-subsurface border-b text-slate-600 dark:text-slate-400">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Role</th>
                      <th className="text-left px-3 py-2 font-medium">Data Scope</th>
                      <th className="text-left px-3 py-2 font-medium">Calls &amp; Reports</th>
                      <th className="text-left px-3 py-2 font-medium">Accounting &amp; Tariffs</th>
                      <th className="text-left px-3 py-2 font-medium">PBX &amp; Organization</th>
                      <th className="text-left px-3 py-2 font-medium">Audit &amp; Admin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                    {RBAC_ROWS.map((r) => {
                      const isCurrent = r.role === userRole;
                      return (
                        <tr
                          key={r.role}
                          className={isCurrent ? 'bg-[var(--accent-soft)]' : 'hover:bg-white/40 dark:hover:bg-white/5'}
                        >
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">{r.role}</span>
                            {isCurrent && (
                              <span className="ml-1.5 text-[11px] font-medium text-[var(--dashboard-accent)]">
                                (Your Role)
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-slate-700 dark:text-slate-300">{r.scope}</td>
                          <td className="px-3 py-2.5 text-slate-600 dark:text-slate-400">{r.callsReports}</td>
                          <td className="px-3 py-2.5 text-slate-600 dark:text-slate-400">{r.accountingTariffs}</td>
                          <td className="px-3 py-2.5 text-slate-600 dark:text-slate-400">{r.pbxOrg}</td>
                          <td className="px-3 py-2.5 text-slate-600 dark:text-slate-400">{r.auditAdmin}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="glass-subsurface rounded-[14px] p-3.5 text-xs text-slate-600 dark:text-slate-400 space-y-1.5">
                <div>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">Fail-Closed Department Scoping: </span>
                  Accounts with the <span className="font-medium">Department Manager</span>, <span className="font-medium">Supervisor</span> or <span className="font-medium">Employee</span> role require an assigned Department. If unassigned, queries fail closed (0 call records and 403 on individual call/report artifacts) to prevent cross-department data exposure.
                </div>
                <div>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">Self-Service Password Change &amp; Admin Reset: </span>
                  Every signed-in user can rotate their own password anytime via <span className="font-medium text-slate-800 dark:text-slate-200">Change Password</span> in the sidebar footer. Super Administrators can also reset any operator password in Administration &rarr; Users &amp; Access. Both actions increment the account token version so older sessions on other browsers are signed out immediately.
                </div>
              </div>
            </section>
          )}

          {/* 07. Audit Logs, Backups & Operations */}
          {activeSection === 'ops' && (
            <div className="space-y-4">
              <section className="glass-panel p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[var(--dashboard-accent)]" aria-hidden="true" />
                    <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      07. Audit Trails, Backups &amp; System Health
                    </h2>
                  </div>
                  {canAccessAdminAudit && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onNavigate('audit')}
                        className="glass-btn-secondary px-3 py-1.5 text-xs font-medium"
                      >
                        Open Audit Logs
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate('admin')}
                        className="glass-btn-secondary px-3 py-1.5 text-xs font-medium"
                      >
                        Open Administration
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="glass-subsurface rounded-[14px] p-3.5 space-y-1.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Audit Logs &amp; Peer Change Tracking
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      Every security event, configuration change, login, user creation/deactivation, tariff/rate-version edit, billing lock, carrier reconciliation action, PBX modification, trunk/account mapping, SMDR import, notification test/update, report export, and backup restore is stamped with UTC time, username, action, entity type, and change summary. In <span className="font-medium text-slate-800 dark:text-slate-200">Audit Logs</span>, click <span className="font-medium text-slate-800 dark:text-slate-200">Other Users Only</span> + <span className="font-medium text-slate-800 dark:text-slate-200">Changes Only</span> to review actions made by other administrators, or export CSV.
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-[14px] p-3.5 space-y-1.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      SQLite Snapshots &amp; Verified Database Restore
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      Scheduled backups ending in .db.enc must be decrypted offline before web restore. Download Backup creates one unencrypted SQLite snapshot on the server. If the transfer fails, use Retry download or choose Download beside that snapshot. If creation is unconfirmed, check the file list before trying again.
                    </p>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      In Administration &rarr; Backups, only Super Administrators can create consistent SQLite snapshots, download <span className="font-mono">.db</span> archives, or upload a trusted <span className="font-mono">.db</span>, <span className="font-mono">.sqlite</span>, or <span className="font-mono">.sqlite3</span> backup (up to 50 MiB) to restore. In the backup table, <span className="font-medium text-slate-800 dark:text-slate-200">Check on upload</span> means the file meets name and size checks; <span className="font-medium text-slate-800 dark:text-slate-200">Archive only</span> (<span className="font-mono">.tar.gz</span>) and <span className="font-medium text-slate-800 dark:text-slate-200">Exceeds upload limit</span> files cannot be uploaded for restore. During restore, MiCAS checks SQLite integrity and foreign keys, upgrades a temporary copy, verifies required tables and columns, and saves a pre-restore checkpoint before replacing the live database. Pending notifications and enabled report schedules in the restored backup may resume. Everyone must sign in again with an account from the backup; if the connection drops before confirmation, check <span className="font-medium text-slate-800 dark:text-slate-200">Audit Logs</span> for <span className="font-mono">RESTORE_BACKUP</span> and <span className="font-medium text-slate-800 dark:text-slate-200">Backups</span> for the checkpoint before retrying.
                    </p>
                  </div>
                </div>

                <div className="glass-subsurface rounded-[14px] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Automated Data Retention &amp; Compressed Archival (.json.gz)
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                    In Administration &rarr; Backups, configure day-based retention thresholds for Raw SMDR lines, Logical Call Records, Alerts &amp; PBX Events, Audit Logs, and maximum retained <span className="font-mono">.db</span> snapshots. Use <span className="font-medium text-slate-800 dark:text-slate-200">Preview Impact</span> to check counts before purging. Resolved quarantine records use the Alerts &amp; Events cutoff. Their source captures must also meet the Raw SMDR cutoff before removal. Open entries protect their own captures. A manual run uses the values in the form once. Save the policy separately to change the daily schedule. If another administrator edits the saved policy, compare the settings before keeping your draft or loading theirs. If the eligible records or files change before you confirm a manual run, review the new preview and confirm again. Calls belonging to <span className="font-medium text-slate-800 dark:text-slate-200">Open</span> billing periods are always skipped and preserved, and when <span className="font-medium text-slate-800 dark:text-slate-200">Archive to .json.gz Before Purge</span> is enabled, rows are written to downloadable gzipped JSON bundles before deletion.
                  </p>
                </div>

                <div className="glass-subsurface rounded-[14px] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Workspace Appearance &amp; Login Phone Controls
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                    Choose <strong>Workspace appearance</strong> in the top bar to preview a color mode, accent, blur and opacity. Save changes to use them on any device with your account. Choose <strong>Restore workspace defaults</strong> and save to follow the shared settings again. The sun or moon button saves your personal color mode immediately.
                  </p>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                    Under <strong>Administration &rarr; System &amp; Appearance</strong>, administrators set defaults for the Glass workspace and login phone sound. If your account has personal settings, choose <strong>Preview workspace defaults</strong> to review the shared appearance. Save to follow the defaults, or cancel to keep your preferences. The sign-in phone’s color and sound controls apply only to that browser.
                  </p>
                </div>

                <div className="glass-subsurface rounded-[14px] p-3.5 text-xs space-y-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    System Diagnostics &amp; Commissioning Reference
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                    Run <span className="font-medium text-slate-800 dark:text-slate-200">Run System Check</span> inside Administration &rarr; System &amp; Appearance to verify SQLite integrity (<span className="font-mono">quick_check=ok</span>, WAL journal mode), writable spool/backup/archive/export directories, active TCP collectors, unresolved SMDR quarantine count, open billing periods, the <span className="font-medium text-slate-800 dark:text-slate-200">Node.js Runtime</span> (targeting Node.js 26 LTS; 22.12+ supported), and whether <span className="font-mono">SMDR_SESSION_SECRET</span> and <span className="font-mono">SMDR_SECRETS_KEY</span> are configured (pass/warn status only — secret values are never displayed). The <span className="font-medium text-slate-800 dark:text-slate-200">Commissioning</span> tab tracks your 5-step go-live wizard, acceptance sign-offs (saved server-side with a last-saved timestamp; read-only for Auditors), and searchable Mitel MiVB SMDR Golden Rules.
                  </p>
                </div>

                <div className="glass-subsurface rounded-[14px] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Timestamps &amp; Time Zone Conventions
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                    Server event timestamps in <span className="font-medium text-slate-800 dark:text-slate-200">Alerts</span>, <span className="font-medium text-slate-800 dark:text-slate-200">Reports History</span>, <span className="font-medium text-slate-800 dark:text-slate-200">Administration</span>, <span className="font-medium text-slate-800 dark:text-slate-200">SMDR Inspector</span>, <span className="font-medium text-slate-800 dark:text-slate-200">Call Detail Drawer</span>, <span className="font-medium text-slate-800 dark:text-slate-200">Call Accounting</span> short dates, and <span className="font-medium text-slate-800 dark:text-slate-200">PBX Systems</span> (&ldquo;since &hellip;&rdquo;) display in your browser&rsquo;s local time zone with a short zone label where applicable. <span className="font-medium text-slate-800 dark:text-slate-200">Audit Logs</span> uses <span className="font-mono">UTC</span>. <span className="font-medium text-slate-800 dark:text-slate-200">Extensions &amp; History</span> uses the enterprise time zone (fallback Asia/Manila). Stored call start times reflect the controller&rsquo;s wall-clock timestamp. Server tariff rating (&ldquo;today&rdquo; for active rate versions) uses <span className="font-medium text-slate-800 dark:text-slate-200">Site Timezone</span> &rarr; <span className="font-medium text-slate-800 dark:text-slate-200">Enterprise Timezone</span> (fallback <span className="font-mono">Asia/Manila</span>).
                  </p>
                </div>
              </section>
            </div>
          )}

          {/* 08. Troubleshooting & FAQ */}
          {activeSection === 'faq' && (
            <div className="space-y-3">
              <div className="glass-panel p-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Wrench className="w-4 h-4 text-[var(--dashboard-accent)]" aria-hidden="true" />
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      08. Troubleshooting &amp; Frequently Asked Questions
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Diagnostic steps for common SMDR, classification, billing, and connectivity symptoms.
                    </p>
                  </div>
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {filteredFaqs.length} topic(s)
                </span>
              </div>

              {filteredFaqs.length === 0 ? (
                <div className="glass-panel p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No FAQ entries matched your search query.
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredFaqs.map((item) => (
                    <div key={item.q} className="glass-panel p-4 space-y-1.5">
                      <div className="flex items-start gap-2">
                        <HelpCircle className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0 mt-0.5" aria-hidden="true" />
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.q}</h3>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 pl-6">
                        <span className="font-medium text-slate-700 dark:text-slate-300">Symptom: </span>
                        {item.symptom}
                      </div>
                      <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300 pl-6">
                        <span className="font-medium text-slate-900 dark:text-slate-100">Resolution: </span>
                        {item.fix}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
