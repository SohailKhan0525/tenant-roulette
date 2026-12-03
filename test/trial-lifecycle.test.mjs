import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureSuite} from '../fixtures/memory-suite.mjs';
import {resolveLimits} from '../dist/limits.js';
import {runTrial} from '../dist/trial.js';

test('an aborted acquisition signals cancellation and disposes a late fixture exactly once', async () => {
  const scenario=fixtureSuite().scenarios[0];
  const controller=new AbortController();
  const ready=Promise.withResolvers();
  const complete=Promise.withResolvers();
  const cleaned=Promise.withResolvers();
  let disposals=0;
  let operations=0;
  let factorySignal;
  scenario.createFixture=({signal})=>{
    factorySignal=signal;
    ready.resolve();
    return complete.promise;
  };
  const work=runTrial(scenario,scenario.worlds.baseline,resolveLimits({lateObservationMs:0}),
    controller.signal,{strategy:'sequential',seed:1});
  await ready.promise;
  controller.abort();
  const result=await work;
  assert.equal(result.status,'cancelled');
  assert.equal(result.dispose,'not-run');
  assert.equal(factorySignal.aborted,true);
  complete.resolve({
    readInitialState(){operations++;},
    invoke(){operations++;},
    drain(){operations++;},
    dispose(){disposals++;cleaned.resolve();},
  });
  await cleaned.promise;
  assert.equal(disposals,1);
  assert.equal(operations,0);
  assert.equal(result.dispose,'not-run');
});
