import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {runIsolationSuite} from '../dist/index.js';
import {createNotesStore} from '../fixtures/sqlite-notes/store.mjs';
import suite from '../fixtures/sqlite-notes/suite.mjs';

test('ordinary app authorization and updates do not depend on the observer',t=>{
  const db=createNotesStore([{id:'note1',owner:'alpha',body:'seed'}],
    {alpha:{subject:'writer',tenant:'group-a'},beta:{subject:'reader',tenant:'group-b'}});
  t.after(()=>db.close());
  const attempt={credential:db.credentialFor('beta'),id:'note1',body:'ignored'};
  const before=db.inspect();
  const denied=db.write(attempt);
  const observed=[];
  assert.deepEqual(db.write(attempt,fact=>observed.push(fact)),denied);
  assert.deepEqual(observed.map(f=>[f.stage,f.owner]),[['attempted','alpha'],['rejected','alpha']]);
  assert.deepEqual(db.inspect(),before);
  const write={credential:db.credentialFor('alpha'),id:'note1',body:'updated'};
  assert.deepEqual(db.write(write,()=>{throw Error('Observer unavailable');}),
    {kind:'allowed',code:'OK',data:'updated'});
  assert.deepEqual(db.inspect(),[{id:'note1',owner:'alpha',body:'updated'}]);
  db.close();
  db.close();
});

test('SQLite integration completes both directions with independent local row readback', async()=>{
  const report=await runIsolationSuite(suite(),{limits:{maxSchedules:1,lateObservationMs:0}});
  assert.equal(report.verdict,'inconclusive','the integration has no complete calibration corpus');
  assert.equal(report.summary.trials,6);
  assert.equal(report.summary.completedSchedules,2);
  assert.equal(report.summary.observedOperations,12);
  assert.equal(report.summary.observedReceipts,24);
  assert.equal(report.summary.incompleteTrials,0);
  assert.equal(report.details.identity.sourceCoverage,'declared-files-and-lockfile');
});

test('the SQLite example also executes through the isolated CLI',()=>{
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const plan=fileURLToPath(new URL('../fixtures/sqlite-notes/suite.mjs',import.meta.url));
  const cwd=fileURLToPath(new URL('..',import.meta.url));
  const result=spawnSync(process.execPath,[cli,'check',plan,'--max-schedules','1','--json'],
    {cwd,encoding:'utf8',timeout:20000});
  assert.equal(result.status,4,result.stderr+result.stdout);
  const r=JSON.parse(result.stdout);
  assert.equal(r.details.identity.executor,'subprocess');
  assert.equal(r.summary.observedReceipts,24);
  assert.equal(r.summary.incompleteTrials,0);
});

test('balanced observer associations on two notes owned by one principal',async t=>{
  const {pairedCopies}=await import('../examples/calibration-suite.mjs');
  const {collectors}=await import('../dist/observations.js');
  const {resolveLimits}=await import('../dist/limits.js');
  const principal={subject:'writer',tenant:'one'},keys=['first','second'];
  function exercise(mode){
    const db=createNotesStore(keys.map(id=>({id,owner:'alpha',body:'seed'})),{alpha:principal});
    t.after(()=>db.close());
    const scenario=suite().scenarios[0],bus=collectors(scenario,resolveLimits());
    const tickets=keys.map(id=>bus.newTicket({...scenario.operations[0],id,bindingKey:id}));
    assert.notEqual(tickets[0],tickets[1]);
    // Test-controller ordinals only, derived from the actual local allocations and store keys.
    const associations=[];
    const copies=pairedCopies((ticket,receipt)=>{
      associations.push([tickets.indexOf(ticket),keys.indexOf(receipt.receiverBinding),receipt.stage]);
      bus.observations.recordEffect(ticket,receipt);
    });
    const attempts=new Map();
    let seq=0;
    const outcomes=keys.map((id,i)=>db.write({credential:db.credentialFor('alpha'),id,body:id},fact=>{
      // Derive the observed binding from the store's own fact on each receipt.
      const binding=fact.stage==='committed'?fact.data.key:fact.data.id;
      const provenance={source:'receiver',surface:'effect:notes',adapterId:scenario.sinks[0].adapter.id};
      const receipt={stage:fact.stage,effectId:id,action:'write',sinkId:'notes',receiverSequence:++seq,
        logicalOccurrence:1,receiverBinding:binding,authority:{kind:'known',principal:fact.principal,provenance},
        targetOwner:{kind:'actor',actorId:fact.owner},data:fact.data,provenance};
      if(fact.stage==='attempted')attempts.set(id,receipt);
      if(mode==='duplicate-stage')copies.record(tickets[i],{...attempts.get(id),receiverSequence:seq});
      else if(mode==='paired')copies.record(tickets[i],receipt);
      else bus.observations.recordEffect(mode==='missing'?undefined:tickets[i],receipt);
    }));
    if(mode==='paired'||mode==='duplicate-stage')copies.flush();
    return {outcomes,rows:db.inspect(),issues:bus.issues,events:bus.events,associations};
  }
  const ordinary=exercise('ordinary');
  assert.deepEqual(ordinary.rows,keys.map(id=>({id,owner:'alpha',body:id})));
  assert.ok(ordinary.outcomes.every(o=>o.kind==='allowed'));
  assert.deepEqual(ordinary.issues,[]);
  assert.deepEqual(ordinary.events.map(e=>e.op.id),['first','first','second','second']);
  const expected=[[1,0,'attempted'],[1,0,'committed'],[0,1,'attempted'],[0,1,'committed']];
  for(const mode of ['paired','duplicate-stage','missing']){
    const observed=exercise(mode);
    assert.deepEqual(observed.rows,ordinary.rows);
    assert.deepEqual(observed.outcomes,ordinary.outcomes);
    assert.equal(observed.events.length,0);
    if(mode==='paired')assert.deepEqual(observed.associations,expected);
    else assert.notDeepEqual(observed.associations,expected);
    assert.deepEqual(observed.issues,mode==='missing'?Array.from({length:4},()=>({
      code:'UNATTRIBUTED_EFFECT',sinkId:'notes',violation:false})):
      ['second','second','first','first'].map(operationId=>({
        code:'RECEIVER_BINDING_MISMATCH',operationId,sinkId:'notes',violation:false})));
  }
});
