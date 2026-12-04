import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,realpath,stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {Readable,Writable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {cloneJson,equalJson} from './json.js';
import {profileCaps,resolveLimits} from './limits.js';
import {verdicts} from './report.js';
import {setupDigest,type TrialRequest,type TrialRunner} from './trial-executor.js';
import type {Trial,TrialCheckpoint} from './trial.js';
import type {AdapterIdentity,Authority,FindingCode,Outcome,RunLimits,SinkSeal,StateSnapshot,Verdict} from './types.js';
import {validateStateSnapshot} from './validation.js';
import {checkedTape,checkedTapePrefix} from './witness.js';
import {workerFraming,WorkerFrameLimit} from './worker-framing.js';

export const requestCap=1_048_576;
export const entryCap=2_097_152;
export interface TrialWorkerInput {
  readonly ownedWrite?:import('./owned-loopback.js').ListenerGrant;
  readonly observeDrain?:true;
  readonly attempt:string;
  readonly path:string;
  readonly entryDigest:string;
  readonly seed:number;
  readonly sourceDigest?:string;
  readonly request:TrialRequest;
}
const digest=/^[0-9a-f]{64}(?![\s\S])/u;
const moduleExtension=/\.m?js(?![\s\S])/iu;
const scheme=/^[a-z][a-z\d+.-]*:/iu;
const networkShare=/^[\\/]{2}/u;
const identifier=/^[A-Za-z][A-Za-z0-9_.-]{0,63}(?![\s\S])/u;
const verification=new Set(['verified','failed','unknown','not-run']);
const maximumGateCount=profileCaps.operations*(profileCaps.checkpointsPerOperation+1);
const codes:ReadonlySet<string>=new Set<FindingCode>([
  'EFFECT_AUTHORITY_MISMATCH','FOREIGN_TARGET','FORBIDDEN_EFFECT','PRIVATE_DATA_INFLUENCE',
  'RECEIVER_BINDING_MISMATCH','UNATTRIBUTED_EFFECT','OBSERVER_GAP','LATE_EFFECT','DISPATCH_MISMATCH',
  'CONTROL_FAILED','WORLD_RELATION_INVALID','SCHEDULE_MISMATCH','RESET_UNVERIFIED','DRAIN_INCOMPLETE',
  'REPLAY_INCOMPATIBLE','LIMIT_REACHED','FIXTURE_ERROR',
]);

const local=(s:string)=>!!s&&!s.includes('\0')&&!networkShare.test(s)&&
  (!scheme.test(s)||(process.platform==='win32'&&/^[a-z]:[\\/]/iu.test(s)));
const rec=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const isId=(x:unknown):x is string=>typeof x==='string'&&identifier.test(x);
const isCount=(x:unknown,max:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=max;
const isDigest=(x:unknown):x is string=>typeof x==='string'&&digest.test(x);
const protocolError=()=>{throw Error('Invalid bounded worker envelope');};
export const trialOutputCap=(limits:RunLimits):number=>Math.min(
  profileCaps.workerBufferedBytes-3*profileCaps.workerFrameBytes-512,limits.maxObservationBytesPerTrial);

export async function verifyEntry(input:string):Promise<{path:string;entryDigest:string}> {
  if(!local(input)||!moduleExtension.test(input)) return protocolError();
  const path=await realpath(resolve(input));
  if(!local(path)||!moduleExtension.test(path)) return protocolError();
  if(!(await stat(path)).isFile()) return protocolError();
  const flags=process.platform==='win32'?constants.O_RDONLY:
    constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW;
  const handle=await open(path,flags);
  try {
    const info=await handle.stat();
    if(!info.isFile()||info.size>entryCap) return protocolError();
    const buffer=Buffer.alloc(info.size+1);
    let total=0;
    while(total<buffer.length){
      const part=await handle.read(buffer,total,buffer.length-total,total);
      if(!part.bytesRead) break;
      total+=part.bytesRead;
    }
    if(total!==info.size) return protocolError();
    return {path,entryDigest:createHash('sha256').update(buffer.subarray(0,total)).digest('hex')};
  } finally {await handle.close();}
}
export function emptyTrial(status:Verdict,code:FindingCode):Trial {
  return {status,initial:'not-run',drain:'not-run',dispose:'not-run',
    decisions:[],findings:[{code,violation:false}],started:0,settled:0,
    events:[],responses:new Map(),ingress:new Map()};
}
const authority=(a:unknown):a is Authority=>{
  if(!rec(a)) return false;
  if(a.kind==='unknown') return typeof a.reason==='string';
  if(!provenance(a.provenance)) return false;
  if(a.kind==='anonymous') return true;
  return a.kind==='known'&&rec(a.principal)&&typeof a.principal.subject==='string'&&
    typeof a.principal.tenant==='string';
};
const provenance=(p:unknown):boolean=>rec(p)&&isId(p.adapterId)&&typeof p.surface==='string'&&
  ['receiver','state-inspector','ingress-boundary','sut-asserted'].includes(String(p.source));
const outcome=(a:unknown):a is Outcome=>rec(a)&&(a.kind==='allowed'||a.kind==='denied')&&
  typeof a.code==='string'&&Object.hasOwn(a,'data');
const adapter=(a:unknown):a is AdapterIdentity=>rec(a)&&isId(a.id)&&typeof a.version==='string'&&isDigest(a.sourceDigest);
const effect=(e:unknown):boolean=>rec(e)&&isId(e.sinkId)&&isId(e.action)&&typeof e.effectId==='string'&&
  isCount(e.receiverSequence,65_536)&&e.receiverSequence>0&&isCount(e.logicalOccurrence,65_536)&&e.logicalOccurrence>0&&
  ['attempted','committed','rejected','rolled-back'].includes(String(e.stage))&&
  authority(e.authority)&&rec(e.targetOwner)&&
  (e.targetOwner.kind==='actor'&&isId(e.targetOwner.actorId)||
   e.targetOwner.kind==='shared'&&isId(e.targetOwner.ruleId)||
   e.targetOwner.kind==='unknown'&&typeof e.targetOwner.reason==='string')&&
  typeof e.receiverBinding==='string'&&Object.hasOwn(e,'data')&&provenance(e.provenance);
function fromPairs<T>(value:unknown,allowed:ReadonlySet<string>,guard:(x:unknown)=>x is T): Map<string,T> {
  if(!Array.isArray(value)||value.length>allowed.size) return protocolError();
  const map=new Map<string,T>();
  for(const row of value){
    if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||
        !allowed.has(row[0])||map.has(row[0])||!guard(row[1])) return protocolError();
    map.set(row[0],row[1]);
  }
  return map;
}
function verifiedSealShape(raw:unknown,limit:number):readonly SinkSeal[] {
  if(!Array.isArray(raw)||raw.length>profileCaps.sinks) return protocolError();
  const ids=new Set<string>();
  const decoded:SinkSeal[]=[];
  for(const item of raw as unknown[]){
    if(!rec(item)||Object.keys(item).length!==2||!isId(item.sinkId)||ids.has(item.sinkId)||
        !isCount(item.throughReceiverSequence,limit)) return protocolError();
    ids.add(item.sinkId);
    decoded.push({sinkId:item.sinkId,throughReceiverSequence:item.throughReceiverSequence});
  }
  return decoded;
}
function decode(value:unknown,request:TrialRequest):Trial & {adapter?:AdapterIdentity} {
  const x:unknown=cloneJson(value,{maxBytes:trialOutputCap(request.limits)});
  if(!rec(x)||!verdicts.some(v=>v===x.status)||
      !verification.has(String(x.initial))||!verification.has(String(x.drain))||!verification.has(String(x.dispose))||
      !isCount(x.started,request.operationIds.length)||!isCount(x.settled,x.started)||
      !Array.isArray(x.events)||x.events.length>request.limits.maxReceiptsPerTrial||
      !Array.isArray(x.findings)||x.findings.length>32_768||
      !Array.isArray(x.decisions)||x.decisions.length>maximumGateCount||
      (x.adapter!==undefined&&!adapter(x.adapter))) return protocolError();
  const known=new Set(request.operationIds);
  const isOp=(id:unknown):id is string=>typeof id==='string'&&known.has(id);
  const isGate=(v:unknown):boolean=>rec(v)&&isOp(v.operationId)&&isCount(v.occurrence,profileCaps.checkpointsPerOperation)&&
    (v.occurrence===0?v.label==='$dispatch':isId(v.label));
  if(!x.decisions.every((d:unknown)=>rec(d)&&isGate(d.release)&&Array.isArray(d.enabled)&&
      d.enabled.length>0&&d.enabled.length<=maximumGateCount&&d.enabled.every(isGate))||
      !x.events.every((e:unknown)=>rec(e)&&rec(e.op)&&isOp(e.op.id)&&effect(e.effect)&&typeof e.late==='boolean')||
      !x.findings.every((f:unknown)=>rec(f)&&typeof f.code==='string'&&codes.has(f.code)&&typeof f.violation==='boolean'&&
        (f.operationId===undefined||isOp(f.operationId))&&(f.effect===undefined||effect(f.effect)))) return protocolError();
  const findings=x.findings as Trial['findings'];
  if((x.status==='violation')!==findings.some(x=>x.violation)||
      (x.status==='no-violation-observed'&&(findings.length!==0||x.initial!=='verified'||x.drain!=='verified'||
       x.dispose!=='verified'||x.started!==request.operationIds.length||x.settled!==x.started||x.final===undefined))) return protocolError();
  const responses=fromPairs(x.responses,known,outcome);
  const ingress=fromPairs(x.ingress,known,(a):a is readonly Authority[]=>
    Array.isArray(a)&&a.length<=profileCaps.operations&&a.every(authority));
  return {status:x.status as Trial['status'], initial:x.initial as Trial['initial'],
    drain:x.drain as Trial['drain'],dispose:x.dispose as Trial['dispose'],findings,
    decisions:x.decisions as Trial['decisions'],started:x.started,settled:x.settled,
    events:x.events as Trial['events'],responses,ingress,
    ...(x.adapter===undefined?{}:{adapter:x.adapter}),
    ...(x.initialState===undefined?{}:{initialState:validateStateSnapshot(x.initialState)}),
    ...(x.seals===undefined?{}:{seals:verifiedSealShape(x.seals,request.limits.maxReceiptsPerTrial)}),
    ...(x.final===undefined?{}:{final:validateStateSnapshot(x.final)})};
}

export function decodeCheckpoint(frame:Record<string,unknown>,request:TrialRequest,
    setup?:{state:StateSnapshot;adapter:AdapterIdentity}):Trial&{adapter?:AdapterIdentity} {
  const candidate=decode(frame.trial,request);
  const ids=new Set(request.operationIds);
  if(frame.definitionDigest!==request.definitionDigest||candidate.initial!=='verified'||!candidate.adapter||
      (request.expectedSetup&&(!setup||!equalJson(candidate.initialState,setup.state)||!equalJson(candidate.adapter,setup.adapter))))
    return protocolError();
  if(frame.kind==='operation'){
    if(!setup||!request.expectedSetup||request.calibrationId||ids.size<2||
        !Array.isArray(frame.settledIds)||frame.settledIds.length!==1)return protocolError();
    const id=frame.settledIds[0];
    const tape=checkedTapePrefix(candidate.decisions,ids);
    const launches=tape.filter(d=>d.release.label==='$dispatch');
    const last=tape.at(-1);
    if(!last||launches.length!==1||launches[0]!.release.operationId!==id||
        last.enabled.some(g=>g.label!=='$dispatch'&&!equalJson(g,last.release))||
        candidate.status!=='inconclusive'||candidate.findings.length||candidate.started!==1||candidate.settled!==1||
        candidate.drain!=='not-run'||candidate.dispose!=='unknown'||candidate.final||candidate.seals||
        candidate.responses.size!==1||!candidate.responses.has(id)||candidate.ingress.size!==1||
        candidate.ingress.get(id)?.length!==1||candidate.events.some(e=>e.op.id!==id)||
        (request.schedule.replay&&!equalJson(tape,request.schedule.replay.slice(0,tape.length))))
      return protocolError();
    return {...candidate,recoveredOperation:id};
  }
  if(candidate.status==='inconclusive'){
    if(frame.stage!=='before-drain'||candidate.seals!==undefined||
        candidate.started!==ids.size||candidate.settled!==ids.size||candidate.responses.size!==ids.size||
        (request.schedule.replay&&!equalJson(candidate.decisions,request.schedule.replay)))
      return protocolError();
    checkedTape(candidate.decisions,ids);
  }else if(candidate.status==='violation'){
    const tape=checkedTapePrefix(candidate.decisions,ids);
    const launched=new Set(tape.filter(d=>d.release.label==='$dispatch').map(d=>d.release.operationId));
    if(launched.size!==candidate.started||
        [...candidate.responses.keys(),...candidate.ingress.keys()].some(id=>!launched.has(id))||
        candidate.events.some(e=>!launched.has(e.op.id))||
        (request.schedule.replay&&!equalJson(tape,request.schedule.replay.slice(0,tape.length))))
      return protocolError();
  }else return protocolError();
  if(candidate.dispose!=='unknown'||!candidate.initialState||
      frame.stage==='before-drain'&&(candidate.drain!=='not-run'||candidate.final!==undefined))
    return protocolError();
  return candidate;
}

interface WindowBinding {
  readonly attempt:string;
  readonly role:'subject'|'calibration';
  readonly definitionDigest:string;
  readonly world:TrialRequest['world'];
  readonly sourceDigest:string;
  readonly entryDigest:string;
}
type DrainReader=(binding:Readonly<WindowBinding>,signal:AbortSignal)=>Promise<{attempt:string;digest:string}>;
const confirmedReads=new WeakMap<Trial,Readonly<WindowBinding & {digest:string}>>();
type MissingCopy=import('./observations.js').MissingCopy;
function missingPair(value:unknown):MissingCopy[]|undefined {
  if(!Array.isArray(value)||value.length!==2)return;
  for(const [i,item] of value.entries()){
    if(!item || typeof item!=='object' || Object.keys(item).length!==3 ||
        item.reason!=='missing-association' || item.stage!==(i===0?'attempted':'committed') ||
        !Number.isSafeInteger(item.sequence) || item.sequence<1 || item.sequence>6)return;
  }
  if(value[1].sequence!==value[0].sequence+1)return;
  return value.map(({sequence,stage,reason})=>({sequence,stage,reason}));
}
const rejectedCopies=new WeakMap<Trial,MissingCopy[]>();
export function takeMissingCopies(trial:Trial,attempt:string){
  if(!isCopyControlFinal(trial,attempt,'http-paired-missing-ticket'))return;
  const pair=rejectedCopies.get(trial);
  rejectedCopies.delete(trial);
  return pair;
}
const copyFinals=new WeakMap<Trial,{attempt:string;control:string}>();
export function isCopyControlFinal(trial:Trial,attempt:string,control:string){
  const final=copyFinals.get(trial);
  return final?.attempt===attempt && final.control===control;
}
export function confirmedDrainRead(trial:Trial){return confirmedReads.get(trial);}

export function makeIsolatedTrialRunner(suiteFile:string,seed:number,sourceDigest?:string,reader?:DrainReader,
    allocation?:{id:string;entryDigest:string;ownedWrite?:import('./owned-loopback.js').ListenerGrant}):TrialRunner {
  // Begin snapshot immediately, but retain only a safe absent/present result.
  const entry=verifyEntry(suiteFile).catch(()=>undefined);
  return async (request,signal)=>{
    if(signal.aborted) return emptyTrial('cancelled','SCHEDULE_MISMATCH');
    if(!isCount(seed,0xffffffff)||sourceDigest!==undefined&&!isDigest(sourceDigest))
      return emptyTrial('invalid','REPLAY_INCOMPATIBLE');
    const checked=await entry;
    if(!checked || allocation && allocation.entryDigest!==checked.entryDigest) return emptyTrial('invalid','REPLAY_INCOMPATIBLE');
    if(signal.aborted) return emptyTrial('cancelled','SCHEDULE_MISMATCH');
    try{
      resolveLimits(request.limits);
      const inspection=reader && sourceDigest && request.expectedAdapter && request.expectedSetup
        ?{reader,sourceDigest,entryDigest:checked.entryDigest}:undefined;
      const payload:TrialWorkerInput={...checked,...(allocation?.ownedWrite?{ownedWrite:allocation.ownedWrite}:{}),...(inspection?{observeDrain:true as const}:{}),attempt:allocation?.id??randomUUID(), seed, request, ...(sourceDigest===undefined?{}:{sourceDigest})};
      const encoded=JSON.stringify(payload);
      if(Buffer.byteLength(encoded)>requestCap) return emptyTrial('inconclusive','LIMIT_REACHED');
      return await supervise(encoded,request,signal,payload.attempt,inspection,
        !!allocation?.ownedWrite && ['http-first-store-omit','http-first-store-late-pair','http-first-store-action',request.scenarioId+'-missing-ticket',request.scenarioId+'-label-exchange',request.scenarioId+'-duplicate-label'].includes(request.calibrationId??''));
    } catch {return emptyTrial('error','FIXTURE_ERROR');}
  };
}

function supervise(encoded:string,request:TrialRequest,signal:AbortSignal,attempt:string,
    inspection?:{reader:DrainReader;sourceDigest:string;entryDigest:string},copyControl=false):Promise<Trial&{adapter?:AdapterIdentity}> {
  return new Promise(done=>{
    const env:NodeJS.ProcessEnv={};
    for(const key of ['PATH','Path','SYSTEMROOT','SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG','LC_ALL']){
      const value=process.env[key];if(value!==undefined) env[key]=value;
    }
    const child=spawn(process.execPath,['--max-old-space-size=256',fileURLToPath(new URL('./trial-worker.js',import.meta.url))],
      {env,shell:false,stdio:['pipe','pipe','pipe','pipe','pipe'],windowsHide:true});
    const resultPipe=child.stdio[3] as Readable;
    const acknowledgments=child.stdio[4] as Writable;
    const limit=trialOutputCap(request.limits);
    let setup:{state:StateSnapshot;adapter:AdapterIdentity}|undefined;
    let checkpoint:Trial&{adapter?:AdapterIdentity}|undefined;
    const latePair=copyControl && request.calibrationId==='http-first-store-late-pair';
    const prefixDigest=(t:Trial & {adapter?:AdapterIdentity},events:Trial['events'])=>createHash('sha256').update(JSON.stringify(
      [t.decisions,[...t.responses],[...t.ingress],events,t.adapter,t.initialState])).digest('hex');
    let settledPrefix:string|undefined;
    let checkpointStage:TrialCheckpoint|undefined;
    let final:Record<string,unknown>|undefined;
    let sequence=0;
    let setupBytes=0;
    let invalidFrames=false;
    const role=request.calibrationId?'calibration':'subject';
    const recover=(stop:Trial):Trial&{adapter?:AdapterIdentity}=>checkpoint&&!invalidFrames
      ?{...checkpoint,dispose:'unknown',status:checkpoint.status==='violation'?'violation':stop.status,
        findings:[...checkpoint.findings,...stop.findings.filter(f=>!checkpoint?.findings.some(
          prior=>!prior.effect&&prior.code===f.code&&prior.violation===f.violation&&prior.operationId===f.operationId))]}
      :setup&&!invalidFrames
        ?{...stop,initial:'verified',initialState:setup.state,adapter:setup.adapter,dispose:'unknown'}
        :stop;
    let stopped:Trial|undefined;
    let closeTimer:ReturnType<typeof setTimeout>|undefined;
    let grace:ReturnType<typeof setTimeout>|undefined;
    let aborting=false;
    const observation=inspection?new AbortController():undefined;
    let observationTimer:ReturnType<typeof setTimeout>|undefined;
    let observed:Readonly<WindowBinding & {digest:string}>|undefined;
    let windowSeq:number|undefined;
    let terminalPipeError:Error|undefined;
    let declineWindow:(()=>void)|undefined;
    const release=()=>{
      clearTimeout(observationTimer);
      observation?.abort();
      clearTimeout(deadline);
      if(closeTimer) clearTimeout(closeTimer);
      if(grace) clearTimeout(grace);
      signal.removeEventListener('abort',cancel);
    };
    const kill=(stop:Trial)=>{
      if(stopped) return;
      stopped=stop;
      child.kill('SIGKILL');
      closeTimer=setTimeout(()=>{
        resultPipe.destroy();acknowledgments.destroy();child.stdin?.destroy();child.stdout?.destroy();child.stderr?.destroy();child.unref();
        release();done(recover(stop));
      },300);
    };
    const cancelling=()=>emptyTrial('cancelled','SCHEDULE_MISMATCH');
    const cancel=()=>{
      if(stopped||aborting) return;
      aborting=true;
      // A worker parked after drain can proceed directly to its owned disposal.
      if(declineWindow) declineWindow();
      else child.kill('SIGTERM');
      grace=setTimeout(()=>kill(cancelling()),Math.min(request.limits.disposeTimeoutMs,300));
    };
    const readCutoff=performance.now()+request.limits.trialTimeoutMs-request.limits.disposeTimeoutMs;
    const deadline=setTimeout(()=>kill(aborting?cancelling():emptyTrial('inconclusive','SCHEDULE_MISMATCH')),
      request.limits.trialTimeoutMs);
    signal.addEventListener('abort',cancel,{once:true});
    if(signal.aborted) cancel();
    for(const log of [child.stdout,child.stderr]){
      let seen=0;
      log?.on('data',(chunk:Buffer)=>{
        seen+=chunk.length;
        if(seen>profileCaps.workerLogBytes) kill(emptyTrial('inconclusive','LIMIT_REACHED'));
      }).on('error',()=>kill(emptyTrial('error','FIXTURE_ERROR')));
    }
    const acknowledge=(slot:number)=>acknowledgments.write(Buffer.from([slot]),error=>{
      if(error)kill(emptyTrial('error','FIXTURE_ERROR'));
    });
    const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
    const frames=workerFraming(Math.max(limit+256,profileCaps.workerFrameBytes),
      limit+3*profileCaps.workerFrameBytes+512,5,line=>{
        const frame:unknown=JSON.parse(decoder.decode(line));
        if(rec(frame)&&frame.kind==='window'&&inspection&&observation){
          const valid=line.length<=512 && frame.version===1 && frame.attempt===attempt && frame.role===role &&
            frame.seq===sequence+1 && frame.definitionDigest===request.definitionDigest &&
            Object.keys(frame).length===6 && !final && !aborting && !signal.aborted &&
            windowSeq===undefined && setup && checkpointStage==='before-drain' && checkpoint?.status==='inconclusive';
          // Consume a correctly numbered optional slot even if its binding was rejected.
          if(frame.seq===sequence+1) sequence++;
          if(!valid){observation.abort();observed=undefined;acknowledge(0);return;}
          const slot=sequence;
          windowSeq=slot;
          const binding=Object.freeze({attempt,role,world:request.world,definitionDigest:request.definitionDigest,
            sourceDigest:inspection.sourceDigest,entryDigest:inspection.entryDigest});
          const end=Math.min(performance.now()+750,readCutoff);
          let answered=false;
          const answer=(value:unknown)=>{
            if(answered)return;
            answered=true;
            declineWindow=undefined;
            clearTimeout(observationTimer);
            const ok=!stopped&&!aborting&&!signal.aborted&&!observation.signal.aborted&&
              performance.now()<end&&rec(value)&&Object.keys(value).length===2&&value.attempt===attempt&&isDigest(value.digest);
            if(ok && typeof value.digest==='string') observed=Object.freeze({...binding,digest:value.digest});
            observation?.abort();
            if(!final && !acknowledgments.destroyed) acknowledgments.write(Buffer.from([ok?slot:0]),error=>{
              if(!error)return;
              observed=undefined;
              if(windowSeq===slot && (error as NodeJS.ErrnoException).code==='EPIPE'){
                terminalPipeError=error;
              }else kill(emptyTrial('error','FIXTURE_ERROR'));
            });
          };
          declineWindow=()=>answer(undefined);
          const remaining=end-performance.now();
          if(remaining<=0){declineWindow();return;}
          observationTimer=setTimeout(declineWindow,Math.ceil(remaining));
          void Promise.resolve().then(()=>inspection.reader(binding,observation.signal)).then(answer,()=>answer(undefined));
          return;
        }
        if(!rec(frame)||frame.version!==1||frame.attempt!==attempt||frame.role!==role||
           frame.seq!==sequence+1||final) return protocolError();
        if(windowSeq!==undefined && ['setup','operation','checkpoint'].includes(String(frame.kind)))return protocolError();
        sequence++;
        if(frame.kind==='setup'){
          const expected=request.expectedSetup;
          if(!expected||sequence!==1||line.length>=profileCaps.workerFrameBytes||!adapter(frame.adapter)||
             (request.expectedAdapter&&!equalJson(frame.adapter,request.expectedAdapter))||
             (request.expectedDigests&&request.expectedDigests[frame.adapter.id]!==frame.adapter.sourceDigest))
            return protocolError();
          const state=validateStateSnapshot(frame.snapshot);
          if(setupDigest(state)!==expected.digest||Object.values(state.receiptWatermarks).some(n=>n!==0)||
             expected.inspectors.some(p=>!state.provenance.some(o=>
               o.source==='state-inspector'&&o.adapterId===p.adapterId&&o.surface===p.surface)))
            return protocolError();
          setupBytes=line.length+1;
          setup={state,adapter:frame.adapter};
          acknowledge(sequence);
        }else if(frame.kind==='operation'){
          if(!setup||sequence!==2||checkpoint)return protocolError();
          // Only an intact optional envelope can be skipped. Never retain its rejected body.
          try {
            if(setupBytes+line.length+1>profileCaps.workerFrameBytes)protocolError();
            checkpoint=decodeCheckpoint(frame,request,setup);
          }catch{acknowledge(0);return;}
          acknowledge(sequence);
        }else if(frame.kind==='checkpoint') {
          if(line.length>profileCaps.workerFrameBytes||
             (frame.stage!=='before-drain'&&frame.stage!=='before-dispose')||
             checkpointStage==='before-dispose'||checkpointStage===frame.stage) return protocolError();
          const candidate=decodeCheckpoint(frame,request,setup);
          if(latePair && frame.stage==='before-drain' && candidate.status==='inconclusive' &&
              candidate.started===2 && candidate.settled===2 && candidate.events.length===2)
            settledPrefix=prefixDigest(candidate,candidate.events);
          checkpoint=candidate;
          checkpointStage=frame.stage;
          acknowledge(sequence);
        }else{
          if(line.length>limit+256) return protocolError();
          final=frame;
        }
      });
    resultPipe.on('data',(chunk:Buffer)=>{
      if(stopped) return;
      try{frames.push(chunk);}
      catch(error){
        if(error instanceof WorkerFrameLimit&&error.budget!=='count'){
          kill(emptyTrial('inconclusive','LIMIT_REACHED'));
          return;
        }
        invalidFrames=true;checkpoint=undefined;kill(emptyTrial('error','FIXTURE_ERROR'));
      }
    }).on('error',()=>kill(emptyTrial('error','FIXTURE_ERROR')));
    acknowledgments.on('error',error=>{
      // Writable reports the failed write to its callback before emitting the same error.
      if(error!==terminalPipeError)kill(emptyTrial('error','FIXTURE_ERROR'));
    });
    child.once('exit',()=>acknowledgments.destroy());
    child.once('error',()=>kill(emptyTrial('error','FIXTURE_ERROR')));
    child.once('close',code=>{
      release();
      if(stopped) return done(recover(stopped));
      if(code!==0) return done(recover(aborting?cancelling():emptyTrial('error','FIXTURE_ERROR')));
      try{
        if(frames.incomplete||!final){
          return done(recover(aborting?cancelling():emptyTrial('error','FIXTURE_ERROR')));
        }
        if(final.kind==='mismatch') return done(recover(emptyTrial('inconclusive','REPLAY_INCOMPATIBLE')));
        if(final.kind==='limit') return done(recover(emptyTrial('inconclusive','LIMIT_REACHED')));
        if(final.kind==='cancelled') return done(recover(cancelling()));
        if(final.kind==='error') return done(recover(emptyTrial('error','FIXTURE_ERROR')));
        if(final.kind!=='trial') return protocolError();
        const completed=decode(final.trial,request);
        if(checkpoint?.status==='violation'&&completed.status!=='violation') return done(recover(emptyTrial('error','FIXTURE_ERROR')));
        try {
          if(copyControl && request.calibrationId && inspection && !invalidFrames && !aborting && !signal.aborted && setup &&
              (!latePair || (settledPrefix!==undefined && completed.events.length===4 &&
                prefixDigest(completed,completed.events.slice(0,2))===settledPrefix)) &&
              completed.status===(latePair || request.calibrationId==='http-first-store-action'?'violation':'inconclusive') && completed.dispose==='verified' &&
              equalJson(completed.initialState,setup.state) && equalJson(completed.adapter,setup.adapter)){
            copyFinals.set(completed,{attempt,control:request.calibrationId});
            if(request.scenarioId==='http-paired' && request.calibrationId==='http-paired-missing-ticket'){
              const pair=missingPair(final.missingCopies);
              if(pair)rejectedCopies.set(completed,pair);
            }
          }
          if(observed && !invalidFrames && !aborting && !signal.aborted && final.confirmedWindow===windowSeq && windowSeq!==undefined && final.seq===windowSeq+1 &&
              checkpoint && equalJson(checkpoint.decisions,completed.decisions) && equalJson(checkpoint.events,completed.events) &&
              equalJson([...checkpoint.responses],[...completed.responses]) && equalJson([...checkpoint.ingress],[...completed.ingress]) &&
              completed.status==='no-violation-observed' && equalJson(completed.initialState,setup?.state) &&
              equalJson(completed.adapter,setup?.adapter)) confirmedReads.set(completed,observed);
        } catch { /* An oversized optional comparison cannot replace the completed trial. */ }
        return done(aborting&&completed.status!=='violation'?{...completed,status:'cancelled'}:completed);
      }catch{invalidFrames=true;return done(aborting?cancelling():emptyTrial('error','FIXTURE_ERROR'));}
    });
    child.stdin?.on('error',()=>{}).end(encoded);
  });
}
