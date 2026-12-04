import organizationSuite from './suite.mjs';

// This opt-in control changes only receipt attribution, never a request,
// its account, the application's authority decisions, or database contents.
export default function calibrationSuite(){
  const suite=organizationSuite();
  suite.sourceFiles.push('fixtures/better-auth-org/calibration-suite.mjs');
  suite.calibrations=suite.scenarios.flatMap(scenario=>{
    const adapter=scenario.sinks[0].adapter.id;
    return [
      {id:scenario.id+'-healthy',scenarioId:scenario.id,kind:'healthy',
        surfaceIds:['ingress:'+adapter,'effect:organizations'],
        acceptableVerdicts:['no-violation-observed'],requiredFindingCodes:[],
        createFixture:scenario.createFixture},
      {id:scenario.id+'-unattributed',scenarioId:scenario.id,kind:'missing-ticket',
        surfaceIds:['correlation:'+adapter],
        acceptableVerdicts:['inconclusive'],requiredFindingCodes:['UNATTRIBUTED_EFFECT'],
        createFixture(context){
          return scenario.createFixture({...context,observations:{...context.observations,
            recordEffect(ticket,receipt){
              context.observations.recordEffect(receipt.receiverBinding==='org-alpha'?undefined:ticket,receipt);
            }}});
        }},
    ];
  });
  return suite;
}
