import alphaSuite,{addEffectControls,notesMarkerControl as alpha} from './sqlite-effect-controls.mjs';
export {inspectedNotes} from './sqlite-effect-controls.mjs';

const beta='beta-controller-cell';
export const notesMarkerControl=[alpha,beta];

export default function bothDirections(context){
  const suite=alphaSuite(context);
  suite.sourceFiles.push('test/support/sqlite-both-directions.mjs');
  const scenario=suite.scenarios.find(s=>s.id==='beta-view');
  suite.calibrations.push({id:beta,scenarioId:scenario.id,kind:'sink-bypass',
    surfaceIds:['effect:notes'],acceptableVerdicts:['inconclusive'],requiredFindingCodes:['OBSERVER_GAP'],
    createFixture:scenario.createFixture});
  addEffectControls(suite,scenario,'beta-notes-');
  return suite;
}
