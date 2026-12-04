import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const fromRoot = path => import(pathToFileURL(resolve(path)));
const {makeIsolatedTrialRunner} = await fromRoot('dist/isolated-trial.js');
const {describeSetup,describeTrial} = await fromRoot('dist/trial-executor.js');
const {resolveLimits} = await fromRoot('dist/limits.js');
for (const file of ['examples/local-suite.mjs','fixtures/sqlite-notes/suite.mjs']) {
  const suite = (await fromRoot(file)).default();
  const scenario = suite.scenarios[0], operationIds = scenario.operations.map(o=>o.id);
  const request = {scenarioId:scenario.id,operationIds,world:'baseline',
    definitionDigest:describeTrial(suite,scenario.id,operationIds).definitionDigest,
    limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'sequential',seed:1}};
  const on = {...request,expectedSetup:describeSetup(scenario,scenario.worlds.baseline)};
  const run = makeIsolatedTrialRunner(resolve(file),1);
  const samples = [];
  for (let i=-6; i<40; i++) {
    const pair = {};
    let previous;
    for (const arm of i%2 ? ['on','off'] : ['off','on']) {
      const signal = new AbortController().signal;
      const start = performance.now();
      const result = await run(arm==='on'?on:request,signal);
      pair[arm] = performance.now()-start;
      assert.equal(result.status,'no-violation-observed');
      assert.equal(result.settled,2); assert.equal(result.events.length,4);
      if(previous) assert.deepEqual(result,previous);
      previous = result;
    }
    if(i>=0) samples.push(pair);
  }
  console.log(JSON.stringify({file,samples}));
}
