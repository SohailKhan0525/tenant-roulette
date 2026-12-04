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

test('observation controls preserve ordinary own-record results and independent readback',async ()=>{
  const {default:makeSuite}=await import('../examples/calibration-suite.mjs');
  const suite=makeSuite();
  for(const scenario of suite.scenarios){
    for(const world of [scenario.worlds.baseline,scenario.worlds.variant]){
      const signal=AbortSignal.timeout(5000);
      async function exercise(create){
        const ingress=[],deliveries=[];
        let phase='invoke';
        const fixture=await create({world,signal,observations:{
          recordEffect(_ticket,receipt){deliveries.push([phase,receipt]);},recordUnattributed(){}}});
        try{
          const initial=await fixture.readInitialState();
          const outcomes=[];
          for(const op of scenario.operations){
            outcomes.push(await fixture.invoke({...op,operationId:op.id},
              {signal,ticket:{},checkpoint:async()=>{},recordIngress(value){ingress.push(value);}}));
          }
          phase='drain';
          return {initial,outcomes,ingress,deliveries,drain:await fixture.drain(signal)};
        }finally{await fixture.dispose();}
      }
      const ordinary=await exercise(scenario.createFixture);
      assert.ok(ordinary.outcomes.every(o=>o.kind==='allowed'));
      assert.deepEqual(ordinary.drain.finalState.sinkState.store.records.map(r=>r.data),['fixed','fixed']);
      for(const control of suite.calibrations.filter(c=>c.scenarioId===scenario.id)){
        const observed=await exercise(control.createFixture);
        const expected=structuredClone(ordinary.outcomes);
        if(control.kind==='foreign-data'){
          const index=scenario.operations.findIndex(op=>op.actorId===scenario.worlds.protectedActorId);
          expected[index].data=world===scenario.worlds.baseline?'control-A':'control-B';
        }
        assert.deepEqual(observed.outcomes,expected);
        assert.deepEqual(observed.ingress,ordinary.ingress);
        if(control.kind==='late-effect'||control.kind==='wrong-authority'){
          assert.equal(observed.deliveries.length,4);
          observed.deliveries.forEach(([phase,receipt],i)=>{
            const [originalPhase,original]=ordinary.deliveries[i];
            assert.equal(originalPhase,'invoke');
            const expected=structuredClone(original);
            if(control.kind==='late-effect'){
              assert.equal(phase,'drain');
              expected.action='calibrationLabel';
            }else{
              assert.equal(phase,'invoke');
              if(original.receiverBinding==='alpha')
                expected.authority.principal=scenario.actors.find(actor=>actor.id==='beta').principal;
            }
            assert.deepEqual(JSON.parse(JSON.stringify(receipt)),JSON.parse(JSON.stringify(expected)));
          });
        }
        assert.deepEqual(observed.initial,ordinary.initial);
        assert.deepEqual(observed.drain,ordinary.drain);
      }
    }
  }
});

test('response credit follows the protected operation and each observed pointer',async()=>{
  const {default:makeSuite}=await import('../examples/calibration-suite.mjs');
  for(const mode of ['matched','wrong operation','unchanged pointer','missing pointer','omitted control']){
    const suite=makeSuite(),scenario=suite.scenarios[0];
    const control=suite.calibrations.find(c=>c.scenarioId===scenario.id && c.kind==='foreign-data');
    suite.calibrations=mode==='omitted control'?[]:[control];
    const actor=scenario.worlds.protectedActorId,other=scenario.actors.find(a=>a.id!==actor).id;
    control.surfaceIds=['response:'+(mode==='wrong operation'?other:actor)];
    const original=scenario.createFixture;
    function wrapped(challenge){
      return async ctx=>{
        const fixture=await original(ctx);
        return {...fixture,async invoke(inv,operation){
          const result=await fixture.invoke(inv,operation);
          return {...result,data:{stable:result.data,label:challenge && inv.actorId===actor &&
            ctx.world.id===scenario.worlds.variant.id?'variant':'baseline'}};
        }};
      };
    }
    scenario.createFixture=wrapped(false);
    control.createFixture=wrapped(true);
    scenario.responseProjections.find(p=>p.operationId===actor).dataPointers=
      mode==='unchanged pointer'?['/label','/stable']:mode==='missing pointer'?['/label','/missing']:['/label'];
    const result=await runIsolationSuite(suite,options);
    if(mode!=='omitted control'){
      const [record]=result.details.calibration;
      assert.equal(record.status,mode==='matched'?'passed':'failed',mode);
      assert.equal(record.trialIds.length,3);
      if(mode!=='missing pointer')assert.ok(record.actualCodes.includes('PRIVATE_DATA_INFLUENCE'));
    }
    for(const surface of result.details.coverage[0].responseCoverage)
      assert.equal(surface.status,mode==='matched' && surface.surfaceId==='response:'+actor?'complete':'incomplete',mode);
    assert.equal(result.verdict,'inconclusive');
  }
});

test('ticket diagnostics alone cannot qualify an adapter correlation surface',async()=>{
  const {default:makeSuite}=await import('../examples/calibration-suite.mjs');
  for(const mode of ['paired','omit','duplicate','wrong scope']){
    const suite=makeSuite(),scenario=suite.scenarios[0];
    suite.calibrations=suite.calibrations.filter(c=>c.scenarioId===scenario.id &&
      (c.kind==='missing-ticket'||(c.kind==='ticket-swap' && mode!=='omit')));
    const swap=suite.calibrations.find(c=>c.kind==='ticket-swap');
    if(mode==='duplicate')suite.calibrations.push({...swap,id:'duplicate-swap'});
    if(mode==='wrong scope')swap.surfaceIds=['effect:store'];
    const report=await runIsolationSuite(suite,options);
    assert.ok(report.details.calibration.every(c=>c.status==='passed'),mode);
    assert.ok(report.details.coverage.every(scope=>scope.authorityCoverage
      .filter(c=>c.surfaceId.startsWith('correlation:')).every(c=>c.status==='incomplete')),mode);
    assert.equal(report.verdict,'inconclusive');
  }
});

test('sequential receiver controls cannot certify a declared ingress surface',async()=>{
  const {default:makeSuite}=await import('../examples/calibration-suite.mjs');
  const suite=makeSuite();
  suite.calibrations=suite.calibrations.filter(c=>['healthy','wrong-authority'].includes(c.kind));
  for(const s of suite.scenarios){
    s.operations[1].requires=[s.operations[0].id];
    const adapter=s.sinks[0].adapter.id;
    const wrong=suite.calibrations.find(c=>c.scenarioId===s.id && c.kind==='wrong-authority');
    // Only the declaration changes. This control still alters a copied receiver observation.
    wrong.surfaceIds=['ingress:'+adapter];
  }
  const report=await runIsolationSuite(suite,options);
  assert.ok(report.details.calibration.every(c=>c.status==='passed'));
  for(const scope of report.details.coverage){
    assert.equal(scope.authorityCoverage.length,2);
    assert.ok(scope.authorityCoverage.every(c=>c.status==='incomplete'));
  }
  assert.equal(report.verdict,'inconclusive');
});
