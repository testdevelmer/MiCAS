# MiCAS — Call Accounting Architecture for Mitel MiVoice Business

## Overview
MiCAS is a self-contained enterprise call accounting platform engineered for Mitel MiVoice Business (MiVB) systems (releases 9.0 through 10.6+ via standardized SMDR). It runs natively on Ubuntu Server (24.04/26.04 LTS) and Debian (12/13) via `systemd` and Nginx reverse proxy without requiring Docker or Kubernetes.

## Five Core Engines
1. **SMDR Collection Engine (`src/server/smdr/collector.ts`)**: Persistent TCP client per MiVB controller (default port 1752), Telnet byte cleaning without trimming fixed-width spaces, packet fragmentation reassembly, exponential backoff + jitter reconnect, durable local disk spooling, and file checksum import deduplication.
2. **Fixed-Width SMDR Parser Engine (`src/server/smdr/parser.ts`, `profiles.ts`)**: Exact character-offset slicing across all 8 documented MiVB layouts (90, 101, 112, 120, 131, 139, 169, 207 chars), Dec/Jan year rollover inference, special record handling (`* TIME CHANGE`, `? CLOCK MALFUNCTION`), and quarantine for unknown formats.
3. **Call Correlation Engine (`src/server/smdr/correlator.ts`)**: Groups multi-leg transfers, forwards, conferences, and cluster hops via `call_identifier` and `associated_call_id`, preventing double counting and double charging.
4. **Philippine Classification Engine (`src/server/smdr/classifier.ts`)**: Evaluates call direction (`OUTBOUND`, `INBOUND`, `INTERNAL`, `PRIVATE_TRUNK`, `TRANSIT`) from SMDR call fields first, then classifies destination numbers (`LOCAL`, `NDD`, `MOBILE`, `IDD`, `TOLL_FREE`, `SPECIAL_SERVICE`, `INVALID`) using an editable NTC area-code directory in either `user` or `smdr` digit input mode.
5. **Decimal Call Rating Engine (`src/server/smdr/rating.ts`)**: Integer-centavo arithmetic supporting carrier-neutral Tariff Plans (NDD, Mobile, IDD, and optional free-in-plan Local calls), effective-dated rate versions, independent base tariff cost vs. subscriber chargebacks, billing period locking, and strict `UNRATED` handling for unmatched destinations.

## Billing review and live comparisons

The web client posts a call type, percentage and billing period to `/api/v1/accounting/markup-preview`. The response includes an opaque `rulesRevision` for the proposal, active rules, ordered call inputs and effective tariffs. Send that value as `expectedRulesRevision` with the same proposal and the returned `periodId` to `/api/v1/accounting/apply-markup`. The server rechecks the review inside the SQLite write transaction. A missing reviewed period returns HTTP 400. A changed review or locked month returns HTTP 409. Fetch a new preview before submitting again.

Older integrations can still omit the revision. Omitting both the revision and the period re-rates matching calls across all open periods. Integrations that present a preview should always supply both fields.

For relative windows, `/api/v1/dashboard/summary` includes the preceding window under the same site and department filters. Dashboard badges and the comparison chart use this response. Opening a contributing call list still queries `/api/v1/reports/compare`.

## Inter-PBX routing

Map the incoming channel to **Private Inter-PBX Tie Trunk** and the outgoing channel to **Public PSTN / SIP Carrier** on the MiVB controller. Use the actual channel identifiers from SMDR.

| MiVB record | Classification | Pricing |
| --- | --- | --- |
| Two stations on one PBX | Internal | Free |
| Private trunk to MiVB station, e.g. 5501 → 2301 | Private Trunk | Free |
| Private trunk to public trunk, e.g. 5501 → 84226888 | Outbound · Trunk-to-Trunk / Local for home area 02 | Outgoing carrier tariff, including its Local billing setting |
| Two trunks with missing mappings or ambiguous digits | Existing inbound or transit rules | No new outbound charge |

MiCAS accepts a remote extension and destination in the digits dialed or a destination with a separate caller ID (ANI). When the digits are empty, an extension in ANI and an external number in DNIS can supply the pair. Remote extension assignments use the recording controller's directory. Raw legs retain both trunk identifiers.

**Call Records → Unknown Trunks** lists unmapped channels on both sides of a trunk-to-trunk call. Each channel counts once per logical call on its controller.

Save the mappings and review older records before using **Organization → Trunks & Account Codes → Sync & Re-rate Open Calls**. Confirming this action re-rates open calls across all sites. Correcting a route can add or remove a carrier charge on eligible single-leg calls. MiCAS skips locked periods and preserves the selected billing leg for multi-leg calls.
