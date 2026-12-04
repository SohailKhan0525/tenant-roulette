import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {actors,openApp,runtime,verifyUpstream} from './app.mjs';

test('separate ordinary project users produce equivalent edits with or without a SQLite observer',async()=>{
  verifyUpstream(runtime());
  async function exercise(observe){
    const app=await openApp({alpha:'one',beta:'two'},observe);
    try{
      const before=app.rows().map(r=>({...r}));
      assert.equal(before.length,2);
      for(const actor of actors){
        const ingress=await app.actualIngress(actor);
        assert.equal(ingress.username,actor);
        assert.equal(await app.update(actor,'edited '+actor),true);
        before.find(r=>r.username===actor).title='edited '+actor;
        assert.deepEqual(app.rows().map(r=>({...r})),before);
      }
      if(observe) assert.deepEqual(app.audits().map(r=>[r.stage,r.project_id]),
        [['attempted',1],['committed',1],['attempted',2],['committed',2]]);
      return before;
    }finally{await app.dispose();}
  }
  assert.deepEqual(await exercise(true),await exercise(false));
});

test('the CLI exercises both private-project ownership directions and does not overstate coverage',()=>{
  const result=spawnSync(process.execPath,['dist/cli.js','check','fixtures/kanboard/suite.mjs',
    '--max-schedules','1','--json'],{cwd:new URL('../../',import.meta.url),encoding:'utf8',timeout:90_000});
  assert.ifError(result.error);
  assert.equal(result.status,4,result.stderr+result.stdout);
  const report=JSON.parse(result.stdout);
  assert.equal(report.verdict,'inconclusive');
  assert.deepEqual(report.findings.map(f=>f.code),['OBSERVER_GAP','OBSERVER_GAP']);
  assert.deepEqual([report.summary.completedSchedules,report.summary.trials,
    report.summary.observedOperations,report.summary.observedReceipts,report.summary.incompleteTrials],
    [2,6,12,24,0]);
});
