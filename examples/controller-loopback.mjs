// This fixed example has an additional listener-side check in the CLI supervisor.
import calibrationSuite from './calibration-suite.mjs';

export default function controllerLoopback(){
  const suite=calibrationSuite();
  const scenarios=suite.scenarios.filter(s=>s.id==='http-first'||s.id==='http-second');
  return {...suite,id:'controller-loopback',scenarios,
    calibrations:suite.calibrations.filter(c=>scenarios.some(s=>s.id===c.scenarioId)&&['healthy','missing-ticket'].includes(c.kind)),
    sourceFiles:[...suite.sourceFiles,'examples/controller-loopback.mjs']};
}
