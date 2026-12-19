# MiCAS | Billing and SMDR review
15 December 2026 · [Reviewed source](https://github.com/testdevelmer/MiCAS/tree/1d4f28505e226eea5ed357c89d7be262c279568a)

**Release recommendation** — Hold historical imports used for final invoices until findings 1–4 pass regression tests. Reconcile locked-period changes, repeated legs, short records and future dates against original PBX exports before correcting historical data. Preserve raw records and require review of financial adjustments.

Node 24.24.0 · npm ci --ignore-scripts · npm test passed 82 tests in seven files · npm run lint passed TypeScript · npm run build passed with a chunk-size warning above 600 kB. The four additional cases below ran through the server importer on disposable seeded SQLite databases. The first three reproduce the December 14 review. Finding 4 is new. Finding 5 remains a code-review observation. No live PBX, browser, production data or invoice delivery was tested.

## 1. High — Locked billing periods accept changes

src/server/smdr/correlator.ts lines 168–171, 286–318 and 468–505. The period lookup returns status, but correlation uses the ID without enforcing the lock. A December import created a 315-second call with a ₱46.80 subscriber charge in a locked period. The next import updated its duration.

**Fix and verify** — Inside the write transaction check the incoming date and any matched logical call's period before inserting legs or changing totals. Preserve blocked records for review with a reason. Use the same guard for reprocessing and TCP ingestion. Test a fresh call, an existing call and a transfer crossing a month boundary. Assert unchanged leg counts, durations, charges and tax for locked calls. Verify an open-period control still posts.

## 2. High — A wrapped record creates a second charge

src/server/smdr/collector.ts lines 156–168 and src/server/smdr/parser.ts profile selection and short-record handling. Physical breaks at columns 80 and 160 split a 207-character record into 80, 80 and 47 characters. MiCAS accepted the first 80 as Level 2 and quarantined only the remaining two. The database now contained two ₱46.80 calls for the same source event.

**Fix and verify** — Validate physical line groups before posting. Quarantine ambiguous groups together or reconstruct only when the selected profile and field boundaries validate one complete record. Preserve legitimate trailing-space trimming. On a fresh database expect one complete call with A0010042 or zero posted calls pending review. Test actual embedded line breaks separately from terminal display wrapping.

## 3. High — Newline changes bypass duplicate detection

src/server/smdr/collector.ts lines 146–168. The checksum covers the original file bytes before line splitting. Adding a final CRLF changed one 315-second leg into two totaling 630 seconds. The charge stayed at ₱46.80. Repeating the identical CRLF file was skipped.

**Fix and verify** — Keep the original checksum for audit. Add a PBX-scoped fingerprint of ordered nonempty records with normalized separators, preserving padding and repeated lines. Plan compatibility for existing imports. Assert unchanged usage for LF, CRLF, CR and absent final terminators. Include a different call ID as a positive control. Test independently in an open period so the lock fix cannot mask this bug.

## 4. High — Historical January calls can post into next year

src/server/routes.ts line 3080, src/server/smdr/collector.ts lines 56–79 and 208, src/server/smdr/parser.ts lines 109–130. The importer uses receipt time as the year reference. In December 2026 a January 14 fixture intended for 2026 posted as 2027-01-14T16:53:02.000Z with a ₱46.80 charge and no matching period. The source lacks a year, so the importer cannot determine the intended year from this record alone.

**Fix and verify** — Accept a historical date range or explicit year in the UI and API. Persist the choice for reprocessing and include it in import identity. Hold ambiguous or future dates for review. Keep live rollover behavior separate. Freeze the clock in December 2026 and assert that a January 2026 import stays in 2026. Also test a December–January export and the same month/day in distinct years.

## 5. Medium — Raw disk spool has no application retention limit

src/server/smdr/collector.ts lines 24–43 append input to disk. src/server/routes.ts lines 3018–3020 and 7230–7232 measure storage. No corresponding expiry was found in src/server/retention.ts. Raw call details can remain after database cleanup. External rotation and disk exhaustion were not tested.

**Fix and verify** — Rotate per PBX, track committed entries and expire acknowledged segments under an explicit retention policy. Verify that an uncommitted entry survives rotation and restart and that expired committed data is removed.

## Reproduction for the coding agent

Use a disposable checkout with dependencies installed. Save the following as probe.mjs in the repository root. Run each command with a separate temporary database and a December 2026 system or test clock. The first run deliberately combines findings 1–3. For independent regression tests leave periods open for findings 2–4 and isolate each fixture. The second run shows the historical-year issue.

```sh
SMDR_DATA_DIR=$(mktemp -d) node --import tsx probe.mjs
SMDR_DATA_DIR=$(mktemp -d) node --import tsx probe.mjs january
```

```javascript
import {initSchema,db} from './src/server/db.ts'
import {seedInitialData} from './src/server/seed.ts'
import {importHistoricalSmdrContent as imp} from './src/server/smdr/collector.ts'
import {encodeFixedWidthRecord as encode} from './src/server/smdr/profiles.ts'
initSchema();seedInitialData()
db.exec("update billing_periods set status='locked'")
const raw=encode('mivb_level2_207',{date:process.argv[2] ? '01/14' : '12/14',start_time:'04:53:02P',duration:'0000:05:15',calling_party:'1001',dialed_digits:'09175550199',completion_status:'A',called_party:'T001',call_identifier:'A0010042'})
for(const s of process.argv[2] ? [raw] : [raw,raw+'\r\n',raw+'\r\n',raw.slice(0,80)+'\n'+raw.slice(80,160)+'\n'+raw.slice(160)]){
console.log(imp(1,'calls.txt',s),db.prepare('select started_at,leg_count,total_duration_sec,subscriber_charge_centavos,status from logical_calls left join billing_periods on billing_periods.id=billing_period_id where CAST(substr(started_at,9,2) AS INTEGER) = 14').all())}
console.log(db.prepare('select record_length,detected_profile,parse_status from raw_smdr_records where source_file=?').all('calls.txt'))
```
