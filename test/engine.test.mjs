import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runIsolationSuite} from '../dist/index.js';
import {fixtureSuite} from '../fixtures/memory-suite.mjs';
test('executes a closed in-memory fixture in both directions; no unsupported clean verdict',async()=>{
  const report=await runIsolationSuite(fixtureSuite(),{limits:{maxSchedules:1,lateObservationMs:0}});
  assert.equal(report.verdict,'inconclusive');
  assert.equal(report.completed,false);
  assert.equal(report.summary.trials,6);
  assert.equal(report.summary.observedOperations,12);
  assert.equal(report.summary.observedReceipts,24);
  assert.equal(report.summary.completedSchedules,2);
  assert.ok(report.findings.every(f=>f.code==='OBSERVER_GAP'));
  assert.equal(JSON.stringify(report).includes('other-b'),false);
});
test('limits fail before invocation and cancelled runs do not dispatch',async()=>{
  await assert.rejects(runIsolationSuite(fixtureSuite(),{limits:{maxSchedules:0}}),{code:'INVALID_SUITE'});
  const report=await runIsolationSuite(fixtureSuite(),{signal:AbortSignal.abort(),limits:{maxSchedules:1}});
  assert.equal(report.verdict,'cancelled');
  assert.equal(report.summary.observedOperations,0);
});
