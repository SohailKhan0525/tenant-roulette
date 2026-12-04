import assert from 'node:assert/strict';
import test from 'node:test';
import suite from '../examples/controller-loopback.mjs';
import {makeIsolatedTrialRunner, verifyEntry} from '../dist/isolated-trial.js';
import {resolveLimits} from '../dist/limits.js';
import {classify} from '../dist/observations.js';
import {allocateWrites, matchesIngressBaseline, reconcilesOwnedStore, takeListenerObservation} from '../dist/owned-loopback.js';
import {ownedEntry, verifyOwnedSource} from '../dist/owned-source.js';
import {describeSetup, describeTrial} from '../dist/trial-executor.js';

test('copied ingress disagreement withholds independent listener confirmation', async () => {
  const entry = await verifyEntry(ownedEntry);
  const identity = await verifyOwnedSource();
  const ids = ['alpha', 'beta'];
  const calibrationId = 'http-first-healthy';
  const {scenario, definitionDigest} = describeTrial(suite(), 'http-first', ids, calibrationId);
  const world = scenario.worlds.baseline;
  const adapter = scenario.sinks[0].adapter;
  const signal = AbortSignal.timeout(15000);
  const listener = await allocateWrites(scenario, world, signal, true);
  try {
    const run = makeIsolatedTrialRunner(entry.path, 3, identity.digest, listener.inspect,
      {id: listener.grant.attempt, entryDigest: entry.entryDigest, ownedWrite: listener.grant});
    const trial = await run({scenarioId: scenario.id, operationIds: ids, calibrationId,
      world: 'baseline', definitionDigest, expectedSetup: describeSetup(scenario, world),
      expectedAdapter: adapter, limits: resolveLimits({lateObservationMs: 0}),
      schedule: {strategy: 'seeded', seed: 3}}, signal);
    assert.equal(listener.qualify(trial).status, 'no-violation-observed');
    assert.equal(takeListenerObservation(trial), 'two-overlapping-own-writes');
    assert.deepEqual(trial.final.sinkState.store.records.map(r => [r.owner.actorId, r.data]),
      [['alpha', 'fixed'], ['beta', 'fixed']]);
    assert.equal(trial.events.length, 4);
    const before = listener.grant.initial;
    const after = {pendingWork: 0, finalState: trial.final, seals: trial.seals};
    const journal = trial.events.map(event => event.effect);
    assert.ok(reconcilesOwnedStore(scenario, before, after, journal));
    assert.equal(reconcilesOwnedStore(scenario, before, {...after, seals: []}, journal), false);
    assert.equal(reconcilesOwnedStore(scenario, before, after, journal.slice(1)), false);
    assert.equal(reconcilesOwnedStore(scenario, before, after, journal.toReversed()), false);

    // Separate owner-controlled comparator corpus. The marker never enters the listener.
    const marker = {key: 'test-marker', owner: {kind: 'actor', actorId: 'alpha'}, data: 'idle'};
    function readControlInventory(snapshot) {
      const read = structuredClone(snapshot);
      read.sinkState.store.records.push(structuredClone(marker));
      return read;
    }
    const controlBefore = readControlInventory(before);
    const readControl = () => ({...after, finalState: readControlInventory(trial.final)});
    assert.ok(reconcilesOwnedStore(scenario, controlBefore, readControl(), journal));
    marker.data = 'owner-calibration';
    assert.equal(reconcilesOwnedStore(scenario, controlBefore, readControl(), journal), false);
    assert.ok(reconcilesOwnedStore(scenario, before, after, journal));
    const original = trial.ingress;
    const [beta] = original.get('beta');
    const pair = trial.events.filter(event => event.op.id === 'beta').map(event => event.effect);
    assert.ok(matchesIngressBaseline(scenario, 'beta', beta, pair, adapter));
    assert.equal(matchesIngressBaseline(scenario, 'beta', beta, pair.slice(1), adapter), false);
    const changedCommit = {...pair[1], authority: {...pair[1].authority,
      principal: original.get('alpha')[0].principal}};
    assert.equal(matchesIngressBaseline(scenario, 'beta', beta, [pair[0], changedCommit], adapter), false);
    trial.ingress = new Map(original).set('beta', [{...beta, principal: original.get('alpha')[0].principal}]);
    const findings = classify(scenario, trial.events, trial.ingress, adapter.id);
    assert.ok(findings.some(f => f.code === 'DISPATCH_MISMATCH' && f.operationId === 'beta' && !f.violation));
    assert.ok(findings.every(f => !f.violation));
    // Even an unrelated diagnostic in the report cannot supply the missing listener match.
    trial.findings = [...trial.findings, {code: 'RECEIVER_BINDING_MISMATCH', violation: false}];
    const declined = listener.qualify(trial);
    assert.equal(declined.status, 'inconclusive');
    assert.ok(declined.findings.some(f => f.code === 'OBSERVER_GAP'));
    assert.equal(takeListenerObservation(trial), undefined);
    assert.equal(takeListenerObservation(declined), undefined);
  } finally {
    await listener.close();
  }
});
