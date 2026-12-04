import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

test('CLI completes both organization directions and reports absent calibration',() => {
  const result = spawnSync(process.execPath,['dist/cli.js','check','fixtures/better-auth-org/suite.mjs',
    '--max-schedules','1','--json'],{cwd:new URL('../../',import.meta.url),encoding:'utf8',timeout:60000});
  assert.ifError(result.error);
  assert.equal(result.status,4,result.stderr+result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.verdict,'inconclusive');
  assert.equal(report.details.identity.executor,'subprocess');
  assert.equal(report.summary.calibrationPassed,false);
  const {durationMs,...counts} = report.summary;
  assert.deepEqual(counts,{calibrationPassed:false,completedSchedules:2,incompleteTrials:0,
    invalidTrials:0,observedOperations:12,observedReceipts:24,plannedSchedules:2,trials:6});
  assert.deepEqual(report.findings.map(f => [f.scenarioId,f.code]),
    [['protect-alpha','OBSERVER_GAP'],['protect-beta','OBSERVER_GAP']]);
});

test('CLI accepts the healthy control and rejects receipts lacking attribution in both directions',()=>{
  const result=spawnSync(process.execPath,['dist/cli.js','check',
    'fixtures/better-auth-org/calibration-suite.mjs','--max-schedules','1','--json'],
    {cwd:new URL('../../',import.meta.url),encoding:'utf8',timeout:60_000});
  assert.ifError(result.error);
  assert.equal(result.status,4,result.stderr+result.stdout);
  const report=JSON.parse(result.stdout);
  assert.equal(report.verdict,'inconclusive');
  assert.equal(report.summary.completedSchedules,2);
  assert.equal(report.summary.trials,10);
  assert.equal(report.summary.calibrationPassed,false);
  const cases=report.details.calibration;
  assert.equal(cases.length,4);
  assert.deepEqual(cases.map(c=>[c.scenarioId,c.kind,c.status]),[
    ['protect-alpha','healthy','passed'],
    ['protect-alpha','missing-ticket','passed'],
    ['protect-beta','healthy','passed'],
    ['protect-beta','missing-ticket','passed'],
  ]);
  for(const control of cases.filter(c=>c.kind==='missing-ticket')){
    assert.equal(control.actualVerdict,'inconclusive');
    assert.ok(control.actualCodes.includes('UNATTRIBUTED_EFFECT'));
  }
});
