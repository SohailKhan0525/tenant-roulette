import test from 'node:test';
import assert from 'node:assert/strict';
import owned from '../examples/local-suite.mjs';
import {runIsolationSuite,validateIsolationReport} from '../dist/index.js';
test('static report rows and the emergency reserve fit at the exact admission boundary',async()=>{
  let calls=0;
  const suite=owned(),[a,b]=suite.scenarios,original=a.createFixture;
  a.createFixture=async ctx=>{
    calls++;
    const f=await original(ctx);
    return {...f,async invoke(inv,op){
      const out=await f.invoke(inv,op);
      return inv.actorId===a.worlds.protectedActorId?{...out,data:ctx.world.id===a.worlds.variant.id?'inert-v':'inert-b'}:out;
    }};
  };
  const ops=b.operations;
  b.operations=Array.from({length:32},(_,i)=>({...ops[i%2],bindingKey:'key'+i,id:'save'+String(i).padStart(60,'0')}));
  b.responseProjections=b.operations.map(o=>({operationId:o.id,dataPointers:['']}));
  const count=96;
  suite.calibrations=Array.from({length:count},(_,i)=>({id:'healthy-'+i,scenarioId:b.id,kind:'healthy',acceptableVerdicts:['no-violation-observed'],requiredFindingCodes:[],createFixture:()=>{throw Error('unexpected control invocation');},surfaceIds:b.operations.map(o=>'response:'+o.id)}));

  const run=(maxReportBytes,signal)=>runIsolationSuite(suite,{seed:1,signal,
    limits:{maxSchedules:1,maxTrials:3,maxReportBytes,lateObservationMs:0}});
  const cancelled=AbortSignal.abort();
  const reference=await run(524288,cancelled);
  const {calibration,coverage}=reference.details;
  assert.equal(calibration.length,count);
  assert.ok(calibration.every(c=>c.status==='not-run'));
  const minimum=65536+Buffer.byteLength(JSON.stringify({calibration,coverage}));
  assert.ok(minimum>262144 && minimum<524288);
  for(const signal of [undefined,cancelled]){
    for(const cap of [262144,minimum-1])
      await assert.rejects(run(cap,signal),{name:'TenantRouletteError',code:'INVALID_SUITE'});
  }
  assert.equal(calls,0);
  const atLimit=await run(minimum,cancelled);
  assert.equal(atLimit.verdict,'cancelled');
  assert.equal(calls,0);
  const stopped=await run(minimum);
  validateIsolationReport(stopped);
  assert.equal(stopped.verdict,'inconclusive');
  assert.equal(stopped.details.stopReason,'LIMIT_REACHED');
  assert.equal(stopped.summary.trials,0);
  assert.equal(calls,0);
  assert.ok(Buffer.byteLength(JSON.stringify(stopped))<=minimum);

  for(const cap of [524288,262144]){
    if(cap===262144)suite.calibrations=suite.calibrations.slice(0,64);
    const report=cap===524288?await run(cap):await runIsolationSuite(suite,{seed:1,
      limits:{maxReportBytes:cap,maxSchedules:40,maxTrials:120,lateObservationMs:0}});
    if(cap===262144){
      assert.equal(report.details.stopReason,'LIMIT_REACHED');
      assert.ok(report.summary.completedSchedules>0 && report.summary.completedSchedules<40);
      assert.equal(report.completed,false);
    }else assert.equal(report.summary.trials,3);
    assert.equal(report.details.calibration.length,suite.calibrations.length);
    validateIsolationReport(report);
    assert.equal(report.verdict,'violation');
    assert.ok(Buffer.byteLength(JSON.stringify(report))<=cap);
    assert.ok(report.details.calibration.every(c=>c.status==='not-run'));
    const findings=report.findings.filter(f=>f.code==='PRIVATE_DATA_INFLUENCE');
    assert.equal(findings.length,report.summary.completedSchedules);
    assert.ok(findings.length>0);
    for(const finding of findings){
      assert.ok(finding.evidenceIds.length);
      assert.ok(finding.evidenceIds.every(id=>report.details.evidence.some(e=>e.id===id)));
    }
    assert.doesNotMatch(JSON.stringify(report),/inert-[vb]/);
  }
  assert.ok(calls>3 && calls<123);
});
