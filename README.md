# MiCAS — Mitel MiVoice Business Call Accounting

MiCAS is an enterprise call accounting, real-time SMDR collection, Philippine dialing classification, and carrier-neutral tariff rating platform for **Mitel MiVoice Business (MiVB)** systems, built to run natively on **Ubuntu Server (22.04 / 24.04 / 26.04 LTS)** and **Debian (12 / 13)** without Docker.

---

## Web UI Overview

| Executive Telemetry Dashboard | Call Records & Inbound / Outbound / Internal Summary |
| :---: | :---: |
| ![Executive Telemetry Dashboard](docs/screenshots/dashboard-overview.jpg) | ![Call Records Summary](docs/screenshots/call-records.jpg) |
| **Real-time KPIs, hourly volume/cost trends, destination mix, and MiVB collector status** | **Interactive Inbound, Outbound & Internal summary cards with multi-field search and leg inspection** |

| Tariff Plans & Philippine Rate Matrix | Administration, Backups & Automated Data Retention |
| :---: | :---: |
| ![Tariff Plans & Rate Matrix](docs/screenshots/accounting-tariffs.jpg) | ![Administration & Automated Retention](docs/screenshots/admin-retention.jpg) |
| **Carrier-neutral tariff plans, effective-dated rate versions, VAT modeling & costing simulator** | **Live System Doctor, verified `.db` backup/restore, `.json.gz` retention archival & RBAC controls** |

### Key Enterprise Capabilities

- **Mitel MiVoice Business SMDR Engine:** Auto-detects all 8 fixed-width formats (`90–207` chars), stitches multi-leg transfers via Call ID / Associated Call ID, buffers raw captures on disk, and quarantines malformed records for inspection.
- **Philippine NTC Classification & Carrier-Neutral Rating:** Classifies `LOCAL`, `NDD`, `MOBILE`, `IDD`, `TOLL_FREE`, and `PRIVATE` tie-trunks, calculates base carrier cost, subscriber markup, fixed fees, and VAT, and enforces locked monthly billing periods.
- **Automated Data Retention & Archival:** Configurable daily lifecycle scheduler for raw SMDR lines, closed-period call records, alerts/events, audit logs, and `.db` backup rotation — writing downloadable `.json.gz` archive bundles before purging while automatically protecting open billing periods.
- **Account Security & RBAC:** 8 granular operator roles with fail-closed department scoping, `HttpOnly` session cookies, self-service password change for all operators, Super Administrator password resets with instant session revocation, and full peer-change Audit Logs.
- **25 Built-in Reports & Fraud Alerts:** Preview and export CSV / Excel (`.xlsx`) / PDF reports plus automated alerts for high-cost calls, long duration, IDD, after-hours activity, repeated destinations, and department spend limits.

---

## Production deployment

MiCAS runs as one Node.js process with a persistent SQLite data directory. The production entry point starts with empty call records and disables the SMDR simulator by default. Use Node.js 22.12 or later and run MiCAS on a host that can reach your MiVoice Business controllers.

### Native Ubuntu or Debian service

Run this one command on a fresh Ubuntu or Debian server with systemd and sudo access. The [installer](scripts/install.sh) downloads MiCAS from GitHub over HTTPS. You can run the command without a GitHub account or SSH key.

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl && (micas_installer="$(mktemp)" && trap 'rm -f -- "$micas_installer"' EXIT && curl -fsSL --retry 3 https://raw.githubusercontent.com/testdevelmer/MiCAS/main/scripts/install.sh -o "$micas_installer" && sudo bash "$micas_installer" --repo https://github.com/testdevelmer/MiCAS.git --branch main)
```

If you already have a checkout, run `sudo bash scripts/install.sh` from its root.

The installer downloads Node.js and npm when needed, installs the native build tools and locked npm dependencies, and builds MiCAS. It configures Nginx, the systemd service, and daily SQLite backups, then checks the service and prints the web URL. It keeps the database at `/var/lib/smdr-insight` and creates the first-run setup token in the root-only file `/etc/smdr-insight/secrets.env`. For production HTTPS, replace the Nginx template's locally generated certificate with one trusted by your clients.

Rerun the same command to install the latest commit while preserving the data, setup secrets, and internal port. Append `--domain micas.example.com`, `--port 3100`, or `--no-nginx` after `--branch main` inside the final parentheses to set a hostname, change the port, or use your own proxy. Repeat your hostname and proxy options on upgrades.

### Build and run without systemd

```bash
npm ci --include=dev
npm run build
npm prune --omit=dev
cp .env.example .env
chmod 600 .env
npm start
```

Before running `npm start`, set `SMDR_SESSION_SECRET` and `SMDR_BOOTSTRAP_TOKEN` in `.env` to two independent values generated with `openssl rand -hex 32`. Set `SMDR_DATA_DIR` to an existing or creatable, persistent directory writable by the service user. MiCAS listens on `127.0.0.1:3000` by default. Set `SMDR_HTTP_HOST` and `PORT` when your deployment supplies its own network boundary and reverse proxy.

## Local Development

Use Node.js 22.12 or later. Run `npm ci` to install the locked dependencies and `npm run dev` to start MiCAS at `http://localhost:3000`. Local development uses demo data by default. Set `SMDR_CLEAN_INSTALL=true` and `SMDR_ENABLE_SIMULATOR=false` for a fresh setup with real PBX equipment.

Run `npm run lint`, `npm test`, and `npm run build` to validate changes. Report definitions can save filters, columns, date range, and grouping. Dashboard and Reports compare a bounded range with the immediately preceding range of equal length. Trunk Concurrency Analysis uses reported SMDR leg intervals and shows recorded channel occupancy at or above 80% of configured capacity.

Existing Linux installations continue to use their current systemd units, settings directory, and SQLite database filename when upgraded to MiCAS.

## Operations dashboard

Use the global site filter and dashboard date controls to scope traffic, spending, and recent calls. Live mode refreshes the same backend view every 15 seconds. Select a recent call to open its stored details, or switch the main chart between Calls and Spend. Console appearance is saved under Administration. Existing customized appearance settings are preserved.

## Scheduled reports

In Reports, choose **Monthly department chargeback**, **Weekly call exceptions**, or a saved report. Scheduled exports cover the previous completed calendar period and run at 06:00 in the enterprise time zone. Weekly periods start Monday. Previously saved schedules require **Enable runs** before automatic execution begins. **Run now** executes the schedule outside that cadence and shows its result in **History**.

To submit email through your mail relay, set `SMDR_REPORT_SENDMAIL` to a sendmail-compatible executable, such as `/usr/sbin/sendmail`, and set `SMDR_REPORT_FROM` to the sender address. For a native install, use `/etc/smdr-insight/secrets.env` and restart the service. With no mail transport configured, MiCAS still saves the export and records the delivery status as unconfigured. Submission history reflects acceptance by the local mail transport.

## First-Time Setup

After installation, open the MiCAS HTTPS address and complete the setup wizard.

1. Enter the server's `SMDR_BOOTSTRAP_TOKEN` and create the **Super Administrator** account.
2. Enter your **Company Name** and the **MiVoice Business Location** and **IP Address**. The default MiVB SMDR port is `1752`.
3. Enable collection for the configured controller under **PBX Systems** and confirm an actual capture in **SMDR Inspector → Live Verification**. Review the starter tariff rules before using reports for billing.

---

## Service Management & Operations

- **Check service status:** `sudo systemctl status smdr-insight`
- **Follow live logs:** `sudo journalctl -u smdr-insight -f`
- **Restart service:** `sudo systemctl restart smdr-insight`
- **Run manual DB backup:** `sudo systemctl start smdr-insight-backup.service`
- **Check application readiness:** `curl --fail http://127.0.0.1:3000/api/v1/health`
