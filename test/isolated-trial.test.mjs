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

test('log limit after a valid checkpoint keeps the precise stop reason',async t=>{
  const {path}=files(t,imports+`
    export default function(){
      const suite=fixtureSuite(),scenario=suite.scenarios[0],make=scenario.createFixture;
      scenario.createFixture=ctx=>({...make(ctx),async drain(){
        console.error('private fixture log'.repeat(20000));
        await new Promise(()=>setInterval(()=>{},20));
      }});
      return suite;
    }
  `);
  const trial=await makeIsolatedTrialRunner(path,1)(request,controls());
  assert.equal(trial.status,'inconclusive');
  assert.equal(trial.settled,2);
  assert.equal(trial.final,undefined);
  assert.equal(trial.dispose,'unknown');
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
  assert.ok(reviewed.findings.some(x=>x.code==='SCHEDULE_MISMATCH'&&!x.violation));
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

for(const finalAck of ['accepted','withheld','wrong byte','closed pipe','cancelled']) {
test(`the owned worker disposes and exits with the final acknowledgment: ${finalAck}`,
  {timeout:5_000,skip:finalAck==='cancelled'&&process.platform==='win32'},async t=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {createInterface}=await import('node:readline');
  const {fileURLToPath}=await import('node:url');
  const {verifyEntry}=await import('../dist/isolated-trial.js');
  const {dir,path}=files(t,'');
  const drained=join(dir,'drained');
  const disposed=join(dir,'disposed');
  writeFileSync(path,imports+`
    import {writeFileSync} from 'node:fs';
    export default function(){
      const suite=fixtureSuite();
      const scenario=suite.scenarios[0];
      const make=scenario.createFixture;
      scenario.createFixture=ctx=>{
        const fixture=make(ctx);
        return {...fixture,async invoke(operation,obs){
          const result=await fixture.invoke(operation,obs);
          if(operation.operationId==='alpha') await fixture.invoke(operation,{...obs,recordIngress(){}});
          return result;
        },
        drain(){writeFileSync(${JSON.stringify(drained)},'done'); return fixture.drain();},
        dispose(){writeFileSync(${JSON.stringify(disposed)},'done'); return fixture.dispose();}};
      };
      return suite;
    }
  `);
  const child=spawn(process.execPath,[fileURLToPath(new URL('../dist/trial-worker.js',import.meta.url))],
    {stdio:['pipe','ignore','ignore','pipe','pipe'],windowsHide:true});
  const close=once(child,'close');
  const abort=()=>child.kill('SIGKILL');
  t.signal.addEventListener('abort',abort,{once:true});
  const pipe=child.stdio[4];
  pipe.on('error',()=>{});
  child.once('exit',()=>pipe.destroy());
  const lines=createInterface({input:child.stdio[3]})[Symbol.asyncIterator]();
  const next=async()=>{
    const item=await lines.next();
    assert.equal(item.done,false);
    return JSON.parse(item.value);
  };
  try{
    child.stdin.end(JSON.stringify({...await verifyEntry(path),attempt:'0'.repeat(36),seed:1,request}));
    const first=await next();
    assert.equal(first.stage,'before-drain');
    await delay(75);
    assert.equal(existsSync(drained),false);
    pipe.write(Buffer.from([first.seq]));
    const second=await next();
    assert.equal(second.stage,'before-dispose');
    assert.equal(existsSync(drained),true);
    await delay(75);
    assert.equal(existsSync(disposed),false);
    if(finalAck==='accepted') pipe.write(Buffer.from([second.seq]));
    if(finalAck==='wrong byte') pipe.write(Buffer.from([0]));
    if(finalAck==='closed pipe') pipe.end();
    if(finalAck==='cancelled') child.kill('SIGTERM');
    assert.equal((await next()).kind,'trial');
    assert.deepEqual(await close,[0,null]);
    assert.equal(existsSync(disposed),true);
  }finally{
    abort();
    await close;
    t.signal.removeEventListener('abort',abort);
  }
});
}

test('owned direct workers are reaped after watchdog timeout and caller cancellation', {timeout:10_000},async t=>{
  const {readFileSync}=await import('node:fs');
  for(const cancellation of [false,true]){
    const {dir,path}=files(t,'');
    const marker=join(dir,'owned-worker-pid');
    writeFileSync(path,`
      import {writeFileSync} from 'node:fs';
      writeFileSync(${JSON.stringify(marker)},String(process.pid));
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15_000);
      export default ()=>({});
    `);
    const controller=new AbortController();
    const limits=resolveLimits({trialTimeoutMs:2200,suiteTimeoutMs:3200,drainTimeoutMs:100,
      disposeTimeoutMs:100,lateObservationMs:0});
    const result=makeIsolatedTrialRunner(path,1)({...request,limits},controller.signal);
    try{
      for(let i=0;i<100&&!existsSync(marker);i++) await delay(15);
      assert.equal(existsSync(marker),true,'the owned worker must actually start');
      const pid=Number(readFileSync(marker,'utf8'));
      assert.ok(Number.isSafeInteger(pid)&&pid>0&&pid!==process.pid);
      if(cancellation) controller.abort();
      assert.equal((await result).status,cancellation?'cancelled':'inconclusive');
      // Signal 0 only checks whether this test's own direct child still exists.
      assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    }finally{controller.abort(); await result;}
  }
});

test('worker-local writes become recoverable only after a validated checkpoint',async t=>{
  for(const stop of ['invoke','drain']){
    await t.test(stop,async t=>{
      const {dir,path}=files(t,'');
      const marker=join(dir,'writes-complete');
      writeFileSync(path,imports+`
        import {writeFileSync} from 'node:fs';
        export default function(){
          const suite=fixtureSuite();
          const scenario=suite.scenarios[0];
          const make=scenario.createFixture;
          scenario.createFixture=ctx=>{
            const fixture=make(ctx);
            return {...fixture,async invoke(operation,obs){
              const result=await fixture.invoke(operation,obs);
              if(operation.operationId==='alpha'){
                await fixture.invoke(operation,{...obs,recordIngress(){}});
              }else{
                writeFileSync(${JSON.stringify(marker)},'done');
                if(${JSON.stringify(stop)}==='invoke') process.exit(17);
              }
              return result;
            },drain(){process.exit(17);}};
          };
          return suite;
        }
      `);
      const outcome=await makeIsolatedTrialRunner(path,1)(request,controls());
      assert.ok(existsSync(marker),'both workers completed the same ordinary writes');
      assert.equal(outcome.final,undefined);
      assert.equal(outcome.drain,'not-run');
      assert.ok(outcome.findings.some(f=>f.code==='FIXTURE_ERROR'&&!f.violation));
      if(stop==='invoke'){
        assert.equal(outcome.status,'error');
        assert.equal(outcome.initialState,undefined);
        assert.deepEqual(outcome.events,[]);
        assert.equal(outcome.responses.size,0);
        assert.ok(outcome.findings.every(f=>!f.violation));
      }else{
        assert.equal(outcome.events.length,6);
        assert.equal(outcome.responses.size,2);
        assert.equal(outcome.dispose,'unknown');
        const {adjudicateCompletedTrial}=await import('../dist/adjudicate.js');
        const scenario=fixtureSuite().scenarios[0];
        const reviewed=adjudicateCompletedTrial(outcome,scenario,scenario.worlds.baseline,request.limits);
        assert.ok(reviewed.findings.some(f=>f.code==='FORBIDDEN_EFFECT'&&f.violation));
      }
    });
  }
});

test('an early accepted setup survives exit with no invented operations or findings',async t=>{
  const {describeSetup}=await import('../dist/trial-executor.js');
  const {dir,path}=files(t,'');
  const marker=join(dir,'invoked');
  writeFileSync(path,imports+`
    import {writeFileSync} from 'node:fs';
    export default function(){
      const suite=fixtureSuite(),scenario=suite.scenarios[0],make=scenario.createFixture;
      scenario.createFixture=ctx=>{
        const fixture=make(ctx);
        return {...fixture,async invoke(op,obs){
          await fixture.invoke(op,obs);
          writeFileSync(${JSON.stringify(marker)},'write-complete');process.exit(17);
        }};
      };
      return suite;
    }
  `);
  const scenario=fixtureSuite().scenarios[0];
  const world=scenario.worlds.baseline;
  const expectedSetup=describeSetup(scenario,world);
  const runner=makeIsolatedTrialRunner(path,1);
  const outcome=await runner({...request,expectedSetup},controls());
  assert.equal(existsSync(marker),true);
  assert.equal(outcome.status,'error');
  assert.equal(outcome.initial,'verified');
  assert.equal(outcome.dispose,'unknown');
  assert.equal(outcome.final,undefined);
  assert.deepEqual({...outcome.initialState.privateData},{...world.privateData});
  assert.deepEqual(outcome.events,[]);
  assert.equal(outcome.responses.size,0);
  assert.ok(outcome.findings.every(f=>!f.violation));
  const {adjudicateCompletedTrial}=await import('../dist/adjudicate.js');
  const verified=adjudicateCompletedTrial(outcome,scenario,world,request.limits);
  assert.equal(verified.initial,'verified');
  assert.equal(verified.status,'inconclusive');
});

test('setup for a different expected world is rejected, not retained',async t=>{
  const {describeSetup}=await import('../dist/trial-executor.js');
  const {path}=files(t,imports+'export default fixtureSuite;');
  const scenario=fixtureSuite().scenarios[0];
  const outcome=await makeIsolatedTrialRunner(path,1)({...request,
    expectedSetup:describeSetup(scenario,scenario.worlds.variant)},controls());
  assert.equal(outcome.status,'error');
  assert.equal(outcome.initial,'not-run');
  assert.equal(outcome.initialState,undefined);
  assert.deepEqual(outcome.events,[]);
});

test('ordinary completed schedule survives drain exit but cannot complete the trial',async t=>{
  const {path}=files(t,imports+`
    export default function(){
      const suite=fixtureSuite(),scenario=suite.scenarios[0],make=scenario.createFixture;
      scenario.createFixture=ctx=>({...make(ctx),drain(){process.exit(17);}});
      return suite;
    }
  `);
  const {describeSetup}=await import('../dist/trial-executor.js');
  const {decodeCheckpoint}=await import('../dist/isolated-trial.js');
  const {adjudicateCompletedTrial}=await import('../dist/adjudicate.js');
  const scenario=fixtureSuite().scenarios[0],world=scenario.worlds.baseline;
  const selected={...request,expectedSetup:describeSetup(scenario,world)};
  const raw=await makeIsolatedTrialRunner(path,1)(selected,controls());
  const reviewed=adjudicateCompletedTrial(raw,scenario,world,request.limits);
  assert.equal(reviewed.status,'inconclusive');
  assert.equal(reviewed.initial,'verified');
  assert.equal(reviewed.drain,'failed');
  assert.equal(reviewed.dispose,'unknown');
  assert.equal(reviewed.final,undefined);
  assert.equal(reviewed.seals,undefined);
  assert.equal(reviewed.started,2);
  assert.equal(reviewed.settled,2);
  assert.deepEqual([...reviewed.responses.keys()].sort(),selection);
  assert.deepEqual([...reviewed.ingress.keys()].sort(),selection);
  assert.equal(reviewed.events.length,4);
  assert.deepEqual(reviewed.decisions.map(d=>d.release.operationId),selection);
  assert.ok(reviewed.findings.some(f=>f.code==='DRAIN_INCOMPLETE'));
  assert.ok(reviewed.findings.every(f=>!f.violation));

  // Exercise the same decoder with inert copies of the retained facts.
  const trial={...raw,status:'inconclusive',findings:[],responses:[...raw.responses],ingress:[...raw.ingress]};
  const frame={stage:'before-drain',definitionDigest,trial};
  const setup={state:raw.initialState,adapter:raw.adapter};
  assert.equal(decodeCheckpoint(frame,selected,setup).settled,2);
  assert.throws(()=>decodeCheckpoint(frame,selected));
  assert.throws(()=>decodeCheckpoint({...frame,definitionDigest:'0'.repeat(64)},selected,setup));
  assert.throws(()=>decodeCheckpoint({...frame,stage:'before-dispose'},selected,setup));
  assert.throws(()=>decodeCheckpoint({...frame,trial:{...trial,responses:[]}},selected,setup));
  assert.throws(()=>decodeCheckpoint({...frame,trial:{...trial,decisions:trial.decisions.slice(1)}},selected,setup));
});

test('positive checkpoint candidates require the approved plan and dispatched evidence',async t=>{
  const {decodeCheckpoint}=await import('../dist/isolated-trial.js');
  const {adjudicateCompletedTrial}=await import('../dist/adjudicate.js');
  const {path}=files(t,imports+'export default fixtureSuite;');
  const raw=await makeIsolatedTrialRunner(path,1)(request,controls());
  const decisions=raw.decisions.slice(0,1);
  const first=decisions[0].release.operationId;
  const trial={status:'violation',initial:raw.initial,initialState:raw.initialState,adapter:raw.adapter,
    drain:'not-run',dispose:'unknown',started:1,settled:1,decisions,
    findings:[{code:'FOREIGN_TARGET',operationId:first,violation:true}],
    responses:[[first,raw.responses.get(first)]],ingress:[[first,raw.ingress.get(first)]],
    events:raw.events.filter(e=>e.op.id===first)};
  const frame={stage:'before-drain',definitionDigest,trial};
  const candidate=decodeCheckpoint(frame,request);
  const scenario=fixtureSuite().scenarios[0];
  const reviewed=adjudicateCompletedTrial(candidate,scenario,scenario.worlds.baseline,request.limits);
  assert.equal(reviewed.status,'inconclusive');
  assert.ok(reviewed.findings.every(f=>!f.violation));
  assert.throws(()=>decodeCheckpoint({...frame,definitionDigest:'0'.repeat(64)},request));
  for(const changes of [
    {started:2}, {responses:[...raw.responses]}, {ingress:[...raw.ingress]}, {events:raw.events},
    {decisions:[...decisions,...decisions]},
  ]) assert.throws(()=>decodeCheckpoint({...frame,trial:{...trial,...changes}},request));
  assert.throws(()=>decodeCheckpoint(frame,{...request,schedule:{replay:[]}}));
});

test('exit inside a later ordinary invocation retains only previously sent setup',async t=>{
  const {describeSetup}=await import('../dist/trial-executor.js');
  const {dir,path}=files(t,'');
  const marker=join(dir,'alpha-returned');
  writeFileSync(path,imports+`
    import {writeFileSync,existsSync} from 'node:fs';
    export default function(){
      const suite=fixtureSuite(),scenario=suite.scenarios[0],make=scenario.createFixture;
      scenario.createFixture=ctx=>{
        const fixture=make(ctx);
        return {...fixture,async invoke(op,obs){
          if(op.operationId==='beta'&&existsSync(${JSON.stringify(marker)}))process.exit(17);
          const result=await fixture.invoke(op,obs);
          if(op.operationId==='alpha')writeFileSync(${JSON.stringify(marker)},'ok');
          return result;
        }};
      };
      return suite;
    }
  `);
  const scenario=fixtureSuite().scenarios[0];
  const expectedSetup=describeSetup(scenario,scenario.worlds.baseline);
  const outcome=await makeIsolatedTrialRunner(path,1)({...request,expectedSetup},controls());
  assert.ok(existsSync(marker));
  assert.equal(outcome.initial,'verified');
  assert.equal(outcome.status,'error');
  assert.equal(outcome.responses.size,0);
  assert.equal(outcome.ingress.size,0);
  assert.deepEqual(outcome.events,[]);
  assert.equal(outcome.final,undefined);
});
