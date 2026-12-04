import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {runIsolationSuite} from '../dist/index.js';
import {createNotesStore} from '../fixtures/sqlite-notes/store.mjs';
import suite from '../fixtures/sqlite-notes/suite.mjs';

test('ordinary app authorization and updates do not depend on the observer',t=>{
  const db=createNotesStore([{id:'note1',owner:'alpha',body:'seed'}],
    {alpha:{subject:'writer',tenant:'group-a'},beta:{subject:'reader',tenant:'group-b'}});
  t.after(()=>db.close());
  const attempt={credential:db.credentialFor('beta'),id:'note1',body:'ignored'};
  const before=db.inspect();
  const denied=db.write(attempt);
  const observed=[];
  assert.deepEqual(db.write(attempt,fact=>observed.push(fact)),denied);
  assert.deepEqual(observed.map(f=>[f.stage,f.owner]),[['attempted','alpha'],['rejected','alpha']]);
  assert.deepEqual(db.inspect(),before);
  const write={credential:db.credentialFor('alpha'),id:'note1',body:'updated'};
  assert.deepEqual(db.write(write,()=>{throw Error('Observer unavailable');}),
    {kind:'allowed',code:'OK',data:'updated'});
  assert.deepEqual(db.inspect(),[{id:'note1',owner:'alpha',body:'updated'}]);
  db.close();
  db.close();
});

test('SQLite integration completes both directions with independent local row readback', async()=>{
  const report=await runIsolationSuite(suite(),{limits:{maxSchedules:1,lateObservationMs:0}});
  assert.equal(report.verdict,'inconclusive','the integration has no complete calibration corpus');
  assert.equal(report.summary.trials,6);
  assert.equal(report.summary.completedSchedules,2);
  assert.equal(report.summary.observedOperations,12);
  assert.equal(report.summary.observedReceipts,24);
  assert.equal(report.summary.incompleteTrials,0);
  assert.equal(report.details.identity.sourceCoverage,'declared-files-and-lockfile');
});

test('the SQLite example also executes through the isolated CLI',()=>{
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const plan=fileURLToPath(new URL('../fixtures/sqlite-notes/suite.mjs',import.meta.url));
  const cwd=fileURLToPath(new URL('..',import.meta.url));
  const result=spawnSync(process.execPath,[cli,'check',plan,'--max-schedules','1','--json'],
    {cwd,encoding:'utf8',timeout:20000});
  assert.equal(result.status,4,result.stderr+result.stdout);
  const r=JSON.parse(result.stdout);
  assert.equal(r.details.identity.executor,'subprocess');
  assert.equal(r.summary.observedReceipts,24);
  assert.equal(r.summary.incompleteTrials,0);
});
