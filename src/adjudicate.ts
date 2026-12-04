import {equalJson,projectJson} from './json.js';
import {classify,collectors,type Diagnosis} from './observations.js';
import {independentState,reconcile} from './readback.js';
import {equalInitialState} from './validation.js';
import type {Trial} from './trial.js';
import type {AdapterIdentity,RunLimits,ScenarioSpec,World} from './types.js';

/** Second data-only pass in the supervisor. Do not import or invoke a fixture here. */
export function adjudicateCompletedTrial(
  receipt:Trial&{adapter?:AdapterIdentity},scenario:ScenarioSpec,world:World,limits:RunLimits,
  requiredAdapter?:AdapterIdentity,expectedDigests?:Readonly<Record<string,string>>,
):Trial&{adapter?:AdapterIdentity} {
  const adapter=receipt.adapter;
  const findings:Diagnosis[]=receipt.findings.filter(f=>!f.violation).slice(0,256);
  const observe=(f:Diagnosis)=>{
    if(!findings.some(x=>x.code===f.code&&x.operationId===f.operationId&&x.sinkId===f.sinkId&&
        x.ruleId===f.ruleId&&x.violation===f.violation)) findings.push(f);
  };
  const result={...receipt,findings};
  if(receipt.initial!=='verified'){
    return receipt.status==='violation'
      ?{...result,status:'inconclusive',findings:[...findings,{code:'RESET_UNVERIFIED',violation:false}]}
      :result;
  }
  if(!adapter||!receipt.initialState||requiredAdapter&&!equalJson(adapter,requiredAdapter)||
     expectedDigests&&expectedDigests[adapter.id]!==adapter.sourceDigest||
     !equalInitialState(receipt.initialState,world)||!independentState(receipt.initialState,scenario.sinks)){
    observe({code:'RESET_UNVERIFIED',violation:false});
    return {...result,initial:'failed',status:'inconclusive'};
  }
  try {
    const bus=collectors(scenario,limits);
    const operations=new Map(scenario.operations.map(op=>[op.id,op]));
    const tickets=new Map(scenario.operations.map(op=>[op.id,bus.newTicket(op)]));
    for(const [id,list] of receipt.ingress){
      if(!operations.has(id)||list.length!==1) observe({code:'OBSERVER_GAP',violation:false});
      for(const item of list) bus.recordIngress(id,item);
    }
    for(const event of receipt.events) {
      const id=event.op.id;
      const op=operations.get(id);
      if(!op||!equalJson(op,event.op)) {observe({code:'OBSERVER_GAP',violation:false});continue;}
      if(event.late) bus.complete(id);
      bus.observations.recordEffect(tickets.get(id),event.effect);
    }
    bus.close();
    for(const issue of bus.issues) observe(issue);
    const scope=receipt.recoveredOperation===undefined?scenario:
      {...scenario,operations:scenario.operations.filter(op=>op.id===receipt.recoveredOperation)};
    if(receipt.recoveredOperation!==undefined&&(scope.operations.length!==1||scope.operations[0]!.requires.length))
      throw Error('Invalid first settled operation');
    for(const issue of classify(scope,bus.events,bus.ingress,adapter.id)) observe(issue);
    for(const op of scope.operations){
      const out=receipt.responses.get(op.id);
      if(bus.ingress.get(op.id)?.length!==1) observe({code:'OBSERVER_GAP',operationId:op.id,violation:false});
      if(!out||out.kind!==op.expectedOutcome.kind||out.code!==op.expectedOutcome.code||
        op.expectedOutcome.requiredDataPointers.some(pointer=>!projectJson(out.data,pointer).found))
        observe({code:'CONTROL_FAILED',operationId:op.id,violation:false});
    }
    const final=receipt.final;
    const seals=receipt.seals;
    if(receipt.drain==='verified'&&final&&seals?.length===scenario.sinks.length&&
      scenario.sinks.every(s=>{
        const matches=seals.filter(item=>item.sinkId===s.id);
        const sequence=bus.watermarks.get(s.id)??0;
        return matches.length===1&&matches[0]?.throughReceiverSequence===sequence&&
          final.receiptWatermarks[s.id]===sequence&&final.sinkState[s.id]?.pendingWork===0;
      })){
      for(const sink of scenario.sinks){
        if(!reconcile(sink,receipt.initialState,final,bus.events))
          observe({code:'OBSERVER_GAP',sinkId:sink.id,violation:false});
      }
    }else{
      observe({code:'DRAIN_INCOMPLETE',violation:false});result.drain='failed';
      delete result.final;
    }
    result.events=bus.events;
    if(receipt.status==='violation'&&!findings.some(f=>f.violation)) observe({code:'OBSERVER_GAP',violation:false});
    result.status=findings.some(x=>x.violation)?'violation':receipt.status==='cancelled'?'cancelled':
      receipt.status==='no-violation-observed'&&findings.length===0?'no-violation-observed':'inconclusive';
    return result;
  }catch{
    observe({code:'OBSERVER_GAP',violation:false});
    return {...result,status:'inconclusive'};
  }
}
