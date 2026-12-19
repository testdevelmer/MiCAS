import fs from 'node:fs'
import {initSchema,db,SPOOL_DIR} from './src/server/db.ts'
import {seedInitialData} from './src/server/seed.ts'
import {importHistoricalSmdrContent as imp,replayUncommittedSpoolEntries as replay} from './src/server/smdr/collector.ts'
import {encodeFixedWidthRecord as encode} from './src/server/smdr/profiles.ts'
if(!process.env.SMDR_DATA_DIR || db.prepare("select count(*) n from sqlite_master where type='table'").get().n) throw Error('Use empty temp directory')
initSchema();seedInitialData()
db.exec("update billing_periods set status='open'")
const raw=(date='12/14',start_time='04:53:02P')=>encode('mivb_level2_207',{date,start_time,duration:'0000:05:15',calling_party:'1001',dialed_digits:'09175550199',completion_status:'A',called_party:'T001',call_identifier:'A0010042'})
const post=(s,opt={importYear:2026})=>console.log(imp(1,'calls.txt',s,{receivedAt:new Date('2026-12-16T12:00:00Z'),...opt}))
import {reprocessQuarantinedRecords as retry} from './src/server/smdr/collector.ts'
const mode=process.argv[2]
const r=raw().replace('A0010042','        ')
const show=()=>console.table(db.prepare("select id,started_at,leg_count,total_duration_sec,subscriber_charge_centavos,billing_status from logical_calls where started_at like '%-12-14T16:53:02%'").all())
if(mode==='year'){console.log(db.prepare('select effective_from,effective_to from rate_versions').all());post(raw(),{importYear:2025})}
if(mode==='expired'){db.exec("update rate_versions set effective_to='2026-11-30'");post(raw())}
if(mode==='overlap'){post(r);post(r+'\n'+raw('12/13').replace('A0010042','A0010043'))}
if(mode==='retry'||mode==='id'){
 const line=mode==='id'?raw():r
 db.exec("update billing_periods set status='locked'")
 post(line)
 const err=db.prepare("select max(id) id from smdr_parse_errors where resolved=0").get()
 db.exec("update billing_periods set status='open'")
 post(line);show();console.log(retry([err.id]))
}
show()
import assert from 'node:assert/strict'
assert.ok(['year','expired','overlap','retry','id'].includes(mode))
const result=db.prepare("SELECT count(*) calls,coalesce(sum(total_duration_sec),0) seconds,coalesce(sum(subscriber_charge_centavos),0) charges FROM logical_calls WHERE started_at like '%-12-14T16:53:02%'").get()
if(['year','expired'].includes(mode)) assert.equal(result.charges,0,'No eligible tariff for this call')
else assert.deepEqual(result,{calls:1,seconds:315,charges:4680},'Only one occurrence of the Dec 14 call should be posted')
