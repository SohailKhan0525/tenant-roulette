import test from 'node:test';
import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {defineIsolationSuite,runWithTrialExecutor} from '../dist/index.js';
import {validateIsolationReport} from '../dist/report.js';
import {confirmedDrainRead,makeIsolatedTrialRunner,verifyEntry} from '../dist/isolated-trial.js';
import {ownedEntry,verifyOwnedSource} from '../dist/owned-source.js';
import {allocateWrites,ownedWritesRunner} from '../dist/owned-loopback.js';
import suiteFactory from '../examples/controller-loopback.mjs';

async function assertReleased(ports){
  assert.equal(ports.size,3);
  for(const port of ports){
    const server=createServer();
    try{
      server.listen({host:'127.0.0.1',port,exclusive:true});
      await once(server,'listening');
    }finally{await new Promise(resolve=>server.close(resolve));}
  }
}

test('expired paired inspection preserves the matched writes and releases owned resources',{timeout:240_000},async testContext=>{
  const suite=defineIsolationSuite(suiteFactory());
  const paired=suite.scenarios.find(s=>s.id==='http-paired');
  const entry=await verifyEntry(ownedEntry),identity=await verifyOwnedSource();
  const normal=ownedWritesRunner(suite,3,identity.digest,entry.entryDigest);
  const children=channel('child_process'),incoming=channel('http.server.request.start');
  const limits={maxSchedules:1,lateObservationMs:0};
  for(let repetition=0;repetition<2;repetition++){
    const trials=[];
    const runner=async(req,signal)=>{
      if(req.scenarioId!==paired.id || req.calibrationId)return normal(req,signal);
      const ports=new Set(),closes=[];
      const captureChild=({process:child})=>closes.push(once(child,'close').then(()=>child));
      const capturePort=({request})=>ports.add(request.socket.localPort);
      children.subscribe(captureChild);
      incoming.subscribe(capturePort);
      let result;
      try{
        if(trials.length!==1){
          result=await normal(req,signal);
          assert.ok(confirmedDrainRead(result));
        }else{
          const a=await allocateWrites(paired,paired.worlds[req.world],signal);
          try{
            let expired=false;
            const late=async(binding,window)=>{
              const actual=await a.inspect(binding,window);
              // A real read of this attempt succeeded. Hold only its reply until expiry.
              window.throwIfAborted();
              await once(window,'abort');
              expired=true;
              return actual;
            };
            const run=makeIsolatedTrialRunner(entry.path,3,identity.digest,late,{
              id:a.grant.attempt,entryDigest:entry.entryDigest,ownedWrite:a.grant});
            const terminal=await run({...req,expectedAdapter:paired.sinks[0].adapter},signal);
            assert.ok(expired);
            assert.equal(confirmedDrainRead(terminal),undefined);
            result=a.qualify(terminal);
            assert.equal(result.status,'inconclusive');
            assert.ok(result.findings.some(f=>f.code==='OBSERVER_GAP'));
            for(const key of ['events','responses','ingress','final','seals','decisions'])
              assert.deepEqual(result[key],terminal[key]);
          }finally{await a.close();}
        }
      }finally{children.unsubscribe(captureChild);incoming.unsubscribe(capturePort);}
      assert.equal(closes.length,1);
      const [child]=await Promise.all(closes);
      assert.ok(child.pid>0);
      assert.equal(child.exitCode,0);
      await assertReleased(ports);
      assert.equal(result.settled,3);
      assert.equal(result.events.length,6);
      assert.equal(result.final.sinkState.store.committedEffectIds.length,3);
      assert.deepEqual(result.final.sinkState.store.records.map(r=>[r.owner.actorId,r.data]),
        [['alpha','fixed'],['beta','fixed']]);
      assert.equal(result.drain,'verified');
      assert.equal(result.dispose,'verified');
      trials.push(result);
      return result;
    };
    const report=await runWithTrialExecutor(suite,{seed:3,limits},runner);
    validateIsolationReport(report);
    assert.equal(report.verdict,'inconclusive');
    assert.deepEqual(trials.map(t=>t.status),['no-violation-observed','inconclusive','no-violation-observed']);
    for(const key of ['events','responses','ingress','decisions','seals','final'])
      assert.deepEqual(trials[1][key],trials[0][key]);
    const lateControl=report.details.calibration.find(c=>c.caseId==='http-first-store-late-pair');
    assert.equal(lateControl.status,'failed');
    assert.equal(lateControl.trialIds.length,1);
    const lateTrial=report.details.trials.find(t=>t.id===lateControl.trialIds[0]);
    assert.equal(lateTrial.operationsSettled,2);
    assert.equal(lateTrial.receiptsObserved,4);
    const omitControl=report.details.calibration.find(c=>c.caseId==='http-first-store-omit');
    assert.equal(omitControl.status,'failed');
    assert.equal(omitControl.trialIds.length,1);
    const omitTrial=report.details.trials.find(t=>t.id===omitControl.trialIds[0]);
    assert.deepEqual([omitTrial.verdict,omitTrial.operationsSettled,omitTrial.receiptsObserved,
      omitTrial.drainStatus,omitTrial.disposeStatus],['inconclusive',2,3,'failed','verified']);
    assert.equal(report.summary.observedOperations,77+lateTrial.operationsSettled+omitTrial.operationsSettled);
    assert.equal(report.summary.observedReceipts,126+lateTrial.receiptsObserved+omitTrial.receiptsObserved);
    assert.equal(report.details.calibration.find(c=>c.caseId==='http-first-store-action').status,'failed');
    const rows=report.details.trials.filter(t=>t.scenarioId===paired.id && t.role!=='control');
    assert.deepEqual(rows.map(t=>t.verdict),trials.map(t=>t.status));
    assert.ok(rows.every(t=>t.listenerObservation===undefined && t.receiptsObserved===6 && t.operationsSettled===3));
    const wire=JSON.stringify(report);
    const bytes=Buffer.byteLength(wire);
    // Keep the prior fixture's ceiling, and separately bound the two new omission rows.
    const omissionBytes=Buffer.byteLength(JSON.stringify(omitTrial))+
      Buffer.byteLength(JSON.stringify(omitControl))+2;
    assert.ok(omissionBytes<=2048);
    assert.ok(bytes-omissionBytes<=40960);
    testContext.diagnostic(`paired trials=${rows.length} workers closed=${rows.length} listener slots rebound=${rows.length*3} report bytes=${bytes}`);
    assert.doesNotMatch(wire,/Synthetic [AB]|x-owned-attempt|127\.0\.0\.1|\/own-record|"(?:authorization|ports|ticket|receiverBinding)"/i);
  }
});
