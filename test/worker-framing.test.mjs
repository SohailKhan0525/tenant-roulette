import assert from 'node:assert/strict';
import test from 'node:test';
import {workerFraming,WorkerFrameLimit} from '../dist/worker-framing.js';

test('internal framing preserves byte-identical records for every two-chunk split',()=>{
  const wire=Buffer.from('{"status":"waiting ☃"}\n{"status":"done ✓"}\n');
  for(let i=0;i<=wire.length;i++){
    const frames=[];
    const reader=workerFraming(64,100,2,frame=>frames.push(Buffer.from(frame).toString()));
    reader.push(wire.subarray(0,i));reader.push(wire.subarray(i));
    assert.equal(reader.incomplete,false);
    assert.deepEqual(frames,['{"status":"waiting ☃"}','{"status":"done ✓"}']);
  }
});

test('framing caps incomplete records before a delimiter and counts aggregate bytes and records',()=>{
  const noop=()=>{};
  const a=workerFraming(4,16,2,noop);
  a.push(Buffer.from('12'));a.push(Buffer.from('34'));
  assert.equal(a.incomplete,true);
  assert.throws(()=>a.push(Buffer.from('5')),WorkerFrameLimit);
  const b=workerFraming(4,6,2,noop);
  b.push(Buffer.from('ab\n'));b.push(Buffer.from('cd\n'));
  assert.equal(b.incomplete,false);
  assert.throws(()=>b.push(Buffer.from('x')),WorkerFrameLimit);
  const c=workerFraming(4,16,2,noop);
  assert.throws(()=>c.push(Buffer.from('a\nb\nc\n')),WorkerFrameLimit);
});
