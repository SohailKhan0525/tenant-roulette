// Internal opt-in for the trusted, single-sink notes fixture's ordinary owned writes.
import {randomUUID} from 'node:crypto';
import {confirmedDrainRead,emptyTrial,makeIsolatedTrialRunner} from './isolated-trial.js';
import {cloneJson,equalJson} from './json.js';
import {digestJson} from './witness.js';
import type {TrialRunner} from './trial-executor.js';
import type {ControlledRecord,IsolationSuite,JsonValue} from './types.js';

interface Reader {
  read():unknown;
  close():void;
}
type OpenReader=(attempt:string,seedRows:readonly ControlledRecord[],calibrationId?:string)=>Reader;
const snapshot=(reader:Reader)=>cloneJson(reader.read(),{maxBytes:16384});

export function inspectedNotesRunner(entry:{path:string;entryDigest:string},seed:number,suite:IsolationSuite,
    identity:{verified:boolean;digest:string},open:unknown):TrialRunner {
  return async (request,signal)=>{
    if(signal.aborted)return emptyTrial('cancelled','SCHEDULE_MISMATCH');
    const scenario=suite.scenarios.find(item=>item.id===request.scenarioId);
    const sink=scenario?.sinks[0];
    const world=scenario?.worlds[request.world];
    const rows=world?.initialSinkState.notes?.records;
    if(typeof open!=='function'||!identity.verified||!rows||!sink||scenario?.sinks.length!==1||
       sink.id!=='notes'||!request.expectedSetup)return emptyTrial('inconclusive','OBSERVER_GAP');
    const attempt=randomUUID();
    let reader:Reader|undefined;
    let closed=false;
    try {
      reader=(open as OpenReader)(attempt,cloneJson(rows) as unknown as ControlledRecord[],request.calibrationId);
      // Detach both reads from fixture objects, bounding their serialized sizes.
      let before:JsonValue|undefined, after:JsonValue|undefined;
      try {before=snapshot(reader);}catch{/* Still exercise the ordinary operations. */}
      const runner=makeIsolatedTrialRunner(entry.path,seed,identity.digest,async binding=>{
        if(binding.attempt!==attempt||!reader)throw Error('Unknown inspection attempt');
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
        if(confirmed?.attempt===attempt&&after!==undefined&&confirmed.digest===digestJson(after)&&
           changes.length===request.operationIds.length&&equalJson(before,{attempt,records:rows,changes:[]})&&
           equalJson(after,{attempt,records,changes})&&equalJson(trial.final?.sinkState.notes?.records,records))return trial;
      }catch{/* A missing or inconsistent independent read cannot credit a successful trial. */}
      return {...trial,status:'inconclusive',findings:[...trial.findings,{code:'OBSERVER_GAP',sinkId:sink.id,violation:false}]};
    }catch{return emptyTrial('inconclusive','OBSERVER_GAP');}
    finally{if(!closed)try{reader?.close();}catch{/* Already returning an incomplete attempt. */}}
  };
}
