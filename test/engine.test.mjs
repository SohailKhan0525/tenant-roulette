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

test('ingress and receiver snapshots share the inclusive per-trial byte cap',async()=>{
  const {collectors}=await import('../dist/observations.js');
  const {resolveLimits}=await import('../dist/limits.js');
  const limit=1_048_576,limits=resolveLimits({maxObservationBytesPerTrial:limit});
  const scenario=fixtureSuite().scenarios[0],op=scenario.operations[0],sink=scenario.sinks[0];
  const provenance={adapterId:sink.adapter.id,source:'receiver',surface:'effect:'+sink.id};
  const authority={kind:'known',principal:scenario.actors.find(a=>a.id===op.actorId).principal,provenance};
  const ingress={...authority,provenance:{...provenance,source:'ingress-boundary',surface:'ingress:'+sink.adapter.id}};
  const bytes=value=>Buffer.byteLength(JSON.stringify(value),'utf8');

  for(const excess of [0,1]){
    const bus=collectors(scenario,limits),ticket=bus.newTicket(op);
    bus.recordIngress(op.id,ingress);
    let total=bytes(ingress);
    for(let seq=1;seq<=32;seq++){
      const receipt={effectId:'note'+seq,stage:'attempted',action:'write',sinkId:sink.id,receiverSequence:seq,
        logicalOccurrence:seq,receiverBinding:op.bindingKey,authority,targetOwner:{kind:'actor',actorId:op.actorId},
        provenance,data:'é'};
      const size=seq===32?limit+excess-total:32768;
      receipt.data+='x'.repeat(size-bytes(receipt));
      assert.ok(bytes(receipt)<limits.maxValueBytes);
      total+=bytes(receipt);
      bus.observations.recordEffect(ticket,receipt);
    }
    assert.equal(total,limit+excess);
    const accepted=excess===0?32:31;
    assert.equal(bus.events.length,accepted);
    assert.equal(bus.watermarks.get(sink.id),accepted);
    assert.equal(bus.events.at(-1).effect.receiverSequence,accepted);
    assert.equal(bus.ingress.get(op.id).length,1);
    assert.deepEqual(bus.issues,excess===0?[]:[{code:'LIMIT_REACHED',violation:false}]);
    if(excess){
      bus.recordIngress(op.id,ingress);
      assert.equal(bus.ingress.get(op.id).length,1);
    }
  }
});
