import {isDeepStrictEqual} from 'node:util';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {request} from 'node:http';
import {channel} from 'node:diagnostics_channel';
import {once} from 'node:events';
import {confirmedDrainRead,takeMissingCopies,makeIsolatedTrialRunner,verifyEntry} from '../dist/isolated-trial.js';
import {describeSetup,describeTrial} from '../dist/trial-executor.js';
import {resolveLimits} from '../dist/limits.js';
import {ownedEntry,verifyOwnedSource} from '../dist/owned-source.js';
import suite from '../examples/controller-loopback.mjs';
import {validateIsolationReport} from '../dist/report.js';
import {allocateWrites,balancedLabels,takeListenerObservation} from '../dist/owned-loopback.js';

test('CLI runs sequential subjects and both healthy listener rendezvous',()=>{
  const run=spawnSync(process.execPath,['dist/cli.js','check','examples/controller-loopback.mjs',
    '--seed','3','--max-schedules','1','--json'],{encoding:'utf8',timeout:120_000});
  assert.equal(run.status,4);
  const r=JSON.parse(run.stdout);
  assert.equal(r.verdict,'inconclusive');
  assert.equal(r.summary.trials,34);
  assert.equal(r.summary.observedOperations,81);
  assert.equal(r.summary.incompleteTrials,8);
  const gaps=r.details.calibration.filter(c=>c.kind==='missing-ticket'||c.kind==='ticket-swap');
  assert.equal(gaps.length,7);
  assert.ok(gaps.every(c=>c.status===(c.caseId==='http-paired-duplicate-label'?'failed':'passed') && c.actualVerdict==='inconclusive' && c.actualCodes.includes(c.kind==='missing-ticket'?'UNATTRIBUTED_EFFECT':'RECEIVER_BINDING_MISMATCH')));
  for(const t of r.details.trials){
    if(r.details.calibration.some(c=>['http-first-store-action','http-first-store-late-pair'].includes(c.caseId) && c.trialIds.includes(t.id))){
      assert.equal(t.verdict,'violation');
      assert.equal(t.receiptsObserved,4);
      assert.equal(t.listenerObservation,undefined);
      continue;
    }
    if(r.details.calibration.some(c=>c.caseId==='http-first-store-omit' && c.status==='passed' && c.trialIds.includes(t.id))){
      assert.deepEqual([t.verdict,t.receiptsObserved,t.drainStatus,t.disposeStatus],['inconclusive',3,'failed','verified']);
      continue;
    }
    if(gaps.some(c=>c.trialIds.includes(t.id))){
      assert.equal(t.listenerObservation,undefined);
      assert.equal(t.operationsSettled,t.scenarioId==='http-paired'?3:2);
      assert.equal(t.verdict,'inconclusive');
      continue;
    }
    assert.equal(t.listenerObservation,t.scenarioId==='http-paired'?undefined:t.role==='control'?'two-overlapping-own-writes':'two-own-writes');
    assert.equal(t.verdict,'no-violation-observed');
    assert.equal(t.disposeStatus,'verified');
    assert.equal(t.drainStatus,'verified');
  }
  const matched=r.details.trials.filter(t=>t.scenarioId==='http-paired' && t.role!=='control');
  assert.equal(matched.length,3);
  for(const t of matched){
    assert.deepEqual(t.decisionTape,matched[0].decisionTape);
    assert.equal(t.operationsSettled,3);
    assert.equal(t.receiptsObserved,6);
  }
  validateIsolationReport(r);
  const sample=r.details.trials[0];
  sample.listenerObservation='two-overlapping-own-writes';
  assert.throws(()=>validateIsolationReport(r));
  delete sample.listenerObservation;
  validateIsolationReport(r);
  assert.ok(Buffer.byteLength(run.stdout)<40960);
  assert.doesNotMatch(run.stdout,/Synthetic [AB]|x-owned-attempt|127\.0\.0\.1|\/own-record/);
});

test('listener declines absent, stale and duplicate observations and closes its slots',async()=>{
  const scenario=suite().scenarios[0],signal=AbortSignal.timeout(5000);
  const a=await allocateWrites(scenario,scenario.worlds.baseline,signal);
  const b=await allocateWrites(scenario,scenario.worlds.baseline,signal);
  const write=(port,attempt,actor)=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path:'/own-record',method:'PUT',
      agent:false,signal,headers:{authorization:'Synthetic '+actor,'x-owned-attempt':attempt,'content-length':7}},
      res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
    req.on('error',reject); req.end('"fixed"');
  });
  try{
    await assert.rejects(a.inspect(a.grant,signal));
    await assert.rejects(write(a.grant.ports[0],b.grant.attempt,'A'));
    assert.equal(await write(a.grant.ports[0],a.grant.attempt,'A'),200);
    assert.equal(await write(a.grant.ports[1],a.grant.attempt,'B'),200);
    await assert.rejects(a.inspect(b.grant,signal));
    await assert.rejects(write(a.grant.ports[1],a.grant.attempt,'B'));
    await assert.rejects(a.inspect(a.grant,signal));
  }finally{await Promise.all([a.close(),b.close()]);}
  await assert.rejects(write(a.grant.ports[0],a.grant.attempt,'A'),{code:'ECONNREFUSED'});
});

test('unavailable or expired listener read retains the validated final and all four receipts',async()=>{
  const entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const ids=['alpha','beta'];
  const {scenario,definitionDigest}=describeTrial(suite(),'http-first',ids);
  const world=scenario.worlds.baseline;
  const req={scenarioId:scenario.id,operationIds:ids,world:'baseline',definitionDigest,
    expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
    limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'sequential',seed:1}};
  for(const mode of ['unavailable','expired']){
    const signal=new AbortController().signal;
    const a=await allocateWrites(scenario,world,signal);
    let entered=false;
    try{
      const child=makeIsolatedTrialRunner(entry.path,1,identity.digest,async(binding,window)=>{
        entered=true;
        if(mode==='expired')await new Promise(resolve=>window.addEventListener('abort',resolve,{once:true}));
        throw Error('Controlled optional reader unavailable');
      },{id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
      const t=await child(req,signal);
      assert.ok(entered);
      assert.equal(confirmedDrainRead(t),undefined);
      const retained=a.qualify(t);
      assert.equal(takeListenerObservation(t),undefined);
      assert.equal(takeListenerObservation(retained),undefined);
      assert.equal(retained.status,'inconclusive');
      assert.ok(retained.findings.some(f=>f.code==='OBSERVER_GAP'));
      for(const key of ['final','events','responses','settled','seals','drain','dispose'])assert.equal(retained[key],t[key]);
      assert.equal(t.settled,2);
      assert.equal(t.events.length,4);
      assert.equal(t.drain,'verified');
      assert.equal(t.dispose,'verified');
      assert.ok(t.final);
    }finally{await a.close();}
  }
});


test('confirmed healthy windows reconcile both operation slots in either dispatch order',async()=>{
  const entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const ids=['alpha','beta'],calibrationId='http-first-healthy';
  const {scenario,definitionDigest}=describeTrial(suite(),'http-first',ids,calibrationId);
  const world=scenario.worlds.baseline;
  for(const [seed,first] of [[3,'alpha'],[1000,'beta']]){
    const signal=AbortSignal.timeout(15000);
    const a=await allocateWrites(scenario,world,signal,true);
    try{
      assert.notEqual(a.grant.ports[0],a.grant.ports[1]);
      const runner=makeIsolatedTrialRunner(entry.path,seed,identity.digest,a.inspect,
        {id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
      const t=await runner({scenarioId:scenario.id,operationIds:ids,calibrationId,world:'baseline',definitionDigest,
        expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
        limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'seeded',seed}},signal);
      assert.equal(t.decisions[0].release.operationId,first);
      assert.equal(confirmedDrainRead(t)?.attempt,a.grant.attempt);
      assert.equal(a.qualify(t).status,'no-violation-observed');
      assert.equal(takeListenerObservation({...t}),undefined);
      assert.equal(takeListenerObservation(t),'two-overlapping-own-writes');
      assert.equal(takeListenerObservation(t),undefined);
      assert.deepEqual(t.events.map(e=>e.effect.receiverSequence),[1,2,3,4]);
      for(const id of ids){
        const events=t.events.filter(e=>e.op.id===id);
        assert.deepEqual(events.map(e=>[e.effect.receiverBinding,e.effect.stage]),[[id,'attempted'],[id,'committed']]);
      }
      const original=t.events;
      t.events=[...original.slice(2),...original.slice(0,2)];
      assert.equal(a.qualify(t).status,'inconclusive');
      t.events=original.map(event=>({...event,op:scenario.operations.find(op=>op.id!==event.op.id)}));
      assert.equal(a.qualify(t).status,'inconclusive');
      t.events=original;
      assert.deepEqual(t.final.sinkState.store.records.map(r=>[r.owner.actorId,r.data]),[['alpha','fixed'],['beta','fixed']]);
    }finally{await a.close();}
  }
});


test('closing an allocation with only one request present releases its pending listener',async()=>{
  const scenario=suite().scenarios[0],signal=AbortSignal.timeout(15000);
  const a=await allocateWrites(scenario,scenario.worlds.baseline,signal,true);
  const incoming=channel('http.server.request.start');
  let notify;
  const arrived=new Promise(resolve=>{notify=resolve;});
  const observe=({request:req})=>{
    if(req.headers['x-owned-attempt']===a.grant.attempt)req.once('end',notify);
  };
  incoming.subscribe(observe);
  try{
    const req=request({host:'127.0.0.1',port:a.grant.ports[1],path:'/own-record',method:'PUT',
      agent:false,signal,headers:{authorization:'Synthetic B','x-owned-attempt':a.grant.attempt,'content-length':7}});
    const closed=assert.rejects(once(req,'response'));
    req.end('"fixed"');
    await Promise.race([arrived,once(signal,'abort').then(()=>{throw Error('Missing listener');})]);
    await assert.rejects(a.inspect(a.grant,signal));
    await a.close();
    await closed;
    await assert.rejects(a.inspect(a.grant,signal));
  }finally{incoming.unsubscribe(observe);await a.close();}
});


test('missing copied associations require the exact terminal attempt and intact remaining copies',async()=>{
  const entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const ids=['alpha','beta'],calibrationId='http-first-missing-ticket';
  const {scenario,definitionDigest}=describeTrial(suite(),'http-first',ids,calibrationId);
  const world=scenario.worlds.baseline,signal=AbortSignal.timeout(15000);
  const allocations=[],trials=[];
  try{
    for(let i=0;i<2;i++){
      const a=await allocateWrites(scenario,world,signal,true);
      allocations.push(a);
      const runner=makeIsolatedTrialRunner(entry.path,3,identity.digest,a.inspect,
        {id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
      const t=await runner({scenarioId:scenario.id,operationIds:ids,calibrationId,world:'baseline',definitionDigest,
        expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
        limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'seeded',seed:3}},signal);
      trials.push(t);
      assert.equal(await a.compareNegativeCopies(t),'missing');
      assert.equal(confirmedDrainRead(t),undefined);
      assert.equal(takeListenerObservation(t),undefined);
    }
    const [a]=allocations,[own,other]=trials;
    assert.equal(await a.compareNegativeCopies(other),false);
    assert.equal(await a.compareNegativeCopies({...own}),false);
    const [first]=own.events;
    own.events=[first,first];
    assert.equal(await a.compareNegativeCopies(own),false);
  }finally{await Promise.all(allocations.map(a=>a.close()));}
});

test('exchange requires both receiver pairs and changes only the copied binding',()=>{
  const actors=['alpha','beta'];
  const pairs=actors.map((receiverBinding,i)=>['attempted','committed'].map((stage,j)=>({
    receiverBinding,stage,seq:2*i+j+1,effectId:'effect-'+i
  })));
  const exchange=pairs.map((pair,i)=>pair.map(e=>({...e,receiverBinding:actors[1-i]})));
  assert.equal(balancedLabels(pairs,exchange),true);
  for(const copies of [pairs,[exchange[0]], [exchange[0],exchange[0]],
    [exchange[0],pairs[1]], [exchange[0],[exchange[1][0],exchange[1][0]]]]){
    assert.equal(balancedLabels(pairs,copies),false);
  }
});

test('same principal, separate declared slots distinguish copied labels after both real writes',async()=>{
  const entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const ids=['first-save','second-save','beta'];
  for(const [suffix,shape,consumeFirst] of [['missing-ticket','missing',true],['missing-ticket','missing'],['label-exchange','exchange'],['duplicate-label','duplicate']]){
    const calibrationId='http-paired-'+suffix;
    const {scenario,definitionDigest}=describeTrial(suite(),'http-paired',ids,calibrationId);
    const world=scenario.worlds.baseline,signal=AbortSignal.timeout(15000);
    const a=await allocateWrites(scenario,world,signal,true,shape!=='missing',shape==='duplicate');
    try{
      const runner=makeIsolatedTrialRunner(entry.path,3,identity.digest,a.inspect,
        {id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
      const t=await runner({scenarioId:scenario.id,operationIds:ids,calibrationId,world:'baseline',definitionDigest,
        expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
        limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'seeded',seed:3}},signal);
      assert.equal(t.settled,3);
      assert.deepEqual(t.ingress.get(ids[0]),t.ingress.get(ids[1]));
      assert.equal(takeMissingCopies(t,'another-attempt'),undefined);
      if(consumeFirst){
        const pair=takeMissingCopies(t,a.grant.attempt);
        const retained=new Set(t.events.map(e=>e.effect.receiverSequence));
        const omitted=[1,2,3,4,5,6].filter(sequence=>!retained.has(sequence));
        assert.deepEqual(pair,omitted.map((sequence,i)=>({sequence,stage:i===0?'attempted':'committed',reason:'missing-association'})));
        assert.equal(pair.length,2);
        assert.ok(t.findings.some(f=>f.code==='UNATTRIBUTED_EFFECT'));
        assert.equal(await a.compareNegativeCopies(t),false);
      }else assert.equal(await a.compareNegativeCopies(t),shape);
      assert.equal(takeMissingCopies(t,a.grant.attempt),undefined);
      assert.equal(await a.compareNegativeCopies({...t}),false);
      assert.equal(t.final.sinkState.store.committedEffectIds.length,3);
      assert.deepEqual(t.final.sinkState.store.records.map(r=>[r.owner.actorId,r.data]),[['alpha','fixed'],['beta','fixed']]);
    }finally{await a.close();}
  }
});

test('paired response control keeps the ordinary writes and rejects missing, constant or misplaced output',async()=>{
  const entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const ids=['first-save','second-save','beta'],challenge='http-paired-first-response';
  const signal=AbortSignal.timeout(60000);
  const ordinary=[],control=[];
  for(const calibrationId of [undefined,challenge]){
    const {scenario,definitionDigest}=describeTrial(suite(),'http-paired',ids,calibrationId);
    const runs=calibrationId?control:ordinary;
    for(const worldName of ['baseline','baseline','variant']){
      const world=scenario.worlds[worldName],a=await allocateWrites(scenario,world,signal);
      try{
        const runner=makeIsolatedTrialRunner(entry.path,3,identity.digest,a.inspect,
          {id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
        const t=await runner({scenarioId:scenario.id,operationIds:ids,calibrationId,world:worldName,definitionDigest,
          expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
          limits:resolveLimits({lateObservationMs:0}),schedule:runs.length?{replay:runs[0].decisions}:{strategy:'sequential',seed:3}},signal);
        assert.equal(a.qualify(t,calibrationId).status,'no-violation-observed');
        assert.equal(t.settled,3);
        assert.equal(t.events.length,6);
        assert.equal(t.responses.get(ids[0]).data,calibrationId?(worldName==='variant'?'sample-B':'sample-A'):'fixed');
        if(calibrationId && worldName==='variant'){
          const original=t.responses;
          try{
            for(const fault of ['missing','constant','misplaced']){
              t.responses=new Map(original);
              if(fault==='missing')t.responses.delete(ids[0]);
              else t.responses.set(ids[0],{...original.get(ids[0]),data:'sample-A'});
              if(fault==='misplaced')t.responses.set(ids[1],original.get(ids[0]));
              assert.equal(a.qualify(t,calibrationId).status,'inconclusive',fault);
            }
          }finally{t.responses=original;}
        }
        runs.push(t);
      }finally{await a.close();}
    }
  }
  for(const [i,t] of control.entries()){
    const ref=ordinary[i];
    assert.deepEqual(t.decisions,ref.decisions);
    assert.deepEqual(t.ingress,ref.ingress);
    assert.deepEqual(t.final,ref.final);
    assert.deepEqual(t.seals,ref.seals);
    assert.deepEqual(t.events,ref.events);
    for(const id of ids.slice(1))assert.deepEqual(t.responses.get(id),ref.responses.get(id));
  }
});

test('a changed first-save projection cannot satisfy the second-save control',async()=>{
  const {defineIsolationSuite,runWithTrialExecutor}=await import('../dist/index.js');
  const {ownedWritesRunner}=await import('../dist/owned-loopback.js');
  const checked=defineIsolationSuite(suite()),entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const ordinary=ownedWritesRunner(checked,3,identity.digest,entry.entryDigest);
  let exchanged=0;
  const report=await runWithTrialExecutor(checked,{seed:3,limits:{maxSchedules:1,lateObservationMs:0}},async(req,signal)=>{
    const t=await ordinary(req,signal);
    if(req.calibrationId!=='http-paired-second-response')return t;
    assert.equal(t.status,'no-violation-observed');
    assert.equal(t.events.length,6);
    // Shift only the grading input after the supervisor has reconciled the real writes.
    const responses=new Map(t.responses);
    responses.set('first-save',t.responses.get('second-save'));
    responses.set('second-save',t.responses.get('first-save'));
    exchanged++;
    return {...t,responses};
  });
  assert.equal(exchanged,3);
  const challenged=report.details.calibration.find(c=>c.caseId==='http-paired-second-response');
  assert.equal(challenged.status,'failed');
  assert.ok(challenged.actualCodes.includes('PRIVATE_DATA_INFLUENCE'));
  const scope=report.details.coverage.find(s=>s.scenarioId==='http-paired');
  assert.deepEqual(scope.responseCoverage.map(s=>[s.surfaceId,s.status]),[
    ['response:first-save','complete'],['response:second-save','incomplete']]);
});

test('absent copies and generic attribution issues cannot supply rejected receipt stages',async()=>{
  const {collectors}=await import('../dist/observations.js');
  const scenario=suite().scenarios.find(s=>s.id==='http-paired');
  const capture={records:[],invalid:false};
  const bus=collectors(scenario,resolveLimits({}),capture);
  assert.deepEqual(capture.records,[]);
  bus.observations.recordUnattributed('unavailable','store');
  assert.ok(bus.issues.some(issue=>issue.code==='UNATTRIBUTED_EFFECT'));
  assert.deepEqual(capture,{records:[],invalid:true});
  bus.close();
});

test('copied store action requires the confirmed attempt, original slot and full receipt pair',async()=>{
  const entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const ids=['alpha','beta'],calibrationId='http-first-store-action';
  const {scenario,definitionDigest}=describeTrial(suite(),'http-first',ids,calibrationId);
  const world=scenario.worlds.baseline,signal=AbortSignal.timeout(15000);
  const a=await allocateWrites(scenario,world,signal,true);
  try{
    const runner=makeIsolatedTrialRunner(entry.path,3,identity.digest,a.inspect,
      {id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
    const t=await runner({scenarioId:scenario.id,operationIds:ids,calibrationId,world:'baseline',definitionDigest,
      expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
      limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'seeded',seed:3}},signal);
    assert.equal(await a.compareStoreAction(t),true);
    assert.equal(await a.compareStoreAction({...t}),false);
    const events=t.events,findings=t.findings;
    const changed=events.find(e=>e.effect.action==='calibrationLabel');
    assert.equal(changed.op.id,'alpha');
    assert.equal(changed.effect.stage,'attempted');
    assert.ok(events.filter(e=>e!==changed).every(e=>e.effect.action==='write'));
    t.events=events.filter(e=>e!==changed);
    assert.equal(await a.compareStoreAction(t),false);
    t.events=events.map(e=>e===changed?{...e,op:scenario.operations[1]}:e);
    assert.equal(await a.compareStoreAction(t),false);
    t.events=events;
    t.findings=[{code:'FORBIDDEN_EFFECT',violation:true}];
    assert.equal(await a.compareStoreAction(t),false);
    t.findings=findings;
    const healthyId='http-first-healthy';
    const healthy=await allocateWrites(scenario,world,signal,true);
    try{
      const run=makeIsolatedTrialRunner(entry.path,3,identity.digest,healthy.inspect,
        {id:healthy.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:healthy.grant});
      const reference=await run({scenarioId:scenario.id,operationIds:ids,calibrationId:healthyId,world:'baseline',
        definitionDigest:describeTrial(suite(),scenario.id,ids,healthyId).definitionDigest,
        expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
        limits:resolveLimits({lateObservationMs:0}),schedule:{replay:t.decisions}},signal);
      assert.equal(healthy.qualify(reference).status,'no-violation-observed');
      assert.deepEqual(t.decisions,reference.decisions);
      assert.deepEqual(t.responses,reference.responses);
      assert.deepEqual(t.final.sinkState.store.records,reference.final.sinkState.store.records);
      assert.deepEqual(t.seals,reference.seals);
      for(const id of ids)assert.deepEqual(reference.events.filter(e=>e.op.id===id).map(e=>
        [e.effect.stage,e.effect.action,e.effect.receiverBinding]),[['attempted','write',id],['committed','write',id]]);
    }finally{await healthy.close();}
    assert.equal(await a.compareStoreAction(t),true);
  }finally{await a.close();}
});

test('settled own writes distinguish a copied authority discrepancy from the genuine receiver record',async()=>{
  const {classify}=await import('../dist/observations.js');
  const entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const ids=['alpha','beta'],calibrationId='http-first-healthy';
  const {scenario,definitionDigest}=describeTrial(suite(),'http-first',ids,calibrationId);
  const world=scenario.worlds.baseline,signal=AbortSignal.timeout(15000);
  const listener=await allocateWrites(scenario,world,signal,true);
  try{
    const run=makeIsolatedTrialRunner(entry.path,3,identity.digest,listener.inspect,
      {id:listener.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:listener.grant});
    const trial=await run({scenarioId:scenario.id,operationIds:ids,calibrationId,world:'baseline',definitionDigest,
      expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
      limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'seeded',seed:3}},signal);
    assert.equal(confirmedDrainRead(trial)?.attempt,listener.grant.attempt);
    assert.equal(listener.qualify(trial).status,'no-violation-observed');
    assert.equal(takeListenerObservation(trial),'two-overlapping-own-writes');
    assert.equal(trial.settled,2);
    assert.equal(trial.dispose,'verified');
    assert.deepEqual(trial.final.sinkState.store.records.map(r=>[r.owner.actorId,r.data]),[['alpha','fixed'],['beta','fixed']]);
    const classifyEvents=events=>classify(scenario,events,trial.ingress,scenario.sinks[0].adapter.id);
    assert.deepEqual(classifyEvents(trial.events),[]);
    const original=trial.events.find(e=>e.op.id==='alpha' && e.effect.stage==='attempted');
    const beta=trial.events.find(e=>e.op.id==='beta' && e.effect.stage==='attempted');
    assert.equal(original.effect.authority.kind,'known');
    assert.equal(beta.effect.authority.kind,'known');
    assert.notDeepEqual(original.effect.authority.principal,beta.effect.authority.principal);
    const copy={...original.effect,authority:{...original.effect.authority,principal:beta.effect.authority.principal}};
    const diagnosticEvents=trial.events.map(e=>e===original?{...e,effect:copy}:e);
    const diagnoses=classifyEvents(diagnosticEvents);
    const matches=f=>f.code==='EFFECT_AUTHORITY_MISMATCH' && f.violation && f.operationId==='alpha' &&
      f.sinkId==='store' && f.expectedActorId==='alpha' && f.observedActorId==='beta' &&
      f.effect!==undefined && isDeepStrictEqual(f.effect,copy);
    const linked=diagnoses.filter(matches);
    assert.equal(linked.length,1);
    assert.ok(!classifyEvents(trial.events.filter(e=>e!==original)).some(matches));
    assert.ok(!matches({...linked[0],code:'FORBIDDEN_EFFECT'}));
    assert.ok(!matches({...linked[0],operationId:'beta'}));
    assert.ok(!matches({...linked[0],effect:undefined}));
    assert.deepEqual(classifyEvents(trial.events),[]);
    assert.equal(listener.qualify(trial).status,'no-violation-observed');
  }finally{await listener.close();}
});

test('terminal late pair needs the same allocated attempt and ordered post-settlement receipts',async()=>{
  const entry=await verifyEntry(ownedEntry),source=await verifyOwnedSource();
  const operationIds=['alpha','beta'],calibrationId='http-first-store-late-pair';
  const {scenario,definitionDigest}=describeTrial(suite(),'http-first',operationIds,calibrationId);
  const signal=AbortSignal.timeout(15000),world=scenario.worlds.baseline;
  const a=await allocateWrites(scenario,world,signal);
  try{
    const runner=makeIsolatedTrialRunner(entry.path,3,source.digest,a.inspect,
      {id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
    const t=await runner({scenarioId:scenario.id,operationIds,world:'baseline',calibrationId,definitionDigest,
      expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
      limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'sequential',seed:3}},signal);
    assert.equal(await a.compareStoreAction(t,true),true);
    assert.equal(await a.compareStoreAction({...t},true),false);
    const events=t.events;
    assert.deepEqual(events.map(e=>e.late),[false,false,true,true]);
    for(const changed of [events.slice(0,2),events.slice(0,3),[...events.slice(0,2),events[3],events[2]],
      events.map((e,i)=>i===3?{...e,op:scenario.operations[0]}:e),
      events.map(e=>({...e,late:false}))]){
      t.events=changed;
      assert.equal(await a.compareStoreAction(t,true),false);
    }
  }finally{await a.close();}
});

test('omitted commit requires exact terminal prefix and original attempt',async()=>{
  const entry=await verifyEntry(ownedEntry),source=await verifyOwnedSource();
  const operationIds=['alpha','beta'],calibrationId='http-first-store-omit';
  const {scenario,definitionDigest}=describeTrial(suite(),'http-first',operationIds,calibrationId);
  const signal=AbortSignal.timeout(15000),world=scenario.worlds.baseline;
  const a=await allocateWrites(scenario,world,signal);
  try{
    const runner=makeIsolatedTrialRunner(entry.path,3,source.digest,a.inspect,
      {id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
    const t=await runner({scenarioId:scenario.id,operationIds,world:'baseline',calibrationId,definitionDigest,
      expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
      limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'sequential',seed:3}},signal);
    assert.equal(await a.compareOmittedCommit(t),true);
    assert.equal(await a.compareOmittedCommit({...t}),false);
    const events=t.events;
    const other=await allocateWrites(scenario,world,signal);
    try{assert.equal(await other.compareOmittedCommit(t),false);}finally{await other.close();}
    for(const changed of [[],events.slice(1),[events[1],events[0],events[2]],
      events.map((e,i)=>i===2?{...e,op:scenario.operations[0]}:e)]){
      t.events=changed;
      assert.equal(await a.compareOmittedCommit(t),false);
    }
    t.events=events;t.dispose='unknown';
    assert.equal(await a.compareOmittedCommit(t),false);
  }finally{await a.close();}
});
