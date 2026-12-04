import {setTimeout as delay} from 'node:timers/promises';
import {cloneJson, equalJson, projectJson} from './json.js';
import {collectors, classify, type MissingCopyCapture, type Diagnosis, type Event} from './observations.js';
import {independentState, reconcile} from './readback.js';
import {runSchedule, type ScheduleOptions} from './scheduler.js';
import {equalInitialState, validateStateSnapshot} from './validation.js';
import type {AdapterIdentity, Decision, Fixture, JsonValue, Outcome, RunLimits,
  ScenarioSpec, SinkSeal, StateSnapshot, Verdict, World} from './types.js';

type Verification = 'verified'|'failed'|'unknown'|'not-run';
export type TrialCheckpoint = 'before-drain'|'before-dispose';
export interface Trial {
  status: Verdict;
  initial: Verification;
  drain: Verification;
  dispose: Verification;
  findings: Diagnosis[];
  decisions: readonly Decision[];
  started: number;
  settled: number;
  events: readonly Event[];
  responses: ReadonlyMap<string,Outcome>;
  ingress: ReadonlyMap<string,readonly import('./types.js').Authority[]>;
  recoveredOperation?: string;
  initialState?: StateSnapshot;
  seals?: readonly SinkSeal[];
  final?: StateSnapshot;
}

async function bound<T>(fn:()=>Promise<T>|T, ms:number, signal?:AbortSignal):Promise<T> {
  if (ms<=0 || signal?.aborted) throw Error('Work deadline elapsed');
  let alarm:ReturnType<typeof setTimeout>|undefined;
  let abort:(()=>void)|undefined;
  try {
    return await Promise.race([
      new Promise<never>((_,reject)=>{
        abort=()=>reject(Error('Work deadline elapsed'));
        alarm=setTimeout(abort,ms);
        signal?.addEventListener('abort',abort,{once:true});
      }),
      Promise.resolve().then(fn),
    ]);
  } finally {
    if (alarm) clearTimeout(alarm);
    if (abort) signal?.removeEventListener('abort',abort);
  }
}
const cloneOutcome=(value:unknown,maxBytes:number):Outcome=>{
  const result=cloneJson(value,{maxBytes}) as unknown as Outcome;
  if (!result || (result.kind!=='allowed'&&result.kind!=='denied') ||
      typeof result.code!=='string' || !Object.hasOwn(result,'data'))
    throw Error('Invalid fixture outcome');
  return result;
};

export async function runTrial(scenario:ScenarioSpec, world:World, limits:RunLimits,
    signal:AbortSignal, schedule:Pick<ScheduleOptions,'strategy'|'seed'|'replay'>,
    requiredAdapter?:AdapterIdentity,expectedDigests?:Readonly<Record<string,string>>,
    retainEvidence?:(stage:TrialCheckpoint,trial:Trial&{adapter?:AdapterIdentity})=>Promise<void>,
    retainSetup?:(state:StateSnapshot,adapter:AdapterIdentity)=>Promise<void>,
    retainOperation?:(id:string,trial:Trial & {adapter?:AdapterIdentity})=>Promise<void>,
    observationWindow?:{open:()=>Promise<void>;confirm:()=>void}, missingCopies?:MissingCopyCapture):Promise<Trial & {adapter?:AdapterIdentity}> {
  const startedAt=Date.now();
  const timeLeft=()=>limits.trialTimeoutMs-(Date.now()-startedAt);
  const bus=collectors(scenario,limits,missingCopies);
  const responses=new Map<string,Outcome>();
  const result:Trial & {adapter?:AdapterIdentity}={status:'inconclusive',initial:'not-run',
    drain:'not-run',dispose:'not-run',findings:[],decisions:[],started:0,settled:0,
    events:bus.events,responses,ingress:bus.ingress};
  let fixture:Fixture|undefined;
  let acquisition:Promise<Fixture>|undefined;
  const localAbort=new AbortController();
  const trialSignal=AbortSignal.any([signal,localAbort.signal]);
  async function retain(stage:TrialCheckpoint, findings:Diagnosis[],completedSchedule=false){
    const positive=findings.some(f=>f.violation);
    if(!retainEvidence||(!positive&&!completedSchedule)) return;
    const remaining=Math.min(200,timeLeft()-limits.disposeTimeoutMs);
    if(remaining>0) try{
      await bound(()=>retainEvidence(stage,{...result,findings,status:positive?'violation':'inconclusive',dispose:'unknown'}),remaining);
    }catch{/* A failed send does not replace the worker's local adjudication. */}
  }

  try {
    fixture=await bound(()=>{
      acquisition=Promise.resolve(scenario.createFixture({world,signal:trialSignal,observations:bus.observations}));
      return acquisition;
    },timeLeft()-limits.disposeTimeoutMs,trialSignal);
    const live=fixture;
    if (requiredAdapter && !equalJson(live.adapter,requiredAdapter) ||
        !live.adapter || typeof live.adapter.id!=='string' ||
        expectedDigests && expectedDigests[live.adapter.id]!==live.adapter.sourceDigest) {
      result.findings.push({code:'CONTROL_FAILED',violation:false});
      return result;
    }
    result.adapter=live.adapter;
    const initial=validateStateSnapshot(await bound(()=>live.readInitialState(),
      timeLeft()-limits.disposeTimeoutMs,trialSignal));
    if (!equalInitialState(initial,world) || !independentState(initial,scenario.sinks)) {
      result.initial='failed';
      result.findings.push({code:'RESET_UNVERIFIED',violation:false});
      return result;
    }
    result.initial='verified';
    result.initialState=initial;
    if(retainSetup){
      const remaining=Math.min(200,timeLeft()-limits.disposeTimeoutMs);
      if(remaining>0) try {
        // Setup transport is bounded and never runs inside fixture callbacks.
        await bound(()=>retainSetup(initial,live.adapter),remaining,trialSignal);
      }catch{/* An undelivered setup record does not create a retained fact. */}
    }
    const execution=await runSchedule(scenario.operations.map(op=>({
      id:op.id,requires:op.requires,async invoke(checkpoint) {
        const ticket=bus.newTicket(op);
        try {
          responses.set(op.id,cloneOutcome(await live.invoke({
            operationId:op.id,actorId:op.actorId,action:op.action,input:op.input,bindingKey:op.bindingKey,
          },{ticket,signal:trialSignal,checkpoint,recordIngress:a=>bus.recordIngress(op.id,a)}),limits.maxValueBytes));
        } finally {bus.complete(op.id);}
      },
    })),{...schedule,signal:trialSignal,timeoutMs:Math.max(1,timeLeft()-limits.disposeTimeoutMs-
          limits.drainTimeoutMs-limits.lateObservationMs)},retainOperation?async(id,decisions)=>{
      if(bus.issues.length||responses.size!==1||!responses.has(id)||bus.ingress.get(id)?.length!==1)return;
      try {
        await bound(()=>retainOperation(id,{...result,decisions,started:1,settled:1,dispose:'unknown'}),
          Math.min(200,timeLeft()-limits.disposeTimeoutMs-limits.drainTimeoutMs),trialSignal);
      }catch{/* Optional evidence cannot substitute for a later phase. */}
    }:undefined);
    result.decisions=execution.decisions;
    result.started=execution.started.length;
    result.settled=execution.settled.length;
    if (execution.status!=='complete') result.findings.push({
      code:execution.status==='error'?'FIXTURE_ERROR':execution.status==='limit'?'LIMIT_REACHED':'SCHEDULE_MISMATCH',
      violation:false});
    for (const op of scenario.operations) {
      const outcome=responses.get(op.id);
      if (bus.ingress.get(op.id)?.length!==1) result.findings.push({
        code:'OBSERVER_GAP',operationId:op.id,violation:false
      });
      if (!outcome || outcome.kind!==op.expectedOutcome.kind || outcome.code!==op.expectedOutcome.code ||
          op.expectedOutcome.requiredDataPointers.some(p=>!projectJson(outcome.data,p).found))
        result.findings.push({code:'CONTROL_FAILED',operationId:op.id,violation:false});
    }
    // Offer completed scheduling facts or already observed direct findings. No fixture
    // callback waits for transport. The final paired comparison still needs
    // complete schedule, drain and state readback evidence.
    if(retainEvidence&&result.adapter) {
      try {
        await retain('before-drain',[...result.findings,...bus.issues,
          ...classify(scenario,bus.events,bus.ingress,result.adapter.id)],execution.status==='complete');
      }catch{/* Evidence is adjudicated again from the final facts. */}
    }
    if (!trialSignal.aborted) try {
      let consistent=false;
      for (let attempt=0;attempt<2;attempt++) {
        const receipt=await bound(()=>live.drain(trialSignal),
          Math.min(limits.drainTimeoutMs,timeLeft()-limits.disposeTimeoutMs-limits.lateObservationMs),trialSignal);
        const state=validateStateSnapshot(receipt.finalState);
        await bound(()=>delay(limits.lateObservationMs,undefined,{signal:trialSignal}),
          timeLeft()-limits.disposeTimeoutMs,trialSignal);
        consistent=receipt.pendingWork===0 && receipt.seals.length===scenario.sinks.length &&
          scenario.sinks.every(({id})=>{
            const seals=receipt.seals.filter(s=>s.sinkId===id);
            const n=bus.watermarks.get(id)??0;
            return seals.length===1 && seals[0]?.throughReceiverSequence===n &&
              state.receiptWatermarks[id]===n && state.sinkState[id]?.pendingWork===0;
          });
        if (consistent) {result.final=state;result.seals=receipt.seals;break;}
      }
      result.drain=consistent?'verified':'failed';
    } catch {result.drain='failed';}
    if (result.drain!=='verified') result.findings.push({code:'DRAIN_INCOMPLETE',violation:false});
    if (result.final) for (const sink of scenario.sinks) {
      if (!reconcile(sink,initial,result.final,bus.events))
        result.findings.push({code:'OBSERVER_GAP',sinkId:sink.id,violation:false});
    }
    return result;
  } catch {
    result.findings.push({code:'FIXTURE_ERROR',violation:false});
    return result;
  } finally {
    bus.close();
    result.findings.push(...bus.issues);
    if (result.initial==='verified' && result.adapter) {
      try {for (const item of classify(scenario,bus.events,bus.ingress,result.adapter.id)) result.findings.push(item);}
      catch {result.findings.push({code:'OBSERVER_GAP',violation:false});}
    }
    await retain('before-dispose',result.findings);
    if(observationWindow && result.final && result.drain==='verified' && !result.findings.length){
      const ms=Math.min(1000,timeLeft()-limits.disposeTimeoutMs);
      const end=performance.now()+ms;
      try {
        await bound(observationWindow.open,ms,trialSignal);
        if(!trialSignal.aborted && performance.now()<end) observationWindow.confirm();
      } catch { /* An optional read cannot replace the trial or delay cleanup past its budget. */ }
    }
    localAbort.abort();
    if (!fixture && acquisition) {
      // A cooperative factory can still hand back a fixture after it loses the
      // acquisition race. Never invoke that fixture; give it one chance to clean up.
      // Cleanup is best effort and cannot upgrade the already incomplete result.
      void acquisition.then(late=>bound(()=>late.dispose(),limits.disposeTimeoutMs)).catch(()=>{});
    }
    if (fixture) {
      const owned=fixture;
      try {
        await bound(()=>owned.dispose(),Math.min(limits.disposeTimeoutMs,timeLeft()));
        result.dispose='verified';
      } catch {
        result.dispose='failed';
        result.findings.push({code:'FIXTURE_ERROR',violation:false});
      }
    }
    result.status=result.findings.some(f=>f.violation)?'violation':signal.aborted?'cancelled':
      result.findings.length===0 && result.drain==='verified' && result.dispose==='verified'
      ?'no-violation-observed':'inconclusive';
  }
}

function values(data:JsonValue,pointers:readonly string[]):JsonValue[]|undefined {
  const items:JsonValue[]=[];
  for (const p of pointers) {
    const v=projectJson(data,p);
    if (!v.found) return undefined;
    items.push(v.value);
  }
  return items;
}
export function projectedView(s:ScenarioSpec,t:Trial):JsonValue|undefined {
  if (t.initial!=='verified' || t.drain!=='verified' || t.dispose!=='verified' ||
      !t.final || t.started!==s.operations.length || t.settled!==s.operations.length ||
      t.findings.some(f=>!f.violation && f.code!=='LATE_EFFECT')) return undefined;
  const actor=s.worlds.protectedActorId;
  const response:JsonValue[]=[];
  const effects:JsonValue[]=[];
  const state:JsonValue[]=[];
  for (const projection of s.responseProjections) {
    if (s.operations.find(o=>o.id===projection.operationId)?.actorId!==actor) continue;
    const item=t.responses.get(projection.operationId);
    if (!item) return undefined;
    const p=values(item.data,projection.dataPointers);
    if (!p) return undefined;
    response.push([projection.operationId,item.kind,item.code,p]);
  }
  for (const sink of s.sinks) {
    for (const {op,effect:e} of t.events) {
      if (op.actorId!==actor || e.sinkId!==sink.id) continue;
      const p=values(e.data,sink.dataPointers);
      if (!p) return undefined;
      effects.push(cloneJson([op.id,e.sinkId,e.action,e.logicalOccurrence,e.stage,e.authority,e.targetOwner,p]));
    }
    if (!sink.visibleToActorIds.includes(actor)) continue;
    const records=t.final.sinkState[sink.id]?.records;
    if (!records) return undefined;
    for (const rec of [...records].sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)) {
      if (!(rec.owner.kind==='actor' ? rec.owner.actorId===actor : sink.sharedOwnerRuleIds.includes(rec.owner.ruleId))) continue;
      const p=values(rec.data,sink.dataPointers);
      if (!p) return undefined;
      state.push(cloneJson([sink.id,rec.key,rec.owner,p]));
    }
  }
  return {response,effects,state};
}
