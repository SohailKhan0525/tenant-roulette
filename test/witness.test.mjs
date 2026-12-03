import assert from 'node:assert/strict';
import test from 'node:test';
import { defaults } from '../dist/limits.js';
import { runSchedule } from '../dist/scheduler.js';
import {
  DEFAULT_REPLAY_SEMANTICS, digestJson, digestReplayPlan, parseReplayWitness,
} from '../dist/witness.js';

const gate = (operationId, label = '$dispatch', occurrence = 0) => ({ operationId, label, occurrence });
function witness() {
  const a = gate('A');
  const aPause = gate('A', 'load', 1);
  const b = gate('B');
  return {
    id: 'witness-1', runId: '00000000-1234-4321-8765-000000000000',
    schemaVersion: 1, profile: 'node-cooperative-isolation-v1',
    suiteId: 'suite-1', suiteVersion: '1.0.0', sourceDigest: 'a'.repeat(64), planDigest: 'b'.repeat(64),
    reducedPlanDigest: 'b'.repeat(64), adapterDigests: { direct: 'c'.repeat(64) },
    scenarioId: 'paired', operationIds: ['A', 'B'],
    decisions: [
      { release: a, enabled: [a, b] },
      { release: b, enabled: [aPause, b] },
      { release: aPause, enabled: [aPause] },
    ],
    targetFindingCode: 'PRIVATE_DATA_INFLUENCE',
    targetSignature: {
      code: 'PRIVATE_DATA_INFLUENCE', scenarioId: 'paired', operationId: 'A',
      sinkId: null, ruleId: null, surfaceId: 'response:A', projectionPointer: '/example',
      expectedActorId: 'One', observedActorId: null,
    },
    semantics: { ...DEFAULT_REPLAY_SEMANTICS }, originalLimits: { ...defaults },
    runtime: { node: '24.22.3', platform: 'linux', arch: 'x64' },
    seed: 4294967295, minimality: 'not-established',
  };
}

test('parses data-only witnesses and detaches/freeze nested fields', () => {
  const source = witness();
  const r = parseReplayWitness(JSON.stringify(source));
  assert.deepEqual(r, source);
  assert.ok(Object.isFrozen(r));
  assert.ok(Object.isFrozen(r.originalLimits));
  assert.ok(Object.isFrozen(r.decisions[0].enabled[1]));
  const detached = parseReplayWitness(source);
  source.decisions[0].enabled[1].operationId = 'Changed';
  assert.equal(detached.decisions[0].enabled[1].operationId, 'B');
});

test('rejects executable selectors, duplicate JSON members, getter and invalid metadata', () => {
  const input = JSON.stringify(witness());
  for (const invalid of [
    { ...witness(), suite: './run.js' },
    { ...witness(), runtime: { node: '24.22.3', platform: 'linux', arch: 'x64', command: 'unused' } },
    { ...witness(), targetSignature: { ...witness().targetSignature, operationId: 'C' } },
    { ...witness(), targetSignature: { ...witness().targetSignature, code: 'OBSERVER_GAP' } },
    { ...witness(), sourceDigest: 'B'.repeat(64) },
    { ...witness(), originalLimits: { ...defaults, lateObservationMs: 0 } },
    { ...witness(), originalLimits: { ...defaults, maxTrials: 5_001 } },
    { ...witness(), operationIds: ['A', 'A'] },
    { ...witness(), seed: -1 },
    input.replace('"schemaVersion":1', '"schemaVersion":2,"schemaVersion":1'),
    input.replace('"seed":4294967295', '"seed":1,"se\\u0065d":4294967295'),
    '\ufeff' + input,
  ]) assert.throws(() => parseReplayWitness(invalid), { code: 'INVALID_WITNESS' });
  assert.throws(() => parseReplayWitness(input, { maxBytes: 10 }), { code: 'INVALID_WITNESS' });
  let getterExecuted = false;
  assert.throws(() => parseReplayWitness({ ...witness(), get unexpected() {
    getterExecuted = true;
    return 'unused';
  } }), { code: 'INVALID_WITNESS' });
  assert.equal(getterExecuted, false);
});

test('rejects unsorted, missing, vanished and inconsistent cooperative gates', () => {
  const a = gate('A');
  const b = gate('B');
  const a2 = gate('A', 'two', 2);
  const cases = [
    [{ release: a, enabled: [b, a] }, { release: b, enabled: [b] }],
    [{ release: a, enabled: [a, b] }, { release: b, enabled: [a, b] }],
    [{ release: a, enabled: [a] }, { release: a2, enabled: [a2] }, { release: b, enabled: [b] }],
    [{ release: a, enabled: [a, b] }, { release: a, enabled: [a] }, { release: b, enabled: [b] }],
    [{ release: a, enabled: [a, b] }, { release: a2, enabled: [a2] }, { release: b, enabled: [b] }],
    [{ release: a, enabled: [a, b] }, { release: gate('A', 'one', 1), enabled: [gate('A', 'one', 1), gate('A', 'two', 1), b] }],
    [{ release: gate('A', 'one', 1), enabled: [a, gate('A', 'one', 1), b] }, { release: b, enabled: [b] }],
  ];
  for (const decisions of cases) {
    assert.throws(() => parseReplayWitness({ ...witness(), decisions }), { code: 'INVALID_WITNESS' });
  }
});

test('real scheduler tapes survive witness validation across seeded interleavings', async () => {
  const operations = [
    { id: 'A', requires: [], async invoke(checkpoint) {
      await Promise.all([checkpoint('zeta'), checkpoint('alpha')]);
      await checkpoint('zeta');
    } },
    { id: 'B', requires: [], async invoke(checkpoint) { await checkpoint('load'); } },
  ];
  for (const seed of [0, 1, 8, 123, 0xffffffff]) {
    const result = await runSchedule(operations, { strategy: 'seeded', seed });
    assert.equal(result.status, 'complete');
    const saved = parseReplayWitness({ ...witness(), decisions: result.decisions, seed });
    const replay = await runSchedule(operations, { replay: saved.decisions });
    assert.equal(replay.status, 'complete');
    assert.deepEqual(replay.decisions, saved.decisions);
  }
});

test('plan identities bind worlds, projection order and replay semantics, not executable closures', () => {
  const actor = { id: 'One', principal: { subject: 'One', tenant: 'One' } };
  const a = { id: 'A', actorId: 'One', action: 'read', input: null, requires: [], bindingKey: 'a',
    expectedOutcome: { kind: 'allowed', code: 'ok', requiredDataPointers: [] }, effectRules: [] };
  const b = { ...a, id: 'B', bindingKey: 'b', requires: ['A'] };
  const world = { id: 'base', publicData: null, privateData: { One: 1, Two: 2 }, initialSinkState: {} };
  const linked = {
    id: 'paired', actors: [actor, { id: 'Two', principal: { subject: 'Two', tenant: 'Two' } }],
    worlds: { id: 'pair', protectedActorId: 'One', changedActorIds: ['Two'], baseline: world,
      variant: { ...world, id: 'variant', privateData: { One: 1, Two: 3 } } },
    operations: [a, b], responseProjections: [{ operationId: 'B', dataPointers: [] }], sinks: [],
    uncontrolledSurfaces: [], createFixture() { throw new Error('must not run'); },
  };
  const { createFixture: _, ...data } = linked;
  const full = digestReplayPlan(linked);
  assert.equal(full, digestJson({ ...data, semantics: DEFAULT_REPLAY_SEMANTICS }));
  assert.equal(full, digestReplayPlan(linked, ['A', 'B']));
  assert.notEqual(full, digestReplayPlan(linked, ['A']));
  assert.notEqual(full, digestReplayPlan(linked, undefined, { ...DEFAULT_REPLAY_SEMANTICS, lateObservationMs: 0 }));
  assert.throws(() => digestReplayPlan(linked, ['B']), { code: 'REPLAY_MISMATCH' });
  assert.throws(() => digestReplayPlan(linked, ['B', 'A']), { code: 'REPLAY_MISMATCH' });
});
