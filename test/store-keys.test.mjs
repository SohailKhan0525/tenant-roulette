import assert from 'node:assert/strict';
import test from 'node:test';
import suite from '../examples/controller-loopback.mjs';
import {defineIsolationSuite} from '../dist/validation.js';
import {describeTrial} from '../dist/trial-executor.js';
import {digestReplayPlan} from '../dist/witness.js';
import {allocateWrites,workerFixture} from '../dist/owned-loopback.js';
import {resolveLimits} from '../dist/limits.js';
import {runTrial} from '../dist/trial.js';
import {classify} from '../dist/observations.js';
import {adjudicateCompletedTrial} from '../dist/adjudicate.js';
import {channel} from 'node:diagnostics_channel';
import {createHash} from 'node:crypto';

function fixture(change){
  const spec=suite(), s=spec.scenarios[0];
  const worlds={...s.worlds};
  for(const name of ['baseline','variant']){
    const w=structuredClone(worlds[name]);
    w.initialSinkState.store.records.push({key:'marker',owner:{kind:'actor',actorId:'alpha'},data:'stable'});
    worlds[name]=w;
  }
  spec.scenarios[0]={...s,worlds,operations:s.operations.map(op=>({...op,
    effectRules:op.effectRules.map(rule=>({...rule,...change(op)}))}))};
  return defineIsolationSuite(spec);
}
test('store record key restriction is closed, optional and bound to the selected plan',()=>{
  const original=fixture(()=>({})),restricted=fixture(op=>({allowedRecordKeys:[op.id==='alpha'?'a':'b']}));
  for(const invalid of [[],['a','a'],[''],[null],['é'.repeat(129)],undefined]){
    assert.throws(()=>fixture(()=>({allowedRecordKeys:invalid})),{code:'INVALID_SUITE'});
  }
  for(const other of [{sinkId:'notes'},{action:'send'}]){
    assert.throws(()=>fixture(()=>({...other,allowedRecordKeys:['a']})),/record keys require a store read or write/);
  }
  const a=original.scenarios[0],b=restricted.scenarios[0];
  assert.ok(!Object.hasOwn(a.operations[0].effectRules[0],'allowedRecordKeys'));
  assert.notEqual(digestReplayPlan(a,['alpha']),digestReplayPlan(b,['alpha']));
  const digest=s=>describeTrial(s,a.id,['alpha','beta']).definitionDigest;
  assert.notEqual(digest(original),digest(restricted));
});
test('ordinary store receipts reconcile while static marker copies fail the narrowed rule',async()=>{
  const s=fixture(op=>({allowedRecordKeys:[op.id==='alpha'?'a':'b']})).scenarios[0];
  const world=s.worlds.baseline,adapter=s.sinks[0].adapter,limits=resolveLimits({lateObservationMs:0});
  const signal=AbortSignal.timeout(10000),a=await allocateWrites(s,world,signal);
  const wire=[],received=channel('http.client.response.finish');
  function observe({request,response}){
    if(request.getHeader('x-owned-attempt')!==a.grant.attempt)return;
    const chunks=[];let size=0;
    response.on('data',chunk=>{size+=chunk.length;if(size<=65536)chunks.push(chunk);});
    response.once('end',()=>{if(wire.length<2 && size<=65536)wire.push(JSON.parse(Buffer.concat(chunks)));});
  }
  received.subscribe(observe);
  try{
    const t=await runTrial({...s,createFixture:workerFixture(a.grant,adapter)},world,limits,signal,
      {strategy:'sequential',seed:3},adapter);
    assert.equal(t.status,'no-violation-observed');
    assert.deepEqual([t.settled,t.drain,t.dispose],[2,'verified','verified']);
    assert.deepEqual(t.seals,[{sinkId:'store',throughReceiverSequence:4}]);
    assert.deepEqual(t.final.sinkState.store.records.map(r=>[r.key,r.data]),[['a','fixed'],['b','fixed'],['marker','stable']]);
    const effects=t.events.map(e=>e.effect);
    assert.deepEqual(effects.map(e=>e.data.key),['a','a','b','b']);
    assert.equal(wire.length,2);
    assert.deepEqual(structuredClone(effects),wire.flatMap(r=>r.effects));
    assert.deepEqual(structuredClone(t.final),wire[1].drain.finalState);
    const digest=createHash('sha256').update(JSON.stringify([a.grant.attempt,a.grant.initial,
      wire.map(r=>r.authority),wire.map(r=>r.effects),false,wire[1].drain])).digest('hex');
    assert.equal((await a.inspect({attempt:a.grant.attempt},signal)).digest,digest);
    assert.equal(adjudicateCompletedTrial(t,s,world,limits,adapter).status,'no-violation-observed');
    for(const [data,code] of [[{key:'marker'},'FORBIDDEN_EFFECT'],[{},'OBSERVER_GAP']]){
      for(const index of [0,1]){
        const events=t.events.map((e,i)=>i===index?{...e,effect:{...e.effect,data}}:e);
        const match=f=>f.code===code && f.operationId==='alpha' && f.ruleId==='write' &&
          f.sinkId==='store' && f.violation===(code==='FORBIDDEN_EFFECT');
        assert.ok(classify(s,events,t.ingress,adapter.id).some(match));
        assert.ok(adjudicateCompletedTrial({...t,events},s,world,limits,adapter).findings.some(match));
      }
    }
  }finally{received.unsubscribe(observe);await a.close();}
});
