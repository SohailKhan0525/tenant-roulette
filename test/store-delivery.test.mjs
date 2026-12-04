import {isDeepStrictEqual} from 'node:util';
import test from 'node:test';
import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
import {createHash} from 'node:crypto';
import suite from '../examples/controller-loopback.mjs';
import {allocateWrites,workerFixture} from '../dist/owned-loopback.js';
import {resolveLimits} from '../dist/limits.js';
import {adjudicateCompletedTrial} from '../dist/adjudicate.js';
import {runTrial} from '../dist/trial.js';

for(const mode of ['healthy','omit','after-settlement','late-label','late-pair']){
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
      const pending=[];
      let settledPrefix;
      let snapshot,held,lateDeliveries=0;
      const trial=await runTrial({...s,createFixture(ctx){
        const fixture=make({...ctx,observations:{...ctx.observations,recordEffect(ticket,e){
          assert.ok(originals.length<4);
          originals.push(structuredClone(e));
          if(mode==='late-pair' && e.receiverBinding==='beta'){
            assert.ok(pending.length<2);
            const copy={...structuredClone(e),action:'calibrationLabel'};
            pending.push(()=>ctx.observations.recordEffect(ticket,copy));
            return;
          }
          if(e.receiverBinding==='beta' && e.stage==='committed' && mode!=='healthy'){
            if(mode!=='omit'){
              assert.equal(held,undefined);
              const copy=structuredClone(e);
              if(mode==='late-label')copy.action='calibrationLabel';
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
          if(pending.length){
            assert.deepEqual(settledPrefix,[2,['alpha','beta'],[1,2]]);
            for(const deliver of pending.splice(0))deliver();
          }
          if(held){const deliver=held;held=undefined;deliver();lateDeliveries++;}
          snapshot=await fixture.drain(signal);
          return snapshot;
        }};
      }},world,resolveLimits({lateObservationMs:0}),signal,{strategy:'sequential',seed:3},adapter,undefined,async(stage,t)=>{
        if(stage==='before-drain')settledPrefix=[t.settled,[...t.responses.keys()],t.events.map(e=>e.effect.receiverSequence)];
      });
      const reviewed=adjudicateCompletedTrial(trial,s,world,resolveLimits({lateObservationMs:0}),adapter);
      if(mode!=='late-pair'){
        assert.equal(reviewed.status,['omit','late-label'].includes(mode)?'inconclusive':'no-violation-observed');
        assert.deepEqual([...new Set(reviewed.findings.map(f=>f.code))].sort(),
          mode==='omit'?['CONTROL_FAILED','DRAIN_INCOMPLETE']:mode==='late-label'?['CONTROL_FAILED','OBSERVER_GAP']:[]);
        assert.equal(reviewed.events.filter(e=>e.late).length,['after-settlement','late-label'].includes(mode)?1:0);
      }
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
      if(mode==='late-pair'){
        const expected=wirePairs[1].map(e=>({...e,action:'calibrationLabel'}));
        const events=reviewed.events.filter(e=>e.late);
        const exact=items=>items.length===2 && items.every((e,i)=>e.op.id==='beta' &&
          isDeepStrictEqual(structuredClone(e.effect),expected[i]));
        assert.ok(exact(events));
        assert.ok(!exact(events.slice(1)) && !exact([]) && !exact(events.toReversed()));
        assert.ok(!exact(events.map(e=>({...e,op:{id:'alpha'}}))));
        assert.deepEqual(reviewed.events.slice(0,2).map(e=>structuredClone(e.effect)),wirePairs[0]);
        assert.equal(reviewed.status,'violation');
        for(const code of ['LATE_EFFECT','FORBIDDEN_EFFECT']){
          const linked=reviewed.findings.filter(f=>f.code===code);
          assert.ok(linked.length>0 && linked.every(f=>f.operationId==='beta' && f.sinkId==='store' &&
            expected.some(copy=>isDeepStrictEqual(structuredClone(f.effect),copy))));
        }
        assert.equal(reviewed.drain,'verified');
        assert.deepEqual(structuredClone(reviewed.final),snapshot.finalState);
        assert.deepEqual(structuredClone(reviewed.seals),snapshot.seals);
        return;
      }
      const delivered=structuredClone(originals);
      if(mode==='late-label')delivered[3].action='calibrationLabel';
      assert.deepEqual(trial.events.map(e=>e.effect),mode==='omit'?originals.slice(0,3):delivered);
      assert.deepEqual(trial.events.filter(e=>e.late).map(e=>[e.op.id,e.effect]),
        ['after-settlement','late-label'].includes(mode)?[['beta',delivered[3]]]:[]);
      assert.equal(lateDeliveries,['after-settlement','late-label'].includes(mode)?1:0);
      assert.equal(trial.drain,mode==='omit'?'failed':'verified');
      if(mode==='omit'){
        assert.equal(trial.status,'inconclusive');
        assert.ok(trial.findings.some(f=>f.code==='DRAIN_INCOMPLETE'));
        assert.equal(trial.final,undefined);
      }else{
        assert.deepEqual(structuredClone(trial.final),snapshot.finalState);
        assert.equal(trial.status,reviewed.status);
        if(mode!=='late-label')assert.deepEqual(trial.findings,[]);
      }
    }finally{received.unsubscribe(observe);await allocation.close();}
  });
}
