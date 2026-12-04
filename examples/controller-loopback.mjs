// This fixed example has an additional listener-side check in the CLI supervisor.
import calibrationSuite from './calibration-suite.mjs';

export default function controllerLoopback(){
  const suite=calibrationSuite();
  const scenarios=suite.scenarios.filter(s=>s.id==='http-first'||s.id==='http-second');
  return {...suite,id:'controller-loopback',scenarios,
    calibrations:scenarios.flatMap(s=>[
      ...suite.calibrations.filter(c=>c.scenarioId===s.id && ['healthy','missing-ticket'].includes(c.kind)),
      {id:s.id+'-label-exchange',scenarioId:s.id,kind:'ticket-swap',surfaceIds:['correlation:loopback'],
        acceptableVerdicts:['inconclusive'],requiredFindingCodes:['RECEIVER_BINDING_MISMATCH'],
        createFixture(ctx){return s.createFixture({...ctx,observations:{...ctx.observations,
          recordEffect(ticket,receipt){ctx.observations.recordEffect(ticket,{...receipt,
            receiverBinding:receipt.receiverBinding==='alpha'?'beta':'alpha'});}
        }});}}
    ]),
    sourceFiles:[...suite.sourceFiles,'examples/controller-loopback.mjs']};
}
