import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createFunctionFixture, createControlledMemoryFixtureState } from '../dist/function-fixture.js';

const adapter = Object.freeze({ id: 'local', version: '1.0.0', sourceDigest: '0'.repeat(64) });
const a = Object.freeze({ subject: 'a', tenant: 'tenant-a' });
const b = Object.freeze({ subject: 'b', tenant: 'tenant-b' });
const authority = { kind: 'known', principal: a,
  provenance: { adapterId: 'local', source: 'ingress-boundary', surface: 'ingress:local' } };
const invocation = { action: 'run', operationId: 'run-a', actorId: 'a', input: null, bindingKey: 'binding-a' };
const ticket = Object.freeze({});

function memory(report = () => {}) {
  const signal = new AbortController().signal;
  const records = [
    { key: 'row-a', owner: { kind: 'actor', actorId: 'a' }, data: 'alpha' },
    { key: 'row-b', owner: { kind: 'actor', actorId: 'b' }, data: 'bravo' },
  ];
  return createControlledMemoryFixtureState({
    context: { signal, world: { id: 'first', publicData: null,
      privateData: { a: 'never echo this input', b: 'not the actual row' },
      initialSinkState: { memory: { records, committedEffectIds: [], pendingWork: 0 } },
    }, observations: { recordEffect: report, recordUnattributed() {} } },
    adapter, sinkId: 'memory', actorRecordKeys: { a: 'row-a', b: 'row-b' }, principals: { a, b },
  });
}

test('direct-call preserves synchronous completion and records ingress first', () => {
  const seen = [];
  const out = { kind: 'allowed', code: 'OK', data: null };
  const fixture = createFunctionFixture({
    adapter, state: memory().state, ingress: () => authority,
    handlers: { run(req) { seen.push(req); return out; } },
  });
  const actual = fixture.invoke(invocation, {
    signal: new AbortController().signal, ticket, recordIngress: (value) => seen.push(value),
  });
  assert.equal(actual, out);
  assert.deepEqual(seen, [authority, invocation]);
});

test('observer failure does not alter the sync handler result or error', () => {
  const handlerError = new Error('business action failed');
  const fixture = createFunctionFixture({
    adapter, state: memory().state, ingress: () => authority, handlers: { run() { throw handlerError; } },
  });
  assert.throws(() => fixture.invoke(invocation, {
    signal: new AbortController().signal, ticket, recordIngress() { throw new Error('observer'); },
  }), (error) => error === handlerError);
});

test('inspector projects from actual rows; denied writes leave state unchanged', async () => {
  const events = [];
  const m = memory((bound, receipt) => events.push([bound, receipt]));
  assert.equal(m.state.readInitialState().privateData.b, 'bravo');
  const write = m.access({ action: 'write', recordKey: 'row-a', ticket, receiverBinding: 'binding-a',
    principal: a, data: 'alpha-new' });
  assert.equal(write.kind, 'allowed');
  const denied = m.access({ action: 'write', recordKey: 'row-b', ticket, receiverBinding: 'binding-a',
    principal: a, data: 'cannot replace bravo' });
  assert.equal(denied.kind, 'denied');
  const { finalState, seals } = await m.state.drain(new AbortController().signal);
  assert.equal(finalState.privateData.a, 'alpha-new');
  assert.equal(finalState.privateData.b, 'bravo');
  assert.deepEqual(events.map(([bound, e]) => [bound === ticket, e.receiverSequence, e.logicalOccurrence, e.stage]),
    [[true, 1, 1, 'attempted'], [true, 2, 1, 'committed'], [true, 3, 2, 'attempted'], [true, 4, 2, 'rejected']]);
  assert.equal(seals[0].throughReceiverSequence, 4);
  assert.deepEqual(finalState.sinkState.memory.committedEffectIds, [events[1][1].effectId]);
  await m.state.dispose();
});

test('drain tracks late writes; throwing observers do not prevent receiver commits', async () => {
  const m = memory(() => { throw new Error('observer unavailable'); });
  m.defer({ action: 'write', recordKey: 'row-a', receiverBinding: 'binding-a', principal: a, data: 'later' }, 5);
  assert.equal(m.state.readInitialState().sinkState.memory.pendingWork, 1);
  const settled = await m.state.drain(new AbortController().signal);
  assert.equal(settled.pendingWork, 0);
  assert.equal(settled.finalState.privateData.a, 'later');
  assert.equal(settled.finalState.receiptWatermarks.memory, 2);
  await m.state.dispose();
});

test('dispose cancels owned delayed writes', async () => {
  const m = memory();
  m.defer({ action: 'write', recordKey: 'row-a', receiverBinding: 'binding-a', principal: a, data: 'later' }, 1000);
  await m.state.dispose();
  assert.equal(m.state.readInitialState().privateData.a, 'alpha');
  assert.equal(m.state.readInitialState().sinkState.memory.pendingWork, 0);
});

test('an async ingress completes before dispatch; abort prevents the handler from starting', async () => {
  const m = memory();
  const aborter = new AbortController();
  const seen = [];
  const fixture = createFunctionFixture({
    adapter, state: m.state,
    async ingress() { seen.push('ingress'); aborter.abort(); return authority; },
    handlers: { run() { seen.push('handler'); throw new Error('must not run'); } },
  });
  await assert.rejects(fixture.invoke(invocation, {
    signal: aborter.signal, ticket, recordIngress() { seen.push('observer'); },
  }), { name: 'AbortError' });
  assert.deepEqual(seen, ['ingress', 'observer']);
  await fixture.dispose();
});

test('a shared record is readable only by a registered actor and an explicit read rule',async()=>{
  const records = [
    {key:'row-a',owner:{kind:'actor',actorId:'a'},data:'alpha'},
    {key:'row-b',owner:{kind:'actor',actorId:'b'},data:'bravo'},
    {key:'row-shared',owner:{kind:'shared',ruleId:'public-catalog'},data:'public text'},
  ];
  const memory = createControlledMemoryFixtureState({
    context:{signal:new AbortController().signal,world:{id:'sample',publicData:null,
      privateData:{a:'alpha',b:'bravo'},initialSinkState:{memory:{records,committedEffectIds:[],pendingWork:0}}},
      observations:{recordEffect(){},recordUnattributed(){}}},
    adapter,sinkId:'memory',actorRecordKeys:{a:'row-a',b:'row-b'},principals:{a,b},
    sharedReadRuleIds:['public-catalog'],
  });
  const request={action:'read',recordKey:'row-shared',receiverBinding:'only-synthetic',principal:a};
  assert.deepEqual(memory.access(request),{kind:'allowed',code:'OK',data:'public text'});
  assert.equal(memory.access({...request,principal:{subject:'unregistered',tenant:'new'}}).kind,'denied');
  assert.equal(memory.access({...request,action:'write',data:'different'}).kind,'denied');
  assert.equal(memory.state.readInitialState().sinkState.memory.records.find(r=>r.key==='row-shared').data,'public text');
  await memory.state.dispose();
});

test('both direct handlers enter before either owned write settles',{timeout:10_000},async()=>{
  const both=Promise.withResolvers(),entered=new Set();
  const store=memory();
  const fixture=createFunctionFixture({adapter,state:store.state,
    ingress:req=>({...authority,principal:req.actorId==='a'?a:b}),
    handlers:{async run(req,ctx){
      entered.add(req.actorId);
      if(entered.size===2)both.resolve();
      await both.promise;
      return store.access({action:'write',recordKey:'row-'+req.actorId,receiverBinding:req.bindingKey,
        principal:req.actorId==='a'?a:b,data:'saved',ticket:ctx.ticket});
    }}});
  const signal=AbortSignal.timeout(5000);
  try{
    const results=await Promise.all(['a','b'].map(actorId=>fixture.invoke({...invocation,actorId,
      operationId:'run-'+actorId,bindingKey:'binding-'+actorId},{signal,ticket:{},recordIngress(){}})));
    assert.ok(results.every(r=>r.kind==='allowed'));
    const drained=await fixture.drain(signal);
    assert.deepEqual(drained.finalState.sinkState.memory.records.map(r=>r.data),['saved','saved']);
  }finally{await fixture.dispose();}
});
