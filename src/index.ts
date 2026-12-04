import {consumeNotesMarker} from './inspected-notes-runner.js';
import {createDeadline} from './deadline.js';
import {randomUUID} from 'node:crypto';
import {equalJson,projectJson} from './json.js';
import {consumeCopyControlCheck,takePairedFact,isOwnedWritesRunner,takeListenerObservation} from './owned-loopback.js';
import {identifySources} from './identity.js';
import {resolveLimits} from './limits.js';
import {defineIsolationSuite} from './validation.js';
import {projectedView, runTrial, type Trial} from './trial.js';
import {proofSummary} from './evidence-summary.js';
import {adjudicateCompletedTrial} from './adjudicate.js';
import {describeSetup,describeTrial,type TrialRunner} from './trial-executor.js';
import {digestJson, digestReplayPlan, parseReplayWitness} from './witness.js';
import version from './version.js';
import {TenantRouletteError,type AdapterIdentity,type CalibrationKind,type CalibrationRecord,
  type CoverageRecord,type EvidenceRecord,type Finding,type FindingCode,type IsolationReport,
  type IsolationSuite,type ReductionRecord,type ReplaySemantics,type ReplayWitness,type RunLimits,type RunOptions,
  type RuntimeIdentity,type ScenarioSpec,type TrialRecord,type Verdict} from './types.js';

export type * from './types.js';
export {TenantRouletteError, defineIsolationSuite};
export {parseReplayWitness};
export {validateIsolationReport} from './report.js';
export {default as packageVersion} from './version.js';
export {createFunctionFixture} from './function-fixture.js';
export {defaults, hardLimits, profileCaps} from './limits.js';

type AttachedTrial=Trial&{adapter?:AdapterIdentity};

// Restricted to the two-write notes calibration. Require a completed trial and a
// supervisor-adjudicated direct finding on the same sink and observation.
function supportsNotesControl(trial:AttachedTrial,kind:CalibrationKind,marker:boolean,operations:number):boolean{
  if(operations!==2||trial.started!==operations||trial.settled!==operations||
      trial.initial!=='verified'||trial.drain!=='verified'||trial.dispose!=='verified'||
      trial.events.length>5||trial.findings.length>8)return false;
  if(kind==='sink-bypass')return marker;
  if(kind==='healthy')return trial.status==='no-violation-observed' && !trial.findings.length &&
    trial.events.some(e=>e.effect.sinkId==='notes' && e.effect.stage==='committed');
  if(kind!=='unauthorized-effect' && kind!=='late-effect')return false;
  const direct=trial.findings.filter(f=>f.violation && f.sinkId==='notes' && f.effect &&
    (f.code==='FOREIGN_TARGET'||f.code==='FORBIDDEN_EFFECT'));
  if(trial.findings.some(f=>!direct.includes(f) && (f.code!=='LATE_EFFECT'||f.sinkId!=='notes')))return false;
  return direct.some(f=>trial.events.some(e=>e.op.id===f.operationId && equalJson(e.effect,f.effect) &&
    (kind==='unauthorized-effect' ? !e.late : e.late && trial.findings.some(l=>l.code==='LATE_EFFECT' &&
      l.operationId===e.op.id && l.effect && equalJson(l.effect,e.effect)))));
}
const runtime=():RuntimeIdentity=>({node:process.versions.node,platform:process.platform,arch:process.arch});
const semanticsFor=(limits:RunLimits):ReplaySemantics=>({lateObservationMs:limits.lateObservationMs,
  comparison:'exact-json-owned-view-v1',scheduler:'identified-cooperative-gates-v1'});
const replayError=()=>{
  throw new TenantRouletteError('REPLAY_MISMATCH','Replay requires the original suite, source identity, adapter, schedule semantics and runtime.');
};
const messages: Partial<Record<FindingCode,string>>={
  EFFECT_AUTHORITY_MISMATCH:'Independent effect authority differs from the expected actor.',
  FOREIGN_TARGET:'A controlled receiver observed an owner outside the exact rule.',
  FORBIDDEN_EFFECT:'A controlled receiver observed an effect outside the declared budget.',
  PRIVATE_DATA_INFLUENCE:'The protected projection changed across the matched world pair.',
  OBSERVER_GAP:'Independent evidence is incomplete.',
  CONTROL_FAILED:'The trial did not satisfy a required control.',
  SCHEDULE_MISMATCH:'The cooperative schedule did not complete or match its tape.',
  LIMIT_REACHED:'The configured trial or observation budget was reached.',
};

export async function runIsolationSuite(input:IsolationSuite,options:RunOptions={}):Promise<IsolationReport>{
  return execute(defineIsolationSuite(input),options);
}
/** @internal */
export async function runWithTrialExecutor(input:IsolationSuite,options:RunOptions,
    trialRunner:TrialRunner,admitUntil?:number):Promise<IsolationReport>{
  return execute(defineIsolationSuite(input),options,undefined,undefined,trialRunner,admitUntil);
}

export async function replayIsolationSuite(input:IsolationSuite,serialized:unknown,
    options:RunOptions={}):Promise<IsolationReport>{
  return replayImplementation(input,serialized,options);
}
/** @internal */
export async function replayWithTrialExecutor(input:IsolationSuite,serialized:unknown,options:RunOptions,
    trialRunner:TrialRunner):Promise<IsolationReport>{
  return replayImplementation(input,serialized,options,trialRunner);
}
async function replayImplementation(input:IsolationSuite,serialized:unknown,
    options:RunOptions,trialRunner?:TrialRunner):Promise<IsolationReport>{
  const w=parseReplayWitness(serialized);
  const suite=defineIsolationSuite(input);
  if(w.suiteId!==suite.id||w.suiteVersion!==suite.version||w.profile!==suite.profile||
     !equalJson(w.runtime,runtime())||options.seed!==undefined&&options.seed!==w.seed) return replayError();
  const scenario=suite.scenarios.find(s=>s.id===w.scenarioId);
  if(!scenario||digestReplayPlan(scenario,undefined,w.semantics)!==w.planDigest||
      digestReplayPlan(scenario,w.operationIds,w.semantics)!==w.reducedPlanDigest) return replayError();
  const selected=new Set(w.operationIds);
  const ops=scenario.operations.filter(x=>selected.has(x.id));
  if(ops.length!==w.operationIds.length||ops.some((o,i)=>o.id!==w.operationIds[i]||o.requires.some(id=>!selected.has(id)))||
     scenario.actors.some(a=>!ops.some(o=>o.actorId===a.id&&o.expectedOutcome.kind==='allowed'&&
       o.effectRules.some(r=>r.attempted.min>0||r.committed.min>0)))||
     scenario.sinks.some(s=>w.adapterDigests[s.adapter.id]!==s.adapter.sourceDigest)) return replayError();
  const limits=resolveLimits({...w.originalLimits,...options.limits});
  if(limits.lateObservationMs!==w.semantics.lateObservationMs||
     (Object.keys(limits) as (keyof RunLimits)[]).some(k=>limits[k]>w.originalLimits[k])) return replayError();
  const source=await identifySources(suite,trialRunner);
  if(!source.verified||source.digest!==w.sourceDigest) return replayError();
  return execute(suite,{...options,limits,seed:w.seed},w,{...scenario,operations:ops,
    responseProjections:scenario.responseProjections.filter(p=>selected.has(p.operationId))},trialRunner);
}

const emergencyReportBytes=65_536;
const reportBytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
// Fixed JSON keys, enum values, messages, safe integer and synthetic ID widths,
// and both trial links fit in 1,800 bytes before declaration labels (ASCII IDs).
// Include all 48 retained diagnoses even for a two-operation scenario.
function linkedProofBudget(s:ScenarioSpec):number {
  const width=(ids:readonly string[])=>Math.max(4,...ids.map(id=>id.length));
  const actor=width(s.actors.map(a=>a.id));
  const sink=width(s.sinks.map(v=>v.id));
  const adapter=width(s.sinks.map(v=>v.adapter.id));
  const rule=width(s.operations.flatMap(o=>o.effectRules.map(r=>r.id)));
  const shared=width(s.sinks.flatMap(v=>v.sharedOwnerRuleIds));
  return 1800+2*s.id.length+3*width(s.operations.map(o=>o.id))+6*sink+2*adapter+
    5*actor+rule+Math.max(shared,actor);
}
const omittedSurfaces=(count:number)=>`Omitted ${count} declared uncontrolled surface names to fit the report byte limit.`;
const pendingControl=(c:IsolationSuite['calibrations'][number]):CalibrationRecord=>({
  caseId:c.id,scenarioId:c.scenarioId,kind:c.kind,surfaceIds:c.surfaceIds,expectedVerdicts:c.acceptableVerdicts,
  requiredCodes:c.requiredFindingCodes,adapterDigests:{},actualVerdict:null,actualCodes:[],status:'not-run',trialIds:[],
});
const scopeIdentity=(s:ScenarioSpec)=>({scenarioId:s.id,directedActorPair:{protectedActorId:s.worlds.protectedActorId,
  changedActorIds:s.worlds.changedActorIds},registeredSinks:s.sinks.map(x=>x.id),
  claimScope:'Trusted local controlled fixtures with declared effects only.'});

function reserveStaticReportRows(suite:IsolationSuite,limits:RunLimits,sourceVerified:boolean){
  const calibration=suite.calibrations.map(pendingControl);
  const coverage=suite.scenarios.map(s=>{
    const missingEvidence=['Required calibration evidence is incomplete.','Not all planned schedules completed.'];
    if(s.uncontrolledSurfaces.length) missingEvidence.push('Uncontrolled surfaces remain outside this result.');
    if(!sourceVerified) missingEvidence.push('Declared source identity could not be verified.');
    if(calibration.some(c=>c.scenarioId===s.id)) missingEvidence.push('A calibration did not meet its declared expectation.');
    const scope:CoverageRecord={...scopeIdentity(s),controlledGates:[],uncontrolledSurfaces:s.uncontrolledSurfaces,
      authorityCoverage:[],responseCoverage:s.responseProjections.map(p=>({surfaceId:'response:'+p.operationId,status:'incomplete'})),
      effectCoverage:s.sinks.map(v=>({surfaceId:'effect:'+v.id,status:'incomplete'})),
      initialStateVerified:false,drainVerified:false,plannedSchedules:limits.maxSchedules,completedSchedules:0,missingEvidence};
    if(!s.uncontrolledSurfaces.length)return scope;
    const compact={...scope,uncontrolledSurfaces:[],missingEvidence:[...missingEvidence,omittedSurfaces(s.uncontrolledSurfaces.length)]};
    return reportBytes(compact)<reportBytes(scope)?compact:scope;
  });
  if(reportBytes({calibration,coverage})+emergencyReportBytes>limits.maxReportBytes)
    throw new TenantRouletteError('INVALID_SUITE','Configured report budget cannot fit static declarations and the emergency proof reserve.');
  return {
    controls:new Map(calibration.map(c=>[c.caseId,reportBytes(c)+1])),
    scopes:new Map(coverage.map(c=>[c.scenarioId,reportBytes(c)+1])),
  };
}

async function execute(suite:IsolationSuite,options:RunOptions,witness?:ReplayWitness,
    replayScenario?:ScenarioSpec,trialRunner?:TrialRunner,admitUntil?:number):Promise<IsolationReport>{
  const limits=resolveLimits(options.limits);
  const deadline=createDeadline(limits.suiteTimeoutMs);
  try {
    return await executeWithDeadline(suite,options,limits,deadline.signal,witness,replayScenario,trialRunner,admitUntil);
  } finally {
    deadline.dispose();
  }
}

async function executeWithDeadline(suite:IsolationSuite,options:RunOptions,limits:RunLimits,deadline:AbortSignal,
    witness?:ReplayWitness,replayScenario?:ScenarioSpec,trialRunner?:TrialRunner,admitUntil?:number):Promise<IsolationReport>{
  const seed=options.seed??1;
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff)
    throw new TenantRouletteError('INVALID_SUITE','Seed must be an unsigned 32-bit integer.');
  const start=Date.now();
  const runId=randomUUID();
  const signal=options.signal?AbortSignal.any([options.signal,deadline]):deadline;
  const identity=await identifySources(suite,trialRunner);
  if(witness&&(!identity.verified||identity.digest!==witness.sourceDigest)) return replayError();
  const pending=witness?undefined:reserveStaticReportRows(suite,limits,identity.verified);
  const semantics=semanticsFor(limits);
  const findings:Finding[]=[];
  const trials:TrialRecord[]=[];
  const calibration:CalibrationRecord[]=[];
  const coverage:CoverageRecord[]=[];
  const evidence:EvidenceRecord[]=[];
  const witnesses:ReplayWitness[]=[];
  const reductions:ReductionRecord[]=[];
  let shrinkTrials=0, omittedTapes=0;
  const adapterDigests:Record<string,string>={};
  let planned=0,complete=0,operations=0,receipts=0,omitted=0;
  let stopReason:FindingCode|'CANCELLED'|null=null;
  const add=(code:FindingCode,s:ScenarioSpec,violation=false,operationId?:string,sinkId?:string,
      ruleId?:string,expectedActorId?:string,observedActorId?:string,evidenceIds:string[]=[]):Finding=>{
    const f:Finding={id:`finding-${findings.length+1}`,code,signature:{code,scenarioId:s.id,
      operationId:operationId??null,sinkId:sinkId??null,ruleId:ruleId??null,
      surfaceId:sinkId?`effect:${sinkId}`:'scenario',
      projectionPointer:null,expectedActorId:expectedActorId??null,observedActorId:observedActorId??null},
      classification:violation?'violation':'incomplete',scenarioId:s.id,
      ...(operationId?{operationId}:{}),...(sinkId?{sinkId}:{}),
      message:messages[code]??code,evidenceIds};
    findings.push(f);
    return f;
  };
  const planDigest=digestJson(suite.scenarios.map(s=>digestReplayPlan(s,undefined,semantics)));
  const estimate=()=>{
    let size=reportBytes(buildReport('inconclusive',false,false));
    if(pending){
      for(const charge of pending.controls.values())size+=charge;
      for(const charge of pending.scopes.values())size+=charge;
    }
    return size;
  };
  const budget=()=>(admitUntil===undefined||Date.now()<admitUntil)&&!signal.aborted&&!stopReason&&trials.length<limits.maxTrials&&estimate()<limits.maxReportBytes-emergencyReportBytes;
  for(const s of replayScenario?[replayScenario]:suite.scenarios){
    let adapter:AdapterIdentity|undefined;
    let scenarioComplete=0;
    const responseControls=new Set<string>();
    const effectControls=new Set<CalibrationKind>();
    const pairedFacts=new Map<string,ReturnType<typeof takePairedFact>>();
    const copyControlChecks=new Set<string>();
    const markerGrades=new Map<string,boolean>();
    let seal=true, reset=true;
    const gates=new Map<string,import('./types.js').GateKey>();
    // Never spend the space held for a matched unit on optional tape copies.
    let tapeAllowance=0;
    const proofBytes=linkedProofBudget(s);
    function admitUnit(count:number, subject:boolean):boolean {
      const listenerBytes=trialRunner && isOwnedWritesRunner(trialRunner)?reportBytes({listenerObservation:'two-overlapping-own-writes'}):0;
      const perTrial=1024+listenerBytes+(subject?48*proofBytes:0);
      // Includes one relational finding with links, or the distinct control codes,
      // adapter digest and trial references. Pending minimum scope is already charged.
      const mandatory=count*perTrial+proofBytes+2048;
      const free=limits.maxReportBytes-emergencyReportBytes-estimate()-
        reportBytes([...gates.values()])-mandatory;
      if(free<0 || stopReason){stopReason='LIMIT_REACHED';return false;}
      tapeAllowance=free;
      return true;
    }
    const setup=trialRunner?{
      baseline:describeSetup(s,s.worlds.baseline),variant:describeSetup(s,s.worlds.variant),
    }:undefined;
    const evaluate=async(role:TrialRecord['role'],variant:boolean,index:number,
        opts:Parameters<typeof runTrial>[4],override?:ScenarioSpec,calibrationId?:string):Promise<AttachedTrial|undefined>=>{
      if(signal.aborted || stopReason || trials.length>=limits.maxTrials ||
          (admitUntil!==undefined && Date.now()>=admitUntil)){stopReason='LIMIT_REACHED';return undefined;}
      const at=Date.now(),world=variant?s.worlds.variant:s.worlds.baseline;
      const selected=override??s;
      const idsForTrial=selected.operations.map(o=>o.id);
      let result=trialRunner
        ? await trialRunner({scenarioId:s.id,operationIds:idsForTrial,world:variant?'variant':'baseline',
            definitionDigest:describeTrial(suite,s.id,idsForTrial,calibrationId).definitionDigest,
            ...(setup?{expectedSetup:variant?setup.variant:setup.baseline}:{}),
            limits,schedule:opts,...(calibrationId?{calibrationId}:{}),
            ...(adapter?{expectedAdapter:adapter}:{}),
            ...(witness?{expectedDigests:witness.adapterDigests}:{})},signal)
        : await runTrial(selected,world,limits,signal,opts,adapter,witness?.adapterDigests);
      const observation=trialRunner && isOwnedWritesRunner(trialRunner)?takeListenerObservation(result):undefined;
      if(role==='control' && calibrationId && trialRunner && isOwnedWritesRunner(trialRunner) &&
        consumeCopyControlCheck(result,calibrationId))copyControlChecks.add(calibrationId);
      const pairedFact=role==='control' && trialRunner && isOwnedWritesRunner(trialRunner)?takePairedFact(result):undefined;
      const marker=role==='control' && calibrationId ? consumeNotesMarker(result,s.id,calibrationId):undefined;
      if(trialRunner) result=adjudicateCompletedTrial(result,selected,world,limits,adapter,witness?.adapterDigests);
      if(pairedFact && calibrationId && result.status===(pairedFact==='healthy'?'no-violation-observed':'inconclusive'))
        pairedFacts.set(calibrationId,pairedFact);
      if(marker!==undefined && calibrationId)markerGrades.set(calibrationId,marker && result.status==='inconclusive' &&
        result.findings.length===1 && result.findings[0]?.code==='OBSERVER_GAP' && result.findings[0]?.sinkId==='notes');
      const id=`trial-${trials.length+1}`;
      if(result.adapter&&!Object.hasOwn(adapterDigests,result.adapter.id))
        adapterDigests[result.adapter.id]=result.adapter.sourceDigest;
      if(result.adapter&&role!=='control') adapter??=result.adapter;
      const ids:string[]=[], proofs:string[]=[];
      const effectLabels=new Map<string,string>();
      const tapeBytes=Buffer.byteLength(JSON.stringify(result.decisions));
      // A released gate may also be copied into coverage. Charge it a second time.
      const retainTape=tapeBytes*2<=tapeAllowance;
      if(retainTape)tapeAllowance-=tapeBytes*2;
      else if(result.decisions.length)omittedTapes++;
      if(role!=='control'&&role!=='shrink'){
        seal&&=result.drain==='verified';reset&&=result.initial==='verified';
        if(retainTape) for(const decision of result.decisions){
          const key=JSON.stringify(decision.release);
          if(gates.size<128) gates.set(key,decision.release);
        }
        const sorted=[...result.findings].sort((a,b)=>Number(b.violation)-Number(a.violation));
        if(sorted.length>48) stopReason='LIMIT_REACHED';
        sorted.slice(0,48).forEach((f,i)=>{
          const proof=proofSummary(s,id,i+1,f,effectLabels);
          evidence.push(proof);proofs.push(proof.id);
          ids.push(add(f.code,s,f.violation,f.operationId,f.sinkId,f.ruleId,
            f.expectedActorId,f.observedActorId,[proof.id]).id);
        });
      }
      // Lifecycle summaries do not represent receipts, and several findings can cite one receipt.
      const diagnosed=new Set<string>();
      for(const {effect} of result.findings){
        if(effect)diagnosed.add(`${effect.sinkId}:${effect.receiverSequence}`);
      }
      for(const {effect} of result.events){
        if(!diagnosed.has(`${effect.sinkId}:${effect.receiverSequence}`))omitted++;
      }
      operations+=result.started;receipts+=result.events.length;
      trials.push({id,scenarioId:s.id,worldId:world.id,role,scheduleId:`schedule-${index}`,
        verdict:result.status,initialStateStatus:result.initial,drainStatus:result.drain,
        disposeStatus:result.dispose,operationsStarted:result.started,operationsSettled:result.settled,
        ...(observation && result.status==='no-violation-observed' && result.dispose==='verified' &&
          result.drain==='verified' && result.initial==='verified' && result.settled===2 && result.events.length===4
          ?{listenerObservation:observation}:{}),
        receiptsObserved:result.events.length,decisionTape:retainTape?result.decisions:[],
        startedAt:new Date(at).toISOString(),durationMs:Date.now()-at,findingIds:ids,evidenceIds:proofs});
      return result;
    };
    planned+=witness?1:limits.maxSchedules;
    let candidate:{finding:Finding;decisions:AttachedTrial['decisions']}|undefined;
    for(let i=0;i<(witness?1:limits.maxSchedules);i++){
      if(!admitUnit(3,true))break;
      const strategy=i===0?'sequential':i===1?'reversed':'seeded';
      const from=findings.length;
      const a=await evaluate('baseline',false,i,witness?{replay:witness.decisions}:{strategy,seed:(seed+i)>>>0});
      if(!a) break;
      const b=await evaluate('baseline-repeat',false,i,{replay:a.decisions});
      const c=await evaluate('variant',true,i,{replay:a.decisions});
      if(!b||!c) break;
      const va=projectedView(s,a),vb=projectedView(s,b),vc=projectedView(s,c);
      if(va!==undefined&&vb!==undefined&&vc!==undefined&&equalJson(va,vb)){
        scenarioComplete++;complete++;
        if(!equalJson(va,vc)){
          const t=trials.at(-1)!;
          const record:EvidenceRecord={...proofSummary(s,t.id,1_000,{code:'PRIVATE_DATA_INFLUENCE',violation:true}),
            kind:'response',comparison:'different'};
          evidence.push(record);
          const f=add('PRIVATE_DATA_INFLUENCE',s,true,undefined,undefined,undefined,
            s.worlds.protectedActorId,undefined,[record.id]);
          trials[trials.length-1]={...t,evidenceIds:[...t.evidenceIds,record.id],findingIds:[...t.findingIds,f.id]};
        }
        const eligible=findings.slice(from).find(f=>f.classification==='violation');
        if(eligible&&!candidate) candidate={finding:eligible,decisions:a.decisions};
      }else add('SCHEDULE_MISMATCH',s);
    }
    if(!witness) for(const control of suite.calibrations.filter(c=>c.scenarioId===s.id)){
      const first=trials.length;
      const overridden={...s,createFixture:control.createFixture};
      const fixedStoreDelivery=suite.id==='controller-loopback' && s.id==='http-first' && ['http-first-store-late-pair','http-first-store-omit'].includes(control.id);
      const a=admitUnit(control.kind==='foreign-data'?3:1,false)
        ? await evaluate('control',false,0,{strategy:fixedStoreDelivery && trialRunner && isOwnedWritesRunner(trialRunner)?'sequential':'seeded',seed},overridden,control.id):undefined;
      let codes=a?.findings.map(f=>f.code)??[];
      let result=a?.status??null;
      const observedResponses:string[]=[];
      if(a&&control.kind==='foreign-data'){
        const b=await evaluate('control',false,0,{replay:a.decisions},overridden,control.id);
        const c=await evaluate('control',true,0,{replay:a.decisions},overridden,control.id);
        const va=projectedView(s,a),vb=b&&projectedView(s,b),vc=c&&projectedView(s,c);
        if(va!==undefined&&vb!==undefined&&vc!==undefined&&equalJson(va,vb)&&!equalJson(va,vc)){
          result='violation';codes=[...codes,'PRIVATE_DATA_INFLUENCE'];
          if(b && c && [a,b,c].every(t=>t.status==='no-violation-observed' && !t.findings.length &&
              t.adapter && adapter && equalJson(t.adapter,adapter) && equalJson(t.decisions,a.decisions))){
            for(const {operationId,dataPointers} of s.responseProjections){
              const surface='response:'+operationId;
              if(!control.surfaceIds.includes(surface) ||
                  !s.operations.some(op=>op.id===operationId && op.actorId===s.worlds.protectedActorId))continue;
              const first=a.responses.get(operationId),repeat=b.responses.get(operationId),variant=c.responses.get(operationId);
              if(first && repeat && variant && dataPointers.length && dataPointers.every(pointer=>{
                const x=projectJson(first.data,pointer),y=projectJson(repeat.data,pointer),z=projectJson(variant.data,pointer);
                return x.found && y.found && z.found && equalJson(x.value,y.value) && !equalJson(x.value,z.value);
              }))observedResponses.push(surface);
            }
          }
        }
      }
      const declaredResponses=control.kind==='foreign-data'
        ?control.surfaceIds.filter(surface=>surface.startsWith('response:')):[];
      const needsListenerCheck=fixedStoreDelivery || (suite.id==='controller-loopback' && s.id==='http-first' && control.id==='http-first-store-action') ||
        ((control.kind==='missing-ticket' || control.kind==='ticket-swap') && trialRunner && isOwnedWritesRunner(trialRunner));
      const passed=!!((!needsListenerCheck || copyControlChecks.has(control.id)) && declaredResponses.every(surface=>observedResponses.includes(surface))&&
        markerGrades.get(control.id)!==false&&a?.adapter&&adapter&&equalJson(adapter,a.adapter)&&result&&
        control.acceptableVerdicts.includes(result)&&control.requiredFindingCodes.every(x=>codes.includes(x)));
      if(passed)for(const surface of observedResponses)responseControls.add(surface);
      if(passed && a && control.surfaceIds.length===1 && control.surfaceIds[0]==='effect:notes' &&
          supportsNotesControl(a,control.kind,markerGrades.get(control.id)===true,s.operations.length))
        effectControls.add(control.kind);
      calibration.push({...pendingControl(control),
        adapterDigests:a?.adapter?{[a.adapter.id]:a.adapter.sourceDigest}:{},actualVerdict:result,actualCodes:[...new Set(codes)],
        status:passed?'passed':a?'failed':'not-run',trialIds:trials.slice(first).map(t=>t.id)});
      pending?.controls.delete(control.id);
    }
    const pairRequirements=[
      ['healthy','healthy','healthy','passed'],['missing-ticket','missing','missing-ticket','passed'],
      ['label-exchange','exchange','ticket-swap','passed'],['duplicate-label','duplicate','ticket-swap','failed']
    ] as const;
    const pairedAdapter=adapter;
    const pairedComplete=s.id==='http-paired' && pairedAdapter?.id==="loopback" && pairRequirements.every(([suffix,fact,kind,status])=>{
      const id=s.id+'-'+suffix;
      const rows=calibration.filter(c=>c.scenarioId===s.id && c.caseId===id);
      const row=rows[0];
      return pairedFacts.get(id)===fact && rows.length===1 && row?.status===status && row.kind===kind &&
        row.trialIds.length===1 && equalJson(row.surfaceIds,['correlation:loopback']) &&
        row.adapterDigests[pairedAdapter.id]===pairedAdapter.sourceDigest;
    });
    // A receiver authority finding cannot establish an ingress calibration.
    const authorityCoverage=adapter?[{surfaceId:`ingress:${adapter.id}`,status:'incomplete' as const},
      {surfaceId:`correlation:${adapter.id}`,status:pairedComplete?'complete' as const:'incomplete' as const}]:[];
    const responseCoverage=s.responseProjections.map(p=>({surfaceId:'response:'+p.operationId,
      status:responseControls.has('response:'+p.operationId)?'complete' as const:'incomplete' as const}));
    const requiredEffectControls:CalibrationKind[]=['healthy','unauthorized-effect','sink-bypass','late-effect'];
    const effectCoverage=s.sinks.map(sink=>({surfaceId:`effect:${sink.id}`,
      status:sink.id==='notes' && requiredEffectControls.every(kind=>effectControls.has(kind) &&
        calibration.filter(c=>c.scenarioId===s.id && c.kind===kind && c.surfaceIds.includes('effect:notes')).length===1)?'complete' as const:'incomplete' as const}));
    const missing:string[]=[];
    if(!adapter||![...authorityCoverage,...responseCoverage,...effectCoverage].every(c=>c.status==='complete'))
      missing.push(witness?'Replay verifies the selected finding, not completeness of all surfaces.':'Required calibration evidence is incomplete.');
    if(scenarioComplete!==(witness?1:limits.maxSchedules)) missing.push('Not all planned schedules completed.');
    if(!seal||!reset) missing.push('At least one lifecycle checkpoint was not verified.');
    if(s.uncontrolledSurfaces.length) missing.push('Uncontrolled surfaces remain outside this result.');
    if(!identity.verified) missing.push('Declared source identity could not be verified.');
    if(!witness&&calibration.some(c=>c.scenarioId===s.id&&c.status!=='passed')) missing.push('A calibration did not meet its declared expectation.');
    if(missing.length&&!witness) add('OBSERVER_GAP',s);
    coverage.push({...scopeIdentity(s),controlledGates:[...gates.values()],uncontrolledSurfaces:s.uncontrolledSurfaces,
      authorityCoverage,responseCoverage,effectCoverage,initialStateVerified:reset&&scenarioComplete>0,
      drainVerified:seal&&scenarioComplete>0,plannedSchedules:witness?1:limits.maxSchedules,completedSchedules:scenarioComplete,
      missingEvidence:missing});
    pending?.scopes.delete(s.id);
    if(candidate&&adapter&&identity.verified&&!witness&&!stopReason){
      const verified=await identifySources(suite,trialRunner);
      if(verified.verified&&verified.digest===identity.digest) {
        const plan=digestReplayPlan(s,undefined,semantics);
        const target=candidate.finding.signature;
        let retained=s.operations;
        let tape=candidate.decisions;
        let attempted=0,valid=0,invalid=0,inconclusive=0,accepted=0;
        let shrinkHitBudget=false;
        let minimality:ReplayWitness['minimality']='not-established';
        if (options.shrink && limits.maxShrinkTrials>0) {
          const projectionIds=new Set(s.responseProjections.map(p=>p.operationId));
          search: for (;;) {
            let legacyCoverageValid=true;
            for (const op of retained) {
              ++attempted;
              const next=retained.filter(o=>o.id!==op.id);
              if(op.id===target.operationId || projectionIds.has(op.id) ||
                 next.some(o=>o.requires.includes(op.id)) ||
                 s.actors.some(a=>!next.some(o=>o.actorId===a.id&&o.expectedOutcome.kind==='allowed'&&
                   o.effectRules.some(r=>r.attempted.min>0||r.committed.min>0))) ||
                 s.sinks.some(v=>!next.some(o=>o.effectRules.some(r=>r.sinkId===v.id)))) {
                ++invalid;
                continue;
              }
              if(shrinkTrials+3>limits.maxShrinkTrials||trials.length+3>limits.maxTrials||!budget()||!admitUnit(3,false)){
                shrinkHitBudget=true; break search;
              }
              const operationIds=new Set(next.map(o=>o.id));
              const reTape=tape.filter(d=>operationIds.has(d.release.operationId)).map(d=>({
                release:d.release,enabled:d.enabled.filter(g=>operationIds.has(g.operationId))
              }));
              const narrowed={...s,operations:next};
              const x=await evaluate('shrink',false,attempted,{replay:reTape},narrowed);
              const y=x&&await evaluate('shrink',false,attempted,{replay:reTape},narrowed);
              const z=y&&await evaluate('shrink',true,attempted,{replay:reTape},narrowed);
              shrinkTrials+=Number(!!x)+Number(!!y)+Number(!!z);
              if(!x||!y||!z) {++inconclusive;shrinkHitBudget=true;break search;}
              const vx=projectedView(narrowed,x),vy=projectedView(narrowed,y),vz=projectedView(narrowed,z);
              if(vx===undefined||vy===undefined||vz===undefined||!equalJson(vx,vy)){
                ++inconclusive;legacyCoverageValid=false;continue;
              }
              ++valid;
              const sameTarget=target.code==='PRIVATE_DATA_INFLUENCE'?!equalJson(vx,vz):
                [x,y,z].some(t=>t.findings.some(f=>f.violation&&f.code===target.code&&
                  (f.operationId??null)===target.operationId&&(f.sinkId??null)===target.sinkId&&
                  (f.ruleId??null)===target.ruleId&&(f.expectedActorId??null)===target.expectedActorId&&
                  (f.observedActorId??null)===target.observedActorId));
              if(sameTarget){retained=next;tape=reTape;++accepted;continue search;}
            }
            if(legacyCoverageValid) minimality='one-operation-minimal-tested';
            break;
          }
        }
        const ids=retained.map(o=>o.id);
        const w:ReplayWitness={id:`witness-${witnesses.length+1}`,runId,schemaVersion:1,profile:suite.profile,
          suiteId:suite.id,suiteVersion:suite.version,sourceDigest:identity.digest,planDigest:plan,
          reducedPlanDigest:digestReplayPlan(s,ids,semantics),
          adapterDigests:{...Object.fromEntries(s.sinks.map(v=>[v.adapter.id,v.adapter.sourceDigest])),[adapter.id]:adapter.sourceDigest},
          scenarioId:s.id,operationIds:ids,decisions:tape,
          targetFindingCode:target.code,targetSignature:target,
          semantics,originalLimits:limits,runtime:runtime(),seed,minimality};
        const reduction:ReductionRecord|undefined=options.shrink?{witnessId:w.id,attemptedCandidates:attempted,validCandidates:valid,
              invalidCandidates:invalid,inconclusiveCandidates:inconclusive,acceptedCandidates:accepted,
              targetFindingCode:target.code,targetSignature:target,neighborhood:'single-operation-deletion',
              minimality,stoppedByBudget:shrinkHitBudget,finalOperationIds:ids}:undefined;
        const linkedBytes=reportBytes(w)+1+(reduction?reportBytes(reduction)+1:0);
        if(linkedBytes+estimate()<limits.maxReportBytes-emergencyReportBytes) {
          try {
            witnesses.push(parseReplayWitness(w));
            if(reduction)reductions.push(reduction);
          }catch{add('REPLAY_INCOMPATIBLE',s);}
        }
      }
    }
    if(witness&&!findings.some(f=>f.classification==='violation'&&equalJson(f.signature,witness.targetSignature)))
      add('REPLAY_INCOMPATIBLE',s);
  }
  if(options.signal?.aborted) stopReason='CANCELLED';
  else if(deadline.aborted) stopReason='LIMIT_REACHED';
  const calibrationPassed=!witness&&coverage.every(c=>c.missingEvidence.length===0);
  const completed=!stopReason&&!witness&&calibrationPassed&&planned===complete&&findings.every(f=>f.classification==='violation');
  const verdict:Verdict=findings.some(f=>f.classification==='violation')?'violation':
    options.signal?.aborted?'cancelled':completed?'no-violation-observed':'inconclusive';
  function buildReport(verdict:Verdict,completed:boolean,calibrationPassed:boolean):IsolationReport{
    return {schemaVersion:1,profile:suite.profile,suiteId:suite.id,suiteVersion:suite.version,
    verdict,completed,findings,witnesses,summary:{plannedSchedules:planned,completedSchedules:complete,
      trials:trials.length,invalidTrials:trials.filter(x=>x.verdict==='invalid').length,
      incompleteTrials:trials.filter(x=>x.verdict!=='no-violation-observed'&&x.verdict!=='violation').length,
      calibrationPassed,observedOperations:operations,observedReceipts:receipts,durationMs:Date.now()-start},
    details:{identity:{runId,startedAt:new Date(start).toISOString(),toolVersion:version,
      profile:suite.profile,suiteVersion:suite.version,sourceDigest:identity.digest,
      planDigest,adapterDigests,
      runtime:runtime(),seed,limits,executor:trialRunner?'subprocess':'in-process',trust:'trusted-local-code',
      sourceCoverage:identity.verified?'declared-files-and-lockfile':'unverified'},
      trials,calibration,coverage,evidence,reduction:reductions,stopReason,truncated:stopReason==='LIMIT_REACHED',
      privacyMode:'summary',omittedBenignEvidenceRecords:omitted,warnings:[
        'Bounded local observations do not establish complete tenant isolation.',
        ...(omittedTapes?[`Omitted ${omittedTapes} nonempty trial decision tapes for space. Empty trial tapes supply no replay evidence.`]:[]),
        ...(witness?[`Replay of ${witness.runId}:${witness.id}.`]:[]),
        ...(options.evidence==='synthetic-values'?['Synthetic value export is not supported; summary emitted.']:[])
      ]}};
  }
  const report=buildReport(verdict,completed,calibrationPassed);
  if(reportBytes(report)<=limits.maxReportBytes) return report;
  const limited:IsolationReport={...report,completed:false,
    verdict:verdict==='no-violation-observed'?'inconclusive':verdict,
    details:{...report.details,truncated:true,stopReason:stopReason??'LIMIT_REACHED'}};
  let size=reportBytes(limited);
  // Replace whole declaration lists, retaining the scenario and every observed fact.
  const candidates=coverage.map((scope,index)=>{
    const count=scope.uncontrolledSurfaces.length;
    const summary={...scope,uncontrolledSurfaces:[],missingEvidence:[...scope.missingEvidence,
      omittedSurfaces(count)]};
    return {index,summary,saved:count?reportBytes(scope)-reportBytes(summary):0};
  }).sort((a,b)=>b.saved-a.saved);
  for(const {index,summary,saved} of candidates){
    if(size<=limits.maxReportBytes||saved<=0) break;
    coverage[index]=summary;
    size-=saved;
  }
  return limited;
}
