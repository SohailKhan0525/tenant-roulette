// This fixed example has an additional listener-side check in the CLI supervisor.
import calibrationSuite from './calibration-suite.mjs';

export default function controllerLoopback(){
  const suite=calibrationSuite();
  const scenarios=suite.scenarios.filter(s=>s.id==='http-first'||s.id==='http-second');
  // This allocation supports two sequential writes and a snapshot after each.
  for(const s of scenarios)s.operations[1].requires=[s.operations[0].id];
  return {...suite,id:'controller-loopback',scenarios,
    calibrations:suite.calibrations.filter(c=>scenarios.some(s=>s.id===c.scenarioId)&&c.kind==='healthy'),
    sourceFiles:[...suite.sourceFiles,'examples/controller-loopback.mjs']};
}
