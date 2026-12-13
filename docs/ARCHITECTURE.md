# MiCAS — Call Accounting Architecture for Mitel MiVoice Business

## Overview
MiCAS is a self-contained enterprise call accounting platform engineered for Mitel MiVoice Business (MiVB) systems (releases 9.0 through 10.6+ via standardized SMDR). It runs natively on Ubuntu Server (24.04/26.04 LTS) and Debian (12/13) via `systemd` and Nginx reverse proxy without requiring Docker or Kubernetes.

## Five Core Engines
1. **SMDR Collection Engine (`src/server/smdr/collector.ts`)**: Persistent TCP client per MiVB controller (default port 1752), Telnet byte cleaning without trimming fixed-width spaces, packet fragmentation reassembly, exponential backoff + jitter reconnect, durable local disk spooling, and file checksum import deduplication.
2. **Fixed-Width SMDR Parser Engine (`src/server/smdr/parser.ts`, `profiles.ts`)**: Exact character-offset slicing across all 8 documented MiVB layouts (90, 101, 112, 120, 131, 139, 169, 207 chars), Dec/Jan year rollover inference, special record handling (`* TIME CHANGE`, `? CLOCK MALFUNCTION`), and quarantine for unknown formats.
3. **Call Correlation Engine (`src/server/smdr/correlator.ts`)**: Groups multi-leg transfers, forwards, conferences, and cluster hops via `call_identifier` and `associated_call_id`, preventing double counting and double charging.
4. **Philippine Classification Engine (`src/server/smdr/classifier.ts`)**: Evaluates call direction (`OUTBOUND`, `INBOUND`, `INTERNAL`, `TRANSIT`) from SMDR call fields first, then classifies destination numbers (`LOCAL`, `NDD`, `MOBILE`, `IDD`, `TOLL_FREE`, `SPECIAL_SERVICE`, `INVALID`) using an editable NTC area-code directory in either `user` or `smdr` digit input mode.
5. **Decimal Call Rating Engine (`src/server/smdr/rating.ts`)**: Integer-centavo arithmetic supporting carrier-neutral Tariff Plans (NDD, Mobile, IDD, and optional free-in-plan Local calls), effective-dated rate versions, independent base tariff cost vs. subscriber chargebacks, billing period locking, and strict `UNRATED` handling for unmatched destinations.
