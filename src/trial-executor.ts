import type {ScheduleOptions} from './scheduler.js';
import type {Trial} from './trial.js';
import {TenantRouletteError,type AdapterIdentity,type IsolationSuite,type RunLimits,type ScenarioSpec,type StateSnapshot,type World} from './types.js';
import {digestJson,digestReplayPlan} from './witness.js';

export interface ExpectedSetup {
  readonly digest:string;
  readonly inspectors:readonly {adapterId:string;surface:string}[];
}
export function setupDigest(value:World|StateSnapshot):string {
  return digestJson({publicData:value.publicData,privateData:value.privateData,
    sinkState:'initialSinkState' in value?value.initialSinkState:value.sinkState});
}
export function describeSetup(scenario:ScenarioSpec,world:World):ExpectedSetup {
  return {digest:setupDigest(world),inspectors:scenario.sinks.map(sink=>({
    adapterId:sink.adapter.id,surface:`effect:${sink.id}`,
  }))};
}

export type TrialSchedule=Pick<ScheduleOptions,'strategy'|'seed'|'replay'>;
export interface TrialRequest {
  readonly scenarioId:string;
  readonly operationIds:readonly string[];
  readonly world:'baseline'|'variant';
  readonly calibrationId?:string;
  readonly definitionDigest:string;
  readonly limits:RunLimits;
  readonly schedule:TrialSchedule;
  readonly expectedSetup?:ExpectedSetup;
  readonly expectedAdapter?:AdapterIdentity;
  readonly expectedDigests?:Readonly<Record<string,string>>;
}
export type TrialRunner=(request:TrialRequest,signal:AbortSignal)=>Promise<Trial&{adapter?:AdapterIdentity}>;

function mismatch():never {
  throw new TenantRouletteError('REPLAY_MISMATCH','Isolated trial does not match the selected fixture definition.');
}

export function describeTrial(suite:IsolationSuite,scenarioId:string,operationIds:readonly string[],
    calibrationId?:string):{scenario:ScenarioSpec;definitionDigest:string}{
  const original=suite.scenarios.find(s=>s.id===scenarioId);
  if(!original) return mismatch();
  const selection=new Set(operationIds);
  const selected=original.operations.filter(o=>selection.has(o.id));
  if(!selected.length||selected.length!==operationIds.length||selected.some((o,i)=>
    o.id!==operationIds[i]||o.requires.some(id=>!selection.has(id)))) return mismatch();
  const control=calibrationId?suite.calibrations.find(c=>c.id===calibrationId&&c.scenarioId===scenarioId):undefined;
  if(calibrationId&&!control) return mismatch();
  const scenario={...original,operations:selected,responseProjections:original.responseProjections.filter(x=>
    selection.has(x.operationId)),createFixture:control?.createFixture??original.createFixture};
  const metadata=suite.calibrations.map(({createFixture:_,...other})=>other);
  return {scenario,definitionDigest:digestJson({
    suiteId:suite.id,version:suite.version,profile:suite.profile,
    sourceFiles:suite.sourceFiles,allPlans:suite.scenarios.map(s=>digestReplayPlan(s)),
    selection:digestReplayPlan(original,operationIds),calibrationId:calibrationId??null,metadata,
  })};
}
