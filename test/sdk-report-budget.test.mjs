import test from 'node:test';
import assert from 'node:assert/strict';
import {runIsolationSuite,validateIsolationReport} from '../dist/index.js';
import owned from '../examples/local-suite.mjs';

test('SDK budgets final scope declarations and preserves linked findings',async()=>{
  const suite=owned(),original=suite.scenarios;
  suite.scenarios=Array.from({length:10},(_,index)=>{
    const source=original[index%2],scenario={...source,id:'scope-'+index};
    scenario.uncontrolledSurfaces=Array.from({length:128},(_,i)=>String(i).padStart(3,'0')+'x'.repeat(251)+'é');
    scenario.createFixture=async context=>{
      const fixture=await source.createFixture(context);
      return {...fixture,async invoke(inv,operation){
        const result=await fixture.invoke(inv,operation);
        if(inv.actorId!==scenario.worlds.protectedActorId)return result;
        return {...result,data:context.world.id===scenario.worlds.variant.id?'inert-variant-value':'inert-base-value'};
      }};
    };
    return scenario;
  });
  for(const maxReportBytes of [262144,524288]){
    const report=await runIsolationSuite(suite,{seed:1,limits:{maxSchedules:1,maxReportBytes,lateObservationMs:0}});
    const json=JSON.stringify(report);
    validateIsolationReport(report);
    assert.ok(Buffer.byteLength(json)<=maxReportBytes);
    assert.equal(report.verdict,maxReportBytes===262144?'inconclusive':'violation');
    assert.equal(report.completed,false);
    const finding=report.findings.find(f=>f.code==='PRIVATE_DATA_INFLUENCE');
    if(maxReportBytes===262144)assert.equal(report.summary.trials,0);
    else assert.ok(finding?.evidenceIds.length);
    assert.ok(report.findings.every(f=>f.evidenceIds.every(id=>report.details.evidence.some(e=>e.id===id))));
    assert.doesNotMatch(json,/inert-(variant|base)-value/);
    assert.deepEqual(report.details.coverage.map(c=>c.scenarioId),suite.scenarios.map(s=>s.id));
    let summaries=0;
    for(const [i,c] of report.details.coverage.entries()){
      assert.ok(c.missingEvidence.includes('Uncontrolled surfaces remain outside this result.'));
      if(c.uncontrolledSurfaces.length)assert.deepEqual(c.uncontrolledSurfaces,suite.scenarios[i].uncontrolledSurfaces);
      else{
        summaries++;
        assert.ok(c.missingEvidence.includes('Omitted 128 declared uncontrolled surface names to fit the report byte limit.'));
      }
    }
    if(maxReportBytes===262144){
      assert.ok(summaries>0 && summaries<10);
      assert.equal(report.details.truncated,true);
      assert.ok(report.details.coverage.some(c=>c.completedSchedules===0 && !c.initialStateVerified && !c.drainVerified));
    }else assert.equal(summaries,0);
  }
});
