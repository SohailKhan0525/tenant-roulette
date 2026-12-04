import assert from 'node:assert/strict';
import {arch,cpus,platform,release} from 'node:os';
import {performance} from 'node:perf_hooks';
import {classify} from '../dist/observations.js';
import {defineIsolationSuite,runIsolationSuite,replayIsolationSuite} from '../dist/index.js';
import {fixtureSuite} from '../fixtures/memory-suite.mjs';
import projectionControl from '../fixtures/projection-control.mjs';

const benchOptions={limits:{maxSchedules:1,lateObservationMs:0}};
const warmup=10,samples=30;
const results=[];
const q=(array,p)=>[...array].sort((a,b)=>a-b)[Math.ceil(array.length*p)-1];
async function measure(name,prepare,operate,verify){
  const values=[];
  let checked;
  for(let i=0;i<warmup+samples;i++){
    const input=await prepare();
    const start=performance.now();
    const output=await operate(input);
    const elapsed=performance.now()-start;
    checked=verify(output,input);
    if(i>=warmup) values.push(elapsed);
  }
  results.push({name,warmup,samples,work:checked,medianMs:q(values,.5),p95Ms:q(values,.95),rawMs:values});
}

const variantScenario=(base,id,width)=>{
  const operations=Array.from({length:width},(_,i)=>{
    const op=base.operations[i%2];
    return {...op,id:'op'+i,bindingKey:'op'+i};
  });
  return {...base,id,operations,responseProjections:operations.map(({id})=>({operationId:id,dataPointers:['']}))};
};
function validationCase(scenarios, width){
  const suite=fixtureSuite();
  return {...suite,scenarios:Array.from({length:scenarios},(_,i)=>
    variantScenario(suite.scenarios[i%2],'case'+i,width))};
}
function validateWork(result,input){
  const operations=result.scenarios.reduce((sum,s)=>sum+s.operations.length,0);
  assert.notEqual(result,input);
  assert.equal(result.scenarios.length,input.scenarios.length);
  assert.equal(operations,input.scenarios.reduce((sum,s)=>sum+s.operations.length,0));
  assert(Object.isFrozen(result.scenarios));
  return {scenarios:result.scenarios.length,operations};
}
await measure('small manifest validation',()=>validationCase(2,2),defineIsolationSuite,validateWork);
await measure('16 scenarios × 32 operations validation',()=>validationCase(16,32),defineIsolationSuite,validateWork);

function classifierCase(){
  const base=fixtureSuite().scenarios[0];
  const scenario=variantScenario(base,'full-width',32);
  scenario.operations=scenario.operations.map(op=>({...op,effectRules:op.effectRules.map(rule=>({
    ...rule,attempted:{min:64,max:64},committed:{min:64,max:64},
  }))}));
  const adapterId=scenario.sinks[0].adapter.id;
  const ingress=new Map();
  const events=[];
  for(const op of scenario.operations){
    const principal=scenario.actors.find(actor=>actor.id===op.actorId).principal;
    ingress.set(op.id,[{kind:'known',principal,provenance:{source:'ingress-boundary',adapterId,surface:'entry'}}]);
    for(let n=1;n<=64;n++){
      const body={sinkId:'store',effectId:'e'+events.length,action:op.action,logicalOccurrence:n,
        authority:{kind:'known',principal,provenance:{source:'receiver',adapterId,surface:'store'}},
        targetOwner:{kind:'actor',actorId:op.actorId},receiverBinding:op.bindingKey,data:'fixed',
        provenance:{source:'receiver',adapterId,surface:'store'}};
      events.push({op,effect:{...body,stage:'attempted',receiverSequence:events.length+1},late:false});
      events.push({op,effect:{...body,stage:'committed',receiverSequence:events.length+1},late:false});
    }
  }
  return {scenario,events,ingress,adapterId};
}
{
  const {scenario,events,ingress,adapterId}=classifierCase();
  const missing=classify(scenario,events.slice(0,-1),ingress,adapterId);
  assert(missing.some(x=>x.code==='CONTROL_FAILED'), 'omitted receipt did not trigger the negative control');
}
await measure('direct receipt classifier at 32 operations / 4096 receipts',classifierCase,
  p=>classify(p.scenario,p.events,p.ingress,p.adapterId),(findings,p)=>{
    assert.equal(p.scenario.operations.length,32);
    assert.equal(p.events.length,4096);
    assert.deepEqual(findings,[]);
    return {operations:32,receipts:4096,negativeControl:'one omitted receipt rejected'};
  });

const toWork=({summary})=>({trials:summary.trials,operations:summary.observedOperations,
  receipts:summary.observedReceipts,schedules:summary.completedSchedules,calibrationPassed:summary.calibrationPassed});
await measure('synthetic projection regression and reduction',projectionControl,
  suite=>runIsolationSuite(suite,{...benchOptions,shrink:true}),report=>{
    assert.equal(report.verdict,'violation');
    assert.equal(report.witnesses.length,2);
    const work=toWork(report);
    assert.deepEqual(work,{trials:12,operations:30,receipts:48,schedules:2,calibrationPassed:false});
    const candidates=report.details.reduction.map(({attemptedCandidates,validCandidates,acceptedCandidates,invalidCandidates,inconclusiveCandidates})=>
      ({attemptedCandidates,validCandidates,acceptedCandidates,invalidCandidates,inconclusiveCandidates}));
    assert.equal(candidates.length,2);
    for(const counts of candidates) assert.deepEqual(counts,{attemptedCandidates:5,validCandidates:1,acceptedCandidates:1,invalidCandidates:4,inconclusiveCandidates:0});
    return {...work,candidates};
  });
const control=await runIsolationSuite(projectionControl(),{...benchOptions,shrink:true});
const witness=control.witnesses[0];
await measure('replay one synthetic projection regression',projectionControl,
  suite=>replayIsolationSuite(suite,witness),report=>{
    assert.equal(report.verdict,'violation');
    assert(report.findings.some(f=>JSON.stringify(f.signature)===JSON.stringify(witness.targetSignature)));
    const work=toWork(report);
    assert.deepEqual(work,{trials:3,operations:6,receipts:12,schedules:1,calibrationPassed:false});
    return work;
  });

console.log(JSON.stringify({node:process.version,platform:platform(),osRelease:release(),arch:arch(),
  cpu:cpus()[0]?.model,workloads:results},null,2));
