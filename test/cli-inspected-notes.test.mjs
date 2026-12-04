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
        {encoding:'utf8',timeout:30000,maxBuffer:2*1024*1024});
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
