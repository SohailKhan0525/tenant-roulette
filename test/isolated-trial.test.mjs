import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fixtureSuite} from '../fixtures/memory-suite.mjs';
import {makeIsolatedTrialRunner} from '../dist/isolated-trial.js';
import {describeTrial} from '../dist/trial-executor.js';
import {resolveLimits} from '../dist/limits.js';

const example=new URL('../fixtures/memory-suite.mjs',import.meta.url).href;
const imports='import {fixtureSuite} from '+JSON.stringify(example)+';\n';
const selection=['alpha','beta'];
const definitionDigest=describeTrial(fixtureSuite(),'first',selection).definitionDigest;
const request={scenarioId:'first',operationIds:selection,world:'baseline',definitionDigest,
  limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'sequential',seed:1}};
const controls=()=>new AbortController().signal;
function files(t,source){
  const dir=mkdtempSync(join(tmpdir(),'tenant-trial-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'sut.mjs');
  writeFileSync(path,source);
  return {dir,path};
}

test('each trial loads its factory in a fresh process and reconstructs maps',async t=>{
  const {path}=files(t,imports+
    "let count=0; export default function(){if(++count!==1) throw Error('reused process'); return fixtureSuite();}\n");
  const runner=makeIsolatedTrialRunner(path,1);
  const first=await runner(request,controls());
  const repeat=await runner({...request,schedule:{replay:first.decisions}},controls());
  assert.equal(first.status,'no-violation-observed',JSON.stringify(first.findings));
  assert.equal(repeat.status,'no-violation-observed',JSON.stringify(repeat.findings));
  assert.deepEqual([...repeat.responses],[...first.responses]);
  assert.equal(first.responses.get('alpha').code,'OK');
  assert.equal(repeat.ingress.get('beta')[0].kind,'known');
  assert.deepEqual(repeat.decisions,first.decisions);
  assert.ok(first.events.length>0);
});

test('definition or source mismatch prevents fixture creation',async t=>{
  const {dir,path}=files(t,'');
  const marker=join(dir,'fixture-invoked');
  writeFileSync(path,imports+"import {writeFileSync} from 'node:fs'; export default function(){"+
    "const suite=fixtureSuite(); suite.scenarios[0].createFixture=()=>writeFileSync("+
    JSON.stringify(marker)+",'unexpected'); return suite; }\n");
  for(const [sourceDigest,selected] of [[undefined,{...request,definitionDigest:'0'.repeat(64)}],['0'.repeat(64),request]]){
    const outcome=await makeIsolatedTrialRunner(path,1,sourceDigest)(selected,controls());
    assert.equal(outcome.status,'inconclusive');
    assert.equal(outcome.started,0);
    assert.deepEqual(outcome.findings,[{code:'REPLAY_INCOMPATIBLE',violation:false}]);
    assert.equal(existsSync(marker),false);
  }
});

test('parent deadline bounds import before a fixture can run',async t=>{
  const {path}=files(t,'await new Promise(()=>setInterval(()=>{},20));');
  const limits=resolveLimits({trialTimeoutMs:700,suiteTimeoutMs:1000,drainTimeoutMs:100,
    disposeTimeoutMs:100,lateObservationMs:0});
  const trial=await makeIsolatedTrialRunner(path,1)({...request,limits},controls());
  assert.equal(trial.status,'inconclusive');
  assert.equal(trial.started,0);
  assert.deepEqual(trial.findings,[{code:'SCHEDULE_MISMATCH',violation:false}]);
});

test('worker stdout or stderr is private and bounded',async t=>{
  const {path}=files(t,imports+
    "console.error('private fixture log'.repeat(20000)); export default fixtureSuite;");
  const trial=await makeIsolatedTrialRunner(path,1)(request,controls());
  assert.equal(trial.status,'inconclusive');
  assert.deepEqual(trial.findings,[{code:'LIMIT_REACHED',violation:false}]);
  assert.doesNotMatch(JSON.stringify(trial),/private fixture log/u);
});

test('aborting an already-running trial prevents unbounded wait',async t=>{
  const {dir,path}=files(t,'');
  const marker=join(dir,'worker-started');
  writeFileSync(path,"import {writeFileSync} from 'node:fs'; writeFileSync("+
    JSON.stringify(marker)+",'started'); await new Promise(()=>setInterval(()=>{},20));");
  const controller=new AbortController();
  const outcome=makeIsolatedTrialRunner(path,1)(request,controller.signal);
  try {
    for(let i=0;i<120&&!existsSync(marker);i++) await delay(15);
    assert.equal(existsSync(marker),true);
  } finally {controller.abort();}
  assert.equal((await outcome).status,'cancelled');
});

test('a revalidated local checkpoint survives a stuck disposal without inventing unobserved evidence',async t=>{
  const {path}=files(t,imports+`
    export default function(){
      const suite=fixtureSuite();
      const first=suite.scenarios[0];
      const factory=first.createFixture;
      first.createFixture=ctx=>{
        const fixture=factory(ctx);
        return {...fixture,async invoke(operation,obs){
          const result=await fixture.invoke(operation,obs);
          if(operation.operationId==='alpha'){
            // Repeat one ordinary write to its own fixture record, without recording
            // ingress again; this is an operation-count control, not a fault exploit.
            await fixture.invoke(operation,{...obs,recordIngress(){}});
          }
          return result;
        },dispose(){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000);}};
      };
      return suite;
    }
  `);
  const limits=resolveLimits({trialTimeoutMs:1800,suiteTimeoutMs:2200,drainTimeoutMs:100,
    disposeTimeoutMs:100,lateObservationMs:0});
  const outcome=await makeIsolatedTrialRunner(path,1)({...request,limits},controls());
  const {adjudicateCompletedTrial}=await import('../dist/adjudicate.js');
  const s=fixtureSuite().scenarios[0];
  const reviewed=adjudicateCompletedTrial(outcome,s,s.worlds.baseline,limits);
  assert.equal(reviewed.status,'violation',JSON.stringify(reviewed.findings));
  assert.equal(reviewed.dispose,'unknown');
  assert.ok(reviewed.findings.some(x=>x.code==='FORBIDDEN_EFFECT'&&x.violation));
  assert.ok(reviewed.findings.some(x=>x.code==='FIXTURE_ERROR'&&!x.violation));
});

test('direct findings from a completed schedule survive a stalled drain',async t=>{
  const {path}=files(t,imports+`
    export default function(){
      const suite=fixtureSuite();
      const scenario=suite.scenarios[0];
      const make=scenario.createFixture;
      scenario.createFixture=ctx=>{
        const fixture=make(ctx);
        return {...fixture,async invoke(operation,obs){
          const result=await fixture.invoke(operation,obs);
          if(operation.operationId==='alpha') {
            await fixture.invoke(operation,{...obs,recordIngress(){}});
          }
          return result;
        },drain(){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000);}};
      };
      return suite;
    }
  `);
  const limits=resolveLimits({trialTimeoutMs:1800,suiteTimeoutMs:2200,drainTimeoutMs:100,
    disposeTimeoutMs:100,lateObservationMs:0});
  const outcome=await makeIsolatedTrialRunner(path,1)({...request,limits},controls());
  const {adjudicateCompletedTrial}=await import('../dist/adjudicate.js');
  const scenario=fixtureSuite().scenarios[0];
  const reviewed=adjudicateCompletedTrial(outcome,scenario,scenario.worlds.baseline,limits);
  assert.equal(reviewed.status,'violation',JSON.stringify(reviewed.findings));
  assert.equal(reviewed.dispose,'unknown');
  assert.equal(reviewed.drain,'failed');
  assert.equal(reviewed.final,undefined);
  assert.ok(reviewed.findings.some(x=>x.code==='FORBIDDEN_EFFECT'&&x.violation));
  assert.ok(reviewed.findings.some(x=>x.code==='DRAIN_INCOMPLETE'&&!x.violation));
});
