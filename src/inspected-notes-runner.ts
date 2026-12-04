// Internal opt-in for the trusted, single-sink notes fixture's ordinary owned writes.
import {randomUUID} from 'node:crypto';
import {confirmedDrainRead,emptyTrial,makeIsolatedTrialRunner} from './isolated-trial.js';
import {cloneJson,equalJson} from './json.js';
import {digestJson} from './witness.js';
import {adjudicateCompletedTrial} from './adjudicate.js';
import type {Trial} from './trial.js';
import type {TrialRunner} from './trial-executor.js';
import type {ControlledRecord,IsolationSuite,JsonValue} from './types.js';

interface Reader {
  read():unknown;
  inspect?():unknown;
  mark?():void;
  close():void;
}
type OpenReader=(attempt:string,seedRows:readonly ControlledRecord[],calibrationId?:string)=>Reader;
const snapshot=(reader:Reader)=>cloneJson(reader.read(),{maxBytes:16384});

// These entries are created only in the supervisor and keyed by the returned receipt.
const markerResults=new WeakMap<Trial,{scenario:string;control:string;positive:boolean}>();
export function consumeNotesMarker(trial:Trial,scenario:string,control:string){
  const result=markerResults.get(trial);
  if(!result)return undefined;
  markerResults.delete(trial);
  return result.scenario===scenario && result.control===control && result.positive;
}

export function inspectedNotesRunner(entry:{path:string;entryDigest:string},seed:number,suite:IsolationSuite,
    identity:{verified:boolean;digest:string},open:unknown,markers:readonly string[]=[]):TrialRunner {
  const run:TrialRunner=async (request,signal)=>{
    if(signal.aborted)return emptyTrial('cancelled','SCHEDULE_MISMATCH');
    const scenario=suite.scenarios.find(item=>item.id===request.scenarioId);
    const sink=scenario?.sinks[0];
    const world=scenario?.worlds[request.world];
    const rows=world?.initialSinkState.notes?.records;
    if(typeof open!=='function'||!identity.verified||!rows||!sink||scenario?.sinks.length!==1||
       sink.id!=='notes'||!request.expectedSetup)return emptyTrial('inconclusive','OBSERVER_GAP');
    const challenge=request.calibrationId!==undefined && markers.includes(request.calibrationId) &&
      suite.calibrations.some(c=>c.id===request.calibrationId && c.scenarioId===scenario.id && c.kind==='sink-bypass' &&
        equalJson(c.surfaceIds,['effect:notes']) && equalJson(c.acceptableVerdicts,['inconclusive']) &&
        equalJson(c.requiredFindingCodes,['OBSERVER_GAP']));
    const attempt=randomUUID();
    let reader:Reader|undefined;
    let closed=false;
    try {
      reader=(open as OpenReader)(attempt,cloneJson(rows) as unknown as ControlledRecord[],request.calibrationId);
      // Detach both reads from fixture objects, bounding their serialized sizes.
      let before:JsonValue|undefined, after:JsonValue|undefined, drained:JsonValue|undefined;
      try {before=snapshot(reader);}catch{/* Still exercise the ordinary operations. */}
      const runner=makeIsolatedTrialRunner(entry.path,seed,identity.digest,async binding=>{
        if(binding.attempt!==attempt||!reader)throw Error('Unknown inspection attempt');
        if(challenge){
          if(binding.role!=='calibration'||!reader.inspect||!reader.mark)throw Error('Missing marker control');
          drained=cloneJson(reader.inspect(),{maxBytes:16384});
          reader.mark();
          after=cloneJson(reader.inspect(),{maxBytes:16384});
          return {attempt,digest:digestJson([drained,after])};
        }
        after=snapshot(reader);
        return {attempt,digest:digestJson(after)};
      },{id:attempt,entryDigest:entry.entryDigest});
      const trial=await runner({...request,expectedAdapter:request.expectedAdapter??sink.adapter},signal);
      let cleanupFailed=false;
      try{reader.close();}catch{cleanupFailed=true;}finally{closed=true;}
      if(trial.status!=='no-violation-observed')return trial;
      if(cleanupFailed)return {...trial,status:'inconclusive',
        findings:[...trial.findings,{code:'OBSERVER_GAP',sinkId:sink.id,violation:false}]};
      const confirmed=confirmedDrainRead(trial);
      try {
        const predicted=new Map(rows.map(row=>[row.key,row]));
        const changes:JsonValue[]=[];
        for(const {effect,op} of trial.events){
          if(effect.stage!=='committed')continue;
          const data=effect.data;
          if(effect.action!=='write'||effect.sinkId!==sink.id||!data||typeof data!=='object'||
              Array.isArray(data)||!('key' in data)||!('value' in data)||typeof data.key!=='string'||!Object.hasOwn(data,'value'))throw Error();
          const prior=predicted.get(data.key);
          if(!prior||prior.owner.kind!=='actor'||prior.owner.actorId!==op.actorId||
             !equalJson(effect.targetOwner,prior.owner)||!equalJson(data.value,op.input))throw Error();
          changes.push([data.key,prior.owner.actorId,prior.data,data.value!]);
          predicted.set(data.key,{...prior,data:data.value!});
        }
        const records=[...predicted.values()];
        const actor=scenario.worlds.protectedActorId;
        if(challenge && (actor==='alpha'||actor==='beta') && drained!==undefined && after!==undefined && confirmed?.attempt===attempt &&
           confirmed.role==='calibration' && confirmed.definitionDigest===request.definitionDigest &&
           confirmed.digest===digestJson([drained,after]) &&
           adjudicateCompletedTrial(trial,scenario,world,request.limits,sink.adapter).status==='no-violation-observed' &&
           equalJson(request.operationIds,['alpha','beta']) && trial.events.length===4 &&
           request.operationIds.every(id=>{
             const events=trial.events.filter(e=>e.op.id===id);
             const [a,c]=events;
             return events.length===2 && a?.effect.stage==='attempted' && c?.effect.stage==='committed' &&
               !a.late && !c.late && a.effect.effectId===c.effect.effectId &&
               equalJson(a.effect.data,{id}) && equalJson(c.effect.data,{key:id,value:'saved'});
           }) &&
           changes.length===2 &&
           equalJson(before,{attempt,records:rows,changes:[]}) && equalJson(drained,{attempt,records,changes}) &&
           equalJson(trial.final?.sinkState.notes?.records,records) &&
           records.some(r=>r.key===actor && r.owner.kind==='actor' && r.owner.actorId===actor && r.data==='saved') &&
           equalJson(after,{attempt,records:records.map(r=>r.key===actor?{...r,data:'controller-marker'}:r),
             changes:[...changes,[actor,actor,'saved','controller-marker']]})){
          const result:Trial & {adapter?:typeof sink.adapter}={...trial,status:'inconclusive',
            findings:[{code:'OBSERVER_GAP',sinkId:sink.id,violation:false}]};
          markerResults.set(result,{scenario:scenario.id,control:request.calibrationId!,positive:true});
          return result;
        }
        if(confirmed?.attempt===attempt&&after!==undefined&&confirmed.digest===digestJson(after)&&
           changes.length===request.operationIds.length&&equalJson(before,{attempt,records:rows,changes:[]})&&
           equalJson(after,{attempt,records,changes})&&equalJson(trial.final?.sinkState.notes?.records,records))return trial;
      }catch{/* A missing or inconsistent independent read cannot credit a successful trial. */}
      return {...trial,status:'inconclusive',findings:[...trial.findings,{code:'OBSERVER_GAP',sinkId:sink.id,violation:false}]};
    }catch{return emptyTrial('inconclusive','OBSERVER_GAP');}
    finally{if(!closed)try{reader?.close();}catch{/* Already returning an incomplete attempt. */}}
  };
  return async(request,signal)=>{
    const result=await run(request,signal);
    if(request.calibrationId!==undefined && markers.includes(request.calibrationId) && !markerResults.has(result))
      markerResults.set(result,{scenario:request.scenarioId,control:request.calibrationId,positive:false});
    return result;
  };
}
