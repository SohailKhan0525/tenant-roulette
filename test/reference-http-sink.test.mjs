import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createControlledHttpFixtureState } from '../dist/reference-http-sink.js';

const a = Object.freeze({ subject: 'alpha', tenant: 'test-a' });
const b = Object.freeze({ subject: 'beta', tenant: 'test-b' });
const adapter = { id: 'owned-local-http', version: '1', sourceDigest: '0'.repeat(64) };
const sinkId = 'records';
const requestA = { action: 'write', recordKey: 'row-a', receiverBinding: 'binding-a', principal: a, data: 'changed-a' };
const requestB = { action: 'read', recordKey: 'row-b', receiverBinding: 'binding-b', principal: b };

async function makeFixture(t) {
  const effects = [];
  const signal = AbortSignal.timeout(5_000);
  const operations = ['alpha', 'beta'].map(() => ({
    ticket: Object.freeze({}),
    signal,
    checkpoint: async () => {},
    recordIngress() { assert.fail('sink must not claim application ingress'); },
  }));
  const actualRecords = [
    { key: 'row-a', owner: { kind: 'actor', actorId: 'a' }, data: 'actual-a' },
    { key: 'row-b', owner: { kind: 'actor', actorId: 'b' }, data: 'actual-b' },
  ];
  const sink = await createControlledHttpFixtureState({
    context: {
      signal,
      world: {
        id: 'first',
        publicData: null,
        privateData: { a: 'not inspector input a', b: 'not inspector input b' },
        initialSinkState: { [sinkId]: { records: actualRecords, pendingWork: 0, committedEffectIds: [] } },
      },
      observations: {
        recordEffect: (ticket, event) => effects.push({ ticket, event }),
        recordUnattributed() { assert.fail('all legitimate test operations are attributed'); },
      },
    },
    sinkId,
    adapter,
    actorRecordKeys: { a: 'row-a', b: 'row-b' },
    principals: { a, b },
  });
  t.after(() => sink.state.dispose());
  return { sink, effects, operations, signal };
}

test('HTTP receiver records its actual business credentials, ticket, and independent row state', async t => {
  const { sink, effects, operations: [left, right], signal } = await makeFixture(t);
  const initial = await sink.state.readInitialState();
  assert.equal(initial.privateData.a, 'actual-a');
  assert.equal(initial.privateData.b, 'actual-b');
  assert.equal(initial.receiptWatermarks[sinkId], 0);
  const [write, read] = await Promise.all([sink.access(requestA, left), sink.access(requestB, right)]);
  assert.deepEqual(write, { kind: 'allowed', code: '200', data: 'changed-a' });
  assert.deepEqual(read, { kind: 'allowed', code: '200', data: 'actual-b' });
  assert.deepEqual(effects.map(({ event }) => event.receiverSequence), [1, 2, 3, 4]);
  for (const [request, context, actor] of [[requestA, left, 'a'], [requestB, right, 'b']]) {
    const pair = effects.filter(({ event }) => event.receiverBinding === request.receiverBinding);
    assert.deepEqual(pair.map(({ event }) => event.stage), ['attempted', 'committed']);
    for (const { ticket, event } of pair) {
      assert.equal(ticket, context.ticket);
      assert.deepEqual(event.authority.principal, request.principal);
      assert.deepEqual(event.targetOwner, { kind: 'actor', actorId: actor });
      assert.equal(event.logicalOccurrence, 1);
      assert.equal(event.provenance.source, 'receiver');
    }
  }
  const drained = await sink.state.drain(signal);
  assert.equal(drained.pendingWork, 0);
  assert.deepEqual(drained.seals, [{ sinkId, throughReceiverSequence: 4 }]);
  assert.equal(drained.finalState.privateData.a, 'changed-a');
  assert.equal(drained.finalState.privateData.b, 'actual-b');
  assert.equal(drained.finalState.receiptWatermarks[sinkId], 4);
  assert.deepEqual(drained.finalState.sinkState[sinkId].committedEffectIds,
    effects.filter(({ event }) => event.stage === 'committed').map(({ event }) => event.effectId));
});

test('an accepted deferred write is included in the eventual receiver seal', async t => {
  const { sink, effects, operations: [context], signal } = await makeFixture(t);
  await sink.defer(requestA, 20, context);
  const drained = await sink.state.drain(signal);
  assert.equal(drained.pendingWork, 0);
  assert.equal(drained.finalState.privateData.a, 'changed-a');
  assert.equal(drained.seals[0].throughReceiverSequence, 2);
  assert.equal(effects[1].ticket, context.ticket);
});

test('unregistered identities are rejected without receipts and disposal closes the fixture', async t => {
  const { sink, effects, operations: [context] } = await makeFixture(t);
  await assert.rejects(sink.access({ ...requestA, principal: { subject: 'unknown', tenant: 'unknown' } }, context),
    /Invalid synthetic HTTP receiver request/);
  assert.deepEqual(effects, []);
  await sink.state.dispose();
  await sink.state.dispose();
  await assert.rejects(sink.access(requestA, context), /Invalid synthetic HTTP receiver request/);
});
