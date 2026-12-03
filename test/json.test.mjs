import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalJson,
  cloneJson,
  equalJson,
  inspectJson,
  parseJsonPointer,
  projectJson,
} from '../dist/json.js';

test('stable comparison, null-prototype records, and detached frozen clones', () => {
  const source = { z: [1, -0], a: { b: true } };
  const result = cloneJson(source);
  source.z[0] = 4;
  source.a.b = false;
  assert.deepEqual(result, { z: [1, 0], a: { b: true } });
  assert.equal(Object.is(result.z[1], -0), false);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.z), true);
  assert.equal(Object.isFrozen(result.a), true);
  assert.equal(equalJson({ b: 1, a: [2, 3] }, { a: [2, 3], b: 1 }), true);
  assert.equal(equalJson([2, 3], [3, 2]), false);
  assert.equal(canonicalJson(Object.assign(Object.create(null), { 2: 1, 10: 2 })), '{"10":2,"2":1}');
});

test('rejects values outside JSON without executing application lookups', () => {
  let accessed = false;
  const getter = {
    get x() {
      accessed = true;
      return 1;
    },
  };
  const proxy = new Proxy({}, {
    ownKeys() {
      accessed = true;
      return [];
    },
  });
  const cycle = {};
  cycle.me = cycle;
  const wrapped = [1];
  wrapped.extra = 2;
  for (const value of [
    undefined, Infinity, NaN, 1n, new Date(), new Uint8Array(1),
    getter, proxy, cycle, [1, , 3], wrapped, [undefined],
    JSON.parse('{"__proto__":1}'), { constructor: null }, { prototype: null },
    { [Symbol('not JSON')]: true },
    Object.defineProperty({}, 'hidden', { value: 1 }),
  ]) {
    assert.throws(() => cloneJson(value), { code: 'INVALID_SUITE' });
  }
  assert.equal(accessed, false);
  const shared = Object.freeze({ a: true });
  assert.deepEqual(cloneJson([shared, shared]), [{ a: true }, { a: true }]);
});

test('checks encoded bytes, keys as nodes, string cap and depth', () => {
  const inspected = inspectJson({ '😀': ['\n', 2] });
  assert.equal(inspected.nodes, 5);
  assert.equal(inspected.bytes, Buffer.byteLength(inspected.canonical));
  assert.throws(() => cloneJson({ x: 1 }, { maxNodes: 2 }), { code: 'SCHEMA_LIMIT' });
  assert.throws(() => cloneJson('😀', { maxStringBytes: 3 }), { code: 'SCHEMA_LIMIT' });
  assert.throws(() => cloneJson('\n', { maxBytes: 3 }), { code: 'SCHEMA_LIMIT' });
  assert.throws(() => cloneJson([[[1]]], { maxDepth: 2 }), { code: 'SCHEMA_LIMIT' });
  assert.throws(() => cloneJson(null, { maxDepth: 33 }), { code: 'SCHEMA_LIMIT' });
});

test('RFC 6901 distinguishes null, empty keys, missing values and malformed pointers', () => {
  const source = { '': 'empty key', '~1': 'literal', 'a/b': [null, { 0: 'zero' }] };
  assert.deepEqual(projectJson(source, ''), { found: true, value: source });
  assert.deepEqual(projectJson(source, '/'), { found: true, value: 'empty key' });
  assert.deepEqual(projectJson(source, '/a~1b/0'), { found: true, value: null });
  assert.deepEqual(projectJson(source, '/a~1b/1/0'), { found: true, value: 'zero' });
  assert.deepEqual(projectJson(source, '/~01'), { found: true, value: 'literal' });
  assert.deepEqual(projectJson(source, '/a~1b/01'), { found: false });
  assert.deepEqual(projectJson(source, '/a~1b/-'), { found: false });
  assert.deepEqual(projectJson(source, '/a~1b/length'), { found: false });
  assert.deepEqual(projectJson(source, '/constructor'), { found: false });
  assert.deepEqual(parseJsonPointer('/~0/~1/'), ['~', '/', '']);
  assert.throws(() => parseJsonPointer('/~2'), { code: 'INVALID_SUITE' });
  assert.throws(() => parseJsonPointer('#/a'), { code: 'INVALID_SUITE' });
});
