import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLoopbackHttpFixture } from '../dist/node-http.js';

const identity = { id: 'loopback', version: '1', sourceDigest: '0'.repeat(64) };
const stateSnapshot = { publicData: null, privateData: {}, sinkState: {}, receiptWatermarks: {}, provenance: [] };
const op = { operationId: 'op', actorId: 'actor', action: 'read', input: null, bindingKey: 'operation-a' };
const header = 'x-tenant-roulette-local-correlation';
const ingress = {
  kind: 'known', principal: { subject: 'actor', tenant: 'local' },
  provenance: { adapterId: 'loopback', source: 'ingress-boundary', surface: 'ingress:loopback' },
};

const defaultRoute = () => ({
  method: 'GET', path: '/items?mode=synthetic', headers: { authorization: 'Synthetic A' }, body: null,
});

async function fixture(t, overrides = {}) {
  const observed = [];
  const context = {
    ticket: Object.freeze({}), signal: AbortSignal.timeout(5_000), recordIngress: x => observed.push(x),
    checkpoint: async () => {},
  };
  const state = {
    reference: stateSnapshot,
    readInitialState() { return this.reference; },
    drain() { return { pendingWork: 0, seals: [], finalState: this.reference }; },
    dispose() {},
  };
  const target = await createLoopbackHttpFixture({
    adapter: identity, state, route: defaultRoute, observeIngress: () => ingress,
    handler: (_, res) => { res.end('{"ok":true}'); },
    ...overrides,
  });
  t.after(() => target.dispose());
  return { target, context, state, observed };
}

test('loopback gives the actual request to both callbacks but not private correlation', async t => {
  const seen = [];
  const checkHeaders = request => {
    seen.push({
      remote: request.socket.remoteAddress, method: request.method, url: request.url,
      credential: request.headers.authorization,
      leaked: request.headers[header] !== undefined || request.headersDistinct[header] !== undefined ||
        request.rawHeaders.some((value, i) => i % 2 === 0 && value.toLowerCase() === header),
    });
  };
  const { target, context, observed } = await fixture(t, {
    observeIngress(request) { checkHeaders(request); return ingress; },
    handler(request, response, received) {
      checkHeaders(request);
      assert.equal(received.ticket, context.ticket);
      response.writeHead(201).end('{"ok":true}');
    },
  });
  assert.deepEqual(await target.readInitialState(), stateSnapshot);
  const result = await target.invoke(op, context);
  assert.equal(result.kind, 'allowed');
  assert.equal(result.code, '201');
  assert.equal(result.data.ok, true);
  assert.deepEqual(observed, [ingress]);
  assert.deepEqual(seen, Array(2).fill({
    remote: '127.0.0.1', method: 'GET', url: '/items?mode=synthetic',
    credential: 'Synthetic A', leaked: false,
  }));
  assert.deepEqual(await target.drain(context.signal), { pendingWork: 0, seals: [], finalState: stateSnapshot });
});

test('POST transports bounded JSON and normalizes an explicit denial', async t => {
  let body;
  const { target, context } = await fixture(t, {
    route: () => ({ ...defaultRoute(), method: 'POST', body: { synthetic: 4 } }),
    async handler(request, response) {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      body = JSON.parse(raw);
      response.writeHead(403).end('{"message":"denied"}');
    },
  });
  const result = await target.invoke(op, context);
  assert.deepEqual(body, { synthetic: 4 });
  assert.equal(result.kind, 'denied');
  assert.equal(result.code, '403');
  assert.equal(result.data.message, 'denied');
});

test('rejects unsafe route configurations before application invocation', async t => {
  let plan;
  let count = 0;
  const { target, context } = await fixture(t, {
    route: () => plan,
    handler(_, response) { count++; response.end('null'); },
  });
  for (const changed of [
    { path: 'https://example.com/' }, { path: '//example.com/' }, { path: '/file#part' },
    { headers: { Host: 'example.com' } }, { headers: { [header.toUpperCase()]: 'reserved' } },
    { headers: { 'X-Foo': 'a', 'x-foo': 'b' } }, { body: 'not valid GET body' },
    { method: 'POST', body: 'x'.repeat(65_536) },
  ]) {
    plan = { ...defaultRoute(), ...changed };
    await assert.rejects(target.invoke(op, context), /Loopback fixture:/);
  }
  assert.equal(count, 0);
});

test('rejects redirects, non-policy statuses, malformed or unbounded response data', async t => {
  let status, body;
  const { target, context } = await fixture(t, {
    handler(_, response) { response.writeHead(status).end(body); },
  });
  for ([status, body] of [
    [302, 'null'], [404, 'null'], [204, ''], [200, '{not json'], [200, 'x'.repeat(65_537)],
  ]) {
    await assert.rejects(target.invoke(op, context), /Loopback fixture:/);
  }
});

test('async observation does not hold application execution; observer failures are unknown', async t => {
  let complete;
  const observe = new Promise((resolve, reject) => { complete = reject; });
  let handled = false;
  const { target, context, observed } = await fixture(t, {
    observeIngress: () => observe,
    handler(_, response) {
      handled = true;
      response.end('null');
      complete(new Error('raw observer error is private'));
    },
  });
  assert.equal((await target.invoke(op, context)).code, '200');
  assert.equal(handled, true);
  assert.deepEqual(observed, [{ kind: 'unknown', reason: 'loopback ingress observer failed' }]);
});

test('drain waits for tracked work after a response and disposed fixtures cannot be reused', async t => {
  let release;
  let stateDisposed = 0;
  const hold = new Promise(resolve => { release = resolve; });
  const { target, state, context } = await fixture(t, {
    state: {
      readInitialState: () => stateSnapshot,
      drain: () => state.drain(),
      dispose() { stateDisposed++; },
    },
    async handler(_, response) { response.end('null'); await hold; },
  });
  await target.invoke(op, context);
  let drained = false;
  const pendingDrain = target.drain(context.signal).then(result => { drained = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false);
  release();
  assert.equal((await pendingDrain).pendingWork, 0);
  await Promise.all([target.dispose(), target.dispose()]);
  assert.equal(stateDisposed, 1);
  await assert.rejects(target.invoke(op, context), /not accepting/);
});

test('drain does not report clean when a handler rejects after the response', async t => {
  let rejectWork;
  const hold = new Promise((_, reject) => { rejectWork = reject; });
  const { target, context } = await fixture(t, {
    async handler(_, response) { response.end('null'); await hold; },
  });
  await target.invoke(op, context);
  rejectWork(new Error('private handler error'));
  await assert.rejects(target.drain(context.signal), /handler did not complete cleanly/);
});

test('overlapping requests retain their own operation tickets', async t => {
  const seen = [];
  const both=Promise.withResolvers();
  const { target, context } = await fixture(t, {
    route: operation => ({ ...defaultRoute(), path: '/' + operation.operationId }),
    async handler(request, response, operationContext) {
      seen.push([request.url, operationContext.ticket]);
      if(seen.length===2)both.resolve();
      await both.promise;
      response.end(JSON.stringify(request.url));
    },
  });
  const right = { ...context, ticket: Object.freeze({}) };
  const results = await Promise.all([
    target.invoke({ ...op, operationId: 'left' }, context),
    target.invoke({ ...op, operationId: 'right' }, right),
  ]);
  assert.equal(results[0].data, '/left');
  assert.equal(results[1].data, '/right');
  const byRoute = new Map(seen);
  assert.equal(byRoute.get('/left'), context.ticket);
  assert.equal(byRoute.get('/right'), right.ticket);
});

test('cancellation ends the owned socket; disposal remains idempotent', async t => {
  let entered;
  let closed;
  const requestEntered = new Promise(resolve => { entered = resolve; });
  const socketClosed = new Promise(resolve => { closed = resolve; });
  const { target, context } = await fixture(t, {
    async handler(_request, response) {
      response.once('close', () => closed());
      entered();
      await socketClosed;
    },
  });
  const cancel = new AbortController();
  const request = target.invoke(op, { ...context, signal: cancel.signal });
  const rejected = assert.rejects(request, /cancelled/);
  await requestEntered;
  cancel.abort();
  await rejected;
  await socketClosed;
  await Promise.all([target.dispose(), target.dispose()]);
});

test('100 owned loopback lifecycles close the sockets used by each completed request',async()=>{
  let disposed=0, completed=0;
  const signal=AbortSignal.timeout(15_000);
  for(let i=0;i<100;i++){
    let socket;
    const target=await createLoopbackHttpFixture({
      adapter:identity,
      state:{readInitialState:()=>stateSnapshot,
        drain:()=>({pendingWork:0,seals:[],finalState:stateSnapshot}),
        dispose(){disposed++;}},
      route:defaultRoute,observeIngress:()=>ingress,
      handler(request,response){
        socket=request.socket;
        response.end('{"ok":true}');
      },
    });
    const actual={ticket:Object.freeze({}),signal,recordIngress(){},checkpoint:async()=>{}};
    try{
      assert.equal((await target.invoke(op,actual)).data.ok,true);
      assert.equal((await target.drain(signal)).pendingWork,0);
      completed++;
    }finally{await target.dispose();}
    assert(socket?.destroyed,'the socket used by the fixture request remained open');
    await target.dispose();
  }
  assert.equal(completed,100);
  assert.equal(disposed,100);
});
