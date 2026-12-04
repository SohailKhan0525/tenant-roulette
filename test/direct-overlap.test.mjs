import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runIsolationSuite} from '../dist/index.js';
import makeSuite from '../examples/direct-overlap.mjs';

const saves = ['first-save', 'second-save'];
function bothParked(tape) {
  const firstRelease = tape.find(step => step.release.label === 'before-own-save');
  return saves.every(id => firstRelease?.enabled.some(gate =>
    gate.operationId === id && gate.label === 'before-own-save' && gate.occurrence === 1));
}

test('the healthy direct subject and control park both own saves before either receiver write', async () => {
  const suite = makeSuite();
  const [s] = suite.scenarios;
  assert.equal(s.createFixture, suite.calibrations[0].createFixture);
  const signal = new AbortController().signal;
  const receipts = [], ingress = [], parked = [];
  const fixture = s.createFixture({world: s.worlds.baseline, signal,
    observations: {recordEffect(_ticket, receipt) { receipts.push(receipt); }}});
  try {
    const initial = await fixture.readInitialState();
    const calls = s.operations.slice(0, 2).map(op => fixture.invoke({...op, operationId: op.id},
      {signal, ticket: {}, checkpoint: label => new Promise(resolve => parked.push({label, resolve})),
        recordIngress: authority => ingress.push(authority)}));
    assert.deepEqual(parked.map(p => p.label), ['before-own-save', 'before-own-save']);
    assert.deepEqual(ingress.map(a => [a.principal, a.provenance.surface]),
      saves.map(() => [s.actors[0].principal, 'ingress:memory']));
    assert.equal(receipts.length, 0);
    assert.deepEqual(await fixture.readInitialState(), initial);
    parked.forEach(p => p.resolve());
    assert.deepEqual(await Promise.all(calls), saves.map(() => ({kind: 'allowed', code: 'OK', data: 'fixed'})));
    assert.deepEqual(receipts.map(r => [r.receiverBinding, r.stage]),
      saves.flatMap(id => [[id, 'attempted'], [id, 'committed']]));
    const {finalState, seals} = await fixture.drain(signal);
    assert.deepEqual(seals, [{sinkId: 'store', throughReceiverSequence: 4}]);
    assert.deepEqual(finalState.sinkState.store.records, initial.sinkState.store.records.map(row =>
      row.key === 'a' ? {...row, data: 'fixed'} : row));
  } finally { await fixture.dispose(); }

  const options = {seed: 3, limits: {maxSchedules: 3, lateObservationMs: 0}};
  async function verify(expectedOverlap) {
    const report = await runIsolationSuite(suite, options);
    const trials = report.details.trials.filter(t => t.scenarioId === s.id);
    assert.equal(trials.length, 10);
    for (const t of trials) {
      assert.equal(t.verdict, 'no-violation-observed');
      assert.equal(t.operationsSettled, 3);
      assert.equal(t.receiptsObserved, 6);
      assert.equal(bothParked(t.decisionTape), expectedOverlap && (t.role === 'control' || t.scheduleId === 'schedule-2'));
    }
    assert.equal(report.details.calibration[0].status, 'passed');
    assert.equal(report.verdict, 'inconclusive');
  }
  await verify(true);
  const create = s.createFixture;
  // Keep real ingress, writes and receipts. Omit only the scheduler rendezvous.
  s.createFixture = suite.calibrations[0].createFixture = ctx => {
    const f = create(ctx);
    return {...f, invoke: (inv, op) => f.invoke(inv, {...op, checkpoint: async () => {}})};
  };
  await verify(false);
});
