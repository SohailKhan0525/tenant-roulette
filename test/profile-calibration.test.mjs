import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runIsolationSuite} from '../dist/index.js';
import calibrationSuite from '../fixtures/calibration-suite.mjs';

const options={limits:{maxSchedules:1,lateObservationMs:0}};
test('an independently missing synthetic ticket is detected only inside its control',async ()=>{
  const result=await runIsolationSuite(calibrationSuite(),options);
  const [control]=result.details.calibration;
  assert.equal(control.status,'passed');
  assert.ok(control.actualCodes.includes('UNATTRIBUTED_EFFECT'));
  assert.ok(result.findings.every(x=>x.code!=='UNATTRIBUTED_EFFECT'&&x.classification!=='violation'));
  const authority=result.details.coverage[0].authorityCoverage.find(c=>c.surfaceId==='correlation:memory');
  assert.equal(authority.status,'incomplete','one successful control cannot certify every correlation path');
  assert.equal(result.verdict,'inconclusive');
  assert.equal(result.completed,false);
});
test('a purported missing-ticket control that performs no observation mutation fails calibration',async ()=>{
  const malformed=calibrationSuite();
  malformed.calibrations[0].createFixture=malformed.scenarios[0].createFixture;
  const result=await runIsolationSuite(malformed,options);
  assert.equal(result.details.calibration[0].status,'failed');
  assert.equal(result.verdict,'inconclusive');
});
test('origin and provider observations do not authorize a target or produce a clean verdict on gaps',async ()=>{
  const input=calibrationSuite();
  const scenario=input.scenarios[0];
  const create=scenario.createFixture;
  scenario.createFixture=ctx=>create({...ctx,observations:{...ctx.observations,
    recordEffect(ticket,receipt){
      ctx.observations.recordEffect(ticket,{...receipt,provenance:{
        adapterId:'memory',source:'sut-asserted',surface:'effect:store'}});
    }}});
  const result=await runIsolationSuite(input,options);
  assert.equal(result.verdict,'inconclusive');
  assert.ok(result.findings.some(f=>f.code==='OBSERVER_GAP'));
  assert.ok(result.findings.every(f=>f.classification!=='violation'));
});
