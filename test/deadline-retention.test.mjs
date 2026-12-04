import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {runIsolationSuite} from '../dist/index.js';
import {createDeadline} from '../dist/deadline.js';
import calibrationSuite from '../examples/calibration-suite.mjs';

test('an owned deadline expires with TimeoutError unless released', async () => {
  const expiry=createDeadline(5);
  const released=createDeadline(5);
  released.dispose();
  await delay(30);
  assert.equal(expiry.signal.reason?.name,'TimeoutError');
  assert.equal(released.signal.aborted,false);
  expiry.dispose();
  released.dispose();
});

test('completed loopback suite releases its long-lived timeout resources', async () => {
  const pending = new Set();
  let observed = 0;
  const set = globalThis.setTimeout, clear = globalThis.clearTimeout;
  // Instrument the public scheduling calls used by our owned deadlines,
  // rather than depending on Node's private Timeout resource fields.
  globalThis.setTimeout = (fn, ms, ...args) => {
    const handle=set(fn,ms,...args);
    if(ms>=30_000){observed++;pending.add(handle);}
    return handle;
  };
  globalThis.clearTimeout = handle => {
    pending.delete(handle);
    clear(handle);
  };
  try {
    const suite = calibrationSuite();
    const report = await runIsolationSuite({...suite,calibrations:[],
      scenarios:suite.scenarios.filter(s => s.id.startsWith('http-'))},
      {seed:1,limits:{maxSchedules:1,lateObservationMs:0}});
    assert.equal(report.summary.observedOperations,12);
    assert.equal(report.summary.observedReceipts,24);
    assert.equal(observed,13,'expected a suite deadline and twelve request deadlines');
    assert.equal(pending.size,0,'suite and request deadlines must be released');
  } finally {
    for(const timer of pending)clear(timer);
    globalThis.setTimeout=set;
    globalThis.clearTimeout=clear;
  }
});
