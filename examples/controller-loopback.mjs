// This fixed example has an additional listener-side check in the CLI supervisor.
import calibrationSuite from './calibration-suite.mjs';

export default function controllerLoopback(){
  const suite=calibrationSuite();
  // Each directed comparison observes only the actor whose state is held fixed.
  const scenarios=suite.scenarios.filter(s=>s.id==='http-first'||s.id==='http-second').map(s=>({
    ...s,responseProjections:s.responseProjections.filter(p=>s.operations.some(op=>
      op.id===p.operationId&&op.actorId===s.worlds.protectedActorId))
  }));
  const base=scenarios[0];
  const saves=['first-save','second-save'].map(id=>({...base.operations[0],id,bindingKey:id}));
  const operations=[...saves,{...base.operations[1],requires:saves.map(op=>op.id)}];
  // Only the canonical supervisor provisions the operation-specific listener slots.
  const paired={...base,id:'http-paired',operations,
    responseProjections:saves.map(op=>({operationId:op.id,dataPointers:['']})),
    createFixture(){throw Error('Owned supervisor allocation required');}};
  const controls=['healthy','missing-ticket','label-exchange','duplicate-label'].map((suffix,i)=>({
    id:paired.id+'-'+suffix,scenarioId:paired.id,kind:['healthy','missing-ticket','ticket-swap','ticket-swap'][i],
    surfaceIds:['correlation:loopback'],acceptableVerdicts:[i?'inconclusive':'no-violation-observed'],
    requiredFindingCodes:i?[i===1?'UNATTRIBUTED_EFFECT':'RECEIVER_BINDING_MISMATCH']:[],createFixture:paired.createFixture}));
  return {...suite,id:'controller-loopback',scenarios:[...scenarios,paired],
    calibrations:scenarios.flatMap(s=>[
      ...suite.calibrations.filter(c=>c.scenarioId===s.id && ['healthy','missing-ticket','foreign-data'].includes(c.kind)),
      ...(s.id==='http-first'?[{id:'http-first-store-action',scenarioId:s.id,kind:'unauthorized-effect',
        surfaceIds:['effect:store'],acceptableVerdicts:['violation'],requiredFindingCodes:['FORBIDDEN_EFFECT'],
        createFixture(){throw Error('Owned supervisor allocation required');}},
        {id:'http-first-store-omit',scenarioId:s.id,kind:'sink-bypass',surfaceIds:['effect:store'],
          acceptableVerdicts:['inconclusive'],requiredFindingCodes:['OBSERVER_GAP'],
          createFixture(){throw Error('Owned supervisor allocation required');}},
        {id:'http-first-store-late-pair',scenarioId:s.id,kind:'late-effect',surfaceIds:['effect:store'],
          acceptableVerdicts:['violation'],requiredFindingCodes:['FORBIDDEN_EFFECT','LATE_EFFECT'],
          createFixture(){throw Error('Owned supervisor allocation required');}}]:[]),
      {id:s.id+'-label-exchange',scenarioId:s.id,kind:'ticket-swap',surfaceIds:['correlation:loopback'],
        acceptableVerdicts:['inconclusive'],requiredFindingCodes:['RECEIVER_BINDING_MISMATCH'],
        createFixture(ctx){return s.createFixture({...ctx,observations:{...ctx.observations,
          recordEffect(ticket,receipt){ctx.observations.recordEffect(ticket,{...receipt,
            receiverBinding:receipt.receiverBinding==='alpha'?'beta':'alpha'});}
        }});}}
    ]).concat(controls,['first','second'].map(slot=>({
      id:'http-paired-'+slot+'-response',scenarioId:paired.id,kind:'foreign-data',
      surfaceIds:['response:'+slot+'-save'],acceptableVerdicts:['violation'],
      requiredFindingCodes:['PRIVATE_DATA_INFLUENCE'],createFixture:paired.createFixture
    }))),
    sourceFiles:[...suite.sourceFiles,'examples/controller-loopback.mjs']};
}
