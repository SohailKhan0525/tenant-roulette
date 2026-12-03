import test from 'node:test';
import assert from 'node:assert/strict';
import { runSchedule } from '../dist/scheduler.js';

const op = (id, invoke, requires = []) => ({ id, invoke, requires });

test('reversed control gates actual invocation and obeys prerequisites', async () => {
  const calls = [];
  const operations = [
    op('A', async checkpoint => {
      calls.push('A start'); await checkpoint('write'); calls.push('A end');
    }),
    op('B', async checkpoint => {
      calls.push('B start'); await checkpoint('write'); calls.push('B end');
    }),
    op('C', () => calls.push('C'), ['B']),
  ];
  const x = await runSchedule(operations, { strategy: 'reversed' });
  assert.equal(x.status, 'complete');
  assert.deepEqual(calls, ['B start', 'B end', 'C', 'A start', 'A end']);
  assert.deepEqual(x.decisions[0], {
    enabled: [
      { operationId: 'A', label: '$dispatch', occurrence: 0 },
      { operationId: 'B', label: '$dispatch', occurrence: 0 },
    ],
    release: { operationId: 'B', label: '$dispatch', occurrence: 0 },
  });
  calls.length = 0;
  const replay = await runSchedule(operations, { replay: x.decisions });
  assert.equal(replay.status, 'complete');
  assert.deepEqual(replay.decisions, x.decisions);
  assert.deepEqual(calls, ['B start', 'B end', 'C', 'A start', 'A end']);
});

test('replayed enabled set includes unchanged unchosen gates', async () => {
  const original = [
    op('A', async cp => { await cp('step'); }),
    op('B', () => undefined),
  ];
  const x = await runSchedule(original);
  assert.equal(x.status, 'complete');
  const tampered = x.decisions.map((entry, i) =>
    i === 0 ? { ...entry, enabled: [entry.release] } : entry);
  const calls = [];
  const y = await runSchedule(original.map(o => ({
    ...o, invoke: cp => { calls.push(o.id); return o.invoke(cp); },
  })), { replay: tampered });
  assert.equal(y.status, 'mismatch');
  assert.deepEqual(calls, []);
  const changed = [op('A', async cp => { await cp('elsewhere'); }), original[1]];
  assert.equal((await runSchedule(changed, { replay: x.decisions })).status, 'mismatch');
});

test('repeated labels get new occurrences across an invocation', async () => {
  const x = await runSchedule([op('A', async cp => {
    await cp('first'); await cp('second'); await cp('first');
  })]);
  assert.equal(x.status, 'complete');
  assert.deepEqual(x.decisions.map(d => [d.release.label, d.release.occurrence]), [
    ['$dispatch', 0], ['first', 1], ['second', 2], ['first', 3],
  ]);
});

test('seeded schedules can overlap real callback invocations and replay exactly', async () => {
  const calls = [];
  const ops = ['A', 'B'].map(id => op(id, async cp => {
    calls.push(id + '+'); await cp('one'); await cp('two'); calls.push(id + '-');
  }));
  let selected;
  for (const seed of [0, 1, 255, 999, 7777, 100000]) {
    calls.length = 0;
    const candidate = await runSchedule(ops, { strategy: 'seeded', seed });
    assert.equal(candidate.status, 'complete');
    if (calls[1]?.endsWith('+')) { selected = candidate; break; }
  }
  assert.ok(selected, 'none of the seeds overlapped invocations');
  const expected = calls.splice(0);
  const replay = await runSchedule(ops, { replay: selected.decisions });
  assert.equal(replay.status, 'complete');
  assert.deepEqual(calls, expected);
});

test('invalid graph and reserved checkpoint cannot silently pass', async () => {
  const bad = () => assert.fail('invalid graph executed');
  assert.equal((await runSchedule([op('A', bad, ['B']), op('B', bad, ['A'])])).status, 'invalid');
  assert.equal((await runSchedule([op('A', bad, ['B'])])).status, 'invalid');
  assert.equal((await runSchedule([op('A', cp => cp('$dispatch'))])).status, 'invalid');
});

test('budget, timeout, abort, and unawaited checkpoints report non-completion', async () => {
  const noop = () => {};
  assert.equal((await runSchedule([op('A', noop), op('B', noop)], { maxDecisions: 1 })).status, 'limit');
  assert.equal((await runSchedule([op('A', () => new Promise(noop))], { timeoutMs: 20 })).status, 'timeout');
  assert.equal((await runSchedule([op('A', cp => { void cp('orphan'); })])).status, 'mismatch');
  const control = new AbortController();
  const x = await runSchedule([op('A', cp => {
    const pending = cp('stop');
    control.abort();
    return pending;
  })], { signal: control.signal });
  assert.equal(x.status, 'cancelled');
  assert.equal(x.decisions.length, 1);
});

test('profile caps reject too many operations and stop at 64 checkpoints', async () => {
  const operations = Array.from({ length: 33 }, (_, i) => op('A' + i, () => assert.fail()));
  assert.equal((await runSchedule(operations)).status, 'invalid');
  assert.equal((await runSchedule([op('1id', () => assert.fail())])).status, 'invalid');
  const limited = await runSchedule([op('A', async cp => {
    for (let i = 0; i <= 64; i++) await cp('repeat');
  })]);
  assert.equal(limited.status, 'limit');
  assert.equal(limited.decisions.length, 65);
});
