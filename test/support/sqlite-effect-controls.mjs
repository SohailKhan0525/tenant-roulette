// Private observer calibration. The two ordinary business invocations are unchanged.
import markerSuite from './sqlite-marker.mjs';
export {inspectedNotes,notesMarkerControl} from './sqlite-marker.mjs';

function extraAttempt(scenario,late){
  return async context=>{
    let extra;
    const forward=context.observations.recordEffect;
    const fixture=await scenario.createFixture({...context,observations:{...context.observations,
      recordEffect(ticket,receipt){
        forward(ticket,receipt);
        if(receipt.receiverSequence===4){
          const copy={...structuredClone(receipt),stage:'attempted',action:'syntheticAction',
            effectId:'synthetic-observation',receiverSequence:5,logicalOccurrence:1};
          extra=()=>forward(ticket,copy);
          if(!late)extra();
        }
      }}});
    return {...fixture,async drain(signal){
      if(late)extra();
      const result=structuredClone(await fixture.drain(signal));
      result.finalState.receiptWatermarks.notes=5;
      result.seals[0].throughReceiverSequence=5;
      return result;
    }};
  };
}

export function addEffectControls(suite,scenario,prefix){
  for(const [kind,codes] of [['healthy',[]],['unauthorized-effect',['FORBIDDEN_EFFECT']],
    ['late-effect',['LATE_EFFECT','FORBIDDEN_EFFECT']]]){
    suite.calibrations.push({id:prefix+kind,scenarioId:scenario.id,kind,surfaceIds:['effect:notes'],
      acceptableVerdicts:[codes.length?'violation':'no-violation-observed'],requiredFindingCodes:codes,
      createFixture:codes.length?extraAttempt(scenario,kind==='late-effect'):scenario.createFixture});
  }
}

export default function effectSuite(context){
  const suite=markerSuite(context);
  suite.sourceFiles.push('test/support/sqlite-effect-controls.mjs');
  addEffectControls(suite,suite.scenarios[0],'notes-');
  return suite;
}
