import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

let sqlite=true;
try{await import('node:sqlite');}catch(error){if(error.code!=='ERR_UNKNOWN_BUILTIN_MODULE')throw error;sqlite=false;}
test('CLI reconciles independent SQLite reads without granting calibration coverage',{skip:!sqlite},()=>{
  const fixture=new URL('../fixtures/sqlite-notes/inspected.mjs',import.meta.url);
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const dir=mkdtempSync(join(tmpdir(),'cli-inspected-test-'));
  try{
    for(const mode of ['intact','stale','missing']){
      const entry=join(dir,mode+'.mjs');
      writeFileSync(entry,`import suite,{inspectedNotes as allocate} from ${JSON.stringify(fixture.href)};
        export default suite;
        export function inspectedNotes(...args){
          const reader=allocate(...args);
          return {...reader,read(){
            const value=reader.read();
            if(value.changes.length && ${JSON.stringify(mode)}==='stale')return {...value,attempt:'stale'};
            if(value.changes.length && ${JSON.stringify(mode)}==='missing')throw Error('unavailable');
            return value;
          }};
        }`);
      const run=spawnSync(process.execPath,[cli,'check',entry,'--max-schedules','1','--json'],
        // Allow the CLI's 120 s deadline to report before the outer harness stops it.
        {encoding:'utf8',timeout:125_000,maxBuffer:2*1024*1024});
      assert.ifError(run.error);
      assert.equal(run.status,4,run.stderr);
      const report=JSON.parse(run.stdout);
      assert.equal(report.verdict,'inconclusive');
      assert.equal(report.summary.calibrationPassed,false);
      assert.ok(report.summary.trials>0);
      assert.equal(report.summary.observedOperations,2*report.summary.trials);
      assert.equal(report.summary.observedReceipts,4*report.summary.trials);
      assert.ok(report.details.trials.every(t=>t.disposeStatus==='verified'));
      assert.equal(report.summary.incompleteTrials,mode==='intact'?0:report.summary.trials);
      assert.doesNotMatch(run.stdout,/owned-notes-|notes\.db|Outside observation interval/);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('confirmed notes journal checks both attempted keys in healthy controls',{skip:!sqlite},()=>{
  const fixture=new URL('../fixtures/sqlite-notes/inspected.mjs',import.meta.url);
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const dir=mkdtempSync(join(tmpdir(),'notes-ordinals-'));
  try{
    const entry=join(dir,'suite.mjs');
    writeFileSync(entry,`import make from ${JSON.stringify(fixture.href)};
      export {inspectedNotes} from ${JSON.stringify(fixture.href)};
      export default function suite(ctx){
        const suite=make(ctx),s=suite.scenarios[0];
        for(const mode of ['ordinary','missing','duplicate']){
          suite.calibrations.push({id:mode,kind:'healthy',scenarioId:s.id,surfaceIds:['effect:notes'],
            requiredFindingCodes:[],acceptableVerdicts:['no-violation-observed'],createFixture(context){
              return s.createFixture({...context,observations:{...context.observations,recordEffect(ticket,r){
                if(mode!=='ordinary' && r.stage==='attempted' && r.receiverBinding==='beta')
                  r={...r,data:mode==='missing'?{omitted:'private-journal-sentinel'}:{id:'alpha'}};
                context.observations.recordEffect(ticket,r);
              }}});
            }});
        }
        return suite;
      }`);
    const run=spawnSync(process.execPath,[cli,'check',entry,'--max-schedules','1','--json'],
      {encoding:'utf8',timeout:120000,maxBuffer:1048576});
    assert.ifError(run.error);
    assert.equal(run.status,4,run.stderr);
    const r=JSON.parse(run.stdout);
    assert.deepEqual(r.details.calibration.map(c=>c.status),['passed','failed','failed']);
    for(const c of r.details.calibration){
      const t=r.details.trials.find(t=>c.trialIds.includes(t.id));
      assert.deepEqual(c.actualCodes,c.caseId==='ordinary'?[]:['OBSERVER_GAP']);
      assert.equal(t.operationsSettled,2);
      assert.equal(t.receiptsObserved,4);
      assert.equal(t.disposeStatus,'verified');
    }
    assert.equal(r.verdict,'inconclusive');
    assert.ok(r.details.coverage.every(c=>c.authorityCoverage.every(a=>a.status==='incomplete')));
    assert.ok(Buffer.byteLength(run.stdout)<65536);
    assert.doesNotMatch(run.stdout,/private-journal-sentinel|notes-ordinals-|owned-notes-|notes\.db|author-A|tenant-A|"receiverBinding"/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
