import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defineIsolationSuite, validateStateSnapshot, equalInitialState,
} from '../dist/validation.js';

const adapter = { id: 'memory', version: '1.0.0', sourceDigest: 'a'.repeat(64) };
function world(id, a, b) {
  return { id, publicData: { mode: 'synthetic' }, privateData: { alpha: a, beta: b }, initialSinkState: {
    store: { records: [
      { key: 'two', owner: { kind: 'actor', actorId: 'beta' }, data: b },
      { key: 'one', owner: { kind: 'actor', actorId: 'alpha' }, data: a },
      { key: 'all', owner: { kind: 'shared', ruleId: 'shared' }, data: 42 },
    ], committedEffectIds: [], pendingWork: 0 },
  } };
}
function op(actorId, requires = []) {
  return { id: actorId, actorId, action: 'write', input: { sort: 0 }, requires, bindingKey: actorId,
    expectedOutcome: { kind: 'allowed', code: 'ok', requiredDataPointers: [''] },
    effectRules: [{ id: 'write', sinkId: 'store', action: 'write', allowedActorIds: [actorId],
      allowedOwners: [{ kind: 'actor', actorId }], attempted: { min: 1, max: 1 }, committed: { min: 1, max: 1 } }],
  };
}
function suite() {
  const createFixture = () => { assert.fail('validation must not run fixture'); };
  const sc = (id, a, b) => ({ id, actors: [
    { id: 'alpha', principal: { subject: 'a', tenant: 'one' } },
    { id: 'beta', principal: { subject: 'b', tenant: 'two' } },
  ], worlds: { id: 'pair', protectedActorId: a, changedActorIds: [b], baseline: world('base', 'a', 'b'),
    variant: b === 'beta' ? world('alt', 'a', 'b-new') : world('alt', 'a-new', 'b') },
  operations: [op('alpha'), op('beta')], sinks: [ { id: 'store', adapter: { ...adapter }, claims: ['attempts', 'commits', 'final-state'],
    visibleToActorIds: ['alpha','beta'], dataPointers: [''], sharedOwnerRuleIds: ['shared'], coverage: 'declared-boundary' } ],
  responseProjections: [{ operationId: 'alpha', dataPointers: [''] }, { operationId: 'beta', dataPointers: [''] }],
  uncontrolledSurfaces: [], createFixture });
  return { id: 'sample', version: '1.0.0', profile: 'node-cooperative-isolation-v1',
    scenarios: [sc('first','alpha','beta'), sc('second','beta','alpha')], calibrations: [], sourceFiles: ['test/sample.mjs'] };
}

test('freezes defensive copies, preserves execution handles and ignores record order for initial-state comparison', () => {
  const input = suite();
  const checked = defineIsolationSuite(input);
  const original = checked.scenarios[0].worlds.baseline;
  assert.equal(checked.scenarios[0].createFixture, input.scenarios[0].createFixture);
  assert.equal(defineIsolationSuite(checked), checked);
  input.scenarios[0].worlds.baseline.initialSinkState.store.records[1].data = 'mutated';
  assert.equal(original.initialSinkState.store.records.find(r => r.key === 'one').data, 'a');
  assert.ok(Object.isFrozen(original.initialSinkState.store.records[1]));
  const fresh = world('sample', 'a', 'b');
  const snapshot = validateStateSnapshot({ publicData: fresh.publicData, privateData: fresh.privateData,
    sinkState: fresh.initialSinkState, receiptWatermarks: { store: 0 }, provenance: [] });
  assert.equal(equalInitialState(snapshot, original), true);
  assert.equal(equalInitialState({ ...snapshot, receiptWatermarks: { store: 1 } }, original), false);
});

test('rejects malformed inputs before any fixture execution', () => {
  const variants = [
    s => { s.scenarios.pop(); },
    s => { s.scenarios[0].worlds.variant.publicData.mode = 'changed'; },
    s => { s.scenarios[0].worlds.variant.privateData.alpha = 'changed'; },
    s => { s.scenarios[0].worlds.variant.initialSinkState.store.records[1].data = 'changed'; },
    s => { s.scenarios[0].worlds.variant.initialSinkState.store.records[1].owner = {kind:'actor', actorId:'beta'}; },
    s => { s.scenarios[0].operations[0].requires.push('beta'); s.scenarios[0].operations[1].requires.push('alpha'); },
    s => { s.scenarios[0].operations[0].effectRules[0].allowedOwners = [{kind:'actor',actorId:'beta'}]; },
    s => { s.scenarios[0].operations[0].effectRules[0].attempted.min = 0; s.scenarios[0].operations[0].effectRules[0].committed.min = 0; },
    s => { s.scenarios[0].operations[0].effectRules.push({ ...s.scenarios[0].operations[0].effectRules[0], id: 'other' }); },
    s => { s.scenarios[0].responseProjections[0].dataPointers[0] = '/b~9'; },
    s => { s.sourceFiles = ['../.env']; },
    s => { Object.defineProperty(s.scenarios[0], 'createFixture', {enumerable: true, get: () => assert.fail('invoked getter')}); },
    s => { s.scenarios[0].worlds.variant = new Proxy({}, {getPrototypeOf() { assert.fail('proxy trap'); }}); },
  ];
  for (const mutate of variants) {
    const input = suite();
    mutate(input);
    assert.throws(() => defineIsolationSuite(input), {code:'INVALID_SUITE'});
  }
});

test('calibration expectations must predetermine appropriate signal and exact verdict', () => {
  const input = suite();
  const entry = { id: 'test', scenarioId: 'first', kind: 'unauthorized-effect', surfaceIds: ['effect:store'],
    createFixture: input.scenarios[0].createFixture,
    acceptableVerdicts: ['violation'], requiredFindingCodes: ['FORBIDDEN_EFFECT'] };
  input.calibrations = [entry];
  assert.equal(defineIsolationSuite(input).calibrations[0].kind, 'unauthorized-effect');
  for (const mutation of [
    {acceptableVerdicts: ['violation','inconclusive']},
    {requiredFindingCodes:['SCHEDULE_MISMATCH']},
    {requiredFindingCodes:['FORBIDDEN_EFFECT','FOREIGN_TARGET']},
    {surfaceIds:['effect:unregistered']},
  ]) {
    input.calibrations = [{...entry,...mutation}];
    assert.throws(() => defineIsolationSuite(input), {code:'INVALID_SUITE'});
  }
});
