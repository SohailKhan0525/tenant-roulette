import type {Diagnosis} from './observations.js';
import type {EvidenceRecord, ScenarioSpec} from './types.js';

export function proofSummary(s:ScenarioSpec,trialId:string, sequence:number, finding:Diagnosis, labels?:Map<string,string>):
  EvidenceRecord {
  const oid=finding.operationId??null;
  const sink=s.sinks.find(x=>x.id===finding.sinkId);
  const e=finding.effect;
  const effect=!!(e&&sink);
  const provenance=effect? [{adapterId:sink!.adapter.id,source:'receiver' as const,surface:`effect:${sink!.id}`}]:[];
  const seen=provenance[0];
  let effectId:string|null=null;
  if (effect && e && labels) {
    const key=JSON.stringify([sink!.id,e.effectId]);
    effectId=labels.get(key)??`observed-${labels.size+1}`;
    labels.set(key,effectId);
  }
  return {id:`${trialId}:e-${sequence}`,trialId,sequence,kind:effect?'effect':'lifecycle',
    operationId:oid,expectedActorId:finding.expectedActorId??null,
    observedAuthority:seen&&e?.authority.kind==='anonymous'?{kind:'anonymous',provenance:seen}:
      seen&&finding.observedActorId?{kind:'mapped',actorId:finding.observedActorId,provenance:seen}:
      seen&&e?.authority.kind==='known'?{kind:'unmapped',opaqueLabel:'unmapped',provenance:seen}:null,
    sinkId:sink?.id??null,effectId,receiverSequence:effect?e!.receiverSequence:null,
    logicalOccurrence:effect?e!.logicalOccurrence:null,effectStage:effect?e!.stage:null,
    targetOwner:effect&&e!.targetOwner.kind!=='unknown'?e!.targetOwner:null,
    bindingStatus:effect?'matched':finding.code==='RECEIVER_BINDING_MISMATCH'?'mismatched':'not-applicable',
    provenance,late:finding.code==='LATE_EFFECT',projectionPointers:[],comparison:'not-compared',
    safeSummary:finding.code};
}
