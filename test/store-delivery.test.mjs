import test from 'node:test';
import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
import {createHash} from 'node:crypto';
import suite from '../examples/controller-loopback.mjs';
import {allocateWrites,workerFixture} from '../dist/owned-loopback.js';
import {resolveLimits} from '../dist/limits.js';
import {adjudicateCompletedTrial} from '../dist/adjudicate.js';
import {runTrial} from '../dist/trial.js';

for(const mode of ['healthy','omit','after-settlement']){
  test('canonical store observer delivery: '+mode,async()=>{
    const s=suite().scenarios.find(s=>s.id==='http-first'),world=s.worlds.baseline;
    const signal=AbortSignal.timeout(15000),adapter=s.sinks[0].adapter;
    const allocation=await allocateWrites(s,world,signal);
    const wire=[],received=channel('http.client.response.finish');
    function observe({request,response}){
      if(request.getHeader('x-owned-attempt')!==allocation.grant.attempt)return;
      const chunks=[];
      let bytes=0;
      response.on('data',chunk=>{bytes+=chunk.length;if(bytes<=65536)chunks.push(chunk);});
      response.once('end',()=>{if(bytes<=65536 && wire.length<2)wire.push(JSON.parse(Buffer.concat(chunks)));});
    }
    received.subscribe(observe);
    try{
      const {grant}=allocation,make=workerFixture(grant,adapter);
      const originals=[],authorities=[],ids=['alpha','beta'];
      let snapshot,held,lateDeliveries=0;
      const trial=await runTrial({...s,createFixture(ctx){
        const fixture=make({...ctx,observations:{...ctx.observations,recordEffect(ticket,e){
          assert.ok(originals.length<4);
          originals.push(structuredClone(e));
          if(e.receiverBinding==='beta' && e.stage==='committed' && mode!=='healthy'){
            if(mode==='after-settlement'){
              assert.equal(held,undefined);
              const copy=structuredClone(e);
              held=()=>ctx.observations.recordEffect(ticket,copy);
            }
            return;
          }
          ctx.observations.recordEffect(ticket,e);
        }}});
        return {...fixture,invoke(inv,op){
          return fixture.invoke(inv,{...op,recordIngress(a){
            authorities[ids.indexOf(inv.operationId)]=structuredClone(a);
            op.recordIngress(a);
          }});
        },async drain(signal){
          if(held){const deliver=held;held=undefined;deliver();lateDeliveries++;}
          snapshot=await fixture.drain(signal);
          return snapshot;
        }};
      }},world,resolveLimits({lateObservationMs:0}),signal,{strategy:'sequential',seed:3},adapter);
      const reviewed=adjudicateCompletedTrial(trial,s,world,resolveLimits({lateObservationMs:0}),adapter);
      assert.equal(reviewed.status,mode==='omit'?'inconclusive':'no-violation-observed');
      assert.deepEqual([...new Set(reviewed.findings.map(f=>f.code))].sort(),
        mode==='omit'?['CONTROL_FAILED','DRAIN_INCOMPLETE']:[]);
      assert.equal(reviewed.events.filter(e=>e.late).length,mode==='after-settlement'?1:0);
      assert.equal(trial.settled,2);
      assert.equal(trial.dispose,'verified');
      assert.deepEqual(ids.map(id=>trial.responses.get(id)),ids.map(()=>({kind:'allowed',code:'200',data:'fixed'})));
      const pairs=ids.map(id=>originals.filter(e=>e.receiverBinding===id));
      assert.deepEqual(pairs.map(pair=>pair.map(e=>[e.sinkId,e.stage,e.action,e.receiverSequence])),
        [[['store','attempted','write',1],['store','committed','write',2]],
         [['store','attempted','write',3],['store','committed','write',4]]]);
      assert.deepEqual(snapshot.finalState.sinkState.store.records.map(r=>[r.owner.actorId,r.data]),
        [['alpha','fixed'],['beta','fixed']]);
      assert.deepEqual(snapshot.seals,[{sinkId:'store',throughReceiverSequence:4}]);
      assert.equal(wire.length,2);
      assert.deepEqual(wire.map(reply=>reply.effects),pairs);
      assert.deepEqual(wire.map(reply=>reply.authority),authorities);
      assert.deepEqual(wire[1].drain,snapshot);
      const observed=await allocation.inspect({attempt:grant.attempt},signal);
      const wirePairs=wire.map(reply=>reply.effects);
      const digest=rows=>createHash('sha256').update(JSON.stringify([
        grant.attempt,grant.initial,wire.map(reply=>reply.authority),rows,false,wire[1].drain
      ])).digest('hex');
      assert.deepEqual(observed,{attempt:grant.attempt,digest:digest(wirePairs)});
      assert.notEqual(observed.digest,digest([wirePairs[0],wirePairs[1].slice(0,1)]));
      assert.notEqual(observed.digest,digest([wirePairs[1],wirePairs[0]]));
      assert.deepEqual(trial.events.map(e=>e.effect),mode==='omit'?originals.slice(0,3):originals);
      assert.deepEqual(trial.events.filter(e=>e.late).map(e=>[e.op.id,e.effect]),
        mode==='after-settlement'?[['beta',pairs[1][1]]]:[]);
      assert.equal(lateDeliveries,mode==='after-settlement'?1:0);
      assert.equal(trial.drain,mode==='omit'?'failed':'verified');
      if(mode==='omit'){
        assert.equal(trial.status,'inconclusive');
        assert.ok(trial.findings.some(f=>f.code==='DRAIN_INCOMPLETE'));
        assert.equal(trial.final,undefined);
      }else{
        assert.deepEqual(structuredClone(trial.final),snapshot.finalState);
        assert.equal(trial.status,'no-violation-observed');
        assert.deepEqual(trial.findings,[]);
      }
    }finally{received.unsubscribe(observe);await allocation.close();}
  });
}
