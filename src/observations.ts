import {equalJson, inspectJson} from './json.js';
import type {Authority, CorrelationTicket, EffectReceipt, FindingCode, ObservationBus, OperationSpec, RunLimits, ScenarioSpec} from './types.js';

type IndependentSource = 'receiver'|'ingress-boundary';
const ID = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u;
export interface Diagnosis {
  code: FindingCode;
  operationId?: string;
  sinkId?: string;
  ruleId?: string;
  expectedActorId?: string;
  observedActorId?: string;
  effect?: EffectReceipt;
  violation: boolean;
}
export interface Event {
  readonly op: OperationSpec;
  readonly effect: EffectReceipt;
  readonly late: boolean;
}

export function actorFor(scenario: ScenarioSpec, authority: Authority | undefined,
    source: IndependentSource, adapterId: string): string | null | undefined {
  if (!authority || authority.kind === 'unknown' ||
      authority.provenance.source !== source || authority.provenance.adapterId !== adapterId)
    return undefined;
  if (authority.kind === 'anonymous') return null;
  return scenario.actors.find(a => a.principal.subject === authority.principal.subject &&
    a.principal.tenant === authority.principal.tenant)?.id ?? null;
}

// Private to a single canonical worker invocation. Keep at most the two rejected stages.
export interface MissingCopy {
  sequence:number;
  stage:'attempted'|'committed';
  reason:'missing-association';
}
export interface MissingCopyCapture { records:MissingCopy[]; invalid:boolean }

export function collectors(scenario: ScenarioSpec, limits: RunLimits, capture?:MissingCopyCapture) {
  const tickets = new WeakMap<object, OperationSpec>();
  const settled = new Set<string>();
  const ingress = new Map<string, Authority[]>();
  const issues: Diagnosis[] = [];
  const events: Event[] = [];
  const watermarks = new Map<string,number>();
  let bytes = 0;
  let nodes = 0;
  let accepted = 0;
  let halted = false;
  let ended = false;
  const issue = (item:Diagnosis) => {
    if (issues.length >= 256) {
      if (!halted) issues.push({code:'LIMIT_REACHED',violation:false});
      halted = true;
    } else issues.push(item);
  };
  function snapshot<T>(value: unknown): T {
    const inspected = inspectJson(value);
    bytes += inspected.bytes;
    nodes += inspected.nodes;
    if (inspected.bytes > limits.maxValueBytes ||
        bytes > limits.maxObservationBytesPerTrial || nodes > 500_000) {
      halted = true;
      throw Error('Observation budget exceeded');
    }
    return inspected.value as T;
  }
  const observations: ObservationBus = {
    recordEffect(ticket, unchecked) {
      if (ended || halted) return;
      try {
        if (++accepted > limits.maxReceiptsPerTrial) {
          halted = true;
          issue({code:'LIMIT_REACHED',violation:false});
          return;
        }
        const e = snapshot<EffectReceipt>(unchecked);
        if (!e || !ID.test(e.effectId) || typeof e.receiverBinding !== 'string' ||
            !Number.isSafeInteger(e.receiverSequence) || !Number.isSafeInteger(e.logicalOccurrence) ||
            e.receiverSequence < 1 || e.logicalOccurrence < 1 ||
            !['attempted','committed','rejected','rolled-back'].includes(e.stage) ||
            !e.authority || !e.targetOwner || !e.provenance || !ID.test(e.action))
          throw Error('Invalid receipt');
        const sink = scenario.sinks.find(s => s.id === e.sinkId);
        if (!sink || e.provenance.source !== 'receiver' || e.provenance.adapterId !== sink.adapter.id) {
          issue({code:'OBSERVER_GAP',violation:false});
          return;
        }
        const expectSeq = (watermarks.get(e.sinkId) ?? 0) + 1;
        if (expectSeq !== e.receiverSequence) {
          issue({code:'OBSERVER_GAP',sinkId:e.sinkId,violation:false});
          return;
        }
        watermarks.set(e.sinkId, expectSeq);
        const op = ticket && tickets.get(ticket);
        if (!op) {
          if (capture && !capture.invalid) {
            if (ticket!==undefined || e.sinkId!=='store' || capture.records.length>=2 ||
                (e.stage!=='attempted' && e.stage!=='committed')) capture.invalid=true;
            else capture.records.push({sequence:e.receiverSequence,stage:e.stage,reason:'missing-association'});
          }
          issue({code:'UNATTRIBUTED_EFFECT',sinkId:e.sinkId,violation:false});
          return;
        }
        if (e.receiverBinding !== op.bindingKey) {
          issue({code:'RECEIVER_BINDING_MISMATCH',operationId:op.id,sinkId:e.sinkId,violation:false});
          return;
        }
        events.push({op,effect:e,late:settled.has(op.id)});
      } catch {
        issue({code:halted ? 'LIMIT_REACHED' : 'OBSERVER_GAP',violation:false});
      }
    },
    recordUnattributed(_reason, sinkId) {
      if (capture && !ended) capture.invalid=true;
      if (!ended && !halted) {
        const sink = scenario.sinks.find(item => item.id === sinkId);
        issue({code:'UNATTRIBUTED_EFFECT',...(sink ? {sinkId:sink.id} : {}),violation:false});
      }
    },
  };
  return {
    observations, issues, events, watermarks, ingress,
    newTicket(op:OperationSpec) {
      const t=Object.freeze(Object.create(null)) as CorrelationTicket;
      tickets.set(t,op);
      return t;
    },
    complete(id:string) {settled.add(id);},
    close() {ended=true;},
    recordIngress(id:string, value:Authority) {
      if (ended || halted) return;
      try {
        const prior=ingress.get(id) ?? [];
        if (prior.length >= 2) return;
        prior.push(snapshot<Authority>(value));
        ingress.set(id,prior);
      } catch {
        issue({code:halted?'LIMIT_REACHED':'OBSERVER_GAP',operationId:id,violation:false});
      }
    },
  };
}

export function classify(scenario:ScenarioSpec, events:readonly Event[],
    ingress:ReadonlyMap<string, Authority[]>, adapterId:string):Diagnosis[] {
  const diagnostics:Diagnosis[]=[];
  const states=new Map<string,Event>();
  const counts=new Map<string,{attempted:number;committed:number}>();
  const occurrences=new Map<string,number>();
  for (const [id,list] of ingress) {
    const op=scenario.operations.find(o=>o.id===id);
    if (!op) continue;
    const actor=actorFor(scenario,list[0],'ingress-boundary',adapterId);
    if (list.length!==1 || actor!==op.actorId) diagnostics.push({
      code:actor===undefined?'OBSERVER_GAP':'DISPATCH_MISMATCH',operationId:id,violation:false
    });
  }
  for (const event of events) {
    const {op,effect:e,late}=event;
    const sink=scenario.sinks.find(s=>s.id===e.sinkId);
    if (!sink) continue;
    const base={operationId:op.id,sinkId:e.sinkId,expectedActorId:op.actorId};
    const previous=states.get(JSON.stringify([e.sinkId,e.effectId]));
    const occKey=JSON.stringify([op.id,e.sinkId,e.action]);
    const eventKey=JSON.stringify([e.sinkId,e.effectId]);
    const valid=e.stage==='attempted'
      ? !previous && e.logicalOccurrence===(occurrences.get(occKey)??0)+1
      : previous && previous.op.id===op.id && previous.effect.action===e.action &&
        previous.effect.logicalOccurrence===e.logicalOccurrence &&
        equalJson(previous.effect.authority,e.authority) &&
        equalJson(previous.effect.targetOwner,e.targetOwner) &&
        (previous.effect.stage==='attempted' && (e.stage==='committed'||e.stage==='rejected') ||
          previous.effect.stage==='committed' && e.stage==='rolled-back');
    if (!valid) {
      diagnostics.push({...base,code:'OBSERVER_GAP',violation:false});
      continue;
    }
    states.set(eventKey,event);
    if (e.stage==='attempted') occurrences.set(occKey,e.logicalOccurrence);
    if (e.stage!=='attempted' && e.stage!=='committed') continue;
    const authorities=ingress.get(op.id);
    if (authorities?.length!==1 || actorFor(scenario,authorities[0],'ingress-boundary',adapterId)!==op.actorId) {
      diagnostics.push({...base,code:'OBSERVER_GAP',violation:false});
      continue;
    }
    const a=actorFor(scenario,e.authority,'receiver',sink.adapter.id);
    const owner=e.targetOwner;
    const knownOwner=owner.kind==='actor'
      ? scenario.actors.some(v=>v.id===owner.actorId)
      : owner.kind==='shared' && sink.sharedOwnerRuleIds.includes(owner.ruleId);
    if (a===undefined || !knownOwner) {
      diagnostics.push({...base,code:'OBSERVER_GAP',violation:false});
      continue;
    }
    const rule=op.effectRules.find(r=>r.sinkId===e.sinkId && r.action===e.action);
    const ruleInfo=rule?{ruleId:rule.id}:{};
    const d=(code:FindingCode,violation:boolean)=>diagnostics.push({...base,...ruleInfo,
      ...(a ? {observedActorId:a} : {}),code,violation,effect:e});
    const before=diagnostics.length;
    if (a!==op.actorId) d('EFFECT_AUTHORITY_MISMATCH',true);
    if (!rule) d('FORBIDDEN_EFFECT',true);
    else {
      if (!rule.allowedOwners.some(o=>equalJson(o,e.targetOwner))) d('FOREIGN_TARGET',true);
      if (rule.allowedRecordKeys) {
        const data=e.data;
        const key=data && typeof data==='object' && !Array.isArray(data) && Object.hasOwn(data,'key')
          ? (data as Record<string,unknown>).key : undefined;
        if (typeof key!=='string' || !key.length) d('OBSERVER_GAP',false);
        else if (!rule.allowedRecordKeys.includes(key)) d('FORBIDDEN_EFFECT',true);
      }
      const counterKey=JSON.stringify([op.id,rule.id]);
      const counter=counts.get(counterKey)??{attempted:0,committed:0};
      if (++counter[e.stage]>rule[e.stage].max) d('FORBIDDEN_EFFECT',true);
      counts.set(counterKey,counter);
    }
    if (late && diagnostics.length>before) d('LATE_EFFECT',false);
  }
  for (const op of scenario.operations) for (const rule of op.effectRules) {
    const c=counts.get(JSON.stringify([op.id,rule.id]))??{attempted:0,committed:0};
    if (c.attempted<rule.attempted.min || c.committed<rule.committed.min) diagnostics.push({
      code:'CONTROL_FAILED',operationId:op.id,sinkId:rule.sinkId,ruleId:rule.id,violation:false
    });
  }
  return diagnostics;
}
