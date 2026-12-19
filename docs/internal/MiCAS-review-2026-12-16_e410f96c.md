# MiCAS billing and recovery review
16 December 2026 · [ddc4fc1](https://github.com/testdevelmer/MiCAS/tree/ddc4fc148f0f97e5b7f8ef959f5b44cdf7c09a8b)

**Decision** — Reconcile cross-month calls and repeat imports before finalizing affected invoices. Keep automatic replay disabled until recovery can safely handle retries and historical dates. No duplicate subscriber charge occurred in the repeat tests. The recorded usage doubled.

## Instructions for the coding agent

Reproduce on the pinned commit with MiCAS-reproduce.mjs. Convert each case to a failing Vitest assertion in tests/findings-regression.test.ts before editing the implementation. Fix items 1–3 first. Address 4–5 together before connecting replay to production. Preserve raw evidence and existing period locks. Deliver a read-only discrepancy report for existing records and a separate proposed correction plan. Do not silently rewrite finalized invoices. Run npm test, npm run lint and npm run build and report before/after results.

## 1 · High · The same call can land in different billing months

Modes reverse and forward. Both legs share A0010042 and span November 30 at 23:59 and December 1 at 00:01. Both periods are open. The resulting start is November 30 in both orders. December-first leaves the ₱46.80 call in December. November-first assigns it to November. The period filter uses the stored ID when present.

src/server/smdr/correlator.ts lines 347–365, 406–430 and 490–505 update the minimum start without refreshing billing_period_id. See src/server/routes.ts around 1136. Derive the period deterministically from the agreed billing rule. Earliest start matches existing initial assignment. Update the ID atomically in both merge branches after checking original and target locks. Assert identical period-filtered totals in both orders. Repeat with either month locked and with the earlier period absent.

## 2 · High · Equivalent date selections duplicate usage

Mode dates. Import one December 14 record with year 2026, then the same bytes for December 1–15, 2026. Both imports succeed. One leg becomes two and 315 seconds becomes 630. The charge remains ₱46.80.

src/server/smdr/collector.ts lines 341–389 compare literal year and range fields. Keep these for audit. For duplicate checks use the PBX, canonical records and their resolved calendar dates. A differently expressed range resolving to the same dates should skip the second file. Preserve distinct years, separate PBXs, valid repeated lines within one export and different call IDs. A previously quarantined import must still have a path to correction.

## 3 · Medium · Rewrapping the same export duplicates usage

Mode wrap. Import a 207-character Level 2 record intact, then as 80/80/47 characters. The importer successfully reconstructs the second record but counts it again. Observed 630 seconds and ₱46.80.

src/server/smdr/collector.ts lines 281–334, 341–345 and 401 onward. Fingerprinting uses physical lines before reconstruction. Compute the comparison fingerprint after validated grouping, preserving fixed-width spaces and record order. Keep the original checksum. Test both import orders, unchanged usage, ambiguous fragments held for review and compatibility with pre-upgrade fingerprints.

## 4 · High if replay is used · Lost acknowledgement repeats committed work

Mode ack. The probe removes only the newest acknowledgement in its temporary directory to simulate interruption after SQLite commit. Replay reports one recovery and changes 315 seconds to 630 for an already committed call.

src/server/smdr/collector.ts lines 123–135 and 479–514, src/server/smdr/spool.ts lines 147–159. Persist a unique PBX and spool entry ID in the same transaction as the processed record. On retry, acknowledge an existing committed ID without inserting another leg. Test interruption before commit, after commit and repeated replay. Never deduplicate live calls solely by raw text.

## 5 · High if replay is used · Recovery loses the historical year

Mode year. A temporary SQLite trigger aborts the raw insert for December 14, 2025, received in December 2026. The database initially has no matching call. Replay creates a ₱46.80 call dated December 14, 2026. A rolled-back import can therefore post against the wrong period.

src/server/smdr/collector.ts lines 123–126, 162–167 and 488–503. Replay retains receipt time and raw data but loses the explicit import context. Preserve year or date range, file identity, source line, grouping and batch state. Hold incomplete historical batches for review unless the entire transaction can be safely restored. Test missing legacy metadata, locked periods, multi-line failures and a retry of the original file. Require either one correctly dated call or explicit quarantine.

**Recovery scope** — At this revision the exported replay function is invoked by tests. No production caller was found. Items 4 and 5 demonstrate direct function behavior. They do not establish that a normal server restart replays records.

## Evidence and rerun

Node 24.24.0, disposable seeded SQLite databases. All 95 tests in eight files passed, including coverage of the December 15 findings. TypeScript and production build passed. Vite warned about chunks above 600 kB. This focused review excludes live PBX, browser and production invoice testing.

Place MiCAS-reproduce.mjs in the checkout root. Run on Linux in a disposable checkout only. Each mode uses a separate empty data directory. The probe opens seeded periods and simulates failures in those directories. It prints observations without asserting pass or fail.

```sh
npm ci --ignore-scripts
for mode in reverse forward dates wrap ack year; do
  echo "$mode"
  tempdir=$(mktemp -d) || exit 1
  SMDR_DATA_DIR="$tempdir" node --import tsx MiCAS-reproduce.mjs "$mode" || exit 1
done
```
