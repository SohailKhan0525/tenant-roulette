import {cloneJson} from './json.js';
import {TenantRouletteError,type IsolationReport} from './types.js';

export const verdicts=['violation','no-violation-observed','inconclusive','invalid','error','cancelled'] as const;
const rule=/^[A-Za-z0-9_.:-]{1,120}$/u;
const digest=/^[0-9a-f]{64}$/u;
type Row=Record<string,unknown>;
const invalid=()=>{throw new TenantRouletteError('IO_ERROR','Invalid or unsupported isolation report.');};
function row(x:unknown):Row {
  if(!x||typeof x!=='object'||Array.isArray(x)) return invalid();
  return x as Row;
}
function rows(x:unknown,max:number):Row[]{
  if(!Array.isArray(x)||x.length>max) return invalid();
  return x.map(row);
}
function ids(x:unknown):string[]{
  if(!Array.isArray(x)||x.some(a=>typeof a!=='string'||!rule.test(a))) return invalid();
  return x as string[];
}
const id=(x:unknown):string=>typeof x==='string'&&rule.test(x)?x:invalid();
function unique(items:Row[]):Map<string,Row>{
  const valid=new Map<string,Row>();
  for(const item of items){
    const key=id(item.id);
    if(valid.has(key)) invalid();
    valid.set(key,item);
  }
  return valid;
}
function refs(x:unknown,table:Map<string,Row>){
  for(const key of ids(x)) if(!table.has(key)) invalid();
}
function closed(record:Row,keys:readonly string[]){
  if(keys.length!==Object.keys(record).length||keys.some(k=>!Object.hasOwn(record,k))) invalid();
}
export function validateIsolationReport(input:unknown):IsolationReport {
  let cloned;
  try{cloned=cloneJson(input,{maxBytes:16_777_216});}catch{return invalid();}
  const report=row(cloned);
  closed(report,['schemaVersion','profile','suiteId','suiteVersion','verdict','completed','findings','witnesses','summary','details']);
  if(report.schemaVersion!==1||report.profile!=='node-cooperative-isolation-v1'||
     !verdicts.some(v=>v===report.verdict)||typeof report.completed!=='boolean') return invalid();
  id(report.suiteId);
  const detail=row(report.details);
  closed(detail,['identity','trials','calibration','coverage','evidence','reduction','stopReason',
    'truncated','privacyMode','omittedBenignEvidenceRecords','warnings']);
  const identity=row(detail.identity);
  id(identity.runId);
  if(typeof identity.sourceDigest!=='string'||!digest.test(identity.sourceDigest)||
     typeof identity.planDigest!=='string'||!digest.test(identity.planDigest)||
     identity.profile!==report.profile||identity.suiteVersion!==report.suiteVersion) invalid();
  const trials=unique(rows(detail.trials,5000));
  const evidence=unique(rows(detail.evidence,100_000));
  const findings=unique(rows(report.findings,32_768));
  const witnesses=unique(rows(report.witnesses,1000));
  const summary=row(report.summary);
  if(summary.trials!==trials.size||report.verdict==='no-violation-observed'&&
     (report.completed!==true||summary.calibrationPassed!==true||summary.completedSchedules!==summary.plannedSchedules||
      findings.size!==0)) invalid();
  for(const t of trials.values()){
    refs(t.findingIds,findings);refs(t.evidenceIds,evidence);
    if(Object.hasOwn(t,'listenerObservation') && (report.suiteId!=='controller-loopback' ||
       identity.executor!=='subprocess'||identity.sourceCoverage!=='declared-files-and-lockfile'||
       (t.scenarioId!=='http-first' && t.scenarioId!=='http-second')||t.verdict!=='no-violation-observed'||
       t.initialStateStatus!=='verified'||t.drainStatus!=='verified'||t.disposeStatus!=='verified'||
       t.operationsStarted!==2||t.operationsSettled!==2||t.receiptsObserved!==4||
       t.listenerObservation!==(t.role==='control'?'two-overlapping-own-writes':'two-own-writes')))invalid();
  }
  for(const e of evidence.values()) if(!trials.has(id(e.trialId))) invalid();
  for(const f of findings.values()) refs(f.evidenceIds,evidence);
  for(const c of rows(detail.calibration,128)) refs(c.trialIds,trials);
  for(const r of rows(detail.reduction,1000)) if(!witnesses.has(id(r.witnessId))) invalid();
  return report as unknown as IsolationReport;
}
