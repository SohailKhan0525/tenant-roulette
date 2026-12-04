import assert from 'node:assert/strict';
import {arch,cpus,platform,release} from 'node:os';
import {performance} from 'node:perf_hooks';
import {createControlledMemoryFixtureState,createControlledHttpFixtureState} from '../dist/fixtures.js';
import {collectors} from '../dist/observations.js';
import {resolveLimits} from '../dist/limits.js';

const adapter={id:'bench-notes',version:'1.0.0',sourceDigest:'a'.repeat(64)};
const sinkId='notes';
const ids=['alpha','beta'];
const principals={alpha:{subject:'a',tenant:'left'},beta:{subject:'b',tenant:'right'}};
const actorRecordKeys={alpha:'note-a',beta:'note-b'};
const limits=resolveLimits({});
const owner=actorId=>({kind:'actor',actorId});
const spec={
  sinks:[{id:sinkId,adapter}],
  operations:ids.map(id=>({id,bindingKey:id,actorId:id,action:'write',effectRules:[]})),
};
const sizes={rounds:8,operations:16,receipts:32};
const makeWorld=()=>({id:'bench-world',publicData:null,privateData:{alpha:0,beta:0},
  initialSinkState:{notes:{records:ids.map(id=>({key:actorRecordKeys[id],owner:owner(id),data:0})),
    pendingWork:0,committedEffectIds:[]}}});
const warmups=10,samples=30;
const q=(array,p)=>[...array].sort((a,b)=>a-b)[Math.ceil(array.length*p)-1];
const stats=rawMs=>({medianMs:q(rawMs,.5),p95Ms:q(rawMs,.95),rawMs});

async function run(name,collect){
  const bus=collectors(spec,limits);
  const signal=AbortSignal.timeout(10_000);
  // Both modes run the identical receiver, business operation, receipt emitter
  // and readback. Only the observation consumer differs.
  const context={signal,world:makeWorld(),observations:collect?bus.observations:{
    recordEffect(){},recordUnattributed(){},
  }};
  const started=performance.now();
  const receiver=await (name==='http'?createControlledHttpFixtureState:createControlledMemoryFixtureState)({
    adapter,sinkId,context,actorRecordKeys,principals,
  });
  const setup=performance.now()-started;
  let dispose;
  try{
    const initial=await receiver.state.readInitialState();
    assert.equal(initial.receiptWatermarks[sinkId],0);
    const input=spec.operations.map(op=>({op,ticket:bus.newTicket(op)}));
    const t=performance.now();
    let completed=0;
    for(let i=1;i<=sizes.rounds;i++){
      for(const {op,ticket} of input){
        const {actorId,bindingKey}=op;
        const req={action:'write',receiverBinding:bindingKey,recordKey:actorRecordKeys[actorId],
          principal:principals[actorId],data:i};
        const outcome=await (name==='http'?receiver.access(req,{ticket,signal,checkpoint:async()=>{},recordIngress(){}}):
          receiver.access({...req,ticket}));
        assert.equal(outcome.data,i);
        assert.equal(outcome.kind,'allowed');
        completed++;
      }
    }
    const work=performance.now()-t;
    const at=performance.now();
    const seal=await receiver.state.drain(signal);
    const drain=performance.now()-at;
    assert.equal(completed,sizes.operations);
    assert.equal(seal.pendingWork,0);
    assert.equal(seal.seals[0].throughReceiverSequence,sizes.receipts);
    assert.equal(seal.finalState.receiptWatermarks[sinkId],sizes.receipts);
    assert.equal(seal.finalState.sinkState[sinkId].committedEffectIds.length,sizes.operations);
    for(const id of ids) assert.equal(seal.finalState.privateData[id],sizes.rounds);
    assert.equal(bus.events.length,collect?sizes.receipts:0);
    assert.equal(bus.issues.length,0);
    const result={setup,work,drain};
    const ending=performance.now();
    await receiver.state.dispose();
    dispose=performance.now()-ending;
    return {...result,dispose};
  } finally {
    bus.close();
    if(dispose===undefined) await receiver.state.dispose();
  }
}

const data=[];
for(const receiver of ['memory','http']){
  const modes={'discard':[],'collect':[]};
  for(let i=0;i<warmups+samples;i++){
    // Alternate order to reduce systematic first/second-run skew.
    for(const collected of i%2?[true,false]:[false,true]){
      const s=await run(receiver,collected);
      if(i>=warmups) modes[collected?'collect':'discard'].push(s);
    }
  }
  for(const [mode,list] of Object.entries(modes)){
    data.push({receiver,mode,warmups,samples,sizes,
      phases:Object.fromEntries(['setup','work','drain','dispose'].map(key=>[key,stats(list.map(x=>x[key]))]))});
  }
}
console.log(JSON.stringify({node:process.version,platform:platform(),osRelease:release(),arch:arch(),
  cpu:cpus()[0]?.model,notes:'Comparison isolates collection versus discarding emitted receipts. Same work and seal in both modes. Not whole-run or network overhead.',data},null,2));
