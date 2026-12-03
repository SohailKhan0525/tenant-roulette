import {fixtureSuite} from './memory-suite.mjs';

/**
 * An ordinary authorized write does not change. The test owns the synthetic
 * transport and discards one correlation label as an observation control.
 */
export default function calibrationSuite(){
  const suite=fixtureSuite();
  const scenario=suite.scenarios[0];
  suite.sourceFiles=['fixtures/memory-suite.mjs','fixtures/calibration-suite.mjs'];
  suite.calibrations=[{id:'one-missing-ticket',scenarioId:scenario.id,
    kind:'missing-ticket',surfaceIds:['correlation:memory'],acceptableVerdicts:['inconclusive'],
    requiredFindingCodes:['UNATTRIBUTED_EFFECT'],createFixture(ctx) {
      return scenario.createFixture({...ctx,observations:{...ctx.observations,
        recordEffect(ticket,receipt){
          ctx.observations.recordEffect(receipt.receiverBinding==='alpha'?undefined:ticket,receipt);
        }}});
    }}];
  return suite;
}
