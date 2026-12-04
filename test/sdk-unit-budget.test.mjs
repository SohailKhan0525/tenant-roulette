import test from 'node:test';
import assert from 'node:assert/strict';
import owned from '../examples/direct-overlap.mjs';
import {runIsolationSuite,replayIsolationSuite,validateIsolationReport} from '../dist/index.js';

test('a matched unit reserves linked proof before its first fixture allocation',async t=>{
  // Stabilize the serialized duration width at the exact one-byte boundary.
  t.mock.method(Date,'now',()=>1700000000000);
  const suite=owned(),[first,second]=suite.scenarios;
  suite.sourceFiles.push('test/sdk-unit-budget.test.mjs');
  let calls;
  const original=first.createFixture;
  first.createFixture=ctx=>{
    calls[0]++;
    const f=original(ctx);
    return {...f,async invoke(inv,op){
      const result=await f.invoke(inv,op);
      return inv.actorId==='alpha'?{...result,data:ctx.world.id}:result;
    }};
  };
  suite.calibrations=[];
  const next=second.createFixture;
  second.createFixture=ctx=>{calls[1]++;return next(ctx);};
  second.id='s'.repeat(64);
  const run=async maxReportBytes=>{
    calls=[0,0];
    const r=await runIsolationSuite(suite,{seed:3,limits:{maxSchedules:1,maxReportBytes,lateObservationMs:0}});
    validateIsolationReport(r);
    assert.ok(Buffer.byteLength(JSON.stringify(r))<=maxReportBytes);
    return r;
  };
  let lo=262144,hi=524288;
  while(lo+1<hi){
    const mid=Math.floor((lo+hi)/2);
    await run(mid);
    if(calls[0])hi=mid;else lo=mid;
  }
  const refused=await run(lo);
  assert.deepEqual(calls,[0,0]);
  assert.equal(refused.verdict,'inconclusive');
  assert.equal(refused.details.stopReason,'LIMIT_REACHED');
  const admitted=await run(hi);
  assert.deepEqual(calls,[3,0]);
  assert.equal(admitted.verdict,'violation');
  assert.equal(admitted.completed,false);
  assert.equal(admitted.details.stopReason,'LIMIT_REACHED');
  assert.equal(admitted.summary.completedSchedules,1);
  assert.ok(admitted.details.trials.every(t=>!t.decisionTape.length));
  assert.ok(admitted.details.warnings.some(w=>w.includes('Omitted 3 nonempty trial decision tapes')));
  const finding=admitted.findings.find(f=>f.code==='PRIVATE_DATA_INFLUENCE');
  assert.ok(finding?.evidenceIds.length);
  assert.ok(finding.evidenceIds.every(id=>admitted.details.evidence.some(e=>e.id===id)));
  const [witness]=admitted.witnesses;
  assert.ok(witness.decisions.length);
  const replay=await replayIsolationSuite(suite,witness);
  assert.equal(replay.verdict,'violation');
  assert.ok(replay.findings.some(f=>JSON.stringify(f.signature)===JSON.stringify(witness.targetSignature)));
  t.diagnostic('matched unit refused at '+lo+' bytes and admitted at '+hi);
});
