import assert from 'node:assert/strict';
import test from 'node:test';
import {runSchedule} from '../dist/scheduler.js';

// Model this tiny deterministic class as a partial order on immutable events.
// It deliberately uses no scheduler symbols, randomness, or internal state.
function legalTapes(spec) {
  const last=Object.fromEntries(spec.map(({id,labels})=>[id,id+':'+labels.length]));
  const graph=spec.flatMap(({id,labels,requires})=>['$dispatch',...labels].map((label,i)=>({
    name:id+':'+i,
    gate:{operationId:id,label,occurrence:i},
    parents:i===0?requires.map(dep=>last[dep]):[id+':'+(i-1)],
  })));
  const tapes=[];
  function enumerate(done, tape) {
    if(done.size===graph.length){tapes.push(tape);return;}
    const ready=graph.filter(e=>!done.has(e.name)&&e.parents.every(p=>done.has(p)));
    for(const event of ready){
      enumerate(new Set([...done,event.name]),[...tape,{enabled:ready.map(x=>x.gate),release:event.gate}]);
    }
  }
  enumerate(new Set(),[]);
  return tapes;
}

test('replays every tape independently enumerated for tiny partial orders',async()=>{
  const cases=[
    {expected:30,spec:[{id:'A',labels:['a'],requires:[]},{id:'B',labels:['b'],requires:[]},{id:'C',labels:[],requires:[]}]},
    {expected:2,spec:[{id:'A',labels:['step'],requires:[]},{id:'B',labels:[],requires:['A']},{id:'C',labels:[],requires:['A']}]},
  ];
  // A's two events must precede both dependent dispatches in the second case;
  // that leaves exactly two orders.
  for(const {spec,expected} of cases){
    const tapes=legalTapes(spec);
    assert.equal(tapes.length,expected);
    for(const tape of tapes){
      const seen=[];
      const ops=spec.map(({id,labels,requires})=>({id,requires,async invoke(checkpoint){
        seen.push({operationId:id,label:'$dispatch',occurrence:0});
        for(const [i,label] of labels.entries()){
          await checkpoint(label);
          seen.push({operationId:id,label,occurrence:i+1});
        }
      }}));
      const replay=await runSchedule(ops,{replay:tape});
      assert.equal(replay.status,'complete',replay.detail);
      assert.deepEqual(replay.decisions,tape);
      assert.deepEqual(seen,tape.map(d=>d.release));
    }
  }
});
