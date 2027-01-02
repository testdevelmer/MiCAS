# MiCAS — Mitel MiVoice Business Call Accounting

MiCAS is an enterprise call accounting, real-time SMDR collection, Philippine dialing classification, and carrier-neutral tariff rating platform for **Mitel MiVoice Business (MiVB)** systems, built to run natively on **Ubuntu Server (22.04 / 24.04 / 26.04 LTS)** and **Debian (12 / 13)** without Docker.

---

## Web UI Overview

The screenshots show MiCAS with sample call data.

| Operations Dashboard | Call Records |
| :--- | :--- |
| ![MiCAS operations dashboard](docs/screenshots/dashboard-overview.jpg) | ![MiCAS call records](docs/screenshots/call-records.jpg) |
| Call activity, carrier cost, internal charges, and collector health | Direction summaries, call filters, and rated records |

| Tariff Plans | Administration & Data Retention |
| :--- | :--- |
| ![MiCAS tariff plans and price preview](docs/screenshots/accounting-tariffs.jpg) | ![MiCAS data retention and archive settings](docs/screenshots/admin-retention.jpg) |
| Carrier rates, markup, VAT, and price previews | Automatic retention policy, archive settings, and dry-run impact preview |

### Key Enterprise Capabilities

- **Mitel MiVoice Business SMDR Engine:** Auto-detects all 8 fixed-width formats (`90–207` chars), stitches multi-leg transfers via Call ID / Associated Call ID, buffers raw captures on disk, and quarantines malformed records for inspection.
- **Philippine NTC Classification & Carrier-Neutral Rating:** Classifies `LOCAL`, `NDD`, `MOBILE`, `IDD`, `TOLL_FREE`, and `PRIVATE` tie-trunks, calculates base carrier cost, subscriber markup, fixed fees, and VAT, and enforces locked monthly billing periods.
- **Automated Data Retention & Archival:** Configurable daily lifecycle scheduler for raw SMDR lines, closed-period call records, alerts/events, audit logs, and `.db` backup rotation — writing downloadable `.json.gz` archive bundles before purging while automatically protecting open billing periods.
- **Account Security & RBAC:** 8 granular operator roles with fail-closed department scoping, `HttpOnly` session cookies, self-service password change for all operators, Super Administrator password resets with instant session revocation, and full peer-change Audit Logs.
- **Call Volume Trends & Analytics:** Interactive hourly and per-extension volume trends in **Call Accounting** powered by backend aggregations with exact billable vs. non-billable duration/charge splits, metric-aware peak-hour rankings, and direct drill-down into **Call Records** (including unassigned extensions).
- **25 Built-in Reports & Fraud Alerts:** Preview and export CSV / Excel (`.xlsx`) / PDF reports plus automated alerts for high-cost calls, long duration, IDD, after-hours activity, repeated destinations, and department spend limits, with Direct SMTP delivery and HMAC-signed webhooks.

---

## Production deployment

MiCAS runs as one Node.js process with a persistent SQLite data directory. The production entry point starts with empty call records and disables the SMDR simulator by default. The native installer targets **Node.js 26 LTS** (Node.js 22.12 or later is supported for existing environments). Run MiCAS on a host that can reach your MiVoice Business controllers.

### Native Ubuntu or Debian service

Run this single command on a fresh Ubuntu or Debian server with `systemd` and `sudo` access. The [installer](scripts/install.sh) downloads MiCAS from `https://github.com/testdevelmer/MiCAS` over HTTPS without requiring a GitHub account or SSH key:

```bash
curl -fsSL https://raw.githubusercontent.com/testdevelmer/MiCAS/main/scripts/install.sh | sudo bash
```

To pass installer flags (for example `--domain micas.example.com`, `--port 3100`, `--branch main`, or `--no-nginx`), use `bash -s --`:

```bash
curl -fsSL https://raw.githubusercontent.com/testdevelmer/MiCAS/main/scripts/install.sh | sudo bash -s -- --domain micas.example.com
```

If `curl` is not installed yet on a minimal server image, run `sudo apt-get update && sudo apt-get install -y curl` first. If you already have a local checkout, run `sudo bash scripts/install.sh` from its root.

The installer downloads Node.js and npm when needed, installs the native build tools and locked npm dependencies, and builds MiCAS. It configures Nginx, the systemd service, and daily SQLite backups, then checks the service and prints the web URL. It keeps the database at `/var/lib/smdr-insight` and stores the session secret in `/etc/smdr-insight/secrets.env`. For production HTTPS, replace the Nginx template's locally generated certificate with one trusted by your clients.

Rerun the same one-line command anytime to upgrade to the latest commit while preserving the database, secrets, and internal port. Use `--upgrade` to stop if the application or secrets file is missing. Repeat `--domain`, `--port`, or `--no-nginx` options when upgrading if customized.

MiCAS persists its 15-minute login failure windows in SQLite across restarts with the same `SMDR_SESSION_SECRET`. Ten failures for one account from an address or fifty for the address trigger throttling. A successful sign-in clears only the account window. Rotating the session key resets these keyed identifiers.

Setting `SMDR_REQUIRE_ADMIN_MFA=true` prompts privileged users to enroll. Users without MFA can still sign in. Once enrolled, users must present a valid second factor at sign-in.

### Build and run without systemd

```bash
npm ci --include=dev
npm run build
npm prune --omit=dev
cp .env.example .env
chmod 600 .env
# Configure the secrets described below before starting MiCAS.
npm start
```

For a fresh database, set `SMDR_BOOTSTRAP_TOKEN` in the protected environment file to an independent value generated with `openssl rand -hex 24`. This includes development. Keep the token out of logs and URLs. A missing token blocks first setup. Existing accounts do not need it to sign in.

Before running `npm start`, set `SMDR_SESSION_SECRET` and `SMDR_SECRETS_KEY` in `.env` using `openssl rand -hex 32` (the native installer generates both automatically in `/etc/smdr-insight/secrets.env` so UI-saved SMTP passwords and webhook signing secrets persist across restarts). Set `SMDR_DATA_DIR` to an existing or creatable, persistent directory writable by the service user. MiCAS listens on `127.0.0.1:3000` by default. Set `SMDR_HTTP_HOST` and `PORT` when your deployment supplies its own network boundary and reverse proxy.

## Local Development

Use **Node.js 26 LTS** (minimum Node.js 22.12). Run `npm ci` to install the locked dependencies and `npm run dev` to start MiCAS at `http://localhost:3000`. Development binds to loopback by default. For a remote development proxy, set `SMDR_HTTP_HOST` explicitly and allow the specific proxy hostname with `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`. Every startup path initializes a new database with an empty directory and no sample calls or scheduled recipients. Test fixtures are excluded from native installations. Set `SMDR_ENABLE_SIMULATOR=true` only for deliberate simulator testing. Upgrades and restarts preserve existing data, including any previously imported samples.

Run `npm run lint`, `npm test`, and `npm run build` to validate changes. Report definitions can save filters, columns, date range, and grouping. Detail previews show up to 500 calls in batches of 100. **Copy CSV** copies the preview, and downloads include all matching rows. **Open in Call Records** preserves the report template and filters across reloads. Use **Clear scope** to remove the template and drill-through restrictions. Dashboard and Reports compare a bounded range with the immediately preceding range of equal length. Trunk Concurrency Analysis uses reported SMDR leg intervals and shows recorded channel occupancy at or above 80% of configured capacity.

Existing Linux installations continue to use their current systemd units, settings directory, and SQLite database filename when upgraded to MiCAS.

### Optional browser checks

After `npm run build`, run `python3 tests/browser_smoke.py` with Python Playwright and Chromium installed (`python3 -m pip install playwright` in a virtual environment, then `python3 -m playwright install chromium`). Set `CHROMIUM_PATH` to use an existing Chromium executable. The test starts a loopback server with a temporary database and collection disabled. It uses disposable schedules and runs an export without a live mail transport. It checks dashboard resizing, color preferences, alert navigation, call filters, CSV downloads and mobile navigation. It also tests report preview recovery, mobile report selection, drill-through totals, chart recovery after a failed request, re-rating, billing adjustments across periods and changing audit filters during an export. Schedule checks cover site selection, recipient editing, run history recovery and narrow screens.

Run `python3 tests/browser_smoke.py --layouts` separately to check the main navigation and tabs in light and dark modes at 320, 768 and 1440 pixels. It checks for horizontal page overflow, view failures, unexpected theme changes and unnamed form controls in the main content.

## Operations dashboard

Use the global site filter and dashboard date controls to scope traffic, spending, and recent calls. Live mode refreshes the same backend view every 15 seconds. Select a recent call to open its stored details, or switch the main chart between Calls and Spend.

### Workspace appearance

Open the palette beside the sun or moon in the top bar. Preview the accent, light or dark mode, backdrop blur and Glass opacity, then choose **Save changes** to keep them with your account across browsers. **Cancel** or Escape discards the preview. The sun or moon shortcut saves your mode immediately. To follow all shared defaults again, choose **Restore workspace defaults** and save.

Administrators set defaults in **Administration → System & Appearance**. Settings you have not customized continue to follow those defaults. All workspaces use Glass. Existing installations switch to Glass automatically while keeping the saved accent, mode, blur, opacity and login phone sound. The sign-in phone's light and sound buttons save preferences only in the current browser.

## Scheduled reports

Every report in **Reports → Summary** charts the filtered results. Choose a metric to compare the top five groups, inspect a day or hour on the trend line, or switch between peak calls and occupied channels for trunk concurrency. Expand a bar to see details. On individual call reports, route bars open the underlying records. Select a ring segment or legend entry to inspect calls by destination or site. These charts use all matching calls, even when the detail preview is limited to 500 rows.

In Reports, choose **Monthly department chargeback**, **Weekly call exceptions**, or a saved report. Scheduled exports cover the previous completed calendar period and run at 06:00 in the enterprise time zone. Weekly periods start Monday. Previously saved schedules require **Enable runs** before automatic execution begins. **Run now** executes the schedule outside that cadence and shows its result in **History**.

Configure **Direct SMTP Delivery** and HMAC-signed **Webhook Endpoints** under **Alerts**. To fall back to a local mail relay instead of Direct SMTP, set `SMDR_REPORT_SENDMAIL` to a sendmail-compatible executable (such as `/usr/sbin/sendmail`) and `SMDR_REPORT_FROM` to the sender address in `/etc/smdr-insight/secrets.env` and restart the service. With no mail transport configured, MiCAS still saves the export and records the delivery status as unconfigured. Submission history reflects acceptance by the configured mail transport.

## First-Time Setup

After installation, open the MiCAS HTTPS address and complete the setup wizard.

1. Retrieve the setup token locally from `/etc/smdr-insight/secrets.env` as root (or your protected environment file). Enter it in the HTTPS setup wizard to create the **Super Administrator**. Setup closes once the account exists.
2. Enter your **Company Name** and the **MiVoice Business Location** and **IP Address**. The default MiVB SMDR port is `1752`.
3. Enable collection for the configured controller under **PBX Systems** and confirm an actual capture in **SMDR Inspector → Live Verification**. Review the starter tariff rules before using reports for billing.

---

## Service Management & Operations

- **Check service status:** `sudo systemctl status smdr-insight`
- **Follow live logs:** `sudo journalctl -u smdr-insight -f`
- **Restart service:** `sudo systemctl restart smdr-insight`
- **Run manual DB backup:** `sudo systemctl start smdr-insight-backup.service`
- **Check application readiness:** `curl --fail http://127.0.0.1:3000/api/v1/health`
- **Run system diagnostics:** Open **Administration → System & Appearance → Run System Check** to verify SQLite integrity, writable directories, PBX collectors, quarantine queue, billing state, **Node.js Runtime** (Node.js 26 LTS target; 22.12+ supported), and `SMDR_SESSION_SECRET` / `SMDR_SECRETS_KEY` status (configured/missing only).

### Scheduled backup protection

The native installer enables encryption for daily backups on new installs and upgrades unless an operator explicitly set `SMDR_BACKUP_ENCRYPT=false`. It preserves an existing passphrase and generates a random one if needed. Keep a protected off-host copy of `/etc/smdr-insight/secrets.env` separate from snapshots. Preserve previous keys when rotating them. The backup passphrase decrypts the snapshot. The original `SMDR_SECRETS_KEY` is also needed for enrolled authenticators and stored application secrets.

For a manually configured timer, provide `SMDR_BACKUP_ENCRYPT=true` and a dedicated random `SMDR_BACKUP_PASSPHRASE` through the service environment. The backup script stops if encryption is selected or left at its default and the passphrase is missing. After upgrading, run the service once and confirm a new `.db.enc` entry in Administration → Backups. Protect existing plaintext snapshots, web snapshots, pre-restore checkpoints and the live database with encrypted storage.

To recover a trusted timer snapshot, use a private directory on an isolated encrypted volume. OpenSSL will prompt for the saved backup passphrase. Verify the source and integrity of the file independently because this OpenSSL format does not authenticate the file.

```bash
umask 077
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in snapshot.db.enc -out recovered.db
sqlite3 -readonly -bail recovered.db 'PRAGMA quick_check; PRAGMA foreign_key_check;'
```

Proceed only if decryption succeeds and the SQLite checks return just `ok`. Use the recovered database for the restore below. Remove the temporary plaintext copy after verification. To test encryption without touching live data, run `bash tests/backup-roundtrip.sh` with SQLite and OpenSSL installed.

### Restoring a database

See the [API access matrix](docs/ACCESS_CONTROL.md) for all eight roles. Only **Super Administrators** can create, download or restore database snapshots in the application. Keep snapshots private. They include operator accounts and password hashes. Service-managed backups run independently.

Use **Administration → Backups → Choose Backup File** to select a trusted MiCAS SQLite snapshot (`.db`, `.sqlite` or `.sqlite3`, up to 50 MiB). **Check on upload** means the file meets the name and size requirements. MiCAS checks its database integrity and schema during restore. Compressed archives cannot be uploaded here.

Before confirming, check the filename and make sure you can sign in with an account from the backup. Pending notifications and enabled report schedules in the restored database can resume. For a recovery drill, use an isolated environment without live mail, webhook or PBX connections.

MiCAS pauses collection, saves a pre-restore checkpoint and replaces the database. Sign in again or complete first-time setup when prompted. Check **PBX Systems** for collector status. If the connection drops before confirmation, check **Audit Logs** for `RESTORE_BACKUP` and **Backups** for the checkpoint before retrying.

### Department access after an upgrade

Supervisors, Department Managers and Employees need an assigned department. A Super Administrator can set it in **Administration → Operator Accounts & Roles**. Unassigned operators see no department calls, reports or alerts. Changing an assignment ends the operator’s current sessions. Auditors and Report Viewers retain enterprise-wide read access.

### Importing employees

In **Organization → Employees & Import**, choose **Bulk CSV Import**. Select the employee site and the PBX that serves the extensions, then paste CSV or tab-separated rows. The header is optional. Without it, use the column order below. Leave unused cells empty and keep leading zeroes in extension numbers.

```csv
employeeCode,fullName,email,department,extension
EMP-101,"Santos, Maria",maria@example.com,Finance,0042
EMP-102,Jamie Cruz,,Operations,
```

MiCAS creates missing departments at the selected site. After a partial import, only skipped rows remain in the editor. Correct them and submit again. If a number is already in use, manage its holder in **Extensions & History**. Use that tab for employees with several extensions. Assignment dates cover whole UTC days, including the end date. A same-day correction replaces the holder for that day.

In **Extensions & History**, select the extension number, review the employee and start date, then choose **Save Extension**. Selecting **Unassigned** and saving ends the current assignment today and preserves any scheduled handoff. Operators with enterprise-wide access can open **View history** to check past, current and scheduled holders. Department-scoped operators see only currently assigned extensions in their department.

### Checking billing after an upgrade

**Call Accounting** counts each call once per billing period, including departments with several cost centers. Enterprise totals include an **Unassigned** row when calls lack a department. General credits and debits stay separate. Opening a statement’s calls resets the site filter to all sites so the list matches the statement. Department permissions still apply.

**Re-rate Open Period** in Call Accounting updates the selected month. In **Tariff Plans**, the button names the newest open month and applies to all plans for that month. Trunk synchronization still covers all open calls. The audit log records the scope of manual re-rating. For transfers, the earliest reported start determines the billing period and tariff date. The charge links to the leg that supplied the billable duration.

**Markup change preview** shows the VAT-inclusive total for the selected month and call type. Review the affected rules before choosing **Confirm markup**. This updates active rules across all plans and country profiles, but only re-rates matching open calls in the selected month. If the preview expires, refresh it and check the new total. If a save succeeds but the page cannot reload, choose **Refresh billing data** to retrieve the result without submitting again.

The initial billing month and the tariff editor’s **Today** shortcut use the enterprise calendar. Check the enterprise time zone when commissioning a new system.

When reviewing a carrier CSV, check the skipped-row count and sample errors before locking the month. Use an explicit zero for a zero charge or duration and quote amounts containing commas. A failed initial match rolls back the invoice and lines together so you can retry the same file.

Review previously issued statements for periods with multiple cost centers or unassigned calls. The upgrade does not regenerate past exports. Check your published tariff versions if a draft was saved against a live start date before the upgrade. A new draft now leaves the published rules and charge references intact. The latest published version covering the call date takes precedence, with the newest version ID breaking same-date ties.

### Updating tariff integrations

Use **Set Default** on the replacement plan to switch the enterprise fallback in one transaction. If a save succeeds but the page cannot reload, choose **Refresh tariff plans** to fetch the saved data without repeating the change.

For integrations under `/api/v1`, direct writes to `/tariffs/patterns` and `/tariffs/patterns/:id` now require a draft with no recorded charges. Submit a new version through `POST /tariffs/versions` to change published rates. A plan created with `seedDefaultRules: false` starts with an empty draft. Add rules and publish the draft before making that plan the default.

Billing administrators should pass the plan’s `revision` from `GET /tariffs` as `expectedRevision` in the JSON body of `PUT` or `DELETE /tariffs/plans/:id`. An HTTP 409 means the write was rejected. Review the error and the current plan before retrying. Older clients that omit this field receive no concurrent-change check on these two operations.

### Recovering interrupted SMDR captures

At startup MiCAS checks pending disk captures before reconnecting to PBX controllers. It recovers entries associated with the current database and checks for existing records before posting. Incomplete imports, interrupted TCP fragments and potential duplicate charges go to **SMDR Inspector → Quarantine** for review.

Quarantine displays up to 100 records at a time. Batch reprocessing applies only to eligible rows on the displayed page. Supply the correct year for historical records missing date context. Review records that overlap existing calls before accepting a repeat. When raw records expire, MiCAS retains controller and spool identifiers to prevent a second posting while the corresponding disk captures remain.

Check **Quarantine → Read-Only Discrepancy Audit → Pending SMDR captures** for entries still on disk. MiCAS leaves captures on disk for manual review if they lack a verified database identifier, predate a restore or first-run reset, or have an invalid ID, timestamp or source. Check the source controller and existing call history before importing any matching records. The service log records startup recovery counts and warnings.
